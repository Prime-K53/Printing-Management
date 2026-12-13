# Deployment-Readiness Plan — Close All Audit Gaps to ~99%

Goal: take the audited modules/tabs from their current ratings to a uniform
production standard (target ≥9/10 each) and make the app deployable. This plan
sequences every gap from the module audit into waves with file-level tasks,
acceptance criteria, and tests. No feature work beyond closing audited gaps.

Scoring target: every module ≥9/10; no P0/P1 open; P2 ≤ 2 cosmetic items/module.

---

## Wave 0 — Guardrails (do first, low risk)
- **0.1** Fix `category.toLowerCase()` null crash in `BankingRegisterView.tsx:727` (guard `?.`).
- **0.2** Remove hardcoded sample CSV default in the import modal (`BankingRegisterView.tsx:645`) → empty + placeholder.
- **0.3** Fix shared `Tabs` a11y: add `role="tabpanel"` + `id="panel-{id}"` to the element `aria-controls` points to (`ui.tsx:298`); ensure one panel per tab.
- **0.4** Replace index-keyed rows with stable ids (`ExaminationView.tsx:1409` batch lines; any `key={i}` on editable rows).
- **0.5** Remove dead/placeholder actions (`InvoicesView` `:1553/1655/1665`; COA dead journal modal `:707/1670`).
- **Acceptance:** tsc clean; unit tests green; no behavior change beyond fixes.

## Wave 1 — P0: Authorization & server-authority (integrity)
- **1.1** Add `useAuth` gating + `VIEW_REQUIRED_PERMISSION` entries for `lots`, `estimates`; gate all write buttons in `InventoryOperationsView`, `ProductionScheduleView`, `TaxCodesView`, `FixedAssetsView`, `LotsView`, `EstimatesView`.
- **1.2** Make **contract assessment edit server-authoritative**: add `PUT /contracts/:id/assessments/:n` (recompute schedule/cost) and call it from `handleSaveAssessmentEdit` (`PrintingContractsView.tsx:545`); remove local-only setState success.
- **1.3** Server-source preview/read paths: Tax Forms draft tabs, Home Workflow cash/AR/AP, Customer Statement (server), Dashboard KPIs (server), Payroll preview (server endpoint or label as estimate).
- **1.4** Lots: add edit/void endpoints + UI; client validation (expiry≥receipt, dup lot#, numeric).
- **Acceptance:** server tests for new endpoints; no client-invented money/stock; permission matrix enforced.

## Wave 2 — P1: Consistency (components, tabs, confirmations)
- **2.1** Migrate all hand-rolled tab bars to `Tabs` (SmartOps, FinanceControls, AccessControl, Vendors inner, Inventory filters, QuickPrint chips, Examination chips, Bills chips) + `aria-pressed` on toggle chips.
- **2.2** Standardize action executors on the `resolveActions` fresh-eval + confirmation/pending pattern (Customers, COA account actions, Estimates, Quotes convert, FixedAssets depreciation, Payroll statutory deletes, AccessControl role/revoke, Tax Forms Mark Filed).
- **2.3** Replace hand-rolled modals with `ModalShell`/`AppDialog` (Inventory 4 modals, Production drawer, Examination modals, Contracts `window.prompt` → `appDialog`, FinanceControls schedule modal).
- **2.4** Fix `selectedId` reactivity (`InventoryOperationsView:29`); prune `selectedPaperIds` on filter change (`ExaminationView:332`); fix duplicate contract action ids (`PrintingContractsView:945/951`).
- **2.5** Currency/label fixes: Vendors currency, Payroll pension labels, Customer Statement buckets/openingBalance, Reports budgets fiscal start.
- **Acceptance:** all tabs keyboard-operable; confirmations consistent; no duplicate ids.

## Wave 3 — P1: Data integrity & money
- **3.1** Examination invoice-review discount/charge inputs must be submitted (or removed) — no UI-only totals (`ExaminationView:219/772`).
- **3.2** All Documents: permission-gate route; upload record lookup (not numeric ref); file size/type limit; error banner above modal; dedupe key composite.
- **3.3** Inventory BOM save atomic (price+structure in one call) `:424`.
- **3.4** QuickPrint submit gate on `printing:write` (not `invoices:write`) `:796`; reactive defaults; history empty state.
- **3.5** Production Move Stage whitelist (no free text); downtime endTime>start.
- **Acceptance:** server tests; no UI-only money; no client-invented stock.

## Wave 4 — P2: States, a11y, pagination, cleanup
- **4.1** Add loading/empty/error to bare tables (Payroll runs/employees, Tax draft tabs, Home Workflow, Estimates, Lots, QuickPrint history, Dashboard charts).
- **4.2** A11y: labels for unlabeled inputs (Settings/AccessControl/Reports/TaxForms/Contracts search), touch targets, focus rings, remove `role=button` on `<tr>`, keyboard-operable reconciliation rows.
- **4.3** Pagination on unbounded lists (Vendors, FixedAssets, COA journals/accounts, AllDocs, Reconciliation history, Production board).
- **4.4** Remove dead CSS (`.app-modal`, `.app-topbar`, `.theme-classic/midnight`); remove client KPI duplicates (use server).
- **4.5** Fix Dashboard `amount||1` donut, alert routing, chart a11y.
- **Acceptance:** a11y test pass; no bare tables.

## Wave 5 — Deployment hardening (to 99%)
- **5.1** Env/secret audit: no secrets in repo; `.env.example` complete (SMTP, Twilio/360messenger, DB).
- **5.2** Migrations: ensure 0094–0097 (+ any new) apply on boot; add a migration preflight/backfill report.
- **5.3** Error handling: global error boundary; API error envelope consistent; no silent `.catch(()=>{})` on money paths.
- **5.4** Observability: request logging (already), health endpoint, audit chain verification job.
- **5.5** Build: `pnpm build` + `pnpm lint` + `pnpm test` + `pnpm test:unit` + `pnpm test:e2e` all green; fix the 2 pre-existing IifImport tests.
- **5.6** Docs: README runbook, env vars, backup/restore, SMTP/WhatsApp setup.
- **Acceptance:** clean build, all tests green, no P0/P1 open, a11y/consistency verified.

---

## Module exit criteria (target ≥9/10)
- Every module: gated by permission; server-authoritative writes; shared Tabs/ModalShell/StatCard/DataTable; loading/empty/error; a11y labels/focus; responsive; no dead code.

## Sequencing & effort
1. Wave 0 (hours) → 2. Wave 1 (P0, days) → 3. Wave 2–3 (P1, days) → 4. Wave 4 (P2) → 5. Wave 5 (hardening).
- After each wave: `pnpm lint && pnpm test && pnpm test:unit`.

## Definition of Done (99%)
- All P0/P1 closed; P2 ≤2 cosmetic/module; all tests green; build clean; env documented; migrations apply; a11y/consistency spot-checked; no client-invented money/stock; every write idempotent where money/stock.

## Out of scope
- New features (multi-level BOM, quote→PO, WhatsApp channel already done). Only audited-gap closure + hardening.