-- Rollback migration 0160 (safe metadata/index rollback only; does not delete business data).
DROP INDEX IF EXISTS public.ix_login_attempts_user_created;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'migration_batches') THEN
    DROP POLICY IF EXISTS p_migration_batches_system_only ON public.migration_batches;
    ALTER TABLE public.migration_batches DISABLE ROW LEVEL SECURITY;
  END IF;
END
$$;
