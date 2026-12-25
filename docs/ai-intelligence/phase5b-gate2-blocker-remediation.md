# Prime ERP — Phase 5B Gate 2 Blocker Remediation Report

**Final Gate 2 Verdict:** **`BLOCKED`**  
*(External PostgreSQL staging and two-instance runtime validation have NOT yet been executed. Code-level preparation defects G2-1 and G2-2 are remediated and unit-tested locally with mocked clients.)*

---

## 1. Exact Files Changed / Added

| File | Change Type | Purpose |
|---|---|---|
| `src/server/dbPostgres.ts` | Modified | **G2-2:** Added `verifyPostgresRuntimeIsolation` and `queryPostgresRolePrivileges` to verify `rolsuper`/`rolbypassrls` on both the connected role and `pms_app_role`, probe `SET LOCAL ROLE pms_app_role`, skip automatic DDL role grants in production, and fail closed on production startup if isolation cannot be established. **G2-1:** Added `runMigrationsWithAdvisoryLock`, `isTransactionPoolerConnection`, `AdvisoryLockReleaseError`, and `PMS_MIGRATION_ADVISORY_LOCK_ID` (`784512369014785210`) to serialize migrations on a single pinned connection, reject transaction-mode poolers (`:6543` / `pgbouncer=true`), destroy the pooled client via `release(true)` if unlock fails, and end the pool on startup failure. |
| `scripts/migrate-postgres.ts` | Added | Dedicated pre-deployment PostgreSQL migration runner (`--check-only`, `--confirm-target`, `--target-version`) intended for direct/session `:5432` connections with `SKIP_DB_MIGRATIONS=1` on app instances. Blocks missing URLs, placeholder passwords, transaction poolers, non-local targets without `--confirm-target`, and non-local `NODE_ENV=test` targets without `PMS_PG_TEST=1`. Never logs connection strings or secrets. |
| `scripts/supabase-migrate.ts` | Modified | Updated schema migration step to use `runMigrationsWithAdvisoryLock` (and destroy client via `release(true)` if unlock fails) instead of an unlocked `migrateUp` call. |
| `tests/db/postgres-guards.test.ts` | Added | 14 mocked-client unit/regression tests covering G2-2 role/RLS fail-closed guards, G2-1 advisory locking/unlocking/error cleanup, transaction pooler rejection, and pre-deploy target validation. |
| `docs/ai-intelligence/phase5b-postgresql-staging-runbook.md` | Added | Full isolated PostgreSQL staging deployment, least-privilege roles, pooler vs direct/session guidance, env var names (no values), `0001→0169` migration procedure, two-instance startup, encrypted off-site backups & independent restore, secret rotation, cleanup/rollback, and validation suite commands. |
| `docs/ai-intelligence/phase5b-gate2-blocker-remediation.md` | Added | This remediation status report. |

No business logic, financial calculations, RLS policies, existing database constraints, or embedded PGlite local dev/test support were altered or weakened. Phase 6 was not started.

---

## 2. Safeguards Implemented

### G2-2 — RLS Fail-Closed Protection (`src/server/dbPostgres.ts`)
- Queries `pg_roles` for `current_user` (`rolsuper`, `rolbypassrls`) and `pms_app_role`.
- Probes `BEGIN; SET LOCAL ROLE pms_app_role; ... ROLLBACK;` and inspects the effective role's `rolsuper`/`rolbypassrls` flags.
- **Unconditionally rejects** (all environments) if `pms_app_role` or the effective role after `SET LOCAL ROLE pms_app_role` has `SUPERUSER` or `BYPASSRLS`.
- **Fails closed in production** (`config.isProduction === true`) if:
  - `pms_app_role` cannot be assumed (no silent fallback and no automatic role-grant DDL in production), OR
  - the connected runtime role has `SUPERUSER` or `BYPASSRLS`, OR
  - effective role privileges cannot be verified from `pg_roles`.
- **Preserves safe dev/test mode** (`!config.isProduction`): logs explicit warnings when connected with an elevated dev role or when `pms_app_role` cannot be assumed (and supports `allowPrivilegedDevRole: false` to enforce strict mode in staging/test harnesses).

### G2-1 — Migration Concurrency Safety (`src/server/dbPostgres.ts`, `scripts/migrate-postgres.ts`, `scripts/supabase-migrate.ts`)
- Preferred deployment architecture is documented and implemented: run `scripts/migrate-postgres.ts --confirm-target` once over direct/session `:5432`, then start all backend instances with `SKIP_DB_MIGRATIONS=1`.
- Automatic migrations (when `SKIP_DB_MIGRATIONS !== '1'`) now acquire session-scoped `pg_advisory_lock(784512369014785210)` on the single pinned `bootClient`, execute `migrateUp`, and always execute `pg_advisory_unlock` in `finally`.
- Rejects transaction-mode pooler URLs (`pooler.supabase.com:6543`, `pgbouncer=true`) before issuing any SQL.
- If `pg_advisory_unlock` fails, flags `advisoryLockReleaseFailed = true` so the caller passes `release(true)` to destroy the client rather than returning a potentially locked session to the pool.
- Preserves primary migration errors if both migration and unlock fail.

---

## 3. Tests Actually Executed (This Environment)

| Command / Check | Scope | Result |
|---|---|---|
| `npx --yes tsx tests/db/postgres-guards.test.ts` | Mocked `PgPoolClient` unit tests for G2-2 (8 cases) and G2-1 / target validator (6 cases) | **PASS** (`14/14`) |
| `npx --yes tsx scripts/migrate-postgres.ts --check-only` (no URL set) | Verifies CLI fails closed with exit `1` when migration URL is absent | **PASS** (`exit=1`, clear error, no secret printed) |
| `npm run test:node-src` | Shared math & POS reporting unit tests | **PASS** (`10/10`) |
| `compile_applet` (`vite build` + `esbuild`) | Full client + server build | **PASS** |
| `lint_applet` (`tsc --noEmit`) | Full TypeScript typecheck | **PASS** |

*Previously executed in Gate 2 audit (unchanged codebase areas):* PGlite migration suite (`0001→0169`, `167` migrations, `329` tables, `0` float columns), accounting foundation (`10/10`), commercial financial (`8/8`), finance controls (`11/11`), AI maker-checker (`17/17`), and isolated backup restore drill of `.data/backups/pms-backup-2026-12-25T10-36-56-652Z.tar`.

---

## 4. Tests That Still Require a Real PostgreSQL Staging Environment

None of the following have been claimed as passed because no external PostgreSQL server or multi-instance runtime exists in this AI Studio container:

1. Live `verifyPostgresRuntimeIsolation` execution against PostgreSQL 15+ using both `pms_runtime` (`NOSUPERUSER NOBYPASSRLS`) and negative tests with a superuser / `BYPASSRLS` role.
2. Live multi-process advisory lock contention test (`scripts/migrate-postgres.ts` launched concurrently from two processes against a real `:5432` PostgreSQL database).
3. Full `0001→0169` migration apply, idempotent re-run, and `scripts/verify-staging.ts` against external PostgreSQL.
4. Real PostgreSQL concurrency tests: `tests/printing/cash-sale-atomic.test.ts` and `tests/pg/http-idempotency.mjs`.
5. Two independent backend instances (`SKIP_DB_MIGRATIONS=1`, shared `AUTH_SESSION_SECRET` / `TOTP_ENC_KEY`) sharing the same staging PostgreSQL database — including cross-instance sessions, concurrent invoice numbering, idempotency, maker-checker approval, and device confirmation attribution (`200`/`409`).
6. Live `pg_dump` / `pg_restore` drill and encrypted off-site replication verification against an authorized staging `BACKUP_REMOTE_DIR`.
7. Real transaction-pooler (`:6543` / PgBouncer) runtime traffic verification after pre-deployment `:5432` migration.

---

## 5. Remaining Blockers (Why Status Remains `BLOCKED`)

| Blocker | Current State | Required to Unblock |
|---|---|---|
| **External PostgreSQL staging database** | Not provisioned (`DATABASE_URL` / `DIRECT_URL` unset; no `psql`/`pg_dump`/`pg_restore`/`docker` in container) | Provision isolated PG 15+ staging DB + roles per runbook Sections 1–2 |
| **Two-instance shared-DB runtime** | Not available in single-container preview | Launch Instances A & B with `SKIP_DB_MIGRATIONS=1` against staging DB per runbook Section 7 |
| **Production-grade secrets & rotation** | `AUTH_SESSION_SECRET`, `TOTP_ENC_KEY`, `BACKUP_ENCRYPTION_KEY` not set | Provision independent CSPRNG secrets (>=32 chars) in staging secrets manager |
| **Off-site encrypted backup target** | `BACKUP_REMOTE_DIR` unconfigured (`lastOffsiteStatus: "unconfigured"`) | Authorize and configure an isolated encrypted off-site destination and execute independent restore drill |
| **Optional Mode B providers / fallback AI** | `SMTP_*`, `TWILIO_*`, `OPENAI_API_KEY` not set | Only required if automated server-side messaging or OpenAI fallback is enabled (not required for device-assisted messaging) |
| **Physical-device handoffs** | Not tested on physical iOS/Android/desktop messaging apps | Verify native WhatsApp/SMS/Email handoffs on target employee devices |

**Verdict:** **`BLOCKED`** — Do not mark Phase 5B Gate 2 as passed or cut over to production until all real PostgreSQL staging, two-instance, and off-site backup restore checks in `docs/ai-intelligence/phase5b-postgresql-staging-runbook.md` pass with recorded evidence.
