-- Down migration for 0122_delivery_lifecycle_pod_sync

DROP TABLE IF EXISTS sync_operations;
DROP TABLE IF EXISTS delivery_gps_logs;
DROP TABLE IF EXISTS delivery_status_history;
DROP TABLE IF EXISTS delivery_attempts;
DROP TABLE IF EXISTS delivery_proofs;

DROP INDEX IF EXISTS uq_delivery_notes_active_sales_order;
DROP INDEX IF EXISTS ix_delivery_notes_company_sales_order;
DROP INDEX IF EXISTS ix_delivery_notes_company_status_date;

ALTER TABLE delivery_notes
  DROP CONSTRAINT IF EXISTS fk_delivery_notes_vehicle,
  DROP CONSTRAINT IF EXISTS fk_delivery_notes_driver,
  DROP CONSTRAINT IF EXISTS ck_delivery_notes_sync_status,
  DROP COLUMN IF EXISTS sales_order_id,
  DROP COLUMN IF EXISTS delivery_address,
  DROP COLUMN IF EXISTS assigned_driver_id,
  DROP COLUMN IF EXISTS assigned_vehicle_id,
  DROP COLUMN IF EXISTS dispatched_at,
  DROP COLUMN IF EXISTS dispatched_by,
  DROP COLUMN IF EXISTS cancelled_at,
  DROP COLUMN IF EXISTS cancelled_by,
  DROP COLUMN IF EXISTS cancellation_reason,
  DROP COLUMN IF EXISTS sync_status,
  DROP COLUMN IF EXISTS last_client_op_id;
