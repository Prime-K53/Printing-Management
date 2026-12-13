# Customer Center — Acceptance Matrix

Read-only. Acceptance criteria per stage; each must have verification evidence before stage sign-off.
Status legend: ☐ not started · ☑ verified · ✗ failed.

## Global (every stage)

| AC | Criterion | Evidence required | Status |
|---|---|---|---|
| G-AC1 | No source/schema/config/package/env modified beyond authorized stage files | `git status` diff | ☐ |
| G-AC2 | 33 pre-existing dirty entries preserved | `git status` before/after | ☐ |
| G-AC3 | `pnpm lint` no NEW errors beyond `src/pdf` baseline | tsc output diff | ☐ |
| G-AC4 | Backend + unit + e2e regression green vs baseline | test reports | ☐ |
| G-AC5 | No new money engine; money `NUMERIC(19,4)` | code review | ☐ |
| G-AC6 | RLS/RBAC/maker-checker/idempotency intact | `test:security` | ☐ |

## Stage 1 — Architecture & directory

| AC | Criterion | Test/Evidence | Status |
|---|---|---|---|
| 1.1 | Duplicate create blocked; override/merge path exists | `customer-merge.test.ts` | ☐ |
| 1.2 | Merge reassigns invoices/payments atomically + audited | merge test + `audit_log` | ☐ |
| 1.3 | Directory filters (status/type/balance/overdue), sort, pagination server-side | directory test | ☐ |
| 1.4 | `ApiCustomer` exposes customerType, status, doNotContact, tax, referral | type test | ☐ |
| 1.5 | Tenant isolation on new endpoints | `auth-isolation.test.ts` | ☐ |
| 1.6 | No `!important`/arbitrary values in NewCustomerModal | grep | ☐ |

## Stage 2 — Customer 360

| AC | Criterion | Test/Evidence | Status |
|---|---|---|---|
| 2.1 | `GET /customers/:id/360` returns all sections in one call | `customer-360.test.ts` | ☐ |
| 2.2 | No client-side authoritative balance math | code review | ☐ |
| 2.3 | Tabs keyboard-accessible; only relevant sections per type | a11y test | ☐ |
| 2.4 | Confidential exam costs redacted without permission | redaction test | ☐ |

## Stage 3 — Financial account center

| AC | Criterion | Test/Evidence | Status |
|---|---|---|---|
| 3.1 | Display uses HALF_UP | `ar-reconciliation.test.ts` | ☐ |
| 3.2 | AR reconciliation endpoint ties to GL control | reconciliation test | ☐ |
| 3.3 | As-of statement + running balance correct | statement test | ☐ |
| 3.4 | Credit-limit enforcement per signed decision | credit test | ☐ |

## Stage 4 — Wallet & deposits

| AC | Criterion | Test/Evidence | Status |
|---|---|---|---|
| 4.1 | Available vs reserved separated | wallet test | ☐ |
| 4.2 | No double allocation / double spend | wallet test | ☐ |
| 4.3 | Reservation release correct | wallet test | ☐ |
| 4.4 | Negative-wallet recovery displayed | wallet test | ☐ |

## Stage 5 — School & institutional

| AC | Criterion | Test/Evidence | Status |
|---|---|---|---|
| 5.1 | Assessment shows ref/date/learners/fee/gross/advance/consumed/remaining/invoice/production/QC/delivery | exam-lifecycle test | ☐ |
| 5.2 | Keyed off `exam_batch_group_id` (no split-brain) | group summary test | ☐ |
| 5.3 | No second assessment/production engine | code review | ☐ |

## Stage 6 — CRM & communications

| AC | Criterion | Test/Evidence | Status |
|---|---|---|---|
| 6.1 | Referral 5%/5% traceable, not duplicated | referral test | ☐ |
| 6.2 | Spend-only bonus (no cash-out) | wallet/referral test | ☐ |
| 6.3 | Message status only from provider | comms test | ☐ |

## Stage 7 — Analytics & documents

| AC | Criterion | Test/Evidence | Status |
|---|---|---|---|
| 7.1 | Revenue / gross profit / cash distinct | analytics test | ☐ |
| 7.2 | Docs tenant-isolated; access controlled | doc test | ☐ |

## Stage 8 — Portal & AI

| AC | Criterion | Test/Evidence | Status |
|---|---|---|---|
| 8.1 | Portal shows only authorized fields; ownership enforced | portal test | ☐ |
| 8.2 | AI invents no amounts; proposals need maker-checker | AI test | ☐ |

## Stage 9 — Hardening

| AC | Criterion | Test/Evidence | Status |
|---|---|---|---|
| 9.1 | Audit chain concurrency fixed | audit test | ☐ |
| 9.2 | Performance: search/pagination latency targets | perf smoke | ☐ |
| 9.3 | Full regression green vs baseline | reports | ☐ |

## Quality gate (release)

| Dimension | Weight | Threshold |
|---|---:|---|
| Financial correctness | 20 | 20/20, no critical fail |
| Security & authorization | 15 | 15/15, no critical fail |
| Customer functionality | 15 | ≥14 |
| ERP integration | 15 | ≥14 |
| UI/UX quality | 15 | ≥14 |
| Performance | 8 | ≥7 |
| Offline reliability | 5 | ≥4 (or N/A signed) |
| Testing & regression | 7 | ≥7 |
| **Total** | **100** | **≥99.8 with zero critical failures** |

Critical security/accounting failure auto-blocks release regardless of average.