-- Migration 0094: Malawi Kwacha (MWK, symbol K) is the default currency.
--
-- Every currency-bearing column defaults to MWK/K so new companies, customers,
-- vendors, invoices, bills, payments, expenses, budgets and referral rewards
-- are denominated in Malawi Kwacha unless a caller explicitly chooses another
-- ISO 4217 code.
--
-- Legacy tenants stored the Zambian (ZMW) or Zimbabwean (ZWG) Kwacha. Those
-- codes share the `K` symbol with MWK, so the rebase below changes only the
-- label: no amount, rate or journal value is altered.

-- 1. Column defaults -------------------------------------------------------
ALTER TABLE companies ALTER COLUMN base_currency SET DEFAULT 'MWK';
ALTER TABLE companies ALTER COLUMN currency_symbol SET DEFAULT 'K';

ALTER TABLE customers ALTER COLUMN currency_code SET DEFAULT 'MWK';
ALTER TABLE vendors ALTER COLUMN currency_code SET DEFAULT 'MWK';

ALTER TABLE invoices ALTER COLUMN currency_code SET DEFAULT 'MWK';
ALTER TABLE payments ALTER COLUMN currency_code SET DEFAULT 'MWK';
ALTER TABLE bills ALTER COLUMN currency_code SET DEFAULT 'MWK';
ALTER TABLE bill_payments ALTER COLUMN currency_code SET DEFAULT 'MWK';
ALTER TABLE expense_claims ALTER COLUMN currency_code SET DEFAULT 'MWK';

ALTER TABLE vendor_statements ALTER COLUMN currency_code SET DEFAULT 'MWK';

ALTER TABLE discount_budgets ALTER COLUMN currency SET DEFAULT 'MWK';
ALTER TABLE referral_reward_approvals ALTER COLUMN currency SET DEFAULT 'MWK';

-- 2. Capture companies still denominated in a non-Malawian Kwacha ----------
CREATE TEMP TABLE _mwk_rebase AS
SELECT id AS company_id, UPPER(BTRIM(base_currency)) AS old_currency
  FROM companies
 WHERE UPPER(BTRIM(base_currency)) IN ('ZMW', 'ZWG')
   AND UPPER(BTRIM(currency_symbol)) = 'K';

-- 3. Re-base master data and documents (1:1 label change) ------------------
UPDATE customers c
   SET currency_code = 'MWK'
  FROM _mwk_rebase r
 WHERE c.company_id = r.company_id
   AND UPPER(BTRIM(c.currency_code)) = r.old_currency;

UPDATE vendors v
   SET currency_code = 'MWK'
  FROM _mwk_rebase r
 WHERE v.company_id = r.company_id
   AND UPPER(BTRIM(v.currency_code)) = r.old_currency;

UPDATE invoices i
   SET currency_code = 'MWK'
  FROM _mwk_rebase r
 WHERE i.company_id = r.company_id
   AND UPPER(BTRIM(i.currency_code)) = r.old_currency;

UPDATE payments p
   SET currency_code = 'MWK'
  FROM _mwk_rebase r
 WHERE p.company_id = r.company_id
   AND UPPER(BTRIM(p.currency_code)) = r.old_currency;

UPDATE bills b
   SET currency_code = 'MWK'
  FROM _mwk_rebase r
 WHERE b.company_id = r.company_id
   AND UPPER(BTRIM(b.currency_code)) = r.old_currency;

UPDATE bill_payments bp
   SET currency_code = 'MWK'
  FROM _mwk_rebase r
 WHERE bp.company_id = r.company_id
   AND UPPER(BTRIM(bp.currency_code)) = r.old_currency;

UPDATE expense_claims ec
   SET currency_code = 'MWK'
  FROM _mwk_rebase r
 WHERE ec.company_id = r.company_id
   AND UPPER(BTRIM(ec.currency_code)) = r.old_currency;

UPDATE vendor_statements vs
   SET currency_code = 'MWK'
  FROM _mwk_rebase r
 WHERE vs.company_id = r.company_id
   AND UPPER(BTRIM(vs.currency_code)) = r.old_currency;

UPDATE salary_structures ss
   SET currency = 'MWK'
  FROM _mwk_rebase r
 WHERE ss.company_id = r.company_id
   AND ss.currency IS NOT NULL
   AND UPPER(BTRIM(ss.currency)) = r.old_currency;

-- Wallets are unique per (company, customer, currency); skip a wallet when the
-- customer already holds an MWK wallet so the rebase cannot violate the key.
UPDATE customer_wallets w
   SET currency_code = 'MWK'
  FROM _mwk_rebase r
 WHERE w.company_id = r.company_id
   AND UPPER(BTRIM(w.currency_code)) = r.old_currency
   AND NOT EXISTS (
     SELECT 1 FROM customer_wallets existing
      WHERE existing.company_id = w.company_id
        AND existing.customer_id = w.customer_id
        AND UPPER(BTRIM(existing.currency_code)) = 'MWK'
   );

UPDATE customer_wallet_allocations a
   SET currency_code = 'MWK'
  FROM _mwk_rebase r
 WHERE a.company_id = r.company_id
   AND UPPER(BTRIM(a.currency_code)) = r.old_currency;

-- 4. Re-point FX pairs at MWK ---------------------------------------------
UPDATE exchange_rates er
   SET to_currency = 'MWK'
  FROM _mwk_rebase r
 WHERE er.company_id = r.company_id
   AND UPPER(BTRIM(er.to_currency)) = r.old_currency
   AND NOT EXISTS (
     SELECT 1 FROM exchange_rates existing
      WHERE existing.company_id = er.company_id
        AND existing.from_currency = er.from_currency
        AND UPPER(BTRIM(existing.to_currency)) = 'MWK'
        AND existing.rate_date = er.rate_date
   );

UPDATE exchange_rates er
   SET from_currency = 'MWK'
  FROM _mwk_rebase r
 WHERE er.company_id = r.company_id
   AND UPPER(BTRIM(er.from_currency)) = r.old_currency
   AND NOT EXISTS (
     SELECT 1 FROM exchange_rates existing
      WHERE existing.company_id = er.company_id
        AND UPPER(BTRIM(existing.from_currency)) = 'MWK'
        AND existing.to_currency = er.to_currency
        AND existing.rate_date = er.rate_date
   );

-- Any remaining rows are duplicate pairs already covered by an MWK row.
DELETE FROM exchange_rates er
 USING _mwk_rebase r
 WHERE er.company_id = r.company_id
   AND (UPPER(BTRIM(er.from_currency)) = r.old_currency
        OR UPPER(BTRIM(er.to_currency)) = r.old_currency);

-- 5. Re-base the company record last --------------------------------------
UPDATE companies c
   SET base_currency = 'MWK',
       currency_symbol = 'K'
  FROM _mwk_rebase r
 WHERE c.id = r.company_id;

DROP TABLE _mwk_rebase;
