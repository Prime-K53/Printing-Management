-- Down migration for 0121_automated_procurement

DROP TABLE IF EXISTS procurement_replenishment_items;
DROP TABLE IF EXISTS procurement_replenishment_runs;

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
    'inventory_writeoff'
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
    'inventory_writeoff'
  ));

ALTER TABLE purchase_requisitions
  DROP CONSTRAINT IF EXISTS purchase_requisitions_demand_source_check;
ALTER TABLE purchase_requisitions
  ADD CONSTRAINT purchase_requisitions_demand_source_check
  CHECK (demand_source IN ('manual', 'reorder_level', 'job_shortfall'));

ALTER TABLE inventory_items
  DROP CONSTRAINT IF EXISTS fk_inventory_items_preferred_vendor,
  DROP CONSTRAINT IF EXISTS ck_inventory_items_safety_stock_days,
  DROP CONSTRAINT IF EXISTS ck_inventory_items_target_cover_days,
  DROP CONSTRAINT IF EXISTS ck_inventory_items_min_order_qty,
  DROP COLUMN IF EXISTS preferred_vendor_id,
  DROP COLUMN IF EXISTS safety_stock_days,
  DROP COLUMN IF EXISTS target_cover_days,
  DROP COLUMN IF EXISTS min_order_qty,
  DROP COLUMN IF EXISTS auto_replenish_enabled;

ALTER TABLE vendors
  DROP COLUMN IF EXISTS default_lead_time_days;
