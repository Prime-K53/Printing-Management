# PrintFlow Manager — Phase 2B-1.3: Secure External PostgreSQL Concurrency Verification Setup

**Date:** 2026-12-25  
**Scope:** Test-harness portability, production-database safety gates, cleanup documentation, and a safe GitHub Actions workflow.  
**Unchanged:** Payment logic, migrations, production configuration, and Phase 2B-2 (not started). Zero external databases were contacted or modified during this task.

---

## 1. Test-Suite Portability & Real-PG Bug Fixed

`tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` runs completely independently outside Google AI Studio on Node.js `>= 20` using only `pg`, `tsx`, `db/migrator.ts`, and `src/server/services/subscriptionService.ts` (type-only imports from `@electric-sql/pglite` and `dbPostgres.ts` are erased at runtime).

- **Critical portability bug caught & fixed:** Previously, line 137 passed `pg.Pool` directly to `migrateUp(pool as any, ...)`. However, `db/migrator.ts` requires `exec()` and executes `BEGIN; ... COMMIT;` across sequential calls, which would fail or split transactions across pool connections on real PostgreSQL. It now checks out a **single dedicated `PoolClient`**, wraps it with a `SqlExecutor` adapter (`exec` + `query`), and serializes migrations with `pg_advisory_lock(1702130, 1)`.
- **Zero PGlite fallback:** There is zero runtime import of `@electric-sql/pglite`. When `TEST_POSTGRES_URL` is unset:
  - Locally: prints explicit `SKIPPED` notice and exits `0`.
  - In CI (`REQUIRE_TEST_POSTGRES=1`): throws an error and exits `1` so misconfiguration never silently passes.

---

## 2. Independent Connections & Distinct Backend PIDs

- Startup probe checks out two independent `PoolClient`s and asserts `pidA !== pidB` before running migrations.
- **All 6 concurrency scenarios** (including Scenario 4, hardened in this phase) synchronize overlapping transactions with `createBarrier()` and assert `new Set(pids).size === expectedParties`:
  1. Two different valid payment references on the same invoice (2 PIDs)
  2. Two simultaneous requests with the same `Idempotency-Key` and identical normalized payload (2 PIDs)
  3. Two simultaneous requests with the same `Idempotency-Key` and different payloads (2 PIDs)
  4. Two different submissions racing approval against the same invoice + DB partial unique index checks (2 PIDs)
  5. Simultaneous duplicate payment references across two companies (2 PIDs)
  6. Three-way concurrent approval retries on the same submission (3 PIDs)

---

## 3. Data Isolation & Safe Cleanup

- Every run generates a random 8-hex-character `runTag` and namespaces all created users (`pg_conc_<runTag>`), companies (`pg-conc-<label>-<runTag>`), emails, storage keys, payment references, and idempotency keys. Repeated runs against a disposable test database will not collide.
- **Why row-level cleanup is intentionally NOT performed:**
  - `subscription_audit_events` enforces an append-only trigger (`trg_sub_audit_immutable`) blocking `DELETE`/`UPDATE`.
  - Foreign keys across subscriptions, invoices, payments, and companies use `ON DELETE RESTRICT`.
  - Full teardown must happen by **dropping/recreating the disposable test database** (or destroying the ephemeral CI service container), never by disabling audit triggers.
- **Why separate PostgreSQL schemas are not used for migrations:**
  - Existing migrations (`0001`, `0008`, `0012`, `0013`, `0019`–`0027`, etc.) issue `GRANT ... IN SCHEMA public TO pms_app_role` and `SET search_path = public`. Running them into a dedicated disposable **database** keeps all migrations untouched and authentic.
- Connection pool cleanup (`await pool.end()`) always runs inside `finally`.

---

## 4. Production Database & Explicit Disposable-DB Protection

Before **any** migration or write occurs, `phase2b1-payment-concurrency.pg.test.ts` enforces:

1. **Explicit opt-in:** Requires `TEST_POSTGRES_DISPOSABLE_CONFIRMED=true`.
2. **Endpoint comparison:** Parses `TEST_POSTGRES_URL` and blocks matching `(hostname, port, database)` against `DATABASE_URL` and `SUPABASE_DB_URL` (ignoring query-string differences such as `sslmode`).
3. **Supabase project-ref blocking:** Extracts the project ref from both direct (`db.<ref>.supabase.co`) and pooler (`postgres.<ref>@...pooler.supabase.com`) URLs and blocks any match against `SUPABASE_URL` or `PRODUCTION_SUPABASE_PROJECT_REF` (comma-separated).
4. **Supabase host deny-by-default:** Rejects any `*.supabase.co` or `*.pooler.supabase.com` target unless `ALLOW_DISPOSABLE_SUPABASE_TEST=true` **and** the ref does not match any blocked ref.
5. **Post-connect disposable DB check:**
   - Always refuses `current_database()` matching `prod`, `production`, `live`, or `main`.
   - Requires `current_database()` to match `TEST_POSTGRES_EXPECTED_DB` (if set) or a disposable naming pattern (`test`, `ci`, `disposable`, `ephemeral`, `sandbox`, `local`).
   - Refuses to migrate a non-empty `public` schema that lacks `schema_migrations`.
6. **Secret redaction:** `redactSecrets()` scrubs any `postgres://`, `postgresql://`, or `http(s)://` URL from error output. Credentials, usernames, and connection strings are never logged.

### Local Pre-Connect Safety Gate Verification (Zero External Connections)
All 6 negative safety checks executed cleanly offline:
- Unset `TEST_POSTGRES_URL` → `SKIPPED`, exit `0`
- `REQUIRE_TEST_POSTGRES=1` with unset URL → exits non-zero (`REQUIRED CHECK FAILED`)
- Missing `TEST_POSTGRES_DISPOSABLE_CONFIRMED=true` → `SAFETY STOP`
- Endpoint matching `DATABASE_URL` (different query params) → `SAFETY STOP`
- Ref matching `SUPABASE_URL` (synthetic URL) → `SAFETY STOP`
- Supabase host without `ALLOW_DISPOSABLE_SUPABASE_TEST=true` → `SAFETY STOP`

Also verified: `tsc --noEmit` (**PASS**), `vite build && esbuild` (**PASS**).

---

## 5. Exact Local Execution Commands

### Option A — Disposable Docker PostgreSQL 16 (Recommended)
```bash
# 1. Start a fresh ephemeral PostgreSQL 16 container
docker run --rm --name pms-pg-test \
  -e POSTGRES_USER=pms_test \
  -e POSTGRES_PASSWORD=pms_test_local_only \
  -e POSTGRES_DB=pms_test_disposable \
  -p 5432:5432 \
  -d postgres:16

# 2. Wait until ready
docker exec pms-pg-test pg_isready -U pms_test -d pms_test_disposable

# 3. Run the 6-scenario real multi-connection PostgreSQL concurrency suite
TEST_POSTGRES_URL="postgresql://pms_test:pms_test_local_only@localhost:5432/pms_test_disposable" \
TEST_POSTGRES_DISPOSABLE_CONFIRMED=true \
TEST_POSTGRES_EXPECTED_DB=pms_test_disposable \
REQUIRE_TEST_POSTGRES=1 \
  npx tsx tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts

# 4. Destroy container (complete cleanup)
docker stop pms-pg-test
```

### Option B — Local PostgreSQL Installation
```bash
createdb pms_test_disposable

TEST_POSTGRES_URL="postgresql://<local_user>:<local_pass>@localhost:5432/pms_test_disposable" \
TEST_POSTGRES_DISPOSABLE_CONFIRMED=true \
TEST_POSTGRES_EXPECTED_DB=pms_test_disposable \
REQUIRE_TEST_POSTGRES=1 \
  npx tsx tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts

dropdb pms_test_disposable
```

---

## 6. GitHub Actions Workflow & Required Secrets

Added **`.github/workflows/phase2b1-pg-concurrency.yml`** (existing `.github/workflows/ci.yml` was left untouched):

1. **Default job — `ephemeral-postgres` (runs on PRs touching subscription/payment/migration files & default manual dispatch):**
   - Spins up a brand-new `postgres:16` service container (`pms_test_disposable`) destroyed automatically at job end.
   - **Required secrets:** **NONE.** Zero external credentials, zero production access.
   - Supports both `pnpm` (if `pnpm-lock.yaml` exists) and `npm`.
2. **Optional manual job — `external-disposable-postgres` (`workflow_dispatch` with `use_external_secret: true` only):**
   - Bound to GitHub Environment **`disposable-postgres-test`** (configure required reviewers in GitHub Settings → Environments if desired).
   - **Required secrets (in `disposable-postgres-test` environment):**
     - `TEST_POSTGRES_URL` — disposable non-production PostgreSQL connection string
     - `TEST_POSTGRES_EXPECTED_DB` — exact expected `current_database()` name
   - **Recommended guard secrets (for automatic production-block checks):**
     - `DATABASE_URL` — production DB URL (blocked if matched; never printed)
     - `SUPABASE_DB_URL` — production Supabase DB URL (blocked if matched)
     - `SUPABASE_URL` — production Supabase API URL (project ref extracted and blocked)
     - `PRODUCTION_SUPABASE_PROJECT_REF` — comma-separated list of production Supabase project refs to block
   - **Optional environment variable:**
     - `ALLOW_DISPOSABLE_SUPABASE_TEST` — leave `false` (default); set to `true` only if `TEST_POSTGRES_URL` points to a dedicated disposable non-production Supabase project.

*Secret hygiene:* No secrets are written to source files, frontend code, `.env` files, HTTP endpoints, or logs.

---

## 7. Remaining Infrastructure Requirements to Close Phase 2B-1

To promote Phase 2B-1 from **BLOCKED / PASS WITH LIMITATIONS** to an unconditional **PASS**:
1. Push the repository (including `.github/workflows/phase2b1-pg-concurrency.yml`) to GitHub and let the **`ephemeral-postgres`** job execute all 6 scenarios — **or** run Option A locally with Docker PostgreSQL 16.
2. Confirm all 6 scenarios pass with distinct backend PIDs, single invoice settlement, single 30-day subscription extension, zero duplicate approvals, and exact audit-event counts.
3. Optional: also trigger `external-disposable-postgres` against a dedicated disposable cloud PostgreSQL instance if cloud pooler/SSL behavior (e.g., PgBouncer transaction pooling) needs verification.

*Phase 2B-2 has NOT been started.*
