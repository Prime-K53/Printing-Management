-- Down migration 0164: rollback Unified Communication Engine additions
DROP TABLE IF EXISTS communication_reminders;
DROP TABLE IF EXISTS communication_segments;
DROP TABLE IF EXISTS communication_delivery_events;
DROP FUNCTION IF EXISTS trg_comm_delivery_events_immutable();

ALTER TABLE customer_interactions
  DROP COLUMN IF EXISTS contact_id,
  DROP COLUMN IF EXISTS outcome,
  DROP COLUMN IF EXISTS reminder_id;

ALTER TABLE marketing_messages
  DROP COLUMN IF EXISTS communication_message_id;

ALTER TABLE marketing_campaigns
  DROP COLUMN IF EXISTS subject,
  DROP COLUMN IF EXISTS segment_id,
  DROP COLUMN IF EXISTS scheduled_for,
  DROP COLUMN IF EXISTS approval_status,
  DROP COLUMN IF EXISTS approved_by,
  DROP COLUMN IF EXISTS approved_at,
  DROP COLUMN IF EXISTS delivered_count,
  DROP COLUMN IF EXISTS failed_count,
  DROP COLUMN IF EXISTS skipped_consent_count,
  DROP COLUMN IF EXISTS attributed_revenue,
  DROP COLUMN IF EXISTS rate_limit_per_min;

ALTER TABLE communication_consents
  DROP COLUMN IF EXISTS contact_id,
  DROP COLUMN IF EXISTS withdrawn_at,
  DROP COLUMN IF EXISTS recorded_by,
  DROP COLUMN IF EXISTS evidence_note;

ALTER TABLE customer_contacts
  DROP COLUMN IF EXISTS language_pref,
  DROP COLUMN IF EXISTS notify_transactional,
  DROP COLUMN IF EXISTS notify_financial,
  DROP COLUMN IF EXISTS notify_production,
  DROP COLUMN IF EXISTS notify_marketing,
  DROP COLUMN IF EXISTS is_verified,
  DROP COLUMN IF EXISTS verified_at;

ALTER TABLE communication_templates
  DROP COLUMN IF EXISTS category,
  DROP COLUMN IF EXISTS purpose,
  DROP COLUMN IF EXISTS subject,
  DROP COLUMN IF EXISTS requires_approval,
  DROP COLUMN IF EXISTS updated_by;

ALTER TABLE communications_messages
  DROP COLUMN IF EXISTS direction,
  DROP COLUMN IF EXISTS customer_id,
  DROP COLUMN IF EXISTS contact_id,
  DROP COLUMN IF EXISTS sender,
  DROP COLUMN IF EXISTS subject,
  DROP COLUMN IF EXISTS category,
  DROP COLUMN IF EXISTS purpose,
  DROP COLUMN IF EXISTS related_entity_type,
  DROP COLUMN IF EXISTS related_entity_id,
  DROP COLUMN IF EXISTS related_reminder_id,
  DROP COLUMN IF EXISTS campaign_id,
  DROP COLUMN IF EXISTS template_id,
  DROP COLUMN IF EXISTS attachment_refs_json,
  DROP COLUMN IF EXISTS created_by,
  DROP COLUMN IF EXISTS assigned_to_user_id,
  DROP COLUMN IF EXISTS resolved_at,
  DROP COLUMN IF EXISTS resolved_by,
  DROP COLUMN IF EXISTS approval_status,
  DROP COLUMN IF EXISTS approved_by,
  DROP COLUMN IF EXISTS approved_at,
  DROP COLUMN IF EXISTS scheduled_for,
  DROP COLUMN IF EXISTS idempotency_key,
  DROP COLUMN IF EXISTS retry_count,
  DROP COLUMN IF EXISTS max_retries,
  DROP COLUMN IF EXISTS next_retry_at,
  DROP COLUMN IF EXISTS delivered_at,
  DROP COLUMN IF EXISTS read_at,
  DROP COLUMN IF EXISTS last_event_type,
  DROP COLUMN IF EXISTS last_event_at,
  DROP COLUMN IF EXISTS matching_status,
  DROP COLUMN IF EXISTS candidate_customer_ids_json,
  DROP COLUMN IF EXISTS parent_message_id,
  DROP COLUMN IF EXISTS ai_generated,
  DROP COLUMN IF EXISTS ai_request_ref,
  DROP COLUMN IF EXISTS ai_metadata_json;
