-- Revert Migration 0131
DROP INDEX IF EXISTS uq_customers_company_tax_reg;
DROP INDEX IF EXISTS uq_customers_company_phone;
DROP INDEX IF EXISTS uq_customers_company_email_lower;
DROP INDEX IF EXISTS uq_customers_company_company_name_lower;
