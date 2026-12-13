-- Migration 0108: Quotation Details Workspace support.
--
-- Adds the linkage and commercial-information columns the dedicated quotation
-- workspace needs:
--   * invoice_id      — permanent quote -> invoice link written on conversion.
--                       invoices.source_estimate_id cannot hold quote ids: it
--                       is FK'd to the legacy `estimates` table, and quotes
--                       live in their own table with independent ids.
--   * payment_terms   — quotation-specific payment terms (falls back to the
--                       customer's terms when empty).
--   * delivery_terms  — quotation-specific delivery terms.
--   * internal_notes  — internal-only commentary. Never rendered into
--                       customer-facing PDF output and only returned to
--                       callers holding estimates:write.

ALTER TABLE quotes
  ADD COLUMN IF NOT EXISTS invoice_id     BIGINT,
  ADD COLUMN IF NOT EXISTS payment_terms  VARCHAR(200),
  ADD COLUMN IF NOT EXISTS delivery_terms VARCHAR(200),
  ADD COLUMN IF NOT EXISTS internal_notes TEXT;

ALTER TABLE quotes DROP CONSTRAINT IF EXISTS fk_quotes_invoice;
ALTER TABLE quotes
  ADD CONSTRAINT fk_quotes_invoice
  FOREIGN KEY (company_id, invoice_id)
  REFERENCES invoices (company_id, id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS ix_quotes_company_invoice
  ON quotes (company_id, invoice_id) WHERE invoice_id IS NOT NULL;
