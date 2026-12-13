# Customer Center — Master Audit (Phase 0, Read-Only)

**Product:** Prime Printing ERP
**Repository:** `C:\Users\Rhonald Chiwatu\Desktop\Projects\Printing System`
**Remote:** `https://github.com/Prime-K53/Pro-2026.git`
**Branch:** `main`
**HEAD:** `4f3302438dbcb27330f263ec80440cd67d4c4296` (`4f33024 Frontend redesign: layered CSS …`)
**Audit type:** Strictly read-only. No source, schema, migration, config, package or env files were modified.

> This document is evidence-based. Every claim cites `file:line`. Where the prior audit
> (`CUSTOMER_CENTER_MODULE_AUDIT_REPORT.md`) is stale, that is stated explicitly.

---

## 0. Repository state (recorded before audit)

`git status --porcelain` recorded **33 pre-existing dirty entries** (preserved untouched):

- Modified (tracked): `src/components/admin/HealthDashboard.tsx`, `admin/SubscriptionManager.tsx`,
  `bi/SalesTrendsView.tsx`, `charts/FinancialCharts.tsx`, `common/ui.tsx`,
  `communications/ConsentManagement.tsx`, `communications/InboxView.tsx`,
  `delivery/DeliveryScheduling.tsx`, `layout/AppHeader.tsx`, `layout/SidebarNavigator.tsx`,
  `layout/StatusBar.tsx`, `layout/header/*`, `modals/NewInvoiceModal.tsx`,
  `modals/ReceivePaymentModal.tsx`, `payroll/DeductionRulesView.tsx`, `views/BillsView.tsx`,
  `views/ChartOfAccountsView.tsx`, `views/CustomersView.tsx`, `views/DashboardView.tsx`,
  `views/HomeWorkflowView.tsx`, `views/VendorsView.tsx`, `hooks/useResponsiveHeader.ts`,
  `styles/{modals,overrides,primitives,shell,tokens,views}.css`.
- Untracked: `src/components/charts/SalesOverviewChart.tsx`, `src/components/dashboard/`.

No branch switch, reset, clean, stash, rebase, cherry-pick, commit, push or deploy was performed.

---

## 1. Executive summary

The Customer Center is **substantially built and accounting-safe at the data layer**, but the
**frontend is a partial directory + vertical detail stack**, not a Customer 360 workspace. The
backend is the strength: tenant isolation (RLS + `company_id`), RBAC, maker-checker, idempotency,
tamper-evident audit and exact `NUMERIC(19,4)` money are all implemented and test-backed.

| Dimension | Verdict |
|---|---|
| Customer data model | **Partial** — solid master + contacts + branches; no merge, no acquisition-source, no customer pricing, taxonomy fixed by CHECK. |
| Financial integration | **Strong** — single AR path (`invoices`/`payments`/`credit_memos`), wallet sub-ledger, GL; server-authoritative balances. |
| Sales / school / production | **Strong** — quotes, contracts, exam batches/groups, referral engine all present. |
| UI/UX | **Partial** — directory has search only; detail is a long card stack; states & a11y gaps. |
| Security | **Strong** — RLS, RBAC, maker-checker, idempotency, audit hash chain; gaps: offline, portal, audit-chain concurrency. |
| Testing | **Good** — 79 backend `node:test` files + 30 Vitest files; `lint` has known `src/pdf` baseline errors. |

**Critical blockers to a 99.8 quality target:** no customer merge/duplicate resolution; no
customer-360 aggregation endpoint (N+1 risk); client-side "Total A/R" roll-up in JS `number`;
audit hash-chain concurrency fork; no offline sync; no customer portal.

---

## 2. Customer data architecture (evidence)

- `customers` — `db/migrations/0003_contacts_sales_and_receivables.up.sql:6-31`
  (`company_id`, `customer_type` CHECK `school|corporate|individual|government|nonprofit`,
  `credit_limit NUMERIC(19,4)`, `balance NUMERIC(19,4)`, `is_active`, billing/shipping address).
- Governance add-ons — `0025_customer_master_governance.up.sql`: `customer_code` (`:6-16`),
  `customer_status` (`:19-21`), tax/exemption fields (`:27-33`).
- Center upgrade — `0027_customer_center_upgrade.up.sql`: `currency_code` (`:11-13`),
  opening-balance invoice link (`:23-28`), auto-code trigger (`:34-53`).
- Contacts/branches — `0036_customers_contacts_branches.up.sql:6-20, 35-50`; branch active `0057`.
- Do-not-contact — `0096_customer_do_not_contact.up.sql:2-3`.
- Tenant key is **`company_id`** (no `tenant_id`/`site_id` columns exist). Isolation via composite
  FKs + RLS `p_customers_isolation` (`0003:40-44`).
- CRUD: `src/server/routes/salesRoutes.ts` (`GET/POST/PATCH /customers` `:118-171`,
  credit profile `:221`, statements `:247-279`); contacts/branches `customerRoutes.ts:27-135`.
- Frontend service: `src/services/commercialApi.ts` (`listCustomers` `:304`, `createCustomer` `:308`,
  `updateCustomer` `:328`, credit profile `:341`, statements `:357`). **No `customersApi.ts`.**
- Duplicate detection: exact-match only, create-time (`salesService.ts:229-248`, `409 DUPLICATE_CUSTOMER`).
- Merge: `customer_merge` is only an approval `action_type` (`0027:78,91`); **no route/service implements it.**
- Deletion/archival: customers have **no hard delete / no archive endpoint**; lifecycle via
  `customer_status`/`is_active` (`salesService.ts:570-582`). Contacts hard-delete
  (`customerService.ts:124`); branches soft-deactivate (`customerService.ts:215-227`).

Prior-doc note: `CUSTOMER_CENTER_MODULE_AUDIT_REPORT.md` is **stale** — it predates migrations
0025/0027/0030 and wrongly claims no customer code, no maker-checker, no tax fields, no FX,
no opening balance. Current code contradicts those gaps.

## 3. Financial integration (evidence)

- AR path: `invoices` (`amount_paid`, `balance_due`, `foreign_balance_due`) `0003:151-193`;
  `payments`/`payment_allocations` `0003:240-286`; `credit_memos`/`credit_applications` `0003:295-361`.
- Wallet sub-ledger: `customer_wallets` `0020:71-89`, append-only `customer_wallet_transactions`
  `0020:161-202` with DB reconcile trigger `0020:237-266`.
- GL: `accounts`/`journal_transactions`/`journal_lines` `0002:6-145` with balance invariant
  `0002:157-255` and immutability `0002:258-321`.
- FX: `exchange_rates` `0010:11-22`; invoice FX cols `0010:35-40`; revaluation `0027:95-140`.
- Deposits/write-off: `0065` + forward-fix `0075`.
- Money precision: `NUMERIC(19,4)`; exact BigInt `src/shared/decimal.ts:3` (`SCALE4=10000n`),
  `round4ToCents` `:57-72`, `formatDecimal2` `:77-84`. **Default rounding is `HALF_EVEN`, not `HALF_UP`.**
- Idempotency: `request_keys` `0001:190-201`; wallet atomic claim `customerWalletService.ts:61-124`.
- Authoritative balance: `customers.balance` recomputed by `recalculateCustomerBalance`
  (`commercialHelpers.ts:669-682`) from `getCustomerCreditExposure` (`:621-662`) = Σ`invoices.balance_due`
  − unapplied credit − unapplied payment remainders; wallet excluded (`:617-619`). No SQL view exists.
- Client math: `CustomersView.tsx` shows server `cust.balance` (`:501`) / `inv.balanceDue` (`:768`);
  only roll-up is `totalOutstanding` sum in JS `number` (`:169`).

## 4. Sales / school / production / referral (evidence)

- Quotes: `0062_quotes` + tax/immutability `0078`; routes `quoteRoutes.ts:49-104`.
- Contracts/assessments: `0007:118-196`, lifecycle `0021`, amendments `0022`, gap closure `0023`.
- Exam production: `0024`, D3 quantities `0029`, batch groups `0083`; routes `printingRoutes.ts`.
- Referral: `0019`/`0030`/`0031`/`0032`; services `referral*Service.ts`; workspace
  `smartOpsRoutes.ts:286`. **5% is configuration, not a constant** (`smartOpsService.ts:1113-1139`);
  spend-only enforced (no cash-out path), duplicate-award blocked by unique index `0030:252-254`.
- Returns = `credit_memos` (no dedicated returns table). Customer-specific discount = no first-class model.

## 5. UI/UX (evidence)

`src/components/views/CustomersView.tsx` (1202 lines): `PageShell`/`PageHeader` `:421-442`;
12-col grid `:450`; directory `:451-509` (search only `:155-160`, `:455-461`); detail stack
`:511-1038` (identity `:514-712`, contacts `:714`, branches `:719`, invoices `:724-790`,
unapplied `:792-887`, statements `:889-931`, FX `:933-1031`). No tabs, no timeline, no contracts,
no documents, no LTV/DSO KPIs. Loading is a header spinner only (`:425`); no skeletons; no
per-section retry. Token drift: `!important`/arbitrary values in `NewCustomerModal.tsx`
(`:146,191,206,247,264,276`), bespoke `ApplyCustomerDepositModal.tsx` (`:65`), hand-rolled coloured
badges instead of `StatusBadge`.

## 6. Security & technical (evidence)

- RLS helpers `0001:6-30`; `withCompanyDb` sets role + `app.current_company_id` (`src/server/db.ts:653-666`).
- Auth: cookie/bearer/Supabase JWT (`src/server/middleware/auth.ts:229-385`); RBAC
  `permissions.ts:160-560`; maker-checker `approvalService.ts:280-432,531-537`; CSRF `csrf.ts`.
- Audit: append-only `0006:455-474`, hash chain `0080:5`, `src/server/audit.ts:17-62`.
- **Gaps:** no offline sync (no SW/IndexedDB/outbox); no customer portal (only QR verify
  `documentQrRoutes.ts:43-92`); audit hash-chain tail read is unlocked (`audit.ts:32-61`);
  CSRF store in-memory single-process (`csrf.ts:5`); `customerRoutes` omits `rejectCrossCompanyParams`.

## 7. Test inventory

- Backend: `pnpm test` → `node scripts/run-tests.mjs` (**79** `tests/**/*.test.ts`). Targeted:
  `test:security`, `test:accounting`, `test:commercial`, `test:wallet`, `test:contracts`, etc.
- Frontend: `pnpm test:unit` → Vitest (**30** `src/**/*.test.{ts,tsx}`).
- E2E: `pnpm test:e2e` (Playwright). Lint: `pnpm lint` (`tsc --noEmit`) — **known pre-existing
  `src/pdf/*` errors** (documented in `AGENTS.md`); treat as non-clean baseline.

## 8. Existing functionality to preserve (do not rebuild)

RLS isolation, RBAC + maker-checker, idempotency, audit hash chain, exact money, AR sub-ledger,
wallet sub-ledger + reconcile trigger, quotes, printing contracts + exam batch/group engine,
referral engine, `ModalShell`/`FormField`/`StatusBadge`/`PageShell`/`PageHeader` primitives,
permission-gated actions in `CustomersView`, FX preview-before-post.

## 9. Feature status ledger (summary)

| Capability | Status | Evidence |
|---|---|---|
| Customer master + code + status + tax | Exists | `0003`, `0025`, `0027` |
| Contacts / branches | Exists | `0036`, `0057`, `customerRoutes.ts` |
| Duplicate detection | Partial (exact only) | `salesService.ts:229-248` |
| Customer merge | **Missing** (approval type only) | `0027:78` |
| Acquisition/referral source on master | **Missing** (referral separate) | `0030` |
| Customer-specific pricing | **Missing** | — |
| AR ledger / statements / aging | Exists | `salesRoutes.ts:247,279,891` |
| Credit limit / hold | Partial (not enforced) | `salesService.ts:143-185` |
| Wallet / deposits / allocations | Exists | `walletRoutes.ts`, `0020` |
| Quotes | Exists | `0062`, `quoteRoutes.ts` |
| Contracts / assessments / production | Exists | `0007/0021-0024/0029/0083` |
| Referral 5%/5% spend-only | Exists (config-driven) | `smartOpsService.ts:1113-1139` |
| Communication center | Partial (`InboxView`) | `communications/*` |
| Document repository | Partial (QR + docs) | `0040/0073`, `documentQrRoutes.ts` |
| Customer portal | **Missing** | — |
| AI customer intelligence | Partial (AI subsystem) | `0034/0084/0090` |
| Offline sync | **Missing** | — |
| Customer 360 aggregation endpoint | **Missing** | `customerRoutes.ts` |

See `CUSTOMER_CENTER_GAP_ANALYSIS.md` for full gap detail and `CUSTOMER_CENTER_ARCHITECTURE.md`
for the target design. **Audit stops here pending approval — no implementation performed.**