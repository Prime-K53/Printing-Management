# Rate Limiting & Real-Staging Verification Guide

## 1. Distributed Request Protection Topology

| Layer | Mechanism | Multi-Instance Safe? | Scope |
| --- | --- | --- | --- |
| Login / Auth brute-force | `login_attempts` PostgreSQL table (`authRoutes.ts`) | **Yes** | Per-IP+account (5 fails / 15m) & account-wide (10 fails / 15m) |
| General API & `/api/auth` HTTP throttling | `src/server/rateLimiter.ts` (bounded `20,000` buckets) | **No** (per-process) | Per-instance safety net |
| Edge / WAF (Required for multi-instance prod) | Cloud Armor / Cloudflare WAF / Nginx `limit_req` | **Yes** | Global across all app instances |

No Redis cluster is provisioned or required solely for rate limiting when an edge WAF is placed in front of the service.

### Recommended Edge / WAF Rules (Multi-Instance Production)
- **`/api/auth/*`**: `30 req / 15 min / client IP` (action: `429`, `Retry-After: 900`).
- **`/api/uploads`**: `30 req / min / client IP` (protects body parsing & storage egress).
- **`/api/*` (general)**: `600 req / min / client IP` (or tighter for unauthenticated `/verify*`: `90 req / min / IP`).
- Forward `X-Forwarded-For` from the load balancer only, and set `TRUST_PROXY=1` on every Node instance so Express `req.ip` and `auth.ts:getClientIp` agree.
- **Verification test:** send 35 sequential `POST /api/auth/login` requests across at least 2 app instances from the same test client IP and confirm `429` triggers at the edge threshold without bypass.

## 2. Operator Provisioning Checklist (Real Staging)

Provision an **isolated TEST/staging environment** (never production):
1. Native PostgreSQL 15/16+ database (plus PgBouncer transaction pooler endpoint if used in production).
2. Dedicated TEST Supabase project with:
   - `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_DB_URL`
   - Private Storage bucket (`public = false`) assigned to `SUPABASE_STORAGE_BUCKET`
   - Automated backups & Point-in-Time Recovery (PITR) enabled
3. Independent CSPRNG secrets (`>= 32` random bytes each): `AUTH_SESSION_SECRET`, `TOTP_ENC_KEY` (and optionally `CONTRACT_SIGNING_SECRET`, `DOCUMENT_SHARE_SECRET`, `QR_TOKEN_KEY`).
4. `APP_URL` (HTTPS staging URL), `DATABASE_SSL_REJECT_UNAUTHORIZED=true`, `TRUST_PROXY=1`.
5. Optional if testing outbound email: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`.

## 3. Exact Verification Commands (Once Staging Credentials Are Set)

```bash
# 1. Read-only Supabase Storage privacy, RLS, FORCE RLS, grants, SECURITY DEFINER & migration_batches check
npx tsx scripts/check-supabase.ts

# 2. Native PostgreSQL migration suite (requires explicit test opt-in; use STAGING DB only!)
PMS_PG_TEST=1 TEST_DATABASE_URL="$STAGING_PG_URL" npx tsx tests/db/migration-suite.ts

# 3. Pre-production readiness & business recovery exercise
npx tsx tests/security/preprod-readiness.test.ts
```

## 4. Managed PITR Drill (Staging Only)

1. Record the current UTC timestamp (`T0`) and note the row counts of `companies`, `invoices`, `journal_transactions`, `inventory_lots`, `attachments`, and `audit_log`.
2. Post a benign staging test marker journal/note and upload one test attachment (`T1`).
3. Restore the database via the provider console (e.g., Supabase PITR / managed backup) to `T0` into a **separate new staging database** (never overwrite primary).
4. Point a staging instance at the restored database, run `npx tsx scripts/check-supabase.ts`, verify:
   - Test marker at `T1` is absent (confirming true point-in-time rollback, RPO = measured delta).
   - Trial balance difference = `0.0000`, FIFO lots non-negative, `audit_chain.ok = true`, `INV-PEP-1001` still separately classified if seeded.
   - Attachments download cleanly and pass SHA-256 check.
5. Record elapsed **RTO** (decision → verified healthy app) and **RPO** (`T1 - T0` or provider lag), then destroy the temporary clone when signed off.
