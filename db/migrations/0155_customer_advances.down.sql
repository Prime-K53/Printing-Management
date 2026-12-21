-- Rollback Migration 0155: Customer Advances, Deposits, Transfers, Allocations, and Refunds
-- SAFETY GUARD: Refuses destructive rollback whenever any financial records exist.

DO $$
DECLARE
  v_adv_cnt   BIGINT := 0;
  v_alloc_cnt BIGINT := 0;
  v_xfer_cnt  BIGINT := 0;
  v_rfd_cnt   BIGINT := 0;
BEGIN
  IF to_regclass('public.customer_advances') IS NOT NULL THEN
    SELECT COUNT(*) INTO v_adv_cnt FROM customer_advances;
  END IF;
  IF to_regclass('public.customer_advance_allocations') IS NOT NULL THEN
    SELECT COUNT(*) INTO v_alloc_cnt FROM customer_advance_allocations;
  END IF;
  IF to_regclass('public.customer_advance_transfers') IS NOT NULL THEN
    SELECT COUNT(*) INTO v_xfer_cnt FROM customer_advance_transfers;
  END IF;
  IF to_regclass('public.customer_advance_refunds') IS NOT NULL THEN
    SELECT COUNT(*) INTO v_rfd_cnt FROM customer_advance_refunds;
  END IF;

  IF (v_adv_cnt + v_alloc_cnt + v_xfer_cnt + v_rfd_cnt) > 0 THEN
    RAISE EXCEPTION 'ROLLBACK_BLOCKED_FINANCIAL_DATA_EXISTS: cannot roll back migration 0155 while records exist (advances=%, allocations=%, transfers=%, refunds=%)',
      v_adv_cnt, v_alloc_cnt, v_xfer_cnt, v_rfd_cnt
      USING ERRCODE = 'restrict_violation';
  END IF;
END $$;

DROP TABLE IF EXISTS customer_advance_refunds;
DROP FUNCTION IF EXISTS trg_cust_adv_rfds_guard();

DROP TABLE IF EXISTS customer_advance_transfers;
DROP FUNCTION IF EXISTS trg_cust_adv_xfers_guard();

DROP TABLE IF EXISTS customer_advance_allocations;
DROP FUNCTION IF EXISTS trg_append_only_guard();

DROP TABLE IF EXISTS customer_advances;
DROP FUNCTION IF EXISTS trg_customer_advances_guard();

ALTER TABLE payment_allocations
  DROP COLUMN IF EXISTS reversal_reason,
  DROP COLUMN IF EXISTS reversed_by_user_id,
  DROP COLUMN IF EXISTS reversed_at;

ALTER TABLE journal_transactions DROP CONSTRAINT IF EXISTS journal_transactions_source_type_check;
ALTER TABLE journal_transactions
  ADD CONSTRAINT journal_transactions_source_type_check CHECK (source_type IN (
    'manual', 'invoice', 'sales_receipt', 'pos_sale', 'pos_refund', 'payment', 'credit_memo',
    'bill', 'bill_payment', 'vendor_credit', 'goods_receipt',
    'deposit', 'transfer', 'check', 'expense', 'expense_claim', 'credit_card_charge', 'bank_import',
    'payroll', 'reconciliation', 'inventory_adjustment', 'inventory_damage', 'inventory_transfer', 'stock_count', 'depreciation',
    'printing_contract', 'quick_print', 'exam_production',
    'production_wip', 'production_issue', 'production_operation', 'production_cogs', 'production_variance',
    'referral_reward', 'marketing_expense',
    'opening_balance', 'reversal', 'closing_entry', 'fx_gain_loss',
    'customer_wallet'
  ));
