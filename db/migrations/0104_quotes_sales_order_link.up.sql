-- Migration 0104: Quotes <-> Sales Orders compatibility
-- Adds sales_order_id and converted_to_sales_order status to quotes table
-- so the canonical Quotes UI can participate in Split Fulfillment.

ALTER TABLE quotes ADD COLUMN IF NOT EXISTS sales_order_id BIGINT;
ALTER TABLE quotes ALTER COLUMN status TYPE VARCHAR(32);

DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'quotes'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE quotes DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE quotes
  ADD CONSTRAINT quotes_status_check
  CHECK (status IN ('draft', 'sent', 'accepted', 'declined', 'expired', 'converted', 'converted_to_sales_order'));

ALTER TABLE quotes DROP CONSTRAINT IF EXISTS fk_quotes_sales_order;
ALTER TABLE quotes
  ADD CONSTRAINT fk_quotes_sales_order
  FOREIGN KEY (company_id, sales_order_id)
  REFERENCES sales_orders (company_id, id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS ix_quotes_company_sales_order
  ON quotes (company_id, sales_order_id) WHERE sales_order_id IS NOT NULL;

-- sales_orders.estimate_id originally FK'd to estimates; canonical quotes live in quotes table.
-- Drop strict FK so quote-sourced conversions can store the quote id.
ALTER TABLE sales_orders DROP CONSTRAINT IF EXISTS fk_sales_orders_estimate;
