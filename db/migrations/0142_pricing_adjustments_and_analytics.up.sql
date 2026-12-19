-- Migration 0142: Selling-Price Adjustments, Fixed Discounts & Invoice Line Profitability Snapshots
-- Extends existing `pricing_rules` (migrations 0101, 0140, 0141) and `invoice_lines`
-- without creating duplicate pricing tables or altering inventory/FIFO costing.

-- 1. Distinguish selling-price adjustments from discounts & base rates on pricing_rules
ALTER TABLE pricing_rules
  ADD COLUMN IF NOT EXISTS rule_class VARCHAR(24) NOT NULL DEFAULT 'base_rate';

ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS ck_pricing_rules_rule_class;
ALTER TABLE pricing_rules
  ADD CONSTRAINT ck_pricing_rules_rule_class
  CHECK (rule_class IN ('base_rate', 'discount', 'price_adjustment'));

ALTER TABLE pricing_rules DROP CONSTRAINT IF EXISTS pricing_rules_price_mode_check;
ALTER TABLE pricing_rules
  ADD CONSTRAINT pricing_rules_price_mode_check
  CHECK (price_mode IN (
    'fixed_price',
    'percent_discount',
    'fixed_discount',
    'markup_override',
    'fixed_increase',
    'fixed_decrease',
    'percent_increase',
    'percent_decrease'
  ));

-- Backfill rule_class accurately from existing price_mode/rule_type without altering rule values
UPDATE pricing_rules
   SET rule_class = CASE
     WHEN price_mode IN ('fixed_increase', 'fixed_decrease', 'percent_increase', 'percent_decrease') THEN 'price_adjustment'
     WHEN price_mode IN ('percent_discount', 'fixed_discount') OR rule_type IN ('volume_discount', 'promotional', 'customer_promotional') THEN 'discount'
     ELSE 'base_rate'
   END
 WHERE rule_class = 'base_rate';

CREATE INDEX IF NOT EXISTS ix_pricing_rules_class_status
  ON pricing_rules (company_id, rule_class, status, is_active);

-- 2. Historical profitability & selling-price adjustment snapshots on invoice_lines
-- Nullable by design: existing historical rows are NEVER backfilled with fabricated zeros.
ALTER TABLE invoice_lines
  ADD COLUMN IF NOT EXISTS applied_adjustment_amount NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS applied_adjustment_pct NUMERIC(9, 4),
  ADD COLUMN IF NOT EXISTS unit_cost_at_sale NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS gross_profit_at_sale NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS gross_margin_at_sale NUMERIC(9, 4);

-- 3. Preserve least-privilege role grants
GRANT SELECT, INSERT, UPDATE, DELETE ON pricing_rules TO pms_app_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO pms_app_role;
