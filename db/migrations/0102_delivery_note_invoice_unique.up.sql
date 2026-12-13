-- Migration 0102: One active (non-cancelled) delivery note per invoice
-- Enforces the v1 invoice->delivery-note rule at the database level.

CREATE UNIQUE INDEX IF NOT EXISTS uq_delivery_notes_company_invoice_active
  ON delivery_notes (company_id, invoice_id)
  WHERE invoice_id IS NOT NULL AND status <> 'cancelled';
