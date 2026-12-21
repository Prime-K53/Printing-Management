-- Rollback Migration 0156: Dedicated GL Account 2320 & Branch Access Scope
-- SAFETY GUARD: Refuses destructive rollback if any customer advances reference 2320,
-- if any reclassification journals exist, or if any membership has branch restrictions set.

SET LOCAL app.bypass_rls = 'on';

DO $$
DECLARE
  v_reclass_cnt BIGINT := 0;
  v_adv_2320    BIGINT := 0;
  v_jl_2320     BIGINT := 0;
  v_branch_cfg  BIGINT := 0;
BEGIN
  IF to_regclass('public.customer_advances') IS NOT NULL THEN
    SELECT COUNT(*) INTO v_reclass_cnt
      FROM customer_advances
     WHERE reclassified_to_account_id IS NOT NULL
        OR reclassification_journal_txn_id IS NOT NULL;

    SELECT COUNT(*) INTO v_adv_2320
      FROM customer_advances a
      JOIN accounts ac ON ac.company_id = a.company_id AND ac.id = a.liability_account_id
     WHERE LOWER(ac.code) = '2320';
  END IF;

  SELECT COUNT(*) INTO v_jl_2320
    FROM journal_lines jl
    JOIN accounts ac ON ac.company_id = jl.company_id AND ac.id = jl.account_id
   WHERE LOWER(ac.code) = '2320';

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'company_memberships'
       AND column_name = 'allowed_branch_ids'
  ) THEN
    SELECT COUNT(*) INTO v_branch_cfg
      FROM company_memberships
     WHERE allowed_branch_ids IS NOT NULL;
  END IF;

  IF (v_reclass_cnt + v_adv_2320 + v_jl_2320 + v_branch_cfg) > 0 THEN
    RAISE EXCEPTION 'ROLLBACK_BLOCKED_FINANCIAL_DATA_EXISTS: cannot roll back migration 0156 (reclassified_advances=%, advances_on_2320=%, journal_lines_on_2320=%, branch_scoped_memberships=%)',
      v_reclass_cnt, v_adv_2320, v_jl_2320, v_branch_cfg
      USING ERRCODE = 'restrict_violation';
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_customer_advances_reclass_guard ON customer_advances;
DROP FUNCTION IF EXISTS trg_customer_advances_reclass_guard();

ALTER TABLE customer_advances
  DROP CONSTRAINT IF EXISTS fk_customer_advances_reclass_je,
  DROP CONSTRAINT IF EXISTS fk_customer_advances_reclass_acct,
  DROP COLUMN IF EXISTS reclassification_journal_txn_id,
  DROP COLUMN IF EXISTS reclassified_to_account_id;

DELETE FROM accounts
 WHERE LOWER(code) = '2320'
   AND name = 'Customer Advances Liability'
   AND NOT EXISTS (
     SELECT 1 FROM journal_lines jl
      WHERE jl.company_id = accounts.company_id AND jl.account_id = accounts.id
   );

ALTER TABLE company_memberships
  DROP COLUMN IF EXISTS allowed_branch_ids;
