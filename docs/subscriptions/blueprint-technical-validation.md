# Prime ERP — Subscription Product Blueprint Technical Validation

**Date:** 2026-12-24  
**Scope:** Read-only source-code technical validation of the approved Silver, Gold & Diamond Subscription Product Blueprint prior to Phase 1 implementation.  
**Status:** Ready for Phase 1 implementation once the highlighted architectural decisions and commercial numbers in Section 7 are locked.  
**Code Changes Made:** None (strictly validation-only).

---

## 1. Executive Validation Verdict

The blueprint's commercial model (**one business, one company, one subscription**, MWK/`K`, monthly & annual at `10x`, manual verification, 14-day Gold trial, 7-day grace period then read-only, separate Business Owner & Billing Admin authority, Universal `G4` protections) is **architecturally compatible** with Prime ERP, **but requires 7 foundational schema/security additions** before any tier can be safely enforced:

| Area | Current Codebase Reality | Validation Status |
|---|---|---|
| **Currency & locale** | `companies.base_currency` defaults to `MWK`, `currency_symbol` defaults to `K` (`0094_malawi_kwacha_default_currency.up.sql`, `companyRoutes.ts:210`). | **Verified OK** |
| **Existing `subscriptions` / `subscription_plans` schema** | Exists (`0043_system_admin.up.sql`) with RLS on `subscriptions`, `price NUMERIC(12,2)`, `features JSONB`, `max_users INTEGER DEFAULT 5`. Missing `UNIQUE (company_id)` constraint, trial/grace/read-only statuses, billing interval, currency, and quote-only flag. | **Schema extension required** |
| **Platform Super Administrator** | **Does not exist.** Zero occurrences of `super_admin` or `platform_admin` in `src/` or `db/migrations/`. Current `Administrator` role is strictly company-scoped (`permissions.ts`). | **Blocker — must build** |
| **Business Owner & Billing Admin delegation** | **Does not exist.** `companies` has no `owner_user_id` column (only `price_lists.owner_user_id` exists from `0141`). No subscription-specific permissions exist separate from ERP `admin:*` / `users:*`. | **Blocker — must build** |
| **One company per subscription rule** | **Currently violated.** Any company `Administrator` holds `companies:create` and `POST /api/companies` (`companyRoutes.ts:201`) creates unlimited isolated companies with no subscription or trial check. | **Blocker — must guard** |
| **Transactional seat limits (`max_users`)** | **Not enforced.** Neither `POST /api/invitations`, `POST /api/invitations/accept`, nor `PATCH /api/users/:userId/membership` reactivation (`userRoutes.ts`) checks `max_users` or locks memberships `FOR UPDATE`. | **Blocker — must build** |
| **Global read-only enforcement & scheduler guards** | `app.ts` mounts 20+ routers that each instantiate `createAuthMiddleware(db)` (`requireAuth`) rather than a single global guard. `scheduler.ts` runs anomaly, predictive, AI automation, recurring invoice, and SIG recovery jobs unconditionally for every active company. | **Blocker — must build** |

---

## 2. Verification of Blueprint Capability Claims (Source-Code Evidence)

### 2.1 Prime Intelligence & Document Intelligence (Diamond)
Verified directly against source files:

- **Specialist agents:** **9 verified core specialist agents** in `src/server/services/aiSpecialistAgents.ts` (`business_intelligence`, `printing_estimating`, `production_planning`, `inventory_intelligence`, `procurement`, `financial_control`, `sales_customer_intelligence`, `document_processing`, `management_reporting`) plus **4 cross-domain debate personas** (`reorder_vs_cash`, `growth_vs_margin`, `demand_vs_ar_risk`, `schedule_vs_supplier_risk`). Blueprint claim ("nine specialist agents") is **verified accurate**.
- **AI tools:** **11 verified tools** in `src/server/services/aiToolRegistry.ts` (MoM Financial Comparison, Overdue AR Analysis, Cashbook vs GL Check, Unusual Transactions & Duplicates, Job Profitability & Variance, Press Capacity/Bottlenecks/Deadlines, 30-Day Material Plan, Supplier Price Trends & Performance, Top Customers & Commercial Activity, Predictive Statistical Forecasts, Document Intelligence Status). Blueprint claim ("eleven AI tools") is **verified accurate**.
- **Human-in-the-loop workflows:** **3 verified workflows** in `src/server/services/aiWorkflowEngine.ts` (`prepare_exam_production`, `investigate_financial_anomalies`, `review_overdue_customers`). Blueprint claim ("three HITL workflows") is **verified accurate**.
- **AI automations:** **8 verified catalog entries** in `src/server/services/aiAutomationService.ts` (`daily_briefing`, `weekly_production_report`, `overdue_ar_monitor`, `inventory_shortage_alert`, `supplier_price_monitor`, `production_deadline_monitor`, `monthly_financial_analysis`, `unusual_txn_monitor`). Blueprint claim ("eight automations") is **verified accurate**.
- **AI Vision / OCR provider constraint:** `src/server/services/ocrEligibility.ts` **fails closed** on non-allowlisted models and **rejects OpenRouter**. Only explicit verified vision models under `openai`, `gemini`, and `anthropic` are permitted (`gpt-4o`, `gpt-4o-mini`, `gpt-4.1`, `gemini-2.0-flash`, `gemini-2.5-flash`, `gemini-2.5-pro`, `gemini-4-carbon`, Claude 3.5/3.7/4/4.5). Commercial OCR quotas must account for this exact allowlist and the existing `ai_usage_attempts` reservation ledger (`0085_ai_usage_accounting.up.sql`).

### 2.2 Customer Advances Gold vs Diamond Split
Verified in `src/server/routes/customerAdvanceRoutes.ts` and `src/server/permissions.ts`:
- Core & Gold operations (`customer_advances:view`, `create`, `allocate`, `reverse_allocations`, `reconcile`, `view_audit`) are cleanly separated at the HTTP route level from Diamond SoD & reporting endpoints (`request_transfers`, `approve_transfers`, `request_refunds`, `approve_refunds`, `disburse_refunds`, `view_reports`).
- **Result:** The blueprint's split (Gold: receipts, allocations, reversals, reallocations; Diamond: SoD transfers, refunds, and all 10 reports) can be enforced cleanly with **zero route refactoring**, while GL `2320` reconciliation integrity stays universal across tiers.

### 2.3 Universal Platform Services (`G4`)
- Double-entry GL, balance triggers, RLS tenant isolation (`FORCE ROW LEVEL SECURITY` + `app_rls_allowed(company_id)`), append-only `audit_log` + hash chain (`0006`), append-only `customer_advance_audit_events` (`0162`), `ai_usage_attempts` token ledger (`0085`), safe CSV export, and backup/test-restore diagnostics already exist and will not be touched by entitlement gating.

---

## 3. Commercial Allowance Enforcement Audit

Every allowance listed in Section 3 & Section 16 was checked against actual database tables:

| Allowance | Backing Table & Column | Current Enforcement | Technical Gap / Action Needed |
|---|---|---|---|
| **One company per subscription** | `companies` (`0001`), `subscriptions` (`0043`) | None | `subscriptions` lacks `UNIQUE (company_id)`. `POST /api/companies` allows unlimited company creation. Must bind each company to its own subscription row and gate `POST /api/companies` (either require a separate pending subscription flow or block additional company creation until licensed). |
| **User seats** (3 Silver, 10 Gold, TBD Diamond) | `company_memberships` (`0001`), `user_invitations` (`0008`) | None | Must lock the company's subscription row (`FOR UPDATE`) and count `active non-revoked non-expired memberships + pending unexpired invitations` inside: (1) `POST /api/invitations`, (2) `POST /api/invitations/accept` (guard against races), and (3) `PATCH /api/users/:userId/membership` when reactivating (`isActive: true`). Deactivated members release seats immediately while preserving history. |
| **Presses** (3 Silver, 15 Gold) | `printing_machines` (`0007`, `status IN ('active','maintenance','offline','retired')`) | None | Enforce count of non-`retired` rows on create/reactivate. Decide whether non-press finishing gear (`guillotine`, `stitcher`, `binder`, `laminator`) counts toward the press limit or only `digital_press`/`offset_press`/`photocopier`. |
| **Tills** (1 Silver) | **Missing `pos_registers`/`tills` table.** Only `pos_shifts` (`0033`) exists (`status IN ('open','closed')`). | None | **Product decision required:** Either define "1 till" as **1 concurrent open `pos_shifts` row** (zero schema churn), or add a new `pos_registers` master table in Phase 1/2. |
| **Vehicles** (5 Gold) | `vehicles` (`0038`, `status IN ('active','maintenance','retired')`) | None | Enforce count of non-`retired` rows on create/reactivate. |
| **Warehouses** (3 Gold) | `warehouses` (`0101`, `is_active BOOLEAN`) | None | Enforce count of `is_active = TRUE` rows on create/reactivate. |
| **Document storage** (2 GB Silver, TBD Gold/Diamond) | `stored_files.size_bytes` (`0006`, `BIGINT`) + `sales_exchange_attachments.size_bytes` (`0151`, `INTEGER`) | None | Sum **both** `stored_files.size_bytes` and `sales_exchange_attachments.size_bytes` (note: also check whether `file_blobs`/local files cover all uploads) before accepting new uploads. Never delete files on downgrade; block new uploads when over quota. |

---

## 4. Notable Edge Cases & Bugs Uncovered During Validation

1. **Existing-email invitation behavior (`userRoutes.ts:247-256`):** `POST /api/invitations/accept` rejects any email that already exists in `users` with `409 Conflict` (for password-overwrite safety). Confirm whether seat-based cross-company employees need a separate "link existing account" invite flow later — if so, seat enforcement must cover that path too.
2. **Self-registration & 14-day trial (`authRoutes.ts:272`):** `POST /api/auth/register` creates a new user + isolated company + session atomically inside `withSystemDb`. It currently creates **no subscription row**. Phase 1 must atomically assign the 14-day Gold trial (or record trial eligibility) inside that exact transaction, plus add normalized email/domain/business anti-abuse tracking.
3. **Billing UI placeholder (`SubscriptionManager.tsx:82`):** Renders `<ReleaseManager />` for both the `billing` and `releases` tabs. Must be replaced with real business subscription/usage UI in Phase 3 (with an internal summary shell possible in Phase 1/2).
4. **Settings registry drift & US tax labels:**
   - `settingsRegistry.ts` still marks `AI Budgets & Permissions` as `status: 'none'` even though `/api/ai/budget` and UI panels are live.
   - `complianceRoutes.ts` (`vendor-1099-summary`) and `PayrollView.tsx` (`941`/`W-2`) still carry US tax labels alongside Malawi `MWK`/`PAYE`/`MRA`/`P45`. Fix before public Gold packaging.
5. **Dual storage/upload tracking:** Upload quota calculation must include `sales_exchange_attachments.size_bytes` (`0151`) alongside `stored_files.size_bytes` (`0006`) so Diamond tenants cannot exceed storage caps through exchange attachments.
6. **Non-atomic read-only guard pitfall:** Because `app.ts` registers 20+ routers that each instantiate `createAuthMiddleware(db)`, putting the subscription status check **inside `requireAuth` itself** (with an explicit allowlist of safe mutating endpoints: `/api/auth/logout`, `/api/auth/switch-company`, `/api/subscriptions/*` payment evidence submission & upgrade/renewal/cancel requests, and `GET`/`HEAD`/`OPTIONS`) guarantees uniform read-only enforcement across every authenticated API with zero missed routers.
7. **Background scheduler bypass (`scheduler.ts`):** `runTenantTick` unconditionally runs `runDueReportSchedules`, `runDueRecurringInvoices`, `detectAnomalies`, `runPredictiveChecks`, `runDueAutomationsForCompany`, `runContractRecoveryTickForCompany`, and `runPhase2FollowUpSweep` for every active company. Expired/read-only accounts and lower-tier plans must be skipped per-task in `runTenantTick` (while keeping `syncOverdueInvoices`, core backups, and `recoverAllUnresolved` running for data/accounting integrity).
8. **Manual payment verification atomicity & idempotency:** Payment verification needs a dedicated unique constraint on `(payment_provider, normalized_reference)` (or `UNIQUE (LOWER(TRIM(payment_reference)))` for manual bank/mobile-money references), row locking `FOR UPDATE` on the payment submission row, explicit transition checks (`pending_verification` → `approved` | `rejected`), mandatory `rejection_reason`, and an append-only `subscription_audit_events` trigger blocking `UPDATE`/`DELETE` (matching the proven `customer_advance_audit_events` pattern from migration `0162`).
9. **Proration & arithmetic:** Store all subscription prices, prorated credits, add-on fees, and payments as `NUMERIC(14,2)` in `MWK` (zero floating-point columns, matching repo convention). Lock the exact rounding rule (`HALF_UP` to 2 decimals or whole Kwacha `K`) and annual-to-monthly daily proration denominator (actual days in period vs 365/30) before implementing Phase 2.

---

## 5. Acceptance Criteria Feasibility Matrix (Blueprint Section 15)

| # | Criterion | Enforceable With Proposed Architecture? | Primary Enforcement Point |
|---|---|---|---|
| 1 | Silver cannot access Gold APIs directly | Yes | Server `requireEntitlement()` middleware on Gold routes/tabs |
| 2 | Gold cannot run Diamond background jobs or services | Yes | `scheduler.ts` `runTenantTick` plan guards + service-level entitlement checks |
| 3 | One subscription cannot license multiple companies | Yes | `UNIQUE (company_id)` on `subscriptions` + guard on `POST /api/companies` |
| 4 | Concurrent invites cannot exceed seats | Yes | `FOR UPDATE` lock on `subscriptions` row inside `POST /api/invitations`, `accept`, and membership reactivation |
| 5 | Uploaded receipt cannot auto-activate subscription | Yes | Separate `subscription_payment_submissions` table; activation strictly inside Super Admin approval transaction |
| 6 | Duplicate payment references blocked | Yes | Partial unique index on normalized `payment_reference` + idempotency key on approval |
| 7 | Upgrades calculate prorated amounts | Yes | Phase 2 `subscriptionBillingService.ts` using `NUMERIC(14,2)` remaining-period credit |
| 8 | Downgrades wait until renewal | Yes | `pending_plan_id` + `pending_change_effective_at` applied by renewal/scheduler tick |
| 9 | 7-day grace period then read-only | Yes | Derived server-side state from `current_period_end` + `grace_ends_at` (never trusting stale cron alone) |
| 10 | Read-only accounts cannot mutate business records | Yes | `requireAuth` global mutation block (except allowlisted auth/billing/export routes) |
| 11 | Posted accounting entries untouched | Yes | Subscription changes never touch `journal_entries`, `invoices`, or GL tables |
| 12 | No data deletion on downgrade/deactivation | Yes | Only status/seat flags change; historical rows remain readable/exportable |
| 13 | Trial switching does not reset clock | Yes | `trial_started_at` and `trial_ends_at` immutable after first insert; switching only updates `trial_preview_plan_id` |
| 14 | Add-ons cannot bypass package dependencies | Yes | Add-on catalogue enforces `compatible_tiers` + `required_entitlements` server-side |
| 15 | Privileged actions auditable | Yes | Append-only `subscription_audit_events` with DB tamper-prevention trigger (`0162` pattern) |
| 16 | Data export & retention safeguards | Yes | `GET` export routes remain allowed in read-only mode; retention duration kept configurable (no hard-coded legal period) |

---

## 6. Recommended Phase 1 Architecture (Next Migration: `0163+`)

1. **Database migration (`0163_subscription_foundation.up.sql` / `.down.sql`):**
   - Extend `subscription_plans` with `slug`, `display_name`, `description`, `currency` (`'MWK'`), `monthly_price`, `annual_price`, `is_quote_only`, `is_public`, `sort_order`, `allowances JSONB` (presses, tills, vehicles, warehouses, storage_bytes, ai_quota, ocr_quota), `features JSONB` (entitlement keys), keeping `max_users` and `price` backwards-compatible.
   - Extend `subscriptions` with `UNIQUE (company_id)`, `owner_user_id`, `status` expanded to `('trial', 'active', 'grace', 'read_only', 'suspended', 'cancelled', 'pending_payment')`, `billing_cycle` (`'monthly' | 'annual' | 'custom'`), `trial_started_at`, `trial_ends_at`, `trial_preview_plan_id`, `current_period_start`, `current_period_end`, `grace_ends_at`, `cancel_at_period_end`, `pending_plan_id`, `pending_change_effective_at`.
   - New tables (RLS-isolated where company-scoped; system-scoped for platform admin):
     - `platform_admins` (separate from company RBAC `Administrator`!)
     - `company_billing_admins` (delegated Business Owner permissions separate from ERP roles)
     - `subscription_entitlements` (canonical registry of feature keys + dependencies + `is_universal`)
     - `subscription_invoices` (`NUMERIC(14,2)`, `MWK`, `status`, period, invoice type: `new | renewal | upgrade_proration | addon`)
     - `subscription_payment_submissions` (manual reference, evidence `stored_file_id`, unique normalized reference, `pending_verification | approved | rejected`, verifier, `rejection_reason`, `verified_at`)
     - `subscription_audit_events` (append-only, hash-linked or tamper-trigger protected like `0162`)
2. **Server-side enforcement modules:**
   - `src/server/services/subscriptionService.ts` — entitlement resolver (cached with short TTL + invalidation on plan/status update), derived grace/read-only state calculation, seat-count locking helper, allowance counters, manual payment submission & Super Admin verification transactions.
   - `src/server/middleware/entitlements.ts` — `requireEntitlement(key)`, `requireWritableSubscription()`, `requirePlatformAdmin()`, `requireSubscriptionOwner()`, `requireBillingAdmin()`.
   - Hook `requireWritableSubscription()` into `createAuthMiddleware`'s `requireAuth` (with explicit allowlist) and hook seat/company/scheduler guards into `userRoutes.ts`, `companyRoutes.ts`, `authRoutes.ts`, and `scheduler.ts`.
3. **Seed data:** Seed `silver`, `gold`, and `diamond` plans with verified feature flags (`G1`/`G2`/`G3`/`G4`), keeping unfinalized prices/Diamond quotas clearly flagged as `0`/unconfigured/quote-only until approved.

---

## 7. Remaining Decisions Needed From Product Before Coding Phase 1

These items cannot be guessed from source code and must be confirmed:

1. **Silver & Gold exact MWK prices** (monthly; annual automatically `= 10 × monthly`) — or seed as configurable placeholders while building Phase 1.
2. **Definition of "1 till" in Silver:** Enforce as **1 concurrent open `pos_shifts` session** (recommended — matches existing schema) or introduce a new `pos_registers` master table?
3. **Definition of "press limit" (3 Silver, 15 Gold):** Count all non-retired `printing_machines` rows, or only print-output machines (`digital_press`, `offset_press`, `photocopier`) excluding finishing (`guillotine`, `stitcher`, `binder`, `laminator`)?
4. **AI provider commercial model for Diamond & add-ons:** Tenant BYO-key (existing `ai_config`) vs platform-managed API keys billed against `ai_usage_attempts` quotas?
5. **Initial Super Administrator bootstrap:** Which existing user email / env-configured bootstrap variable gets the first `platform_admins` record?
6. **Existing companies migration policy:** Should pre-existing companies in the database be grandfathered onto **Gold active** or **Diamond active** during Phase 1 rollout so existing workflows are never interrupted?
7. **Final Diamond limits & add-on catalogue:** Seats, storage GB, presses/vehicles/warehouses, AI/OCR allowances, and legal retention window (keep configurable in Phase 1).
