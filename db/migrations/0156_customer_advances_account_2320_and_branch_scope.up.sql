-- Migration 0156: Dedicated GL Account 2320 for Customer Advances & Branch Access Scope
--
-- Resolves GL account 2300 conflict:
--   2050 = Corporate Press Card (CreditCard) — never used for customer advances
--   2300 = Unearned Contract Retainers (OtherCurrentLiability, credit) — preserved intact
--   2310 = Customer Wallet Funds (OtherCurrentLiability, credit) — preserved intact
--   2320 = Customer Advances Liability (OtherCurrentLiability, credit) — dedicated new account
--
-- Also adds:
--   - Nullable reclassification audit columns on customer_advances so any historical
--     Customer Advance posted to 2300 (or another non-2320 account) is reclassified
--     via balanced linked journal entries (Dr old / Cr 2320) without altering original
--     receipt identities, historical journals, or contract retainers on 2300.
--   - Nullable allowed_branch_ids BIGINT[] on company_memberships for server-side
--     branch isolation (NULL = unrestricted / Head Office; non-NULL array = strictly
--     restricted to listed customer_branches.id values).

SET LOCAL app.bypass_rls = 'on';

-- 1. Branch access restriction on existing company_memberships table
ALTER TABLE company_memberships
  ADD COLUMN IF NOT EXISTS allowed_branch_ids BIGINT[] DEFAULT NULL;

COMMENT ON COLUMN company_memberships.allowed_branch_ids IS
  'NULL grants Head Office / unrestricted access across all branches in the company; a non-NULL array restricts access strictly to those customer_branches.id values.';

-- 2. Immutable-once-set reclassification lineage columns on customer_advances
ALTER TABLE customer_advances
  ADD COLUMN IF NOT EXISTS reclassified_to_account_id BIGINT,
  ADD COLUMN IF NOT EXISTS reclassification_journal_txn_id BIGINT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_customer_advances_reclass_acct'
  ) THEN
    ALTER TABLE customer_advances
      ADD CONSTRAINT fk_customer_advances_reclass_acct
      FOREIGN KEY (company_id, reclassified_to_account_id)
      REFERENCES accounts (company_id, id) ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_customer_advances_reclass_je'
  ) THEN
    ALTER TABLE customer_advances
      ADD CONSTRAINT fk_customer_advances_reclass_je
      FOREIGN KEY (company_id, reclassification_journal_txn_id)
      REFERENCES journal_transactions (company_id, id) ON DELETE RESTRICT;
  END IF;
END $$;

-- Guard reclassification linkage so once recorded it cannot be silently altered
CREATE OR REPLACE FUNCTION trg_customer_advances_reclass_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.reclassified_to_account_id IS NOT NULL
     AND NEW.reclassified_to_account_id IS DISTINCT FROM OLD.reclassified_to_account_id THEN
    RAISE EXCEPTION 'CUSTOMER_ADVANCE_IMMUTABLE: reclassified_to_account_id cannot be modified once set';
  END IF;
  IF OLD.reclassification_journal_txn_id IS NOT NULL
     AND NEW.reclassification_journal_txn_id IS DISTINCT FROM OLD.reclassification_journal_txn_id THEN
    RAISE EXCEPTION 'CUSTOMER_ADVANCE_IMMUTABLE: reclassification_journal_txn_id cannot be modified once set';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_customer_advances_reclass_guard ON customer_advances;
CREATE TRIGGER trg_customer_advances_reclass_guard
  BEFORE UPDATE ON customer_advances
  FOR EACH ROW EXECUTE FUNCTION trg_customer_advances_reclass_guard();

-- 3. Provision dedicated GL account 2320 for every existing company (preserving 2300/2310/2050)
DO $$
DECLARE
  v_comp       RECORD;
  v_acct_2320  BIGINT;
  v_adv        RECORD;
  v_net_liab   NUMERIC(19, 4);
  v_je_id      BIGINT;
  v_entry_num  VARCHAR(64);
  v_old_code   VARCHAR(32);
  v_txn_date   DATE;
  v_open_start DATE;
BEGIN
  FOR v_comp IN SELECT id FROM companies ORDER BY id ASC LOOP
    SELECT id INTO v_acct_2320
      FROM accounts
     WHERE company_id = v_comp.id
       AND LOWER(code) = '2320'
     LIMIT 1;

    IF v_acct_2320 IS NULL THEN
      INSERT INTO accounts (
        company_id, code, name, account_type, detail_type, bank_kind,
        description, normal_balance, is_system, is_control, is_contra, is_active, balance
      ) VALUES (
        v_comp.id,
        '2320',
        'Customer Advances Liability',
        'OtherCurrentLiability',
        'other_current_liability',
        NULL,
        'Dedicated liability for verified customer advances and deposits received prior to invoicing (distinct from 2300 Unearned Contract Retainers and 2310 Customer Wallet Funds).',
        'credit',
        TRUE,
        FALSE,
        FALSE,
        TRUE,
        0.0000
      )
      RETURNING id INTO v_acct_2320;
    END IF;

    -- Safely reclassify any existing active Customer Advances originally posted to a non-2320 account.
    -- Strictly scopes to journals belonging to each customer_advances row so contract retainers and
    -- legacy applyDepositToInvoice entries on 2300 are NEVER touched.
    FOR v_adv IN
      SELECT a.id,
             a.advance_number,
             a.customer_id,
             a.liability_account_id,
             a.created_by_user_id,
             a.payment_date,
             oa.code AS old_code
        FROM customer_advances a
        JOIN accounts oa ON oa.company_id = a.company_id AND oa.id = a.liability_account_id
       WHERE a.company_id = v_comp.id
         AND a.liability_account_id <> v_acct_2320
         AND a.reclassified_to_account_id IS NULL
         AND a.status <> 'reversed'
       ORDER BY a.id ASC
    LOOP
      SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::NUMERIC(19, 4)
        INTO v_net_liab
        FROM journal_lines jl
        JOIN journal_transactions jt
          ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
       WHERE jl.company_id = v_comp.id
         AND jl.account_id = v_adv.liability_account_id
         AND jt.is_posted = TRUE
         AND (
           (jt.source_type = 'customer_advance' AND jt.source_id = v_adv.id)
           OR (jt.source_type = 'reversal' AND EXISTS (
             SELECT 1
               FROM journal_transactions orig
              WHERE orig.company_id = jt.company_id
                AND orig.id = jt.reverses_transaction_id
                AND orig.source_type = 'customer_advance'
                AND orig.source_id = v_adv.id
           ))
         );

      IF v_net_liab > 0 THEN
        -- Choose an open posting date: today unless today sits inside a closed period
        v_txn_date := CURRENT_DATE;
        IF EXISTS (
          SELECT 1
            FROM fiscal_periods
           WHERE company_id = v_comp.id
             AND status = 'closed'
             AND v_txn_date BETWEEN start_date AND end_date
        ) THEN
          SELECT start_date INTO v_open_start
            FROM fiscal_periods
           WHERE company_id = v_comp.id
             AND status = 'open'
           ORDER BY start_date DESC
           LIMIT 1;
          IF v_open_start IS NOT NULL THEN
            v_txn_date := v_open_start;
          END IF;
        END IF;

        v_old_code := COALESCE(v_adv.old_code, '2300');
        v_entry_num := 'RECL-2320-' || v_adv.advance_number;

        INSERT INTO journal_transactions (
          company_id, entry_number, txn_date, reference, description,
          source_type, source_id, status, is_posted, is_adjusting,
          posted_at, posted_by, created_by
        ) VALUES (
          v_comp.id,
          v_entry_num,
          v_txn_date,
          'RECLASS-' || v_old_code || '-2320-' || v_adv.advance_number,
          'Reclassify Customer Advance ' || v_adv.advance_number || ' from GL ' || v_old_code || ' to dedicated GL 2320 Customer Advances Liability',
          'customer_advance',
          v_adv.id,
          'posted',
          TRUE,
          TRUE,
          NOW(),
          v_adv.created_by_user_id,
          v_adv.created_by_user_id
        )
        RETURNING id INTO v_je_id;

        INSERT INTO journal_lines (
          company_id, transaction_id, line_order, account_id, basis,
          description, debit, credit, party_type, party_id
        ) VALUES
          (
            v_comp.id, v_je_id, 1, v_adv.liability_account_id, 'both',
            'Reclassify advance ' || v_adv.advance_number || ' out of GL ' || v_old_code,
            v_net_liab, 0.0000, 'customer', v_adv.customer_id
          ),
          (
            v_comp.id, v_je_id, 2, v_acct_2320, 'both',
            'Reclassify advance ' || v_adv.advance_number || ' into GL 2320 Customer Advances Liability',
            0.0000, v_net_liab, 'customer', v_adv.customer_id
          );

        UPDATE customer_advances
           SET reclassified_to_account_id = v_acct_2320,
               reclassification_journal_txn_id = v_je_id
         WHERE company_id = v_comp.id AND id = v_adv.id;

        -- Keep cached accounts.balance in sync with posted journal lines
        UPDATE accounts a
           SET balance = COALESCE((
             SELECT SUM(CASE WHEN a.normal_balance = 'credit' THEN jl.credit - jl.debit ELSE jl.debit - jl.credit END)
               FROM journal_lines jl
               JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
              WHERE jl.company_id = a.company_id
                AND jl.account_id = a.id
                AND jt.is_posted = TRUE
           ), 0.0000)
         WHERE a.company_id = v_comp.id
           AND a.id IN (v_adv.liability_account_id, v_acct_2320);
      ELSE
        -- Advance has zero remaining balance on the old account (e.g. fully allocated/refunded before 0156)
        UPDATE customer_advances
           SET reclassified_to_account_id = v_acct_2320
         WHERE company_id = v_comp.id AND id = v_adv.id;
      END IF;
    END LOOP;
  END LOOP;
END $$;
