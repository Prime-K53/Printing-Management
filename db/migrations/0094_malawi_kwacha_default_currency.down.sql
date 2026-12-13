-- Rollback Migration 0094.
--
-- The data rebase (ZMW/ZWG -> MWK) is intentionally not reversed: the codes
-- share the `K` symbol and no amount was changed. Only the column defaults that
-- this migration changed are restored to their pre-0094 values.

ALTER TABLE companies ALTER COLUMN base_currency SET DEFAULT 'ZMW';
ALTER TABLE companies ALTER COLUMN currency_symbol SET DEFAULT 'K';

ALTER TABLE customers ALTER COLUMN currency_code SET DEFAULT 'ZMW';
ALTER TABLE vendors ALTER COLUMN currency_code SET DEFAULT 'ZMW';

ALTER TABLE invoices ALTER COLUMN currency_code SET DEFAULT 'ZMW';
ALTER TABLE payments ALTER COLUMN currency_code SET DEFAULT 'ZMW';
ALTER TABLE bills ALTER COLUMN currency_code SET DEFAULT 'ZMW';
ALTER TABLE bill_payments ALTER COLUMN currency_code SET DEFAULT 'ZMW';
ALTER TABLE expense_claims ALTER COLUMN currency_code SET DEFAULT 'ZMW';

ALTER TABLE vendor_statements ALTER COLUMN currency_code SET DEFAULT 'ZMW';

ALTER TABLE discount_budgets ALTER COLUMN currency SET DEFAULT 'ZWG';
ALTER TABLE referral_reward_approvals ALTER COLUMN currency SET DEFAULT 'ZWG';
