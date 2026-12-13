-- 0123: Re-apply migration 0098's protected-column restriction on customers.
--
-- Migrations 0121 and 0122 refresh runtime grants with
--   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public
--   TO pms_app_role;
-- which silently restored table-level UPDATE on customers, defeating 0098:
-- account_role, school_parent_customer_id and department_code must only be
-- changed via the SECURITY DEFINER functions classify_customer /
-- reassign_department, never directly by the application role.
--
-- Re-applying the restriction here (after 0121/0122) restores the intended
-- column-level privileges. Column list copied verbatim from 0098; no later
-- migration adds columns to customers.

REVOKE UPDATE ON customers FROM pms_app_role;
GRANT UPDATE (
  name, company_name, customer_type, email, phone, billing_address, shipping_address,
  terms_label, credit_limit, is_tax_exempt, notes, is_active, customer_status, currency_code,
  tax_registration_number, tax_jurisdiction, exemption_certificate_number,
  exemption_certificate_expiry_date, withholding_tax_classification, balance,
  opening_balance_invoice_id, updated_at
) ON customers TO pms_app_role;
