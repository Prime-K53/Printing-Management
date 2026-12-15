-- Migration 0126: Add branch_code to customer_branches and branch_id links across sales & branch documents.
-- Additive only. Preserves protected-column privileges on customers from migration 0123.

-- 1. Branch account / code on customer_branches (e.g. SCH-BR-001, SCH-BR-002)
ALTER TABLE customer_branches
  ADD COLUMN IF NOT EXISTS branch_code VARCHAR(32);

WITH ranked_branches AS (
  SELECT
    cb.id,
    cb.company_id,
    cb.customer_id,
    CASE WHEN c.customer_type = 'school' THEN 'SCH-BR-' ELSE 'BR-' END ||
      LPAD(ROW_NUMBER() OVER (PARTITION BY cb.company_id, cb.customer_id ORDER BY cb.id)::text, 3, '0') AS generated_code
  FROM customer_branches cb
  JOIN customers c ON c.company_id = cb.company_id AND c.id = cb.customer_id
  WHERE cb.branch_code IS NULL OR BTRIM(cb.branch_code) = ''
)
UPDATE customer_branches cb
SET branch_code = rb.generated_code
FROM ranked_branches rb
WHERE cb.company_id = rb.company_id
  AND cb.id = rb.id;

CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_branches_code
  ON customer_branches (company_id, customer_id, branch_code)
  WHERE branch_code IS NOT NULL;

-- 2. Nullable branch_id linkage on commercial & branch documents
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS branch_id BIGINT;
ALTER TABLE estimates ADD COLUMN IF NOT EXISTS branch_id BIGINT;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS branch_id BIGINT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS branch_id BIGINT;
ALTER TABLE credit_memos ADD COLUMN IF NOT EXISTS branch_id BIGINT;
ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS branch_id BIGINT;
ALTER TABLE delivery_notes ADD COLUMN IF NOT EXISTS branch_id BIGINT;
ALTER TABLE printing_contracts ADD COLUMN IF NOT EXISTS branch_id BIGINT;
ALTER TABLE exam_assessment_batches ADD COLUMN IF NOT EXISTS branch_id BIGINT;
ALTER TABLE printing_jobs ADD COLUMN IF NOT EXISTS branch_id BIGINT;

DO $$
DECLARE
  tbl TEXT;
  cname TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'invoices',
    'estimates',
    'quotes',
    'payments',
    'credit_memos',
    'sales_orders',
    'delivery_notes',
    'printing_contracts',
    'exam_assessment_batches',
    'printing_jobs'
  ]
  LOOP
    cname := 'fk_' || tbl || '_branch';
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = cname) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (company_id, branch_id) REFERENCES customer_branches (company_id, id) ON DELETE SET NULL',
        tbl,
        cname
      );
    END IF;
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS %I ON %I (company_id, branch_id) WHERE branch_id IS NOT NULL',
      'idx_' || tbl || '_branch_id',
      tbl
    );
  END LOOP;
END $$;

-- 3. Backfill branch_id on historical documents tagged with [Branch: <branch_name>]
UPDATE invoices i
SET branch_id = cb.id
FROM customer_branches cb
WHERE i.branch_id IS NULL
  AND i.notes ~ '\[Branch:\s*([^\]]+)\]'
  AND cb.company_id = i.company_id
  AND cb.customer_id = i.customer_id
  AND LOWER(cb.branch_name) = LOWER(BTRIM(substring(i.notes FROM '\[Branch:\s*([^\]]+)\]')));

UPDATE estimates e
SET branch_id = cb.id
FROM customer_branches cb
WHERE e.branch_id IS NULL
  AND e.notes ~ '\[Branch:\s*([^\]]+)\]'
  AND cb.company_id = e.company_id
  AND cb.customer_id = e.customer_id
  AND LOWER(cb.branch_name) = LOWER(BTRIM(substring(e.notes FROM '\[Branch:\s*([^\]]+)\]')));

UPDATE quotes q
SET branch_id = cb.id
FROM customer_branches cb
WHERE q.branch_id IS NULL
  AND q.notes ~ '\[Branch:\s*([^\]]+)\]'
  AND cb.company_id = q.company_id
  AND cb.customer_id = q.customer_id
  AND LOWER(cb.branch_name) = LOWER(BTRIM(substring(q.notes FROM '\[Branch:\s*([^\]]+)\]')));

UPDATE payments p
SET branch_id = cb.id
FROM customer_branches cb
WHERE p.branch_id IS NULL
  AND p.memo ~ '\[Branch:\s*([^\]]+)\]'
  AND cb.company_id = p.company_id
  AND cb.customer_id = p.customer_id
  AND LOWER(cb.branch_name) = LOWER(BTRIM(substring(p.memo FROM '\[Branch:\s*([^\]]+)\]')));

UPDATE printing_contracts pc
SET branch_id = cb.id
FROM customer_branches cb
WHERE pc.branch_id IS NULL
  AND pc.notes ~ '\[Branch:\s*([^\]]+)\]'
  AND cb.company_id = pc.company_id
  AND cb.customer_id = pc.school_customer_id
  AND LOWER(cb.branch_name) = LOWER(BTRIM(substring(pc.notes FROM '\[Branch:\s*([^\]]+)\]')));
