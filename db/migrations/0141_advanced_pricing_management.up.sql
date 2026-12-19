-- Migration 0141: Advanced Pricing Management
-- Extends customer_segments, price_lists, and pricing_rules with:
--   - Unlimited segments with effective dates, classifications & default price list link
--   - Price list archiving, duplication lineage, branch/warehouse scoping & status lifecycle
--   - Contract-specific & customer-specific promotional rule types (7-tier deterministic precedence)
--   - Stacking modes, approval status (maker-checker), branch/warehouse scope, category scope
--   - Immutable append-only pricing_audit_logs table (trigger blocks UPDATE & DELETE)
--   - Approval workflow action types for pricing governance

-- 1. Extend customer_segments
ALTER TABLE customer_segments
  ADD COLUMN IF NOT EXISTS applicable_classifications TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  ADD COLUMN IF NOT EXISTS default_price_list_id BIGINT,
  ADD COLUMN IF NOT EXISTS effective_from DATE,
  ADD COLUMN IF NOT EXISTS effective_to DATE,
  ADD COLUMN IF NOT EXISTS updated_by BIGINT;

ALTER TABLE customer_segments DROP CONSTRAINT IF EXISTS ck_customer_segments_dates;
ALTER TABLE customer_segments
  ADD CONSTRAINT ck_customer_segments_dates
  CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_to >= effective_from);

ALTER TABLE customer_segments DROP CONSTRAINT IF EXISTS fk_customer_segments_default_pl;
ALTER TABLE customer_segments
  ADD CONSTRAINT fk_customer_segments_default_pl
  FOREIGN KEY (company_id, default_price_list_id)
  REFERENCES price_lists (company_id, id) ON DELETE SET NULL;

-- 2. Extend price_lists
ALTER TABLE price_lists
  ADD COLUMN IF NOT EXISTS branch_id BIGINT,
  ADD COLUMN IF NOT EXISTS warehouse_id BIGINT,
  ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by BIGINT,
  ADD COLUMN IF NOT EXISTS parent_price_list_id BIGINT,
  ADD COLUMN IF NOT EXISTS owner_user_id BIGINT,
  ADD COLUMN IF NOT EXISTS updated_by BIGINT;

ALTER TABLE price_lists DROP CONSTRAINT IF EXISTS ck_price_lists_status;
ALTER TABLE price_lists
  ADD CONSTRAINT ck_price_lists_status
  CHECK (status IN ('active', 'inactive', 'archived'));

ALTER TABLE price_lists DROP CONSTRAINT IF EXISTS fk_price_lists_branch;
ALTER TABLE price_lists
  ADD CONSTRAINT fk_price_lists_branch
  FOREIGN KEY (company_id, branch_id)
  REFERENCES customer_branches (company_id, id) ON DELETE SET NULL;

ALTER TABLE warehouses DROP CONSTRAINT IF EXISTS uq_warehouses_company_id;
ALTER TABLE warehouses
  ADD CONSTRAINT uq_warehouses_company_id UNIQUE (company_id, id);

ALTER TABLE price_lists DROP CONSTRAINT IF EXISTS fk_price_lists_warehouse;
ALTER TABLE price_lists
  ADD CONSTRAINT fk_price_lists_warehouse
  FOREIGN KEY (company_id, warehouse_id)
  REFERENCES warehouses (company_id, id) ON DELETE SET NULL;

ALTER TABLE price_lists DROP CONSTRAINT IF EXISTS fk_price_lists_parent;
ALTER TABLE price_lists
  ADD CONSTRAINT fk_price_lists_parent
  FOREIGN KEY (company_id, parent_price_list_id)
  REFERENCES price_lists (company_id, id) ON DELETE SET NULL;

-- Backfill price_lists.status from is_active
UPDATE price_lists
   SET status = CASE WHEN is_active THEN 'active' ELSE 'inactive' END
 WHERE status IS NULL OR (status = 'active' AND is_active = FALSE);

-- Backfill customer_segments.default_price_list_id from first active linked price list
UPDATE customer_segments cs
   SET default_price_list_id = sub.pl_id
  FROM (
    SELECT DISTINCT ON (company_id, segment_id) company_id, segment_id, id AS pl_id
      FROM price_lists
     WHERE segment_id IS NOT NULL AND status <> 'archived'
     ORDER BY company_id, segment_id, is_default DESC, priority ASC, id ASC
  ) sub
 WHERE cs.company_id = sub.company_id
   AND cs.id = sub.segment_id
   AND cs.default_price_list_id IS NULL;

-- 3. Extend pricing_rules for 7-tier precedence, contracts, promos, stacking & maker-checker
ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS pricing_rules_rule_type_check;
ALTER TABLE pricing_rules
  ADD CONSTRAINT pricing_rules_rule_type_check
  CHECK (rule_type IN (
    'contract_specific',
    'customer_specific',
    'customer_promotional',
    'customer_tier',
    'volume_discount',
    'product_pricing',
    'service_pricing',
    'promotional'
  ));

ALTER TABLE pricing_rules
  ADD COLUMN IF NOT EXISTS branch_id BIGINT,
  ADD COLUMN IF NOT EXISTS warehouse_id BIGINT,
  ADD COLUMN IF NOT EXISTS contract_id BIGINT,
  ADD COLUMN IF NOT EXISTS contract_ref VARCHAR(80),
  ADD COLUMN IF NOT EXISTS category_name VARCHAR(120),
  ADD COLUMN IF NOT EXISTS stacking_mode VARCHAR(24) NOT NULL DEFAULT 'exclusive',
  ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS approval_status VARCHAR(24) NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS approved_by BIGINT,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approval_request_id BIGINT,
  ADD COLUMN IF NOT EXISTS created_by BIGINT,
  ADD COLUMN IF NOT EXISTS updated_by BIGINT,
  ADD COLUMN IF NOT EXISTS reason TEXT;

ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS ck_pricing_rules_stacking_mode;
ALTER TABLE pricing_rules
  ADD CONSTRAINT ck_pricing_rules_stacking_mode
  CHECK (stacking_mode IN ('exclusive', 'stackable', 'best_price'));

ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS ck_pricing_rules_status;
ALTER TABLE pricing_rules
  ADD CONSTRAINT ck_pricing_rules_status
  CHECK (status IN ('active', 'scheduled', 'suspended', 'expired', 'archived'));

ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS ck_pricing_rules_approval_status;
ALTER TABLE pricing_rules
  ADD CONSTRAINT ck_pricing_rules_approval_status
  CHECK (approval_status IN ('approved', 'pending_approval', 'rejected'));

ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS ck_pricing_rules_qty_bounds;
ALTER TABLE pricing_rules
  ADD CONSTRAINT ck_pricing_rules_qty_bounds
  CHECK (max_qty IS NULL OR max_qty >= min_qty);

ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS fk_pricing_rules_branch;
ALTER TABLE pricing_rules
  ADD CONSTRAINT fk_pricing_rules_branch
  FOREIGN KEY (company_id, branch_id)
  REFERENCES customer_branches (company_id, id) ON DELETE SET NULL;

ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS fk_pricing_rules_warehouse;
ALTER TABLE pricing_rules
  ADD CONSTRAINT fk_pricing_rules_warehouse
  FOREIGN KEY (company_id, warehouse_id)
  REFERENCES warehouses (company_id, id) ON DELETE SET NULL;

ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS fk_pricing_rules_contract;
ALTER TABLE pricing_rules
  ADD CONSTRAINT fk_pricing_rules_contract
  FOREIGN KEY (company_id, contract_id)
  REFERENCES printing_contracts (company_id, id) ON DELETE SET NULL;

UPDATE pricing_rules
   SET status = CASE
     WHEN is_active = FALSE THEN 'suspended'
     WHEN effective_to IS NOT NULL AND effective_to < CURRENT_DATE THEN 'expired'
     WHEN effective_from IS NOT NULL AND effective_from > CURRENT_DATE THEN 'scheduled'
     ELSE 'active'
   END
 WHERE status = 'active';

CREATE INDEX IF NOT EXISTS ix_pricing_rules_adv_lookup
  ON pricing_rules (company_id, status, approval_status, rule_type, item_id, customer_id, price_list_id, branch_id, warehouse_id);

-- 4. Widen approval_requests & approval_policies action_type CHECK for pricing governance
ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_action_type_check;
ALTER TABLE approval_requests
  ADD CONSTRAINT approval_requests_action_type_check CHECK (action_type IN (
    'invoice', 'bill', 'customer_payment', 'bill_payment',
    'journal_entry', 'credit_memo', 'estimate_conversion', 'po_receive',
    'wallet_refund', 'wallet_reversal', 'wallet_adjustment', 'wallet_writeoff',
    'contract_cancel', 'contract_refund', 'contract_forfeit',
    'contract_assessment_change', 'contract_activation', 'contract_amendment',
    'customer', 'credit_limit_change', 'credit_hold_release', 'customer_merge',
    'vendor', 'vendor_payment_hold', 'vendor_bank_change', 'vendor_merge',
    'referral_campaign_activation', 'referral_reward_approval',
    'referral_attribution_change', 'referral_eligibility_exception',
    'referral_refund_reversal', 'referral_fraud_decision',
    'referral_dispute_review', 'referral_writeoff',
    'inventory_writeoff',
    'procurement_replenishment',
    'pricing_exception', 'pricing_bulk_update', 'pricing_rule_approval'
  ));

ALTER TABLE approval_policies DROP CONSTRAINT IF EXISTS approval_policies_action_type_check;
ALTER TABLE approval_policies
  ADD CONSTRAINT approval_policies_action_type_check CHECK (action_type IN (
    'invoice', 'bill', 'customer_payment', 'bill_payment',
    'journal_entry', 'credit_memo', 'estimate_conversion', 'po_receive',
    'wallet_refund', 'wallet_reversal', 'wallet_adjustment', 'wallet_writeoff',
    'contract_cancel', 'contract_refund', 'contract_forfeit',
    'contract_assessment_change', 'contract_activation', 'contract_amendment',
    'customer', 'credit_limit_change', 'credit_hold_release', 'customer_merge',
    'vendor', 'vendor_payment_hold', 'vendor_bank_change', 'vendor_merge',
    'referral_campaign_activation', 'referral_reward_approval',
    'referral_attribution_change', 'referral_eligibility_exception',
    'referral_refund_reversal', 'referral_fraud_decision',
    'referral_dispute_review', 'referral_writeoff',
    'inventory_writeoff',
    'procurement_replenishment',
    'pricing_exception', 'pricing_bulk_update', 'pricing_rule_approval'
  ));

-- 5. Immutable append-only pricing audit logs (captures cost, margin before/after, approver, reason)
CREATE TABLE IF NOT EXISTS pricing_audit_logs (
  id                   BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  company_id           BIGINT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  event_type           VARCHAR(60) NOT NULL,
  entity_type          VARCHAR(40) NOT NULL,
  entity_id            BIGINT,
  customer_id          BIGINT,
  item_id              BIGINT,
  price_list_id        BIGINT,
  rule_id              BIGINT,
  branch_id            BIGINT,
  warehouse_id         BIGINT,
  previous_price       NUMERIC(19, 4),
  new_price            NUMERIC(19, 4),
  cost_at_eval         NUMERIC(19, 4),
  margin_before_pct    NUMERIC(9, 4),
  margin_after_pct     NUMERIC(9, 4),
  initiated_by         BIGINT,
  initiated_by_name    VARCHAR(160),
  approved_by          BIGINT,
  approved_by_name     VARCHAR(160),
  approval_request_id  BIGINT,
  reason               TEXT,
  status               VARCHAR(32) NOT NULL DEFAULT 'recorded',
  metadata             JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_pricing_audit_logs_company_id UNIQUE (company_id, id)
);

CREATE INDEX IF NOT EXISTS ix_pricing_audit_logs_company_time
  ON pricing_audit_logs (company_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS ix_pricing_audit_logs_customer
  ON pricing_audit_logs (company_id, customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_pricing_audit_logs_price_list
  ON pricing_audit_logs (company_id, price_list_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_pricing_audit_logs_item
  ON pricing_audit_logs (company_id, item_id, created_at DESC);

-- Prevent UPDATE and DELETE on immutable pricing_audit_logs
CREATE OR REPLACE FUNCTION prevent_pricing_audit_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'pricing_audit_logs is append-only and cannot be modified or deleted';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_pricing_audit_immutable ON pricing_audit_logs;
CREATE TRIGGER trg_pricing_audit_immutable
  BEFORE UPDATE OR DELETE ON pricing_audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_pricing_audit_mutation();

ALTER TABLE pricing_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE pricing_audit_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_pricing_audit_logs_isolation ON pricing_audit_logs;
CREATE POLICY p_pricing_audit_logs_isolation ON pricing_audit_logs
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

-- 6. Grants for pms_app_role (append-only on pricing_audit_logs: SELECT + INSERT only!)
GRANT SELECT, INSERT ON pricing_audit_logs TO pms_app_role;
REVOKE UPDATE, DELETE ON pricing_audit_logs FROM pms_app_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO pms_app_role;
