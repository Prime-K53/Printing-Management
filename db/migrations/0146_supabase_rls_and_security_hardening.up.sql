-- Migration 0146: Supabase RLS, PostgREST privilege hardening, SECURITY DEFINER lockdown & tenant indexing
-- Non-destructive & safe: does not drop tables, columns, or data.

-- 1. Lock down all SECURITY DEFINER functions against PUBLIC / Supabase API roles (anon, authenticated).
--    Only internal server roles (pms_app_role / pms_issuer_role) retain their scoped EXECUTE grants.
DO $$
DECLARE
  v_sig TEXT;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.classify_customer(text, character varying, bigint, text, bigint, character varying)',
    'public.classify_customer_server(bigint, bigint, text, bigint, character varying)',
    'public.issue_capability(bigint, bigint, character varying, bigint, timestamp with time zone)',
    'public.reassign_department(text, bigint)',
    'public.rls_auto_enable()'
  ]
  LOOP
    BEGIN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', v_sig);
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', v_sig);
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', v_sig);
      END IF;
    EXCEPTION WHEN undefined_function OR insufficient_privilege THEN
      NULL;
    END;
  END LOOP;

  -- Preserve scoped internal execution grants for the server runtime role
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pms_app_role') THEN
    BEGIN
      EXECUTE 'GRANT EXECUTE ON FUNCTION public.classify_customer_server(bigint, bigint, text, bigint, character varying) TO pms_app_role';
    EXCEPTION WHEN undefined_function OR insufficient_privilege THEN NULL;
    END;
    BEGIN
      EXECUTE 'GRANT EXECUTE ON FUNCTION public.classify_customer(text, character varying, bigint, text, bigint, character varying) TO pms_app_role';
      EXECUTE 'GRANT EXECUTE ON FUNCTION public.reassign_department(text, bigint) TO pms_app_role';
    EXCEPTION WHEN undefined_function OR insufficient_privilege THEN NULL;
    END;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pms_issuer_role') THEN
    BEGIN
      EXECUTE 'GRANT EXECUTE ON FUNCTION public.issue_capability(bigint, bigint, character varying, bigint, timestamp with time zone) TO pms_issuer_role';
    EXCEPTION WHEN undefined_function OR insufficient_privilege THEN NULL;
    END;
  END IF;
END
$$;

-- 2. Revoke direct PostgREST table/sequence/function privileges from anon and authenticated roles.
--    This app accesses Postgres exclusively through its authenticated backend server (pms_app_role + RLS).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon';
    EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon';
    BEGIN
      EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon';
      EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon';
      EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM authenticated';
    EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM authenticated';
    BEGIN
      EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM authenticated';
      EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM authenticated';
      EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM authenticated';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END IF;
END
$$;

-- 3. Harden ocr_extractions: safe NULLIF app_rls_allowed() policy + FORCE ROW LEVEL SECURITY
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'ocr_extractions') THEN
    ALTER TABLE public.ocr_extractions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.ocr_extractions FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS ocr_extractions_isolation ON public.ocr_extractions;
    CREATE POLICY ocr_extractions_isolation ON public.ocr_extractions
      USING (app_rls_allowed(company_id::BIGINT))
      WITH CHECK (app_rls_allowed(company_id::BIGINT));
  END IF;
END
$$;

-- 4. Harden scheduler_leases: ENABLE + FORCE ROW LEVEL SECURITY + tenant isolation policy
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'scheduler_leases') THEN
    ALTER TABLE public.scheduler_leases ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.scheduler_leases FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS scheduler_leases_tenant_isolation ON public.scheduler_leases;
    CREATE POLICY scheduler_leases_tenant_isolation ON public.scheduler_leases
      USING (app_rls_allowed(company_id::BIGINT))
      WITH CHECK (app_rls_allowed(company_id::BIGINT));
  END IF;
END
$$;

-- 5. Add missing leading company_id indexes for tenant-scoped query performance
DO $$
DECLARE
  v_table TEXT;
  v_tables TEXT[] := ARRAY[
    'accountants_copies',
    'backups',
    'bank_check_details',
    'bank_rules',
    'credit_memo_lines',
    'customer_agreement_otps',
    'customer_agreement_overrides',
    'delivery_note_lines',
    'deposit_other_lines',
    'document_audits',
    'duplicate_dismissals',
    'email_templates',
    'employee_bank_accounts',
    'finishing_operations',
    'goods_receipt_lines',
    'invoice_reminders',
    'memorized_transaction_lines',
    'onboarding_tasks',
    'pay_stub_benefits',
    'printing_estimate_lines',
    'production_operations',
    'purchase_order_lines',
    'purchase_requisition_lines',
    'quality_control_inspections',
    'quote_versions',
    'recurring_invoice_lines',
    'saved_reports',
    'time_entries',
    'vendor_credit_applications',
    'vendor_credit_lines'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = v_table AND column_name = 'company_id'
    ) THEN
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.%I (company_id)',
        'ix_' || v_table || '_company_id',
        v_table
      );
    END IF;
  END LOOP;
END
$$;
