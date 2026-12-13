-- Rollback migration 0115: WhatsApp delivery tracking & secure expiring document share links.

ALTER TABLE communications_messages DROP CONSTRAINT IF EXISTS communications_messages_status_check;
ALTER TABLE communications_messages
  ADD CONSTRAINT communications_messages_status_check
  CHECK (status IN ('queued', 'sent', 'delivered', 'failed', 'undelivered'));

DROP TABLE IF EXISTS whatsapp_deliveries CASCADE;
DROP TABLE IF EXISTS document_share_links CASCADE;
