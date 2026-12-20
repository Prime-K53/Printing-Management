-- Down migration 0148

DROP INDEX IF EXISTS ix_request_keys_company_expires;
ALTER TABLE public.request_keys
  DROP COLUMN IF EXISTS expires_at;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'customer_agreement_signatories'
       AND column_name = 'gps_latitude'
       AND data_type = 'numeric'
  ) THEN
    ALTER TABLE public.customer_agreement_signatories
      ALTER COLUMN gps_latitude TYPE DOUBLE PRECISION USING gps_latitude::double precision,
      ALTER COLUMN gps_longitude TYPE DOUBLE PRECISION USING gps_longitude::double precision,
      ALTER COLUMN gps_accuracy_m TYPE DOUBLE PRECISION USING gps_accuracy_m::double precision;
  END IF;
END
$$;

DROP POLICY IF EXISTS p_companies_isolation ON public.companies;
