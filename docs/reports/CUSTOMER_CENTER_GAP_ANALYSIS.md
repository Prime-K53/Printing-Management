# Customer Center — Gap Analysis

Read-only. Each gap: ID, description, evidence, severity, and whether it is a true gap vs. stale-doc myth.

Severity: **C** = critical (blocks release / accounting / security), **H** = high, **M** = medium, **L** = low.

---

## A. Customer data & lifecycle

| ID | Gap | Evidence | Sev |
|---|---|---|---|
| G-01 | **No customer merge / duplicate resolution.** Duplicates can only be blocked at create (409), never reconciled. `customer_merge` exists only as an approval action type. | `salesService.ts:229-248`; `0027:78,91` | **C** |
| G-02 | **Duplicate detection is exact-match only** (name/company/email/phone). Near-duplicates pass; shared generic contacts cause false 409 with no override. | `salesService.ts:229-248` | H |
| G-03 | **No acquisition-source / referral-source field on the master.** Referral lives in a separate subsystem; only `referredByCustomerId` captured at create. | `0030`; `salesService.ts:332-352` | M |
| G-04 | **No customer-specific pricing / price list / per-customer discount.** | none (`price_card_presets` are promo sheets `0019:473`) | H |
| G-05 | **No hard-delete or archive endpoint; no distinct "archived" state.** Archival == `inactive`/`blocked` flag only; no restore workflow. | `salesRoutes.ts` (no DELETE); `salesService.ts:570-582` | M |
| G-06 | **Category taxonomy fixed by CHECK** (`school|corporate|individual|government|nonprofit`); no business/institution/other; adding categories needs a migration. | `0003:10`; `salesService.ts:224-227` | M |
| G-07 | **Frontend/backend type drift.** `ApiCustomer` omits `customerType`, `parentCustomerId`, `doNotContact`, referral, tax-jurisdiction fields the backend stores. | `commercialApi.ts:4-26` | H |
| G-08 | Contact hard-delete (no soft delete) unlike branches. | `customerService.ts:124` | L |

## B. Financial center

| ID | Gap | Evidence | Sev |
|---|---|---|---|
| G-10 | **No single customer-360 / account aggregation endpoint.** UI must fan out to many endpoints (N+1). | `customerRoutes.ts:27-135` | H |
| G-11 | **Client-side "Total A/R" roll-up in JS `number`** (display only) — can diverge from GL AR control; no server AR total endpoint. | `CustomersView.tsx:169` | M |
| G-12 | **Default rounding is `HALF_EVEN`, not `HALF_UP`.** Spec requires half-up; callers omitting mode round banker's. | `src/shared/decimal.ts:57,77,90` | **C** |
| G-13 | **No DB tie between `customers.balance` and GL AR control account.** App-recomputed; a missed recompute path silently drifts. | `commercialHelpers.ts:669-682` | H |
| G-14 | **Two "money held" ledgers** (wallet liability vs contract `allocated_amount`/prepaid) reconcile only within each, not across. | `0020:237-266`; `0023:111-156` | H |
| G-15 | **Credit limit not enforced** (stored, not checked on new invoices). | `salesService.ts:143-185` | H |
| G-16 | No as-of-date/running-balance statement view in UI; aging hardcoded buckets. | `CustomerStatementModal`; prior report G-02/G-08 | M |
| G-17 | No AR total / control-account reconciliation endpoint. | — | M |

## C. Sales / school / production

| ID | Gap | Evidence | Sev |
|---|---|---|---|
| G-20 | **No dedicated returns table** — returns are `credit_memos`; UI must map explicitly. | `0003:295` | M |
| G-21 | **No per-customer negotiated discount model.** | none | M |
| G-22 | **Referral endpoints are workspace-wide**, no `customerId` filter; per-customer filtering is client-side. | `smartOpsRoutes.ts:286` | M |
| G-23 | **Confidential cost redaction** (`exams:view_confidential`) must be honoured or Customer Center leaks costs. | `printingRoutes.ts:1325-1328` | H |
| G-24 | Legacy `cost_status='legacy_unverified'` makes historical exam cost/profit unreliable for display. | `0024:67,248-256` | M |
| G-25 | Exam **batch group** is the billing/production authority; UIs must key off `exam_batch_group_id` to avoid split-brain. | `0083`; `printingRecordsService.ts:2687-2716` | H |
| G-26 | Reversed referral reward can leave negative wallet; UI must show recovery state. | `0031:29-32` | M |

## D. UI / UX

| ID | Gap | Evidence | Sev |
|---|---|---|---|
| G-30 | Directory has **search only** — no status/type/tax/balance filters, no sort, no pagination, no saved filters, no bulk ops, no export, no "no results" state. | `CustomersView.tsx:155-160,451-509` | H |
| G-31 | **No loading skeletons / per-section error retry** — header spinner only; misleading "No customers found" during load. | `:425,1034` | H |
| G-32 | **No tabs / sticky sub-nav** — long vertical card stack. | `:511-1038` | M |
| G-33 | **Printing contracts, documents, activity timeline, LTV/DSO KPIs absent** from detail. | `:514-1031` | H |
| G-34 | **Token/badge drift** — hand-rolled coloured badges, `!important`/arbitrary values, bespoke deposit modal. | `NewCustomerModal.tsx:146…`; `ApplyCustomerDepositModal.tsx:65` | M |
| G-35 | **A11y gaps** — unlabelled search, no listbox roles, missing `scope="col"`, unassociated selects, icon buttons without `aria-label`. | `:455-461,478-505,736-743` | M |
| G-36 | No inline edit of core contact/address; credit-hold binary, no inactive-reactivation in header. | `:590` | L |

## E. Security / technical

| ID | Gap | Evidence | Sev |
|---|---|---|---|
| G-40 | **Audit hash-chain concurrency fork** — tail read unlocked; concurrent audited writes can fork chain. | `src/server/audit.ts:32-61` | **C** |
| G-41 | **No offline sync / conflict resolution** (no SW/IndexedDB/outbox). | — | H |
| G-42 | **No customer self-service portal.** Only QR verify exists. | `documentQrRoutes.ts:43-92` | H |
| G-43 | CSRF store in-memory single-process; not enforced in dev/test. | `csrf.ts:5,38-43` | M |
| G-44 | `customerRoutes` omits `rejectCrossCompanyParams` (not exploitable; inconsistent). | `customerRoutes.ts:22-23` | L |
| G-45 | Dev fallback auth secret; powerful Supabase service-role key; relaxed Helmet/CORS in dev. | `config.ts:32-35`; `supabaseAuth.ts:35-44`; `app.ts:61-84` | M |

---

## Stale-doc myths (do NOT treat as gaps)

The prior `CUSTOMER_CENTER_MODULE_AUDIT_REPORT.md` claims below are **false against current code**:

- "No customer code" → exists `0025:6-16`.
- "No maker-checker on customer create" → exists `salesRoutes.ts:132-149,182-199`.
- "No tax ID" → exists `0025:27-33`.
- "No FX revaluation / opening balance" → exists `0027`, `salesService.ts:377-504`.
- "Single address" → billing/shipping separate `0003:15-16`.

## Dependency-critical gaps (block downstream stages)

1. **G-01** merge — blocks duplicate-free directory (Stage 1).
2. **G-10** 360 endpoint — blocks efficient Stage 2/3 (N+1).
3. **G-12** rounding — blocks financial correctness sign-off.
4. **G-40** audit chain — blocks security sign-off.
5. **G-07** type drift — blocks Stage 2 profile fields.