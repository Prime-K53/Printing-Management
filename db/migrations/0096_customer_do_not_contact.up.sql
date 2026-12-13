-- Migration 0096: customer do-not-contact (reminders opt-out).
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS do_not_contact BOOLEAN NOT NULL DEFAULT FALSE;