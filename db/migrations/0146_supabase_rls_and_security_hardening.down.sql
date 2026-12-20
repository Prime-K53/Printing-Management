-- Rollback for Migration 0146 (non-destructive)

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'scheduler_leases') THEN
    DROP POLICY IF EXISTS scheduler_leases_tenant_isolation ON public.scheduler_leases;
    ALTER TABLE public.scheduler_leases NO FORCE ROW LEVEL SECURITY;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'ocr_extractions') THEN
    ALTER TABLE public.ocr_extractions NO FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS ocr_extractions_isolation ON public.ocr_extractions;
    CREATE POLICY ocr_extractions_isolation ON public.ocr_extractions
      USING (company_id = current_setting('app.current_company_id', TRUE)::INTEGER)
      WITH CHECK (company_id = current_setting('app.current_company_id', TRUE)::INTEGER);
  END IF;
END
$$;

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
    EXECUTE format('DROP INDEX IF EXISTS public.%I', 'ix_' || v_table || '_company_id');
  END LOOP;
END
$$;
