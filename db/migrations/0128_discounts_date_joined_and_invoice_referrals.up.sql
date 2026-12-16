-- Migration 0128: Customer date_joined & referrer column, invoice/estimate/quote discount & other_charges columns, and invoice referral event uniqueness.
-- Additive and reversible. Preserves protected-column privileges on customers from migration 0123.

-- 1. Customers: date_joined + referred_by_customer_id
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS date_joined DATE NOT NULL DEFAULT CURRENT_DATE,
  ADD COLUMN IF NOT EXISTS referred_by_customer_id BIGINT;

UPDATE customers
   SET date_joined = created_at::date
 WHERE created_at IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_customers_referred_by') THEN
    ALTER TABLE customers
      ADD CONSTRAINT fk_customers_referred_by
      FOREIGN KEY (company_id, referred_by_customer_id)
      REFERENCES customers (company_id, id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_customers_not_self_referral') THEN
    ALTER TABLE customers
      ADD CONSTRAINT ck_customers_not_self_referral
      CHECK (referred_by_customer_id IS NULL OR referred_by_customer_id <> id);
  END IF;
END $$;

REVOKE UPDATE ON customers FROM pms_app_role;
GRANT UPDATE (
  name, company_name, customer_type, email, phone, billing_address, shipping_address,
  terms_label, credit_limit, is_tax_exempt, notes, is_active, customer_status, currency_code,
  tax_registration_number, tax_jurisdiction, exemption_certificate_number,
  exemption_certificate_expiry_date, withholding_tax_classification, balance,
  opening_balance_invoice_id, updated_at, date_joined, referred_by_customer_id
) ON customers TO pms_app_role;

-- 2. Invoices: header discount, other_charges, gross_subtotal, and referral linkage
ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS gross_subtotal NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS discount_type VARCHAR(16),
  ADD COLUMN IF NOT EXISTS discount_value NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(19, 4) NOT NULL DEFAULT 0.0000,
  ADD COLUMN IF NOT EXISTS other_charges NUMERIC(19, 4) NOT NULL DEFAULT 0.0000,
  ADD COLUMN IF NOT EXISTS referral_discount_amount NUMERIC(19, 4) NOT NULL DEFAULT 0.0000,
  ADD COLUMN IF NOT EXISTS referral_code_id BIGINT,
  ADD COLUMN IF NOT EXISTS referral_attribution_id BIGINT,
  ADD COLUMN IF NOT EXISTS referral_event_id BIGINT;

UPDATE invoices
   SET gross_subtotal = subtotal
 WHERE gross_subtotal IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_invoices_discount_type') THEN
    ALTER TABLE invoices
      ADD CONSTRAINT ck_invoices_discount_type
      CHECK (discount_type IS NULL OR discount_type IN ('amount', 'percent'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_invoices_discount_value') THEN
    ALTER TABLE invoices
      ADD CONSTRAINT ck_invoices_discount_value
      CHECK (discount_value IS NULL OR discount_value >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_invoices_discount_amount') THEN
    ALTER TABLE invoices
      ADD CONSTRAINT ck_invoices_discount_amount
      CHECK (discount_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_invoices_other_charges') THEN
    ALTER TABLE invoices
      ADD CONSTRAINT ck_invoices_other_charges
      CHECK (other_charges >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_invoices_referral_discount') THEN
    ALTER TABLE invoices
      ADD CONSTRAINT ck_invoices_referral_discount
      CHECK (referral_discount_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_invoices_referral_code') THEN
    ALTER TABLE invoices
      ADD CONSTRAINT fk_invoices_referral_code
      FOREIGN KEY (company_id, referral_code_id)
      REFERENCES referral_codes (company_id, id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_invoices_referral_attribution') THEN
    ALTER TABLE invoices
      ADD CONSTRAINT fk_invoices_referral_attribution
      FOREIGN KEY (company_id, referral_attribution_id)
      REFERENCES referral_attributions (company_id, id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_invoices_referral_event') THEN
    ALTER TABLE invoices
      ADD CONSTRAINT fk_invoices_referral_event
      FOREIGN KEY (company_id, referral_event_id)
      REFERENCES referral_events (company_id, id) ON DELETE SET NULL;
  END IF;
END $$;

-- 3. Estimates: discount & other_charges columns
ALTER TABLE estimates
  ADD COLUMN IF NOT EXISTS gross_subtotal NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS discount_type VARCHAR(16),
  ADD COLUMN IF NOT EXISTS discount_value NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(19, 4) NOT NULL DEFAULT 0.0000,
  ADD COLUMN IF NOT EXISTS other_charges NUMERIC(19, 4) NOT NULL DEFAULT 0.0000;

UPDATE estimates
   SET gross_subtotal = subtotal
 WHERE gross_subtotal IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_estimates_discount_type') THEN
    ALTER TABLE estimates
      ADD CONSTRAINT ck_estimates_discount_type
      CHECK (discount_type IS NULL OR discount_type IN ('amount', 'percent'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_estimates_discount_amount') THEN
    ALTER TABLE estimates
      ADD CONSTRAINT ck_estimates_discount_amount
      CHECK (discount_amount >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_estimates_other_charges') THEN
    ALTER TABLE estimates
      ADD CONSTRAINT ck_estimates_other_charges
      CHECK (other_charges >= 0);
  END IF;
END $$;

-- 4. Quotes & quote_versions: discount & other_charges columns
ALTER TABLE quotes
  ADD COLUMN IF NOT EXISTS gross_subtotal NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS discount_type VARCHAR(16),
  ADD COLUMN IF NOT EXISTS discount_value NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(19, 4) NOT NULL DEFAULT 0.0000,
  ADD COLUMN IF NOT EXISTS other_charges NUMERIC(19, 4) NOT NULL DEFAULT 0.0000;

ALTER TABLE quote_versions
  ADD COLUMN IF NOT EXISTS gross_subtotal NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS discount_type VARCHAR(16),
  ADD COLUMN IF NOT EXISTS discount_value NUMERIC(19, 4),
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(19, 4) NOT NULL DEFAULT 0.0000,
  ADD COLUMN IF NOT EXISTS other_charges NUMERIC(19, 4) NOT NULL DEFAULT 0.0000;

UPDATE quote_versions
   SET gross_subtotal = subtotal
 WHERE gross_subtotal IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_quotes_discount_type') THEN
    ALTER TABLE quotes
      ADD CONSTRAINT ck_quotes_discount_type
      CHECK (discount_type IS NULL OR discount_type IN ('amount', 'percent'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_quote_versions_discount_type') THEN
    ALTER TABLE quote_versions
      ADD CONSTRAINT ck_quote_versions_discount_type
      CHECK (discount_type IS NULL OR discount_type IN ('amount', 'percent'));
  END IF;
END $$;

-- 5. Referral events: invoice-level uniqueness (one active/non-reversed event per invoice)
CREATE UNIQUE INDEX IF NOT EXISTS uq_referral_events_invoice_id
  ON referral_events (company_id, invoice_id)
  WHERE invoice_id IS NOT NULL AND reversal_of_id IS NULL AND status <> 'reversed';
