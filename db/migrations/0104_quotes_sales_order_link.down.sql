ALTER TABLE quotes DROP CONSTRAINT IF EXISTS fk_quotes_sales_order;
DROP INDEX IF EXISTS ix_quotes_company_sales_order;
ALTER TABLE quotes DROP CONSTRAINT IF EXISTS quotes_status_check;
ALTER TABLE quotes
  ADD CONSTRAINT quotes_status_check
  CHECK (status IN ('draft', 'sent', 'accepted', 'declined', 'expired', 'converted'));
ALTER TABLE quotes DROP COLUMN IF EXISTS sales_order_id;
