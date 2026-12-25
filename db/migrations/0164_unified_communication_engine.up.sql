-- Migration 0164: Unified Communication Engine & Customer Engagement Platform
-- Strictly additive. Reuses and upgrades communications_messages, communication_templates,
-- communication_consents, customer_contacts, marketing_campaigns, marketing_messages,
-- and customer_interactions without duplicating communication or customer records.

-- 1. Upgrade communications_messages into the canonical central communication record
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
    'user_confirmed_sent',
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
    'user_confirmed_sent',
    'sent',
    'delivered',
    'read',
    'failed',
    'cancelled',
    'undelivered'
  ));

ALTER TABLE communications_messages
  ADD COLUMN IF NOT EXISTS direction VARCHAR(16) NOT NULL DEFAULT 'outbound'
    CHECK (direction IN ('outbound', 'inbound')),
  ADD COLUMN IF NOT EXISTS customer_id BIGINT,
  ADD COLUMN IF NOT EXISTS contact_id BIGINT,
  ADD COLUMN IF NOT EXISTS sender TEXT,
  ADD COLUMN IF NOT EXISTS subject TEXT,
  ADD COLUMN IF NOT EXISTS category VARCHAR(24) NOT NULL DEFAULT 'operational'
    CHECK (category IN ('transactional', 'operational', 'marketing', 'internal')),
  ADD COLUMN IF NOT EXISTS purpose VARCHAR(64) NOT NULL DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS related_entity_type VARCHAR(48),
  ADD COLUMN IF NOT EXISTS related_entity_id BIGINT,
  ADD COLUMN IF NOT EXISTS related_reminder_id BIGINT,
  ADD COLUMN IF NOT EXISTS campaign_id BIGINT,
  ADD COLUMN IF NOT EXISTS template_id BIGINT,
  ADD COLUMN IF NOT EXISTS attachment_refs_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  ADD COLUMN IF NOT EXISTS created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assigned_to_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resolved_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approval_status VARCHAR(24) NOT NULL DEFAULT 'not_required'
    CHECK (approval_status IN ('not_required', 'pending', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS approved_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(200),
  ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  ADD COLUMN IF NOT EXISTS max_retries INTEGER NOT NULL DEFAULT 3 CHECK (max_retries >= 0),
  ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_event_type VARCHAR(48),
  ADD COLUMN IF NOT EXISTS last_event_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS matching_status VARCHAR(24) NOT NULL DEFAULT 'matched'
    CHECK (matching_status IN ('matched', 'unmatched', 'ambiguous', 'resolved_manually')),
  ADD COLUMN IF NOT EXISTS candidate_customer_ids_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  ADD COLUMN IF NOT EXISTS parent_message_id BIGINT,
  ADD COLUMN IF NOT EXISTS ai_generated BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS ai_request_ref VARCHAR(120),
  ADD COLUMN IF NOT EXISTS ai_metadata_json JSONB NOT NULL DEFAULT '{}'::JSONB;

-- Composite uniqueness so child tables can reference (company_id, id)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_communications_messages_company_id'
  ) THEN
    ALTER TABLE communications_messages
      ADD CONSTRAINT uq_communications_messages_company_id UNIQUE (company_id, id);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_comms_messages_idempotency
  ON communications_messages (company_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_comms_messages_customer
  ON communications_messages (company_id, customer_id, created_at DESC)
  WHERE customer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_comms_messages_entity
  ON communications_messages (company_id, related_entity_type, related_entity_id)
  WHERE related_entity_type IS NOT NULL AND related_entity_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_comms_messages_direction_status
  ON communications_messages (company_id, direction, status, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_comms_messages_scheduled
  ON communications_messages (company_id, scheduled_for ASC)
  WHERE status = 'queued' AND scheduled_for IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_comms_messages_retry
  ON communications_messages (company_id, next_retry_at ASC)
  WHERE status = 'failed' AND next_retry_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_comms_messages_campaign
  ON communications_messages (company_id, campaign_id)
  WHERE campaign_id IS NOT NULL;

-- Ensure RLS policy supports WITH CHECK on communications_messages
DROP POLICY IF EXISTS p_comms_messages_isolation ON communications_messages;
CREATE POLICY p_comms_messages_isolation ON communications_messages
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

-- 2. Immutable delivery & lifecycle event log for communications_messages
CREATE TABLE IF NOT EXISTS communication_delivery_events (
  id                BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  company_id        BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  message_id        BIGINT NOT NULL,
  event_type        VARCHAR(48) NOT NULL CHECK (event_type IN (
                      'created', 'queued', 'sending', 'prepared', 'whatsapp_opened',
                      'user_confirmed_sent', 'sent', 'delivered', 'read',
                      'failed', 'undelivered', 'retried', 'cancelled',
                      'inbound_received', 'matched', 'ambiguous_match',
                      'assigned', 'resolved', 'approval_updated'
                    )),
  provider          VARCHAR(64),
  provider_event_id VARCHAR(180),
  provider_status   VARCHAR(64),
  detail            TEXT,
  payload_json      JSONB NOT NULL DEFAULT '{}'::JSONB,
  actor_user_id     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  occurred_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_comm_events_message
    FOREIGN KEY (company_id, message_id) REFERENCES communications_messages(company_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_comm_delivery_events_provider_event
  ON communication_delivery_events (company_id, message_id, provider_event_id)
  WHERE provider_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_comm_delivery_events_message
  ON communication_delivery_events (company_id, message_id, occurred_at ASC, id ASC);

CREATE OR REPLACE FUNCTION trg_comm_delivery_events_immutable()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'communication_delivery_events records are immutable';
END;
$$;

DROP TRIGGER IF EXISTS trg_comm_delivery_events_no_update ON communication_delivery_events;
CREATE TRIGGER trg_comm_delivery_events_no_update
  BEFORE UPDATE ON communication_delivery_events
  FOR EACH ROW EXECUTE FUNCTION trg_comm_delivery_events_immutable();

DROP TRIGGER IF EXISTS trg_comm_delivery_events_no_delete ON communication_delivery_events;
CREATE TRIGGER trg_comm_delivery_events_no_delete
  BEFORE DELETE ON communication_delivery_events
  FOR EACH ROW EXECUTE FUNCTION trg_comm_delivery_events_immutable();

ALTER TABLE communication_delivery_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE communication_delivery_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_comm_delivery_events_isolation ON communication_delivery_events;
CREATE POLICY p_comm_delivery_events_isolation ON communication_delivery_events
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

-- 3. Upgrade communication_templates
ALTER TABLE communication_templates
  ADD COLUMN IF NOT EXISTS category VARCHAR(24) NOT NULL DEFAULT 'operational'
    CHECK (category IN ('transactional', 'operational', 'marketing', 'internal')),
  ADD COLUMN IF NOT EXISTS purpose VARCHAR(64),
  ADD COLUMN IF NOT EXISTS subject TEXT,
  ADD COLUMN IF NOT EXISTS requires_approval BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL;

DROP POLICY IF EXISTS p_communication_templates_isolation ON communication_templates;
CREATE POLICY p_communication_templates_isolation ON communication_templates
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

-- 4. Upgrade customer_contacts with category routing & preferences
ALTER TABLE customer_contacts
  ADD COLUMN IF NOT EXISTS language_pref VARCHAR(16) NOT NULL DEFAULT 'en',
  ADD COLUMN IF NOT EXISTS notify_transactional BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS notify_financial BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS notify_production BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS notify_marketing BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;

-- Primary contacts default to receiving financial notifications only if none are configured yet.
UPDATE customer_contacts
   SET notify_financial = TRUE
 WHERE is_primary = TRUE AND notify_financial = FALSE;

-- 5. Upgrade communication_consents with contact scope, withdrawal timestamp & audit evidence
ALTER TABLE communication_consents
  ADD COLUMN IF NOT EXISTS contact_id BIGINT,
  ADD COLUMN IF NOT EXISTS withdrawn_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS recorded_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS evidence_note TEXT;

DROP POLICY IF EXISTS p_communication_consents_isolation ON communication_consents;
CREATE POLICY p_communication_consents_isolation ON communication_consents
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

DROP POLICY IF EXISTS p_communication_preferences_isolation ON communication_preferences;
CREATE POLICY p_communication_preferences_isolation ON communication_preferences
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

DROP POLICY IF EXISTS p_communication_suppressions_isolation ON communication_suppressions;
CREATE POLICY p_communication_suppressions_isolation ON communication_suppressions
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

-- 6. Reusable Customer Segments for Marketing & Retention
CREATE TABLE IF NOT EXISTS communication_segments (
  id             BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  company_id     BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name           VARCHAR(120) NOT NULL,
  description    TEXT,
  criteria_json  JSONB NOT NULL DEFAULT '{}'::JSONB,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_by     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_comm_segments_company_name UNIQUE (company_id, name),
  CONSTRAINT uq_comm_segments_company_id UNIQUE (company_id, id)
);

DROP TRIGGER IF EXISTS trg_comm_segments_updated_at ON communication_segments;
CREATE TRIGGER trg_comm_segments_updated_at
  BEFORE UPDATE ON communication_segments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE communication_segments ENABLE ROW LEVEL SECURITY;
ALTER TABLE communication_segments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_comm_segments_isolation ON communication_segments;
CREATE POLICY p_comm_segments_isolation ON communication_segments
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

-- 7. Upgrade marketing_campaigns & marketing_messages to connect cleanly to central engine
ALTER TABLE marketing_campaigns
  DROP CONSTRAINT IF EXISTS marketing_campaigns_status_check;

ALTER TABLE marketing_campaigns
  ADD CONSTRAINT marketing_campaigns_status_check
  CHECK (status IN ('draft', 'pending_approval', 'scheduled', 'dispatched', 'completed', 'cancelled'));

ALTER TABLE marketing_campaigns
  ADD COLUMN IF NOT EXISTS subject TEXT,
  ADD COLUMN IF NOT EXISTS segment_id BIGINT,
  ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approval_status VARCHAR(24) NOT NULL DEFAULT 'not_required'
    CHECK (approval_status IN ('not_required', 'pending', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS approved_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivered_count INTEGER NOT NULL DEFAULT 0 CHECK (delivered_count >= 0),
  ADD COLUMN IF NOT EXISTS failed_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  ADD COLUMN IF NOT EXISTS skipped_consent_count INTEGER NOT NULL DEFAULT 0 CHECK (skipped_consent_count >= 0),
  ADD COLUMN IF NOT EXISTS attributed_revenue NUMERIC(19,4) NOT NULL DEFAULT 0.0000 CHECK (attributed_revenue >= 0),
  ADD COLUMN IF NOT EXISTS rate_limit_per_min INTEGER NOT NULL DEFAULT 30 CHECK (rate_limit_per_min >= 1);

ALTER TABLE marketing_messages
  ADD COLUMN IF NOT EXISTS communication_message_id BIGINT;

CREATE INDEX IF NOT EXISTS ix_marketing_messages_comm_msg
  ON marketing_messages (company_id, communication_message_id)
  WHERE communication_message_id IS NOT NULL;

-- 8. Operational Reminders & Follow-ups (separate from message records!)
CREATE TABLE IF NOT EXISTS communication_reminders (
  id                       BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  company_id               BIGINT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  customer_id              BIGINT,
  related_entity_type      VARCHAR(48),
  related_entity_id        BIGINT,
  related_entity_ref       VARCHAR(80),
  category                 VARCHAR(40) NOT NULL DEFAULT 'follow_up'
                           CHECK (category IN (
                             'invoice', 'outstanding_balance', 'customer_advance',
                             'quotation', 'sales_order', 'delivery_note',
                             'production_job', 'complaint', 'follow_up'
                           )),
  title                    VARCHAR(200) NOT NULL,
  description              TEXT,
  due_date                 DATE NOT NULL,
  snoozed_until            TIMESTAMPTZ,
  assigned_to_user_id      BIGINT REFERENCES users(id) ON DELETE SET NULL,
  priority                 VARCHAR(16) NOT NULL DEFAULT 'normal'
                           CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status                   VARCHAR(20) NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending', 'in_progress', 'completed', 'snoozed', 'cancelled')),
  recurrence_rule          VARCHAR(32),
  escalated_at             TIMESTAMPTZ,
  escalated_to_user_id     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  completion_notes         TEXT,
  resolution_outcome       VARCHAR(120),
  completed_at             TIMESTAMPTZ,
  completed_by             BIGINT REFERENCES users(id) ON DELETE SET NULL,
  communication_message_id BIGINT,
  auto_generated           BOOLEAN NOT NULL DEFAULT FALSE,
  idempotency_key          VARCHAR(200),
  created_by               BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_comm_reminders_company_id UNIQUE (company_id, id),
  CONSTRAINT fk_comm_reminders_customer
    FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id) ON DELETE SET NULL,
  CONSTRAINT fk_comm_reminders_comm_msg
    FOREIGN KEY (company_id, communication_message_id) REFERENCES communications_messages(company_id, id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_comm_reminders_idempotency
  ON communication_reminders (company_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_comm_reminders_due
  ON communication_reminders (company_id, status, due_date ASC);

CREATE INDEX IF NOT EXISTS ix_comm_reminders_customer
  ON communication_reminders (company_id, customer_id, created_at DESC)
  WHERE customer_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_comm_reminders_updated_at ON communication_reminders;
CREATE TRIGGER trg_comm_reminders_updated_at
  BEFORE UPDATE ON communication_reminders
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE communication_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE communication_reminders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS p_comm_reminders_isolation ON communication_reminders;
CREATE POLICY p_comm_reminders_isolation ON communication_reminders
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

-- 9. Expand customer_interactions types for full unified Activity Log
ALTER TABLE customer_interactions
  DROP CONSTRAINT IF EXISTS customer_interactions_interaction_type_check;

ALTER TABLE customer_interactions
  ADD CONSTRAINT customer_interactions_interaction_type_check
  CHECK (interaction_type IN (
    'call', 'visit', 'email', 'whatsapp', 'meeting', 'note',
    'follow_up', 'complaint', 'enquiry',
    'sales_discussion', 'commitment', 'account_management', 'follow_up_outcome'
  ));

ALTER TABLE customer_interactions
  ADD COLUMN IF NOT EXISTS contact_id BIGINT,
  ADD COLUMN IF NOT EXISTS outcome VARCHAR(160),
  ADD COLUMN IF NOT EXISTS reminder_id BIGINT;

-- Grants / lockdown matching migration 0160
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE communication_delivery_events, communication_segments, communication_reminders FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE communication_delivery_events, communication_segments, communication_reminders FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pms_app_role') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE communication_segments, communication_reminders TO pms_app_role';
    EXECUTE 'GRANT SELECT, INSERT ON TABLE communication_delivery_events TO pms_app_role';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO pms_app_role';
  END IF;
END $$;
