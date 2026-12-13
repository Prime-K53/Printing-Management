-- Down migration for 0117: drop payment_method and reference_number from bill_payments.

ALTER TABLE bill_payments
  DROP COLUMN IF EXISTS reference_number,
  DROP COLUMN IF EXISTS payment_method;
