-- Rollback Migration 0140: Customer Segments, Price Lists & Pricing Rules Extensions

ALTER TABLE invoice_lines
  DROP COLUMN IF EXISTS applied_discount_pct,
  DROP COLUMN IF EXISTS applied_rule_name,
  DROP COLUMN IF EXISTS applied_price_source,
  DROP COLUMN IF EXISTS applied_pricing_rule_id,
  DROP COLUMN IF EXISTS applied_price_list_id,
  DROP COLUMN IF EXISTS list_price;

DROP INDEX IF EXISTS ix_pricing_rules_lookup;
ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS fk_pricing_rules_price_list;
ALTER TABLE pricing_rules
  DROP COLUMN IF EXISTS description,
  DROP COLUMN IF EXISTS is_promotional,
  DROP COLUMN IF EXISTS max_qty,
  DROP COLUMN IF EXISTS price_list_id;

ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS pricing_rules_rule_type_check;
ALTER TABLE pricing_rules
  ADD CONSTRAINT pricing_rules_rule_type_check
  CHECK (rule_type IN ('customer_specific', 'customer_tier', 'volume_discount', 'product_pricing', 'service_pricing'));

DROP INDEX IF EXISTS ix_customers_company_segment;
ALTER TABLE customers DROP CONSTRAINT IF EXISTS fk_customers_price_list;
ALTER TABLE customers DROP CONSTRAINT IF EXISTS fk_customers_segment;
ALTER TABLE customers
  DROP COLUMN IF EXISTS price_list_id,
  DROP COLUMN IF EXISTS customer_segment_id;

ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_customer_type_check;
UPDATE customers SET customer_type = 'corporate' WHERE customer_type IN ('wholesale', 'reseller');
ALTER TABLE customers
  ADD CONSTRAINT customers_customer_type_check
  CHECK (customer_type IN ('school', 'corporate', 'individual', 'government', 'nonprofit'));

DROP TABLE IF EXISTS price_lists;
DROP TABLE IF EXISTS customer_segments;
