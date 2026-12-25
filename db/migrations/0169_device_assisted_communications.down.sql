-- Rollback Migration 0169: Device-Assisted Communication Delivery Architecture
DROP INDEX IF EXISTS ix_customer_contacts_active;
ALTER TABLE customer_contacts
  DROP COLUMN IF EXISTS is_active,
  DROP COLUMN IF EXISTS email_verified,
  DROP COLUMN IF EXISTS phone_verified,
  DROP COLUMN IF EXISTS contact_category,
  DROP COLUMN IF EXISTS preferred_channel;

-- Revert event_type constraint only if no new event rows depend on it
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM communication_delivery_events
     WHERE event_type IN ('handed_off', 'handoff_unknown', 'handoff_fallback_copied', 'handoff_pdf_downloaded')
  ) THEN
    ALTER TABLE communication_delivery_events
      DROP CONSTRAINT IF EXISTS communication_delivery_events_event_type_check;
    ALTER TABLE communication_delivery_events
      ADD CONSTRAINT communication_delivery_events_event_type_check
      CHECK (event_type IN (
        'created', 'queued', 'sending', 'prepared', 'whatsapp_opened',
        'user_confirmed_sent', 'sent', 'delivered', 'read',
        'failed', 'undelivered', 'retried', 'cancelled',
        'inbound_received', 'matched', 'ambiguous_match',
        'assigned', 'resolved', 'approval_updated'
      ));
  END IF;
END $$;

DROP INDEX IF EXISTS ix_comms_messages_delivery_mode;
DROP INDEX IF EXISTS ix_comms_messages_handoff_expiry;

ALTER TABLE communications_messages
  DROP COLUMN IF EXISTS cc_recipients,
  DROP COLUMN IF EXISTS confirmed_sent_at,
  DROP COLUMN IF EXISTS confirmed_sent_by,
  DROP COLUMN IF EXISTS handoff_metadata_json,
  DROP COLUMN IF EXISTS handoff_expires_at,
  DROP COLUMN IF EXISTS handoff_at,
  DROP COLUMN IF EXISTS handoff_channel,
  DROP COLUMN IF EXISTS delivery_mode;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM communications_messages WHERE status IN ('handed_off', 'unknown')
  ) THEN
    ALTER TABLE communications_messages
      DROP CONSTRAINT IF EXISTS communications_messages_status_check;
    ALTER TABLE communications_messages
      ADD CONSTRAINT communications_messages_status_check
      CHECK (status IN (
        'draft', 'queued', 'sending', 'prepared', 'whatsapp_opened',
        'user_confirmed_sent', 'sent', 'delivered', 'read',
        'failed', 'cancelled', 'undelivered'
      ));
    ALTER TABLE communications_messages
      DROP CONSTRAINT IF EXISTS communications_messages_delivery_state_check;
    ALTER TABLE communications_messages
      ADD CONSTRAINT communications_messages_delivery_state_check
      CHECK (delivery_state IN (
        'draft', 'queued', 'sending', 'prepared', 'whatsapp_opened',
        'user_confirmed_sent', 'sent', 'delivered', 'read',
        'failed', 'cancelled', 'undelivered'
      ));
  END IF;
END $$;
