-- Migration 0108 (down): remove quotation workspace linkage/commercial columns.

ALTER TABLE quotes DROP CONSTRAINT IF EXISTS fk_quotes_invoice;
DROP INDEX IF EXISTS ix_quotes_company_invoice;

ALTER TABLE quotes
  DROP COLUMN IF EXISTS invoice_id,
  DROP COLUMN IF EXISTS payment_terms,
  DROP COLUMN IF EXISTS delivery_terms,
  DROP COLUMN IF EXISTS internal_notes;
