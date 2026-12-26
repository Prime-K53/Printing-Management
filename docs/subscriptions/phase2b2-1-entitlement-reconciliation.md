# PrintFlow Manager — Phase 2B-2.1: Entitlement Matrix Reconciliation & Release Acceptance

**Date:** 2026-12-25  
**Phase:** 2B-2.1  
**Verdict:** **PASS WITH LIMITATIONS**

---

## 1. Repository & Git State

- **Workspace root:** `/app/applet`
- **Git metadata:** `.git` is **missing** (`fatal: not a git repository`). No commit, branch, merge, tag, or PR was fabricated.
- **Last known base SHA from repository docs:** `033ab9656d8558d66df2468cda35ab019ad65814` (PR HEAD `f9f87d7472c74d6b4bc230b052e7ca3255b88317`).
- **Safe Transfer / Recovery Procedure (into the intended Git repository):**
  1. Clone or open the authoritative `Printing-Management` repository on a clean working tree.
  2. Create a dedicated feature branch from `main` (do **not** commit directly to `main`):  
     `git checkout -b fix/phase2b2-1-entitlement-reconciliation`
  3. Copy only the reviewed Phase 2B-2 / 2B-2.1 files (migration `0172_*.{up,down}.sql`, updated `src/server/routes/*.ts`, `src/server/scheduler.ts`, `src/server/services/entitlements.ts`, `src/server/services/subscriptionService.ts`, `tests/subscriptions/phase2b2*.test.ts`, and `docs/subscriptions/phase2b2*.md`) into the repository.
  4. Inspect `git status` and `git diff` to confirm no unrelated user work, lockfiles, or `.env`/runtime artifacts are touched.
  5. Re-run `npx tsc --noEmit`, `npm run build`, the subscription/security/accounting test suites, and commit on the feature branch for review before merging to `main`.

---

## 2. Reconciliation of All 8 Discrepancies

Every discrepancy identified in Phase 2B-2 was audited against `docs/subscriptions/phase0-feature-package-matrix.md` and `docs/subscriptions/phase0-feature-dependencies.md`, and resolved using the existing entitlement engine (`src/server/services/entitlements.ts`) plus additive, reversible migration **`db/migrations/0172_subscription_entitlement_reconciliation.{up,down}.sql`** (without retroactively altering migration `0163`).

| # | Discrepancy | Matrix Authority | Resolution |
|---|---|---|---|
| 1 | Silver limited Customer Advances vs Gold-only `customer_advances.core` | F-B27–B29, F-I11 | Silver (`sales.core`) now allows reads, simple non-contract advance receipts, single-invoice allocations, `register` & `available` reports; `GET /customer-advances/reconciliation` (GL 2320) and `GET /customer-advances/:id/audit` remain **Universal**. Gold (`customer_advances.core`) gates contract-linked receipts, multi-invoice allocations, `allocate-contract`, `reverse`, `reallocate`, `customer_balances` & `ageing` reports. Diamond gates `/transfers` and `/refunds` (`customer_advances.enterprise`, default-deny pending manual-refund decision below) and the remaining 6 reports + unknown report types (`customer_advances.reports`). |
| 2 | Gold limited exam orders vs Diamond-only `printing.exams` | F-E21–E23 | Added **`printing.exams.basic`** (not enabled in Gold base — **default-deny pending commercial sign-off** on base vs paid add-on; enabled in Diamond and grantable via add-on). `GET/POST /printing/exam-batches`, `GET /printing/exam-papers`, `GET /printing/exam-papers/:id/events`, `PATCH /printing/exam-papers/:id` accept `printing.exams.basic` OR `printing.exams`. Spec approval, batch groups, QC, status transitions, cancellations, reprints, deliveries, deletions, and exam reconciliation remain strictly Diamond `printing.exams`. |
| 3 | Printing retainer contracts sharing `printing.exams` | F-E24–E26 | Added **`printing.contracts`** (Gold + Diamond) for standard retainer contracts and **`printing.contracts.enterprise`** (Diamond only) for amendments, assessment changes, legal review approval (`legal-approve`), SIG recovery (`/customer-contracts/sig`, `/recovery`), and `/school-locations`. `GET /printing/contracts/reconciliation` (GL 2300) is **Universal** read-only integrity. Updated `scheduler.ts` `allowContractRecovery` to check `printing.contracts.enterprise`. |
| 4 | Customer departments & consolidated operations using `bi.forecasting` | F-B05 | Added dedicated Diamond key **`customers.departments`** (depends on `sales.crm`). Decoupled from `bi.forecasting`. |
| 5 | Reseller permits using `finance.journal_approvals` | F-B32 | Added dedicated Diamond key **`customers.reseller_permits`** (depends on `sales.core`). Decoupled from `finance.journal_approvals`. |
| 6 | Inventory variants, damage, scrap, transfers & stock counts using `purchasing.extended` | F-D03–D05, F-D07, F-D09–D10, F-D12–D14 | Added dedicated Gold key **`inventory.advanced`** (depends on `inventory.core`) for variants, variant BOMs, item workspace, supplier history, damage, scrap, inter-warehouse transfers, stock counts, and read-only FIFO valuation/lot listing (`GET /inventory/fifo-valuation`, `GET /inventory/lots`, `GET /inventory/:id/lots`). `POST /inventory/lots` moved to Diamond `inventory.landed_cost`. `purchasing.extended` now strictly covers purchasing endpoints. |
| 7 | Tax filing periods & account mappings using `finance.budgets` | F-F19, F-G13–G14 | Added dedicated Gold key **`tax.compliance`** (depends on `finance.core`) for `/tax/filing-periods`, `/tax/account-mappings`, `/tax/mappings`, and `/reports/vendor-1099-summary` (decoupled from both `finance.budgets` and `payroll.malawi`). |
| 8 | Document controls & notification rules using unrelated entitlements | F-N03, F-H09 | Added Diamond **`documents.control`** (depends on `documents.vault`) for `documentControlRoutes.ts` (decoupled from `sales.portal_esign`) and Diamond **`notifications.rules`** (depends on `core.consent_suppression`) for `/notifications/rules` and `/notifications/reconcile` (decoupled from `admin.enterprise_ops`). Updated `scheduler.ts` `allowNotifications` accordingly. |

### Additional Matrix Fix Found During Reconciliation

- **Machine shift calendars & downtime (`productionOpsRoutes.ts`):** Matrix **F-E06** assigns machine shift calendars and downtime tracking to **Gold**, while finite-capacity planning, calendar exceptions, and auto-scheduling (**F-E15–E17**) are **Diamond**. Added Gold key **`printing.shifts`** (depends on `printing.core`) for `/production/machines/:id/downtime` and `/production/machines/:id/shifts`, keeping `/production/planning`, `/calendar-exceptions`, and `/production/jobs/:id/planning` strictly Diamond `printing.scheduling`.
- **Portal response standardization (`portalAndCatalogueRoutes.ts`):** Renamed remaining `featureKey` field on `ENTITLEMENT_REQUIRED` response (line 289) to `feature`.

---

## 3. Migration `0172` Details & Reversibility

- **Up:** `db/migrations/0172_subscription_entitlement_reconciliation.up.sql`
  - Adds 10 canonical keys with `ON CONFLICT (key) DO NOTHING`:
    - Gold + Diamond: `inventory.advanced`, `tax.compliance`, `printing.shifts`, `printing.contracts`
    - Add-on / Diamond (excluded from Gold base pending sign-off): `printing.exams.basic`
    - Diamond only: `printing.contracts.enterprise`, `customers.departments`, `customers.reseller_permits`, `documents.control`, `notifications.rules`
  - Merges keys into `gold` and `diamond` `subscription_plans.features` via JSONB `||` (preserving any existing custom keys/overrides).
  - Leaves `silver` plan features unchanged.
- **Down:** `db/migrations/0172_subscription_entitlement_reconciliation.down.sql`
  - Removes only those 10 keys via JSONB `-` and deletes only those 10 `subscription_entitlements` rows.
- Verified **down → idempotent up → up** on disposable PGlite DB with a custom `custom.keep_me` plan feature preserved intact.

---

## 4. Complete Backend Route Coverage Summary

Automated inventory scan across `src/server/routes/`:
- **Total route files:** 58
- **Total direct `router.<method>` handlers:** 1,054
- **Files with entitlement enforcement (`requireEntitlement`, `requireAnyEntitlement`, or `hasEntitlement`):** 47
- **Files without entitlement middleware (11 — all Universal / Silver Core / Platform & Billing / Helper):**
  - `authRoutes.ts` (9) — Universal authentication
  - `twoFactorRoutes.ts` (5) — Universal 2FA security
  - `backupRoutes.ts` (5) — Universal backups & recovery
  - `companyRoutes.ts` (4) — Core company settings
  - `documentsRoutes.ts` (8) — Core document vault & print render models
  - `excelMasterDataRoutes.ts` (4) — Silver core `reports.core` Excel import/export
  - `navigationRoutes.ts` (1) — Universal navigation badges
  - `publicVerifyCertificateTemplate.ts` (0) — Public HTML rendering helper
  - `subscriptionRoutes.ts` (23: `requirePlatformAdmin` = 3, `requireBillingAuthority` = 9) — Subscription & platform billing
  - `taxRoutes.ts` (3) — Silver core `finance.core` tax codes & VAT summary
  - `userRoutes.ts` (8) — Universal RBAC & invites (seat-limited by `max_users`)

### Universal Integrity Exclusions (Deliberately Ungated)
- GL double-entry engine, trial balance, P&L, balance sheet, cash flow, audit chain verification
- `GET /customer-advances/reconciliation` (GL 2320) and `GET /customer-advances/:id/audit`
- `GET /printing/contracts/reconciliation` (GL 2300)
- `GET /communications/consents`, `GET /communications/suppressions`
- `GET /ai/config`, `GET /ai/audit`, `GET /ai/budget`
- `GET /admin/health`, `GET /admin/audit/verify`, `/backups*`, `/api/sync/ping`, `/auth/2fa/*`, `/subscriptions/*`

### Canonical Entitlement Keys Actively Enforced in Routes (46 keys)
`admin.enterprise_ops`, `ai.automations`, `ai.intelligence`, `ai.ocr_redesign`, `banking.rules`, `bi.core`, `bi.forecasting`, `communications.messaging`, `customer_advances.core`, `customer_advances.enterprise`, `customer_advances.reports`, `customers.departments`, `customers.reseller_permits`, `delivery.gps`, `documents.control`, `documents.qr`, `finance.budgets`, `finance.expense_claims`, `finance.fx_revalue`, `finance.journal_approvals`, `finance.transport_reserve`, `growth.referrals`, `inventory.advanced`, `inventory.auto_replenish`, `inventory.landed_cost`, `notifications.rules`, `payroll.malawi`, `pricing.advanced`, `printing.contracts`, `printing.contracts.enterprise`, `printing.exams`, `printing.exams.basic`, `printing.profitability`, `printing.scheduling`, `printing.shifts`, `purchasing.extended`, `purchasing.three_way_match`, `sales.catalogue`, `sales.core`, `sales.crm`, `sales.exchanges`, `sales.orders_pod`, `sales.portal_esign`, `sales.recurring_invoices`, `tax.compliance` (+ universal `core.*`).

---

## 5. Tests Executed & Actual Results

All tests ran against isolated in-memory PGlite databases (no production credentials used).

| Suite | Result |
|---|---|
| `npx tsx tests/subscriptions/phase2b2-1-reconciliation.test.ts` | **PASS (6/6)** — migration 0172 down/re-up/idempotency, Silver limited advances, printing contracts vs enterprise amendments vs exams tiers, universal GL 2320 & 2300 recon, shift calendars vs scheduling, add-on isolation across all 9 decoupled pairs, forged `x-company-id` & Platform Super Admin boundary, Diamond full access |
| `npx tsx tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` | **PASS (11/11)** — full Silver/Gold/Diamond matrix, public/portal routes, universal services, add-on scoping, forged header & Super Admin separation, `test_demo` isolation, trial/grace/read-only/cancel/scheduled-downgrade lifecycle, fail-closed errors, scheduler gating |
| `npx tsx tests/subscriptions/phase2b1-payment-integrity.test.ts` | **PASS** (Phase 2B-1 unchanged & green) |
| `npx tsx tests/subscriptions/subscription-phase1.test.ts` | **PASS** |
| `npx tsx tests/security/auth-isolation.test.ts` | **PASS (6/6)** |
| `npx tsx tests/accounting/financial-integrity-remediation.test.ts` | **PASS (8/8)** |
| `npx tsx tests/printing/contract-amendments.test.ts` | **PASS** |
| `npx tsx tests/printing/exam-tenant-isolation.test.ts` | **PASS** |
| `npx tsx tests/inventory/inventory-advanced-ops.test.ts` | **PASS (9/9)** |
| `npx tsx tests/accounting/tax-codes.test.ts` | **PASS (4/4)** |
| `compile_applet` (`npm run build`) | **PASS** |
| `lint_applet` (`tsc --noEmit`) | **PASS (0 errors)** |
| Dev server restart + live smoke check | **PASS** (`GET /api/health` → `200`, `GET /` → `200`) |

### Baseline & Environment Notes
- Per `docs/subscriptions/phase2b1-6-ci-baseline-comparison.md`, the full repository CI suite carries **19 pre-existing documented baseline failures** across 164 test files (not re-run in full this turn; targeted regression suites covering all modified domains passed with 0 regressions).
- `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` requires external PostgreSQL (`TEST_POSTGRES_URL`) and was not run locally.

---

## 6. Commercial Decisions Requiring Management Sign-Off

1. **Gold basic examination orders (`printing.exams.basic`):** Matrix F-E21–E23 reads *"Limited (basic exam orders — optional add-on)"*. Currently **default-deny in Gold base** and grantable as an add-on. Confirm whether Gold base should include basic exam orders at no extra charge or keep them as a paid add-on.
2. **Gold manual Customer Advance refund (`F-B29`):** Matrix mentions Gold *"manual refund"* vs Diamond *"full SoD transfer/refund workflow"*. Because only the SoD `/customer-advances/refunds` endpoint exists, it remains **default-deny behind Diamond `customer_advances.enterprise`**. Confirm whether to keep refunds Diamond-only or build a separate non-SoD manual refund workflow for Gold.
3. **Accounting period close granularity (`F-F07`):** Matrix lists Silver as *"year-end lock only"* and Gold as *"monthly soft/hard close + reopen"*. Soft/hard close & reopen remain gated on Gold `finance.budgets`; confirm whether a dedicated `finance.period_close` key and Silver year-end lock endpoint are needed.
4. **Tax jurisdiction label cleanup (`F-G13–G14`):** `/reports/vendor-1099-summary` is now gated cleanly under Gold `tax.compliance`, but US `"1099"` labels should be localized before external Malawi marketing.
5. **Reseller permits UI (`F-B32`):** Backend route `/reseller-permits` is now gated under dedicated Diamond `customers.reseller_permits`; UI remains pending future scope.
6. **Historical cross-tier downgrade reads:** Expired (`read_only`) tenants retain read access to their own tier's historical data while all mutations are blocked (`SUBSCRIPTION_READ_ONLY`). Cross-tier downgrades (e.g., Diamond → Silver) revoke gated route access immediately upon effective timestamp while universal `/api/export` and `/api/backups/*` remain available. Confirm whether read-only viewing of previously created historical exam batches/contracts should be added later via a scoped historical-record check.

---

## 7. Next Steps (Not Started)

- Transfer changes to the authoritative Git repository on a feature branch using Section 1.
- Obtain management sign-off on Section 6 items before finalizing commercial pricing copy.
- **Phase 2B-3** was deliberately **not** started.
