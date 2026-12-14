-- Migration 0124: Extend Financial Account Categories (Cash, Bank, Mobile Money, Credit Card)
-- & Transfer Fee Tracking on the Single Authoritative Financial Account System.

-- 1. Expand accounts.bank_kind CHECK constraint to support 'cash', 'bank', 'mobile_money', 'credit_card'
DO $$
DECLARE
  c_name text;
BEGIN
  SELECT con.conname
    INTO c_name
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
   WHERE nsp.nspname = 'public'
     AND rel.relname = 'accounts'
     AND con.contype = 'c'
     AND pg_get_constraintdef(con.oid) ILIKE '%bank_kind%'
   LIMIT 1;
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE accounts DROP CONSTRAINT %I', c_name);
  END IF;
END $$;

ALTER TABLE accounts
  ADD CONSTRAINT accounts_bank_kind_check
  CHECK (bank_kind IN ('cash', 'bank', 'mobile_money', 'credit_card'));

-- 2. Normalize existing Bank / CreditCard accounts so bank_kind & detail_type stay consistent
DO $$
BEGIN
  SET LOCAL app.bypass_rls = 'on';

  UPDATE accounts
     SET bank_kind = CASE
           WHEN detail_type = 'cash' THEN 'cash'
           WHEN detail_type = 'mobile_money' THEN 'mobile_money'
           ELSE 'bank'
         END
   WHERE account_type = 'Bank'
     AND bank_kind IS NULL;

  UPDATE accounts
     SET bank_kind = 'credit_card'
   WHERE account_type = 'CreditCard'
     AND bank_kind IS NULL;

  -- 3. Seed initial authoritative business financial accounts (0.0000 balance — no fabricated history)
  --    - Cash: 1000 Main Cash
  --    - Bank 2: 1020 Business Reserve Bank (alongside existing 1010 Operating Checking)
  --    - Mobile Money: 1031 Airtel Money, 1032 TNM Mpamba
  INSERT INTO accounts (
    company_id, code, name, account_type, detail_type, bank_kind,
    description, normal_balance, is_system, is_control, is_contra, is_active, balance
  )
  SELECT c.id, v.code, v.name, 'Bank', v.detail_type, v.bank_kind,
         v.description, 'debit', TRUE, FALSE, FALSE, TRUE, 0.0000
    FROM companies c
    CROSS JOIN (
      VALUES
        ('1000', 'Main Cash', 'cash', 'cash', 'Primary physical cash drawer / petty & office cash account'),
        ('1020', 'Business Reserve Bank', 'bank', 'bank', 'Secondary business bank account for reserves and settlements'),
        ('1031', 'Airtel Money', 'mobile_money', 'mobile_money', 'Airtel Money merchant & wallet financial account'),
        ('1032', 'TNM Mpamba', 'mobile_money', 'mobile_money', 'TNM Mpamba merchant & wallet financial account')
    ) AS v(code, name, detail_type, bank_kind, description)
   WHERE NOT EXISTS (
     SELECT 1 FROM accounts a
      WHERE a.company_id = c.id
        AND LOWER(a.code) = LOWER(v.code)
   );

  -- 4. Ensure every Bank / CreditCard GL account has a 1:1 register record in bank_accounts
  INSERT INTO bank_accounts (company_id, gl_account_id, institution_name, account_mask, feed_provider, next_check_number, is_active)
  SELECT a.company_id,
         a.id,
         CASE a.code
           WHEN '1000' THEN 'Main Cash Till'
           WHEN '1010' THEN 'Zanaco Business Banking'
           WHEN '1020' THEN 'National Bank Business'
           WHEN '1031' THEN 'Airtel Money'
           WHEN '1032' THEN 'TNM Mpamba'
           ELSE a.name
         END,
         CASE a.code
           WHEN '1000' THEN 'CASH-1'
           WHEN '1010' THEN '4410'
           WHEN '1020' THEN '2048'
           WHEN '1031' THEN 'AIRTEL'
           WHEN '1032' THEN 'MPAMBA'
           ELSE COALESCE(NULLIF(a.code, ''), 'ACCT')
         END,
         'manual',
         1001,
         a.is_active
    FROM accounts a
   WHERE a.account_type IN ('Bank', 'CreditCard')
     AND NOT EXISTS (
       SELECT 1 FROM bank_accounts ba
        WHERE ba.company_id = a.company_id
          AND ba.gl_account_id = a.id
     );
END $$;

-- 5. Link optional transfer fee bank transaction on bank_transactions for atomic voiding
ALTER TABLE bank_transactions
  ADD COLUMN IF NOT EXISTS transfer_fee_txn_id BIGINT;

ALTER TABLE bank_transactions
  DROP CONSTRAINT IF EXISTS fk_bank_txns_transfer_fee;

ALTER TABLE bank_transactions
  ADD CONSTRAINT fk_bank_txns_transfer_fee
  FOREIGN KEY (company_id, transfer_fee_txn_id)
  REFERENCES bank_transactions (company_id, id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS ix_bank_txns_transfer_fee
  ON bank_transactions (company_id, transfer_fee_txn_id)
  WHERE transfer_fee_txn_id IS NOT NULL;
