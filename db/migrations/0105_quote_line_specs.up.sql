-- Migration 0105: Quote/Sales Order line print specs and deposit flags
ALTER TABLE sales_order_lines
  ADD COLUMN IF NOT EXISTS spec_json JSONB,
  ADD COLUMN IF NOT EXISTS deposit_percent NUMERIC(9,6) NOT NULL DEFAULT 0.000000 CHECK (deposit_percent >= 0 AND deposit_percent <= 100);

-- Work orders already have spec_json; no change needed.
