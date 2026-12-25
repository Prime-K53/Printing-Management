# PrintFlow Manager — Phase 2B-1.4: Final Real PostgreSQL Acceptance Report

**Date:** 2026-12-25  
**Repository Root:** `C:\Users\Rhonald Chiwatu\Desktop\Projects\Printing Management`  
**Environment:** Local Windows machine (Node.js `v24.22.1`, pnpm `12.14.0`)  
**Final Verdict:** **`BLOCKED`**

A disposable local PostgreSQL 16 instance could not be started on this machine because neither Docker/Podman nor a local PostgreSQL installation is present. No production or shared database was contacted, and no real PostgreSQL concurrency pass is claimed.

---

## 1. Pre-Execution Inspection & Policy Verification

Inspected files (no application code modified):
- `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts`
- `db/migrator.ts`
- `.github/workflows/phase2b1-pg-concurrency.yml`
- `docs/subscriptions/phase2b1-3-external-postgres-test-setup.md`
- `db/migrations/0163_subscription_foundation.up.sql`
- `db/migrations/0170_subscription_payment_integrity.up.sql`

### Payment-Reference & Idempotency Uniqueness Policy
- **Payment reference (`normalized_reference`):** Defined as a **global** unique index `uq_sub_pay_normalized_ref` on `subscription_payment_submissions (normalized_reference)` (`0163_subscription_foundation.up.sql:347-348`), also enforced at the service layer (`src/server/services/subscriptionService.ts:1297`). Scenario 5 correctly tests that two different companies submitting the same normalized bank/mobile-money reference result in 1 accepted and 1 `409 DUPLICATE_PAYMENT_REFERENCE`.
- **Idempotency key (`idempotency_key`):** Defined as a **company-scoped** partial unique index `uq_sub_pay_company_idempotency` on `(company_id, idempotency_key) WHERE idempotency_key IS NOT NULL` (`0170_subscription_payment_integrity.up.sql:41-43`).

### Safety Gate Check (No DB Connection)
Verified that missing `TEST_POSTGRES_URL` with `REQUIRE_TEST_POSTGRES=1` fails loudly instead of silently skipping:

```powershell
$env:REQUIRE_TEST_POSTGRES="1"; $env:TEST_POSTGRES_URL=""; npx tsx tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts
```

- **Exit code:** `1`
- **Output:** `PostgreSQL concurrency test FAILED: REQUIRED CHECK FAILED: TEST_POSTGRES_URL is not set. Real multi-connection PostgreSQL concurrency was NOT executed in this environment.`

---

## 2. Local Disposable PostgreSQL Availability

| Check | Result |
| --- | --- |
| `docker` on `PATH` | **MISSING** |
| `C:\Program Files\Docker` | Empty directory (Docker Desktop not installed) |
| Docker Desktop executable | **MISSING** |
| `podman` / WSL distros | **MISSING** / none installed |
| `psql`, `postgres`, `initdb`, `pg_ctl` on `PATH` | **ALL MISSING** |
| Windows services matching `postgres`/`docker`/`podman` | None |
| TCP `127.0.0.1:5432` | Closed (`TcpTestSucceeded: False`) |
| `TEST_POSTGRES_URL` env var | Unset |
| GitHub CLI (`gh`) | Available (`C:\Program Files\GitHub CLI\gh.exe`), authenticated as `Prime-K53` with `repo` and `workflow` scopes |
| Git remote `origin` | `https://github.com/Prime-K53/Printing-Management.git` |

No database connections were made. No credentials were accessed, printed, or stored.

---

## 3. Six-Scenario Real PostgreSQL Concurrency Matrix

| # | Scenario | Required Verification | Real PG Status | Backend PIDs |
| --- | --- | --- | --- | --- |
| 1 | Two different valid payment references competing for the same invoice | 2 distinct PIDs, 1 accepted, 1 `409 PAYMENT_ALREADY_PENDING`, 1 `PAYMENT_SUBMITTED` audit | **BLOCKED (NOT EXECUTED)** | N/A |
| 2 | Concurrent requests with same `Idempotency-Key` and identical normalized payload | 2 distinct PIDs, 1 created, 1 `idempotentReplay: true`, same submission ID, 1 audit | **BLOCKED (NOT EXECUTED)** | N/A |
| 3 | Concurrent requests with same `Idempotency-Key` and different payloads | 2 distinct PIDs, 1 accepted, 1 `409 IDEMPOTENCY_KEY_CONFLICT`, 1 audit | **BLOCKED (NOT EXECUTED)** | N/A |
| 4 | Competing payment approvals against the same invoice | 2 distinct PIDs, 1 settled, 1 `409`, DB unique indexes block 2nd pending/approved row, 1 30-day extension, 1 `PAYMENT_APPROVED` & 1 `SUBSCRIPTION_ACTIVATED` audit | **BLOCKED (NOT EXECUTED)** | N/A |
| 5 | Duplicate payment references across different companies | 2 distinct PIDs, 1 accepted, 1 `409 DUPLICATE_PAYMENT_REFERENCE` (matches global `uq_sub_pay_normalized_ref`), 1 total `PAYMENT_SUBMITTED` audit | **BLOCKED (NOT EXECUTED)** | N/A |
| 6 | Three concurrent approval retries for the same payment | 3 distinct PIDs, 1 fresh approval, 2 `idempotentReplay: true`, 1 30-day extension, 1 `PAYMENT_APPROVED` & 1 `SUBSCRIPTION_ACTIVATED` audit | **BLOCKED (NOT EXECUTED)** | N/A |

*PGlite tests are NOT counted as proof of real multi-connection PostgreSQL concurrency.*

---

## 4. Regression Checks Executed

| Command | Result | Output Summary |
| --- | --- | --- |
| `npx tsx tests/subscriptions/phase2b1-payment-integrity.test.ts` | **PASS** | `ALL 11 PHASE 2B-1 PAYMENT INTEGRITY TESTS PASSED.` (migrations `0170` & `0171` up/down/up, amount/evidence validation, approval defense-in-depth, single settlement & duplicate-ref rejection, atomic rollback, full idempotency fingerprint & normalization). |
| `npx tsx tests/subscriptions/subscription-phase1.test.ts` | **PASS** | `ALL 13 SUBSCRIPTION PHASE 1 TESTS PASSED.` (migration `0163` up/down, demo exemptions, Super Admin bootstrap, 14-day trial, RBAC, manual payment flow, resource/seat limits, 7-day grace/read-only, proration math, RLS). |
| `pnpm lint` (`tsc --noEmit`) | **PASS** | Exit code `0`, zero TypeScript errors. |
| `pnpm build` | **PASS** | `vite build` built `dist/` in `53.79s`; `esbuild` bundled `dist-server/entry.mjs` (`6.4mb`) in `2529ms`. |
| Real PG concurrency suite | **BLOCKED** | Not executed due to missing Docker and local PostgreSQL. |
| Server startup/health smoke test | **SKIPPED** | Not run (no disposable PostgreSQL database available in this environment). |

---

## 5. Cleanup

No disposable container, database, or PostgreSQL pool was created, so no teardown was required. Pre-existing working-tree changes were preserved (only this report was updated).

---

## 6. Unblocking Options to Reach Final `PASS`

### Option A — GitHub Actions `ephemeral-postgres` (Recommended — zero secrets, already authenticated)
`gh` CLI is already logged into `Prime-K53` with `repo` and `workflow` scopes, and `.github/workflows/phase2b1-pg-concurrency.yml` is ready:
1. Commit and push the Phase 2B-1 branch/changes to `origin`.
2. Let the PR/workflow trigger (or run `gh workflow run phase2b1-pg-concurrency.yml`) with `use_external_secret=false`.
3. Verify the `ephemeral-postgres` job runs all 6 scenarios against `postgres:16` (`pms_test_disposable`) and prints:
   `ALL 6 REAL POSTGRESQL MULTI-CONNECTION CONCURRENCY SCENARIOS PASSED.`

### Option B — Install Docker Desktop or PostgreSQL 16 locally
Install Docker Desktop (or local PostgreSQL 16), start a disposable `pms_test_disposable` database, and run `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` with `TEST_POSTGRES_URL`, `TEST_POSTGRES_DISPOSABLE_CONFIRMED=true`, `TEST_POSTGRES_EXPECTED_DB=pms_test_disposable`, and `REQUIRE_TEST_POSTGRES=1`.

---

## 7. Remaining Phase 2B-1 Blockers

- **Single blocker:** Real multi-connection PostgreSQL execution of the 6 concurrency scenarios in `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts`.
- **Phase 2B-2 has NOT been started.**
