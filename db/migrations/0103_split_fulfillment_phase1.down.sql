-- Rollback 0103: Split Fulfillment Phase 1

ALTER TABLE invoice_lines DROP CONSTRAINT IF EXISTS fk_il_delivery_note;
ALTER TABLE invoice_lines DROP CONSTRAINT IF EXISTS fk_il_work_order;
ALTER TABLE invoice_lines DROP CONSTRAINT IF EXISTS fk_il_sales_order_line;
ALTER TABLE invoice_lines DROP COLUMN IF EXISTS delivery_note_id;
ALTER TABLE invoice_lines DROP COLUMN IF EXISTS work_order_id;
ALTER TABLE invoice_lines DROP COLUMN IF EXISTS sales_order_line_id;

ALTER TABLE delivery_note_lines DROP CONSTRAINT IF EXISTS fk_dnl_stock_reservation;
ALTER TABLE delivery_note_lines DROP CONSTRAINT IF EXISTS fk_dnl_work_order;
ALTER TABLE delivery_note_lines DROP CONSTRAINT IF EXISTS fk_dnl_sales_order_line;
ALTER TABLE delivery_note_lines DROP COLUMN IF EXISTS stock_reservation_id;
ALTER TABLE delivery_note_lines DROP COLUMN IF EXISTS work_order_id;
ALTER TABLE delivery_note_lines DROP COLUMN IF EXISTS sales_order_line_id;

DROP TABLE IF EXISTS work_orders CASCADE;
DROP TABLE IF EXISTS stock_reservations CASCADE;
DROP TABLE IF EXISTS sales_order_lines CASCADE;

ALTER TABLE estimates DROP CONSTRAINT IF EXISTS fk_estimates_sales_order;
ALTER TABLE estimates DROP COLUMN IF EXISTS sales_order_id;
ALTER TABLE estimates DROP CONSTRAINT IF EXISTS estimates_status_check;
ALTER TABLE estimates
  ADD CONSTRAINT estimates_status_check
  CHECK (status IN ('pending', 'accepted', 'rejected', 'invoiced', 'expired'));

DROP TABLE IF EXISTS sales_orders CASCADE;
