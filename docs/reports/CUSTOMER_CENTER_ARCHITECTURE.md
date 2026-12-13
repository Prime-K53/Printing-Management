# Customer Center — Target Architecture

Read-only design. No code changed. This describes how Customer Center should be built **on top of**
the existing engines (no duplication), reusing existing tables, services, routes and UI primitives.

---

## 1. Guiding principles

1. **Backend-authoritative.** Every figure comes from existing server endpoints/services; the UI never
   recomputes authoritative balances (AGENTS.md; `commercialApi.ts` pattern).
2. **No new money engines.** Reuse AR (`invoices`/`payments`/`credit_memos`), wallet
   (`customer_wallets`/`customer_wallet_transactions`), GL (`journal_*`), contracts/exam (`0007/0021-0024/0083`),
   referral (`0030-0032`).
3. **Read-only aggregator, not a second app.** Customer Center = a composition layer over existing APIs.
4. **Exact money.** Consume server fixed-point strings; format via `formatDecimal2`/`formatCurrency`.
   Do not sum authoritative balances in JS `number`.
5. **Design-system only.** `PageShell`/`PageHeader`/`Panel`/`StatCard`/`StatusBadge`/`Button`/`ModalShell`/
   `FormField` + tokens (`tokens.css`). No hardcoded hex, no `!important`.

---

## 2. Logical architecture

```
Customer Center (frontend, src/components/customers/*)
        │  read-only fan-out (single 360 endpoint preferred)
        ▼
/api/customers/:id/360  (NEW read-only aggregator, server)   ← Stage 2
        │
        ├── salesService        (AR: balance, credit profile, statements, aging, unapplied)
        ├── customerWalletService (wallet balance, allocations, transactions)
        ├── printingRecordsService (contracts, exam groups/summary, jobs, QC, delivery)
        ├── quoteService        (quotes)
        ├── referral*Service    (attributions/events/cases for this customer)
        ├── customerService     (contacts, branches)
        └── documentService     (customer documents)
        ▼
Existing tables (authoritative): customers, invoices, payments, credit_memos,
customer_wallets, customer_wallet_transactions, printing_contracts,
contract_assessment_milestones, exam_batch_groups, exam_papers, referral_attributions/events
```

**Rule:** the `/360` endpoint performs the fan-out **server-side** (parallel `Promise.all` within one
request, all under `withCompanyDb(auth.companyId, …)` + RLS) to avoid N+1 from the client and to keep a
single authorization boundary.

---

## 3. Data layer (reuse; minimal additions)

No new financial tables. Only additive, non-financial master fields are proposed (Stage 1), each via a
new numbered migration (next free = **0098**), e.g.:

- `customers.acquisition_source` (nullable text/enum) — closes G-03.
- Optional `customers.segment` / tags — CRM (Stage 6).
- A **customer merge audit** using existing `audit_log` + `customer_merge` approval type (no new ledger).

**Do not** add balance columns, duplicate AR tables, or a parallel wallet ledger (G-14).

Money columns stay `NUMERIC(19,4)`; any new numeric is `NUMERIC(19,4)`.

---

## 4. API layer (reuse + one aggregator)

Existing (reuse): `salesRoutes.ts` (customers, credit profile `:221`, statements `:247/279`, invoices,
payments/allocate, credit memos, aging `:891`), `customerRoutes.ts` (contacts/branches), `walletRoutes.ts`,
`quoteRoutes.ts`, `printingRoutes.ts` (contracts/exam), `smartOpsRoutes.ts` (referrals).

New (read-only):
- `GET /api/customers/:id/360` → `{ identity, contacts, branches, financialSummary, creditProfile,
  recentTransactions, wallet, contracts, assessments, quotes, referrals, documents, activity }`.
  Implementation: `customerCenterService.getCustomer360(companyId, customerId)` fanning out to existing
  services. **Read-only, `customers:read` (+ scoped read perms).**
- `GET /api/customers?status=&type=&hasBalance=&overdue=&sort=&page=` — directory query with
  server-side filter/sort/pagination (closes G-30, G-10 directory half).

All new routes: `requireAuth` → `requireReadOrWrite('customers:read', …)` → `rejectCrossCompanyParams` →
`withCompanyDb`. No `withSystemDb` for customer data.

---

## 5. Frontend layer (Customer 360)

Reuse `src/components/common/ui.tsx`. Proposed component tree under `src/components/customers/`:

```
CustomersView (PageShell + PageHeader)
 ├─ CustomerDirectory (filters, sort, pagination, bulk, export)   ← Stage 1
 └─ CustomerDetail (Tabs / sticky sub-nav)                        ← Stage 2
     ├─ OverviewTab        (identity, financial summary, credit, wallet, activity)
     ├─ TransactionsTab    (invoices/payments/credit memos/POS timeline)
     ├─ FinancialAccountTab(ledger, aging, statements, as-of)
     ├─ WalletTab          (balance, reserved, allocations, assessment funds)
     ├─ OrdersProductionTab(quotes, jobs, contracts, QC, delivery)
     ├─ AssessmentsTab     (exam groups: learners, fee, consumed, remaining, status)
     ├─ CommunicationsTab  (history, templates, follow-ups)
     ├─ DocumentsTab       (contracts, POs, statements, attachments)
     └─ AnalyticsTab       (LTV, AOV, frequency, profitability, dormancy)
```

Data: single `getCustomer360` call (cached per selection) + targeted refetch after mutations.
Money: render server strings via `formatCurrency`/`formatDecimal2`; **no client balance math**.

---

## 6. Security architecture

- Every request: authenticated session (cookie/bearer/Supabase JWT) → RBAC permission → company scope →
  RLS (`pms_app_role`, `app.current_company_id`). Unchanged.
- Portal (Stage 8, if built): separate public surface with **per-customer ownership tokens**, never
  `withSystemDb`, never internal notes/costs. Reuse QR-verify safe-field pattern (`documentQrRoutes.ts`).
- AI (Stage 8): facts from `/360` only; suggestions are proposals requiring maker-checker; no auto-execution.
- Audit: fix G-40 (lock tail) before Stage 3 financial surfaces.

---

## 7. Performance architecture

- Server-side directory pagination + indexed search (G-30). Add indexes on `customers(company_id, name)`,
  `(company_id, customer_status)`, `(company_id, balance)` via migration if missing.
- `/360` uses parallel service calls; lazy-load heavy histories (transactions/assessments) on tab open.
- Cache `/360` per customer selection with invalidation on `ACCOUNTING_UPDATED_EVENT` (existing pattern
  `CustomersView.tsx:111-119`).

---

## 8. What NOT to build

- No second AR/wallet/assessment/referral engine.
- No client-side authoritative balance recomputation.
- No `withSystemDb` for customer/portal data.
- No competing token system; no `!important`; no raw hex.