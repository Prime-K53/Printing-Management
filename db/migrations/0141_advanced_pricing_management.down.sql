-- Down migration 0141: Advanced Pricing Management

DROP TRIGGER IF EXISTS trg_pricing_audit_immutable ON pricing_audit_logs;
DROP FUNCTION IF EXISTS prevent_pricing_audit_mutation();
DROP TABLE IF EXISTS pricing_audit_logs;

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
    'procurement_replenishment'
  ));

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
    'procurement_replenishment'
  ));

DROP INDEX IF EXISTS ix_pricing_rules_adv_lookup;

ALTER TABLE pricing_rules
  DROP CONSTRAINT IF EXISTS fk_pricing_rules_contract,
  DROP CONSTRAINT IF EXISTS fk_pricing_rules_warehouse,
  DROP CONSTRAINT IF EXISTS fk_pricing_rules_branch,
  DROP CONSTRAINT IF EXISTS ck_pricing_rules_qty_bounds,
  DROP CONSTRAINT IF EXISTS ck_pricing_rules_approval_status,
  DROP CONSTRAINT IF EXISTS ck_pricing_rules_status,
  DROP CONSTRAINT IF EXISTS ck_pricing_rules_stacking_mode,
  DROP COLUMN IF EXISTS reason,
  DROP COLUMN IF EXISTS updated_by,
  DROP COLUMN IF EXISTS created_by,
  DROP COLUMN IF EXISTS approval_request_id,
  DROP COLUMN IF EXISTS approved_at,
  DROP COLUMN IF EXISTS approved_by,
  DROP COLUMN IF EXISTS approval_status,
  DROP COLUMN IF EXISTS status,
  DROP COLUMN IF EXISTS stacking_mode,
  DROP COLUMN IF EXISTS category_name,
  DROP COLUMN IF EXISTS contract_ref,
  DROP COLUMN IF EXISTS contract_id,
  DROP COLUMN IF EXISTS warehouse_id,
  DROP COLUMN IF EXISTS branch_id;

UPDATE pricing_rules
   SET rule_type = 'customer_specific'
 WHERE rule_type = 'contract_specific';
UPDATE pricing_rules
   SET rule_type = 'promotional'
 WHERE rule_type = 'customer_promotional';

ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS pricing_rules_rule_type_check;
ALTER TABLE pricing_rules
  ADD CONSTRAINT pricing_rules_rule_type_check
  CHECK (rule_type IN ('customer_specific', 'customer_tier', 'volume_discount', 'product_pricing', 'service_pricing', 'promotional'));

ALTER TABLE price_lists
  DROP CONSTRAINT IF EXISTS fk_price_lists_parent,
  DROP CONSTRAINT IF EXISTS fk_price_lists_warehouse,
  DROP CONSTRAINT IF EXISTS fk_price_lists_branch,
  DROP CONSTRAINT IF EXISTS ck_price_lists_status,
  DROP COLUMN IF EXISTS updated_by,
  DROP COLUMN IF EXISTS owner_user_id,
  DROP COLUMN IF EXISTS parent_price_list_id,
  DROP COLUMN IF EXISTS archived_by,
  DROP COLUMN IF EXISTS archived_at,
  DROP COLUMN IF EXISTS status,
  DROP COLUMN IF EXISTS warehouse_id,
  DROP COLUMN IF EXISTS branch_id;

ALTER TABLE customer_segments
  DROP CONSTRAINT IF EXISTS fk_customer_segments_default_pl,
  DROP CONSTRAINT IF EXISTS ck_customer_segments_dates,
  DROP COLUMN IF EXISTS updated_by,
  DROP COLUMN IF EXISTS effective_to,
  DROP COLUMN IF EXISTS effective_from,
  DROP COLUMN IF EXISTS default_price_list_id,
  DROP COLUMN IF EXISTS applicable_classifications;
