-- Rollback Migration 0142: Selling-Price Adjustments, Fixed Discounts & Invoice Line Profitability Snapshots

ALTER TABLE invoice_lines
  DROP COLUMN IF EXISTS gross_margin_at_sale,
  DROP COLUMN IF EXISTS gross_profit_at_sale,
  DROP COLUMN IF EXISTS unit_cost_at_sale,
  DROP COLUMN IF EXISTS applied_adjustment_pct,
  DROP COLUMN IF EXISTS applied_adjustment_amount;

DROP INDEX IF EXISTS ix_pricing_rules_class_status;

UPDATE pricing_rules
   SET price_mode = 'fixed_price'
 WHERE price_mode IN ('fixed_discount', 'fixed_increase', 'fixed_decrease', 'percent_increase', 'percent_decrease');

ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS pricing_rules_price_mode_check;
ALTER TABLE pricing_rules
  ADD CONSTRAINT pricing_rules_price_mode_check
  CHECK (price_mode IN ('fixed_price', 'percent_discount', 'markup_override'));

ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS ck_pricing_rules_rule_class;
ALTER TABLE pricing_rules DROP COLUMN IF EXISTS rule_class;
