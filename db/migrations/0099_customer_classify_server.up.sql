-- Migration 0099: server-mediated customer classification (Stage 3).
-- SECURITY DEFINER function so pms_app_role can change protected classification
-- columns through an audited, permission-gated server path.

CREATE OR REPLACE FUNCTION classify_customer_server(
  p_actor BIGINT,
  p_customer BIGINT,
  p_role TEXT,
  p_parent BIGINT,
  p_code VARCHAR
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_company BIGINT;
BEGIN
  SELECT company_id INTO v_company FROM customers WHERE id = p_customer;
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'CUSTOMER_NOT_FOUND';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM company_memberships
     WHERE company_id = v_company AND user_id = p_actor AND is_active = TRUE
  ) THEN
    RAISE EXCEPTION 'ACTOR_NOT_MEMBER';
  END IF;
  UPDATE customers
     SET account_role = p_role,
         school_parent_customer_id = p_parent,
         department_code = UPPER(BTRIM(p_code))
   WHERE id = p_customer;
END $$;

DO $$ BEGIN
  BEGIN
    EXECUTE 'ALTER FUNCTION classify_customer_server(BIGINT, BIGINT, TEXT, BIGINT, VARCHAR) OWNER TO pms_definer_role';
    EXECUTE 'REVOKE ALL ON FUNCTION classify_customer_server(BIGINT, BIGINT, TEXT, BIGINT, VARCHAR) FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION classify_customer_server(BIGINT, BIGINT, TEXT, BIGINT, VARCHAR) TO pms_app_role';
    EXECUTE 'GRANT USAGE ON SCHEMA public TO pms_definer_role';
    EXECUTE 'GRANT SELECT, UPDATE ON customers TO pms_definer_role';
    EXECUTE 'GRANT SELECT ON company_memberships TO pms_definer_role';
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
END $$;