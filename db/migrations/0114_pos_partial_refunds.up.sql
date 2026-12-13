-- 0114 — Allow staged partial POS refunds
--
-- 0056 enforced one completed refund per POS order. That blocks the required
-- partial-refund workflow (refund one returned unit now, another later).
-- Over-refunding is still prevented transactionally by locking the order,
-- checking `refunded_amount + amount <= total`, and stock restoration is
-- deduplicated through customer_return_dispositions.
DROP INDEX IF EXISTS uq_pos_refunds_one_active_per_order;

CREATE INDEX IF NOT EXISTS ix_pos_refunds_order_active
  ON pos_refunds (company_id, pos_order_id, created_at DESC);

ALTER TABLE pos_refunds
  ADD COLUMN IF NOT EXISTS journal_txn_id BIGINT;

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
