# PrintFlow Manager — Phase 2B-1.6: CI Failure Baseline Comparison Report

**Date:** 2026-12-25  
**Mode:** Strictly READ-ONLY investigation (no code, migrations, tests, PR state, or unrelated working-tree files modified).  
**PR:** `#1` (`test/phase2b1-postgres-acceptance` → `main`)  
**Exact Base Commit SHA (`main` / `origin/main`):** `033ab9656d8558d66df2468cda35ab019ad65814`  
**Tested PR Commit SHA (`CI` run `51797428903` & `PG 16` run `51797428911`):** `84ee0d16402e3d9c1bbddda92530d5ebb931517f`  
**Latest PR HEAD (acceptance report doc commit):** `f9f87d7472c74d6b4bc230b052e7ca3255b88317`  
**Final Recommendation:** **`SAFE TO MERGE`** (0 introduced failures; all 19/19 CI failures reproduced identically on base `033ab96`; all Phase 2B-1, Phase 1, and real PostgreSQL 16 concurrency checks pass).

---

## 1. Runtime & Environment Comparison

| Environment | OS / Runner | Node.js | pnpm | Scope |
| --- | --- | --- | --- | --- |
| GitHub Actions `CI` (`run 51797428903`) | `ubuntu-latest` (runner `2.338.2`) | `v20.20.2` | `12.x` (`pnpm/action-setup@v4`) | Full 164-file `pnpm test` (`145 passed, 19 failed, 0 timed out`) |
| Local detached base worktree (`033ab96`) | Windows | `v24.22.1` | `12.14.0` (`pnpm install --frozen-lockfile --prefer-offline`) | All 19 CI-failing test files (`0 passed, 19 failed`) |
| GitHub Actions `ephemeral-postgres` (`run 51797428911`) | `ubuntu-latest` + `postgres:16` | `v20.x` | `12.x` | Real PostgreSQL `16.16` 6-scenario concurrency suite (`PASS` in `52s`) |

No production credentials or secrets were copied into the temporary worktree.

---

## 2. Summary of Comparison

- **Total CI failures (`run 51797428903`):** `19` (out of `164` files; `145` passed)
- **`PRE-EXISTING`:** **`19`** — every single failure reproduced on the exact base commit `033ab9656d8558d66df2468cda35ab019ad65814` with the same test name, same line number, same error code, and same error message.
- **`INTRODUCED`:** **`0`**
- **`ENVIRONMENTAL`:** **`0`** *(Note: the two `/admin/health` `503 !== 200` failures are triggered by missing `.data/` directories in fresh test environments on **both** CI Linux and local Windows, so they are deterministic `PRE-EXISTING` failures against base.)*
- **`FLAKY`:** **`0`**
- **`UNVERIFIED`:** **`0`**

---

## 3. Complete 19-Failure Comparison Matrix

| # | Test File | Test / Location | Failure Type | CI Error (`84ee0d1`) | Base Worktree Error (`033ab96`) | Classification |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `tests/ai/ai-financial-domains.test.ts` | `customer_wallet domain reads seeded wallet + verifies claim, blocks NoAccess` (19/20 pass) | Assertion | `true !== false` | Identical: `19 passed, 1 failed`; `true !== false` | **PRE-EXISTING** |
| 2 | `tests/bi/bi-reconciliation.test.ts` | `main` line `37` | Assertion | `GET /admin/health` returned `503 !== 200` (missing `.data/pms-pg`, `.data/attachments`, `.data/backups`, `LOCAL_BACKUP_UNHEALTHY`) | Identical at line `37`: `503 !== 200` with same degraded checks | **PRE-EXISTING** |
| 3 | `tests/commercial/customer-rename-propagation.test.ts` | `main` line `243` | Assertion | `expected document in /api/documents` (`undefined == true`) | Identical at line `243`: `expected document in /api/documents` | **PRE-EXISTING** |
| 4 | `tests/db/phase3-supabase-migration.test.ts` | Migration seed insert | DB constraint | `subscription_entitlements` duplicate PK (`core.gl_integrity`) | Identical: `constraint: 'subscription_entitlements_pkey'`, `core.gl_integrity` | **PRE-EXISTING** |
| 5 | `tests/documents/documents-and-invoicing.test.ts` | 3/8 failed: `Unified Documents`, `Workflow Invoicing`, `Branch Billing & Documents` | Assertion / API 400 | `Expected seeded invoice in /api/documents`; 2× `400 SCHOOL_LOCATION_REQUIRED` | Identical: `Summary: 5/8 passed, 3 failed` with exact same 3 messages | **PRE-EXISTING** |
| 6 | `tests/documents/pdf-standards-matrix.test.ts` | School customer fixture `INSERT` | DB trigger `23514` | `enforce_school_customer_location() line 7 at RAISE` | Identical: `code: '23514'`, `enforce_school_customer_location() line 7 at RAISE` | **PRE-EXISTING** |
| 7 | `tests/integration/phases-4-11.test.ts` | `P11: Health check` (31/32 pass) | Assertion | `503 !== 200` | Identical: `Total: 32, Passed: 31, Failed: 1`; `503 !== 200` | **PRE-EXISTING** |
| 8 | `tests/inventory/authoritative-costing.test.ts` | `main` line `86` | Assertion / API 400 | `400 SCHOOL_LOCATION_REQUIRED` (`400 !== 201`) | Identical at line `86`: `400 SCHOOL_LOCATION_REQUIRED` | **PRE-EXISTING** |
| 9 | `tests/inventory/variant-bom-and-stationery-units.test.ts` | `main` line `88` | Assertion / API 400 | `400 SCHOOL_LOCATION_REQUIRED` (`400 !== 201`) | Identical at line `88`: `400 SCHOOL_LOCATION_REQUIRED` | **PRE-EXISTING** |
| 10 | `tests/migration/slowbooks-migration.test.ts` | `main` line `665` | Assertion / API 400 | `Dry-run failed: INVALID_SOURCE_PATH` (`400 !== 200`) | Identical at line `665`: `INVALID_SOURCE_PATH` (`400 !== 200`) | **PRE-EXISTING** |
| 11 | `tests/printing/completion-receipt-and-contract-pdf.test.ts` | `fundContractFromWallet` line `694` | Service error `400` | `ADVANCE_REQUIRED_FOR_CONTRACT_FUNDING` at `printingRecordsService.ts:694` | Identical at `printingRecordsService.ts:694`: `ADVANCE_REQUIRED_FOR_CONTRACT_FUNDING` | **PRE-EXISTING** |
| 12 | `tests/printing/contract-signature-approval.test.ts` | Both tests (`0/2 pass`), `fundContractFromWallet` line `694` | Service error `400` | `ADVANCE_REQUIRED_FOR_CONTRACT_FUNDING` at `printingRecordsService.ts:694` | Identical (both tests): `ADVANCE_REQUIRED_FOR_CONTRACT_FUNDING` at line `694` | **PRE-EXISTING** |
| 13 | `tests/printing/exam-batch-group-resolution.test.ts` | School customer fixture `INSERT` | DB trigger `23514` | `enforce_school_customer_location() line 7 at RAISE` | Identical: `code: '23514'`, `enforce_school_customer_location() line 7 at RAISE` | **PRE-EXISTING** |
| 14 | `tests/security/web-multitenancy.test.ts` | `runTenantCapture` line `743` | Runtime `TypeError` | `TypeError: db.pg.transaction is not a function` at `backupService.ts:743` | Identical: `TypeError: db.pg.transaction is not a function` at `backupService.ts:743` | **PRE-EXISTING** |
| 15 | `tests/settings/unified-numbering.test.ts` | `main` line `81` | Assertion / API 400 | `POST customer expected 201, got 400` | Identical at line `81`: `POST customer expected 201, got 400` | **PRE-EXISTING** |
| 16 | `tests/workflows/fulfilment-completion-and-duplicate-sku.test.ts` | `2. Complete fulfilment...` line `337` | Assertion | `undefined !== true` | Identical at line `337`: `undefined !== true` | **PRE-EXISTING** |
| 17 | `tests/workflows/quote-catalog-bom-deposit.test.ts` | `quote creation returns BOM readiness...` line `71` | Assertion / API 409 | `409 BELOW_MIN_SELLING_PRICE` (`20.45`) | Identical at line `71`: `409 BELOW_MIN_SELLING_PRICE` (`20.45`) | **PRE-EXISTING** |
| 18 | `tests/workflows/quote-module-upgrade.test.ts` | `create mixed quote...` line `95` | Assertion / API 409 | `409 BELOW_MIN_SELLING_PRICE` (`20.45`) | Identical at line `95`: `409 BELOW_MIN_SELLING_PRICE` (`20.45`) | **PRE-EXISTING** |
| 19 | `tests/workflows/split-fulfillment-phase1.test.ts` | `7. RLS/Company Isolation` (6/7 pass) | DB RLS error | `new row violates row-level security policy for table "companies"` | Identical: `6 passed, 1 failed`; same RLS policy error | **PRE-EXISTING** |

### Root-Cause Clusters (All Pre-Existing on `main`)
- **Mandatory school location (`SCHOOL_LOCATION_REQUIRED` / `enforce_school_customer_location`):** 6 files (`#5, #6, #8, #9, #13, #15`).
- **Contract funding requires Customer Advance (`ADVANCE_REQUIRED_FOR_CONTRACT_FUNDING`):** 2 files (`#11, #12`).
- **Minimum selling price guard (`BELOW_MIN_SELLING_PRICE`):** 2 files (`#17, #18`).
- **Health endpoint degraded without `.data/` directories (`503 !== 200`):** 2 files (`#2, #7`).
- **Missing document in `/api/documents`:** 2 files (`#3, #5`).
- **Individual pre-existing defects:** `#1` (`customer_wallet` AI claim check), `#4` (`subscription_entitlements` duplicate PK in migration test), `#10` (`INVALID_SOURCE_PATH`), `#14` (`db.pg.transaction is not a function`), `#16` (`SO-1002` fulfilment assertion), `#19` (RLS policy on `companies` insert in test 7).

---

## 4. Subscription & Phase 2B-1 Coverage Verification

| Check | Evidence | Status |
| --- | --- | --- |
| `tests/subscriptions/phase2b1-payment-integrity.test.ts` | Passed in CI `run 51797428903` (`10.6s`) and locally (`11/11`) | **PASS** |
| `tests/subscriptions/subscription-phase1.test.ts` | Passed in CI `run 51797428903` (`7.7s`) and locally (`13/13`) | **PASS** |
| 6 real PostgreSQL 16 concurrency scenarios | Passed in CI `run 51797428911` (`ephemeral-postgres`, `PostgreSQL 16.16`, `52s`, distinct backend PIDs `106, 107`, `runTag="b4ad6cc6"`) | **PASS** |
| `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` in `ci.yml` | Self-skips without `TEST_POSTGRES_URL` — explicitly NOT counted as concurrency proof | *Not counted* |
| Subscription failures hidden by filtering/skipping? | **None** — all 3 files in `tests/subscriptions/` ran in CI; 0 failures | **Confirmed** |

---

## 5. Working-Tree Protection & Cleanup

- Main working tree was never switched, reset, stashed, or modified; all unrelated uncommitted files remain untouched.
- Temporary detached worktree at `scratch/base-wt` removed cleanly after baseline execution.
- No PR changes, merges, or fixes were performed.

---

## 6. Final Recommendation

**`SAFE TO MERGE`**

Every single one of the 19 failing CI test files is **provably pre-existing** on `main` (`033ab9656d8558d66df2468cda35ab019ad65814`) with identical errors, line numbers, and test names. Phase 2B-1 introduces **zero regressions**, passes both subscription suites, and passes all 6 real multi-connection PostgreSQL 16 concurrency scenarios.

*(The 19 pre-existing failures should be tracked in a separate follow-up cleanup PR and not mixed into Phase 2B-1.)*
