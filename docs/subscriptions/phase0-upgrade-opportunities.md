# Prime ERP — Phase 0 Upgrade Opportunities & Monetisation Strategy

**Audit Type:** Commercial positioning & SaaS monetisation strategy (read-only; no pricing finalized)  
**Date:** 2026-12-24  
**Source:** Verified Prime ERP codebase capabilities (`phase0-complete-feature-inventory.md`).

---

## 1. Strategic Objective

Most print-shop ERPs fail to convert free/entry subscribers upward because the entry tier includes almost everything and higher tiers only offer cosmetic themes or extra dashboards.

Prime ERP already has a rare **natural commercial ladder**:
- **Silver** gets a small print shop **off notebooks/spreadsheets** (POS, quotes, invoices, basic jobs, purchasing, compliant GL + banking + VAT).
- **Gold** solves **margin leakage, growth, and team control** (job profitability, estimate-vs-actual, QC, multi-branch customers, CRM, recurring billing, Malawi payroll, bank auto-rules, WhatsApp/SMS, public online catalogue, BI overview).
- **Diamond** delivers **enterprise automation, compliance, and intelligence** (Prime Intelligence 9-agent suite, OCR & exam paper redesign, finite-capacity auto-scheduling, SIG & legal retainer recovery, FIFO landed costs, three-way match, sales exchanges, customer portal, pricing simulator/policies, multi-company).

---

## 2. Top 12 Upgrade-Driving Capabilities (All Code-Verified)

| # | Capability | Tier Jump | Code Evidence | Why a Printing Business Will Pay to Upgrade |
|---|---|---|---|---|
| **1** | **Job Profitability & Estimate-vs-Actual Variance** (F-E18–E20) | Silver → Gold | `printingRoutes.ts`, `reportsRoutes.ts` (`/printing-job-profitability`, `/estimate-vs-actual`, `/printing-spoilage`) | Printing shops routinely lose 10–25% margin to paper waste, hidden ink/toner costs, and under-quoted runs. Seeing exact material/labour/machine/waste variance per job pays for Gold on the first corrected quote. |
| **2** | **Malawi Payroll, Statutory PAYE/Pension & Leave** (F-G02–G12) | Silver → Gold | `malawiPayroll.ts`, `payrollService.ts`, `leaveRoutes.ts` | Eliminates a separate payroll spreadsheet/vendor, computes MRA PAYE & pension automatically, reconciles directly to GL, and exports bank files. Massive stickiness / low churn. |
| **3** | **Full Customer Advances Governance & Reversals** (F-B27–B29) | Silver → Gold → Diamond | `customerAdvanceService.ts` (GL `2320`, 10 reconciled reports, SoD refunds) | Schools and corporates pay large deposits upfront. Eliminating misallocated deposits, preventing double-refunds with SoD, and reconciling GL `2320` to zero variance removes major audit pain. |
| **4** | **WhatsApp Document Sharing, Bulk Campaigns & Price Cards** (F-H07, F-H11, F-L06) | Silver → Gold | `whatsappDeliveryRoutes.ts`, `MarketingMessagesView.tsx`, `PriceCardsView.tsx` | In Malawi and regional printing markets, WhatsApp is the #1 sales channel. Tokenized invoice/quote share links + consent-safe bulk campaigns turn ERP data directly into repeat orders. |
| **5** | **Public Online Catalogue & Enquiry-to-Quote Desk** (F-L16–L17) | Silver → Gold | `PublicCataloguePage.tsx`, `GrowthPortalDeskView.tsx` | Gives a print shop an instant online storefront feeding quote requests straight into the ERP pipeline—direct revenue generation. |
| **6** | **Examination Printing Suite & School Retainer Contracts** (F-E21–E26) | Gold → Diamond | `ExaminationView.tsx`, `PrintingContractsView.tsx`, `SigRecoveryView.tsx` | Mission-critical vertical moat for school-focused printers: confidential access, batch QC, prepaid retainers (GL `2300`), multi-zone SIG tracking, 14-day payment clocks, and 10% p.a. late-interest recovery. |
| **7** | **Finite-Capacity Auto-Scheduler & Bottleneck Alerts** (F-E15–E17) | Gold → Diamond | `productionPlanningService.ts`, `ProductionScheduleView.tsx` | Prevents missed school exam deadlines and idle presses by scheduling jobs across shift calendars and machine downtime automatically. |
| **8** | **Prime Intelligence: 9 Specialist Agents, Workflows & 8 Automations** (F-J01–J13) | Gold → Diamond | `aiSpecialistAgents.ts`, `aiToolRegistry.ts`, `aiWorkflowEngine.ts`, `aiAutomationService.ts` | An always-on AI operations/finance analyst grounded in verified ERP SQL data (with claim verification & maker-checker execution). Strong executive "wow" factor and high perceived enterprise value. |
| **9** | **AI Document OCR + Exam Paper Transcription & Redesign** (F-J16–J20) | Gold → Diamond *(or Add-on)* | `ocrService.ts`, `transcriptionService.ts`, `redesignService.ts` | Cuts hours of manual supplier-bill data entry (OCR → bill draft) and transforms raw uploaded exam drafts into print-ready PDF/DOCX/HTML exam papers—a direct billable service printers can resell! |
| **10** | **Multi-Tier Pricing Simulator, Discount Caps & Approvals** (F-L09–L12) | Gold → Diamond | `pricingRoutes.ts`, `pricingEngineService.ts` | Stops sales staff from eroding margin with unauthorized discounts; simulates bulk price-list updates before publishing. |
| **11** | **BI Forecasting Suite (90-Day Cash Flow, Demand, Retention & Exceptions)** (F-I18–I25) | Gold → Diamond | `biForecastingService.ts`, `biManagementService.ts`, `BiDashboard.tsx` | Lets owners spot cash crunches 90 days ahead, compare branch profitability, catch churning schools, and simulate pricing changes. |
| **12** | **Customer Self-Service Portal, OTP E-Signing & Sales Exchanges** (F-L18–L19, F-B33, F-B23) | Gold → Diamond | `CustomerPortalPage.tsx`, `customerAgreementRoutes.ts`, `salesExchangeRoutes.ts` | Automates B2B quote acceptance, legally-gated contract signing with OTP, payment claim verification, and full defect-reprint accountability—essential for large institutional accounts. |

---

## 3. Usage-Limited vs Hard-Gated Features

| Feature | Approach | Rationale |
|---|---|---|
| **Active User Seats** (`max_users`) | **Usage-Limited** (3 / 10 / 25+) | Natural growth trigger as teams expand; avoids punishing solo shops while monetizing larger operations. |
| **Machines / Presses & Fleet Vehicles** | **Usage-Limited** (Silver: 3 presses / 0 vehicles; Gold: 15 / 5; Diamond: unlimited) | Clean physical proxy for business size and willingness to pay. |
| **AI Tokens & OCR / Redesign Pages** | **Usage-Limited / Metered** (COGS protection!) | External LLM/Vision API calls carry direct variable cost. Reuse existing `ai_usage_attempts` reservation ledger. |
| **WhatsApp & SMS Volume** | **Usage-Limited / Pass-Through** | Twilio per-message fees are variable COGS; include small Gold allowance, larger Diamond bundle, top-up packs beyond cap. |
| **Document Vault Storage** | **Usage-Limited** (e.g., 2 GB / 20 GB / 100 GB) | Direct cloud storage cost (Supabase Storage / disk snapshots). |
| **Multi-Company Tenants** | **Hard-Gated + Add-on** (Silver/Gold: 1; Diamond: up to 5) | Strong enterprise signal; clean DB boundary (`companies`). |
| **Recurring Invoice Schedules** | **Usage-Limited** (Silver: 0; Gold: 25; Diamond: unlimited) | Low marginal cost, easy mid-market upsell trigger. |
| **Specialist AI Agents / Workflows / SIG / Auto-Scheduler / 3-Way Match / Exchanges** | **Hard-Gated (Diamond Exclusive)** | High-value differentiation creating unmistakable reason to upgrade to Diamond. |

---

## 4. Additional Revenue Streams & Add-On Strategy

| Opportunity | Recommendation | Commercial Rationale |
|---|---|---|
| **Additional User Seats** | **Optional Add-On** (per-seat packs on all tiers) | Prevents forcing a 4-person Silver shop to jump straight to Gold just for 1 clerk, capturing incremental expansion revenue. |
| **Extra File Vault Storage** | **Optional Add-On** (beyond tier quota) | Printers storing heavy print-ready PDFs/exam artwork exceed base storage naturally. |
| **AI Token / OCR / Redesign Packs** | **Optional Add-On on Gold; Bundled + Top-Up on Diamond** | Monetizes high-COGS AI calls safely; lets Gold customers sample OCR/Redesign and experience the pull toward Diamond. |
| **SMS / WhatsApp Message Bundles** | **Optional Add-On** (Gold & Diamond) | Protects gross margin on Twilio usage spikes during exam season/marketing blasts. |
| **Additional Companies / Entities** | **Optional Add-On on Gold; Bundled on Diamond** | Clean enterprise expansion revenue without touching core workflows. |
| **Onboarding, Data Migration & Slowbooks Import** | **One-Time Paid Service** (included free on annual Diamond) | `slowbooksMigrationService.ts` + Excel/IIF imports require setup QA—turning onboarding into a profitable services line. |
| **Examination / Printing Contracts Vertical Pack** | **Bundled in Diamond** (optional add-on for Gold schools specialists) | Lets mid-sized school printers adopt Exams + Retainers without immediately paying for unrelated enterprise controls if desired. |
| **Priority Support & SLA / Training** | **Included in Diamond; Paid Add-On on Silver/Gold** | Low product-dev cost, high perceived trust for payroll/exam-season customers. |
| **Off-Site Managed Backups & Custom Integrations** | **Included in Diamond; Paid Add-On on Gold** | Direct infrastructure + engineering support cost justifies premium tiering. |
| **Annual Billing Discount** | **Commercial lever** (e.g., 2 months free on annual) | Improves cash flow and reduces churn around seasonal printing cycles (school terms). |

---

## 5. High-Risk COGS Items to Protect

1. **LLM Chat / Multi-Agent Investigations / Memory Embeddings** — Always enforce tenant-scoped `ai_budget` caps via `aiService.reserveAttempt` / `settleAttempt` before calling providers.
2. **Vision/PDF OCR & Exam Redesign** — High token footprint per page; enforce monthly page/document caps and prefer BYO-Key option for heavy users unless pricing covers API cost + margin.
3. **Twilio SMS / WhatsApp Outbound** — Direct per-message telecom charges; never offer unlimited outbound SMS/WhatsApp.
4. **Heavy PDF/Artwork Storage & Off-Site Backup Replication** — Set clear storage quotas per tier with soft warnings at 80% / 95% before blocking new uploads (never block downloads or deletes).
5. **Background Scheduler Compute** — Gate `runDueAutomationsForCompany`, `runPredictiveChecks`, and `runContractRecoveryTickForCompany` per tenant plan so inactive/Silver tenants don't inflate server CPU bills.

---

## 6. Recommended Next Implementation Phases (Outside This Read-Only Audit)

- **Phase 1 — Quick Cleanup & Entitlement Foundation**
  - Fix stale `settingsRegistry.ts` (`AI Budgets & Permissions`), relabel legacy US `1099`/`941`/`W-2` references, and seed canonical `Silver`, `Gold`, `Diamond` rows into `subscription_plans` with structured `features JSONB` keys.
  - Build centralized server-side `requireEntitlement(featureKey)` middleware + seat-limit check on invitations + scheduler plan guards.
  - Fix `SubscriptionManager.tsx` billing tab so it displays active plan, limits, and usage gauges instead of duplicating `<ReleaseManager />`.
- **Phase 2 — Frontend Upsell UX & Graceful Downgrades**
  - Expose `/api/company/entitlements` to the shell, add contextual upgrade cards on locked tabs/routes, and implement read-only preservation on downgrades.
- **Phase 3 — Metering, Quotas & Billing Automation**
  - Track storage bytes, machine/vehicle counts, OCR pages, and Twilio sends; integrate chosen local/regional payment provider (e.g., mobile money/card invoicing) or keep manual invoicing + automated suspension/grace workflows.
