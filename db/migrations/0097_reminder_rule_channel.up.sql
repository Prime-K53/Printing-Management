-- Migration 0097: reminder channel (whatsapp/email) per rule.
ALTER TABLE invoice_reminder_rules
  ADD COLUMN IF NOT EXISTS channel VARCHAR(10) NOT NULL DEFAULT 'whatsapp';