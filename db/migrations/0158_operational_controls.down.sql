-- 0158_operational_controls.down.sql
DROP TABLE IF EXISTS delivery_disputes;

ALTER TABLE printing_jobs
  DROP CONSTRAINT IF EXISTS ck_printing_jobs_reprint_charge_type;
ALTER TABLE printing_jobs
  DROP COLUMN IF EXISTS reprint_charge_type;

ALTER TABLE job_material_requirements
  DROP COLUMN IF EXISTS waste_category;

ALTER TABLE stock_counts
  DROP COLUMN IF EXISTS approved_at,
  DROP COLUMN IF EXISTS approved_by,
  DROP COLUMN IF EXISTS recount_requested,
  DROP COLUMN IF EXISTS blind_count,
  DROP COLUMN IF EXISTS location;

ALTER TABLE goods_receipt_lines
  DROP CONSTRAINT IF EXISTS ck_gr_lines_condition_status,
  DROP CONSTRAINT IF EXISTS ck_gr_lines_qty_rejected;
ALTER TABLE goods_receipt_lines
  DROP COLUMN IF EXISTS condition_note,
  DROP COLUMN IF EXISTS condition_status,
  DROP COLUMN IF EXISTS quantity_rejected;

ALTER TABLE goods_receipts
  DROP COLUMN IF EXISTS location,
  DROP COLUMN IF EXISTS delivery_reference;
