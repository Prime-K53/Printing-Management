-- Revert Migration 0124

ALTER TABLE bank_transactions
  DROP CONSTRAINT IF EXISTS fk_bank_txns_transfer_fee;

DROP INDEX IF EXISTS ix_bank_txns_transfer_fee;

ALTER TABLE bank_transactions
  DROP COLUMN IF EXISTS transfer_fee_txn_id;

DO $$
BEGIN
  SET LOCAL app.bypass_rls = 'on';

  UPDATE accounts
     SET bank_kind = CASE WHEN account_type = 'CreditCard' THEN 'credit_card' ELSE 'bank' END,
         detail_type = CASE WHEN account_type = 'CreditCard' THEN 'credit_card' ELSE 'bank' END
   WHERE bank_kind IN ('cash', 'mobile_money');
END $$;

ALTER TABLE accounts
  DROP CONSTRAINT IF EXISTS accounts_bank_kind_check;

ALTER TABLE accounts
  ADD CONSTRAINT accounts_bank_kind_check
  CHECK (bank_kind IN ('bank', 'credit_card'));
