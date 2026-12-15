-- Rollback Migration 0126: Remove branch_id links and branch_code column

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'printing_jobs',
    'exam_assessment_batches',
    'printing_contracts',
    'delivery_notes',
    'sales_orders',
    'credit_memos',
    'payments',
    'quotes',
    'estimates',
    'invoices'
  ]
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS %I', 'idx_' || tbl || '_branch_id');
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', tbl, 'fk_' || tbl || '_branch');
    EXECUTE format('ALTER TABLE %I DROP COLUMN IF EXISTS branch_id', tbl);
  END LOOP;
END $$;

DROP INDEX IF EXISTS uq_customer_branches_code;
ALTER TABLE customer_branches DROP COLUMN IF EXISTS branch_code;
