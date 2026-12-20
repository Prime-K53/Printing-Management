-- Down migration for 0144_contract_sig_interest_recovery

DROP TABLE IF EXISTS contract_automation_runs;
DROP TABLE IF EXISTS contract_debt_recovery_events;
DROP TABLE IF EXISTS contract_interest_transactions;
DROP TABLE IF EXISTS contract_interest_accruals;
DROP TABLE IF EXISTS contract_sig_history;
DROP TABLE IF EXISTS contract_sig_authorisations;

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

ALTER TABLE customer_agreement_versions
  DROP COLUMN IF EXISTS payment_due_days,
  DROP COLUMN IF EXISTS interest_method,
  DROP COLUMN IF EXISTS interest_rate_annual_pct;

ALTER TABLE customer_agreement_template_versions
  DROP COLUMN IF EXISTS is_default_template,
  DROP COLUMN IF EXISTS legal_approval_ref,
  DROP COLUMN IF EXISTS legal_approved_at,
  DROP COLUMN IF EXISTS legal_approved_by_name,
  DROP COLUMN IF EXISTS legal_approval_status,
  DROP COLUMN IF EXISTS interest_method,
  DROP COLUMN IF EXISTS interest_rate_annual_pct;
