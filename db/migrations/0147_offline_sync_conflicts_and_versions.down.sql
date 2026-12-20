DROP INDEX IF EXISTS public.ix_printing_contracts_company_updated_at;
DROP INDEX IF EXISTS public.ix_employees_company_updated_at;
DROP INDEX IF EXISTS public.ix_bills_company_updated_at;
DROP INDEX IF EXISTS public.ix_invoices_company_updated_at;
DROP INDEX IF EXISTS public.ix_inventory_items_company_updated_at;
DROP INDEX IF EXISTS public.ix_vendors_company_updated_at;
DROP INDEX IF EXISTS public.ix_customer_contacts_company_updated_at;
DROP INDEX IF EXISTS public.ix_customers_company_updated_at;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'sync_operations_status_check'
       AND conrelid = 'public.sync_operations'::regclass
  ) THEN
    ALTER TABLE public.sync_operations DROP CONSTRAINT sync_operations_status_check;
  END IF;
  -- Only tighten check constraint if no conflict rows remain
  IF NOT EXISTS (SELECT 1 FROM public.sync_operations WHERE status = 'conflict') THEN
    ALTER TABLE public.sync_operations
      ADD CONSTRAINT sync_operations_status_check
      CHECK (status IN ('applied', 'rejected'));
  END IF;
END $$;
