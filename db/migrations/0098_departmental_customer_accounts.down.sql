-- Migration 0098 DOWN — non-destructive.
-- Drops only objects that are safe to remove. Classification columns, access rows
-- and financial history are preserved once populated (operationally irreversible
-- after departments hold financial records; recover forward, not by dropping data).

DROP TRIGGER IF EXISTS trg_customers_role_integrity ON customers;
DROP FUNCTION IF EXISTS trg_customers_role_integrity();

DROP FUNCTION IF EXISTS reassign_department(TEXT, BIGINT);
DROP FUNCTION IF EXISTS classify_customer(TEXT, VARCHAR, BIGINT, TEXT, BIGINT, VARCHAR);
DROP FUNCTION IF EXISTS issue_capability(BIGINT, BIGINT, VARCHAR, BIGINT, TIMESTAMPTZ);

DROP POLICY IF EXISTS p_priv_capabilities_definer ON priv_capabilities;
DROP POLICY IF EXISTS p_customer_access_isolation ON customer_access;

-- Only drop access/capability tables if empty (never discard populated access data).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM customer_access LIMIT 1) THEN
    DROP TABLE IF EXISTS customer_access CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM priv_capabilities LIMIT 1) THEN
    DROP TABLE IF EXISTS priv_capabilities CASCADE;
  END IF;
END $$;

DROP INDEX IF EXISTS uq_customers_dept_code;
DROP INDEX IF EXISTS ix_customers_school_parent;

-- Only drop classification columns if no row uses a non-default classification.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM customers
     WHERE account_role <> 'standalone' OR school_parent_customer_id IS NOT NULL
        OR department_code IS NOT NULL
  ) THEN
    ALTER TABLE customers
      DROP COLUMN IF EXISTS account_role,
      DROP COLUMN IF EXISTS school_parent_customer_id,
      DROP COLUMN IF EXISTS department_code;
  END IF;
END $$;

-- Restore broad table UPDATE (best-effort; column grants are additive).
GRANT UPDATE ON customers TO pms_app_role;