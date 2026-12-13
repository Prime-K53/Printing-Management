-- Rollback migration 0119: undo only what 0119 added. document_share_links is
-- owned by 0115_whatsapp_delivery_and_secure_links (whatsapp_deliveries
-- FK-references it), so it must NOT be dropped here; 0115's down drops it.

DROP POLICY IF EXISTS p_document_share_links_isolation ON document_share_links;
CREATE POLICY p_document_share_links_isolation ON document_share_links
  USING (company_id = app_current_company_id());

DROP INDEX IF EXISTS uq_document_share_links_lookup;
DROP INDEX IF EXISTS ix_document_share_links_company_doc;

ALTER TABLE communications_messages
  DROP COLUMN IF EXISTS confirmed_by,
  DROP COLUMN IF EXISTS confirmed_at,
  DROP COLUMN IF EXISTS delivery_method,
  DROP COLUMN IF EXISTS document_id,
  DROP COLUMN IF EXISTS document_kind,
  DROP COLUMN IF EXISTS delivery_state;

ALTER TABLE communications_messages
  DROP CONSTRAINT IF EXISTS communications_messages_status_check;

ALTER TABLE communications_messages
  ADD CONSTRAINT communications_messages_status_check
  CHECK (status IN ('queued', 'sent', 'delivered', 'failed', 'undelivered'));
