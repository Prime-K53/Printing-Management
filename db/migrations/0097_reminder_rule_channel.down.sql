-- Revert migration 0097.
ALTER TABLE invoice_reminder_rules DROP COLUMN IF EXISTS channel;