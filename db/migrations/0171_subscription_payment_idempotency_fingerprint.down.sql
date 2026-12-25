-- Migration 0171 rollback: Durable Idempotency Payload Fingerprint (Phase 2B-1.2)

ALTER TABLE subscription_payment_submissions
  DROP COLUMN IF EXISTS idempotency_request_hash;
