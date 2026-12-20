-- Down Migration 0145: Revert School District/Zone Master Data and Multi-Zone SIG Receipt Batches.

ALTER TABLE contract_sig_authorisations DROP CONSTRAINT IF EXISTS fk_csa_batch;
DROP INDEX IF EXISTS ix_csa_company_batch;
ALTER TABLE contract_sig_authorisations DROP COLUMN IF EXISTS batch_id;

DROP TABLE IF EXISTS sig_zone_receipt_batch_schools;
DROP TABLE IF EXISTS sig_zone_receipt_batch_zones;
DROP TABLE IF EXISTS sig_zone_receipt_batches;
DROP TABLE IF EXISTS customer_location_audit;

DROP TRIGGER IF EXISTS trg_customers_school_location_guard ON customers;
DROP FUNCTION IF EXISTS enforce_school_customer_location();
DROP INDEX IF EXISTS ix_customers_company_school_location;

ALTER TABLE customers
  DROP CONSTRAINT IF EXISTS ck_customers_zone_requires_district,
  DROP CONSTRAINT IF EXISTS fk_customers_school_district_zone,
  DROP CONSTRAINT IF EXISTS fk_customers_school_district,
  DROP COLUMN IF EXISTS location_verified_by,
  DROP COLUMN IF EXISTS location_verified_at,
  DROP COLUMN IF EXISTS zone_id,
  DROP COLUMN IF EXISTS district_id;

DROP TABLE IF EXISTS school_zones;
DROP TABLE IF EXISTS school_districts;

-- Restore approval action_type CHECK constraints from migration 0144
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
    'pricing_exception', 'pricing_bulk_update', 'pricing_rule_approval',
    'sig_receipt_date_correction', 'contract_interest_posting',
    'contract_interest_waiver', 'contract_demand_dispatch',
    'contract_credit_suspension', 'contract_payment_extension'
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
    'pricing_exception', 'pricing_bulk_update', 'pricing_rule_approval',
    'sig_receipt_date_correction', 'contract_interest_posting',
    'contract_interest_waiver', 'contract_demand_dispatch',
    'contract_credit_suspension', 'contract_payment_extension'
  ));
