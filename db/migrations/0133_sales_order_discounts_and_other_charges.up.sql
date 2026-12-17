-- Migration 0133: Sales Order discount and other_charges persistence
-- Additive and reversible; mirrors invoice/estimate/quote_version header discount columns.

ALTER TABLE sales_orders
  ADD COLUMN IF NOT EXISTS gross_subtotal NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS discount_type VARCHAR(16),
  ADD COLUMN IF NOT EXISTS discount_value NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(19, 4) NOT NULL DEFAULT 0.0000,
  ADD COLUMN IF NOT EXISTS other_charges NUMERIC(19, 4) NOT NULL DEFAULT 0.0000;

UPDATE sales_orders
   SET gross_subtotal = subtotal
 WHERE gross_subtotal IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_sales_orders_discount_type') THEN
    ALTER TABLE sales_orders
      ADD CONSTRAINT ck_sales_orders_discount_type
      CHECK (discount_type IS NULL OR discount_type IN ('amount', 'percent'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_sales_orders_discount_value') THEN
    ALTER TABLE sales_orders
      ADD CONSTRAINT ck_sales_orders_discount_value
      CHECK (discount_value IS NULL OR discount_value >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_sales_orders_discount_amount') THEN
    ALTER TABLE sales_orders
      ADD CONSTRAINT ck_sales_orders_discount_amount
      CHECK (discount_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_sales_orders_other_charges') THEN
    ALTER TABLE sales_orders
      ADD CONSTRAINT ck_sales_orders_other_charges
      CHECK (other_charges >= 0);
  END IF;
END $$;
