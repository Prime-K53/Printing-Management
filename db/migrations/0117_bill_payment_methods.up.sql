-- Migration 0117: Explicit payment method and reference number on supplier bill payments.
--
-- Enables recording Cash, Mobile Money, Bank Transfer, Check, Credit Card, and
-- ACH / Wire disbursements on supplier bills alongside check_number.

ALTER TABLE bill_payments
  ADD COLUMN IF NOT EXISTS payment_method VARCHAR(40) NOT NULL DEFAULT 'Bank Transfer',
  ADD COLUMN IF NOT EXISTS reference_number VARCHAR(120);

UPDATE bill_payments
   SET payment_method = 'Check',
       reference_number = COALESCE(reference_number, check_number)
 WHERE check_number IS NOT NULL
   AND check_number <> ''
   AND payment_method = 'Bank Transfer';
