-- Revert Migration 0118: Universal Document Verification

DROP INDEX IF EXISTS idx_document_qr_codes_canonical_doc;
DROP INDEX IF EXISTS idx_document_qr_codes_active_lookup;

ALTER TABLE document_qr_codes
  DROP COLUMN IF EXISTS superseded_by_token_id,
  DROP COLUMN IF EXISTS superseded_at,
  DROP COLUMN IF EXISTS encrypted_token,
  DROP COLUMN IF EXISTS metadata_json,
  DROP COLUMN IF EXISTS integrity_policy,
  DROP COLUMN IF EXISTS issue_date,
  DROP COLUMN IF EXISTS document_number,
  DROP COLUMN IF EXISTS canonical_kind;
