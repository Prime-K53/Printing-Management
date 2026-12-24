-- Migration 0160: Pre-production RLS, PostgREST grant lockdown & login lockout index
-- Safe, forward-only, non-destructive. Does not alter historical data or schemas.

-- 1. Enable RLS on public.migration_batches (system-only SlowBooks migration tracker).
--    NOTE: Do NOT set FORCE ROW LEVEL SECURITY so DB-owner startup/migration paths continue
--    unimpeded while anon/authenticated and non-bypassed sessions remain blocked.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'migration_batches') THEN
    ALTER TABLE public.migration_batches ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS p_migration_batches_system_only ON public.migration_batches;
    CREATE POLICY p_migration_batches_system_only ON public.migration_batches
      USING (COALESCE(current_setting('app.bypass_rls', true), 'off') = 'on')
      WITH CHECK (COALESCE(current_setting('app.bypass_rls', true), 'off') = 'on');
  END IF;
END
$$;

-- 2. Re-apply explicit PostgREST privilege revocations from anon and authenticated roles
--    so tables/sequences/functions introduced in migrations 0147-0159 are guaranteed locked down
--    even if ALTER DEFAULT PRIVILEGES in 0146 ran under a different owner role.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon';
    EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM authenticated';
    EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM authenticated';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pms_app_role') THEN
    BEGIN
      EXECUTE 'REVOKE ALL ON TABLE public.migration_batches FROM pms_app_role';
    EXCEPTION WHEN undefined_table OR insufficient_privilege THEN NULL;
    END;
  END IF;
END
$$;

-- 3. Ensure every public table with a company_id column added after 0146 has RLS enabled.
DO $$
DECLARE
  v_table TEXT;
  v_tables TEXT[] := ARRAY[
    'sales_exchange_reasons',
    'sales_exchanges',
    'sales_exchange_attachments',
    'sales_exchange_returns',
    'sales_exchange_inspections',
    'sales_exchange_destructions',
    'sales_exchange_production_runs',
    'sales_exchange_stock_issues',
    'sales_exchange_deliveries',
    'sales_exchange_transport_costs',
    'sales_exchange_audit_log',
    'ai_workflow_runs',
    'ai_workflow_steps',
    'ai_automations',
    'ai_automation_runs',
    'customer_advances',
    'customer_advance_allocations',
    'customer_advance_transfers',
    'customer_advance_refunds',
    'delivery_disputes'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables
  LOOP
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = v_table) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_table);
    END IF;
  END LOOP;
END
$$;

-- 4. Functional index on login_attempts for fast cross-instance DB-backed lockout checks.
CREATE INDEX IF NOT EXISTS ix_login_attempts_user_created
  ON public.login_attempts (LOWER(username), created_at DESC);
