# Prime ERP — Phase 5B Gate 2 PostgreSQL Staging Deployment Runbook

**Status:** Preparation complete — external PostgreSQL staging validation **NOT YET EXECUTED**  
**Scope:** Isolated staging deployment for Prime ERP (`0001` through `0169`, `167` migrations)  
**Production rule:** Staging must be completely isolated from production databases, credentials, storage buckets, backup destinations, and signing/encryption keys.

---

## 1. Recommended Isolated PostgreSQL Staging Architecture

Use a dedicated, disposable staging environment that mirrors production topology without sharing any data or credentials:

```
                    +-----------------------------+
                    |  Staging Reverse Proxy / LB |
                    |   (HTTPS, TRUST_PROXY=1)    |
                    +--------------+--------------+
                                   |
                 +-----------------+-----------------+
                 |                                   |
     +-----------v-----------+           +-----------v-----------+
     | Prime ERP Instance A  |           | Prime ERP Instance B  |
     | PORT=3001             |           | PORT=3002             |
     | NODE_ENV=production   |           | NODE_ENV=production   |
     | SKIP_DB_MIGRATIONS=1  |           | SKIP_DB_MIGRATIONS=1  |
     | Role: pms_runtime     |           | Role: pms_runtime     |
     +-----------+-----------+           +-----------+-----------+
                 |                                   |
                 +-----------------+-----------------+
                                   |
                +------------------v------------------+
                | Connection Pooler (Optional: :6543) |
                | Transaction mode (PgBouncer /       |
                | Supabase pooler)                    |
                +------------------+------------------+
                                   |
                +------------------v------------------+
                |   Isolated Staging PostgreSQL 15+   |
                |   Direct/Session endpoint (:5432)   |
                |   TLS required, verify-full         |
                +------------------^------------------+
                                   |
                     +-------------+-------------+
                     | Pre-Deploy Migration Job  |
                     | scripts/migrate-postgres  |
                     | Role: pms_migrator        |
                     | Direct/Session (:5432)    |
                     | Advisory lock enforced    |
                     +---------------------------+
```

**Isolation requirements:**
- Provision a separate PostgreSQL instance or database cluster dedicated to staging (never a schema inside production).
- Use synthetic or scrubbed data only; never copy unmasked production credentials, API keys, or customer PII.
- Use a staging-only `APP_URL`, staging-only object storage buckets (`SUPABASE_STORAGE_BUCKET` and `SUPABASE_PUBLIC_CATALOG_BUCKET` must be distinct), and staging-only backup directories.
- Do not configure production SMTP/Twilio credentials on staging; device-assisted messaging works without them.

---

## 2. Database Roles and Minimum Privileges

Prime ERP strictly separates **schema migration**, **runtime connection**, and **RLS-scoped tenant execution** across three roles:

| Role | Login | `SUPERUSER` | `BYPASSRLS` | `CREATEDB` / `CREATEROLE` | Purpose |
|---|---|---|---|---|---|
| `pms_migrator` | `LOGIN` | `NO` (or managed DB owner) | `NO` (or owner) | Only as needed for migrations/grants | Used **exclusively** by the pre-deployment migration job (`scripts/migrate-postgres.ts`). Never given to web app instances. |
| `pms_app_role` | `NOLOGIN` | `NO` (**enforced**) | `NO` (**enforced**) | `NO` | Target role assumed via `SET LOCAL ROLE pms_app_role` inside every `withCompanyDb` transaction. |
| `pms_runtime` | `LOGIN` | `NO` (**enforced in prod**) | `NO` (**enforced in prod**) | `NO` | Runtime connection pool role used by all backend instances. Member of `pms_app_role`. |

> **Fail-closed startup guarantee (G2-2):** In `NODE_ENV=production`, `verifyPostgresRuntimeIsolation` in `src/server/dbPostgres.ts` **refuses to start** if:
> - `pms_runtime` cannot execute `SET LOCAL ROLE pms_app_role`, OR
> - `pms_runtime` has `rolsuper = true` or `rolbypassrls = true`, OR
> - `pms_app_role` has `rolsuper = true` or `rolbypassrls = true` (rejected unconditionally in all environments).

### Provisioning template (run once as DB administrator before first app start)

Replace `<STRONG_RUNTIME_PASSWORD>` with a secret stored only in your secrets manager (never commit it):

```sql
-- 1. Ensure the non-login RLS role exists with zero elevated attributes
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pms_app_role') THEN
    CREATE ROLE pms_app_role NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  ELSE
    ALTER ROLE pms_app_role NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

-- 2. Create the dedicated least-privilege runtime login role
CREATE ROLE pms_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '<STRONG_RUNTIME_PASSWORD>';
GRANT pms_app_role TO pms_runtime;

-- 3. Grant baseline schema access (run AFTER migrations 0001..0169 complete)
GRANT USAGE ON SCHEMA public TO pms_runtime;
GRANT USAGE ON SCHEMA public TO pms_app_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pms_app_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO pms_app_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO pms_app_role;

-- 4. Preserve least-privilege boundaries from migrations 0123 & 0160
REVOKE ALL ON TABLE public.migration_batches FROM pms_app_role;
REVOKE UPDATE ON TABLE public.customers FROM pms_app_role;
GRANT UPDATE (
  name, company_name, customer_type, customer_segment_id, price_list_id,
  email, phone, billing_address, shipping_address,
  terms_label, credit_limit, is_tax_exempt, notes, is_active, customer_status, currency_code,
  tax_registration_number, tax_jurisdiction, exemption_certificate_number,
  exemption_certificate_expiry_date, withholding_tax_classification, balance,
  opening_balance_invoice_id, date_joined, referred_by_customer_id, updated_at,
  district_id, zone_id, location_verified_at, location_verified_by
) ON TABLE public.customers TO pms_app_role;

-- 5. Verify role flags (must show f / f for both pms_runtime and pms_app_role)
SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole
  FROM pg_roles
 WHERE rolname IN ('pms_runtime', 'pms_app_role')
 ORDER BY rolname;
```

*Note:* `withSystemDb` sets `app.bypass_rls = 'on'` transaction-locally (evaluated by RLS policies such as `current_setting('app.bypass_rls', true) = 'on'`), while `withCompanyDb` executes `SET LOCAL ROLE pms_app_role`, sets `app.bypass_rls = 'off'`, and binds `app.current_company_id` / `app.user_id` transaction-locally. Because `pms_runtime` itself is `NOSUPERUSER NOBYPASSRLS`, `FORCE ROW LEVEL SECURITY` cannot be bypassed even outside `withCompanyDb`.

---

## 3. Connection Topology: Direct/Session vs Pooler

| Workload | Required Connection Type | Port / Mode | Advisory Locks Safe? |
|---|---|---|---|
| Pre-deploy migrations (`scripts/migrate-postgres.ts`) | **Direct or session-mode** | `:5432` (no `pgbouncer=true`) | **YES** (required) |
| Data migration (`scripts/supabase-migrate.ts`) | **Direct or session-mode** | `:5432` | **YES** (required) |
| App backend instances (`SKIP_DB_MIGRATIONS=1`) | Pooled transaction-mode OR direct/session | `:6543` or `:5432` | N/A (migrations disabled) |
| Staging verification (`scripts/verify-staging.ts`) | Direct/session or pooled | `:5432` recommended | N/A (read-only) |

> **Hard enforcement (G2-1):** `runMigrationsWithAdvisoryLock` in `src/server/dbPostgres.ts` and `validateMigrationTarget` in `scripts/migrate-postgres.ts` **refuse** Supabase transaction pooler URLs (`pooler.supabase.com:6543`) and any URL containing `pgbouncer=true` or `pgbouncer=1`.

---

## 4. Runtime Connection Pool & TLS Configuration

Configured via `src/server/config.ts` and `src/server/dbPostgres.ts`:

- **Pool size per backend instance:** Set `DATABASE_POOL_MAX` conservatively so `(instance_count * DATABASE_POOL_MAX) + migration_job(1) + admin_headroom(5)` stays well below PostgreSQL `max_connections` (or PgBouncer `default_pool_size`).
  - Example for 2 staging instances against a small instance (`max_connections=60`): set `DATABASE_POOL_MAX=10` per instance (`20` max app connections).
- **Idle & connect timeouts** (built into `dbPostgres.ts`): `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 10000`.
- **TLS / SSL:**
  - Set `DATABASE_SSL=require` for all remote staging/production hosts (`validateProductionConfig` blocks `DATABASE_SSL=disable` for non-local production hosts).
  - Set `DATABASE_SSL_REJECT_UNAUTHORIZED=true` to strictly verify the PostgreSQL server certificate (provide CA certificate via `NODE_EXTRA_CA_CERTS` if using a private CA).

---

## 5. Required Environment Variables (Names Only — Never Commit Values)

Inject all secrets via the deployment secrets manager (never in `.env` files committed to git and never logged).

### Core Database & Runtime
| Variable Name | Required For | Notes |
|---|---|---|
| `NODE_ENV` | All instances | Set to `production` for Gate 2 staging parity |
| `PORT` or `PMS_PORT` | Each instance | Distinct ports when co-located (e.g., `3001`, `3002`) |
| `APP_URL` | All instances | Canonical HTTPS staging origin (for CORS and links) |
| `TRUST_PROXY` | Behind LB/proxy | Set to `1` or `true` so client IPs resolve accurately |
| `DATABASE_URL` | App instances | Runtime connection string using `pms_runtime` role |
| `DIRECT_URL` or `MIGRATION_DATABASE_URL` | Migration job only | Direct/session `:5432` URL using `pms_migrator` role |
| `DATABASE_SSL` | App + migration job | `require` for remote hosts |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | App + migration job | `true` for strict TLS certificate verification |
| `DATABASE_POOL_MAX` | App instances | Default `10`; size for `instances * max < limit` |
| `SKIP_DB_MIGRATIONS` | App instances | **Set to `1`** when using the pre-deploy migration job |

### Security & Encryption Secrets
| Variable Name | Required For | Notes |
|---|---|---|
| `AUTH_SESSION_SECRET` | All instances | **Mandatory in prod with PG.** Min 32 chars, CSPRNG, identical across instances A & B, never reuse `SUPABASE_SECRET_KEY`. |
| `TOTP_ENC_KEY` | All instances | Strongly recommended, min 32 chars, independent from `AUTH_SESSION_SECRET` so session-secret rotation does not break stored TOTP/API secrets. |
| `CONTRACT_SIGNING_SECRET` | Optional | Min 32 chars if configured |
| `DOCUMENT_SHARE_SECRET` | Optional | Min 32 chars if configured |
| `QR_TOKEN_KEY` | Optional | Min 32 chars if configured |

### Persistent Storage & Off-Site Encrypted Backups
| Variable Name | Required For | Notes |
|---|---|---|
| `PMS_ATTACHMENTS_DIR` | App instances | Persistent non-tmp directory outside `dist/` and `public/` |
| `BACKUP_DIR` (or `PMS_BACKUP_DIR`) | App/backup host | Persistent local backup archive directory |
| `BACKUP_REMOTE_DIR` | Off-site replication | Mount/path to separate off-site storage destination (non-tmp, outside `dist/`/`public/`) |
| `BACKUP_ENCRYPTION_KEY` | Required if `BACKUP_REMOTE_DIR` set | Min 32 chars, independent from `AUTH_SESSION_SECRET` and `TOTP_ENC_KEY` (AES-256-GCM envelope) |
| `BACKUP_AUTO_ENABLED` | Optional | Enable/disable scheduled backups (`0`/`false` to disable) |
| `BACKUP_INTERVAL_HOURS` | Optional | Default `24` (max `168`) |
| `PMS_BACKUP_RETENTION` | Optional | Number of local backups to retain |

### Optional Integrations (Not Required for Device-Assisted Messaging)
- **Supabase (optional):** `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_JWKS_URL`, `SUPABASE_STORAGE_BUCKET`, `SUPABASE_PUBLIC_CATALOG_BUCKET` (must differ from private bucket).
- **AI (optional):** `GEMINI_API_KEY`, `OPENAI_API_KEY`.
- **Mode B Providers (optional):** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `TWILIO_MESSAGING_SERVICE_SID`, `TWILIO_WHATSAPP_FROM`.

### Secret Generation & Rotation Policy
- Generate each secret independently using CSPRNG (e.g., `openssl rand -base64 48`).
- Store staging and production secrets in separate vaults/namespaces; never reuse a secret between environments.
- Rotate `AUTH_SESSION_SECRET` on a scheduled cadence (invalidates active sessions; safe because `TOTP_ENC_KEY` is independent).
- Rotate `BACKUP_ENCRYPTION_KEY` only after verifying retention copies can still be decrypted with the previous key version (retain old decryption key offline until older encrypted envelopes expire).
- Rotate `pms_runtime` and `pms_migrator` passwords using dual-credential/maintenance windows; never paste secrets into shell history or reports.

---

## 6. Migration Execution Procedure (`0001` through `0169`)

The repository contains **`167` paired SQL migrations** from `0001_core_identity_and_companies.up.sql` through `0169_device_assisted_communications.up.sql`.

1. **Validate target URL without connecting:**
   ```bash
   npx tsx scripts/migrate-postgres.ts --check-only --confirm-target
   ```
   Confirm output prints `Target source=MIGRATION_DATABASE_URL` (or `DIRECT_URL`) and `Target validation passed`.

2. **Apply all pending migrations under PostgreSQL advisory lock (`784512369014785210`):**
   ```bash
   npx tsx scripts/migrate-postgres.ts --confirm-target
   ```
   Confirm JSON output shows `"ok": true`, `"lockReleased": true`, `"appliedCount": 167` (fresh DB), and no errors.

3. **Verify idempotent re-run:**
   ```bash
   npx tsx scripts/migrate-postgres.ts --confirm-target
   ```
   Confirm `"appliedCount": 0` and `"skippedCount": 167`.

4. **Apply/verify role grants** from Section 2 as DB admin so `pms_runtime` and `pms_app_role` have access to all newly created tables/sequences/functions while preserving `0123`/`0160` revocations.

5. **Optional — Copy existing PGlite data into an empty staging PostgreSQL target (only if authorized synthetic/staging data exists):**
   ```bash
   # Preview safely first
   npm run supabase:migrate -- --dry-run
   # Copy & reconcile under advisory lock over direct/session :5432
   npm run supabase:migrate -- --confirm-target
   # Re-check parity only
   npm run supabase:migrate -- --reconcile-only
   ```

6. **Verify schema & migration state against `schema_migrations`:**
   ```bash
   npx tsx scripts/verify-staging.ts
   ```
   Expect `Applied migrations: PASS` (`applied=0169 (167)`), `Maker-checker CHECK constraints: PASS`, `Numeric financial precision: PASS` (`0` float columns), and `FORCE RLS on critical tables: PASS`.

---

## 7. Two-Instance Application Startup Procedure

1. **Build the production bundle once:**
   ```bash
   npm run build
   ```

2. **Start Instance A** (with `pms_runtime` in `DATABASE_URL`, `SKIP_DB_MIGRATIONS=1`, shared `AUTH_SESSION_SECRET` & `TOTP_ENC_KEY`):
   ```bash
   NODE_ENV=production PMS_PORT=3001 SKIP_DB_MIGRATIONS=1 node dist-server/entry.mjs
   ```

3. **Start Instance B** (identical secrets and DB URL, different port):
   ```bash
   NODE_ENV=production PMS_PORT=3002 SKIP_DB_MIGRATIONS=1 node dist-server/entry.mjs
   ```

4. **Verify both instances start cleanly and share state:**
   - Confirm neither instance logs `[config][fatal]` or `[dbPostgres] FATAL`.
   - Confirm `GET http://127.0.0.1:3001/api/health` and `GET http://127.0.0.1:3002/api/health` both return HTTP `200`.
   - Log in via Instance A, then call an authenticated endpoint (e.g., `GET /api/auth/status`) on Instance B using the same session cookie to confirm cross-instance session validity.
   - Verify concurrent writes across Instances A & B (idempotency keys, invoice numbering, device confirmation attribution `200`/`409`, maker-checker approval) remain consistent without duplicate rows or race errors.

---

## 8. Backup, Off-Site Replication & Independent Restore Procedure

1. **Automated backups & encrypted off-site replication:**
   - Local archives are created in `BACKUP_DIR` with SHA-256 checksums and manifest row counts.
   - When `BACKUP_REMOTE_DIR` and `BACKUP_ENCRYPTION_KEY` (>=32 chars, independent) are configured, `src/server/services/backupReplication.ts` wraps each backup in an **AES-256-GCM encrypted envelope** before writing off-site.
   - Do **not** point `BACKUP_REMOTE_DIR` at a production backup bucket from staging.
   - Set `PMS_BACKUP_RETENTION` according to your recovery policy (and verify cloud/object-store lifecycle & immutability rules externally).

2. **PostgreSQL native dump (recommended alongside app-level archives):**
   ```bash
   # Use PGPASSFILE or env-managed credentials — never put passwords on the CLI
   pg_dump --format=custom --no-owner --no-privileges --dbname="$DIRECT_URL" --file="$BACKUP_PATH/staging.dump"
   sha256sum "$BACKUP_PATH/staging.dump" > "$BACKUP_PATH/staging.dump.sha256"
   ```

3. **Independent restore drill (never restore over the active staging DB):**
   - Provision a fresh empty database `pms_restore_check`.
   - Verify checksum (`sha256sum -c staging.dump.sha256`).
   - Restore with `pg_restore --clean --if-exists --no-owner --no-privileges --dbname="$RESTORE_DIRECT_URL" "$BACKUP_PATH/staging.dump"`.
   - Re-apply role grants (Section 2).
   - Verify:
     - `SELECT MAX(version), COUNT(*) FROM schema_migrations;` matches expected (`0169`, `167`).
     - Trial balance debits equal credits (`0.0000` variance).
     - Audit chain check passes and maker-checker `CHECK` constraints exist.
     - Connect a temporary app instance to `pms_restore_check` and confirm `/api/health`, login, customer list, invoice list, and trial balance return HTTP `200`.
   - Record RTO (restore duration) and RPO (backup age) before dropping `pms_restore_check`.

---

## 9. Staging Validation Test Commands

Run against the isolated staging PostgreSQL environment once live:

```bash
# 1. Pre-flight staging verification (non-destructive; prints SET/MISSING booleans only)
npx tsx scripts/verify-staging.ts

# 2. Supabase config readiness (if Supabase is used)
npm run supabase:check

# 3. Unit tests for G2-1 / G2-2 guards (mocked clients — safe anywhere)
npx tsx tests/db/postgres-guards.test.ts

# 4. Real PostgreSQL atomic cash-sale concurrency & rollback test (disposable schema)
PMS_PG_TEST=1 \
PMS_PG_TEST_DATABASE_URL="$STAGING_TEST_DB_URL" \
PMS_PG_TEST_SCHEMA="pms_g2_test_$(date +%s)" \
PMS_PG_TEST_SCHEMA_CREATED=1 \
PMS_PG_TEST_SCHEMA_DROP=1 \
node --import tsx --test tests/printing/cash-sale-atomic.test.ts

# 5. Real PostgreSQL HTTP idempotency & multi-request check
PMS_PG_TEST=1 \
PMS_PG_TEST_DATABASE_URL="$STAGING_TEST_DB_URL" \
node --import tsx tests/pg/http-idempotency.mjs

# 6. Multi-process advisory lock verification (launch two migrate jobs concurrently)
npx tsx scripts/migrate-postgres.ts --confirm-target &
npx tsx scripts/migrate-postgres.ts --confirm-target &
wait
```

Also run the existing sequential embedded-PGlite suites in CI prior to deployment:

```bash
npm run test:node-src
npm run test:db
npm run test:accounting
npm run test:commercial
npm run test:controls
npx tsx tests/ai/ai-maker-checker.test.ts
```

---

## 10. Staging Cleanup and Rollback Procedure

### Application rollback (safe, fast)
1. Stop traffic to the new build at the staging load balancer.
2. Start the previous known-good container/build against the same database (`SKIP_DB_MIGRATIONS=1`).
3. Verify `/api/health` returns `200` on both instances.

### Database schema rollback (cautious)
- **Preferred:** Restore the pre-migration snapshot / `pg_dump` taken immediately before migrating.
- **Note on protected migrations:** `db/migrator.ts` intentionally **blocks** rolling back migrations **`0087`** and **`0088`** to protect audit retention and race-safe recovery-actor uniqueness. Do not bypass this guard.
- For additive migrations (e.g., `0169`), only execute a down script inside a verified staging backup window when no live rows depend on the new columns/statuses.

### Staging teardown
1. Stop Instances A and B and disable staging backup cron jobs.
2. Verify no active connections remain (`SELECT pid, usename, application_name FROM pg_stat_activity WHERE datname = current_database();`).
3. Drop disposable test schemas (`DROP SCHEMA pms_g2_test_... CASCADE;`) or destroy the entire isolated staging database instance and revoke staging credentials/secrets.
4. Remove staging temporary backup artifacts and confirm zero staging credentials remain in CI/CD runners.
