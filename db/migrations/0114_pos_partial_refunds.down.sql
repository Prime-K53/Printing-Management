ALTER TABLE journal_transactions DROP CONSTRAINT IF EXISTS journal_transactions_source_type_check;
ALTER TABLE journal_transactions
  ADD CONSTRAINT journal_transactions_source_type_check CHECK (source_type IN (
    'manual', 'invoice', 'sales_receipt', 'pos_sale', 'payment', 'credit_memo',
    'bill', 'bill_payment', 'vendor_credit', 'goods_receipt',
    'deposit', 'transfer', 'check', 'expense', 'expense_claim', 'credit_card_charge', 'bank_import',
    'payroll', 'reconciliation', 'inventory_adjustment', 'inventory_damage', 'inventory_transfer', 'stock_count', 'depreciation',
    'printing_contract', 'quick_print', 'exam_production',
    'production_wip', 'production_issue', 'production_operation', 'production_cogs', 'production_variance',
    'referral_reward', 'marketing_expense',
    'opening_balance', 'reversal', 'closing_entry', 'fx_gain_loss',
    'customer_wallet'
  ));

ALTER TABLE pos_refunds
  DROP COLUMN IF EXISTS journal_txn_id;

DROP INDEX IF EXISTS ix_pos_refunds_order_active;

CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_refunds_one_active_per_order
  ON pos_refunds (company_id, pos_order_id) WHERE status = 'completed';
