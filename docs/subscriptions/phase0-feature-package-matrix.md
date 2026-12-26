# Prime ERP — Phase 0 Silver / Gold / Diamond Package Matrix

**Status:** Approved commercial decisions recorded 2026-12-26 (see `docs/subscriptions/phase2b-commercial-decisions-register.md`).  
**Key Principle:** Every classification uses exact behavior—no vague "Basic" or "Advanced" labels. Security, double-entry integrity, tenant isolation, audit trails, consent compliance, backups, and data export remain **Universal** across every tier.

### Legend
- **Universal** — Always included in every plan (never withheld for monetization).
- **Included** — Full capability enabled.
- **Limited** — Specific, clearly defined operational scope/usage limit (stated explicitly).
- **Not included** — Blocked server-side (and hidden/upsell-badged in UI).
- **Premium exclusive** — Diamond flagship capability.
- **Exclude (Unbuilt)** — `PP` / absent item; must NOT be marketed until built.

---

## Package Positioning Summary

| Dimension | **Silver** (Essential Print Shop) | **Gold** (Professional Operations & Finance) | **Diamond** (Enterprise Intelligence & Automation) |
|---|---|---|---|
| **Target Customer** | Solo/small copy shops & quick-print businesses (1 company, single site) | Growing commercial printers, school-exam suppliers & multi-team shops | Multi-company groups, high-volume commercial/exam presses, schools/SIG networks |
| **Operational Focus** | Run counter POS, quote, invoice, buy stock, print jobs, keep compliant GL books | Control margins, warehouse counts, payroll, retainers, CRM, WhatsApp, scheduled ops | Automate planning, AI agents, OCR, forecasting, pricing governance, full controls |
| **Recommended Seats** | Up to **3** active users *(add-on seat packs available)* | Up to **10** active users *(add-on seat packs available)* | **25+** active users *(custom enterprise packs)* |
| **Companies / Branches** | 1 company; no branch-isolated reporting | 1 company; customer sub-branches & branch statements | **Multi-company** switching + branch comparison BI |
| **AI Usage Allowance** | Not included *(optional paid AI trial/pack)* | Optional metered **Add-on** or light cap *(e.g. basic anomaly alerts read-only)* | Included **high-tier token budget** (chat, 9 specialists, OCR, workflows, automations) |
| **Core Financial Books** | Full GL, COA, Banking, Recon, AR/AP, VAT, P&L/BS/CF/TB | Adds Fixed Assets, Budgets, Payroll, Period Close, Advances, FX rates | Adds FX Revaluation, Journal Approvals, Checklist Policies, Transport Reserve, FP&A BI |

---

## Detailed Module-by-Module Matrix

### A. Business Dashboard & Navigation

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| Hub nav, deep links, SSE live refresh | F-A07, F-A09, F-A10 | FI | Universal | Universal | Universal | Foundational | Always allowed | Auth + RBAC |
| Financial KPI cards, GL chart, alerts & badges | F-A01–A02, F-A04–A06, F-A08 | FI | Included | Included | Included | Core | Default allowed | GL + Sales + Inventory |
| Printing contract pipeline widget | F-A03 | FI | Not included | Included | Included | Medium | UI gate + API check | F-E24 (`contracts`) |
| Transaction context menu, drawer & audit timeline | F-A11 | FI | Limited *(detail drawer read-only; no bulk actions)* | Included | Included | Medium | Flag + route gate | Audit log |
| Drag-and-drop custom dashboard builder | F-A12 | PP | Exclude (Unbuilt) | Exclude (Unbuilt) | Exclude (Unbuilt) | — | Not built | — |

### B. Customers, CRM, Agreements & Sales

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| Customer CRUD, contacts, statements, invoices, payments, quotes | F-B01, F-B03, F-B10, F-B11, F-B14, F-B19, F-B21, F-B24 | FI | Included *(up to 500 customers in Silver or unlimited — recommend unlimited to avoid churn)* | Included | Included | Core | Default allowed | GL + AR `1100` |
| Customer Center workspace & timeline | F-B02 | FI | Limited *(balance & docs only)* | Included *(full timeline & school summary)* | Included | High | Route gate `/customers/:id/center` | F-B01, F-B06 |
| Customer sub-branches, branch codes & cross-branch payments | F-B04, F-B25 | FI | Not included | Included | Included | **High** | Middleware on `/branches` & `target_branch_id` | F-B01 |
| Customer departments & consolidated statements | F-B05 | FI | Not included | Not included | Premium exclusive | **High** | Middleware `customers:manage_departments` | F-B04, F-B10 |
| CRM interaction log & follow-up attention queue | F-B06 | FI | Not included | Included | Included | **High** | Gate `/crm/*` & scheduler sweep | F-B01 |
| Customer segments | F-B07 | FI | Not included | Included | Included | High | Gate `/customer-segments`, `/pricing/segments` | F-L08 |
| Credit limits, credit holds & approvals | F-B08 | FI | Not included | Included | Included | **High** | Gate credit limit/hold routes | F-B01, F-B19 |
| Customer merge & approval | F-B09 | IL | Not included | Not included | Premium exclusive | Medium | Gate `customers:merge` | Audit trail |
| Quote approvals, pipeline, renew/duplicate/resend | F-B12–B13 | FI | Limited *(status change only; no formal approval/pipeline analytics)* | Included | Included | High | Gate `/quotes/pipeline`, `/approve` | F-B11 |
| Sales orders & split fulfillment + delivery guard override | F-B15–B16 | FI | Not included | Included | Included | **High** | Gate `/sales-orders/*` | F-B14, F-D11 |
| Delivery Notes (POD) & delivery disputes | F-B17–B18 | FI | Not included | Included | Included | **High** | Gate `/delivery/notes/*` | F-B15 / F-B19 |
| Invoice voiding, write-offs, dispute flag & credit memos | F-B20, F-B22 | FI | Limited *(void own same-day draft/unpaid invoice; no write-offs)* | Included *(full credit memos & write-offs)* | Included | High | Gate `/write-off`, `/credit-memos` | GL + AR |
| Sales Exchanges & defect replacements (26 endpoints) | F-B23 | FI | Not included | Not included | Premium exclusive | **High** | Gate `/sales-exchanges/*` | F-D01, F-E08, F-B17 |
| Customer Wallet (prepaid deposit account) | F-B26 | FI | Not included | Included | Included | High | Gate `/wallets/*` | GL `2320`/Wallet |
| Customer Advances — standalone receipts, allocations, reversals, reallocations | F-B27–B28 | FI | Limited *(simple receipt & single-invoice allocation only; no reversals/reallocations)* | Included *(full receipts, allocations, reversals, atomic reallocations, contract funding)* | Included | **Very High** | Gate `/customer-advances/*` | GL `2320`, `1100` |
| Customer Advances — transfers, SoD refunds, audit reconstruction & 10 reports | F-B29 | FI | Not included | Limited *(reports register/available/customer balances; no refund capability)* | Premium exclusive *(full SoD transfer/refund workflow + all 10 reconciled reports)* | **Very High** | Sub-route entitlement checks | F-B27–B28 |
| Recurring invoices & automated billing | F-B30 | FI | Not included | Included *(up to 25 active schedules)* | Included *(unlimited)* | **High** | Gate `/recurring-invoices` + scheduler | F-B19, Scheduler |
| Payment reminders, rules & collections log | F-B31 | FI | Limited *(manual email send)* | Included *(automated rules & log)* | Included | High | Gate `/reminder-rules`, `/process-due` | F-H10 |
| Reseller permits | F-B32 | BO | Not included | Not included | Premium exclusive *(once UI added)* | Low | Backend gate `/reseller-permits` | F-B01 |
| Customer payment agreements, OTP e-signing & public verification | F-B33 | FI | Not included | Not included | Premium exclusive | **Very High** | Gate `/customer-contracts`, `/public/contracts/*` | F-N06, F-H02/H10 |
| Sales-rep commission ledger | F-B34 | PP | Exclude (Unbuilt) | Exclude (Unbuilt) | Exclude (Unbuilt) | — | Not built | — |

### C. Purchasing, Suppliers & Expenses

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| Vendors, POs, bills, bill payments, direct expenses, AP aging | F-C01–C02, F-C05, F-C09–C10, F-C13, F-C18 | FI | Included | Included | Included | Core | Default allowed | GL + AP `2000` |
| Purchase Requisitions (PR) & PR→PO conversion | F-C03–C04 | FI | Not included | Included | Included | High | Gate `/requisitions/*` | F-C05 |
| Automated Replenishment (shortage forecast, vendor ranking, approvals) | F-C06 | FI | Not included | Not included | Premium exclusive | **Very High** | Gate `/procurement/replenishment/*` | F-D18, F-C16 |
| Goods Received Notes (GRN) | F-C07 | FI | Not included | Included | Included | High | Gate `/goods-receipts/*` | F-C05, F-D06 |
| Three-Way Matching Engine (PO ↔ GRN ↔ Bill) & overrides | F-C08 | FI | Not included | Not included | Premium exclusive | **High** | Gate `/match/evaluate`, `/match/override` | F-C05, F-C07, F-C09 |
| Batch bill payment runs & vendor credits | F-C11–C12 | FI | Not included | Included | Included | High | Gate `/batch-run`, `/vendor-credits` | F-C09–C10 |
| Employee expense claims (submit/approve/reimburse) | F-C14 | FI | Not included | Included | Included | High | Gate `/expenses/claims/*` | F-F22 (optional), F-G01 |
| Supplier performance scoring & price variance | F-C16–C17 | FI | Not included | Included | Included | **High** | Gate `/bi/supplier-performance` | F-C05, F-C09 |
| Supplier advances subledger | F-C15 | PP | Exclude (Unbuilt) | Exclude (Unbuilt) | Exclude (Unbuilt) | — | Not built | — |

### D. Inventory, Materials, Warehouses & FIFO Costing

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| 4-type catalog, stock receipts/adjustments, reorder alerts | F-D01, F-D06, F-D15 | FI | Included *(1 default warehouse)* | Included | Included | Core | Default allowed | GL `1200` |
| Raw material invoice-line guard trigger | F-D02 | FI | Universal | Universal | Universal | Integrity | DB trigger | F-D01 |
| Item variants, BOMs & authoritative cost rollups | F-D03–D04 | FI | Limited *(single-level BOMs; no variants)* | Included *(variants + variant BOMs + sync)* | Included | **High** | Gate `/variants`, `/variantId/bom` | F-D01 |
| Item workspace & full movement/consumption history | F-D05 | FI | Limited *(basic movement list)* | Included *(full workspace + supplier history)* | Included | Medium | Route sub-tab gate | F-D01 |
| Inter-warehouse stock transfers | F-D07 | IL | Not included | Included *(up to 3 warehouses)* | Included *(unlimited)* | **High** | Gate `/inventory/transfer*` | `warehouses` table |
| Physical stock counts (draft/submit/dispute/post) & damage/scrap | F-D09–D10 | FI | Limited *(manual adjustment only)* | Included *(full formal count & dispute workflow)* | Included | **High** | Gate `/stock-counts/*`, `/damage`, `/scrap` | F-D06 |
| Stock reservations | F-D11 | FI | Not included | Included | Included | **High** | Gate `inventory:reserve` | F-B15 / F-E08 |
| Lot/batch tracking, FIFO cost layers & landed cost capitalization | F-D12–D14 | FI/BO | Not included | Limited *(FIFO valuation read + lot listing)* | Premium exclusive *(full lot override + landed cost capitalization)* | **Very High** | Gate `/lots/:id/landed-cost`, `inventory:override_lot` | F-D06, GL `1200` |
| Inventory valuation vs GL `1200` recon & turnover | F-D16, F-D19 | FI | Limited *(summary total only)* | Included | Included | High | Gate `/bi/inventory-turnover` | F-D13, GL `1200` |
| Stock investment intelligence & 30-day shortage forecasting | F-D17–D18 | FI | Not included | Not included | Premium exclusive | **Very High** | Gate `/bi/stock-intelligence`, predictive checks | F-D11, F-E15 |
| Warehouses settings UI | F-D08 | PP | Exclude (Unbuilt) | Exclude (Unbuilt) | Exclude (Unbuilt) | — | Not built | — |

### E. Production, Printing, Examinations & Fleet

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| Quick Photocopy & Print, paper/toner calculators, machine list | F-E01–E02, F-E04–E05 | FI | Included *(up to 3 machines)* | Included *(up to 15 machines)* | Included *(unlimited)* | Core | Machine count limit | F-D01 |
| Imposition & signature planning engine | F-E03 | FI | Not included | Included | Included | **High** | Gate UI/calculator tab | F-E02 |
| Printing jobs (create, cancel, reprint, deliver, invoice, complete-stock) | F-E08, F-E13 | FI | Included *(basic job lifecycle)* | Included *(+ budget approval)* | Included | Core | Gate `/approve-budget` | F-D01, F-B19 |
| Material reserve/issue/consume/return, stage routing, finishing, QC | F-E09–E12, F-E14 | FI | Limited *(simple consume & complete)* | Included *(full routing, finishing, QC, work orders)* | Included | **Very High** | Gate `/production/*`, `/qc`, `/work-orders` | F-D11, F-E05 |
| Machine shift calendars & downtime tracking | F-E06 | FI | Not included | Included | Included | High | Gate `/shifts`, `/downtime` | F-E05 |
| Finite-capacity scheduling, auto-scheduler & bottleneck detection | F-E15–E17 | FI | Not included | Not included | Premium exclusive | **Very High** | Gate `/production/planning/*` | F-E06, F-E10 |
| Job profitability, estimate-vs-actual, WIP aging & spoilage reports | F-E18–E20 | FI | Limited *(basic revenue vs material summary)* | Included *(full cost breakdown & variance reports)* | Included | **Very High** | Gate `/reports/printing-*`, `/estimate-vs-actual`, `/wip-aging` | F-E09, F-D04 |
| Examination printing module & group workflow + reconciliation | F-E21–E23 | FI | Not included | Not included in base *(optional paid add-on once SKU/billing/activation exist)* | Included *(full confidential batching, QC, group workflow & recon)* | **Very High** | Gate `/printing/exam-*`, `exams:view_confidential` | F-E08, F-B19 |
| Printing retainer contracts (GL `2300`), amendments, signatures & SIG recovery | F-E24–E26 | FI | Not included | Limited *(standard retainer contracts)* | Premium exclusive *(amendments, multi-zone SIG, 14-day clock, 10% interest, legal approval)* | **Very High** | Gate `/printing/contracts/*`, `contracts:legal:approve` | F-B27–B28, GL `2300` |
| Delivery fleet (vehicles, drivers, license checks, schedules) | F-E27 | FI | Not included | Included *(up to 5 vehicles)* | Included *(unlimited)* | High | Gate `/delivery/vehicles`, `/drivers`, `/schedules` | F-B17 |
| Field delivery GPS capture & offline driver confirmation | F-E28 | FI | Not included | Not included | Premium exclusive | **High** | Gate `/gps`, `delivery:override_gps` | F-E27, F-M07 |
| Finishing options master settings UI | F-E07 | PP | Exclude (Unbuilt) | Exclude (Unbuilt) | Exclude (Unbuilt) | — | Not built | — |

### F. Finance, Accounting, Banking & Controls

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| Double-entry GL, balance trigger, audit chain, GL `2320` recon, MWK default | F-F02, F-F27–F29 | FI | Universal | Universal | Universal | Integrity | Never gated | Core DB |
| COA, manual journals, reversals, opening balances, financial years, payment terms | F-F01, F-F03, F-F05–F06, F-F24 | FI | Included | Included | Included | Core | Default allowed | F-F02 |
| Bank accounts, check register, deposits, transfers, bank reconciliation | F-F09–F10, F-F13 | FI | Included | Included | Included | Core | Default allowed | F-F02 |
| Bank statement import, duplicate detection & auto-categorization rules | F-F11–F12 | FI | Not included | Included | Included | **High** | Gate `/banking/imports`, `/rules`, `/recon-rules` | F-F09 |
| Accounting periods, soft/hard close & reopen | F-F07 | FI | Limited *(year-end period lock)* | Included *(monthly soft close, hard close & controlled reopen)* | Included *(+ advanced period-close approvals & checklists)* | High | Dedicated `finance.period_close` entitlement *(follow-up implementation)* | F-F02 |
| Journal approvals, control events & period-close checklist policies | F-F04, F-F08 | FI | Not included | Not included | Premium exclusive | **High** | Gate `/accounting/control-events`, `/checklist-policy` | F-F07, F-F22 |
| Fixed assets register, depreciation run, disposal & roll-forward | F-F14–F15 | FI | Not included | Included | Included | **High** | Gate `/fixed-assets/*` | F-F02 |
| Multi-currency & FX rates table | F-F16 | FI | Not included | Included | Included | High | Gate `/fx/rates` | F-F02 |
| FX revaluation engine | F-F17 | FI | Not included | Not included | Premium exclusive | High | Gate `/fx-revaluation/*` | F-F16 |
| Tax codes, VAT summary / tax return aggregation | F-F18, F-F20 | FI | Included | Included | Included | Core | Default allowed | F-F02 |
| Tax account mappings & filing period workflow | F-F19 | FI | Not included | Included | Included | High | Gate `/tax/filing-periods`, `/tax/mappings` | F-F18 |
| Budgets & Budget-vs-Actual reporting | F-F21 | FI | Not included | Included | Included | **High** | Gate `/budgets`, `/reports/budget-vs-actual` | F-F02 |
| Maker-checker approval workflows & threshold policies | F-F22 | FI | Not included | Limited *(fixed default approval)* | Premium exclusive *(configurable multi-threshold policies)* | **Very High** | Gate `/approvals/policies` | RBAC |
| Transport Reserve Fund (% of sales) | F-F23 | FI | Not included | Not included | Premium exclusive | High | Gate `/transport-reserve/*` | F-B19, F-F02 |
| Transaction policies / cost centres / 3-statement FP&A | F-F25–F26, F-F30 | PP | Exclude (Unbuilt) | Exclude (Unbuilt) | Exclude (Unbuilt) | — | Not built | — |

### G. Workforce, Payroll, Leave & Tax Compliance

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| 5-role RBAC, permission matrix, user invites & management | F-G15–G16 | FI | Universal *(subject to plan seat limit)* | Universal *(subject to plan seat limit)* | Universal *(subject to plan seat limit)* | Foundational | Enforce `max_users` only | Auth |
| Employee directory & sensitive-field redaction | F-G01 | FI | Included | Included | Included | Core | Default allowed | RBAC |
| Malawi payroll runs, payslips, GL recon, bank file, PAYE/pension config | F-G02–G06, F-G19 | FI | Not included | Included *(up to 30 employees)* | Included *(unlimited)* | **Very High** | Gate `/payroll/*` + employee count cap | F-G01, F-F02 |
| Salary structures, allowances, deduction rules, salary advances, loans | F-G07–G11 | FI | Not included | Included | Included | **High** | Gate `/payroll/*` | F-G02 |
| Leave types, balances & request workflow | F-G12 | FI | Not included | Included | Included | High | Gate `/leave/*` | F-G01 |
| Tax forms (PAYE/P45/VAT/contractor summaries) & legacy 1099 endpoint | F-G13–G14 | IL | Limited *(VAT return only)* | Included *(localize US/1099 labels & verify Malawi requirements before launch)* | Included | High | Gate `/tax-forms` tabs | F-G02, F-F18 |
| Time/attendance & performance appraisals | F-G17–G18 | PP | Exclude (Unbuilt) | Exclude (Unbuilt) | Exclude (Unbuilt) | — | Not built | — |

### H. Communications, WhatsApp & Notifications

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| Consent management & suppression lists | F-H06 | FI | Universal | Universal | Universal | Compliance | Never gated | Privacy |
| Notification Centre inbox & SMTP email queue | F-H08, F-H10 | FI/IL | Included *(system alerts + invoices)* | Included | Included | Core | Default allowed | SMTP config |
| Comms inbox, Twilio SMS/WhatsApp dispatch, webhook, templates, costs | F-H01–H05 | FI/IL | Not included | Included *(metered SMS/WA pass-through)* | Included *(higher bundled allowance)* | **Very High** | Gate `/communications/*` | F-H06, Twilio env |
| WhatsApp document share links (verified, revocable) | F-H07 | FI | Not included | Included | Included | **High** | Gate `/whatsapp/*` | F-N05 |
| Customer comms history panel & bulk marketing campaigns | F-H11–H12 | FI | Not included | Included | Included | **High** | Gate `/smart-ops/marketing/*` | F-H01–H02, F-H06 |
| Notification rules engine & scheduled alerts | F-H09 | FI | Not included | Not included | Premium exclusive | High | Gate `notifications:manage_rules` | Scheduler |
| Two-way inbound email / live chat | F-H13 | PP | Exclude (Unbuilt) | Exclude (Unbuilt) | Exclude (Unbuilt) | — | Not built | — |

### I. Analytics, Financial Reporting & BI Suite

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| GL, Trial Balance, P&L, Balance Sheet, Cash Flow, AR/AP Aging, POS X/Y/Z | F-I01–I06, F-I09 | FI | Included | Included | Included | Core | Default allowed | F-F02, F-L01 |
| Operational control summary, COGS recon, saved reports | F-I07–I08, F-I12 | FI | Not included | Included | Included | High | Gate routes | F-F02, F-E18 |
| Customer Advances 10-report suite | F-I11 | FI | Limited *(register & available balance)* | Limited *(+ customer balances & aging)* | Included *(all 10 reports)* | High | Report-type allowlist | F-B27–B29 |
| Sales exchange reports | F-I10 | FI | Not included | Not included | Premium exclusive | Medium | Gate `/sales-exchanges/reports/*` | F-B23 |
| Report export snapshots & automated scheduled reports | F-I13–I14 | FI | Not included | Not included | Premium exclusive | **High** | Gate `/report-schedules`, `/export-snapshots` | Scheduler, F-H10 |
| Executive BI overview, sales trends, KPI scorecard & targets | F-I15–I17 | FI | Not included | Included | Included | **Very High** | Gate `/bi/executive-summary`, `/sales-trends`, `/kpi-*` | F-F02, F-B19 |
| Branch comparison, product/customer profitability, retention, 90d cash forecast, sales/demand forecasts, machine efficiency, pricing simulator, exceptions | F-I18–I25 | FI | Not included | Not included | Premium exclusive | **Very High** | Gate advanced `/bi/*` endpoints | F-B04, F-E15, F-F21, F-F02 |

### J. Prime Intelligence, AI Agents, OCR & Transcription

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| AI token budget controls & AI audit log | F-J14–J15, F-J22 | FI/IL | Universal *(when AI enabled)* | Universal *(when AI enabled)* | Universal | Governance | Always enforced | `ai_config` |
| Multi-provider LLM gateway & grounded chat (SSE) | F-J01–J03 | FI | Not included | Optional Add-on *(capped monthly tokens)* | Premium exclusive *(high allowance + fallback provider)* | **Very High** | Gate `/ai/chat*` + budget cap | `ai_config`, F-J14 |
| 9 Specialist Agents, 11 tool registry & coordinated investigations | F-J04–J06 | FI | Not included | Not included | Premium exclusive | **Very High** | Gate `/ai/specialists`, `/ai/intelligence/*` | F-J01, BI & ERP data |
| Proactive anomaly detection & predictive risk checks | F-J07–J08 | FI | Not included | Limited *(low-stock & overdue warnings)* | Premium exclusive *(full anomaly & duplicate detection)* | **High** | Gate `/ai/anomalies/*`, scheduler flag | Scheduler |
| Semantic vector memory & reindexing | F-J09 | IL | Not included | Not included | Premium exclusive | High | Gate `/ai/memory/reindex` | OpenAI/Gemini key |
| AI-proposed actions (maker-checker), NL invoice drafting, multi-step workflows, 8 automations | F-J10–J13, F-J21 | FI | Not included | Not included | Premium exclusive | **Very High** | Gate `/ai/actions/*`, `/ai/invoice/propose`, `/ai/workflows/*`, `/ai/automations/*` | F-J01, F-F22 |
| Vision/PDF OCR extraction, bill draft prep & retention purge | F-J16–J18 | FI/BO | Not included | Optional Add-on *(e.g. 50 docs/mo)* | Premium exclusive *(high doc quota)* | **Very High** | Gate `/ai/ocr/*` + doc counter | F-J01 |
| Document transcription & AI exam paper redesign (PDF/DOCX/HTML/JSON) | F-J19–J20 | FI | Not included | Not included | Premium exclusive | **Very High** | Gate `/redesign/*`, transcription routes | F-J01, F-E21 |

### K. Administration, Security, Multi-Tenancy & System Ops

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| RLS tenant isolation, Auth, CSRF, rate limits, 2FA, password recovery, Supabase Auth, Health diagnostics, Backups/test-restore, Releases, Audit chain verify, Subscription read-only | F-K02–K06, F-K11, F-K13, F-K15–K19, F-K22 | FI/IL/PI/BO | Universal | Universal | Universal | Security & Trust | Never gated | Core platform |
| Master Settings, Org Profile/Branding, Document Numbering | F-K07–K09 | FI/IL | Included | Included | Included | Core | Default allowed | — |
| Multi-company creation & company switcher | F-K01 | FI | Not included *(1 company)* | Not included *(1 company; extra company add-on)* | Included *(up to 5 companies)* | **Very High** | Enforce company limit in `POST /api/companies` | F-K02 |
| Approval threshold policies UI | F-K10 | FI | Not included | Limited | Premium exclusive | High | Gate `/approvals/policies` | F-F22 |
| Integration registry & secret rotation | F-K12 | FI | Not included | Limited *(read / 1 webhook)* | Premium exclusive *(unlimited + rotation)* | High | Gate `/admin/integrations` | `secretCrypto` |
| Off-site encrypted backup replication | F-K14 | IL | Not included *(local daily backups included universally)* | Included | Included | High | Env/tenant backup tier | F-K13 |
| Unbuilt settings panels (`General Operations`, `Profit Markups`) | F-K20–K21 | PP | Exclude (Unbuilt) | Exclude (Unbuilt) | Exclude (Unbuilt) | — | Not built | — |

### L. Operations, POS, Pricing, Referrals & Storefront

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| POS workspace, barcode scan, suspended sales, cashier shifts | F-L01–L03, F-L05 | FI | Included *(1 active till)* | Included *(multiple tills)* | Included *(unlimited)* | Core | Shift concurrency limit | F-D01, F-I09 |
| POS refunds, price cards, promotions/coupons/BOGO, Smart Ops hub | F-L04, F-L06–L07, F-L20 | FI | Not included | Included | Included | **High** | Gate `/pos/refunds`, `/promotions`, `/price-cards` | F-L01 |
| Multi-tier price lists (compare/import/export) | F-L08 | FI | Not included | Included | Included | **High** | Gate `/pricing/price-lists/*` | F-B07 |
| Quantity tiers, negotiated rates, pricing policies, simulator, bulk updates, pricing approvals | F-L09–L12 | FI | Not included | Not included | Premium exclusive | **Very High** | Gate advanced `/pricing/*` | F-L08, F-F22 |
| Referral programs, attribution, payouts, fraud & disputes | F-L13–L15 | FI | Not included | Not included | Premium exclusive | **High** | Gate `/smart-ops/referrals/*` | F-B19, F-F22 |
| Public online catalogue & enquiry→quote conversion | F-L16–L17 | FI | Not included | Included | Included | **Very High** | Gate `/catalogue/admin/*`, `/enquiries/*` | F-D01, F-B11 |
| Customer self-service portal & manual payment claims | F-L18–L19 | FI | Not included | Not included | Premium exclusive | **Very High** | Gate `/portal/admin/*`, `/portal/auth/*` | F-L16, F-B10, F-B11 |

### M. Data Migration, Imports & Offline/PWA

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| Online-only guard, safe CSV export, offline logout guard, Supabase migration tooling | F-M05, F-M08–M10 | FI/BO | Universal | Universal | Universal | Integrity | Never gated | Core platform |
| Excel master data import/export & PWA install | F-M01–M02, F-M06 | FI | Included | Included | Included | Core | Default allowed | — |
| QuickBooks IIF import | F-M03 | FI | Not included | Included | Included | High | Gate `IifImportModal` | F-F01, F-B01 |
| Offline-first read cache & field delivery outbox sync | F-M07 | IL | Not included | Limited *(read shell cache)* | Included *(full delivery POD outbox sync)* | High | Gate `/sync/batch`, `/sync/ops` | F-E28 |
| Slowbooks migration engine (12 API endpoints) | F-M04 | BO | Not included | Assisted onboarding add-on | Included *(white-glove migration)* | Medium | Gate `/migrations/slowbooks/*` | Operator UI needed |

### N. Document Vault, QR Verification & Digital Signatures

| Feature | ID(s) | Status | Silver | Gold | Diamond | Upgrade Value | Technical Enforcement | Dependencies |
|---|---|---|---|---|---|---|---|---|
| Upload validation/vault & completion receipt hash verify | F-N02, F-N07 | FI | Universal | Universal | Universal | Security | Never gated | Storage |
| Centralized Document Vault & PDF rendering | F-N01, F-N04 | FI | Included *(e.g. 2 GB storage)* | Included *(e.g. 20 GB storage)* | Included *(100 GB+ storage)* | Core | Storage quota | F-N02 |
| QR verification codes & public `/verify` pages | F-N05, F-N08 | FI | Not included | Included | Included | **High** | Gate `documents:qr:manage` | F-N04 |
| Document versioning, approval, retention purge & digital signature pad/batch signing | F-N03, F-N06 | FI | Not included | Not included | Premium exclusive | **High** | Gate `/documents/:id/approve`, `/retention`, `sigBatchService` | F-N01, F-B33 |
