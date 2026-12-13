-- Migration 0118: Universal Document Verification & Registry Metadata
--
-- Extends document_qr_codes so every registered PDF document kind can persist
-- canonical kind, safe document number, snapshot metadata, and clean
-- supersession linkage while reusing active verification tokens on reprint.

ALTER TABLE document_qr_codes
  ADD COLUMN IF NOT EXISTS canonical_kind TEXT,
  ADD COLUMN IF NOT EXISTS document_number TEXT,
  ADD COLUMN IF NOT EXISTS issue_date TEXT,
  ADD COLUMN IF NOT EXISTS integrity_policy TEXT NOT NULL DEFAULT 'strict_hash',
  ADD COLUMN IF NOT EXISTS metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS encrypted_token TEXT,
  ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS superseded_by_token_id BIGINT;

UPDATE document_qr_codes
   SET canonical_kind = COALESCE(canonical_kind, lower(document_kind))
 WHERE canonical_kind IS NULL;

CREATE INDEX IF NOT EXISTS idx_document_qr_codes_active_lookup
  ON document_qr_codes (company_id, document_kind, document_id, document_version)
  WHERE revoked_at IS NULL AND superseded_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_document_qr_codes_canonical_doc
  ON document_qr_codes (company_id, canonical_kind, document_number)
  WHERE document_number IS NOT NULL;
