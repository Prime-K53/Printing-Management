ALTER TABLE sales_order_lines
  DROP COLUMN IF EXISTS spec_json,
  DROP COLUMN IF EXISTS deposit_percent;
