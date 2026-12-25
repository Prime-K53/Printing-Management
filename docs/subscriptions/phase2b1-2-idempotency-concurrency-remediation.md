# PrintFlow Manager — Phase 2B-1.2: Real PostgreSQL Concurrency Verification & Idempotency Remediation

**Date:** 2026-12-25  
**Phase:** 2B-1.2 (Idempotency Defect Remediation + Real PostgreSQL Concurrency Gate)  
**Verdict:** **`BLOCKED`** *(code remediation, migration 0171, PGlite acceptance tests, Phase 1 regression tests, TypeScript checks, and production build all PASSED; the real PostgreSQL database safety gate and multi-connection concurrency execution are BLOCKED because `TEST_POSTGRES_URL` is not present in the runtime shell environment.)*

Per the completion standard, Phase 2B-1 is **not** marked as a full `PASS` based on PGlite alone.

---

## 1. Database Identity and Safety Verification (STOP GATE)

Before running any external migration, test, or database write, the environment was inspected without printing secret values:

- `TEST_POSTGRES_URL` in shell environment: **NOT SET**
- `DATABASE_URL` in shell environment: **NOT SET**
- `PGHOST` / `SUPABASE_DB_URL` / any `*PG*`/`*POSTGRES*`/`*DB*`/`*SUPA*` env vars: **NOT SET**
- `.env`, `.env.local`, `.env.development`, `.env.test` files in workspace: **NONE FOUND** (only `.env.example` exists)
- Local PostgreSQL binaries (`psql`, `postgres`, `initdb`, `pg_ctl`) and container runtimes (`docker`, `podman`): **ALL MISSING**
- Re-checked after dev server restart: `HAS_TEST_POSTGRES_URL=no`

**Safety Gate Outcome:** **STOPPED** — target PostgreSQL server identity could not be read or verified because the secret is not exposed to the agent shell environment (if configured in AI Studio Secrets, it is not injected into this workspace shell). **Zero** migrations, tests, or writes were executed against any external database.

---

## 2. Independent PostgreSQL Connections

- **Established?** **NO** (blocked by missing `TEST_POSTGRES_URL` in the shell environment).
- The test harness (`tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts`) verifies two distinct `pg_backend_pid()` values at startup and enforces distinct backend PIDs across every overlapping concurrency barrier when executed against a real PostgreSQL instance.

---

## 3. Exact Idempotency Defects Fixed

Both confirmed defects from `docs/subscriptions/phase2b1-final-verification.md` have been remediated in `src/server/services/subscriptionService.ts`, `src/server/routes/subscriptionRoutes.ts`, and migration `0171`:

### Defect A — Concurrent Identical Same-Key Requests Returning False `409`
- **Root cause:** `submitManualPayment` previously checked `idempotency_key` *before* locking `subscription_invoices`, and did not re-check after acquiring the lock or after `23505` on `uq_sub_pay_company_idempotency`. Two simultaneous identical requests could commit one row (`201`) and return `409 DUPLICATE_PAYMENT_REFERENCE` or `409 IDEMPOTENCY_KEY_CONFLICT` to the second request.
- **Fix:** Added a transaction-scoped PostgreSQL advisory lock (`pg_advisory_xact_lock(int4, int4)`) derived from `SHA-256('sub_pay_idem_v1:' + companyId + ':' + idempotencyKey)` (`deriveIdempotencyAdvisoryKeys`), acquired **strictly before** table row locks (global lock order: `#0 advisory (companyId, idempotencyKey)` → `#1 subscription_invoices` → `#2 subscription_payment_submissions` → `#3 subscriptions`).
  - Because `verifyManualPayment` only acquires `#1 → #2 → #3`, deadlock is avoided.
  - Because the second same-key transaction waits on the advisory lock until the first commits or rolls back, it reads the committed record cleanly with zero aborted transaction (`25P02`) and returns `{ ...prev, idempotentReplay: true }` (HTTP `200`) on payload match, or `409 IDEMPOTENCY_KEY_CONFLICT` on payload mismatch.
  - If the first transaction rolls back (e.g., invalid amount/evidence), the lock releases automatically and the second transaction proceeds cleanly.
  - Cross-company requests using the same key hash to different lock keys and do not block each other.

### Defect B — Incomplete Payload Fingerprint Comparison
- **Root cause:** Replay comparison previously checked only `invoice_id`, `normalized_reference`, and `amount_paid`, silently ignoring `payment_method`, `paid_on`, `evidence_stored_file_id`, and `notes`.
- **Fix:** Added `normalizePaymentNotes`, `normalizeOptionalEvidenceId`, `normalizeDbDateText`, and `computePaymentRequestFingerprint` computing a versioned SHA-256 hex digest (`v: 1`) over all canonical normalized fields:
  1. `companyId`
  2. `invoiceId`
  3. `paymentMethod` (`trim().toLowerCase()`)
  4. `normalizedReference` (`uppercase alphanumeric`)
  5. `amountPaid` (exact 2dp BigInt minor-unit string)
  6. `paidOn` (`YYYY-MM-DD` or `null`)
  7. `evidenceStoredFileId` (positive integer or `null`)
  8. `notes` (normalization policy: `null`/`undefined` → `null`; `\r\n` → `\n`; trimmed; empty after trim → `null`; normalized value is also what gets stored)
- Stored durably in nullable column `subscription_payment_submissions.idempotency_request_hash CHAR(64)` (avoids duplicating potentially sensitive text/notes).
- Compared using `crypto.timingSafeEqual`.
- Legacy rows where `idempotency_key IS NOT NULL` and `idempotency_request_hash IS NULL` dynamically compute the canonical hash from the stored row columns (selecting `paid_on::text` to avoid driver timezone shifts) so legacy replays also enforce full-field equality.
- **Route hardening (`subscriptionRoutes.ts`):** Explicitly provided empty/whitespace-only `Idempotency-Key` headers now return `400 INVALID_IDEMPOTENCY_KEY` instead of silently disabling idempotency or masking `req.body.idempotencyKey`. Raw `paidOn` and `notes` strings are passed un-sliced to the service for strict validation and normalization.

---

## 4. Files and Migrations Changed

| File | Change |
| --- | --- |
| `db/migrations/0171_subscription_payment_idempotency_fingerprint.up.sql` | Additive migration adding `idempotency_request_hash CHAR(64)` to `subscription_payment_submissions`. |
| `db/migrations/0171_subscription_payment_idempotency_fingerprint.down.sql` | Clean rollback dropping `idempotency_request_hash`. |
| `src/server/services/subscriptionService.ts` | Added `normalizePaymentNotes`, `normalizeOptionalEvidenceId`, `normalizeDbDateText`, `computePaymentRequestFingerprint`, `deriveIdempotencyAdvisoryKeys`; updated `submitManualPayment` with advisory lock `#0`, full SHA-256 fingerprint storage/comparison, and legacy NULL-hash fallback. |
| `src/server/routes/subscriptionRoutes.ts` | Rejected blank `Idempotency-Key` header with `400 INVALID_IDEMPOTENCY_KEY`; forwarded raw `paidOn` and `notes` for strict validation/normalization. |
| `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` | Added built-in safety checks (blocks `TEST_POSTGRES_URL === DATABASE_URL`, verifies distinct backend PIDs, uses safe SSL config, never prints URLs) and expanded to all 6 overlapping multi-connection PostgreSQL concurrency scenarios with audit and period-extension assertions. |
| `tests/subscriptions/phase2b1-payment-integrity.test.ts` | Fixed legacy replay fixture to include `paidOn` + `evidenceStoredFileId`; added `Connection: close` in `reqJson` helper; added migration `0171` up/down/up test; added comprehensive Defect A + Defect B HTTP test (blank header `400`, concurrent same-key normalized replay `[200, 201]`, mismatch `409` on each of `paymentMethod`/`paidOn`/`evidenceStoredFileId`/`notes`, legacy `NULL` hash fallback replay & conflict, single `PAYMENT_SUBMITTED` audit count). |
| `docs/subscriptions/phase2b1-2-idempotency-concurrency-remediation.md` | This report. |

No Phase 2B-2 features, pricing, proration, entitlements, AI funding, billing UI, payment gateway integration, or unrelated tables were modified.

---

## 5. Concurrency Test Scenarios and Actual Results

### Real Multi-Connection PostgreSQL Suite (`tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts`)

| # | Scenario Implemented | Execution Status |
| --- | --- | --- |
| 1 | Two different valid payment references submitted simultaneously against the same invoice (`1` accepted, `1` `409 PAYMENT_ALREADY_PENDING`) | **SKIPPED / BLOCKED** (`TEST_POSTGRES_URL` unset) |
| 2 | Two simultaneous requests using same `Idempotency-Key` and identical normalized payload (`1` created, `1` `idempotentReplay: true`, same `id`, zero false `409`) | **SKIPPED / BLOCKED** (`TEST_POSTGRES_URL` unset) |
| 3 | Two simultaneous requests using same `Idempotency-Key` and different payloads (`1` accepted, `1` `409 IDEMPOTENCY_KEY_CONFLICT`) | **SKIPPED / BLOCKED** (`TEST_POSTGRES_URL` unset) |
| 4 | Two different submissions racing approval against the same invoice (`1` settled, `1` `409`, DB unique index blocks 2nd `pending_verification` and 2nd `approved`) | **SKIPPED / BLOCKED** (`TEST_POSTGRES_URL` unset) |
| 5 | Simultaneous duplicate payment references across two companies (`1` accepted, `1` `409 DUPLICATE_PAYMENT_REFERENCE`) | **SKIPPED / BLOCKED** (`TEST_POSTGRES_URL` unset) |
| 6 | 3-way concurrent approval retries on same submission (`1` fresh, `2` `idempotentReplay: true`) | **SKIPPED / BLOCKED** (`TEST_POSTGRES_URL` unset) |

Actual CLI output:
```text
SKIPPED: TEST_POSTGRES_URL is not set. Real multi-connection PostgreSQL concurrency was NOT executed in this environment.
```

Each scenario in the file uses barrier synchronization (`createBarrier`) across independent pooled PostgreSQL connections and explicitly asserts distinct `pg_backend_pid()` values.

---

## 6. Subscription-Period and Audit-Event Assertions

- **In `phase2b1-payment-concurrency.pg.test.ts` (NOT YET EXECUTED against real PG):**
  - Scenarios 1–3, 5: assert `PAYMENT_SUBMITTED` audit event count is exactly `1` (and DB submission row count for Scenario 1 is `1`).
  - Scenarios 4 & 6: assert `subscription_invoices.status === 'paid'`, approved submission count is `1`, `subscriptions.status === 'active'`, `current_period_end - current_period_start` is **30 days** (single extension, tolerance `< 0.01` days), `PAYMENT_APPROVED` audit count is `1`, and `SUBSCRIPTION_ACTIVATED` audit count is `1`.
- **In PGlite (`phase2b1-payment-integrity.test.ts` — EXECUTED & PASSED):**
  - Verified exact single `PAYMENT_SUBMITTED` audit count for concurrent same-key replay (`[200, 201]`), plus existing single-extension / zero-partial-record / trigger-rollback assertions (#1–#18).

---

## 7. Regression Test Results

| Command / Check | Result | Notes |
| --- | --- | --- |
| `npx tsx tests/subscriptions/phase2b1-payment-integrity.test.ts` | **PASS (11/11)** | Includes migration `0170` up/down/up, all 18 original scenarios, migration `0171` up/down/up, and Defect A + Defect B HTTP tests. |
| `npx tsx tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` | **SKIPPED** | `TEST_POSTGRES_URL` not set in shell environment. |
| `npx tsx tests/subscriptions/subscription-phase1.test.ts` | **PASS (13/13)** | Zero regressions in Phase 1 subscription foundation. |
| `compile_applet` (`vite build && esbuild ...`) | **PASS** | `Build succeeded - the applet is compiled`. |
| `lint_applet` (`tsc --noEmit`) | **PASS** | Exit code 0, zero TypeScript errors. |
| Live server restart & smoke check | **PASS** | `GET / -> 200`, `GET /api/subscriptions/plans -> 200`. |

*(Note: During verification, updating the replay fingerprint immediately caught an existing test fixture at `phase2b1-payment-integrity.test.ts:356` that omitted `paidOn` and `evidenceStoredFileId` on replay—confirming Defect B previously let differing requests pass as identical replays. That test fixture was updated to send the matching fields.)*

---

## 8. Remaining Limitations

1. **Primary blocker — real PostgreSQL concurrency unexecuted:** `TEST_POSTGRES_URL` is not present in the workspace shell environment. To clear this gate, export `TEST_POSTGRES_URL` pointing to a verified disposable PostgreSQL database and run:
   ```bash
   npx tsx tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts
   ```
   (Do **not** set it to production `DATABASE_URL`; the script refuses to run if both match.)
2. **Previously noted defense-in-depth auth notes (unchanged, outside Defect A/B scope):**
   - Service-layer `isSubscriptionOwner` / `isBillingAdmin` / `isCreator` rely on `requireAuth` for active membership checks (not independently re-checked inside helper functions).
   - `validateEvidenceFileOwnership` returns `400` (missing) vs `403` (cross-company), a minor file ID existence oracle, and omits `expires_on` in its fallback `company_memberships` query.
3. **Out-of-scope Phase 2B-2+ risks remain unchanged:** plan pricing placeholders, Diamond self-invoicing, proration credit / period stacking, add-on activation, read-only `/api/uploads` block, missing Super Admin receipt download route, unguarded billing read routes, `setBillingAdmin` tenant membership check, ESM `nodemailer` loading, and missing payment UIs.

---

## 9. Final Verdict

**`BLOCKED`**

Defects A and B are cleanly fixed, migration `0171` is applied and reversible, and all local PGlite acceptance tests (`11/11`), Phase 1 regression tests (`13/13`), TypeScript checks, and production build pass. However, because `TEST_POSTGRES_URL` is not visible in this environment's shell, the **database safety gate stopped** before any external connection could be verified and the **6 real multi-connection PostgreSQL concurrency scenarios could not be executed**. Once `TEST_POSTGRES_URL` is exposed to a runner with network access to a disposable PostgreSQL database and `phase2b1-payment-concurrency.pg.test.ts` passes all 6 scenarios, Phase 2B-1 can be promoted to a full **`PASS`**.

**Phase 2B-2 has NOT been started.**
