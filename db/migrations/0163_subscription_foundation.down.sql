-- Migration 0163 rollback: Subscription Product Foundation (Phase 1A)

DROP INDEX IF EXISTS ix_ai_usage_attempts_funding_period;
ALTER TABLE ai_usage_attempts
  DROP COLUMN IF EXISTS funding_source;

DROP TABLE IF EXISTS trial_claims;
DROP TABLE IF EXISTS subscription_audit_events;
DROP TABLE IF EXISTS subscription_payment_submissions;
DROP TABLE IF EXISTS subscription_invoices;
DROP TABLE IF EXISTS company_subscription_addons;
DROP TABLE IF EXISTS subscription_addons;
DROP TABLE IF EXISTS subscription_entitlements;
DROP TABLE IF EXISTS company_billing_admins;
DROP TABLE IF EXISTS platform_admins;

ALTER TABLE subscriptions
  DROP CONSTRAINT IF EXISTS uq_subscriptions_company_single,
  DROP CONSTRAINT IF EXISTS chk_subscriptions_pending_billing_cycle,
  DROP CONSTRAINT IF EXISTS chk_subscriptions_billing_cycle,
  DROP CONSTRAINT IF EXISTS chk_subscriptions_status;

UPDATE subscriptions
   SET status = 'suspended'
 WHERE status NOT IN ('active', 'suspended', 'cancelled');

ALTER TABLE subscriptions
  ADD CONSTRAINT subscriptions_status_check
    CHECK (status IN ('active', 'suspended', 'cancelled'));

ALTER TABLE subscriptions
  DROP COLUMN IF EXISTS custom_allowances,
  DROP COLUMN IF EXISTS extra_seats,
  DROP COLUMN IF EXISTS pending_change_effective_at,
  DROP COLUMN IF EXISTS pending_billing_cycle,
  DROP COLUMN IF EXISTS pending_plan_id,
  DROP COLUMN IF EXISTS cancelled_at,
  DROP COLUMN IF EXISTS cancel_at_period_end,
  DROP COLUMN IF EXISTS grace_ends_at,
  DROP COLUMN IF EXISTS current_period_end,
  DROP COLUMN IF EXISTS current_period_start,
  DROP COLUMN IF EXISTS trial_preview_plan_id,
  DROP COLUMN IF EXISTS trial_ends_at,
  DROP COLUMN IF EXISTS trial_started_at,
  DROP COLUMN IF EXISTS billing_cycle,
  DROP COLUMN IF EXISTS owner_user_id;

DELETE FROM subscription_plans
 WHERE slug IN ('silver', 'gold', 'diamond');

DROP TRIGGER IF EXISTS trg_subscription_plans_updated_at ON subscription_plans;
ALTER TABLE subscription_plans
  DROP CONSTRAINT IF EXISTS uq_subscription_plans_slug,
  DROP COLUMN IF EXISTS updated_at,
  DROP COLUMN IF EXISTS allowances,
  DROP COLUMN IF EXISTS sort_order,
  DROP COLUMN IF EXISTS is_active,
  DROP COLUMN IF EXISTS is_public,
  DROP COLUMN IF EXISTS is_quote_only,
  DROP COLUMN IF EXISTS annual_price,
  DROP COLUMN IF EXISTS monthly_price,
  DROP COLUMN IF EXISTS currency,
  DROP COLUMN IF EXISTS description,
  DROP COLUMN IF EXISTS display_name,
  DROP COLUMN IF EXISTS slug;

DROP TRIGGER IF EXISTS trg_companies_classification_guard ON companies;
DROP FUNCTION IF EXISTS trg_companies_classification_guard();

ALTER TABLE companies
  DROP COLUMN IF EXISTS classification_reason,
  DROP COLUMN IF EXISTS classification_updated_by,
  DROP COLUMN IF EXISTS classification_updated_at,
  DROP COLUMN IF EXISTS account_classification;
