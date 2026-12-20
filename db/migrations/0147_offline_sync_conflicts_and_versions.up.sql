-- Additive, non-destructive migration to support full offline-first conflict
-- tracking and incremental tenant delta synchronization.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'sync_operations_status_check'
       AND conrelid = 'public.sync_operations'::regclass
  ) THEN
    ALTER TABLE public.sync_operations DROP CONSTRAINT sync_operations_status_check;
  END IF;
  ALTER TABLE public.sync_operations
    ADD CONSTRAINT sync_operations_status_check
    CHECK (status IN ('applied', 'rejected', 'conflict'));
END $$;

-- Composite incremental sync indexes for low-cost delta pulls per tenant
CREATE INDEX IF NOT EXISTS ix_customers_company_updated_at
  ON public.customers (company_id, updated_at);
CREATE INDEX IF NOT EXISTS ix_customer_contacts_company_updated_at
  ON public.customer_contacts (company_id, updated_at);
CREATE INDEX IF NOT EXISTS ix_vendors_company_updated_at
  ON public.vendors (company_id, updated_at);
CREATE INDEX IF NOT EXISTS ix_inventory_items_company_updated_at
  ON public.inventory_items (company_id, updated_at);
CREATE INDEX IF NOT EXISTS ix_invoices_company_updated_at
  ON public.invoices (company_id, updated_at);
CREATE INDEX IF NOT EXISTS ix_bills_company_updated_at
  ON public.bills (company_id, updated_at);
CREATE INDEX IF NOT EXISTS ix_employees_company_updated_at
  ON public.employees (company_id, updated_at);
CREATE INDEX IF NOT EXISTS ix_printing_contracts_company_updated_at
  ON public.printing_contracts (company_id, updated_at);
