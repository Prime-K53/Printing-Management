# Prime ERP — Phase 0 Feature Dependencies & Packaging Risks

**Audit Type:** Strictly read-only architectural dependency and risk analysis  
**Date:** 2026-12-24  
**Goal:** Prevent any subscription bundle from exposing a feature whose underlying operational, accounting, data, or security dependencies are disabled or unavailable.

---

## 1. Critical Hard Dependency Chains

| Dependent Feature (Higher Tier) | Required Underlying Capability (Must Be Enabled) | What Breaks If Mis-Packaged |
|---|---|---|
| **GL `2320` Customer Advances** (F-B27–B29) | Double-entry GL (`F-F02`), COA (`F-F01`), Banking (`F-F09`), AR (`F-B19`, `F-B24`), Audit log (`F-F27`) | Advance receipts post Dr Bank / Cr `2320`; allocations post Dr `2320` / Cr `1100`. Without core GL/AR/Banking, advances cannot post or reconcile. |
| **Printing Retainer Contracts & SIG Recovery** (F-E24–E26) | Customer Advances GL `2320` (F-B27–B28), Exam Printing (F-E21), Digital Signatures (F-N06), Scheduler (`scheduler.ts`) | Retainer funding transfers GL `2320` → `2300`; voiding releases `2300` → `2320`. SIG recovery relies on the scheduler for 14-day clock progression & 10% p.a. simple interest. |
| **Finite-Capacity Scheduling & Auto-Scheduler** (F-E15–E17) | Machine Registry (F-E05), Shift Calendars & Downtime (F-E06), Work Orders/Print Jobs (F-E08, F-E10, F-E14) | Auto-scheduling computes run minutes from machine PPM speeds, shift calendars, and downtime exceptions. Missing calendars cause zero-capacity/invalid schedules. |
| **Production Costing & Job Profitability** (F-E18–E20) | Material Costing / FIFO or Item Costs (F-D04, F-D13), Material Issue/Consume/Return (F-E09), Paper/Toner Calculators (F-E02, F-E04) | Estimate-vs-actual and job margin collapse to misleading 100% margins if actual material consumption is blocked in a lower tier. |
| **Automated Replenishment** (F-C06) | 30-day Material Demand Forecast (F-D18), Supplier Performance Scoring (F-C16), Purchase Orders (F-C05), Stock Reservations (F-D11) | Cannot rank suppliers or compute net shortages without active POs, reservations, and supplier history. |
| **Three-Way Matching Engine** (F-C08) | Purchase Orders (F-C05), Goods Received Notes (F-C07), Supplier Bills (F-C09) | Blocking GRNs while offering three-way match leaves every bill permanently unmatched or forced into override. |
| **Sales Exchanges & Defect Replacements** (F-B23) | Inventory (F-D01), Invoices (F-B19), Print Jobs (F-E08), Delivery Notes (F-B17), GL (F-F02) | Exchanges run full return → inspect → destroy → reprint → redeliver workflows; partial gating stalls records mid-state. |
| **Customer Portal & Payment Claims** (F-L18–L19) | Public Catalogue & Enquiries (F-L16–L17), Customer Statements (F-B10), Quotes (F-B11), Payments/AR (F-B24) | Portal users log in to view statements, accept quotes, and submit payment claims that staff review into AR. |
| **Customer Agreements & OTP E-Signing** (F-B33) | Digital Signature Pad (F-N06), Public Verify Page (F-N08), Email Queue or Twilio SMS (F-H02 / F-H10) | OTP verification cannot complete if neither SMTP nor Twilio is configured/enabled. |
| **WhatsApp Document Share Links** (F-H07) | Document QR Engine (F-N05), Consent & Suppression Lists (F-H06), PDF Rendering (F-N04) | Share links check `WHATSAPP_CONSENT_WITHDRAWN` and `WHATSAPP_SUPPRESSED` before issuing tokenized PDF links. |
| **Pricing Simulator, Tiers & Approvals** (F-L09–L12) | Customer Segments (F-B07), Price Lists (F-L08), Maker-Checker Approvals (F-F22) | Tiered pricing and discount-cap exceptions require segment mappings and an approval path to resolve blocked quotes/invoices. |
| **Advanced BI & Forecasting Suite** (F-I18–I25) | GL (F-F02), Invoices (F-B19), Budgets (F-F21), Customer Branches (F-B04), Historical Data | Branch comparison requires `customer_branches`; Budget-vs-Actual requires Budgets; forecasts degrade sharply on tenants with <90 days of history. |
| **Prime Intelligence — 9 Specialists, 11 Tools & Workflows** (F-J04–J13) | LLM Gateway + API Key (F-J01), Token Budget Controls (F-J14), RBAC (`permissions.ts`), Underlying Module Data + Maker-Checker (F-F22) | Each tool invokes live SQL queries against its source ERP domain (e.g. `printing_job_profitability`, `material_requirements_30d`, `cashbook_gl_reconciliation`). Workflows remain read/propose-only unless human approval executes actions. |
| **Document OCR & Bill Draft Prep** (F-J16–J17) | Vision-Capable AI Provider (OpenAI/Gemini/Anthropic in F-J01), Token Budget (F-J14), Supplier Bills (F-C09) | `prepare-bill-draft` writes directly to AP bills; non-vision providers (or OpenRouter models outside `ocrEligibility.ts`) fail extraction. |
| **AI Exam Paper Redesign** (F-J19–J20) | LLM Provider (F-J01), Transcription Pipeline (F-J19), Examination Module (F-E21) | Redesign consumes transcribed specs and outputs print-ready PDF/DOCX/HTML; gating exams doesn't strictly crash export, but removes production follow-through. |
| **Malawi Payroll & Statutory Forms** (F-G02–G14) | Employee Directory (F-G01), GL (F-F02), Bank Accounts (F-F09) | Payroll runs post wage/PAYE/pension journals to GL and generate bank payment files. |
| **Field Delivery GPS & Offline Outbox** (F-E28, F-M07) | Delivery Fleet & Notes (F-E27, F-B17), PWA Service Worker (F-M06) | Offline outbox queues field delivery attempts/POD/GPS mutations only; requires active Delivery Notes module. |
| **Scheduled Reports & Automations** (F-I14, F-J13) | Per-Tenant Scheduler (`scheduler.ts`), Email Queue (`F-H10`) | Without SMTP configured, email queue rows park in `skipped` status (`SMTP transport not configured`). |

---

## 2. Specific Packaging Anti-Patterns to Avoid

1. **Never gate `Customer Advances` GL `2320` reconciliation or `audit_log` behind Diamond.** Silver/Gold customers using even simple advance receipts must retain full mathematical accuracy and immutable audit protection (`G4 Universal`).
2. **Never gate `Consent Management` (`F-H06`) away from any tier that sends messages.** Blocking opt-out/suppression lists creates legal/privacy exposure and breaks Twilio webhook compliance.
3. **Never gate `Bank Reconciliation`, `Trial Balance`, `P&L`, `Balance Sheet`, or `Cash Flow` behind Gold.** A print shop cannot legally operate its books without them.
4. **Never sell `AI Budgets & Token Caps` (`F-J14`) as an upsell.** It is a cost-protection guardrail for both the SaaS operator and the tenant.
5. **Never offer `Three-Way Match` without `GRN`, or `Auto-Replenish` without `PO` + `Supplier Scoring`.**
6. **Never restrict `Silver` to read-only CSV exports without `buildSafeCsv` sanitization (`F-M09`).** Security utilities remain universal.
7. **Never sell `PP` (unbuilt) items on pricing pages:** Specifically exclude custom dashboard builder, sales-rep commissions, `supplier_advances`, cost-centre P&L, 3-statement FP&A, attendance/timesheets, performance appraisals, and inbound live chat.

---

## 3. Technical Enforcement Architecture Gaps & Risks (Phase 1 Prerequisites)

| Risk | Current Codebase Reality | Mitigation Required Before Enforcing Tiers |
|---|---|---|
| **No runtime entitlement middleware** | `src/config/featureFlags.ts` only reads build-time `VITE_*` env vars. `subscription_plans.features JSONB` (`0043`) is never read by middleware. | Build a single server-side `requireEntitlement(featureKey)` middleware reading cached tenant `subscriptions` + `subscription_plans.features`, synced to a client `/api/company/entitlements` bootstrap endpoint. |
| **Shared route views** | Several views share `routeViewId`s via tabs (`FinanceControlsView`, `SmartOperationsView`, `GrowthPortalDeskView`, `BiDashboard`, `ReportsView`). | Gate at the **backend route/service** level first, then hide/badge individual tabs in the UI—never rely on hiding nav items alone. |
| **Background scheduler ignores plans** | `src/server/scheduler.ts` runs `detectAnomalies`, `runPredictiveChecks`, `runDueAutomationsForCompany`, `runContractRecoveryTickForCompany`, and `runDueRecurringInvoices` for **every active company** unconditionally. | Add plan-entitlement guards inside `runTenantTick` so Silver tenants do not consume compute/tokens running Diamond automations or predictive scans. |
| **AI provider BYO-key vs platform-managed billing** | Currently each tenant enters its own encrypted API key in `ai_config`. | Decide commercial model before Diamond launch: **BYO-Key** (lowerCOGS, lower barrier) vs **Managed AI Quota** (higher margin, centralized billing via `ai_usage_attempts` reservation ledger already built!). |
| **Seat-limit race condition** | No `max_users` check currently runs on `users:invite` or `/invitations/accept`. | Enforce `max_users` inside a DB transaction locking active memberships (`FOR UPDATE`) to prevent parallel invite bypass. |
| **Data downgrade / read-only preservation** | No downgrade handler exists (e.g., Diamond → Silver). | Adopt **Graceful Read-Only Preservation**: downgraded tenants retain read/export access to historical records (e.g., old exams, contracts, AI logs, FIFO lots) while blocking **new mutations** on gated features. |
| **Tax jurisdiction label mismatch** | `TaxFormsView` / `PayrollView` / `complianceRoutes.ts` still carry US `1099`/`941`/`W-2` labels alongside Malawi `MWK`/`PAYE`/`MRA`/`P45`. | Standardize statutory labels before marketing Gold Payroll/Tax externally. |
| **Environment-dependent integrations** | Twilio SMS/WhatsApp, SMTP email, Supabase Storage, and off-site backup replication silently skip/degrade when env vars are missing. | Provide pre-flight integration status badges inside Settings so customers don't mistake unconfigured env credentials for broken paid features. |
| **Billing UI placeholder** | `SubscriptionManager.tsx` renders `<ReleaseManager />` for both `billing` and `releases` tabs; `0043` has no invoicing/webhook linkage. | Build real plan-management & manual-invoice/payment-gateway lifecycle only in Phase 2+, keeping local manual invoicing explicitly labeled during Phase 1. |
