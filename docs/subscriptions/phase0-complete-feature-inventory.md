# Prime ERP — Phase 0 Complete Feature Discovery & Capability Inventory

**Audit Type:** Strictly read-only technical and commercial discovery audit  
**Audit Date:** 2026-12-24  
**Scope:** Actual Prime ERP source code (`src/`, `db/migrations/`, `package.json`) — zero source modifications, zero migrations, zero subscription enforcement added.

---

## 1. Architecture Baseline (Code-Verified)

| Layer | Evidence & Actual Implementation |
|---|---|
| **Frontend** | React 19 + TypeScript + Vite 8 + Tailwind CSS v4 (`package.json`, `vite.config.ts`). Lazy-loaded workspace views (`src/routing/lazyViews.ts`), hash/path deep-link routing (`src/routing/workspaceRoutes.ts`), transaction action framework (`src/transaction-interaction/`), PWA installer & service worker (`src/pwa/`). |
| **Backend** | Node.js (>=20) + Express 4 (`src/server/app.ts`, `src/server/entry.ts`). **55** route modules registering **962** `router.*` HTTP handlers, backed by **129** non-test service modules under `src/server/services/`. Helmet security headers, CORS allowlist, CSRF tokens bound to server sessions (`src/server/middleware/csrf.ts`), production rate limiting (`src/server/rateLimiter.ts`), SSE realtime invalidation stream (`/api/realtime/events`, `src/server/realtimeHub.ts`). |
| **Database & Schema** | PostgreSQL (`pg` for external/Supabase Postgres, `@electric-sql/pglite` embedded WASM Postgres for local/dev/test). **160** `.up.sql` migrations (`0001`–`0162`) defining **312** unique tables (313 in live DB with migration metadata). Strict multi-tenant isolation via `company_id` composite FKs + RLS (`FORCE ROW LEVEL SECURITY`, `app_current_company_id()`). Exact `NUMERIC(19,4)` / `NUMERIC(19,6)` arithmetic (0 float columns). |
| **Auth & RBAC** | Local session auth + optional Supabase Auth (`src/server/routes/authRoutes.ts`, `src/server/supabaseAuth.ts`), password recovery/reset, TOTP 2FA with backup codes (`twoFactorRoutes.ts`), multi-company switching (`/api/auth/switch-company`), **193** granular permission strings across **5** roles (`Administrator`, `Bookkeeper`, `Accountant`, `ProductionManager`, `Read-Only`) in `src/server/permissions.ts`. Branch-level scoping via `allowedBranchIds`. |
| **Navigation** | **2** global workspace items (`Dashboard`, `All Documents`) + **11** Business Hubs (`Sales`, `Customers`, `Operations`, `Procurement`, `Inventory`, `Production`, `Finance`, `Workforce`, `Communications`, `Analytics`, `Administration`) containing **65** navigation modules (`src/config/navigationConfig.ts`) + **63** non-test view components under `src/components/views/`. |
| **Feature Flags** | Build-time only (`src/config/featureFlags.ts`): `VITE_DEMO_MODE` (`DEMO_MODE`) and `VITE_ADVANCED_ACTIONS` (`ADVANCED_ACTIONS_FRAMEWORK`). No runtime per-tenant feature-flag engine exists yet. |
| **Existing Subscription Schema** | `db/migrations/0043_system_admin.up.sql` defines `subscription_plans` (`id`, `name`, `price`, `features JSONB`, `max_users`) and RLS-isolated `subscriptions` (`company_id`, `plan_id`, `status`, `started_at`, `ends_at`). `GET /api/admin/subscriptions` (`adminRoutes.ts:303`) is **read-only**. **Zero** feature gating, seat enforcement, plan CRUD, or external payment billing exists. |
| **Scheduler & Background Jobs** | Per-tenant DB-leased scheduler (`src/server/scheduler.ts`, `scheduler_leases` table): scheduled reports, email queue retries (`email_log`), overdue invoice sync, recurring invoice generation, anomaly detection, predictive checks, recurring AI automations, notification engine ticks, contract SIG 14-day recovery & simple interest accrual, Phase 2 CRM follow-up sweep, AI stale-attempt recovery (30m), and automated daily backups with lease renewal. |
| **AI Infrastructure** | Multi-provider LLM gateway (`src/server/services/aiProvider.ts`): OpenRouter, Gemini, OpenAI, Anthropic (with circuit breaker + fallback provider). Grounded evidence builder & claim verifier (`aiFinancialGrounding.ts`, `aiClaimVerifier.ts`), durable token-budget reservation/settlement (`ai_usage_attempts`, `/api/ai/budget`), vector/semantic memory (`aiMemoryService.ts`), **9** specialist agent profiles (`aiSpecialistAgents.ts`), **11** tool-registry tools (`aiToolRegistry.ts`), **3** multi-step approval workflows (`aiWorkflowEngine.ts`), **8** recurring/event-driven automations (`aiAutomationService.ts`), Vision/PDF OCR (`ocrService.ts`), and Exam Transcription & Redesign (`transcriptionService.ts`, `redesignService.ts`). |
| **External Integrations** | Twilio SMS/WhatsApp (`twilioService.ts`, signature-verified webhook), Nodemailer SMTP (`scheduler.ts`), Supabase Postgres & Storage (`supabaseAuth.ts`, `fileVault.ts`), QuickBooks IIF import (`IifImportModal.tsx`), ExcelJS import/export (`excelMasterDataService.ts`), Slowbooks migration adapter (`slowbooksMigrationService.ts`), provider-neutral off-site backup replication (`backupReplication.ts`), QR public verification pages (`/verify`, `/verify/contract`), Public Catalogue & Customer Portal. |

### Status & Commercial Group Legend

**Implementation Statuses:**
- **FI** = Fully implemented and operational (end-to-end UI + API + Service + DB)
- **IL** = Implemented with limitations (operational, but with known scope/config/environment caveat)
- **PI** = Partially implemented (missing a sub-workflow, config UI, or final automation)
- **UO** = UI only (no complete backend persistence/enforcement)
- **BO** = Backend only (API/service/table exists, no dedicated UI surface found)
- **PP** = Planned or placeholder (`status: 'none'` registry entries or non-operational stubs)
- **DU** = Deprecated or unused

**Commercial Groups:**
- **G1** = Core Essentials (Silver baseline)
- **G2** = Professional Capabilities (Gold differentiation)
- **G3** = Premium / Enterprise Capabilities (Diamond differentiation)
- **G4** = Universal Platform Services (never withheld behind paywall)

---

## 2. Module-by-Module Complete Feature Inventory (280 Discovered Capabilities)

### A. Business Dashboard & Workspace Navigation (12 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-A01 | Executive Financial KPI Cards (Revenue, Unpaid Invoices, Net Operating Income, Liquid Funds) | `DashboardView.tsx`, `financialManagementRoutes.ts` (`/analytics/overview`) | FI | G1 |
| F-A02 | GL Revenue vs COGS + Operating Expenses Chart | `DashboardView.tsx` (lines 458, 976) | FI | G1 |
| F-A03 | Printing Contract Pipeline Widget | `DashboardView.tsx` (lines 513, 993) | FI | G2 |
| F-A04 | Invoices, Sales Orders & Quotations Summary Panel | `DashboardView.tsx` (line 1044) | FI | G1 |
| F-A05 | Operational Alerts Banner (overdue, low stock, jobs, exceptions) | `DashboardView.tsx`, `reportsRoutes.ts` (`/dashboard/alerts`) | FI | G1 |
| F-A06 | Cross-Module Actionable Navigation Badges (11 badge keys) | `navigationConfig.ts` (`openInvoices`, `overdueInvoices`, `openBills`, `lowStock`, `readyExams`, `activeContracts`, `activeQuickJobs`, `pendingApprovals`, `pendingDeliveries`, `pendingCommunications`, `unreadNotifications`) | FI | G1 |
| F-A07 | Permission-Filtered Business Hub Navigation (11 hubs, 65 modules) | `navigationConfig.ts`, `viewPermissions.ts` | FI | G4 |
| F-A08 | Global Navigation Search (scored label/alias/description lookup) | `navigationConfig.ts:searchNavigation` | FI | G1 |
| F-A09 | Record-Level Deep Linking & URL Routing (`#/workspace/<view>/<id>?tab=`) | `src/routing/workspaceRoutes.ts` | FI | G4 |
| F-A10 | Real-Time Cross-Tab/Multi-User Cache Invalidation (SSE) | `src/server/realtimeHub.ts`, `/api/realtime/events` | FI | G4 |
| F-A11 | Interactive Transaction Context Menu, Audit Timeline & Detail Drawer | `src/transaction-interaction/*` | FI | G2 |
| F-A12 | Customisable Drag-and-Drop Dashboard Builder | No widget-layout persistence table or editor found in `DashboardView.tsx` | PP | G3 |

---

### B. Customers, CRM, Agreements & Sales (34 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-B01 | Customer Directory & CRUD (profiles, contacts, terms, active status) | `CustomersView.tsx`, `salesRoutes.ts` (`/customers`), `customerService.ts` | FI | G1 |
| F-B02 | Customer Center Unified Workspace (overview, timeline, balances, school summary) | `customerRoutes.ts` (`/customers/:id/center`, `/timeline`, `/school-summary`), `customerCenterService.ts` | FI | G2 |
| F-B03 | Customer Multi-Contact Directory | `customerRoutes.ts` (`/customers/:id/contacts`), `0036_customers_contacts_branches.up.sql` | FI | G1 |
| F-B04 | Customer Sub-Branches / School Campuses & Branch Codes | `customer_branches`, `0126_customer_branch_codes_and_doc_links.up.sql`, `customerRoutes.ts` (`/branches`) | FI | G2 |
| F-B05 | Customer Departments & Consolidated Statements | `salesRoutes.ts` (`/departments`, `/consolidated`, `/consolidated-statement`), `customers:manage_departments` | FI | G3 |
| F-B06 | CRM Interaction Logging & Follow-Up Attention Queue | `customerRoutes.ts` (`/crm/attention-queue`, `/interactions`), `crmService.ts`, `phase2AutomationService.ts` | FI | G2 |
| F-B07 | Customer Categories / Segments | `salesRoutes.ts` (`/customer-segments`), `pricingRoutes.ts` (`/pricing/segments`), `SegmentsPriceListsView.tsx` | FI | G2 |
| F-B08 | Customer Credit Limit, Hold & Release Governance | `salesRoutes.ts` (`/credit-profile`), `permissions.ts` (`customers:change_credit_limit`, `place_credit_hold`, `release_credit_hold`) | FI | G2 |
| F-B09 | Customer Merging & Approval | `permissions.ts` (`customers:merge`, `customers:approve`) — verify UI surface on merge | IL | G3 |
| F-B10 | Customer Account Statements (individual, branch, consolidated, PDF, snapshots, send) | `ComplianceView.tsx` (`customer-statement` route), `CustomerStatementWorkspace.tsx`, `salesRoutes.ts` (`/statements`, `/statement/send`) | FI | G1 |
| F-B11 | Quotations / Estimates CRUD & Versioning | `QuotesView.tsx`, `QuoteDetailsWorkspace.tsx`, `quoteRoutes.ts` (`/quotes`, `/versions`) | FI | G1 |
| F-B12 | Quotation Approval / Rejection Workflow | `quoteRoutes.ts` (`/approve`, `/reject`) | FI | G2 |
| F-B13 | Quotation Pipeline Analytics & Renewal / Duplicate / Resend | `QuotePipelinePanel.tsx`, `quoteRoutes.ts` (`/pipeline`, `/resend`, `/renew`, `/duplicate`) | FI | G2 |
| F-B14 | Quote-to-Sales-Order, Quote-to-Invoice & Quote-to-Print-Job Conversion | `quoteRoutes.ts` (`/convert`, `/convert-and-complete`), `salesRoutes.ts` (`/convert-to-sales-order`), `printingRoutes.ts` (`/quotes/:id/create-job`) | FI | G1 |
| F-B15 | Sales Orders Lifecycle & Split Fulfillment | `SalesOrdersView.tsx`, `salesOrderService.ts`, `0103_split_fulfillment_phase1.up.sql`, `/sales-orders` | FI | G2 |
| F-B16 | Pre-Delivery Invoice Guard & Override Control | `salesRoutes.ts` (`/pre-delivery-override`), `invoices:override_delivery_guard` | FI | G2 |
| F-B17 | Delivery Notes (POD), Dispatch & Multi-Attempt Delivery | `DeliveryNotesView.tsx`, `deliveryRoutes.ts` (`/delivery/notes`, `/from-invoice`, `/from-sales-order`, `/attempts`) | FI | G2 |
| F-B18 | Delivery Disputes Workflow & History | `DeliveryDisputesPanel.tsx`, `deliveryRoutes.ts` (`/disputes`, `/history`) | FI | G2 |
| F-B19 | Customer Invoices & Sales Receipts (multi-line, tax, discounts, other charges) | `InvoicesView.tsx`, `InvoiceDetailsWorkspace.tsx`, `NewInvoiceModal.tsx`, `salesRoutes.ts` (`/invoices`) | FI | G1 |
| F-B20 | Invoice Voiding, Write-Offs, Notes & Dispute Toggle | `salesRoutes.ts` (`/void`, `/write-off`, `/notes`, `/toggle-dispute`), `WriteOffBalanceModal.tsx` | FI | G2 |
| F-B21 | Invoice Reorder Preview | `salesRoutes.ts` (`/invoices/:id/reorder-preview`) | FI | G1 |
| F-B22 | Credit Memos (create, apply, reverse application, void, approval) | `CreditMemosView.tsx`, `salesRoutes.ts` (`/credit-memos`), `credit_memos:approve` | FI | G2 |
| F-B23 | Sales Exchanges & Defect Replacements (full inspection/destruction/reprint/delivery/reports/CSV) | `SalesExchangeView.tsx`, `salesExchangeRoutes.ts` (26 endpoints), `0151_sales_exchange_module.up.sql` | FI | G3 |
| F-B24 | Customer Payments & Multi-Invoice Allocation / Void / Reversal | `PaymentsView.tsx`, `ReceivePaymentModal.tsx`, `salesRoutes.ts` (`/payments`, `/allocate`, `/void`) | FI | G1 |
| F-B25 | Cross-Branch Customer Payments (`target_branch_id`) | `0127_branch_statements_and_cross_branch_payments.up.sql`, `salesRoutes.ts` | FI | G2 |
| F-B26 | Customer Wallet (prepaid deposit account, deposit/allocate/apply/refund/reconcile) | `walletRoutes.ts`, `customerWalletService.ts`, `0020_customer_wallet.up.sql` | FI | G2 |
| F-B27 | Customer Advances — Standalone Receipts & Optional Commercial Refs (GL `2320`) | `CustomerAdvancesView.tsx`, `AdvanceDetailsWorkspace.tsx`, `customerAdvanceRoutes.ts`, `customerAdvanceService.ts`, `0155–0157,0162` | FI | G2 |
| F-B28 | Customer Advances — Allocations, Reversals, Atomic Reallocations & Contract Funding | `customerAdvanceService.ts` (GL `2320` ↔ `1100` / `2300`), `customer_advances:reverse_allocations` | FI | G2 |
| F-B29 | Customer Advances — Transfers, Refunds (SoD), Immutable Audit & 10 Reconciled Reports | `customerAdvanceService.ts`, `customer_advance_audit_events`, 10 reports + safe CSV | FI | G3 |
| F-B30 | Recurring Invoices (CRUD, pause/resume, scheduled run-due, run logs) | `RecurringInvoicesView.tsx`, `salesRoutes.ts` (`/recurring-invoices`), `scheduler.ts` | FI | G2 |
| F-B31 | Payment Reminders, Reminder Rules & Collections Log | `RemindersLogView.tsx`, `salesRoutes.ts` (`/remind`, `/reminders/process-due`, `/reminder-rules`) | FI | G2 |
| F-B32 | Reseller Permits Management | `salesRoutes.ts` (`/reseller-permits`), `0003_contacts_sales_and_receivables.up.sql` | BO | G2 |
| F-B33 | Customer Payment Agreement Contracts, Digital OTP E-Signing & Public Verification | `CustomerContractsAdminView.tsx`, `PublicContractSigningPage.tsx`, `customerAgreementRoutes.ts` (40+ endpoints), `SignaturePad.tsx` | FI | G3 |
| F-B34 | Dedicated Salesperson Commission Ledger & Payout Engine | Only `referrals` module exists; no dedicated internal sales-rep commission table/service found | PP | G3 |

---

### C. Purchasing, Suppliers & Expenses (18 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-C01 | Vendor / Supplier Directory, Banking Details & Opening Balances | `VendorsView.tsx`, `NewVendorModal.tsx`, `purchasingRoutes.ts` (`/vendors`, `/ap-profile`, `/opening-balance`) | FI | G1 |
| F-C02 | Vendor Account Statements (history, archive, send) | `purchasingRoutes.ts` (`/vendors/:id/statement`, `/statements`, `/statement/send`) | FI | G1 |
| F-C03 | Purchase Requisitions (PR) & Demand Requests | `RequisitionsView.tsx`, `purchasingRoutes.ts` (`/requisitions`, `/demand`) | FI | G2 |
| F-C04 | PR Approval & Conversion to Purchase Order | `purchasingRoutes.ts` (`/requisitions/:id/approve`, `/convert-po`) | FI | G2 |
| F-C05 | Purchase Orders (PO) CRUD, Receiving & Release | `PurchaseOrdersView.tsx`, `NewPurchaseOrderModal.tsx`, `purchasingRoutes.ts` (`/purchase-orders`, `/receive`, `/release`, `/bill`) | FI | G1 |
| F-C06 | Automated Replenishment (shortage forecast, supplier ranking, approve/reject, policy) | `AutoReplenishView.tsx`, `AutoProcurementPanel.tsx`, `autoProcurementService.ts`, `/procurement/replenishment/*` | FI | G3 |
| F-C07 | Goods Received Notes (GRN) | `GoodsReceiptsView.tsx`, `purchasingRoutes.ts` (`/goods-receipts`) | FI | G2 |
| F-C08 | Three-Way Matching Engine (PO ↔ GRN ↔ Bill) & Override Control | `ThreeWayMatchInspectionModal.tsx`, `purchasingRoutes.ts` (`/match/evaluate`, `/match/override`) | FI | G3 |
| F-C09 | Supplier Bills CRUD, Voiding & Payment Hold | `BillsView.tsx`, `purchasingRoutes.ts` (`/bills`, `/void`, `/payment-hold`) | FI | G1 |
| F-C10 | Bill Payments & Allocation | `BillPaymentsView.tsx`, `PayBillsModal.tsx`, `purchasingRoutes.ts` (`/bill-payments`) | FI | G1 |
| F-C11 | Batch Bill Payment Runs | `purchasingRoutes.ts` (`/bill-payments/batch-run`) | FI | G2 |
| F-C12 | Vendor Credits / Debit Notes (returns, allowances, apply to bill) | `VendorCreditsView.tsx`, `purchasingRoutes.ts` (`/vendor-credits`, `/apply`) | FI | G2 |
| F-C13 | Direct Operating Expenses (bank/card/petty cash, multi-line GL splits) | `ExpensesView.tsx`, `expenseService.ts`, `bankingRoutes.ts` (`/banking/expenses`) | FI | G1 |
| F-C14 | Employee Out-of-Pocket Expense Claims (draft → submit → approve/reject → reimburse) | `FinanceControlsView.tsx` (`tab=expenses`), `expenseRoutes.ts` (`/expenses/claims/*`) | FI | G2 |
| F-C15 | Dedicated Supplier Advances Subledger (mirror of Customer Advances) | No `supplier_advances` table or service found (only bills/vendor credits/opening balances) | PP | G2 |
| F-C16 | Supplier Performance Scoring & Reliability Ranking | `SupplierPerformancePanel.tsx`, `biRoutes.ts` (`/bi/supplier-performance`), `biForecastingService.ts` | FI | G2 |
| F-C17 | Supplier Historical Price Variance / Change Tracking | `purchasingRoutes.ts` + `inventory/:id/supplier-history`, `aiToolRegistry.ts` (`supplier_price_changes`) | FI | G2 |
| F-C18 | AP Aging Report | `purchasingRoutes.ts` (`/reports/ap-aging`), `ReportsView.tsx` | FI | G1 |

---

### D. Inventory, Materials, Warehouses & FIFO Costing (19 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-D01 | 4-Type Item Catalog (`raw_material`, `resale`, `printed_product`, `service`) & Guard Triggers | `InventoryView.tsx`, `NewItemModal.tsx`, `itemCapabilities.ts`, `protectedRoutes.ts` (`/inventory`) | FI | G1 |
| F-D02 | Raw Material Invoice-Line Guard (blocks invoicing raw materials) | DB trigger verified in `docs/database/test-execution-report.md` | FI | G4 |
| F-D03 | Item Duplication, Variants & Variant-Specific BOMs | `protectedRoutes.ts` (`/duplicate`, `/variants`, `/variants/:variantId/bom`) | FI | G2 |
| F-D04 | Bills of Materials (BOM) & Authoritative Cost Rollup Sync | `costingService.ts`, `protectedRoutes.ts` (`/inventory/:id/bom`) | FI | G2 |
| F-D05 | Item Workspace (movements, ledger, consumption, transactions, supplier history) | `protectedRoutes.ts` (`/workspace`, `/movements`, `/ledger`, `/consumption`, `/transactions`, `/supplier-history`) | FI | G2 |
| F-D06 | Stock Receipts / Goods Inwards & Adjustments | `InventoryOperationsView.tsx`, `protectedRoutes.ts` (`/adjust`), `inventoryOpsService.ts` | FI | G1 |
| F-D07 | Multi-Warehouse Schema & Inter-Warehouse Stock Transfers | `warehouses` table (`0101`), `protectedRoutes.ts` (`/transfer`, `/transfers`, `/transfers/:id/receive`) | IL | G2 |
| F-D08 | Warehouses / Storage Locations Settings Screen | `settingsRegistry.ts:61` explicitly `status: 'none'` (`owner: 'none'`) | PP | G2 |
| F-D09 | Physical Stock Counts Workflow (draft → submit → dispute → post) | `protectedRoutes.ts` (`/stock-counts/*`), `0159_stock_count_workflow_and_disputes.up.sql` | FI | G2 |
| F-D10 | Damage, Scrap & Item Deactivation Controls | `protectedRoutes.ts` (`/damage`, `/scrap`, `/deactivate`), `inventory:damage`, `inventory:deactivate` | FI | G2 |
| F-D11 | Stock Reservations for Sales/Work Orders & Print Jobs | `stockReservationService.ts`, `printingRoutes.ts` (`/materials/reserve`), `inventory:reserve` | FI | G2 |
| F-D12 | Lot / Batch Tracking & Override Controls | `LotsView.tsx`, `protectedRoutes.ts` (`/inventory/lots`), `inventory:override_lot` | FI | G3 |
| F-D13 | Universal FIFO Cost Layers & Landed Cost Capitalization | `fifoLotService.ts`, `0111_universal_fifo_lot_costing.up.sql`, `protectedRoutes.ts` (`/fifo-valuation`, `/lots/:id/landed-cost`) | FI | G3 |
| F-D14 | Opening Inventory Lot Migration Helper | `protectedRoutes.ts` (`/inventory/migrate-opening-lots`) | BO | G2 |
| F-D15 | Reorder Levels & Low-Stock Alerting | `protectedRoutes.ts` (`/inventory/reorder-levels`), `navigationConfig.ts` (`lowStock` badge) | FI | G1 |
| F-D16 | Inventory Valuation vs GL `1200` Reconciliation | `operationalReports.ts` (`getInventoryValuationReport`), `adminService.ts` (`getInventoryReconciliationHealth`) | FI | G2 |
| F-D17 | Stock Investment & Dead/Slow-Moving Intelligence | `StockIntelligencePanel.tsx`, `biRoutes.ts` (`/bi/stock-intelligence`) | FI | G3 |
| F-D18 | 30-Day Material Demand & Shortage Forecasting | `predictiveService.ts`, `aiToolRegistry.ts` (`material_requirements_30d`) | FI | G3 |
| F-D19 | Inventory Turnover Analysis | `biRoutes.ts` (`/bi/inventory-turnover`), `biService.ts` | FI | G2 |

---

### E. Production, Printing, Examinations & Fleet (28 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-E01 | Quick Photocopy & Counter Print Calculator (live material costing) | `QuickPrintView.tsx`, `QuickPrintJobModal.tsx`, `quickPrintCalc.ts`, `printingRoutes.ts` (`/quick-jobs`) | FI | G1 |
| F-E02 | Paper Engineering Calculator (unit conversion, sheet weight, usable area, cost/sheets) | `src/shared/paperCalc.ts`, `src/server/services/paperCalc.ts` | FI | G1 |
| F-E03 | Imposition & Signature Planning Engine | `src/shared/paperCalc.ts` (`computeImposition`, `computeSignaturePlan`, `calculateBookPaper`) | FI | G2 |
| F-E04 | Toner / Ink Cost Calculator (K/C/M/Y, calibrated/rated_yield/coverage_based) | `src/shared/tonerCalc.ts`, `src/server/services/tonerCalc.ts` | FI | G1 |
| F-E05 | Machine Registry (speeds, capacities, PPM) | `printingRoutes.ts` (`/printing/machines`) | FI | G1 |
| F-E06 | Machine Shift Calendars & Downtime Exceptions | `MachineCalendarsPanel.tsx`, `productionOpsRoutes.ts` (`/downtime`, `/shifts`), `productionPlanningService.ts` | FI | G2 |
| F-E07 | Finishing Options Master Settings Screen | `settingsRegistry.ts:63` explicitly `status: 'none'` (finishing logging exists per job, master pricing config UI does not) | PP | G2 |
| F-E08 | Printing Job Lifecycle (create, budget approval, quote link, cancel, reprint) | `WorkOrdersView.tsx`, `printingRoutes.ts` (`/printing/jobs`, `/approve-budget`, `/cancel`, `/reprint`) | FI | G1 |
| F-E09 | Job Material Lifecycle (reserve → issue → consume → return) | `printingRoutes.ts` (`/materials/reserve`, `/issue`, `/consume`, `/return`) | FI | G2 |
| F-E10 | Production Operations, Stage Routing & Machine Assignment | `productionOpsRoutes.ts` (`/assign-machine`, `/move-stage`), `printingRoutes.ts` (`/operations`) | FI | G2 |
| F-E11 | Finishing Stage Tracking | `printingRoutes.ts` (`/printing/jobs/:id/finishing`) | FI | G2 |
| F-E12 | Quality Control (QC) Inspection Checkpoints | `printingRoutes.ts` (`/printing/jobs/:id/qc`, `/exam-groups/:id/approve-qc`) | FI | G2 |
| F-E13 | Job Delivery, Invoice Linking & Complete-to-Stock | `printingRoutes.ts` (`/deliveries`, `/invoice`, `/invoice-link`, `/complete-stock`) | FI | G1 |
| F-E14 | Work Orders Workspace (non-printing / stock build orders) | `WorkOrdersView.tsx`, `salesRoutes.ts` (`/work-orders`, `/status`, `/complete-stock`), `workOrderService.ts` | FI | G2 |
| F-E15 | Finite-Capacity Production Scheduling & Timeline | `ProductionScheduleView.tsx`, `FiniteScheduleTimelinePanel.tsx`, `ScheduleJobModal.tsx`, `productionOpsRoutes.ts` (`/planning/overview`, `/schedule-job`, `/slots/:id`) | FI | G3 |
| F-E16 | Automated Finite-Capacity Auto-Scheduler | `productionOpsRoutes.ts` (`/planning/auto-schedule`), `productionPlanningService.ts` | FI | G3 |
| F-E17 | Capacity Conflicts & Bottleneck Detection | `CapacityBottlenecksPanel.tsx`, `productionOpsRoutes.ts` (`/planning/conflicts`, `/bottlenecks`) | FI | G3 |
| F-E18 | Job Profitability Breakdown (revenue, material, labour, machine, waste, margin) | `printingRoutes.ts` (`/jobs/:id/profitability`), `reportsRoutes.ts` (`/printing-job-profitability`) | FI | G2 |
| F-E19 | Estimate-vs-Actual Variance Analysis | `reportsRoutes.ts` (`/estimate-vs-actual`), `operationalReports.ts` | FI | G2 |
| F-E20 | WIP Aging & Printing Spoilage / Waste Reports | `reportsRoutes.ts` (`/wip-aging`, `/printing-spoilage`), `ProductionWastagePanel.tsx` | FI | G2 |
| F-E21 | Examination Printing Module (papers, batches, spec approval, confidential access) | `ExaminationView.tsx`, `printingRoutes.ts` (`/exam-papers`, `/exam-batches`, `/approve-spec`), `exams:view_confidential` | FI | G3 |
| F-E22 | Examination Group End-to-End Workflow (production → QC → deliver → invoice) | `ExamGroupWorkflowModal.tsx`, `printingRoutes.ts` (`/exam-groups/*`) | FI | G3 |
| F-E23 | Exam Reconciliation & Audit Events | `printingRoutes.ts` (`/exam-reconciliation`, `/exam-papers/:id/events`) | FI | G3 |
| F-E24 | Printing Retainer Contracts (prepaid school contracts, GL `2300`, assessments, receipts) | `PrintingContractsView.tsx`, `printingRoutes.ts` (`/printing/contracts/*`), `contractLifecycle.ts` | FI | G3 |
| F-E25 | Contract Amendments, Signatures, Renew/Suspend/Resume/Void & Reconciliation | `printingRoutes.ts` (`/amendments`, `/signatures`, `/renew`, `/suspend`, `/resume`, `/void`, `/reconciliation`) | FI | G3 |
| F-E26 | SIG & Debt Recovery Module (multi-zone auth, 14-day clock, 10% p.a. simple interest, legal approval) | `SigRecoveryView.tsx`, `FinanceSigRecoveryWorkspace.tsx`, `contractRecoveryService.ts`, `0145`, `0149–0150`, `0154` | FI | G3 |
| F-E27 | Delivery Fleet Management (vehicles, drivers, license-expiry enforcement, schedules) | `VehicleManagement.tsx`, `DeliveryScheduling.tsx`, `deliveryRoutes.ts` (`/vehicles`, `/drivers`, `/schedules`), `deliveryService.ts` | FI | G2 |
| F-E28 | Field Delivery GPS Capture & Offline Confirmation (override GPS guard) | `DriverDeliveryConfirmationModal.tsx`, `deliveryRoutes.ts` (`/gps`, `/deliver`), `delivery:override_gps` | FI | G3 |

---

### F. Finance, Accounting, Banking & Controls (30 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-F01 | Chart of Accounts (COA) CRUD & Balance Rebuild | `ChartOfAccountsView.tsx`, `accountingRoutes.ts` (`/accounts`, `/rebuild-balances`) | FI | G1 |
| F-F02 | Double-Entry General Ledger & Deferred Balance Trigger (`SUM(Dr)=SUM(Cr)`) | DB trigger verified in `docs/database/test-execution-report.md`, `accountingEngine.ts` | FI | G4 |
| F-F03 | Manual Journal Entries, Workspace & Reversals | `JournalEntryModal.tsx`, `accountingRoutes.ts` (`/journals`, `/workspace`, `/reverse`) | FI | G1 |
| F-F04 | Journal Approval Gate & Accounting Control Events | `accountingControlsRoutes.ts` (`/accounting/control-events`, `/journals/:id/approval`) | FI | G3 |
| F-F05 | Opening Balances Wizard & Status Tracking | `accountingRoutes.ts` (`/opening-balances`, `/status`) | FI | G1 |
| F-F06 | Financial Years Management | `accountingRoutes.ts` (`/financial-years`), `financialYearService.ts` | FI | G1 |
| F-F07 | Accounting Periods, Soft-Close, Hard-Close & Reopen Controls | `FinanceControlsView.tsx`, `accountingRoutes.ts` (`/periods`, `/soft-close`, `/close`, `/reopen`) | FI | G2 |
| F-F08 | Period-Close Checklist Policy Engine | `accountingRoutes.ts` (`/periods/:id/checklist`, `/checklist-policy`), `periodCloseService.ts` | FI | G3 |
| F-F09 | Bank & Cash Accounts Registry (multi-currency, statements, summary) | `BankingRegisterView.tsx`, `bankingRoutes.ts` (`/banking/accounts`, `/summary`, `/statement`) | FI | G1 |
| F-F10 | Check Register, Deposits, Transfers, Check Printing & Voids | `WriteCheckModal.tsx`, `bankingRoutes.ts` (`/checks/print`, `/deposits`, `/transfers`, `/void`, `/cleared`) | FI | G1 |
| F-F11 | Bank Statement Import & Duplicate Detection / Categorization | `bankingRoutes.ts` (`/imports`, `/categorize`, `/dismiss-duplicate`) | FI | G2 |
| F-F12 | Bank Auto-Categorization Rules & Recon Rules Import/Export | `bankingRoutes.ts` (`/rules`), `bankingControlsRoutes.ts` (`/recon-rules`, `/export`, `/import`) | FI | G2 |
| F-F13 | Bank Reconciliation (preview, complete, reverse, GL drilldown) | `BankReconciliationView.tsx`, `bankingRoutes.ts` (`/reconciliations/*`), `bankingControlsRoutes.ts` (`/gl-drilldown`) | FI | G1 |
| F-F14 | Fixed Asset Types & Asset Register | `FixedAssetsView.tsx`, `fixedAssetRoutes.ts` (`/fixed-asset-types`, `/fixed-assets`) | FI | G2 |
| F-F15 | Fixed Asset Automated Depreciation Run, Disposal & Roll-Forward | `fixedAssetRoutes.ts` (`/depreciation/run`, `/dispose`, `/roll-forward`), `fixedAssetService.ts` | FI | G2 |
| F-F16 | Multi-Currency & Exchange Rates Table | `financialManagementRoutes.ts` (`/fx/rates`), `settingsRegistry.ts` | FI | G2 |
| F-F17 | Foreign Exchange (FX) Revaluation Engine (preview, post, runs) | `salesRoutes.ts` (`/fx-revaluation/*`), `fxRevaluationService.ts`, `fx:revalue` | FI | G3 |
| F-F18 | Tax Codes & Rates Configuration (VAT / sales tax / WHT) | `TaxCodesView.tsx`, `taxRoutes.ts` (`/tax-codes`), `taxService.ts` | FI | G1 |
| F-F19 | Tax Account Mappings & Filing Periods Workflow | `financialManagementRoutes.ts` (`/tax/mappings`), `taxComplianceControlsRoutes.ts` (`/filing-periods`, `/file`, `/account-mappings`) | FI | G2 |
| F-F20 | Tax Summary / VAT Return Live Aggregation | `taxRoutes.ts` (`/reports/tax-summary`), `TaxFormsView.tsx` | FI | G1 |
| F-F21 | Budgets Setup & Budget-vs-Actual Variance Reporting | `financialManagementRoutes.ts` (`/budgets`, `/reports/budget-vs-actual`), `BudgetVsActualPanel.tsx` | FI | G2 |
| F-F22 | Maker-Checker Approval Workflows & Threshold Policies | `FinanceControlsView.tsx`, `approvalRoutes.ts` (`/approvals/*`, `/policies`), `approvalService.ts` | FI | G3 |
| F-F23 | Transport Reserve Fund (configurable % of sales, expenses, approvals, statements) | `TransportReserveView.tsx`, `transportReserveRoutes.ts` (19 endpoints), `transportReserveService.ts` | FI | G3 |
| F-F24 | Payment Terms Configuration | `salesRoutes.ts` (`/payment-terms`) | FI | G1 |
| F-F25 | Transaction Policies Settings Screen | `settingsRegistry.ts:57` explicitly `status: 'none'` | PP | G2 |
| F-F26 | Cost Centres / Departmental P&L Accounting | No `cost_centers` table or route found (only `customer_branches` and `customer_departments`) | PP | G3 |
| F-F27 | Immutable Append-Only Financial Audit Trail & Hash Chain Verification | `audit_log` + `verifyAuditChain` (`src/server/audit.ts`, `/admin/audit/verify`), `customer_advance_audit_events` | FI | G4 |
| F-F28 | GL `2320` Customer Advances Reconciliation Engine | `customerAdvanceService.ts` (`getCustomerAdvancesReconciliation`) | FI | G4 |
| F-F29 | Base Currency MWK (`K`) Defaulting & Legacy Label Rebasing | `0094` migration verified in `docs/database/test-execution-report.md` | FI | G4 |
| F-F30 | Dedicated Financial Forecasting (multi-year P&L/balance-sheet scenario model) | Only 90-day statistical cash-flow & sales trend forecasts exist (no 3-statement FP&A model) | PP | G3 |

---

### G. Workforce, Payroll, Leave & Tax Compliance (19 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-G01 | Employee Directory & Sensitive-Field RBAC Redaction (pay rate, SSN, bank) | `NewEmployeeModal.tsx`, `protectedRoutes.ts` (`/employees`), `employees:read_sensitive` | FI | G1 |
| F-G02 | Payroll Runs & Malawi Statutory Computation (PAYE bands, pension) | `PayrollView.tsx`, `protectedRoutes.ts` (`/payroll/runs`), `malawiPayroll.ts`, `payrollService.ts` | FI | G2 |
| F-G03 | Payslips Generation & Retrieval | `payrollRoutes.ts` (`/payroll/runs/:id/payslips`, `/:employeeId`) | FI | G2 |
| F-G04 | Payroll Run GL Reconciliation | `payrollRoutes.ts` (`/payroll/runs/:id/reconciliation`) | FI | G2 |
| F-G05 | Payroll Bank Export File | `BankFileExport.tsx`, `payrollRoutes.ts` (`/payroll/bank-file`, `/runs/:id/bank-file`) | FI | G2 |
| F-G06 | Statutory PAYE Bands & Rates Configuration (MRA) | `StatutoryConfigView.tsx`, `payrollRoutes.ts` (`/statutory-config`, `/paye-bands`, `/statutory-rates`) | FI | G2 |
| F-G07 | Salary Structures Management | `payrollRoutes.ts` (`/salary-structures`) | FI | G2 |
| F-G08 | Employee Allowances | `payrollRoutes.ts` (`/allowances`) | FI | G2 |
| F-G09 | Recurring Deduction Rules | `DeductionRulesView.tsx`, `payrollRoutes.ts` (`/deduction-rules`, `/deductions`) | FI | G2 |
| F-G10 | Staff Salary Advances | `SalaryAdvanceModal.tsx`, `payrollRoutes.ts` (`/advances`) | FI | G2 |
| F-G11 | Employee Loans Tracking | `payrollRoutes.ts` (`/loans`) | FI | G2 |
| F-G12 | Leave Types, Balances & Request Approval / Cancel Workflow | `LeaveManagementView.tsx`, `leaveRoutes.ts` (`/leave/*`), `0064_leave_management.up.sql` | FI | G2 |
| F-G13 | Tax Forms — VAT, PAYE Quarter/Annual, P45 & Contractor Draft Summaries | `TaxFormsView.tsx` (note: generates draft summaries, does not e-file directly to MRA) | IL | G2 |
| F-G14 | Legacy US `1099` / `941` / `W-2` Labels on Malawi ERP Tax Views | `complianceRoutes.ts` (`/reports/vendor-1099-summary`), `PayrollView.tsx:233,253` | IL | G2 |
| F-G15 | 5-Role RBAC & Permission Matrix | `AccessControlView.tsx`, `permissions.ts` (193 permissions), `userRoutes.ts` (`/permissions/matrix`) | FI | G4 |
| F-G16 | User Invitations, Role Assignment & Deactivation | `AccessControlView.tsx`, `userRoutes.ts` (`/invitations/accept`), `users:invite`, `users:manage` | FI | G4 |
| F-G17 | Time & Attendance / Clock-In Tracking | No `attendance` or `timesheet` tables/routes exist | PP | G2 |
| F-G18 | Employee Performance Appraisals | No performance review table/service exists | PP | G3 |
| F-G19 | Payroll Controls Dashboard Component | `src/components/payroll/PayrollControlsView.tsx` | FI | G2 |

---

### H. Communications, WhatsApp & Notifications (13 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-H01 | Communications Inbox (SMS, WhatsApp, Email logs & delivery states) | `InboxView.tsx`, `communicationsRoutes.ts` (`/messages`, `/state`) | FI | G2 |
| F-H02 | Outbound Message Queue & Dispatch (Twilio SMS/WhatsApp) | `communicationsService.ts`, `twilioService.ts` (requires `TWILIO_*` env vars) | IL | G2 |
| F-H03 | Twilio Signature-Verified Status Webhook | `app.ts` (`/api/twilio-webhook`), `communicationsRoutes.ts` (`/webhooks/twilio`), `twilioSignature.ts` | FI | G2 |
| F-H04 | Communication Templates & Token Rendering | `communicationsRoutes.ts` (`/templates`), `communicationsService.ts:renderTemplate` | FI | G2 |
| F-H05 | Messaging Cost Summary | `communicationsRoutes.ts` (`/communications/costs`) | FI | G2 |
| F-H06 | Consent Management & Suppression Lists (opt-in / privacy) | `ConsentManagement.tsx`, `communicationsRoutes.ts` (`/consents`, `/suppressions`) | FI | G4 |
| F-H07 | WhatsApp Document Share Links (tokenized, recipient-verified, revocable) | `whatsappDeliveryRoutes.ts`, `whatsappDeliveryService.ts` (`/whatsapp/shared/:token`, `/prepare`, `/revoke`) | FI | G2 |
| F-H08 | Centralised Notification Centre (inbox, unread badge, mark read) | `NotificationsView.tsx`, `notificationRoutes.ts`, `notificationEngineService.ts` | FI | G1 |
| F-H09 | Notification Rules Engine & Scheduled Dispatch (e.g., 14-day assessment alerts) | `notificationRoutes.ts`, `scheduler.ts`, `notifications:manage_rules` | FI | G3 |
| F-H10 | SMTP Email Queue with Exponential Backoff & Lease Claiming | `scheduler.ts` (`processQueuedEmailsForCompany`, `email_log`; requires `SMTP_*` env vars) | IL | G1 |
| F-H11 | Bulk Marketing Messages & Campaign Rules | `MarketingMessagesView.tsx`, `MarketingMessagesTab.tsx`, `smartOpsRoutes.ts` (`/smart-ops/marketing/*`) | FI | G2 |
| F-H12 | Customer Communication History Panel (per customer) | `CustomerCommunicationHistoryPanel.tsx`, `salesRoutes.ts` (`/communications`) | FI | G2 |
| F-H13 | Native Two-Way Inbound Email / Live Chat Helpdesk | Outbound queue & Twilio status webhook only; no IMAP/inbound email inbox | PP | G3 |

---

### I. Analytics, Financial Reporting & BI Suite (25 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-I01 | General Ledger Report | `ReportsView.tsx`, `accountingRoutes.ts` (`/reports/general-ledger`) | FI | G1 |
| F-I02 | Trial Balance Report + CSV Export | `ReportsView.tsx`, `accountingRoutes.ts` (`/reports/trial-balance`, `/csv`) | FI | G1 |
| F-I03 | Profit & Loss (Income Statement) + CSV Export | `ReportsView.tsx`, `accountingRoutes.ts` (`/reports/profit-and-loss`, `/csv`) | FI | G1 |
| F-I04 | Balance Sheet + CSV Export | `ReportsView.tsx`, `accountingRoutes.ts` (`/reports/balance-sheet`, `/csv`) | FI | G1 |
| F-I05 | Statement of Cash Flows + CSV Export | `ReportsView.tsx`, `accountingRoutes.ts` (`/reports/cash-flow`, `/csv`) | FI | G1 |
| F-I06 | A/R & A/P Aging Reports | `ReportsView.tsx`, `salesRoutes.ts` (`/reports/ar-aging`), `purchasingRoutes.ts` (`/reports/ap-aging`), `biRoutes.ts` (`/bi/ar-ageing`) | FI | G1 |
| F-I07 | Operational Control Summary Report | `OperationalControlSummaryPanel.tsx`, `reportsRoutes.ts` (`/reports/operational-control-summary`) | FI | G2 |
| F-I08 | COGS Reconciliation Report | `FinanceControlsView.tsx`, `reportsRoutes.ts` (`/reports/cogs-reconciliation`) | FI | G2 |
| F-I09 | POS X / Y / Z Shift Reports | `PosReportsPanel.tsx`, `smartOpsRoutes.ts` (`/pos/reports/x`, `/y`, `/z`), `posReportService.ts` | FI | G1 |
| F-I10 | Sales Exchange Reports (multi-type + CSV) | `salesExchangeRoutes.ts` (`/sales-exchanges/reports/:reportType`, `/export/csv`) | FI | G3 |
| F-I11 | Customer Advances 10-Report Suite + Safe CSV | `CustomerAdvancesView.tsx`, `customerAdvanceService.ts` (all 10 reconciled to GL `2320`) | FI | G2 |
| F-I12 | Saved Reports Library (save, delete, re-run) | `ReportsView.tsx` (`saved` tab), `financialManagementRoutes.ts` (`/saved-reports`) | FI | G2 |
| F-I13 | Report Export Snapshots (immutable archived exports) | `ReportsView.tsx:1735`, `reportingControlsRoutes.ts` (`/reports/export-snapshots`) | FI | G3 |
| F-I14 | Automated Scheduled Reports & Email Delivery | `FinanceControlsView.tsx` (`schedules` tab), `reportSchedulingRoutes.ts`, `scheduler.ts` | FI | G3 |
| F-I15 | BI Executive Overview & BI Reconciliation | `BiDashboard.tsx`, `ExecutiveOverviewPanel.tsx`, `biRoutes.ts` (`/bi/executive-summary`, `/bi/reconciliation`) | FI | G2 |
| F-I16 | Sales Trends & Grouped Analysis (product / category / customer) | `SalesTrendsView.tsx`, `biRoutes.ts` (`/bi/sales-trends`, `/bi/sales-split`, `/bi/drilldown/revenue`) | FI | G2 |
| F-I17 | KPI Scorecard & Custom Target Setting | `biRoutes.ts` (`/bi/kpi-scorecard`, `/bi/kpi-targets`), `KpiScorecardView` | FI | G2 |
| F-I18 | Branch Performance Comparison BI | `BranchComparisonPanel.tsx`, `biRoutes.ts` (`/bi/branch-comparison`, `/bi/branches`) | FI | G3 |
| F-I19 | Product Profitability BI | `ProductProfitabilityPanel.tsx`, `biRoutes.ts` (`/bi/product-profitability`) | FI | G3 |
| F-I20 | Customer Profitability, Trends & Retention/Growth BI | `CustomerTrendsPanel.tsx`, `CustomerRetentionPanel.tsx`, `biRoutes.ts` (`/bi/customer-trends`, `/bi/customer-intelligence`, `/bi/customer-retention`) | FI | G3 |
| F-I21 | 90-Day Statistical Cash-Flow Forecast (with collection-rate slider) | `CashFlowForecastPanel.tsx`, `biRoutes.ts` (`/bi/cash-flow-forecast`), `biForecastingService.ts` | FI | G3 |
| F-I22 | Sales & Production Demand Forecasts | `SalesForecastPanel.tsx`, `ProductionDemandPanel.tsx`, `biRoutes.ts` (`/bi/sales-forecast`, `/bi/production-demand-forecast`) | FI | G3 |
| F-I23 | Machine Utilisation & Efficiency Analytics | `MachineEfficiencyPanel.tsx`, `biRoutes.ts` (`/bi/machine-efficiency`) | FI | G3 |
| F-I24 | Pricing & Profitability Scenario Simulator | `PricingScenarioPanel.tsx`, `biRoutes.ts` (`/bi/pricing-scenario`) | FI | G3 |
| F-I25 | Management Exceptions Engine & Payroll/Cashier Analytics | `ManagementExceptionsPanel.tsx`, `biRoutes.ts` (`/bi/exceptions/*`, `/bi/payroll-cost-analysis`, `/bi/pos-cashier-performance`) | FI | G3 |

---

### J. Prime Intelligence, AI Agents, OCR & Transcription (22 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-J01 | Multi-Provider LLM Gateway (OpenRouter, Gemini, OpenAI, Anthropic + fallback + circuit breaker) | `aiProvider.ts`, `aiRoutes.ts` (`/ai/config`, `/ai/models`), `AiIntelligencePanels.tsx` | FI | G3 |
| F-J02 | Grounded Conversational ERP Chat & SSE Streaming (verified claims before emit) | `AiAgentView.tsx`, `aiRoutes.ts` (`/ai/chat`, `/ai/chat/stream`), `aiFinancialGrounding.ts`, `aiClaimVerifier.ts` | FI | G3 |
| F-J03 | AI Conversation History, Delete & Retention Purge | `aiRoutes.ts` (`/conversations`, `/retention/purge`) | FI | G3 |
| F-J04 | 9 Specialist Agent Profiles (RBAC-filtered tool access) | `aiSpecialistAgents.ts`, `aiRoutes.ts` (`/ai/specialists`) | FI | G3 |
| F-J05 | 11 Cross-Module Intelligence Tools Registry | `aiToolRegistry.ts` (`period_comparison`, `ar_overdue_analysis`, `cashbook_gl_reconciliation`, `unusual_financial_transactions`, `printing_job_profitability`, `production_capacity_bottlenecks`, `material_requirements_30d`, `supplier_price_changes`, `top_customers_profit`, `forecast_bundle`, `document_intelligence_summary`) | FI | G3 |
| F-J06 | Coordinated Multi-Tool Cross-Module Investigations (SSE stream) | `aiRoutes.ts` (`/ai/intelligence/investigate`, `/stream`), `PrimeIntelligenceTabs.tsx` | FI | G3 |
| F-J07 | Proactive Anomaly Detection (stock, wastage, delays, unprofitable jobs, duplicates) | `aiRoutes.ts` (`/ai/anomalies`, `/detect`, `/:id`), `scheduler.ts` (`detectAnomalies`) | FI | G3 |
| F-J08 | Predictive Risk & Expense Outlier Checks | `predictiveService.ts`, `scheduler.ts` (`runPredictiveChecks`) | FI | G3 |
| F-J09 | Semantic Vector Memory & Reindexing (OpenAI/Gemini embeddings) | `aiMemoryService.ts`, `aiRoutes.ts` (`/ai/memory/reindex`), `ai:memory:reindex` | IL | G3 |
| F-J10 | AI-Proposed Action Queue (maker-checker; 4 executable types) | `aiService.ts` (`PROPOSABLE_ACTION_TYPES` / `EXECUTABLE_ACTION_TYPES`: `post_journal`, `create_quote_draft`, `create_invoice`, `create_bill_draft`), `aiRoutes.ts` (`/ai/actions/*`) | FI | G3 |
| F-J11 | AI Natural-Language Invoice Drafting | `aiRoutes.ts` (`/ai/invoice/propose`) | FI | G3 |
| F-J12 | Multi-Step Human-in-the-Loop AI Workflows (3 definitions, approve/reject/recover/retry/cancel) | `aiWorkflowEngine.ts` (`prepare_exam_production`, `investigate_financial_anomalies`, `review_overdue_customers`), `aiRoutes.ts` (`/ai/workflows/*`) | FI | G3 |
| F-J13 | 8 Recurring & Event-Driven AI Automations | `aiAutomationService.ts` (`daily_briefing`, `weekly_production_report`, `overdue_ar_monitor`, `inventory_shortage_alert`, `supplier_price_monitor`, `production_deadline_monitor`, `monthly_financial_analysis`, `unusual_txn_monitor`), `aiRoutes.ts` (`/ai/automations/*`) | FI | G3 |
| F-J14 | Token Budget Reservation, Settlement & Stale-Attempt Recovery | `aiService.ts` (`reserveAttempt`, `settleAttempt`, `recoverAllUnresolved`), `aiRoutes.ts` (`/ai/budget`, `/ai/attempts/unresolved`), `AiIntelligencePanels.tsx` | FI | G4 |
| F-J15 | AI Audit Logging | `aiRoutes.ts` (`/ai/audit`), `ai_audit_logs` | FI | G4 |
| F-J16 | Document OCR Extraction (quote, invoice, receipt, supplier_bill) + Dedup & Confidence | `ocrRoutes.ts`, `ocrService.ts`, `ocrSchema.ts`, `ocrEligibility.ts` (OpenAI/Gemini/Anthropic vision) | FI | G3 |
| F-J17 | OCR Review Confirmation & Bill Draft Preparation | `ocrRoutes.ts` (`/:id/confirm`, `/:id/prepare-bill-draft`) | FI | G3 |
| F-J18 | OCR Retention Purge | `ocrRoutes.ts` (`/ai/ocr/retention/purge`) | BO | G3 |
| F-J19 | Upload-to-Text Document Transcription | `TranscriptionRedesignView.tsx`, `TranscriptionChatWorkspace.tsx`, `transcriptionService.ts`, `redesignRoutes.ts` | FI | G3 |
| F-J20 | AI Exam Paper Redesign & Print-Ready Export (HTML, JSON, PDF, DOCX) | `TranscriptionRedesignTab.tsx`, `redesignService.ts`, `redesignRender.ts`, `redesignExport.ts`, `ExamPaperPreview.tsx` | FI | G3 |
| F-J21 | AI Forecasts Summary Endpoint | `aiRoutes.ts` (`/ai/forecasts/summary`) | FI | G3 |
| F-J22 | AI Budgets Settings Registry Entry Drift | `settingsRegistry.ts:82` still reports `status: 'none'` even though `AiIntelligencePanels.tsx` wires `/api/ai/budget` live | IL | G4 |

---

### K. Administration, Security, Multi-Tenancy & System Ops (22 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-K01 | Multi-Company Tenant Creation & Company Switcher | `companyRoutes.ts`, `authRoutes.ts` (`/switch-company`), `companies:create` | FI | G3 |
| F-K02 | PostgreSQL RLS + Composite-FK Tenant Isolation (`pms_app_role`) | `0148`, `0160`, `app.ts` (`/api/supabase/audit`), verified 0 leaks in migration suite | FI | G4 |
| F-K03 | Session Auth, CSRF Protection, Rate Limiting & Helmet Headers | `app.ts`, `middleware/auth.ts`, `middleware/csrf.ts`, `rateLimiter.ts` | FI | G4 |
| F-K04 | Two-Factor Authentication (TOTP enroll/verify/disable + backup codes) | `twoFactorRoutes.ts`, `twoFactorService.ts` | FI | G4 |
| F-K05 | Password Recovery, Reset & Authenticated Change | `authRoutes.ts` (`/password-recovery`, `/password-reset`, `/change-password`) | FI | G4 |
| F-K06 | Supabase Auth Session Exchange (optional external identity) | `authRoutes.ts` (`/supabase-session`), `supabaseAuth.ts` | IL | G4 |
| F-K07 | Master Settings Centre (10 sections, 36 items; 7 items marked `status: 'none'`) | `SettingsView.tsx`, `settingsRegistry.ts`, `settingsRoutes.ts` (`General Operations`, `Transaction Policies`, `Locations & Warehouses`, `Finishing Options`, `Profit Markups`, `AI Budgets & Permissions` [stale flag], `About & Licensing` are `none`) | IL | G1 |
| F-K08 | Organization Profile, Branding, Logo & Theme Customization | `OrgAndAccountPanels.tsx`, `companyRoutes.ts` | FI | G1 |
| F-K09 | Document Numbering Policies & Next-Number Generator | `DocumentsAutomationPanels.tsx`, `protectedRoutes.ts` (`/next-number`) | FI | G1 |
| F-K10 | Approval Threshold Configuration UI | `GovernanceAndSystemPanels.tsx`, `approvalRoutes.ts` (`/approvals/policies`) | FI | G3 |
| F-K11 | System Health & Diagnostics Dashboard (DB, audit chain, migrations, jobs, FIFO recon, storage durability, instance lock) | `HealthDashboard.tsx`, `adminRoutes.ts` (`/admin/health`, `/security/overview`, `/jobs/status`, `/migrations/status`, `/metrics`) | FI | G4 |
| F-K12 | Integration Registry & Encrypted Secret Rotation | `IntegrationManager.tsx`, `adminRoutes.ts` (`/admin/integrations`, `/rotate-secret`), `secretCrypto.ts` | FI | G3 |
| F-K13 | Database Backups, Checksum Verification & Isolated In-Memory Test-Restore | `backupRoutes.ts`, `backupService.ts`, `scheduler.ts` (daily scheduled backups) | FI | G4 |
| F-K14 | Off-Site Encrypted Backup Replication Adapter | `backupReplication.ts`, `backupService.ts` (requires external destination config) | IL | G3 |
| F-K15 | Release History Viewer | `ReleaseManager.tsx`, `adminRoutes.ts` (`/admin/releases`) | FI | G4 |
| F-K16 | Audit Summary & Tamper-Evident Chain Verification | `ReleaseManager.tsx`, `adminRoutes.ts` (`/admin/audit/verify`, `/audit/summary`) | FI | G4 |
| F-K17 | Subscription Plans & Subscriptions DB Schema + Read-Only List | `0043_system_admin.up.sql`, `adminRoutes.ts` (`/admin/subscriptions`), `ReleaseManager.tsx` (no billing provider, no enforcement, no plan CRUD) | PI | G4 |
| F-K18 | System Administration Billing Tab Bug / Reuse | `SubscriptionManager.tsx:82` renders `<ReleaseManager />` for both `billing` and `releases` tabs | PI | G4 |
| F-K19 | About & Licensing Settings Panel | `settingsRegistry.ts:95` explicitly `status: 'none'` | PP | G4 |
| F-K20 | General Operations Settings Panel | `settingsRegistry.ts:45` explicitly `status: 'none'` | PP | G1 |
| F-K21 | Profit Markups Global/Category Settings Panel | `settingsRegistry.ts:66` explicitly `status: 'none'` | PP | G2 |
| F-K22 | Dev-Only Supabase Live Status & RLS Audit Probes | `app.ts` (`/api/supabase/status`, `/api/supabase/audit`; disabled in prod) | BO | G4 |

---

### L. Operations, POS, Pricing, Referrals & Storefront (20 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-L01 | Point of Sale (POS) Workspace & Checkout | `PosWorkspace.tsx`, `PosModal.tsx`, `smartOpsRoutes.ts` (`/pos/catalog`, `/preview`, `/checkout`, `/orders/:id/void`) | FI | G1 |
| F-L02 | Barcode Scanning at POS | `BarcodeScanner.tsx`, `smartOpsRoutes.ts` (`/pos/scan`) | FI | G1 |
| F-L03 | POS Suspended Sales (hold & resume) | `SuspendedSalesView.tsx`, `smartOpsRoutes.ts` (`/pos/suspended`, `/suspend`, `/resume`) | FI | G1 |
| F-L04 | POS Refunds Processing | `RefundPanel.tsx`, `smartOpsRoutes.ts` (`/pos/refunds`, `/pos/orders/:id/refund`) | FI | G2 |
| F-L05 | Cashier Shift Management (open/close till, float, cash movements, reconciliation) | `CashierShiftView.tsx`, `ShiftManager.tsx`, `smartOpsRoutes.ts` (`/pos/shifts/*`) | FI | G1 |
| F-L06 | Price Cards Generator (WhatsApp-ready live POS sheets) | `PriceCardsView.tsx`, `PriceCardsTab.tsx`, `smartOpsRoutes.ts` (`/smart-ops/price-cards`) | FI | G2 |
| F-L07 | Promotions, Coupon Codes, BOGO & Bundles | `PromotionsView.tsx`, `PromotionsTab.tsx`, `smartOpsRoutes.ts` (`/smart-ops/promotions`) | FI | G2 |
| F-L08 | Multi-Tier Price Lists (duplicate, archive, compare, import/export) | `SegmentsPriceListsView.tsx`, `pricingRoutes.ts` (`/pricing/price-lists/*`) | FI | G2 |
| F-L09 | Quantity Tiers, Negotiated Rates & Auto-Promo Pricing Rules | `pricingRoutes.ts` (`/pricing/rules`, `/conflicts`, `/customers/:id`, `/resolve-explained`) | FI | G3 |
| F-L10 | Pricing Policies (global discount caps, stacking, margin protection) | `PricingProfitabilityPanels.tsx`, `pricingEngineService.ts` | FI | G3 |
| F-L11 | Pricing Simulator, Impact Analysis & Bulk Update Preview/Execute | `pricingRoutes.ts` (`/simulate`, `/impact-analysis`, `/bulk-update/preview`, `/execute`) | FI | G3 |
| F-L12 | Pricing Approval Queue & Audit Trail | `pricingRoutes.ts` (`/pricing/approvals/*`, `/pricing/audit`) | FI | G3 |
| F-L13 | Referral Programs & Campaigns (multi-step finance + management approval, budget) | `ReferralsView.tsx`, `ReferralsTab.tsx`, `smartOpsRoutes.ts` (`/smart-ops/referrals/*`), `referralConfigService.ts`, `referralBudgetService.ts` | FI | G3 |
| F-L14 | Referral Attribution, Qualification, Credits, Payouts & Reversals | `referralAttributionService.ts`, `referralQualificationService.ts`, `referralRewardService.ts`, `referralReversalService.ts` | FI | G3 |
| F-L15 | Referral Fraud Investigation & Dispute Resolution | `referralFraudService.ts`, `smartOpsRoutes.ts` (`/referrals/cases`, `/decision`, `/review`) | FI | G3 |
| F-L16 | Public Online Catalogue (unauthenticated storefront + item curation) | `PublicCataloguePage.tsx`, `GrowthPortalDeskView.tsx` (`catalogue` tab), `portalAndCatalogueRoutes.ts` (`/public/catalogue`, `/catalogue/admin/items`) | FI | G2 |
| F-L17 | Public & Portal Enquiries → Quote Conversion | `GrowthPortalDeskView.tsx` (`enquiries` tab), `portalAndCatalogueRoutes.ts` (`/enquiries`, `/convert-to-quote`) | FI | G2 |
| F-L18 | Customer Self-Service Portal (login, view statement, accept quote, submit enquiry) | `CustomerPortalPage.tsx`, `portalAndCatalogueRoutes.ts` (`/portal/auth/*`, `/portal/me`, `/statement`, `/quotes/:id/accept`) | FI | G3 |
| F-L19 | Customer Portal Manual Payment Claim Submission & Admin Review | `GrowthPortalDeskView.tsx` (`payments` tab), `portalAndCatalogueRoutes.ts` (`/portal/payment-notifications`, `/review`) | FI | G3 |
| F-L20 | Smart Operations Hub Overview & Account Initialization | `SmartOperationsView.tsx`, `smartOpsRoutes.ts` (`/smart-ops/overview`, `/initialize-accounts`) | FI | G2 |

---

### M. Data Migration, Imports & Offline/PWA (10 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-M01 | Excel Master Data Export & Template Download | `excelMasterDataRoutes.ts` (`/excel/:entity/export`, `/template`), `excelMasterDataService.ts` | FI | G1 |
| F-M02 | Excel Master Data Import (Inventory, COA, Vendors, Customers, Exams) | `ExcelImportModal.tsx` (used in 5 views) | FI | G1 |
| F-M03 | QuickBooks IIF Import (ACCNT / CUST) | `IifImportModal.tsx` (mounted in `AuthenticatedShell.tsx:920`) | FI | G2 |
| F-M04 | Slowbooks Migration Engine (dry-run, execute, batches, exceptions, reconcile, sign-off, rollback) | `migrationRoutes.ts` (12 endpoints under `/migrations/slowbooks/*`), `slowbooksMigrationService.ts`, `scripts/migrate-slowbooks.ts` | BO | G3 |
| F-M05 | Supabase Migration Verification & Reconciliation Tooling | `supabaseMigrationService.ts`, `scripts/check-supabase.ts`, `scripts/supabase-migrate.ts` | BO | G4 |
| F-M06 | Progressive Web App (PWA) Install Prompt & Service Worker | `src/pwa/InstallAppPrompt.tsx`, `src/pwa/registerServiceWorker.ts` | FI | G1 |
| F-M07 | Offline-First Read Caching & Delivery Field Outbox Sync (IndexedDB) | `offlineSyncEngine.ts`, `offlineDb.ts`, `OfflineSyncModal.tsx`, `syncRoutes.ts` (`/sync/ping`, `/snapshot`, `/batch`, `/ops`) | IL | G2 |
| F-M08 | Online-Only Safeguard Banner (prevents accidental offline financial posts) | `AuthenticatedShell.tsx:757` | FI | G4 |
| F-M09 | Safe RFC 4180 CSV Export with Formula-Injection Neutralization | `src/utils/csv.ts` (`buildSafeCsv`) | FI | G4 |
| F-M10 | Logout Guard for Pending Offline Sync Queue | `LogoutConfirmModal.tsx`, `offlineSyncEngine.ts` | FI | G4 |

---

### N. Document Vault, QR Verification & Digital Signatures (8 features)

| ID | Capability / Sub-Feature | Evidence | Status | Group |
|---|---|---|---|---|
| F-N01 | Centralized Document Vault (`All Documents`) & Attachments | `AllDocumentsView.tsx`, `documentsRoutes.ts` (`/documents`, `/attachments`), `uploadRoutes.ts`, `fileVault.ts` | FI | G1 |
| F-N02 | Secure File Upload Validation & Local / Supabase Storage Vault | `FileUploadZone.tsx`, `SecureUploadModal.tsx`, `uploadValidation.ts`, `fileVault.ts` | FI | G4 |
| F-N03 | Document Versioning, Approval & Retention Purge | `documentControlRoutes.ts` (`/versions`, `/approve`, `/retention`, `/purge`) | FI | G3 |
| F-N04 | PDF Document Rendering & Print Templates (quotes, invoices, statements, receipts, agreements) | `PrimeDocumentPreviewModal.tsx`, `@react-pdf/renderer`, `contractRenderService.ts`, `customerAgreementPdfService.ts` | FI | G1 |
| F-N05 | Document QR Verification Codes & Public Verification Pages (`/verify`, `/verify/contract`) | `documentQrRoutes.ts`, `documentQrService.ts`, `app.ts:159-160`, `DocumentPreviewModal.tsx` | FI | G2 |
| F-N06 | Digital Signature Pad & Contract Batch Signing (`sigBatchService`) | `SignaturePad.tsx`, `printingRoutes.ts` (`/signatures`), `sigBatchService.ts` | FI | G3 |
| F-N07 | Completion Receipt Cryptographic Hash Verification | `src/shared/completionReceiptHash.ts` | FI | G4 |
| F-N08 | Public Contract Verification Certificate Template | `publicVerifyCertificateTemplate.ts`, `customerAgreementRoutes.ts` (`/public/contracts/verify`) | FI | G2 |

---

## 3. UI vs Backend Discrepancies (High-Value Audit Findings)

### Backend-Only Capabilities (Exist in Code, No Dedicated Admin/User UI Found)
1. **Slowbooks Migration Engine** (`migrationRoutes.ts` — 12 endpoints + CLI script `scripts/migrate-slowbooks.ts`, zero UI).
2. **Reseller Permits** (`salesRoutes.ts` `/reseller-permits`, table `reseller_permits`, no dedicated management screen).
3. **Opening Inventory Lot Migration** (`protectedRoutes.ts` `/inventory/migrate-opening-lots`).
4. **OCR Retention Purge** (`ocrRoutes.ts` `/ai/ocr/retention/purge`).
5. **Supabase Migration & Audit Probes** (`supabaseMigrationService.ts`, dev-only `/api/supabase/*`).
6. **Batch Bill Payment Runs** (`purchasingRoutes.ts` `/bill-payments/batch-run` — backend route exists; verify modal exposure inside `BillPaymentsView.tsx`).

### Partially Implemented / Settings-Registry Drift
1. **Subscription & Licensing (`0043_system_admin.up.sql`, `SubscriptionManager.tsx`):** DB tables and read-only `GET /api/admin/subscriptions` exist, but `SubscriptionManager.tsx` renders `<ReleaseManager />` for both the `billing` and `releases` tabs. No plan CRUD, seat/feature enforcement, or payment gateway exists.
2. **AI Budgets Registry Drift:** `settingsRegistry.ts:82` marks `AI Budgets & Permissions` as `status: 'none'`, even though `AiIntelligencePanels.tsx` and `/api/ai/budget` are **actually live and operational**.
3. **Tax Jurisdiction Label Drift:** `complianceRoutes.ts` exposes `/reports/vendor-1099-summary` and `PayrollView.tsx` lines 233/253 still contain US `941 / W-2` labels despite the app targeting Malawi (`MWK`, `PAYE`, `MRA`, `P45`).
4. **Unbuilt Settings Panels (`status: 'none'` in `settingsRegistry.ts`):** `General Operations`, `Transaction Policies`, `Locations & Warehouses` (backend `warehouses` & transfers exist!), `Finishing Options`, `Profit Markups`, `About & Licensing`.
5. **Missing ERP Capabilities (not implemented — do NOT market):** Drag-and-drop custom dashboard builder, dedicated sales-rep commission ledger, dedicated `supplier_advances` subledger, cost-centre P&L accounting, multi-year 3-statement FP&A forecasting, employee attendance/timesheets, employee performance appraisals, two-way inbound email/live-chat helpdesk.

---

## 4. Maturity & Commercial Group Summary Totals (Row-Verified)

| Status | Count | % of 280 |
|---|---|---|
| **Fully implemented (`FI`)** | **246** | 87.9% |
| **Implemented with limitations (`IL`)** | **12** | 4.3% |
| **Partially implemented (`PI`)** | **2** | 0.7% |
| **Backend only (`BO`)** | **6** | 2.1% |
| **UI only (`UO`)** | **0** | 0.0% |
| **Planned / placeholder / absent (`PP`)** | **14** | 5.0% |
| **Deprecated / unused (`DU`)** | **0** | 0.0% |
| **Total catalogued items** | **280** | **100.0%** |

| Commercial Group | Count | % of 280 |
|---|---|---|
| **G1 — Core Essentials** | **63** | 22.5% |
| **G2 — Professional Capabilities** | **105** | 37.5% |
| **G3 — Premium / Enterprise Capabilities** | **79** | 28.2% |
| **G4 — Universal Platform Services** | **33** | 11.8% |
| **Total catalogued items** | **280** | **100.0%** |

> **Sellable baseline:** **258** operational capabilities (`FI` + `IL`), **2** partial (`PI`), **6** backend-only (`BO`), and **14** non-existent/placeholder items (`PP`) excluded from any sellable tier commitment.
