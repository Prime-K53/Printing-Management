# Phase 2B-3.1 P0 Hardening Report

**PR:** #4 (Draft — kept open and unmerged; not deployed)  
**Base / `main` commit:** `b2d8012f7a5a2a689cffe22f3c9ce68e94d407cf`  
**PR #4 HEAD (GitHub):** `67e1391a5cef22e24deb0d3d29b79de0b56e67ea`  
**Working-tree remediation state:** Local test-only & report updates verified on top of `67e1391a5cef22e24deb0d3d29b79de0b56e67ea` (not pushed to GitHub; this container has no GitHub push credentials and `/app/applet` has no `.git` directory).  
**Final Verdict:** **PASS WITH LIMITATIONS**

## 1. Implemented P0 Hardening (Unchanged in Production Code)

- Platform-plan annual-price exceptions require a trimmed reason and record the actor, platform authorization scope, plan identifier, prior and new prices, override decision, reason, and event timestamp in the append-only subscription audit chain.
- Payment evidence uses the established `fileVault` and `stored_files` architecture. Actual bytes are validated, hashed, quota-checked, stored before metadata commit, cleaned up on metadata failure, and retrieved only through the Platform Super Administrator route with SHA-256 digest verification and `PAYMENT_EVIDENCE_VIEWED` audit logging.
- Upgrade-proration invoice creation (`POST /api/subscriptions/invoices` with `invoiceType: 'upgrade_proration'`) is server-priced from locked subscription/plan state via `createUpgradeProrationInvoice()`. It requires an `idempotency-key` header (`400 IDEMPOTENCY_KEY_REQUIRED`), fingerprints normalized request data (`409 IDEMPOTENCY_KEY_REUSED`), replays matching keys with HTTP `200` and `idempotentReplay: true`, prevents duplicate open obligations (`409 UPGRADE_PRORATION_ALREADY_OPEN`), and rejects downgrades (`409 DOWNGRADE_PRORATION_FORBIDDEN`).
- `resolveAiFundingSource()` and `reserveAttempt()` derive `'prime_managed'` vs `'byok'` solely from persisted `ai_config` credential provenance (`api_key_encrypted` for attempt 1, `fallback_api_key_encrypted` for attempt 2). No caller/browser-controlled funding-source override exists.

## 2. Subscription Test Failure Root Causes & Resolutions

No production code, database migrations, or idempotency/provenance security controls were loosened or modified.

### Failure 1 — `tests/subscriptions/phase2b3-p0-hardening.test.ts`
- **Test #4 (line 235) root cause:** The test sent `POST /api/subscriptions/invoices` (`invoiceType: 'upgrade_proration'`) without an `Idempotency-Key` header and expected `201`, but the hardened endpoint correctly returned `400 IDEMPOTENCY_KEY_REQUIRED`.
- **Resolution:** Retained the idempotency requirement unchanged. Updated Test #4 to assert:
  - Missing header fails closed with `400 IDEMPOTENCY_KEY_REQUIRED`.
  - Stable `Idempotency-Key` creates the invoice (`201`, `idempotentReplay: false`, matching `idempotency_key`).
  - Same-key replay returns `200` (`idempotentReplay: true`) with the identical `invoice.id` and `invoice_number`.
  - Same key with a different payload (`billingCycle: 'annual'`) conflicts with `409 IDEMPOTENCY_KEY_REUSED`.
  - Competing key while an upgrade obligation is open fails with `409 UPGRADE_PRORATION_ALREADY_OPEN`.
  - Concurrent `Promise.all` same-key replays + competing-key request leave strictly `1` open `upgrade_proration` obligation in `subscription_invoices`. (Note: in-process PGlite serializes single-connection queries; true multi-connection PostgreSQL 16 concurrency is covered by the `.pg.test.ts` workflow.)
  - Downgrade proration (`gold` → `silver`) fails with `409 DOWNGRADE_PRORATION_FORBIDDEN`.
- **Masked secondary defect uncovered in Test #6 (line 477):** After Test #4 passed, Test #6 failed with `TypeError: Cannot read properties of null (reading 'evidence')` because `GET /api/platform/payments/:submissionId/evidence` intentionally streams verified raw binary bytes (`application/pdf`, `Content-Disposition: attachment`), not JSON metadata. Updated Test #6 to assert:
  - Non-platform company owner receives `403`.
  - Platform Super Admin receives `200`, `Content-Type: application/pdf`, `Content-Disposition` matching `receipt.pdf`, and exact uploaded PDF bytes.
  - Exactly one `PAYMENT_EVIDENCE_VIEWED` audit event is recorded for the company and `stored_files` ID.

### Failure 2 — `tests/subscriptions/subscription-phase1.test.ts`
- **Root cause (line 533):** After PR #4 removed the caller-supplied `fundingSource` option from `reserveAttempt()`, the test ran `UPDATE ai_config SET api_key_encrypted = 'test-byok-provenance' WHERE company_id = $1`. Because the newly registered test company had no `ai_config` row, `UPDATE` affected `0` rows, so `resolveAiFundingSource()` correctly derived `'prime_managed'` instead of `'byok'`. Additionally, line 535 ran `UPDATE ai_config SET api_key_encrypted = NULL`, which would violate the `NOT NULL` constraint on `ai_config.api_key_encrypted` once a row existed.
- **Resolution:** Did not restore any caller/browser funding-source override. Updated the fixture to:
  - Delete any `ai_config` row and verify `resolveAiFundingSource(tx, prodCompanyId, 1)` returns `'prime_managed'`.
  - `INSERT` a valid `ai_config` row with `api_key_encrypted = 'enc:test-byok-provenance'` and verify attempt 1 derives `'byok'` while attempt 2 (no `fallback_api_key_encrypted`) derives `'prime_managed'`.
  - Pass a forged runtime `fundingSource: 'prime_managed'` property to `reserveAttempt()` while BYOK credential exists and assert recorded `funding_source === 'byok'`.
  - `DELETE` the `ai_config` row (respecting `NOT NULL`) and pass a forged runtime `fundingSource: 'byok'` property to `reserveAttempt()` and assert recorded `funding_source === 'prime_managed'`, followed by package allowance enforcement (`/allowance exceeded/i`).

## 3. Verification Executed in This Environment (`Node v22.24.0`, PGlite)

| Check | Result |
| --- | --- |
| `tests/subscriptions/phase2b3-p0-hardening.test.ts` | **PASS** (6/6, exit `0`) |
| `tests/subscriptions/subscription-phase1.test.ts` | **PASS** (13/13, exit `0`) |
| `tests/subscriptions/phase2b1-payment-integrity.test.ts` | **PASS** (11/11, exit `0`) |
| `tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` | **PASS** (11/11, exit `0`) |
| `tests/subscriptions/phase2b2-1-reconciliation.test.ts` | **PASS** (6/6, exit `0`) |
| `tests/ai/ai-budget-accounting.test.ts` | **PASS** (11/11, exit `0`) |
| `tests/ai/ai-budget-r2.test.ts` | **PASS** (11/11, exit `0`) |
| `tests/ai/ai-budget-r4.test.ts` | **PASS** (5/5, exit `0`) |
| `tests/ai/ai-provider-isolation.test.ts` | **PASS** (3/3, exit `0`) |
| `tests/ai/ocr-eligibility-budget.test.ts` | **PASS** (18/18, exit `0`) |
| `tests/ai/ocr-transaction-budget.test.ts` | **PASS** (15/15, exit `0`) |
| `npm run lint` (`tsc --noEmit`) | **PASS** (0 errors) |
| `npm run build` (`vite build` + `esbuild dist-server/entry.mjs`) | **PASS** (`✓ built in 3.60s`, `dist-server/entry.mjs 6.5mb`) |

## 4. Isolated PostgreSQL 16 Acceptance Status

- **Not re-run in this container:** `psql`, `postgres`, `pg_ctl`, `docker`, and `TEST_POSTGRES_URL` are unavailable here, and no external database was contacted.
- **Fail-closed verification performed:**
  - Without `TEST_POSTGRES_URL`, `tests/subscriptions/phase2b2-migration-0172.pg.test.ts` and `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` cleanly reported `SKIPPED`.
  - With `REQUIRE_TEST_POSTGRES=1` and no `TEST_POSTGRES_URL`, `phase2b2-migration-0172.pg.test.ts` exited `1` with `REQUIRED CHECK FAILED: TEST_POSTGRES_URL is not set`.
- **Prior GitHub Actions runs on earlier PR #4 commit `04c02a95a51ec1bd1a1dda0866f9c8b5387207ec` (not re-run on `67e1391` here):**
  - Migration acceptance run `51915097163` (`0172` and `0173` UP / re-run / DOWN / re-UP on PG 16.16) — previously passed.
  - Concurrency acceptance run `51915097173` (7 multi-connection scenarios on PG 16.16) — previously passed.
  - Must be re-triggered on GitHub Actions once the two updated test files are pushed to PR #4.

## 5. Full-Suite Failure Classification (`PR #4 67e1391` vs exact `main b2d8012`)

Executed identically on both `PR #4` (`/tmp/pr4-work`) and exact `main` (`/tmp/main-base`) using `Node v22.24.0`, identical `node_modules`, `NODE_ENV=test`, `DATABASE_URL=""`, `SUPABASE_DB_URL=""`, and `node --import tsx <file>`:

**Summary:** `21` previously reported failures = **`2` subscription test-contract/fixture defects (fixed & passing)** + **`19` verified existing baseline failures** (identical exit code `1` and identical failure signature on `main b2d8012`). **`0` new regressions introduced by PR #4 in tested suites.**

| # | Test File | PR #4 (`67e1391`) Signature | Exact `main` (`b2d8012`) Signature | Classification |
| --- | --- | --- | --- | --- |
| 1 | `tests/subscriptions/phase2b3-p0-hardening.test.ts` | Test #4 `400 IDEMPOTENCY_KEY_REQUIRED` + masked Test #6 JSON expectation on raw PDF stream | File not on `main` (new in PR #4) | **Fixed (test-contract mismatch; now 6/6 PASS)** |
| 2 | `tests/subscriptions/subscription-phase1.test.ts` | Line 533 `'prime_managed' !== 'byok'` (`UPDATE ai_config` hit 0 rows; `NOT NULL` col) | Not triggered on `main` (PR #4 removed caller `fundingSource` override) | **Fixed (test fixture; now 13/13 PASS)** |
| 3 | `tests/ai/ai-financial-domains.test.ts` | `19 passed, 1 failed` — `customer_wallet domain...` strictEqual mismatch | Identical: `19 passed, 1 failed` — same assertion | **Existing baseline failure** |
| 4 | `tests/bi/bi-reconciliation.test.ts` | `GET /admin/health` `503 !== 200` (`status: degraded`) | Identical: `503 !== 200` | **Existing baseline failure** |
| 5 | `tests/commercial/customer-rename-propagation.test.ts` | `ERR_ASSERTION: undefined == true` (`expected document in /api/documents`) | Identical: `ERR_ASSERTION: undefined == true` | **Existing baseline failure** |
| 6 | `tests/db/phase3-supabase-migration.test.ts` | `23505` duplicate key `subscription_entitlements_pkey` | Identical: `23505` `subscription_entitlements_pkey` | **Existing baseline failure** |
| 7 | `tests/documents/documents-and-invoicing.test.ts` | `5/8 passed, 3 failed` (`SCHOOL_LOCATION_REQUIRED` `400 !== 201`) | Identical: `5/8 passed, 3 failed`, same error | **Existing baseline failure** |
| 8 | `tests/documents/pdf-standards-matrix.test.ts` | `23514` `enforce_school_customer_location()` line 7 | Identical: `23514` `enforce_school_customer_location()` line 7 | **Existing baseline failure** |
| 9 | `tests/integration/phases-4-11.test.ts` | `Total: 32, Passed: 31, Failed: 1` (`GET /admin/health` `503`) | Identical: `Total: 32, Passed: 31, Failed: 1` (`503`) | **Existing baseline failure** |
| 10 | `tests/inventory/authoritative-costing.test.ts` | `400 SCHOOL_LOCATION_REQUIRED` (`400 !== 201`) | Identical: `400 SCHOOL_LOCATION_REQUIRED` | **Existing baseline failure** |
| 11 | `tests/inventory/variant-bom-and-stationery-units.test.ts` | `400 SCHOOL_LOCATION_REQUIRED` (`400 !== 201`) | Identical: `400 SCHOOL_LOCATION_REQUIRED` | **Existing baseline failure** |
| 12 | `tests/migration/slowbooks-migration.test.ts` | `400 INVALID_SOURCE_PATH` (`400 !== 200`) | Identical: `400 INVALID_SOURCE_PATH` | **Existing baseline failure** |
| 13 | `tests/printing/completion-receipt-and-contract-pdf.test.ts` | `ADVANCE_REQUIRED_FOR_CONTRACT_FUNDING` (`# fail 1`) | Identical: `ADVANCE_REQUIRED_FOR_CONTRACT_FUNDING` | **Existing baseline failure** |
| 14 | `tests/printing/contract-signature-approval.test.ts` | `ADVANCE_REQUIRED_FOR_CONTRACT_FUNDING` (`# fail 2`) | Identical: `ADVANCE_REQUIRED_FOR_CONTRACT_FUNDING` | **Existing baseline failure** |
| 15 | `tests/printing/exam-batch-group-resolution.test.ts` | `23514` `SCHOOL_LOCATION_REQUIRED` (`# fail 1`) | Identical: `23514` `SCHOOL_LOCATION_REQUIRED` | **Existing baseline failure** |
| 16 | `tests/security/web-multitenancy.test.ts` | `TypeError: db.pg.transaction is not a function` (`backupService.ts:743:42`) | Identical: `TypeError: db.pg.transaction is not a function` (`backupService.ts:743:42`) | **Existing baseline failure** |
| 17 | `tests/settings/unified-numbering.test.ts` | `POST customer expected 201, got 400` | Identical: `POST customer expected 201, got 400` | **Existing baseline failure** |
| 18 | `tests/workflows/fulfilment-completion-and-duplicate-sku.test.ts` | `SO-1002 scenario` `ERR_ASSERTION` strictEqual | Identical: `SO-1002 scenario` `ERR_ASSERTION` | **Existing baseline failure** |
| 19 | `tests/workflows/quote-catalog-bom-deposit.test.ts` | `409 BELOW_MIN_SELLING_PRICE (20.45)` (`409 !== 201`) | Identical: `409 BELOW_MIN_SELLING_PRICE (20.45)` | **Existing baseline failure** |
| 20 | `tests/workflows/quote-module-upgrade.test.ts` | `409 BELOW_MIN_SELLING_PRICE (20.45)` (`409 !== 201`) | Identical: `409 BELOW_MIN_SELLING_PRICE (20.45)` | **Existing baseline failure** |
| 21 | `tests/workflows/split-fulfillment-phase1.test.ts` | `6 passed, 1 failed` — RLS policy on table `"companies"` | Identical: `6 passed, 1 failed`, same RLS error | **Existing baseline failure** |

### Note on Scope & Limitations
- Unrelated baseline defects (school location enforcement, `backupService.ts`, `/admin/health` `.data/` checks, quote min-selling-price, `ADVANCE_REQUIRED_FOR_CONTRACT_FUNDING`, `INVALID_SOURCE_PATH`, RLS test setup, etc.) were intentionally **not** modified.
- A parallel full-suite run (4 concurrent PGlite workers) exceeded the container resource/timeout limit and was aborted; the remaining ~138 previously passing test files were not individually re-run in this container. All 5 subscription suites, 6 AI budget/OCR/provider suites, and all 19 baseline-failure suites were executed to completion and verified.
- Push the two updated test files and two updated reports to `fix/phase2b3-p0-hardening` (PR #4) and run GitHub Actions CI + PostgreSQL 16 migration and concurrency workflows before merging.
- PR #4 remains open and unmerged. Nothing was deployed.
