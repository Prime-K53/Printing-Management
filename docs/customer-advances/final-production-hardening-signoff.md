# Prime ERP — Customer Advances Final Production Hardening & Sign-Off

**Date:** 2026-12-24  
**Scope:** Final production-hardening audit and sign-off for the Customer Advances module (GL `2320 — Customer Advances Liability` unchanged).  
**Status:** **Pass (with documented staging note)** — Zero unresolved financial integrity defects, zero failing tests, proven GL `2320` reconciliation (`variance4 = 0.0000`), verified concurrency/idempotency guards under embedded PostgreSQL (PGlite), verified TypeScript compilation (`tsc --noEmit`), and clean production build. Multi-connection contention testing against an external PostgreSQL staging cluster is recommended before production cutover (see Section 10).

---

## 1. Legacy Test Resolution (`tests/commercial/customer-advances-signoff.test.ts`)

All three failures in `tests/commercial/customer-advances-signoff.test.ts` were caused by obsolete test migration sequencing or outdated fixture expectations—not regressions in Customer Advances production code. No tests were deleted, skipped, or disabled.

| Test Case | Root Cause | Defect vs. Obsolete Test | Resolution |
|---|---|---|---|
| **Sign-off 1** | `relation "customer_advance_audit_events" does not exist`. The test migrated only through `0156`, verified post-`0156` state, and then invoked current service functions requiring schema objects added in `0157`–`0162`. | Obsolete migration sequence | Kept all post-`0156` assertions intact (GL `2300` untouched at `750000.0000`, GL `2320` at `550000.0000`, preserved lineage columns), then applied remaining migrations `> 0156` (`0157`–`0162`) before calling current services. |
| **Sign-off 2** | `cannot drop function trg_append_only_guard() because other objects depend on it` (`2BP01`). The test applied all migrations through `0162` and then rolled back only `0156.down.sql` and `0155.down.sql`, leaving `trg_cust_adv_audit_immutable` (created in `0162`) still referencing `trg_append_only_guard()`. | Obsolete rollback sequence | Updated rollback loop to execute `.down.sql` files for all migrations `>= 0155` in strict reverse order (`0162` → `0155`). |
| **Sign-off 3 (transfer branch mismatch)** | Cross-branch transfer (`advB` on Branch B → `quoteA` on Branch A as HO Admin) failed with `BRANCH_OWNERSHIP_MISMATCH` (`customerAdvanceService.ts`). | **Not a defect — intentional security/isolation policy** enforced since migration `0157` and validated in `tests/commercial/customer-advances-contracts.test.ts`. | Updated the test to assert rejection with `AccountingError` / `BRANCH_OWNERSHIP_MISMATCH` and added `quoteB2` on Branch B for the valid `xferB` fixture. |
| **Sign-off 3 (`hoList` count)** | Expected `3` advances on HO list, received `4`. Demo seed (`src/server/db.ts`) inserts `SEED-ADV-CONTRACT-1` for the demo printing contract. | Obsolete fixture count | Filtered assertion to `customerId === fx.custId` (strictly `3`) while asserting `hoList.json.advances.length >= 4`. |

**Result:** `tests/commercial/customer-advances-signoff.test.ts` — **3 / 3 PASS**.

---

## 2. GL 2320 Reconciliation Evidence

GL account **`2320 — Customer Advances Liability`** was **not altered**. Verified end-to-end in `Hardening 1` (`tests/commercial/customer-advances-production-hardening.test.ts`) using exact 4-decimal `bigint` arithmetic:

1. **Opening balances** captured for GL `2320`, Bank `1010`, AR `1100`, and Income `4000`; confirmed `0.0000` Income postings with `source_type = 'customer_advance'`.
2. **Standalone receipts (3):**
   - Unallocated receipt `100,000.1234` (Bank Transfer, sub-cent 4-decimal test).
   - Quote-linked receipt `50,000.0000` (Mobile Money).
   - Unallocated receipt `20,000.0000` (Cash).
   - Total receipts = `170,000.1234`. Verified GL `2320` increased by `+170,000.1234`, Bank `1010` increased by `+170,000.1234`, Income `4000` unchanged, and `customer_advance` Income postings = `0.0000`.
3. **Rapid back-to-back partial allocations (no `idempotencyKey`):**
   - Two sequential `10,000.0000` allocations (`p1`, `p2`) against the same advance and invoice produced **distinct** `journalTxnId`s (verifying the fix replacing `Date.now()` with `crypto.randomUUID()`).
4. **Partial sub-cent allocation (`p3`):** `15,000.1234` to `inv1`. Verified Income `4000` unchanged (no duplicate revenue recognition).
5. **Allocation reversal:** Reversed `p1` (`10,000.0000`).
6. **Atomic reallocation:** Reversed `p2` (`10,000.0000` on `inv1`) and allocated `12,000.0000` to `inv2`. Net invoice allocations = `15,000.1234 + 12,000.0000 = 27,000.1234`; verified AR `1100` decreased by exactly `27,000.1234`.
7. **Contract funding & full release:** Funded a 2-assessment printing contract (`30,000.0000`, GL `2320` → `2300`), then released via `voidPrintingContract` (`30,000.0000`, GL `2300` → `2320`). Net contract allocation = `0.0000`.
8. **Same-customer, same-branch transfer:** Requested by Bookkeeper, approved by Accountant (`15,000.0000` `QT-RECON-1` → `QT-RECON-2`). Net GL `2320` unchanged.
9. **Refund lifecycle:** Requested by Bookkeeper (`10,000.0000`), approved and disbursed by Accountant from Bank `1010`.
10. **Standalone receipt reversal:** Reversed unallocated `20,000.0000` receipt (`r3`).

**Closing Balance Verification:**
- `GL 2320 closing == open2320 + 170,000.1234 − 20,000.0000 − 27,000.1234 − 0.0000 − 10,000.0000` (**exact match**)
- `Bank 1010 closing == openBank + 170,000.1234 − 20,000.0000 − 10,000.0000` (**exact match**)
- `customer_advance` postings to any `Income` account = **`0.0000`**
- `getCustomerAdvancesReconciliation()`:
  - `liabilityAccount.code = '2320'`
  - `isReconciled = true`
  - `variance4 = '0.0000'`
  - `glParityOk = true`, `allocationParityOk = true`, `contractLiabilityParityOk = true`
  - `unreclassifiedLegacyBalance4 = '0.0000'`

---

## 3. Concurrency Test Results

Executed in `Hardening 2` (`tests/commercial/customer-advances-production-hardening.test.ts`):

- **Simultaneous allocations on same advance:** 5 concurrent `40,000.00` allocation requests against a single `100,000.00` advance → **strictly 2 succeeded, 3 rejected** with `AccountingError (ALLOCATION_EXCEEDS_ADVANCE)`. Final `allocated_amount = 80000.0000`, available balance `>= 0.0000`. Zero over-allocation, zero negative balances.
- **Deadlock-free multi-invoice lock ordering:** Fixed `allocateCustomerAdvance` in `src/server/services/customerAdvanceService.ts` to actually pre-lock unique sorted `invoiceId`s (`ORDER BY id ASC FOR UPDATE`) matching its existing design comment. Verified with concurrent opposite-order allocations (`[inv3, inv2]` vs `[inv2, inv3]`) → **2 / 2 succeeded without deadlock**.
- **Concurrent refund disbursement:** Two simultaneous disbursements against the same approved refund → **strictly 1 succeeded**, preventing double payout.
- **Verified defect fixed — JE `idempotencyKey` collision:** Replaced `Date.now()` with `crypto.randomUUID()` for non-keyed allocation lines in `allocateCustomerAdvance`, eliminating same-millisecond journal entry collisions.

---

## 4. Idempotency Test Results

Executed in `Hardening 2` (`tests/commercial/customer-advances-production-hardening.test.ts`):

- **Standalone receipt retry:** Replaying identical `idempotencyKey` returns `idempotentReplay: true` and the original `advance.id` (no duplicate receipt, JE, or bank transaction). Replaying the same key with a different amount (`99,999.00` vs `100,000.00`) throws `AccountingError (IDEMPOTENCY_CONFLICT)`.
- **Allocation retry:** Replaying identical `idempotencyKey` returns `idempotentReplay: true` and the original `allocation.id`.
- **Reallocation retry (defect fixed):** Previously, `reallocateCustomerAdvance` wrote a duplicate `'reallocation'` audit event even when both underlying reversal and reallocation were idempotent replays. Fixed in `src/server/services/customerAdvanceService.ts` to skip duplicate audit logging and return `idempotentReplay: true`. Verified exactly `1` `'reallocation'` audit event after replay.
- **Refund request retry:** Replaying identical `idempotencyKey` returns `idempotentReplay: true` and the original refund `id`.
- **Atomic rollback on failure:** Reallocation reversing a valid allocation on `custA` while targeting an invoice belonging to `custB` rejected with customer/ownership mismatch and rolled back the reversal completely (`customer_advance_allocations` row count unchanged).

---

## 5. Refund and Reversal Verification

Verified across `Hardening 1`, `Hardening 2`, and `Hardening 3`:

- **Accounting:** Approved and disbursed refunds debit GL `2320` and credit the selected cash/bank account (`1010`), reducing available advance balance accurately.
- **Original receipt immutability:** Verified at DB level (`UPDATE`/`DELETE` on `customer_advances` rejected with `CUSTOMER_ADVANCE_IMMUTABLE`).
- **Allocation reversal:** Restores advance available balance and invoice open balance cleanly; GL `2320` parity remains `0.0000`.
- **Segregation of Duties (SoD):** Self-approval of both transfers and refunds is rejected with `AccountingError (SELF_APPROVAL_PROHIBITED)` (and backed by DB check constraints `ck_cust_adv_rfd_sod` / `ck_cust_adv_xfer_sod`).
- **Server-side authorization:** `ProductionManager` calling `GET /api/customer-advances/reports/register` returns HTTP `403` (logged with structured `permission_denied`); `Accountant` calling `GET /api/customer-advances/reports/ageing` returns HTTP `200`.

---

## 6. Audit Integrity Verification

Verified in `Hardening 3` (`tests/commercial/customer-advances-production-hardening.test.ts`):

- **Database trigger tamper protection:**
  - `UPDATE customer_advance_audit_events` → **REJECTED** (`APPEND_ONLY_RECORD`)
  - `DELETE FROM customer_advance_audit_events` → **REJECTED** (`APPEND_ONLY_RECORD`)
  - `UPDATE customer_advances` (amount) → **REJECTED** (`CUSTOMER_ADVANCE_IMMUTABLE`)
  - `DELETE FROM customer_advances` → **REJECTED** (`CUSTOMER_ADVANCE_IMMUTABLE`)
  - `UPDATE customer_advance_allocations` → **REJECTED** (`APPEND_ONLY_RECORD`)
  - `DELETE FROM customer_advance_allocations` → **REJECTED** (`APPEND_ONLY_RECORD`)
  - `DELETE FROM customer_advance_refunds` → **REJECTED** (`REFUND_IMMUTABLE`)
- **Lifecycle & rejection events:** Confirmed audit trail records `receipt_posted`, `partial_allocation`, `transfer_requested`, `transfer_rejected`, `refund_requested`, and `refund_rejected` for full financial lifecycle reconstruction.

---

## 7. All 10 Reports Reconciliation Results

All 10 report types were verified against raw posted DB transactions, filters, date boundaries, decimal precision, CSV safety, and RBAC (`Hardening 3`).

| # | Report Type | Verified Behavior |
|---|---|---|
| 1 | `register` | Inclusive date boundaries (`2026-06-01`..`2026-06-11`), `paymentMethod` filter (`Cash`), reconciled to GL `2320`. |
| 2 | `available` | Exact `bigint` filter (`availableBalance4 > 0n`), returns both open advances for `cust1`, reconciled. |
| 3 | `partially_allocated` | Exact `bigint` filter, returns `oldAdv` only, reconciled. |
| 4 | `fully_allocated` | Exact `bigint` filter, returns `fullAdv` for `cust2`, reconciled. |
| 5 | `allocation_history` | Exact `bigint` summation fixed: `10.1234 + 10.1234 = 20.2468 → 20.25` (not `20.24`). |
| 6 | `refunds` | Status filter (`rejected`) returns exact rejected refund row, reconciled. |
| 7 | `liability_summary` | `summary.totalAvailable` equals `recon.subledger.netSubledgerLiability`, reconciled. |
| 8 | `ageing` | As-of `2026-06-30`: `0–30` bucket = `20.12` (`midAdv`), `91+` bucket = `79.88` (`oldAdv`, remaining `79.8766`), exact total `100.00`. |
| 9 | `customer_balances` | `cust1`: `availableBalance = 100`, `totalReceived = 120.25`, reconciled. |
| 10 | `invoice_reconciliation` | Exact `bigint` net sum fixed: `10.1234 + 10.1234 = 20.2468 → 20.25` (not `20.24`), reconciled. |

**Defects fixed in reporting & CSV export:**
- `src/server/services/customerAdvanceService.ts`: Added `amount4` to `listAllAdvanceAllocations`; updated `available` / `partially_allocated` / `fully_allocated` filters and `allocation_history` / `invoice_reconciliation` totals to use exact `parseDecimal4` `bigint` math instead of rounded JS numbers.
- `src/components/views/CustomerAdvancesView.tsx`: Replaced `.slice(0, 11)` truncation on advance-record reports (which dropped `paymentMethod`, `referenceNumber`, `amount`, `allocatedAmount`, `refundedAmount`, `availableBalance`, and `status`) with explicit ordered column headers; widened fallback slice for other reports to `.slice(0, 12)`.
- **CSV safety verified:** `buildSafeCsv` quotes fields per RFC 4180 and neutralizes spreadsheet formula injection (`'=CMD|""/C calc""!A0`).
- **RBAC verified:** `GET /api/customer-advances/reports/register` returns `403` for `ProductionManager`; `GET /api/customer-advances/reports/ageing` returns `200` for `Accountant`.

---

## 8. Regression Test Results

### Domain & Regression Suites (`node scripts/run-tests.mjs ... --timeout 120`) — **11 / 11 PASS**

| Suite | Result | Duration |
|---|---|---|
| `tests/accounting/accounting-foundation.test.ts` | PASS | 43.4 s |
| `tests/banking/financial-accounts-integration.test.ts` | PASS | 17.3 s |
| `tests/banking/list-bank-transactions-filters.test.ts` | PASS | 0.8 s |
| `tests/commercial/branch-statements-and-payments.test.ts` | PASS | 15.8 s |
| `tests/commercial/customer-advances-contracts.test.ts` | PASS | 60.7 s |
| `tests/commercial/customer-advances-production-hardening.test.ts` | PASS | 36.3 s |
| `tests/commercial/customer-advances-signoff.test.ts` | PASS | 36.1 s |
| `tests/commercial/customer-advances-standalone-upgrade.test.ts` | PASS | 16.4 s |
| `tests/commercial/customer-advances.test.ts` | PASS | 17.9 s |
| `tests/commercial/customer-center-upgrade.test.ts` | PASS | 26.0 s |
| `tests/commercial/customer-payment-void-hardening.test.ts` | PASS | 27.4 s |

> After the TypeScript-only annotation cleanup in `tests/commercial/customer-advances-production-hardening.test.ts`, the file was re-executed standalone (`node --import tsx tests/commercial/customer-advances-production-hardening.test.ts`): **3 / 3 PASS** (50.0 s).

### Database Migration & Invariant Suite (`node --import tsx tests/db/migration-suite.ts`) — **9 / 9 PASS** (23.25 s)
- Empty DB `0001` → `0162` (313 tables, 0 float columns), idempotent re-run, `0162.down.sql` rollback permitted, protected `0088.down.sql` rollback refused, staged `0004` → `0162` upgrade clean, decimal precision, FK/domain constraints, unique constraints, tenant RLS/composite FK isolation, unbalanced JE rollback, concurrent stock/contract milestone writes, and MWK default checks all passed. Detailed output written to `docs/database/test-execution-report.md`.

### TypeScript & Production Build
- **`tsc --noEmit` (`lint_applet`):** **PASS** (0 errors)
- **Production build (`compile_applet`):** **PASS** (`Build succeeded - the applet is compiled`)

No newly introduced or pre-existing failures remain.

---

## 9. Files Changed

- `src/server/services/customerAdvanceService.ts` — Added `node:crypto` import; added sorted invoice row pre-locking (`ORDER BY id ASC FOR UPDATE`) in `allocateCustomerAdvance`; replaced `Date.now()` with `crypto.randomUUID()` for non-keyed allocation JE idempotency keys; added `amount4` in `listAllAdvanceAllocations`; prevented duplicate `'reallocation'` audit events on idempotent replay; switched report status filters and `allocation_history` / `invoice_reconciliation` sums to exact `parseDecimal4` `bigint` arithmetic.
- `src/components/views/CustomerAdvancesView.tsx` — Fixed CSV export column truncation on advance-record reports using explicit ordered columns and widened other-report column slice to 12.
- `tests/commercial/customer-advances-signoff.test.ts` — Updated post-`0156` migration sequence, reverse-order rollback sequence (`0162` → `0155`), cross-branch transfer rejection assertion (`BRANCH_OWNERSHIP_MISMATCH`), `quoteB2` fixture, and `hoList` filter accounting for demo seed row.
- `tests/commercial/customer-advances-production-hardening.test.ts` — Added new end-to-end hardening suite covering GL `2320` reconciliation, concurrency, idempotency, atomic rollback, DB immutability triggers, SoD, rejection audit trail, all 10 reports, CSV neutralization, and HTTP RBAC.
- `docs/database/test-execution-report.md` — Auto-regenerated by `tests/db/migration-suite.ts` execution.
- `docs/customer-advances/final-production-hardening-signoff.md` — This final sign-off report.

---

## 10. Outstanding Risks

1. **Single-node PGlite vs. external PostgreSQL cluster:** All automated tests executed against embedded PGlite (single-node WASM PostgreSQL). While SQL transactions, `FOR UPDATE` row locks, triggers, and RLS constraints are identical, real multi-connection lock contention, vacuum behavior, and connection-pool exhaustion should be re-verified on an external PostgreSQL staging instance prior to production cutover.
2. **HTTP `403` audit storage:** Unauthorized (`403`) HTTP attempts emit structured `permission_denied` application logs rather than rows in `customer_advance_audit_events` (whose check constraint tracks business lifecycle events including `transfer_rejected` and `refund_rejected`).
3. **Receipt idempotency metadata coverage:** In `createCustomerAdvanceReceipt`, `idemPayload` hashes core financial and identity fields but omits optional metadata (`externalPaymentReference`, `description`, `related*Id`, `memo`). A retry altering only optional metadata with the same key will replay the original receipt.
4. **`fully_allocated` report semantics:** `getCustomerAdvanceReport` classifies any advance with `allocatedAmount4 > 0n && availableBalance4 === 0n` as `fully_allocated`, which includes advances settled by a combination of invoice allocation and refund disbursement.
5. **Partial contract release helper:** `Hardening 1` validates full contract release via `voidPrintingContract`; `releaseContractAdvanceAllocations` is an internal helper expecting callers in `printingRecordsService.ts` to keep `printing_contracts` balance columns synchronized.
6. **Production environment secrets:** Dev/preview runs with embedded PGlite and demo seed data; production deployment (`NODE_ENV=production`) requires `AUTH_SESSION_SECRET`, `TOTP_ENC_KEY`, `DATABASE_URL`, and `APP_URL`.
