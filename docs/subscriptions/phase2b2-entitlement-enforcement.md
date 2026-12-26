# PrintFlow Manager — Phase 2B-2: Server-Side Entitlement Enforcement Report

**Date:** 2026-12-25  
**Phase:** 2B-2  
**Target branch:** `main`  
**Verdict:** `PASS WITH LIMITATIONS`

## 1. Repository State & Scope

- **Workspace root:** `/app/applet`
- **Git status / HEAD SHA:** Note that the nested `.git` directory was removed during the initial Turn 1 AI Studio migration clone (`https://github.com/Prime-K53/Printing-Management.git`). Per `docs/subscriptions/phase2b1-6-ci-baseline-comparison.md`, the base repo SHA was `033ab9656d8558d66df2468cda35ab019ad65814` and the PR HEAD was `f9f87d7472c74d6b4bc230b052e7ca3255b88317`. No local `.git` metadata is present in the workspace.
- **Database migrations added:** **0** (existing migration `0163_subscription_foundation.up.sql` already defines the 35 canonical entitlement keys, plan seeds, add-on tables, and `subscription_audit_events`).
- **UI changes:** None.
- **Phase 2B-1 payment-integrity logic:** Unchanged.

## 2. Reused Architecture

No second entitlement service or duplicate package-to-feature mapping was introduced. All enforcement reuses:

- **Single source of truth:** Canonical feature keys seeded in `db/migrations/0163_subscription_foundation.up.sql` matching `docs/subscriptions/phase0-feature-package-matrix.md` and `docs/subscriptions/phase0-feature-dependencies.md`.
- **Engine & middleware:** `src/server/services/entitlements.ts` (`resolveCompanyEntitlements`, `hasEntitlement`, `requireEntitlement`, and added `requireAnyEntitlement`) and `src/server/services/subscriptionService.ts` (`deriveEffectiveSubscriptionStatus`, `syncSubscriptionLifecycleStatus`).

### Engine & Lifecycle Hardening

1. **`src/server/services/subscriptionService.ts`**
   - Added `VALID_SUBSCRIPTION_STATUSES` allowlist and invalid-date fail-closed guards in `deriveEffectiveSubscriptionStatus()`.
   - Updated `syncSubscriptionLifecycleStatus()` to lock `subscriptions FOR UPDATE`, apply due `pending_plan_id` / `pending_billing_cycle` downgrades atomically when `now >= pending_change_effective_at`, and append a `SUBSCRIPTION_DOWNGRADE_APPLIED` audit event.
2. **`src/server/services/entitlements.ts`**
   - Hardened `resolveCompanyEntitlements()` to fail closed on missing/invalid `companyId`, missing subscription rows, or malformed `status` (granting only `UNIVERSAL_FEATURES` and `isWritable = false`).
   - Guarded JSONB fields with `isPlainObject`.
   - Joined `pending_plan_id` so due scheduled downgrades take effect immediately on entitlement reads even before the scheduler persists the plan switch.
   - Hardened `hasEntitlement()` against non-string/empty keys.
   - Hardened `requireEntitlement()` to validate `auth.companyId > 0`, non-empty feature key, and return HTTP `500` `{ code: 'ENTITLEMENT_CHECK_FAILED' }` on DB errors without calling `next()`.
   - Exported `requireAnyEntitlement(featureKeys)`.
3. **Canonical error format**
   - Standardized HTTP `403` responses across middleware and public/portal guards to `{ error, code: 'ENTITLEMENT_REQUIRED', feature, planSlug }`.

## 3. Server-Side Enforcement Coverage

Entitlement checks were wired into **48 of 58** route files in `src/server/routes/` (always running *after* `requireAuth`, scoped strictly to route prefixes so sibling Silver/universal endpoints are never blocked).

| Route File | Protected Paths | Entitlement Key(s) |
| --- | --- | --- |
| `payrollRoutes.ts` | `/payroll` | `payroll.malawi` |
| `leaveRoutes.ts` | `/leave` | `payroll.malawi` |
| `complianceRoutes.ts` | `/reports/vendor-1099-summary` | `payroll.malawi` |
| `protectedRoutes.ts` | `/payroll/runs` (alternate); `/inventory/:id/{variants,supplier-history,damage,scrap}`, `/inventory/transfer*`, `/stock-counts`; `/inventory/lots/:id` (PUT/DELETE), `/inventory/migrate-opening-lots`, `/inventory/lots/:id/landed-cost` | `payroll.malawi`; `purchasing.extended`; `inventory.landed_cost` |
| `fixedAssetRoutes.ts` | `/fixed-assets`, `/fixed-asset-types` | `finance.expense_claims` |
| `expenseRoutes.ts` | `/expenses/claims` | `finance.expense_claims` |
| `walletRoutes.ts` | `/wallets` | `customer_advances.core` |
| `customerAdvanceRoutes.ts` | `/transfers`, `/refunds`; `/reports/:reportType` (4 core / 6 advanced); rest (excl. `/reconciliation`) | `customer_advances.enterprise`; `customer_advances.core` / `customer_advances.reports` |
| `bankingRoutes.ts` | `/banking/rules`, `/banking/imports`, `/banking/transactions/:id/{categorize,dismiss-duplicate}` | `banking.rules` |
| `bankingControlsRoutes.ts` | `/banking/recon-rules` | `banking.rules` |
| `taxComplianceControlsRoutes.ts` | `/tax/filing-periods`, `/tax/account-mappings` | `finance.budgets` |
| `financialManagementRoutes.ts` | `budgets`, `reports/budget-vs-actual`, `tax/mappings`, `fx/rates`, `saved-reports`, `analytics/overview` | `finance.budgets` |
| `accountingRoutes.ts` | `POST /periods`, `/periods/:id/{soft-close,close,reopen}`; `/periods/:id/checklist`, `/periods/checklist-policy` | `finance.budgets`; `finance.journal_approvals` |
| `approvalRoutes.ts` | `/approvals/policies`; `/approvals` | `finance.journal_approvals`; `finance.budgets` |
| `accountingControlsRoutes.ts` | `/accounting/control-events`, `/accounting/journals/:id/approval` | `finance.journal_approvals` |
| `transportReserveRoutes.ts` | `/transport-reserve` | `finance.transport_reserve` |
| `biRoutes.ts` | `/bi`; 12 advanced forecasting paths | `bi.core`; `bi.forecasting` |
| `reportsRoutes.ts` | 4 printing reports; `cogs-reconciliation`, `operational-control-summary` | `printing.profitability`; `bi.core` |
| `reportSchedulingRoutes.ts` | `/report-schedules` | `bi.forecasting` |
| `reportingControlsRoutes.ts` | `/reports/export-snapshots` | `bi.forecasting` |
| `aiRoutes.ts` | `/ai/automations`, `/ai/forecasts/summary`; 11 AI paths + `POST /ai/config` | `ai.automations`; `ai.intelligence` |
| `enterpriseIntelligenceRoutes.ts` | `/enterprise-intelligence` | `ai.intelligence` |
| `customerIntelligenceRoutes.ts` | `/customer-intelligence` | `ai.intelligence` |
| `ocrRoutes.ts` | `/ai/ocr` | `ai.ocr_redesign` |
| `redesignRoutes.ts` | `/redesigns`, `/transcriptions/:transcriptionId/redesign` | `ai.ocr_redesign` |
| `uploadRoutes.ts` | `/uploads/:uploadId/transcribe` (alternate OCR endpoint) | `ai.ocr_redesign` |
| `communicationsRoutes.ts` | `/communications/ai`, `/communications/customers/:customerId/ai-insights`; rest (excl. consents/suppressions/webhooks) | `ai.intelligence`; `communications.messaging` |
| `whatsappDeliveryRoutes.ts` | authenticated `/whatsapp` (public `/whatsapp/shared/:token*` open) | `communications.messaging` |
| `notificationRoutes.ts` | `/notifications/rules`; `customers`, `deliveries`, `:id/{retry,cancel}` | `admin.enterprise_ops`; `communications.messaging` |
| `customerRoutes.ts` | `/customers/crm`, `/:id/{center,timeline,school-summary,interactions,branches}` | `sales.crm` |
| `quoteRoutes.ts` | `/quotes/pipeline`, `approve`, `reject`, `resend`, `renew`, `duplicate`, `commercial` | `sales.crm` |
| `settingsRoutes.ts` | `/settings/customer-segments`; `/settings/price-lists`; `/settings/pricing-rules` | `sales.crm`; `sales.catalogue`; `pricing.advanced` |
| `pricingRoutes.ts` | `/pricing/segments`, `/pricing/price-lists`; 10 advanced pricing paths | `sales.catalogue`; `pricing.advanced` |
| `purchasingRoutes.ts` | `/requisitions`, `/goods-receipts`, `/vendor-credits`, `POST /bill-payments/batch-run`; `/bills/:id/match`; `/procurement/replenishment` | `purchasing.extended`; `purchasing.three_way_match`; `inventory.auto_replenish` |
| `deliveryRoutes.ts` | `/delivery`; `/delivery/notes/:id/gps` | `sales.orders_pod`; `delivery.gps` |
| `syncRoutes.ts` | `/sync/snapshot`; `/sync/batch`, `/sync/ops` (duplicate `/sync` auth line removed) | `sales.orders_pod`; `delivery.gps` |
| `salesExchangeRoutes.ts` | `/sales-exchanges` | `sales.exchanges` |
| `salesRoutes.ts` | CRM/write-off/credit-memos/reminders; price-lists/pricing; sales-orders/work-orders/fulfillment; recurring-invoices; fx-revaluation; referral-eligibility; departments/consolidated; reseller-permits | `sales.crm`; `sales.catalogue`; `sales.orders_pod`; `sales.recurring_invoices`; `finance.fx_revalue`; `growth.referrals`; `bi.forecasting`; `finance.journal_approvals` |
| `smartOpsRoutes.ts` | `/pos/refunds`, `/pos/orders/:id/refund`, `/smart-ops/{overview,initialize-accounts,promotions,price-cards}`; `/smart-ops/marketing`; `/smart-ops/referrals` | `sales.catalogue`; `communications.messaging`; `growth.referrals` |
| `printingRoutes.ts` | job budget/materials/ops/finishing/qc/deliveries/profitability + `/inventory/valuation`; `/printing/contracts`, `/printing/exam-*` | `printing.profitability`; `printing.exams` |
| `productionOpsRoutes.ts` | `assign-machine`, `move-stage`; `planning`, `downtime`, `shifts`, `calendar-exceptions`, `jobs/:id/planning` | `printing.profitability`; `printing.scheduling` |
| `documentQrRoutes.ts` | `POST /documents/qr/ensure`, `POST /documents/:kind/:id/qr`, `POST /documents/:kind/:id/qr/revoke` | `documents.qr` |
| `documentControlRoutes.ts` | all 4 document control routes | `sales.portal_esign` |
| `customerAgreementRoutes.ts` | `/customer-contracts/sig`, `/customer-contracts/recovery`, `/school-locations`; remaining `/customer-contracts`; public `/public/contracts/sign/:token*` (DB-resolved via `customer_agreement_signing_links`) | `printing.exams`; `sales.portal_esign` |
| `portalAndCatalogueRoutes.ts` | `/public/catalogue`, `/public/companies/:companyId/catalogue`, `/public/enquiries`, `/catalogue/admin`, `/enquiries`; `/portal/auth/login`, `requirePortalAuth`, `/portal/admin` | `sales.catalogue`; `sales.portal_esign` |
| `adminRoutes.ts` | `POST /admin/integrations/:id/rotate-secret` | `admin.enterprise_ops` |
| `migrationRoutes.ts` | `/migrations/slowbooks` | `admin.enterprise_ops` |
| `subscriptionRoutes.ts` | Uses `requirePlatformAdmin` / `requireBillingAuthority` (platform authority separated) | Platform / Billing RBAC |

### Background Scheduler

`src/server/scheduler.ts` (`runTenantTick`) calls `syncSubscriptionLifecycleStatus(tx, companyId, now)` and gates paid background jobs (`runDueReportSchedules`, `runDueRecurringInvoices`, `detectAnomalies`, `runPredictiveChecks`, `runEnterpriseMonitoringSweep`, `runDueAutomationsForCompany`, `processDueNotificationsForCompany`, `processDueCommunicationsForCompany`, `runContractRecoveryTickForCompany`, `runPhase2FollowUpSweep`) with `ent.isWritable && hasEntitlement(...)`, while keeping universal overdue AR sync (`syncOverdueInvoices`), stale device handoff hygiene, and system/billing email delivery active.

### Bugs Caught & Fixed During Testing

1. **Duplicate middleware in `syncRoutes.ts`**: Removed duplicate `router.use('/sync', requireAuth, csrfProtection, rejectCrossCompanyParams)` after `/sync/ping`.
2. **Table name mismatch in `customerAgreementRoutes.ts`**: Public contract signing guard queried `contract_signing_links` instead of the real schema table `customer_agreement_signing_links` (fixed and verified by integration test).
3. **Inconsistent error property name**: Standardized inline public/portal guards to emit `feature` instead of `featureKey` to match `entitlements.ts`.

## 4. Universal Platform Integrity Services (Deliberately Excluded)

The following 10 route files and core integrity endpoints remain ungated across all subscription tiers:

- `authRoutes.ts`, `twoFactorRoutes.ts`, `userRoutes.ts`, `companyRoutes.ts` (auth, 2FA, password recovery, RBAC, 1-company-per-subscription)
- `backupRoutes.ts`, `GET /api/admin/health`, `GET /api/admin/audit/verify`, `GET /api/admin/backup/status`, `GET /api/admin/migrations/status`
- `documentsRoutes.ts` (storage quota checked on upload), `excelMasterDataRoutes.ts` (essential data exports), `taxRoutes.ts` (core tax codes & summary), `navigationRoutes.ts`
- GL & financial statements (`accounts`, `journals`, `trial-balance`, `profit-and-loss`, `balance-sheet`, `cash-flow`, `reports/inventory-valuation`)
- `GET /api/customer-advances/reconciliation`, `GET /api/communications/consents`, `GET /api/communications/suppressions`
- `GET /api/ai/config`, `GET /api/ai/audit`, `GET /api/ai/attempts/unresolved`, `GET/PUT /api/ai/budget`, `POST /api/ai/retention/purge`
- `GET /api/sync/ping`, `GET /api/public/contracts/verify`, `GET /api/qr-verify/:token*`, `GET /api/public/catalogue/health`
- Core Silver POS checkout/shifts/reports/suspended/scan, core invoicing/customers/payments/estimates/statements.

## 5. Verification Results

Commands executed and outcomes:

| Check | Command | Result |
| --- | --- | --- |
| Phase 2B-2 enforcement suite (new) | `npx tsx tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` | **11 / 11 PASSED** |
| Phase 2B-1 payment integrity suite | `npx tsx tests/subscriptions/phase2b1-payment-integrity.test.ts` | **11 / 11 PASSED** |
| Subscription Phase 1 suite | `npx tsx tests/subscriptions/subscription-phase1.test.ts` | **13 / 13 PASSED** |
| Security / RBAC / multi-tenant isolation | `npx tsx tests/security/auth-isolation.test.ts` | **6 / 6 PASSED** |
| Financial integrity remediation | `npx tsx tests/accounting/financial-integrity-remediation.test.ts` | **8 / 8 PASSED** |
| Type check (`lint_applet`) | `tsc --noEmit` | **PASSED (0 errors)** |
| Production build (`compile_applet`) | `npm run build` | **PASSED** |

New test coverage in `tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` verifies:
1. Silver denied on 35 Gold-only routes (even as Company Administrator).
2. Silver and Gold denied on 44 Diamond-only routes (including alternate endpoints `/api/payroll/runs`, `/api/uploads/1/transcribe`, `/api/settings/pricing-rules`, `/api/inventory/valuation`, `/api/customer-intelligence/dashboard`).
3. Gold allowed on Gold APIs; Diamond allowed on Gold & Diamond APIs.
4. Public catalogue, enquiries, portal login, and public contract signing enforce the owning company's entitlement while `/api/public/contracts/verify` and `/api/qr-verify/:token` remain open.
5. Universal platform integrity endpoints remain accessible on Silver.
6. Premium add-on (`delivery.gps`) grants only its defined entitlement and nothing else.
7. Forged `companyId` query/header parameters cannot bypass entitlement; Company Admin receives `PLATFORM_ADMIN_REQUIRED` on `/api/platform/companies`; Platform Super Admin on a Silver company does not bypass that company's entitlements.
8. `test_demo` exemption applies solely via DB `account_classification = 'test_demo'`.
9. Trial switch does not reset trial clock; upgrade takes effect immediately; 7-day grace remains writable; post-grace expired is read-only (`SUBSCRIPTION_READ_ONLY` on mutations, GET allowed); due scheduled downgrade revokes entitlement immediately and persists `SUBSCRIPTION_DOWNGRADE_APPLIED`.
10. DB CHECK constraint blocks corrupted status, app-layer malformed status and missing subscription row fail closed (`UNIVERSAL_FEATURES` only, `isWritable = false`), and simulated DB error returns `500 ENTITLEMENT_CHECK_FAILED` without calling `next()`.
11. Scheduler skips paid background jobs for Silver while running universal overdue AR sync.

## 6. Known Limitations & Package Matrix Ambiguities

1. **No separate entitlement keys in migration `0163`** (conservative fail-closed mapping applied):
   - `printing.contracts` shares Diamond `printing.exams`. (Matrix lines 108–109 describe Gold having "limited" basic exam orders / standard retainer contracts, while `0163` puts `printing.exams` in Diamond only.)
   - Matrix line 59 describes Silver having "limited" Customer Advances, while `0163` places `customer_advances.core` in Gold only — Silver is denied `customer_advances.core` while `GET /customer-advances/reconciliation` remains universal.
   - `customers.departments` and `customers.consolidated*` map to Diamond `bi.forecasting`; `reseller-permits` maps to Diamond `finance.journal_approvals`.
   - `tax.filing_periods` / `tax.account-mappings` map to Gold `finance.budgets`.
   - Inventory variants / damage / scrap / transfers / stock-counts map to Gold `purchasing.extended`.
   - `documentControlRoutes` maps to Diamond `sales.portal_esign`.
   - `notifications/rules` maps to Diamond `admin.enterprise_ops`.
2. **Pre-existing CI baseline & Postgres concurrency test:** Per `docs/subscriptions/phase2b1-6-ci-baseline-comparison.md`, the full repository suite (`npm test`) had 19 pre-existing failures out of 164 test files prior to this task; the full suite was not re-run and is not claimed green. `phase2b1-payment-concurrency.pg.test.ts` requires an external `TEST_POSTGRES_URL`, which is not provisioned in this container.
3. **Missing `.git` metadata:** Turn 1 clone migration removed nested `.git`, so exact diff/commit SHA against `main` could not be verified locally via `git`.

## 7. Verdict

**`PASS WITH LIMITATIONS`** — Server-side entitlement enforcement is implemented across all identified Gold and Diamond endpoints (including alternates, public/portal routes, and scheduler jobs) with fail-closed behavior and full passing verification across the new Phase 2B-2 suite, Phase 2B-1, Phase 1, security isolation, financial integrity, TypeScript type checking, and production build. Limitations reflect the un-migrated matrix ambiguities noted above, lack of local `.git` history, and absence of external Postgres / full-suite re-execution against the documented 19-failure baseline.
