-- Migration 0131: DB-level customer business-key uniqueness (per company).
-- createCustomer/updateCustomer already app-check company name, email, phone,
-- and tax registration number, but concurrent inserts could still race past the
-- app check. These partial unique indexes enforce the same keys at the DB level.
-- Each index creation is guarded: if a tenant already contains duplicate keys,
-- the migration logs a NOTICE and skips that index instead of failing boot, so
-- the operator can clean duplicates (see GET /api/commercial-health) and re-apply.
-- NOTE: No GRANT statements — column-level UPDATE protection on `customers`
-- (migrations 0098/0123/0128) must be preserved.

DO $$
BEGIN
  BEGIN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_company_company_name_lower
      ON customers (company_id, LOWER(company_name))
      WHERE company_name IS NOT NULL AND TRIM(company_name) <> '';
  EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE '0131: duplicate (company_id, company_name) rows exist; uq_customers_company_company_name_lower skipped. Clean duplicates then re-apply.';
  END;

  BEGIN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_company_email_lower
      ON customers (company_id, LOWER(email))
      WHERE email IS NOT NULL AND TRIM(email) <> '';
  EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE '0131: duplicate (company_id, email) rows exist; uq_customers_company_email_lower skipped. Clean duplicates then re-apply.';
  END;

  BEGIN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_company_phone
      ON customers (company_id, phone)
      WHERE phone IS NOT NULL AND TRIM(phone) <> '';
  EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE '0131: duplicate (company_id, phone) rows exist; uq_customers_company_phone skipped. Clean duplicates then re-apply.';
  END;

  BEGIN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_company_tax_reg
      ON customers (company_id, tax_registration_number)
      WHERE tax_registration_number IS NOT NULL AND TRIM(tax_registration_number) <> '';
  EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE '0131: duplicate (company_id, tax_registration_number) rows exist; uq_customers_company_tax_reg skipped. Clean duplicates then re-apply.';
  END;
END $$;
