# Customer Center — Implementation Plan (for approval; not executed)

Read-only plan. No code/schema/config changed. Each stage lists affected files, DB, API, UI, deps, risks, tests, acceptance. **No stage may begin without separate written authorization.**

Global constraints (apply to every stage): backend-authoritative; no new money engine; exact `NUMERIC(19,4)`; RLS + RBAC + maker-checker + idempotency preserved; design tokens only; no `!important`; no raw hex; preserve 33 pre-existing dirty entries; do not commit/push/deploy.

Next free migration number: **0098** (0001–0097 exist).

---

## Stage 1 — Customer architecture & directory

**Goal:** clean master data + powerful directory.
**DB (migration 0098, additive):** `customers.acquisition_source`; optional `segment`; indexes on `(company_id, customer_status)`, `(company_id, balance)`, `(company_id, LOWER(name))` if absent. No money columns.
**API:** extend `salesRoutes.ts` `GET /customers` with `status,type,hasBalance,overdue,sort,page,pageSize`; new `GET /customers/:id/duplicate-candidates`; `POST /customers/:id/merge` (uses `customer_merge` approval + `audit_log`).
**Service:** `salesService.ts` (filters/pagination), new `customerMergeService.ts`.
**Frontend:** `src/services/commercialApi.ts` (extend `ApiCustomer`, add filters/merge); `src/components/views/CustomersView.tsx` directory; `src/components/customers/CustomerDirectory.tsx`; `NewCustomerModal.tsx` (remove `!important`/arbitrary).
**Deps:** G-01, G-02, G-03, G-06, G-07, G-30.
**Risks:** merge mis-linkage (accounting) → require approval + audit + reversible; taxonomy migration must backfill.
**Tests:** `tests/commercial/customer-merge.test.ts`, directory filter/pagination, tenant isolation.
**Acceptance:** duplicate create blocked with override path; merge reassigns invoices/payments atomically with audit; directory filters/sort/paginate server-side; `ApiCustomer` exposes all master fields.

## Stage 2 — Customer 360 profile

**Goal:** unified profile via one endpoint.
**API:** new `GET /customers/:id/360` (read-only fan-out) in `customerRoutes.ts` → `customerCenterService.ts`.
**Frontend:** `CustomerDetail.tsx` with accessible `Tabs`; `OverviewTab`, `TransactionsTab`, `FinancialAccountTab`, `WalletTab`, `OrdersProductionTab`, `AssessmentsTab`, `CommunicationsTab`, `DocumentsTab`, `AnalyticsTab` (only relevant per type).
**Deps:** G-10, G-33, G-07.
**Risks:** N+1 → server-side `Promise.all`; cost redaction (`exams:view_confidential`).
**Tests:** `tests/commercial/customer-360.test.ts` (shape, redaction, isolation).
**Acceptance:** one request returns all sections; no client balance math; tabs keyboard-accessible; only relevant sections shown.

## Stage 3 — Financial account center

**Goal:** ledger, receivables, credit control, statements.
**DB:** none (reuse). Fix G-12 by passing `'HALF_UP'` at display boundaries; add AR-control reconciliation read endpoint.
**API:** reuse `salesRoutes.ts` (credit profile, statements, aging); new `GET /customers/:id/ar-reconciliation`.
**Frontend:** `FinancialAccountTab` (running balance, as-of statement, aging, credit exposure).
**Deps:** G-12, G-13, G-15, G-16, G-17.
**Risks:** credit-limit enforcement changes business rule → decision register sign-off required.
**Tests:** `tests/accounting/ar-reconciliation.test.ts`, statement as-of, credit-limit.
**Acceptance:** balances tie to server; half-up display; no JS authoritative math; reconciliation endpoint matches GL control.

## Stage 4 — Wallet & deposits

**Goal:** wallet visibility + authorized flows + assessment allocations.
**API:** reuse `walletRoutes.ts`; surface `customer_wallet_allocations` per contract/assessment.
**Frontend:** `WalletTab` (available vs reserved; assessment funds: allocated/consumed/remaining).
**Deps:** G-14, G-26.
**Risks:** cross-ledger (wallet vs contract prepaid) drift → show both + reconciliation status.
**Tests:** `tests/wallet/customer-wallet.test.ts` (extend), reservation release, double-spend guard.
**Acceptance:** no double allocation/spend; reserved separated; negative-wallet recovery shown.

## Stage 5 — School & institutional management

**Goal:** school profiles, contracts, assessments, funding/production visibility.
**API:** reuse `printingRoutes.ts`/`printingRecordsService.ts` (`getExamGroupSummary`, `listExamGroups` filtered by `schoolCustomerId`).
**Frontend:** `AssessmentsTab` + school section in Overview (headteacher/bursar via contacts; per-learner fee; gross/advance/consumed/remaining; invoice/production/QC/delivery status).
**Deps:** G-23, G-24, G-25.
**Risks:** split-brain → key off `exam_batch_group_id`; legacy cost flagged.
**Tests:** `tests/printing/exam-lifecycle.test.ts`, group summary, redaction.
**Acceptance:** assessment rows show all required fields; no second assessment engine; confidential costs hidden.

## Stage 6 — CRM & communications

**Goal:** follow-ups, referrals, segmentation, communication history.
**API:** reuse `smartOpsRoutes.ts` (add `customerId` filter), `commsApi`; new follow-up/notes read.
**Frontend:** `CommunicationsTab` + CRM panel; referral summary (5%/5% spend-only, traceable).
**Deps:** G-22, G-26.
**Risks:** referral misconfig → display config snapshot; no auto-award.
**Tests:** referral attribution/duplicate, comms status.
**Acceptance:** referral benefits traceable, not duplicated; messages show provider status only.

## Stage 7 — Analytics & documents

**Goal:** profitability, intelligence, document repository.
**API:** reuse `printingRoutes` profitability, `documentService`.
**Frontend:** `AnalyticsTab` (LTV, AOV, frequency, gross profit vs revenue vs cash), `DocumentsTab`.
**Deps:** G-33.
**Risks:** mislabel sales as profit → strict labels; legacy cost caveat.
**Tests:** profitability calc, doc access control.
**Acceptance:** revenue/GP/cash distinct; docs tenant-isolated.

## Stage 8 — Portal & AI

**Goal:** customer self-service + AI assistance.
**API:** new public portal routes (ownership tokens, never `withSystemDb`); AI proposals via existing maker-checker (`0084`).
**Frontend:** portal views; AI summary panel (facts from `/360`).
**Deps:** G-42, G-41(partial).
**Risks:** data leak → strict field allowlist; AI hallucination → no auto-exec.
**Tests:** portal ownership, AI no-invented-amounts, maker-checker.
**Acceptance:** portal shows only authorized fields; AI recommendations require approval.

## Stage 9 — Hardening

Performance (indexes, caching), security (audit-chain lock G-40, CSRF store G-43), offline design (G-41) if in scope, regression, visual refinement, docs.
**Acceptance:** quality gate met; no critical security/accounting failure; full regression green (vs baseline).

---

## Cross-stage test commands

`pnpm lint` (baseline: `src/pdf` errors), `pnpm test` (backend), `pnpm test:unit`, `pnpm test:e2e`, plus targeted `test:security/accounting/commercial/wallet/contracts`.

## Approval gate

Technical approval of this plan is **not** implementation authorization. Await explicit written approval per stage.