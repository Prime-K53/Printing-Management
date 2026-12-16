-- Revert Migration 0128

DROP INDEX IF EXISTS uq_referral_events_invoice_id;

ALTER TABLE quote_versions
  DROP CONSTRAINT IF EXISTS ck_quote_versions_discount_type,
  DROP COLUMN IF EXISTS other_charges,
  DROP COLUMN IF EXISTS discount_amount,
  DROP COLUMN IF EXISTS discount_value,
  DROP COLUMN IF EXISTS discount_type,
  DROP COLUMN IF EXISTS gross_subtotal;

ALTER TABLE quotes
  DROP CONSTRAINT IF EXISTS ck_quotes_discount_type,
  DROP COLUMN IF EXISTS other_charges,
  DROP COLUMN IF EXISTS discount_amount,
  DROP COLUMN IF EXISTS discount_value,
  DROP COLUMN IF EXISTS discount_type,
  DROP COLUMN IF EXISTS gross_subtotal;

ALTER TABLE estimates
  DROP CONSTRAINT IF EXISTS ck_estimates_other_charges,
  DROP CONSTRAINT IF EXISTS ck_estimates_discount_amount,
  DROP CONSTRAINT IF EXISTS ck_estimates_discount_type,
  DROP COLUMN IF EXISTS other_charges,
  DROP COLUMN IF EXISTS discount_amount,
  DROP COLUMN IF EXISTS discount_value,
  DROP COLUMN IF EXISTS discount_type,
  DROP COLUMN IF EXISTS gross_subtotal;

ALTER TABLE invoices
  DROP CONSTRAINT IF EXISTS fk_invoices_referral_event,
  DROP CONSTRAINT IF EXISTS fk_invoices_referral_attribution,
  DROP CONSTRAINT IF EXISTS fk_invoices_referral_code,
  DROP CONSTRAINT IF EXISTS ck_invoices_referral_discount,
  DROP CONSTRAINT IF EXISTS ck_invoices_other_charges,
  DROP CONSTRAINT IF EXISTS ck_invoices_discount_amount,
  DROP CONSTRAINT IF EXISTS ck_invoices_discount_value,
  DROP CONSTRAINT IF EXISTS ck_invoices_discount_type,
  DROP COLUMN IF EXISTS referral_event_id,
  DROP COLUMN IF EXISTS referral_attribution_id,
  DROP COLUMN IF EXISTS referral_code_id,
  DROP COLUMN IF EXISTS referral_discount_amount,
  DROP COLUMN IF EXISTS other_charges,
  DROP COLUMN IF EXISTS discount_amount,
  DROP COLUMN IF EXISTS discount_value,
  DROP COLUMN IF EXISTS discount_type,
  DROP COLUMN IF EXISTS gross_subtotal;

REVOKE UPDATE ON customers FROM pms_app_role;
GRANT UPDATE (
  name, company_name, customer_type, email, phone, billing_address, shipping_address,
  terms_label, credit_limit, is_tax_exempt, notes, is_active, customer_status, currency_code,
  tax_registration_number, tax_jurisdiction, exemption_certificate_number,
  exemption_certificate_expiry_date, withholding_tax_classification, balance,
  opening_balance_invoice_id, updated_at
) ON customers TO pms_app_role;

ALTER TABLE customers
  DROP CONSTRAINT IF EXISTS ck_customers_not_self_referral,
  DROP CONSTRAINT IF EXISTS fk_customers_referred_by,
  DROP COLUMN IF EXISTS referred_by_customer_id,
  DROP COLUMN IF EXISTS date_joined;
