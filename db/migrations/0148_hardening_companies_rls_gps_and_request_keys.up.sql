-- Migration 0148: Tenant-scoped RLS policy on companies (fixes GET /api/settings 404 on Supabase),
-- exact NUMERIC precision for agreement signatory GPS columns (matching 0122 standard),
-- and retention expiry on request_keys for server-side upload/mutation idempotency.
-- Safe, non-destructive, preserves all existing data and constraints.

-- 1. Add tenant-scoped RLS policy on public.companies so pms_app_role can read/update
--    ONLY the active company inside withCompanyDb() (fixing GET /api/settings 404 on
--    Supabase where rls_auto_enable turns on RLS on all public tables).
--    NOTE: Do NOT set FORCE ROW LEVEL SECURITY here so system/provisioning transactions
--    running as the DB owner continue to operate cleanly; anon/authenticated remain revoked.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'companies') THEN
    ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS p_companies_isolation ON public.companies;
    CREATE POLICY p_companies_isolation ON public.companies
      USING (app_rls_allowed(id))
      WITH CHECK (app_rls_allowed(id));
  END IF;
END
$$;

-- 2. Convert customer_agreement_signatories GPS columns from DOUBLE PRECISION to exact NUMERIC
--    matching migration 0122_delivery_lifecycle_pod_sync.up.sql (no floating-point columns).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'customer_agreement_signatories'
       AND column_name = 'gps_latitude'
       AND data_type = 'double precision'
  ) THEN
    ALTER TABLE public.customer_agreement_signatories
      ALTER COLUMN gps_latitude TYPE NUMERIC(10, 7) USING ROUND(gps_latitude::numeric, 7),
      ALTER COLUMN gps_longitude TYPE NUMERIC(10, 7) USING ROUND(gps_longitude::numeric, 7),
      ALTER COLUMN gps_accuracy_m TYPE NUMERIC(10, 2) USING ROUND(gps_accuracy_m::numeric, 2);
  END IF;
END
$$;

-- 3. Add retention expiry column + tenant index on request_keys for idempotency cleanup.
ALTER TABLE public.request_keys
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days');

CREATE INDEX IF NOT EXISTS ix_request_keys_company_expires
  ON public.request_keys (company_id, expires_at);
