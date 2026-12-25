-- Migration 0163: Subscription Product Foundation (Phase 1A)
--
-- Implements:
--   1. Platform-controlled company classification ('test_demo' | 'production')
--      Existing companies are classified as 'test_demo' (data & functionality preserved;
--      never grandfathered as paid subscribers; immutable by ordinary company Admins).
--   2. Extended subscription_plans (preserving legacy price & max_users columns)
--   3. Extended subscriptions (UNIQUE company_id, lifecycle states, owner_user_id,
--      trial/period/grace/pending-change columns)
--   4. platform_admins (separate from company-scoped Administrator role)
--   5. company_billing_admins (explicitly delegated billing authority)
--   6. subscription_entitlements (canonical catalogue incl. universal G4 services)
--   7. subscription_addons & company_subscription_addons (explicit add-ons w/ deps)
--   8. subscription_invoices (NUMERIC(14,2) MWK)
--   9. subscription_payment_submissions (normalized unique reference, Super Admin verification)
--  10. subscription_audit_events (append-only via trg_append_only_guard())
--  11. trial_claims (anti-abuse tracking for 14-day production trials)
--  12. ai_usage_attempts.funding_source ('prime_managed' | 'byok') & period guard
--  13. Seed configurable Silver, Gold, Diamond plans (prices = 0 placeholders;
--      Diamond limits configurable, never assumed unlimited).

-- ─── 1. Platform-controlled company classification ───────────────────────────
ALTER TABLE companies
  ADD COLUMN IF NOT EXISTS account_classification VARCHAR(20) NOT NULL DEFAULT 'production'
    CHECK (account_classification IN ('test_demo', 'production')),
  ADD COLUMN IF NOT EXISTS classification_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS classification_updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS classification_reason TEXT;

-- Mark ALL pre-existing companies as testing/demo companies.
UPDATE companies
   SET account_classification = 'test_demo',
       classification_updated_at = COALESCE(classification_updated_at, NOW()),
       classification_reason = COALESCE(
         classification_reason,
         'Initial Phase 1 migration: pre-existing companies confirmed as testing/demo.'
       )
 WHERE account_classification = 'production';

CREATE OR REPLACE FUNCTION trg_companies_classification_guard()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.account_classification = 'test_demo'
       AND COALESCE(current_setting('app.platform_admin_op', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Only platform Super Administrators may create test_demo companies'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.account_classification IS DISTINCT FROM OLD.account_classification THEN
    IF COALESCE(current_setting('app.platform_admin_op', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Only platform Super Administrators may change company account_classification'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_companies_classification_guard ON companies;
CREATE TRIGGER trg_companies_classification_guard
  BEFORE INSERT OR UPDATE ON companies
  FOR EACH ROW EXECUTE FUNCTION trg_companies_classification_guard();

-- ─── 2. Extend subscription_plans (preserve price & max_users) ───────────────
ALTER TABLE subscription_plans
  ADD COLUMN IF NOT EXISTS slug          VARCHAR(40),
  ADD COLUMN IF NOT EXISTS display_name  VARCHAR(120),
  ADD COLUMN IF NOT EXISTS description   TEXT,
  ADD COLUMN IF NOT EXISTS currency      VARCHAR(3) NOT NULL DEFAULT 'MWK',
  ADD COLUMN IF NOT EXISTS monthly_price NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (monthly_price >= 0),
  ADD COLUMN IF NOT EXISTS annual_price  NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (annual_price >= 0),
  ADD COLUMN IF NOT EXISTS is_quote_only BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_public     BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS sort_order    INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS allowances    JSONB NOT NULL DEFAULT '{}'::JSONB,
  ADD COLUMN IF NOT EXISTS updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW();

UPDATE subscription_plans
   SET slug = LOWER(REGEXP_REPLACE(name, '[^a-zA-Z0-9]+', '_', 'g')),
       display_name = COALESCE(display_name, name)
 WHERE slug IS NULL;

ALTER TABLE subscription_plans
  ALTER COLUMN slug SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_subscription_plans_slug'
  ) THEN
    ALTER TABLE subscription_plans ADD CONSTRAINT uq_subscription_plans_slug UNIQUE (slug);
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_subscription_plans_updated_at ON subscription_plans;
CREATE TRIGGER trg_subscription_plans_updated_at
  BEFORE UPDATE ON subscription_plans
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ─── 3. Extend subscriptions (one subscription per company) ──────────────────
ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS owner_user_id               BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS billing_cycle               VARCHAR(16) NOT NULL DEFAULT 'monthly',
  ADD COLUMN IF NOT EXISTS trial_started_at            TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS trial_ends_at               TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS trial_preview_plan_id       BIGINT REFERENCES subscription_plans(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS current_period_start        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS current_period_end          TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS grace_ends_at               TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancel_at_period_end        BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS cancelled_at                TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pending_plan_id             BIGINT REFERENCES subscription_plans(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS pending_billing_cycle       VARCHAR(16),
  ADD COLUMN IF NOT EXISTS pending_change_effective_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS extra_seats                 INTEGER NOT NULL DEFAULT 0 CHECK (extra_seats >= 0),
  ADD COLUMN IF NOT EXISTS custom_allowances           JSONB NOT NULL DEFAULT '{}'::JSONB;

-- Deduplicate any pre-existing duplicate rows per company before adding UNIQUE (company_id)
DELETE FROM subscriptions s
 USING subscriptions s2
 WHERE s.company_id = s2.company_id
   AND s.id < s2.id;

DO $$
DECLARE
  c_name TEXT;
BEGIN
  FOR c_name IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
     WHERE rel.relname = 'subscriptions'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE subscriptions DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE subscriptions
  ADD CONSTRAINT chk_subscriptions_status
    CHECK (status IN ('trial', 'active', 'grace', 'read_only', 'suspended', 'cancelled', 'pending_payment')),
  ADD CONSTRAINT chk_subscriptions_billing_cycle
    CHECK (billing_cycle IN ('monthly', 'annual', 'custom')),
  ADD CONSTRAINT chk_subscriptions_pending_billing_cycle
    CHECK (pending_billing_cycle IS NULL OR pending_billing_cycle IN ('monthly', 'annual', 'custom'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_subscriptions_company_single'
  ) THEN
    ALTER TABLE subscriptions ADD CONSTRAINT uq_subscriptions_company_single UNIQUE (company_id);
  END IF;
END $$;

-- ─── 4. Platform Super Administrators (strictly separate from company roles) ──
CREATE TABLE IF NOT EXISTS platform_admins (
  id             BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  user_id        BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
  email          TEXT NOT NULL,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  granted_via    VARCHAR(32) NOT NULL CHECK (granted_via IN ('env_bootstrap', 'platform_admin')),
  granted_by     BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  granted_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at     TIMESTAMPTZ,
  revoked_by     BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  revoke_reason  TEXT,
  notes          TEXT
);

CREATE INDEX IF NOT EXISTS ix_platform_admins_active
  ON platform_admins (user_id) WHERE is_active = TRUE;

-- ─── 5. Delegated Company Billing Administrators ─────────────────────────────
CREATE TABLE IF NOT EXISTS company_billing_admins (
  id           BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  company_id   BIGINT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  permissions  JSONB NOT NULL DEFAULT '["billing:view","billing:submit_payment","billing:request_change"]'::JSONB,
  granted_by   BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  granted_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at   TIMESTAMPTZ,
  revoked_by   BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT uq_company_billing_admins UNIQUE (company_id, user_id)
);

CREATE INDEX IF NOT EXISTS ix_company_billing_admins_company
  ON company_billing_admins (company_id, is_active);

ALTER TABLE company_billing_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_billing_admins FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_company_billing_admins_isolation ON company_billing_admins;
CREATE POLICY p_company_billing_admins_isolation ON company_billing_admins
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

-- ─── 6. Canonical Entitlement Catalogue ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS subscription_entitlements (
  key           VARCHAR(80) PRIMARY KEY,
  display_name  VARCHAR(160) NOT NULL,
  category      VARCHAR(40) NOT NULL,
  tier_group    VARCHAR(16) NOT NULL CHECK (tier_group IN ('universal', 'silver', 'gold', 'diamond')),
  is_universal  BOOLEAN NOT NULL DEFAULT FALSE,
  dependencies  JSONB NOT NULL DEFAULT '[]'::JSONB,
  description   TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 7. Explicit Add-ons Catalogue & Company Assignments ─────────────────────
CREATE TABLE IF NOT EXISTS subscription_addons (
  id                    BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  slug                  VARCHAR(64) NOT NULL UNIQUE,
  display_name          VARCHAR(140) NOT NULL,
  description           TEXT,
  addon_type            VARCHAR(32) NOT NULL CHECK (addon_type IN ('seats', 'storage', 'ai_allowance', 'ocr_allowance', 'module')),
  currency              VARCHAR(3) NOT NULL DEFAULT 'MWK',
  monthly_price         NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (monthly_price >= 0),
  annual_price          NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (annual_price >= 0),
  compatible_tiers      JSONB NOT NULL DEFAULT '["silver","gold","diamond"]'::JSONB,
  required_entitlements JSONB NOT NULL DEFAULT '[]'::JSONB,
  granted_entitlements  JSONB NOT NULL DEFAULT '[]'::JSONB,
  allowance_delta       JSONB NOT NULL DEFAULT '{}'::JSONB,
  is_recurring          BOOLEAN NOT NULL DEFAULT TRUE,
  is_active             BOOLEAN NOT NULL DEFAULT TRUE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_subscription_addons_updated_at ON subscription_addons;
CREATE TRIGGER trg_subscription_addons_updated_at
  BEFORE UPDATE ON subscription_addons
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS company_subscription_addons (
  id              BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  company_id      BIGINT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  subscription_id BIGINT NOT NULL,
  addon_id        BIGINT NOT NULL REFERENCES subscription_addons(id) ON DELETE RESTRICT,
  quantity        INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  status          VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'expired')),
  activated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at      TIMESTAMPTZ,
  cancelled_at    TIMESTAMPTZ,
  activated_by    BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_company_sub_addons_sub FOREIGN KEY (company_id, subscription_id)
    REFERENCES subscriptions (company_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS ix_company_sub_addons_lookup
  ON company_subscription_addons (company_id, status);

DROP TRIGGER IF EXISTS trg_company_sub_addons_updated_at ON company_subscription_addons;
CREATE TRIGGER trg_company_sub_addons_updated_at
  BEFORE UPDATE ON company_subscription_addons
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE company_subscription_addons ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_subscription_addons FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_company_sub_addons_isolation ON company_subscription_addons;
CREATE POLICY p_company_sub_addons_isolation ON company_subscription_addons
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

-- ─── 8. Subscription Invoices (NUMERIC(14,2) MWK) ────────────────────────────
CREATE TABLE IF NOT EXISTS subscription_invoices (
  id                    BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  company_id            BIGINT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  subscription_id       BIGINT NOT NULL,
  invoice_number        VARCHAR(48) NOT NULL UNIQUE,
  invoice_type          VARCHAR(24) NOT NULL CHECK (invoice_type IN ('new', 'renewal', 'upgrade_proration', 'addon', 'top_up')),
  plan_id               BIGINT REFERENCES subscription_plans(id) ON DELETE RESTRICT,
  billing_cycle         VARCHAR(16) NOT NULL CHECK (billing_cycle IN ('monthly', 'annual', 'custom')),
  currency              VARCHAR(3) NOT NULL DEFAULT 'MWK',
  subtotal              NUMERIC(14,2) NOT NULL CHECK (subtotal >= 0),
  proration_credit      NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (proration_credit >= 0),
  total_amount          NUMERIC(14,2) NOT NULL CHECK (total_amount >= 0),
  status                VARCHAR(24) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending_verification', 'paid', 'void', 'rejected')),
  period_start          TIMESTAMPTZ,
  period_end            TIMESTAMPTZ,
  due_at                TIMESTAMPTZ,
  paid_at               TIMESTAMPTZ,
  notes                 TEXT,
  metadata              JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_by            BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_sub_invoices_company_id UNIQUE (company_id, id),
  CONSTRAINT fk_sub_invoices_sub FOREIGN KEY (company_id, subscription_id)
    REFERENCES subscriptions (company_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS ix_sub_invoices_company_status
  ON subscription_invoices (company_id, status, created_at DESC);

DROP TRIGGER IF EXISTS trg_subscription_invoices_updated_at ON subscription_invoices;
CREATE TRIGGER trg_subscription_invoices_updated_at
  BEFORE UPDATE ON subscription_invoices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE subscription_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_invoices FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_subscription_invoices_isolation ON subscription_invoices;
CREATE POLICY p_subscription_invoices_isolation ON subscription_invoices
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

-- ─── 9. Manual Payment Submissions & Super Admin Verification ────────────────
CREATE TABLE IF NOT EXISTS subscription_payment_submissions (
  id                       BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  company_id               BIGINT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  subscription_id          BIGINT NOT NULL,
  invoice_id               BIGINT NOT NULL,
  payment_method           VARCHAR(40) NOT NULL,
  payment_reference        VARCHAR(120) NOT NULL,
  normalized_reference     VARCHAR(120) NOT NULL,
  amount_paid              NUMERIC(14,2) NOT NULL CHECK (amount_paid > 0),
  currency                 VARCHAR(3) NOT NULL DEFAULT 'MWK',
  paid_on                  DATE,
  evidence_stored_file_id  BIGINT,
  status                   VARCHAR(24) NOT NULL DEFAULT 'pending_verification'
                             CHECK (status IN ('pending_verification', 'approved', 'rejected')),
  submitted_by             BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verified_by              BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  verified_at              TIMESTAMPTZ,
  rejection_reason         TEXT,
  notes                    TEXT,
  CONSTRAINT fk_sub_pay_sub FOREIGN KEY (company_id, subscription_id)
    REFERENCES subscriptions (company_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_sub_pay_invoice FOREIGN KEY (company_id, invoice_id)
    REFERENCES subscription_invoices (company_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_sub_pay_file FOREIGN KEY (company_id, evidence_stored_file_id)
    REFERENCES stored_files (company_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_sub_pay_rejection_reason CHECK (
    status <> 'rejected' OR (rejection_reason IS NOT NULL AND LENGTH(TRIM(rejection_reason)) > 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_pay_normalized_ref
  ON subscription_payment_submissions (normalized_reference);

CREATE INDEX IF NOT EXISTS ix_sub_pay_status
  ON subscription_payment_submissions (status, submitted_at ASC);

CREATE INDEX IF NOT EXISTS ix_sub_pay_company
  ON subscription_payment_submissions (company_id, submitted_at DESC);

ALTER TABLE subscription_payment_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_payment_submissions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_sub_payment_submissions_isolation ON subscription_payment_submissions;
CREATE POLICY p_sub_payment_submissions_isolation ON subscription_payment_submissions
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

-- ─── 10. Append-Only Subscription & Platform Audit Events ────────────────────
CREATE TABLE IF NOT EXISTS subscription_audit_events (
  id             BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  company_id     BIGINT REFERENCES companies(id) ON DELETE RESTRICT,
  actor_user_id  BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  actor_username VARCHAR(120),
  actor_scope    VARCHAR(24) NOT NULL DEFAULT 'company'
                   CHECK (actor_scope IN ('platform_admin', 'owner', 'billing_admin', 'company', 'system')),
  event_type     VARCHAR(64) NOT NULL,
  entity_type    VARCHAR(48) NOT NULL,
  entity_id      BIGINT,
  previous_state JSONB,
  new_state      JSONB,
  reason         TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_sub_audit_company
  ON subscription_audit_events (company_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_sub_audit_type
  ON subscription_audit_events (event_type, created_at DESC);

DROP TRIGGER IF EXISTS trg_sub_audit_immutable ON subscription_audit_events;
CREATE TRIGGER trg_sub_audit_immutable
  BEFORE UPDATE OR DELETE ON subscription_audit_events
  FOR EACH ROW EXECUTE FUNCTION trg_append_only_guard();

ALTER TABLE subscription_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_audit_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_sub_audit_isolation ON subscription_audit_events;
CREATE POLICY p_sub_audit_isolation ON subscription_audit_events
  USING (company_id IS NOT NULL AND app_rls_allowed(company_id))
  WITH CHECK (company_id IS NOT NULL AND app_rls_allowed(company_id));

-- ─── 11. Trial Anti-Abuse Claims Registry (system-scoped) ───────────────────
CREATE TABLE IF NOT EXISTS trial_claims (
  id               BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  normalized_email TEXT NOT NULL UNIQUE,
  email_domain     TEXT,
  company_name_key TEXT,
  user_id          BIGINT REFERENCES users(id) ON DELETE SET NULL,
  company_id       BIGINT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  claimed_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  trial_ends_at    TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_trial_claims_company_name_key
  ON trial_claims (company_name_key) WHERE company_name_key IS NOT NULL;

-- ─── 12. Extend existing ai_usage_attempts ledger with funding_source ────────
ALTER TABLE ai_usage_attempts
  ADD COLUMN IF NOT EXISTS funding_source VARCHAR(20) NOT NULL DEFAULT 'byok'
    CHECK (funding_source IN ('prime_managed', 'byok'));

CREATE INDEX IF NOT EXISTS ix_ai_usage_attempts_funding_period
  ON ai_usage_attempts (company_id, funding_source, period, state);

-- ─── 13. Seed canonical entitlements & Silver / Gold / Diamond plans ─────────
INSERT INTO subscription_entitlements (key, display_name, category, tier_group, is_universal, dependencies, description)
VALUES
  ('core.gl_integrity', 'Double-Entry GL & Balance Controls', 'platform', 'universal', TRUE, '[]'::JSONB, 'Universal accounting integrity controls.'),
  ('core.rls_security', 'Tenant Isolation, Auth, CSRF & Rate Limits', 'platform', 'universal', TRUE, '[]'::JSONB, 'Universal database and API security.'),
  ('core.audit_trail', 'Append-Only Audit Logs & Chain Verification', 'platform', 'universal', TRUE, '[]'::JSONB, 'Universal tamper-proof audit trail.'),
  ('core.advances_reconciliation', 'GL 2320 Reconciliation Integrity', 'platform', 'universal', TRUE, '[]'::JSONB, 'Universal liability reconciliation.'),
  ('core.consent_suppression', 'Consent & Suppression Lists', 'platform', 'universal', TRUE, '[]'::JSONB, 'Universal messaging opt-out enforcement.'),
  ('core.ai_budget_audit', 'AI Token Budget & Usage Audit', 'platform', 'universal', TRUE, '[]'::JSONB, 'Universal AI spend safety and ledger.'),
  ('core.safe_exports', 'Safe CSV Export & Receipt Hashes', 'platform', 'universal', TRUE, '[]'::JSONB, 'Universal export sanitization and verification.'),
  ('core.backups_diagnostics', 'Backups, Recovery & Health Diagnostics', 'platform', 'universal', TRUE, '[]'::JSONB, 'Universal system health and backup safeguards.'),

  ('pos.core', 'POS & Essential Sales', 'sales', 'silver', FALSE, '[]'::JSONB, 'Point of sale and core sales orders.'),
  ('sales.core', 'Customers, Quotations & Invoices', 'sales', 'silver', FALSE, '[]'::JSONB, 'Customers, quotes, invoices, core receipts.'),
  ('purchasing.core', 'Suppliers, Purchase Orders & Bills', 'purchasing', 'silver', FALSE, '[]'::JSONB, 'Suppliers, POs, bills, expenses.'),
  ('printing.core', 'Basic Job Tracking, Quick Print & Calculators', 'printing', 'silver', FALSE, '[]'::JSONB, 'Basic jobs, quick print, paper & toner calculators.'),
  ('inventory.core', 'Core Four-Type Inventory', 'inventory', 'silver', FALSE, '[]'::JSONB, 'Standard inventory management.'),
  ('finance.core', 'COA, GL, Banking, Reconciliation & VAT', 'finance', 'silver', FALSE, '[]'::JSONB, 'Core ledger, banking, VAT, essential financial statements.'),
  ('reports.core', 'Core Business Reports & Excel Import/Export', 'reports', 'silver', FALSE, '[]'::JSONB, 'Core reporting and Excel master data.'),
  ('documents.vault', 'Document Vault', 'documents', 'silver', FALSE, '[]'::JSONB, 'Private company document storage.'),

  ('printing.profitability', 'Job Profitability, Variance, QC & Routing', 'printing', 'gold', FALSE, '["printing.core"]'::JSONB, 'Estimate-vs-actual variance, QC, routing.'),
  ('sales.crm', 'CRM & Advanced Customer Management', 'sales', 'gold', FALSE, '["sales.core"]'::JSONB, 'CRM pipeline, branches, credit controls.'),
  ('sales.orders_pod', 'Sales Orders & Proof of Delivery', 'sales', 'gold', FALSE, '["sales.core"]'::JSONB, 'Fulfilment orders and POD.'),
  ('sales.recurring_invoices', 'Recurring Invoices', 'sales', 'gold', FALSE, '["sales.core","finance.core"]'::JSONB, 'Automated recurring billing schedules.'),
  ('customer_advances.core', 'Customer Advances (Receipts, Allocations, Reversals)', 'finance', 'gold', FALSE, '["sales.core","finance.core"]'::JSONB, 'Customer advances receipts, allocations, reversals, reallocations.'),
  ('purchasing.extended', 'PR, GRN & Vendor Credits', 'purchasing', 'gold', FALSE, '["purchasing.core"]'::JSONB, 'Purchase requisitions, GRNs, vendor credits.'),
  ('finance.expense_claims', 'Expense Claims & Fixed Assets', 'finance', 'gold', FALSE, '["finance.core"]'::JSONB, 'Employee claims and fixed asset depreciation.'),
  ('finance.budgets', 'Budgets & Controls', 'finance', 'gold', FALSE, '["finance.core"]'::JSONB, 'Operating budgets and variance.'),
  ('payroll.malawi', 'Malawi Payroll, PAYE & Leave', 'hr', 'gold', FALSE, '["finance.core"]'::JSONB, 'Malawi payroll runs, PAYE, leave tracking.'),
  ('banking.rules', 'Bank Imports & Transaction Rules', 'finance', 'gold', FALSE, '["finance.core"]'::JSONB, 'Statement imports and auto-categorisation rules.'),
  ('communications.messaging', 'WhatsApp, SMS & Marketing Campaigns', 'growth', 'gold', FALSE, '["core.consent_suppression"]'::JSONB, 'Outbound messaging where configured.'),
  ('sales.catalogue', 'Price Cards, Promo Codes & Public Catalogue', 'growth', 'gold', FALSE, '["sales.core"]'::JSONB, 'Public catalogue, enquiry desk, promo codes.'),
  ('documents.qr', 'QR Document Verification', 'documents', 'gold', FALSE, '["documents.vault"]'::JSONB, 'Public QR verification engine.'),
  ('bi.core', 'BI Overview, Trends & KPIs', 'bi', 'gold', FALSE, '["finance.core"]'::JSONB, 'Operational KPIs and trend dashboards.'),
  ('exports.iif', 'QuickBooks IIF Export', 'reports', 'gold', FALSE, '["finance.core"]'::JSONB, 'QuickBooks IIF accounting export.'),

  ('ai.intelligence', 'Prime Intelligence (Agents, Tools & Workflows)', 'ai', 'diamond', FALSE, '["core.ai_budget_audit"]'::JSONB, '9 specialists, 11 tools, 3 HITL workflows.'),
  ('ai.automations', 'AI Automations & Predictive Checks', 'ai', 'diamond', FALSE, '["ai.intelligence"]'::JSONB, '8 recurring/event AI automations & predictive checks.'),
  ('ai.ocr_redesign', 'AI Vision/OCR & Exam Paper Redesign', 'ai', 'diamond', FALSE, '["core.ai_budget_audit"]'::JSONB, 'Allowlisted vision OCR & AI exam redesign.'),
  ('printing.scheduling', 'Finite-Capacity Scheduling & Bottlenecks', 'printing', 'diamond', FALSE, '["printing.core"]'::JSONB, 'Auto-scheduler, shift calendars, bottlenecks.'),
  ('printing.exams', 'Advanced Examination & Retainer Contracts', 'printing', 'diamond', FALSE, '["printing.core","customer_advances.core"]'::JSONB, 'Exam batches, retainer contracts, SIG recovery.'),
  ('customer_advances.enterprise', 'Customer Advances SoD Transfers & Refunds', 'finance', 'diamond', FALSE, '["customer_advances.core"]'::JSONB, 'Maker-checker transfers and refunds.'),
  ('customer_advances.reports', 'Advanced Customer Advances Reporting (10 Reports)', 'reports', 'diamond', FALSE, '["customer_advances.core"]'::JSONB, 'Full 10-report GL 2320 suite.'),
  ('purchasing.three_way_match', 'Three-Way Procurement Matching', 'purchasing', 'diamond', FALSE, '["purchasing.extended"]'::JSONB, 'PO vs GRN vs bill matching.'),
  ('inventory.auto_replenish', 'Automated Inventory Replenishment', 'inventory', 'diamond', FALSE, '["inventory.core","purchasing.core"]'::JSONB, '30-day demand-driven reorder suggestions.'),
  ('inventory.landed_cost', 'FIFO Landed-Cost & Lot Overrides', 'inventory', 'diamond', FALSE, '["inventory.core"]'::JSONB, 'FIFO landed-cost adjustments and lot overrides.'),
  ('sales.exchanges', 'Sales Exchanges & Defect Replacements', 'sales', 'diamond', FALSE, '["sales.core","inventory.core"]'::JSONB, 'Full return-inspect-reprint-redeliver workflow.'),
  ('sales.portal_esign', 'Customer Portal & OTP E-Signatures', 'growth', 'diamond', FALSE, '["sales.catalogue"]'::JSONB, 'Portal accounts and OTP electronic signing.'),
  ('pricing.advanced', 'Pricing Simulator, Discount Caps & Approvals', 'sales', 'diamond', FALSE, '["sales.core"]'::JSONB, 'Tiered pricing simulator and discount governance.'),
  ('growth.referrals', 'Referral & Fraud Controls', 'growth', 'diamond', FALSE, '["sales.core"]'::JSONB, 'Referral programs and fraud review.'),
  ('finance.transport_reserve', 'Transport Reserve', 'finance', 'diamond', FALSE, '["finance.core"]'::JSONB, 'Transport reserve fund controls.'),
  ('finance.fx_revalue', 'Foreign Exchange Revaluation', 'finance', 'diamond', FALSE, '["finance.core"]'::JSONB, 'Multi-currency FX revaluation.'),
  ('finance.journal_approvals', 'Journal Approvals & Financial Checklists', 'finance', 'diamond', FALSE, '["finance.core"]'::JSONB, 'Maker-checker journal approvals and close checklists.'),
  ('bi.forecasting', 'BI Forecasting & Scheduled Reports', 'bi', 'diamond', FALSE, '["bi.core"]'::JSONB, 'Advanced BI forecasts and scheduled report snapshots.'),
  ('admin.enterprise_ops', 'Off-Site Backups & Secret Rotation', 'platform', 'diamond', FALSE, '["core.backups_diagnostics"]'::JSONB, 'Enterprise off-site replication and rotation.'),
  ('delivery.gps', 'GPS-Enabled Field Delivery', 'delivery', 'diamond', FALSE, '["sales.orders_pod"]'::JSONB, 'Live GPS delivery tracking & field outbox.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO subscription_plans (
  name, slug, display_name, description, currency, price, monthly_price, annual_price,
  max_users, is_quote_only, is_public, is_active, sort_order, allowances, features
) VALUES
  (
    'Silver',
    'silver',
    'Silver — Essential',
    'Essential commercial, operational and financial management for smaller printing businesses.',
    'MWK',
    0.00,
    0.00,
    0.00,
    3,
    FALSE,
    TRUE,
    TRUE,
    10,
    jsonb_build_object(
      'maxCompanies', 1,
      'maxUsers', 3,
      'maxPresses', 3,
      'maxOpenPosShifts', 1,
      'maxVehicles', NULL,
      'maxWarehouses', 1,
      'maxStorageBytes', 2147483648,
      'monthlyPrimeAiTokens', 0
    ),
    jsonb_build_object(
      'pos.core', true,
      'sales.core', true,
      'purchasing.core', true,
      'printing.core', true,
      'inventory.core', true,
      'finance.core', true,
      'reports.core', true,
      'documents.vault', true
    )
  ),
  (
    'Gold',
    'gold',
    'Gold — Professional',
    'Primary commercial package for growing and established printing businesses.',
    'MWK',
    0.00,
    0.00,
    0.00,
    10,
    FALSE,
    TRUE,
    TRUE,
    20,
    jsonb_build_object(
      'maxCompanies', 1,
      'maxUsers', 10,
      'maxPresses', 15,
      'maxOpenPosShifts', NULL,
      'maxVehicles', 5,
      'maxWarehouses', 3,
      'maxStorageBytes', NULL,
      'monthlyPrimeAiTokens', 0
    ),
    jsonb_build_object(
      'pos.core', true,
      'sales.core', true,
      'purchasing.core', true,
      'printing.core', true,
      'inventory.core', true,
      'finance.core', true,
      'reports.core', true,
      'documents.vault', true,
      'printing.profitability', true,
      'sales.crm', true,
      'sales.orders_pod', true,
      'sales.recurring_invoices', true,
      'customer_advances.core', true,
      'purchasing.extended', true,
      'finance.expense_claims', true,
      'finance.budgets', true,
      'payroll.malawi', true,
      'banking.rules', true,
      'communications.messaging', true,
      'sales.catalogue', true,
      'documents.qr', true,
      'bi.core', true,
      'exports.iif', true
    )
  ),
  (
    'Diamond',
    'diamond',
    'Diamond — Enterprise',
    'Quotation-based enterprise operations, automation, intelligence and financial governance. One company per subscription.',
    'MWK',
    0.00,
    0.00,
    0.00,
    25,
    TRUE,
    TRUE,
    TRUE,
    30,
    jsonb_build_object(
      'maxCompanies', 1,
      'maxUsers', 25,
      'maxPresses', NULL,
      'maxOpenPosShifts', NULL,
      'maxVehicles', NULL,
      'maxWarehouses', NULL,
      'maxStorageBytes', NULL,
      'monthlyPrimeAiTokens', 250000
    ),
    jsonb_build_object(
      'pos.core', true,
      'sales.core', true,
      'purchasing.core', true,
      'printing.core', true,
      'inventory.core', true,
      'finance.core', true,
      'reports.core', true,
      'documents.vault', true,
      'printing.profitability', true,
      'sales.crm', true,
      'sales.orders_pod', true,
      'sales.recurring_invoices', true,
      'customer_advances.core', true,
      'purchasing.extended', true,
      'finance.expense_claims', true,
      'finance.budgets', true,
      'payroll.malawi', true,
      'banking.rules', true,
      'communications.messaging', true,
      'sales.catalogue', true,
      'documents.qr', true,
      'bi.core', true,
      'exports.iif', true,
      'ai.intelligence', true,
      'ai.automations', true,
      'ai.ocr_redesign', true,
      'printing.scheduling', true,
      'printing.exams', true,
      'customer_advances.enterprise', true,
      'customer_advances.reports', true,
      'purchasing.three_way_match', true,
      'inventory.auto_replenish', true,
      'inventory.landed_cost', true,
      'sales.exchanges', true,
      'sales.portal_esign', true,
      'pricing.advanced', true,
      'growth.referrals', true,
      'finance.transport_reserve', true,
      'finance.fx_revalue', true,
      'finance.journal_approvals', true,
      'bi.forecasting', true,
      'admin.enterprise_ops', true,
      'delivery.gps', true
    )
  )
ON CONFLICT (name) DO UPDATE
  SET slug = EXCLUDED.slug,
      display_name = EXCLUDED.display_name,
      description = EXCLUDED.description,
      currency = EXCLUDED.currency,
      is_quote_only = EXCLUDED.is_quote_only,
      is_public = EXCLUDED.is_public,
      sort_order = EXCLUDED.sort_order,
      allowances = EXCLUDED.allowances,
      features = EXCLUDED.features;

-- ─── 14. Grants for pms_app_role (least privilege) ───────────────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pms_app_role') THEN
    GRANT SELECT ON subscription_plans, subscription_entitlements, subscription_addons TO pms_app_role;
    GRANT SELECT, INSERT, UPDATE ON subscriptions, company_billing_admins, company_subscription_addons, subscription_invoices, subscription_payment_submissions TO pms_app_role;
    GRANT SELECT, INSERT ON subscription_audit_events TO pms_app_role;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO pms_app_role;
  END IF;
END $$;
