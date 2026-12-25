-- Migration 0169: Device-Assisted Communication Delivery Architecture
-- Strictly additive & backward-compatible. Never rewrites historical delivery rows
-- to appear device-assisted. Extends communications_messages, communication_delivery_events,
-- and customer_contacts to support Mode A (device-assisted: WhatsApp, SMS, Email) as default
-- alongside optional Mode B (server-side SMTP/Twilio providers).

-- 1. Expand communications_messages status & delivery_state constraints
ALTER TABLE communications_messages
  DROP CONSTRAINT IF EXISTS communications_messages_status_check;

ALTER TABLE communications_messages
  ADD CONSTRAINT communications_messages_status_check
  CHECK (status IN (
    'draft',
    'queued',
    'sending',
    'prepared',
    'whatsapp_opened',
    'handed_off',
    'user_confirmed_sent',
    'unknown',
    'sent',
    'delivered',
    'read',
    'failed',
    'cancelled',
    'undelivered'
  ));

ALTER TABLE communications_messages
  DROP CONSTRAINT IF EXISTS communications_messages_delivery_state_check;

ALTER TABLE communications_messages
  ADD CONSTRAINT communications_messages_delivery_state_check
  CHECK (delivery_state IN (
    'draft',
    'queued',
    'sending',
    'prepared',
    'whatsapp_opened',
    'handed_off',
    'user_confirmed_sent',
    'unknown',
    'sent',
    'delivered',
    'read',
    'failed',
    'cancelled',
    'undelivered'
  ));

-- 2. Additive delivery_mode, handoff metadata, employee confirmation & CC columns.
-- Default for existing historical rows is 'unspecified' so we NEVER falsely label
-- historical records as device-assisted or provider-delivered.
ALTER TABLE communications_messages
  ADD COLUMN IF NOT EXISTS delivery_mode VARCHAR(32) NOT NULL DEFAULT 'unspecified'
    CHECK (delivery_mode IN (
      'device_assisted',
      'provider',
      'manual_record',
      'inbound_provider',
      'unspecified'
    )),
  ADD COLUMN IF NOT EXISTS handoff_channel VARCHAR(24)
    CHECK (handoff_channel IS NULL OR handoff_channel IN ('whatsapp', 'sms', 'email')),
  ADD COLUMN IF NOT EXISTS handoff_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS handoff_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS handoff_metadata_json JSONB NOT NULL DEFAULT '{}'::JSONB,
  ADD COLUMN IF NOT EXISTS confirmed_sent_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS confirmed_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cc_recipients TEXT;

CREATE INDEX IF NOT EXISTS ix_comms_messages_handoff_expiry
  ON communications_messages (company_id, handoff_expires_at ASC)
  WHERE status IN ('handed_off', 'whatsapp_opened') AND handoff_expires_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_comms_messages_delivery_mode
  ON communications_messages (company_id, delivery_mode, created_at DESC);

-- 3. Expand immutable communication_delivery_events event_type constraint
ALTER TABLE communication_delivery_events
  DROP CONSTRAINT IF EXISTS communication_delivery_events_event_type_check;

ALTER TABLE communication_delivery_events
  ADD CONSTRAINT communication_delivery_events_event_type_check
  CHECK (event_type IN (
    'created', 'queued', 'sending', 'prepared', 'whatsapp_opened',
    'handed_off', 'handoff_unknown', 'handoff_fallback_copied', 'handoff_pdf_downloaded',
    'user_confirmed_sent', 'sent', 'delivered', 'read',
    'failed', 'undelivered', 'retried', 'cancelled',
    'inbound_received', 'matched', 'ambiguous_match',
    'assigned', 'resolved', 'approval_updated'
  ));

-- 4. Additive customer_contacts controls (preferred channel, category, per-channel verification, active flag)
ALTER TABLE customer_contacts
  ADD COLUMN IF NOT EXISTS preferred_channel VARCHAR(16)
    CHECK (preferred_channel IS NULL OR preferred_channel IN ('whatsapp', 'sms', 'email')),
  ADD COLUMN IF NOT EXISTS contact_category VARCHAR(32) NOT NULL DEFAULT 'general'
    CHECK (contact_category IN ('general', 'billing', 'production', 'executive', 'procurement', 'marketing')),
  ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS ix_customer_contacts_active
  ON customer_contacts (company_id, customer_id, is_active, is_primary DESC);
