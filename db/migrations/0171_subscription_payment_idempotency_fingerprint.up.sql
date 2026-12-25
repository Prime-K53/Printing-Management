-- Migration 0171: Durable Idempotency Payload Fingerprint (Phase 2B-1.2)
--
-- Strictly additive & non-destructive:
--   Adds idempotency_request_hash (SHA-256 hex digest of the canonical
--   normalized payment submission payload) so idempotent replays can verify
--   complete payload equality (company, invoice, payment method, normalized
--   reference, exact amount, paid_on, evidence file ID, normalized notes)
--   without duplicating sensitive fields or notes.

ALTER TABLE subscription_payment_submissions
  ADD COLUMN IF NOT EXISTS idempotency_request_hash CHAR(64);
