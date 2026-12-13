-- Migration 0100: unify commercial quotations onto the versioned `quotes` table.
--
-- Historically two parallel tables represented a customer quotation:
--   * `estimates` / `estimate_lines`  (older, costed, approval + production-job flow)
--   * `quotes` / `quote_versions`    (newer, versioned, immutable snapshots)
--
-- Going forward `quotes` is the single canonical quotation document. This
-- migration (a) extends `quotes` with the cost/approval columns only estimates
-- carried, (b) copies every existing estimate into `quotes` + `quote_versions`
-- (v1) preserving ids so `printing_jobs.sales_estimate_id` keeps resolving,
-- and (c) repoints the printing-job foreign key at `quotes`. The legacy tables
-- are retained (read-only / historical import) to avoid breaking the slowbooks
-- migration service, but no new business writes go to them.

-- 1. Extend quotes with cost + approval columns (estimates parity).
ALTER TABLE quotes
  ADD COLUMN IF NOT EXISTS decided_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS total_cost  NUMERIC(19,4) NOT NULL DEFAULT 0.0000;

-- 2. Migrate estimates -> quotes (id-preserving so printing_jobs FKs survive).
INSERT INTO quotes (
  id, company_id, quote_number, customer_id, title, status, current_version,
  total, tax_rate, valid_until, notes, total_cost, decided_at, created_at, updated_at
)
SELECT
  e.id,
  e.company_id,
  e.estimate_number,
  e.customer_id,
  ('Quotation ' || e.estimate_number),
  CASE e.status
    WHEN 'pending'  THEN 'draft'
    WHEN 'accepted' THEN 'accepted'
    WHEN 'rejected' THEN 'declined'
    WHEN 'invoiced' THEN 'converted'
    WHEN 'expired'  THEN 'expired'
    ELSE 'draft'
  END,
  1,
  e.total,
  e.tax_rate,
  e.expiry_date,
  e.notes,
  e.total_cost,
  e.decided_at,
  e.created_at,
  e.updated_at
FROM estimates e
WHERE NOT EXISTS (SELECT 1 FROM quotes q WHERE q.id = e.id);

-- 3. Seed an immutable v1 snapshot for each migrated estimate.
INSERT INTO quote_versions (
  company_id, quote_id, version_no, lines, subtotal, tax_rate, tax_amount, total, notes, created_by, created_at
)
SELECT
  e.company_id,
  e.id,
  1,
  COALESCE((
    SELECT jsonb_agg(
      jsonb_build_object(
        'itemId',    el.item_id,
        'description', el.description,
        'quantity',  el.quantity::text,
        'rate',      el.rate::text,
        'unitCost',  el.unit_cost::text,
        'amount',    el.amount::text,
        'taxable',   el.taxable
      ) ORDER BY el.line_order
    )
    FROM estimate_lines el
    WHERE el.company_id = e.company_id AND el.estimate_id = e.id
  ), '[]'::jsonb),
  e.subtotal,
  e.tax_rate,
  e.tax_amount,
  e.total,
  e.notes,
  NULL,
  e.created_at
FROM estimates e
WHERE EXISTS (SELECT 1 FROM quotes q WHERE q.id = e.id)
  AND NOT EXISTS (SELECT 1 FROM quote_versions qv WHERE qv.quote_id = e.id);

-- 4. Repoint printing-job FK at quotes.
ALTER TABLE printing_jobs DROP CONSTRAINT IF EXISTS fk_pjobs_sales_estimate;
ALTER TABLE printing_jobs
  ADD CONSTRAINT fk_pjobs_sales_estimate FOREIGN KEY (company_id, sales_estimate_id)
  REFERENCES quotes (company_id, id) ON DELETE RESTRICT;

-- 5. Reset quotes sequence.
SELECT setval(pg_get_serial_sequence('quotes', 'id'),
             COALESCE((SELECT MAX(id) FROM quotes), 1), true);
