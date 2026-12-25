# PrintFlow Manager — Phase 2B-1: Manual Subscription Payment Integrity, Atomic Verification & Idempotency

**Phase:** 2B-1 (P0 Payment Integrity)  
**Scope:** Hardening manual subscription payment submission, verification, idempotency, evidence ownership, database constraints, and transaction atomicity inside the existing subscription architecture.  
**Verdict:** **`PASS WITH LIMITATIONS`**

---

## 1. Root Causes Confirmed in Original Code

Inspection of the Phase 1 subscription implementation confirmed the following payment integrity defects:

1. **Missing exact amount validation:** Neither `submitManualPayment` nor `verifyManualPayment` verified that the submitted payment amount exactly matched `subscription_invoices.total_amount`. Underpayments and overpayments could be submitted and approved.
2. **Unbounded money parsing:** `parseMoneyCents` did not reject non-finite numbers (`NaN`/`Infinity`) or values exceeding PostgreSQL `NUMERIC(14,2)` capacity.
3. **Invoice double-settlement / multiple pending submissions:** `verifyManualPayment` did not reject approval when `subscription_invoices.status` was already `'paid'`, `'void'`, or `'cancelled'`, and there were no database partial unique indexes limiting pending or approved payment submissions per invoice.
4. **Inconsistent lock ordering (deadlock risk):** `verifyManualPayment` locked `subscription_payment_submissions` before `subscription_invoices`, opposite of `submitManualPayment`, risking deadlocks under concurrent PostgreSQL execution.
5. **Raw database error exposure:** Concurrent PostgreSQL unique-constraint violations (`23505`), numeric overflows (`22003`), invalid syntax (`22P02`), and FK violations (`23503`) could surface as HTTP 500 errors with raw database details.
6. **Missing idempotency handling:** Payment submission had no `idempotency_key` support, and repeating an approval request threw HTTP 409 instead of returning an idempotent replay with no duplicate mutation or audit record.
7. **Unverified evidence file ownership:** `submitManualPayment` did not verify pre-insert that `evidenceStoredFileId` existed, belonged to the authenticated company, and was accessible to the submitting actor (relying only on a foreign key constraint).
8. **Missing `'cancelled'` invoice status in CHECK constraint:** `subscription_invoices` only permitted `'open'`, `'pending_verification'`, `'paid'`, `'void'`, and `'rejected'`.

---

## 2. Files Changed and Why

| File | Purpose |
| --- | --- |
| `db/migrations/0170_subscription_payment_integrity.up.sql` | Additive migration expanding `subscription_invoices.status` CHECK, adding `idempotency_key`, and adding partial unique indexes for idempotency, single pending submission per invoice, and single approved submission per invoice. |
| `db/migrations/0170_subscription_payment_integrity.down.sql` | Clean rollback dropping the three indexes and `idempotency_key`, mapping `'cancelled'` rows back to `'void'`, and restoring the original status CHECK constraint. |
| `src/server/services/subscriptionService.ts` | Hardened money parsing (`MAX_MONEY_CENTS`, `parsePositivePaymentAmountCents`), PostgreSQL error mapping (`mapPgPaymentError`), `normalizeIdempotencyKey`, `validatePaidOnDate`, `validateEvidenceFileOwnership`, `submitManualPayment`, and `verifyManualPayment` with strict lock ordering and atomic settlement. |
| `src/server/routes/subscriptionRoutes.ts` | Hardened `handleErr()` for safe PostgreSQL error mapping (`23505`, `23503`, `22003`, `22P02`), strict validation of `evidenceStoredFileId`, forwarding `idempotency-key` header (or body `idempotencyKey`), and returning HTTP `200` on `idempotentReplay: true` / `201` on new submissions. |
| `tests/subscriptions/phase2b1-payment-integrity.test.ts` | Automated acceptance test suite (PGlite) covering migration 0170 up/down/up and all 18 mandatory Phase 2B-1 scenarios. |
| `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` | True multi-connection PostgreSQL concurrency test (executes when `TEST_POSTGRES_URL` is set; explicitly skips otherwise). |
| `docs/subscriptions/phase2b-1-payment-integrity.md` | This engineering verification report. |

No unrelated modules, UI components, pricing records, entitlement guards, or Phase 2B-2 features were modified.

---

## 3. Database Constraints and Migrations Added

Migration **`0170_subscription_payment_integrity`** (strictly additive and non-destructive; preserves existing RLS policies, foreign keys, and append-only audit guards; adds no redundant tenant columns):

1. **`chk_subscription_invoices_status`** on `subscription_invoices`:
   - Expands allowed statuses to: `'open'`, `'pending_verification'`, `'paid'`, `'void'`, `'cancelled'`, `'rejected'`.
2. **`idempotency_key VARCHAR(128)`** on `subscription_payment_submissions`:
   - Optional caller-supplied idempotency key for safe retry handling.
3. **`uq_sub_pay_company_idempotency`** (partial unique index):
   - `UNIQUE (company_id, idempotency_key) WHERE idempotency_key IS NOT NULL`.
4. **`uq_sub_pay_one_pending_per_invoice`** (partial unique index):
   - `UNIQUE (invoice_id) WHERE status = 'pending_verification'`.
5. **`uq_sub_pay_one_approved_per_invoice`** (partial unique index):
   - `UNIQUE (invoice_id) WHERE status = 'approved'`.

The migration fails loudly if pre-existing legacy databases contain anomalous duplicate pending/approved rows rather than silently deleting financial history.

---

## 4. Transaction and Locking Design

All payment submissions and approvals run inside a single database transaction with a **strict global lock acquisition order** to prevent deadlocks:

1. **`subscription_invoices`** (`FOR UPDATE`)
2. **`subscription_payment_submissions`** (`FOR UPDATE`)
3. **`subscriptions`** (`FOR UPDATE`)

### `submitManualPayment`
- Validates method, normalized reference, positive exact-decimal amount, `paidOn` date, and optional `idempotencyKey`.
- Checks idempotency replay (returns `{ ...prev, idempotentReplay: true }` if payload matches, or HTTP `409 IDEMPOTENCY_KEY_CONFLICT` if payload differs).
- Locks `subscription_invoices FOR UPDATE`.
- Re-reads invoice status: rejects `'paid'`, `'void'`, `'cancelled'` first; checks `normalized_reference` uniqueness next (returning HTTP `409 DUPLICATE_PAYMENT_REFERENCE`); rejects `'pending_verification'` and non-payable statuses.
- Validates exact BigInt minor-unit equality (`amountCents === invoiceTotalCents`) and invoice total `> 0`.
- Validates evidence file ownership inside the transaction.
- Inserts submission catching PG errors via `mapPgPaymentError` (`23505` -> HTTP `409` without leaking raw DB errors), updates invoice with `rowCount === 1` guard, and logs `PAYMENT_SUBMITTED`.

### `verifyManualPayment`
- Performs a non-locking lookup of immutable `(company_id, invoice_id)`, then acquires locks strictly in global order: `subscription_invoices` -> `subscription_payment_submissions` -> `subscriptions`.
- Re-reads both submission and invoice state after locking.
- **Idempotent repeats:** `approve` on `'approved'` and `reject` on `'rejected'` return `{ ..., idempotentReplay: true }` without mutating data, extending periods, or emitting duplicate audit events. Conflicting decisions throw HTTP `409 PAYMENT_ALREADY_DECIDED`.
- **Rejection path:** requires non-empty reason, blocks `inv.status === 'paid'`, updates submission with `status = 'pending_verification'` guard, logs `PAYMENT_REJECTED`.
- **Approval path:** checks invoice is payable (not `'paid'`, `'void'`, `'cancelled'`), confirms `inv.subscription_id === submission.subscription_id`, confirms no other approved submission exists for the invoice, independently re-validates exact BigInt amount and currency match, re-verifies attached evidence file ownership, asserts target plan exists, updates submission and invoice with `rowCount === 1` guards (mapping PG `23505` to HTTP `409`), invokes `activateOrRenewSubscription(tx, ...)`, and logs `PAYMENT_APPROVED` inside the same transaction. Any failure rolls back the entire transaction.

---

## 5. Payment Amount Validation Rules

- All financial calculations use exact `BigInt` minor units (cents) — zero floating-point arithmetic.
- `MAX_MONEY_CENTS = 99999999999999n` (`999,999,999,999.99`, matching PostgreSQL `NUMERIC(14,2)`).
- `parseMoneyCents()` rejects non-finite numbers, malformed strings, and values exceeding `MAX_MONEY_CENTS`.
- `parsePositivePaymentAmountCents()` rejects zero, negative, malformed, and excessive values.
- On **submission**: rejects underpayments (`400 PAYMENT_AMOUNT_UNDERPAID`), overpayments (`400 PAYMENT_AMOUNT_OVERPAID`), and non-positive invoice totals (`409 INVOICE_NOT_PAYABLE`).
- On **approval**: independently re-reads `submission.amount_paid` and `inv.total_amount` after locking and enforces exact equality (defense in depth against tampered pending records).
- Partial payments and customer credit balances are intentionally out of scope.

---

## 6. Evidence Ownership Enforcement

- Route-level validation rejects non-integer or non-positive `evidenceStoredFileId` values before invoking the service.
- `validateEvidenceFileOwnership()` runs inside the transaction and verifies:
  1. The `stored_files` record exists.
  2. `stored_files.company_id` matches the authenticated company (`params.companyId`) — never trusting client-supplied `companyId`.
  3. The actor is authorized (file creator, Owner, Billing Admin, Company Admin, or Platform/System).
- Re-validated during approval if an evidence file is attached.
- Missing, invalid, or cross-company evidence files are rejected before writing any payment or audit record.

---

## 7. Tests Executed and Actual Results

| Command / Check | Result | Notes |
| --- | --- | --- |
| `npx tsx tests/subscriptions/phase2b1-payment-integrity.test.ts` | **PASS (9/9 test blocks; all 18 required scenarios + migration 0170)** | Covers exact amount, under/overpayment (submit & approve defense-in-depth), zero/negative/malformed/excessive amounts, paid/cancelled/void invoice rejection, competing references, concurrent duplicate ref (`201` + `409`), idempotent repeat approval, cross-company/missing/invalid evidence, Company Admin & Billing Admin denials, Platform Super Admin approval, trigger-forced rollback tests (#16 & #17), zero partial records (#18), and migration 0170 up/down/up. |
| `npx tsx tests/subscriptions/subscription-phase1.test.ts` | **PASS (13/13)** | Existing Phase 1 subscription acceptance suite continues to pass with zero regressions. |
| `npx tsx tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` | **SKIPPED** | Output: `TEST_POSTGRES_URL is not set. Real multi-connection PostgreSQL concurrency was NOT executed in this environment.` |
| `compile_applet` (`vite build && esbuild ...`) | **PASS** | `Build succeeded - the applet is compiled`. |
| `lint_applet` (`tsc --noEmit`) | **PASS** | Exit code 0, zero TypeScript errors. |
| Live server restart & smoke check | **PASS** | `GET / -> 200`, `GET /api/subscriptions/plans -> 200` after `restart_dev_server`. |

The full multi-domain test suite (`npm test` / `scripts/run-tests.mjs`) was not run in this targeted backend payment-integrity phase; only the subscription test suites above were executed.

---

## 8. Concurrency Testing Evidence and Limitations

- **What was tested:** Concurrent `Promise.all` duplicate-reference submissions (`201` + `409`) and concurrent/repeated approval calls over HTTP against embedded PGlite, plus database-level constraint verification of all three partial unique indexes (`uq_sub_pay_one_pending_per_invoice`, `uq_sub_pay_one_approved_per_invoice`, `uq_sub_pay_company_idempotency`).
- **Explicit limitation:** PGlite runs over a single WASM PostgreSQL connection serialized in-process by `db.withSystemDb`. Therefore, PGlite tests validate atomic `BEGIN`/`COMMIT`/`ROLLBACK` behavior, SQL constraints, error mapping, and idempotency logic, **not** true multi-backend PostgreSQL lock contention.
- **Ready-to-run verification path:** `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` exercises true multi-connection pooled PostgreSQL `FOR UPDATE` locks and unique-index races once `TEST_POSTGRES_URL` points to a disposable PostgreSQL instance:
  ```bash
  TEST_POSTGRES_URL="postgresql://user:pass@localhost:5432/pms_test_disposable" \
    npx tsx tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts
  ```
- Neither `DATABASE_URL`/`TEST_POSTGRES_URL` nor PostgreSQL server binaries (`psql`/`postgres`/`initdb`) are available in this workspace container.

---

## 9. Remaining Payment-Related Risks (Out of Scope for Phase 2B-1)

These risks remain open and belong to subsequent phases:

1. **Plan pricing placeholders & Diamond self-invoicing:** `MWK 0.00` placeholder plan pricing and quote-only Diamond self-invoicing via `POST /subscriptions/invoices`.
2. **Proration credit & period stacking:** `upgrade_proration` invoices omit proration credit and `activateOrRenewSubscription` stacks periods rather than redesigning proration math.
3. **Add-on / top-up activation:** Approving `addon` or `top_up` invoices does not yet activate add-ons or extra seats.
4. **Read-only receipt upload block:** Expired tenants in read-only mode are blocked from `/api/uploads` when attempting to upload renewal evidence.
5. **Super Admin cross-tenant receipt download:** No `GET /api/platform/payments/:id/evidence` endpoint exists yet for reviewing uploaded receipts.
6. **Billing read authorization gaps:** Read endpoints (`GET /invoices`, `/payments`, `/billing-admins`, `/audit`) lack `requireBillingAuthority()`.
7. **Delegated Billing Admin tenant check:** `setBillingAdmin` does not verify `targetUserId` belongs to `companyId`.
8. **Notification delivery:** `nodemailer` loaded via `require()` in ESM fails silently under Node 22.
9. **Payment UI:** Customer and Platform Super Admin subscription payment UIs are not yet built.
10. **Real PostgreSQL concurrency verification:** Must be executed in CI or staging with `TEST_POSTGRES_URL` before production cutover.

---

## 10. Final Verdict

**`PASS WITH LIMITATIONS`**

All Phase 2B-1 payment integrity controls, database constraints, exact BigInt amount checks, evidence ownership enforcement, strict lock ordering, atomic rollback guarantees, and idempotent HTTP behaviors are implemented and verified with **9/9 Phase 2B-1 test blocks passing (covering all 18 scenarios)**, **13/13 Phase 1 tests passing**, clean `tsc --noEmit`, clean production build, and live server health `200`. The only limitation is that true multi-connection PostgreSQL lock contention could not be executed in this container because no PostgreSQL instance or `TEST_POSTGRES_URL` is available.
