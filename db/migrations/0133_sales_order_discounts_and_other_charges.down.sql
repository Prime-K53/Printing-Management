-- Rollback migration 0133: Remove sales_orders discount and other_charges columns

ALTER TABLE sales_orders
  DROP CONSTRAINT IF EXISTS ck_sales_orders_other_charges,
  DROP CONSTRAINT IF EXISTS ck_sales_orders_discount_amount,
  DROP CONSTRAINT IF EXISTS ck_sales_orders_discount_value,
  DROP CONSTRAINT IF EXISTS ck_sales_orders_discount_type,
  DROP COLUMN IF EXISTS other_charges,
  DROP COLUMN IF EXISTS discount_amount,
  DROP COLUMN IF EXISTS discount_value,
  DROP COLUMN IF EXISTS discount_type,
  DROP COLUMN IF EXISTS gross_subtotal;
