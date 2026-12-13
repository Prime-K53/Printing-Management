-- Down migration for 0100: revert quotation unification.
ALTER TABLE printing_jobs DROP CONSTRAINT IF EXISTS fk_pjobs_sales_estimate;
ALTER TABLE printing_jobs
  ADD CONSTRAINT fk_pjobs_sales_estimate FOREIGN KEY (company_id, sales_estimate_id)
  REFERENCES estimates (company_id, id) ON DELETE RESTRICT;

DELETE FROM quote_versions WHERE quote_id IN (SELECT id FROM quotes WHERE quote_number LIKE 'EST-%' OR title LIKE 'Quotation EST-%');
DELETE FROM quotes WHERE quote_number LIKE 'EST-%';

ALTER TABLE quotes DROP COLUMN IF EXISTS decided_at;
ALTER TABLE quotes DROP COLUMN IF EXISTS total_cost;
