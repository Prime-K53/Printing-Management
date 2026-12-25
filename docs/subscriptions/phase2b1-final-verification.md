# PrintFlow Manager — Phase 2B-1 Final Verification Gate (Read-Only Audit)

**Date:** 2026-12-25  
**Mode:** Strictly read-only verification — no application code, migrations, database records, permissions, or configuration were modified.  
**Verdict:** **`PASS WITH LIMITATIONS`**

No double-settlement, cross-company evidence attachment, or client-asserted privilege escalation bypass was found. However, **real multi-connection PostgreSQL concurrency testing is BLOCKED** by missing PostgreSQL infrastructure in this environment, the `.pg.test.ts` script omits two requested race scenarios, and read-only code inspection surfaced **one concurrent idempotency-replay defect** plus **several medium/low hardening gaps** detailed below.

---

## 1. Files, Code Paths, and Functions Inspected

| File | Functions / Sections Inspected |
| --- | --- |
| `src/server/services/subscriptionService.ts` | `MAX_MONEY_CENTS`, `parseMoneyCents`, `parsePositivePaymentAmountCents`, `normalizePaymentReference`, `writeSubscriptionAuditEvent`, `isPlatformAdmin`, `activateOrRenewSubscription`, `scheduleDowngrade`, `requestCancellationAtPeriodEnd`, `mapPgPaymentError`, `normalizeIdempotencyKey`, `validatePaidOnDate`, `validateEvidenceFileOwnership`, `submitManualPayment`, `verifyManualPayment`, `isBillingAdmin`, `isSubscriptionOwner`, `setBillingAdmin` |
| `src/server/routes/subscriptionRoutes.ts` | `handleErr`, `POST /subscriptions/payments`, `POST /subscriptions/invoices`, `GET /subscriptions/invoices`, `GET /subscriptions/payments`, `GET /subscriptions/billing-admins`, `GET /subscriptions/audit`, `/platform` router middleware (`requireAuth`, `csrfProtection`, `requirePlatformAdmin`), `POST /platform/payments/:submissionId/verify` |
| `src/server/services/entitlements.ts` | `isAllowedInReadOnlyMode`, `requirePlatformAdmin`, `requireBillingAuthority` |
| `src/server/middleware/auth.ts` | `validateServerSession`, `requireAuth` (cookie, Bearer server session, and Supabase JWT paths), `X-Company-Id` membership validation |
| `src/server/dbPostgres.ts` | `withTransaction`, `withSystemDb`, `withCompanyDb` |
| `db/migrations/0163_subscription_foundation.up.sql` | `platform_admins`, `company_billing_admins`, `subscription_invoices`, `subscription_payment_submissions` (composite FKs, `uq_sub_pay_normalized_ref`, RLS policies), `subscription_audit_events` (`trg_sub_audit_immutable`) |
| `db/migrations/0170_subscription_payment_integrity.up.sql` | `chk_subscription_invoices_status`, `idempotency_key`, `uq_sub_pay_company_idempotency`, `uq_sub_pay_one_pending_per_invoice`, `uq_sub_pay_one_approved_per_invoice` |
| `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` | Full script inspected (all 126 lines) |

Repo-wide reference checks were also run for `FOR UPDATE`, `submitManualPayment`, `verifyManualPayment`, `activateOrRenewSubscription`, `validateEvidenceFileOwnership`, `UPDATE subscriptions`, `INSERT INTO subscriptions`, and `INSERT INTO subscription_audit_events`.

---

## 2. Real PostgreSQL Concurrency Verification

### Environment Check (no credentials exposed)
- `TEST_POSTGRES_URL`: **unset**
- `DATABASE_URL`: **unset**
- `PGHOST`: **unset**
- `psql`, `postgres`, `initdb`, `pg_ctl`, `docker`, `podman`: **all missing**

### Result: **BLOCKED / UNPROVEN**
- Real multi-connection PostgreSQL concurrency **could not be executed** in this workspace because no PostgreSQL server binary, container runtime, or disposable `TEST_POSTGRES_URL` database is available.
- PGlite is **not** substituted as proof of PostgreSQL concurrency; it operates over a single WASM PostgreSQL connection serialized in-process by `db.withSystemDb`.

### Gap Found in `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts`
Even when `TEST_POSTGRES_URL` is provided in CI/staging, the existing `.pg.test.ts` script currently covers only:
1. Simultaneous duplicate payment references across two companies/invoices (`PG-RACE-REF-1` vs `pg race ref 1`).
2. Simultaneous duplicate approval of the same `submission.id`.

It does **not** yet test:
- **Two different valid payment submissions attempting to settle the same invoice simultaneously** (both competing submissions on the same `invoice_id` and competing approvals of two distinct submissions on the same `invoice_id`).
- **Concurrent requests with the same `Idempotency-Key` and different payloads** (and same key with identical payloads).
- **Direct post-race assertions** on `subscription_audit_events` row count (exactly 1 `PAYMENT_APPROVED` / 1 `SUBSCRIPTION_ACTIVATED`) and exact `current_period_end` delta (exactly 1 billing period extension).
- **Full HTTP-path verification** through `requireAuth` and `requirePlatformAdmin` (currently calls `verifyManualPayment` directly inside `withTx`).

**Recommended Correction (before closing gate in CI/staging):**
Provision a disposable PostgreSQL instance, expand `phase2b1-payment-concurrency.pg.test.ts` to cover all four requested race scenarios plus audit/period-extension assertions, and execute it with `TEST_POSTGRES_URL`.

---

## 3. Evidence Ownership Security Findings

Checked `validateEvidenceFileOwnership` (`src/server/services/subscriptionService.ts:1073-1119`), `POST /subscriptions/payments` (`src/server/routes/subscriptionRoutes.ts:435-488`), `verifyManualPayment` (`src/server/services/subscriptionService.ts:1512-1518`), `isSubscriptionOwner` (`:1612-1618`), `isBillingAdmin` (`:1602-1610`), `requireAuth` (`src/server/middleware/auth.ts:159-620`), and `requireBillingAuthority` (`src/server/services/entitlements.ts:512-539`).

### Verified Controls (Proven)
- **Trusted company context:** `companyId` comes strictly from `req.auth!.companyId` (verified via server session or Supabase JWT). Any `X-Company-Id` header is verified against active, unrevoked, non-expired `company_memberships` (`auth.ts:317-322, 359-369, 384-395, 603-605`). Client body `companyId` is never trusted.
- **No client-asserted `platform_admin` / `system` scope:** `POST /subscriptions/payments` derives `actor.scope` server-side from `isPlatformAdmin(tx, auth.userId)` and `isSubscriptionOwner(tx, auth.companyId, auth.userId)` (`subscriptionRoutes.ts:463-479`). `POST /platform/payments/:submissionId/verify` sits behind `router.use('/platform', requireAuth, csrfProtection, requirePlatformAdmin)`.
- **Cross-company attachment denied at app + DB layers:** `validateEvidenceFileOwnership` rejects `Number(file.company_id) !== params.companyId` with `403 EVIDENCE_FILE_UNAUTHORIZED` (`:1096-1098`). Even if app logic were bypassed, composite FK `fk_sub_pay_file (company_id, evidence_stored_file_id) REFERENCES stored_files (company_id, id)` (`0163:340-341`) blocks cross-company links at the database level.
- **HTTP-layer revoked/inactive membership blocking:** `requireAuth` blocks `is_active = FALSE`, `revoked_at IS NOT NULL`, and past `expires_on` on all three auth paths (cookie, Bearer server session, and Supabase JWT).
- **Approval recheck executes:** `verifyManualPayment` calls `validateEvidenceFileOwnership` at `:1512-1518` before settling.

### Findings & Ambiguities Identified
1. **[LOW–MEDIUM] Service-layer ownership/billing helpers do not verify active `company_memberships`:**
   - `isSubscriptionOwner` (`subscriptionService.ts:1612-1618`) checks only `subscriptions.owner_user_id`.
   - `isBillingAdmin` (`subscriptionService.ts:1602-1610`) checks only `company_billing_admins.is_active = TRUE AND revoked_at IS NULL`.
   - `validateEvidenceFileOwnership` (`subscriptionService.ts:1100`) short-circuits on `isCreator` (`file.created_by === params.actor.userId`) without checking `company_memberships`.
   - *Mitigation currently in place:* HTTP routes run `requireAuth` first, which blocks inactive/revoked/expired memberships.
   - *Risk:* Any future internal caller, job, or direct service call outside `requireAuth` could authorize a revoked/inactive user.
   - *Recommended correction:* Join/check `company_memberships` (`is_active = TRUE AND revoked_at IS NULL AND (expires_on IS NULL OR expires_on >= CURRENT_DATE)`) inside `isSubscriptionOwner`, `isBillingAdmin`, and the `isCreator` check in `validateEvidenceFileOwnership` (or document/assert HTTP-only use).
2. **[LOW] `company_memberships.expires_on` omitted in `validateEvidenceFileOwnership`:**
   - `subscriptionService.ts:1106-1110` filters `is_active = TRUE AND revoked_at IS NULL`, omitting `expires_on`.
   - *Mitigation:* `requireAuth` already checks `isPastDate(membership_expires_on)`.
   - *Recommended correction:* Add `AND (expires_on IS NULL OR expires_on >= CURRENT_DATE)` to the query for defense in depth.
3. **[LOW] Approval recheck skips original submitter authorization (by design, noted for clarity):**
   - `verifyManualPayment` (`subscriptionService.ts:1513-1517`) passes `scope: 'platform_admin'`, so it re-verifies file existence and `company_id === submission.company_id`, not whether the original submitter still holds access.
   - *Recommended correction:* Keep company/existence check on approval; optionally verify the file has not been soft-deleted if soft deletion is later added to `stored_files`.
4. **[LOW] Cross-company file ID existence oracle:**
   - `validateEvidenceFileOwnership` returns `400 EVIDENCE_FILE_NOT_FOUND` (`:1093`) when a file ID does not exist vs `403 EVIDENCE_FILE_UNAUTHORIZED` (`:1097`) when it exists in another company.
   - *Recommended correction:* Return a uniform `403`/`404` error code and message for both missing and cross-company file IDs.

---

## 4. Idempotency Security Findings

Checked `normalizeIdempotencyKey` (`subscriptionService.ts:1048-1056`), `submitManualPayment` (`:1150-1174, 1269-1298`), `verifyManualPayment` (`:1380-1398`), `mapPgPaymentError` (`:1027-1033`), `subscriptionRoutes.ts:455-483`, and `uq_sub_pay_company_idempotency` (`0170:41-43`).

### Verified Controls (Proven)
- **Key validation & max length:** Trims whitespace, enforces `<= 128` characters, rejects ASCII control characters (`[\u0000-\u001f\u007f]`), returns `400 INVALID_IDEMPOTENCY_KEY`.
- **Company scope:** Scoped to `(company_id, idempotency_key)` in both the pre-check query (`:1156`) and unique index `uq_sub_pay_company_idempotency` (`0170:41-43`). `companyId` comes from `req.auth!.companyId`.
- **Sequential replay & mismatch:** Repeating the same key with the same `(invoiceId, normalizedRef, amountCents)` returns `{ ...prev, idempotentReplay: true }` (HTTP `200`, zero mutations/audits). Changing any of those three fields returns `409 IDEMPOTENCY_KEY_CONFLICT`.
- **Database uniqueness prevents duplicate rows under concurrency:** Two concurrent requests with the same key and different payloads cannot both insert; the loser receives `23505` mapped to `409 IDEMPOTENCY_KEY_CONFLICT` without leaking raw DB errors.
- **Approval idempotency:** `verifyManualPayment` returns `{ ..., idempotentReplay: true }` for repeated `approve` on `'approved'` and repeated `reject` on `'rejected'` with zero duplicate mutation, extension, or audit event; conflicting decisions return `409 PAYMENT_ALREADY_DECIDED`.

### Findings & Defects Identified
1. **[MEDIUM] Concurrent same-key + same-payload race returns `409` instead of `200` idempotent replay:**
   - Location: `src/server/services/subscriptionService.ts:1153-1174` and `:1294-1298`.
   - Root cause: The `idempotency_key` lookup runs **before** locking `subscription_invoices`, and is **not** re-checked after acquiring the invoice lock or after catching `23505` on `uq_sub_pay_company_idempotency`.
   - Effect under concurrent PostgreSQL execution:
     - Request A commits (`201`).
     - Request B either wakes up from `FOR UPDATE` on `subscription_invoices` and hits `409 DUPLICATE_PAYMENT_REFERENCE` (`:1201`) or hits `uq_sub_pay_company_idempotency` on `INSERT` and receives `409 IDEMPOTENCY_KEY_CONFLICT` (`:1027`) even though its payload was identical.
   - Note: No duplicate payment, settlement, or audit row is created — DB integrity is preserved — but safe-retry idempotency semantics break under concurrency.
   - *Recommended correction:* Re-check `idempotency_key` **after** acquiring the `subscription_invoices FOR UPDATE` lock (and handle `uq_sub_pay_company_idempotency` conflict via a fresh read/comparison outside the aborted transaction, or acquire an advisory lock on `(company_id, idempotency_key)` before checking).
2. **[MEDIUM] Incomplete payload fingerprint for idempotency comparison:**
   - Location: `src/server/services/subscriptionService.ts:1162-1165`.
   - Root cause: Replay equality compares only `invoice_id`, `normalized_reference`, and `amount_paid`. It omits `payment_method`, `paid_on`, `evidence_stored_file_id`, and `notes`.
   - Effect: Reusing the same `Idempotency-Key` with a different receipt file, payment method, payment date, or note falsely returns `200 idempotentReplay: true` with the original record instead of `409 IDEMPOTENCY_KEY_CONFLICT`.
   - *Recommended correction:* Store a canonical SHA-256 request fingerprint (or compare all relevant fields including `payment_method`, `paid_on`, `evidence_stored_file_id`, and `notes`) and return `409 IDEMPOTENCY_KEY_CONFLICT` on any mismatch.
3. **[LOW] Whitespace-only `Idempotency-Key` header silently disables idempotency & masks body key:**
   - Location: `src/server/routes/subscriptionRoutes.ts:455-460`.
   - Root cause: Raw header string `"   "` is truthy in `header || body`, so `req.body.idempotencyKey` is ignored and `normalizeIdempotencyKey` returns `null`.
   - *Recommended correction:* Trim before fallback, or explicitly return `400` when the header is present but blank.
4. **[LOW] Case sensitivity not documented/normalized:**
   - `normalizeIdempotencyKey` trims but preserves case. This is standard (UUIDs/opaque tokens) and safe as long as clients treat keys as case-sensitive.

---

## 5. Transaction Correctness Findings

Checked `submitManualPayment`, `verifyManualPayment`, `activateOrRenewSubscription`, `scheduleDowngrade`, `requestCancellationAtPeriodEnd`, `syncSubscriptionLifecycleStatus`, `src/server/dbPostgres.ts:490-555`, and repo-wide grep results.

### Verified Controls (Proven)
- **Global lock order is consistent:**
  - `submitManualPayment`: Lock #1 `subscription_invoices FOR UPDATE`.
  - `verifyManualPayment`: Non-locking lookup of immutable `(company_id, invoice_id)`, then Lock #1 `subscription_invoices` -> Lock #2 `subscription_payment_submissions` -> Lock #3 `subscriptions`. `activateOrRenewSubscription` re-locks `subscriptions` (already held by Lock #3).
  - Lifecycle helpers (`scheduleDowngrade`, `requestCancellationAtPeriodEnd`, `switchTrialPreviewPlan`): Lock `subscriptions` only (never acquire an invoice lock afterwards).
  - No lock-order inversion exists in `subscriptionService.ts`.
- **State re-read after locking:** Both `inv.status` and `submission.status` are fetched by the `FOR UPDATE` queries and re-evaluated immediately afterwards before any write.
- **No activation outside payment transaction:** Repo-wide grep confirms `activateOrRenewSubscription` is called **only** at `subscriptionService.ts:1561` inside `verifyManualPayment`.
- **Audit atomicity:** Every `writeSubscriptionAuditEvent` call uses the caller's `tx`. No independent commit path exists. `subscription_audit_events` is protected by `trg_sub_audit_immutable` (`BEFORE UPDATE OR DELETE`).
- **Rollback safety:** On real PostgreSQL (`src/server/dbPostgres.ts:494-504`), any exception triggers `ROLLBACK` before releasing the pooled client. Trigger-forced failures in `phase2b1-payment-integrity.test.ts` (#16 and #17) confirmed full rollback on PGlite.

### Minor Consistency Findings
1. **[LOW] Rejection path invoice update omits `rowCount` check and terminal non-paid status guard:**
   - Location: `src/server/services/subscriptionService.ts:1412-1432`.
   - Reject checks `inv.status === 'paid'` (`:1412`), but permits rejecting a pending submission against `'void'`/`'cancelled'` invoices and does not verify `rowCount === 1` on `UPDATE subscription_invoices SET status = 'rejected' WHERE ... AND status = 'pending_verification'`. (Harmless for settlement since the invoice stays non-payable, though worth tightening for state symmetry.)
2. **[LOW] `activateOrRenewSubscription` is exported without a private-module guard:**
   - Location: `src/server/services/subscriptionService.ts:794`.
   - Safe today (single call site), but future code could accidentally import and call it outside payment settlement.
   - *Recommended correction:* Keep it internal (unexported) or require a verified settlement record parameter.
3. **[LOW] Approval invoice `UPDATE` is not wrapped in `mapPgPaymentError`:**
   - Location: `src/server/services/subscriptionService.ts:1545-1553`.
   - Low risk because the row is locked and guarded by `rowCount === 1`, but wrapping matches the submission update style.

---

## 6. Proven vs. Unproven vs. Blocked Controls

| Control Area | Status | Basis |
| --- | --- | --- |
| Exact BigInt minor-unit amount check (submit + approve) | **PROVEN** | Code inspection + PGlite tests (#1–#4, defense-in-depth) |
| Paid/void/cancelled invoice rejection on submit & approve | **PROVEN** | Code inspection + PGlite tests (#5, #6) |
| DB uniqueness constraints (`uq_sub_pay_normalized_ref`, `uq_sub_pay_one_pending_per_invoice`, `uq_sub_pay_one_approved_per_invoice`, `uq_sub_pay_company_idempotency`) | **PROVEN** | Migration `0163`/`0170` inspection + PGlite up/down/up & constraint tests |
| Single global lock acquisition order & post-lock status re-read | **PROVEN** | Static inspection of all `FOR UPDATE` sites in `subscriptionService.ts` |
| Single-transaction atomicity (payment + invoice + subscription + audit) | **PROVEN (PGlite) / CODE-VERIFIED (PG)** | `dbPostgres.ts:494-504` + PGlite trigger rollback tests (#16, #17) |
| HTTP-layer RBAC & tenant isolation (Company/Billing Admin denied verify; server-derived scope; composite FK on `stored_files`) | **PROVEN** | Code inspection of `auth.ts`, `entitlements.ts`, `subscriptionRoutes.ts`, `0163` + PGlite RBAC tests (#13–#15) |
| Sequential idempotent replay & mismatch conflict (`409`) | **PROVEN** | Code inspection + PGlite tests |
| Concurrent same-key + same-payload idempotent replay (`200`) | **DEFECT FOUND (UNFIXED)** | Returns `409` on race due to pre-lock check (`subscriptionService.ts:1153-1174`) |
| Idempotency fingerprint covering `payment_method`, `paid_on`, `evidence_stored_file_id`, `notes` | **DEFECT FOUND (UNFIXED)** | Only compares `invoice_id`, `normalized_reference`, `amount_paid` (`:1162-1165`) |
| Service-layer active membership check inside `isSubscriptionOwner` / `isBillingAdmin` / `isCreator` | **DEFECT FOUND (MITIGATED BY `requireAuth`)** | Relies on HTTP middleware; not re-checked inside helper functions |
| True multi-connection PostgreSQL concurrency (`FOR UPDATE` blocking, MVCC races) | **BLOCKED / UNPROVEN** | No `TEST_POSTGRES_URL`, `DATABASE_URL`, PostgreSQL binary, or Docker in container; `.pg.test.ts` also needs 2 additional scenarios |

---

## 7. Remaining Risks (Including Out-of-Scope Items)

- **CI/Staging Gate Required:** Run expanded `phase2b1-payment-concurrency.pg.test.ts` against a real disposable PostgreSQL database before production release.
- **Idempotency Hardening:** Fix concurrent same-key/same-payload replay handling and expand the payload fingerprint to cover all payment fields.
- **Defense-in-Depth Auth:** Add active/unrevoked/non-expired `company_memberships` checks to service-layer ownership/billing helpers and unify missing vs cross-company evidence file error responses.
- **Previously Noted Out-of-Scope Phase 2B-2+ Risks:** `MWK 0.00` plan placeholders, quote-only Diamond self-invoicing, proration credit / period stacking, add-on/top-up activation on approval, read-only `/api/uploads` block for renewal receipts, missing Super Admin receipt download route, unguarded billing read routes, `setBillingAdmin` tenant membership check, ESM `nodemailer` loading, and missing payment UIs.

---

## 8. Final Verdict

**`PASS WITH LIMITATIONS`**

Phase 2B-1's core financial-integrity invariants (exact BigInt amounts, no double-settlement, atomic rollback, single-transaction audit logging, and strict HTTP-layer authorization with composite DB foreign keys) are sound. It cannot be promoted to an unconditional **`PASS`** until:
1. Real multi-connection PostgreSQL concurrency tests (expanded to all four required race scenarios plus audit/period assertions) pass against a disposable PostgreSQL instance via `TEST_POSTGRES_URL`.
2. The two medium-severity idempotency gaps (concurrent same-key/same-payload replay and full payload fingerprinting) are addressed in a follow-up patch.

**Phase 2B-2 has NOT been started.**
