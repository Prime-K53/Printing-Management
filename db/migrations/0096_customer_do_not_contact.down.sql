-- Revert migration 0096.
ALTER TABLE customers DROP COLUMN IF EXISTS do_not_contact;