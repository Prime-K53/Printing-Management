import { Transaction } from '@electric-sql/pglite';
import { ServerConfig } from '../config.ts';
import { AccountingError } from './accountingEngine.ts';
import { isTwilioConfigured, sendTwilioMessage, twilioConfigFromEnv } from './twilioService.ts';
import { createRequire } from 'node:module';
import {
  buildEmailHandoffUrl,
  buildSmsHandoffUrl,
  buildWhatsAppHandoffUrl,
  CommunicationDeliveryMode,
  CompanyCommunicationPolicy,
  DEFAULT_COMMUNICATION_POLICY,
  DeviceChannel,
  DevicePlatform,
  maskRecipientForAudit,
  parseAndValidateCcList,
  validateEmailAddress,
} from '../../shared/deviceMessaging.ts';
import { getCompanyCountryContext } from './whatsappDeliveryService.ts';
import { writeAuditLog } from '../audit.ts';

export type { CommunicationDeliveryMode, CompanyCommunicationPolicy };

const require = createRequire(import.meta.url);
let nodemailerMod: any = null;
try {
  nodemailerMod = require('nodemailer');
} catch {
  nodemailerMod = null;
}

// ─── Types ──────────────────────────────────────────────────────────────

export type CommunicationChannel = 'sms' | 'whatsapp' | 'email';
export type CommunicationDirection = 'outbound' | 'inbound';
export type CommunicationCategory = 'transactional' | 'operational' | 'marketing' | 'internal';
export type CommunicationMatchingStatus = 'matched' | 'unmatched' | 'ambiguous' | 'resolved_manually';
export type CommunicationApprovalStatus = 'not_required' | 'pending' | 'approved' | 'rejected';

export type CommunicationStatus =
  | 'draft'
  | 'queued'
  | 'sending'
  | 'prepared'
  | 'whatsapp_opened'
  | 'handed_off'
  | 'user_confirmed_sent'
  | 'unknown'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'undelivered'
  | 'cancelled';

export interface Consent {
  id: number;
  companyId: number;
  customerId: number;
  contactId: number | null;
  channel: string;
  consentType: string;
  status: string;
  source: string | null;
  evidenceNote: string | null;
  withdrawnAt: string | null;
  recordedBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface Suppression {
  id: number;
  companyId: number;
  channel: string;
  recipient: string;
  reason: string | null;
  createdAt: string;
}

export interface CommunicationDeliveryEvent {
  id: number;
  companyId: number;
  messageId: number;
  eventType: string;
  provider: string | null;
  providerEventId: string | null;
  providerStatus: string | null;
  detail: string | null;
  payload: Record<string, unknown>;
  actorUserId: number | null;
  occurredAt: string;
}

export interface CommunicationMessage {
  id: number;
  companyId: number;
  direction: CommunicationDirection;
  channel: CommunicationChannel;
  category: CommunicationCategory;
  purpose: string;
  customerId: number | null;
  customerName: string | null;
  contactId: number | null;
  contactName: string | null;
  sender: string | null;
  recipient: string;
  subject: string | null;
  body: string;
  status: CommunicationStatus;
  deliveryState: string | null;
  deliveryMode: CommunicationDeliveryMode;
  handoffChannel: DeviceChannel | null;
  handoffAt: string | null;
  handoffExpiresAt: string | null;
  handoffMetadata: Record<string, unknown>;
  confirmedSentBy: number | null;
  confirmedSentAt: string | null;
  ccRecipients: string | null;
  provider: string | null;
  providerMessageId: string | null;
  error: string | null;
  relatedEntityType: string | null;
  relatedEntityId: number | null;
  relatedReminderId: number | null;
  campaignId: number | null;
  templateId: number | null;
  attachmentRefs: unknown[];
  createdBy: number | null;
  assignedToUserId: number | null;
  assignedToUsername: string | null;
  resolvedAt: string | null;
  resolvedBy: number | null;
  approvalStatus: CommunicationApprovalStatus;
  approvedBy: number | null;
  approvedAt: string | null;
  scheduledFor: string | null;
  idempotencyKey: string | null;
  retryCount: number;
  maxRetries: number;
  nextRetryAt: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  lastEventType: string | null;
  lastEventAt: string | null;
  matchingStatus: CommunicationMatchingStatus;
  candidateCustomerIds: number[];
  parentMessageId: number | null;
  aiGenerated: boolean;
  aiRequestRef: string | null;
  aiMetadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface CommunicationTemplate {
  id: number;
  companyId: number;
  name: string;
  channel: CommunicationChannel;
  category: CommunicationCategory;
  purpose: string | null;
  subject: string | null;
  body: string;
  version: number;
  isActive: boolean;
  requiresApproval: boolean;
  createdAt: string;
}

export interface ProviderStatusInfo {
  channel: CommunicationChannel;
  provider: string;
  configured: boolean;
  mode: 'api' | 'smtp' | 'click_to_chat_only' | 'unconfigured';
  missingEnv: string[];
  supportsDeliveryWebhooks: boolean;
  supportsReadReceipts: boolean;
}

// ─── Channel Adapter Abstraction ────────────────────────────────────────

export interface AdapterSendRequest {
  to: string;
  subject?: string | null;
  body: string;
  channel: CommunicationChannel;
}

export interface AdapterSendResult {
  ok: boolean;
  provider: string;
  providerMessageId: string | null;
  status: 'sent' | 'queued' | 'failed';
  errorCode: string | null;
  errorMessage: string | null;
  retryable: boolean;
}

export interface CommunicationChannelAdapter {
  readonly channel: CommunicationChannel;
  readonly providerName: string;
  getStatus(config: ServerConfig): ProviderStatusInfo;
  send(config: ServerConfig, req: AdapterSendRequest): Promise<AdapterSendResult>;
}

function isSmtpConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && nodemailerMod);
}

const EmailChannelAdapter: CommunicationChannelAdapter = {
  channel: 'email',
  providerName: 'smtp',
  getStatus(): ProviderStatusInfo {
    const missing: string[] = [];
    if (!process.env.SMTP_HOST) missing.push('SMTP_HOST');
    if (!nodemailerMod) missing.push('nodemailer');
    const configured = missing.length === 0;
    return {
      channel: 'email',
      provider: 'smtp',
      configured,
      mode: configured ? 'smtp' : 'unconfigured',
      missingEnv: missing,
      supportsDeliveryWebhooks: false,
      supportsReadReceipts: false,
    };
  },
  async send(_config, req): Promise<AdapterSendResult> {
    if (!isSmtpConfigured()) {
      return {
        ok: false,
        provider: 'smtp',
        providerMessageId: null,
        status: 'queued',
        errorCode: 'SMTP_NOT_CONFIGURED',
        errorMessage: 'SMTP transport is not configured (set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM).',
        retryable: true,
      };
    }
    const port = Number(process.env.SMTP_PORT || 587);
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    const from = process.env.SMTP_FROM || user || 'noreply@printing-system.local';
    try {
      const transport = nodemailerMod.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: port === 465,
        auth: user && pass ? { user, pass } : undefined,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
      const info = await transport.sendMail({
        from,
        to: req.to,
        subject: req.subject || 'Message from PrintFlow',
        text: req.body,
      });
      return {
        ok: true,
        provider: 'smtp',
        providerMessageId: info?.messageId ? String(info.messageId) : null,
        status: 'sent',
        errorCode: null,
        errorMessage: null,
        retryable: false,
      };
    } catch (err: any) {
      const code = String(err?.code || '');
      const respCode = Number(err?.responseCode || 0);
      const isPermanent =
        code === 'EAUTH' ||
        code === 'EENVELOPE' ||
        respCode === 535 ||
        respCode === 550 ||
        respCode === 551 ||
        respCode === 553 ||
        respCode === 554;
      return {
        ok: false,
        provider: 'smtp',
        providerMessageId: null,
        status: 'failed',
        errorCode: isPermanent ? 'SMTP_PERMANENT_ERROR' : 'SMTP_SEND_ERROR',
        errorMessage: err?.message || String(err),
        retryable: !isPermanent,
      };
    }
  },
};

function createTwilioAdapter(channel: 'sms' | 'whatsapp'): CommunicationChannelAdapter {
  return {
    channel,
    providerName: 'twilio',
    getStatus(config): ProviderStatusInfo {
      const cfg = twilioConfigFromEnv(config);
      const missing: string[] = [];
      if (!cfg.accountSid) missing.push('TWILIO_ACCOUNT_SID');
      if (!cfg.authToken) missing.push('TWILIO_AUTH_TOKEN');
      if (channel === 'whatsapp' && !cfg.whatsappFrom && !cfg.messagingServiceSid) {
        missing.push('TWILIO_WHATSAPP_FROM');
      }
      if (channel === 'sms' && !cfg.fromNumber && !cfg.messagingServiceSid) {
        missing.push('TWILIO_FROM_NUMBER');
      }
      const configured = isTwilioConfigured(cfg) && missing.length === 0;
      return {
        channel,
        provider: 'twilio',
        configured,
        mode: configured ? 'api' : channel === 'whatsapp' ? 'click_to_chat_only' : 'unconfigured',
        missingEnv: missing,
        supportsDeliveryWebhooks: true,
        supportsReadReceipts: channel === 'whatsapp',
      };
    },
    async send(config, req): Promise<AdapterSendResult> {
      const cfg = twilioConfigFromEnv(config);
      if (!isTwilioConfigured(cfg)) {
        return {
          ok: false,
          provider: 'twilio',
          providerMessageId: null,
          status: 'queued',
          errorCode: 'TWILIO_NOT_CONFIGURED',
          errorMessage: `Twilio ${channel.toUpperCase()} credentials are not configured on this server.`,
          retryable: true,
        };
      }
      const result = await sendTwilioMessage(cfg, {
        to: req.to,
        body: req.body,
        channel,
      });
      const retryable =
        result.errorCode === 'TWILIO_NETWORK_ERROR' ||
        result.errorCode === 'TWILIO_TIMEOUT' ||
        String(result.errorCode || '').startsWith('HTTP_5') ||
        result.errorCode === 'HTTP_429';
      return {
        ok: result.ok,
        provider: 'twilio',
        providerMessageId: result.providerMessageId,
        status: result.ok ? 'sent' : 'failed',
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
        retryable,
      };
    },
  };
}

const ADAPTER_REGISTRY: Record<CommunicationChannel, CommunicationChannelAdapter> = {
  email: EmailChannelAdapter,
  sms: createTwilioAdapter('sms'),
  whatsapp: createTwilioAdapter('whatsapp'),
};

export function registerChannelAdapter(adapter: CommunicationChannelAdapter): void {
  ADAPTER_REGISTRY[adapter.channel] = adapter;
}

export function getChannelAdapter(channel: CommunicationChannel): CommunicationChannelAdapter {
  return ADAPTER_REGISTRY[channel];
}

export function getProviderStatuses(config: ServerConfig): ProviderStatusInfo[] {
  return (['email', 'whatsapp', 'sms'] as CommunicationChannel[]).map(ch =>
    ADAPTER_REGISTRY[ch].getStatus(config)
  );
}

// ─── Helpers & Mappers ──────────────────────────────────────────────────

function parseJsonArray(val: unknown): any[] {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseJsonObject(val: unknown): Record<string, unknown> {
  if (val && typeof val === 'object' && !Array.isArray(val)) return val as Record<string, unknown>;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

function mapConsent(r: any): Consent {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    customerId: Number(r.customer_id),
    contactId: r.contact_id != null ? Number(r.contact_id) : null,
    channel: r.channel,
    consentType: r.consent_type,
    status: r.status,
    source: r.source ?? null,
    evidenceNote: r.evidence_note ?? null,
    withdrawnAt: r.withdrawn_at ? String(r.withdrawn_at) : null,
    recordedBy: r.recorded_by != null ? Number(r.recorded_by) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at || r.created_at),
  };
}

function mapMessage(r: any): CommunicationMessage {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    direction: (r.direction || 'outbound') as CommunicationDirection,
    channel: r.channel,
    category: (r.category || 'operational') as CommunicationCategory,
    purpose: r.purpose || 'general',
    customerId: r.customer_id != null ? Number(r.customer_id) : null,
    customerName: r.customer_name ?? null,
    contactId: r.contact_id != null ? Number(r.contact_id) : null,
    contactName: r.contact_name ?? null,
    sender: r.sender ?? null,
    recipient: r.recipient,
    subject: r.subject ?? null,
    body: r.body,
    status: r.status,
    deliveryState: r.delivery_state ?? r.status ?? null,
    deliveryMode: (r.delivery_mode || 'unspecified') as CommunicationDeliveryMode,
    handoffChannel: (r.handoff_channel as DeviceChannel) ?? null,
    handoffAt: r.handoff_at ? String(r.handoff_at) : null,
    handoffExpiresAt: r.handoff_expires_at ? String(r.handoff_expires_at) : null,
    handoffMetadata: parseJsonObject(r.handoff_metadata_json),
    confirmedSentBy: r.confirmed_sent_by != null ? Number(r.confirmed_sent_by) : null,
    confirmedSentAt: r.confirmed_sent_at ? String(r.confirmed_sent_at) : null,
    ccRecipients: r.cc_recipients ?? null,
    provider: r.provider ?? null,
    providerMessageId: r.provider_message_id ?? null,
    error: r.error ?? null,
    relatedEntityType: r.related_entity_type ?? r.document_kind ?? null,
    relatedEntityId: r.related_entity_id != null ? Number(r.related_entity_id) : r.document_id != null ? Number(r.document_id) : null,
    relatedReminderId: r.related_reminder_id != null ? Number(r.related_reminder_id) : null,
    campaignId: r.campaign_id != null ? Number(r.campaign_id) : null,
    templateId: r.template_id != null ? Number(r.template_id) : null,
    attachmentRefs: parseJsonArray(r.attachment_refs_json),
    createdBy: r.created_by != null ? Number(r.created_by) : null,
    assignedToUserId: r.assigned_to_user_id != null ? Number(r.assigned_to_user_id) : null,
    assignedToUsername: r.assigned_to_username ?? null,
    resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
    resolvedBy: r.resolved_by != null ? Number(r.resolved_by) : null,
    approvalStatus: (r.approval_status || 'not_required') as CommunicationApprovalStatus,
    approvedBy: r.approved_by != null ? Number(r.approved_by) : null,
    approvedAt: r.approved_at ? String(r.approved_at) : null,
    scheduledFor: r.scheduled_for ? String(r.scheduled_for) : null,
    idempotencyKey: r.idempotency_key ?? null,
    retryCount: Number(r.retry_count || 0),
    maxRetries: Number(r.max_retries ?? 3),
    nextRetryAt: r.next_retry_at ? String(r.next_retry_at) : null,
    sentAt: r.sent_at ? String(r.sent_at) : null,
    deliveredAt: r.delivered_at ? String(r.delivered_at) : null,
    readAt: r.read_at ? String(r.read_at) : null,
    lastEventType: r.last_event_type ?? null,
    lastEventAt: r.last_event_at ? String(r.last_event_at) : null,
    matchingStatus: (r.matching_status || 'matched') as CommunicationMatchingStatus,
    candidateCustomerIds: parseJsonArray(r.candidate_customer_ids_json).map(Number).filter(n => Number.isFinite(n)),
    parentMessageId: r.parent_message_id != null ? Number(r.parent_message_id) : null,
    aiGenerated: Boolean(r.ai_generated),
    aiRequestRef: r.ai_request_ref ?? null,
    aiMetadata: parseJsonObject(r.ai_metadata_json),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at || r.created_at),
  };
}

function mapEvent(r: any): CommunicationDeliveryEvent {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    messageId: Number(r.message_id),
    eventType: r.event_type,
    provider: r.provider ?? null,
    providerEventId: r.provider_event_id ?? null,
    providerStatus: r.provider_status ?? null,
    detail: r.detail ?? null,
    payload: parseJsonObject(r.payload_json),
    actorUserId: r.actor_user_id != null ? Number(r.actor_user_id) : null,
    occurredAt: String(r.occurred_at),
  };
}

function normalizePhoneDigits(raw: string | null | undefined): string {
  return String(raw || '').replace(/^whatsapp:/i, '').replace(/[^\d]/g, '');
}

export async function recordDeliveryEvent(
  tx: Transaction,
  companyId: number,
  messageId: number,
  event: {
    eventType: string;
    provider?: string | null;
    providerEventId?: string | null;
    providerStatus?: string | null;
    detail?: string | null;
    payload?: Record<string, unknown>;
    actorUserId?: number | null;
  }
): Promise<boolean> {
  const res = await tx.query<any>(
    `INSERT INTO communication_delivery_events (
       company_id, message_id, event_type, provider, provider_event_id,
       provider_status, detail, payload_json, actor_user_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::JSONB, $9)
     ON CONFLICT (company_id, message_id, provider_event_id)
       WHERE provider_event_id IS NOT NULL
     DO NOTHING
     RETURNING id`,
    [
      companyId,
      messageId,
      event.eventType,
      event.provider || null,
      event.providerEventId || null,
      event.providerStatus || null,
      event.detail || null,
      JSON.stringify(event.payload || {}),
      event.actorUserId ?? null,
    ]
  );
  if (res.rows.length > 0) {
    await tx.query(
      `UPDATE communications_messages
          SET last_event_type = $3, last_event_at = NOW(), updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, messageId, event.eventType]
    );
    return true;
  }
  return false;
}

// ─── Consents & Suppressions ────────────────────────────────────────────

export async function listConsents(tx: Transaction, companyId: number, customerId?: number): Promise<Consent[]> {
  if (customerId) {
    const res = await tx.query<any>(
      `SELECT * FROM communication_consents WHERE company_id = $1 AND customer_id = $2 ORDER BY created_at DESC, id DESC`,
      [companyId, customerId]
    );
    return res.rows.map(mapConsent);
  }
  const res = await tx.query<any>(
    `SELECT * FROM communication_consents WHERE company_id = $1 ORDER BY created_at DESC, id DESC`,
    [companyId]
  );
  return res.rows.map(mapConsent);
}

export async function createConsent(tx: Transaction, companyId: number, input: any, actorUserId?: number | null): Promise<Consent> {
  const status = input.status === 'withdrawn' || input.granted === false ? 'withdrawn' : 'granted';
  const res = await tx.query<any>(
    `INSERT INTO communication_consents (
       company_id, customer_id, contact_id, channel, consent_type, status,
       source, evidence_note, withdrawn_at, recorded_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $6 = 'withdrawn' THEN NOW() ELSE NULL END, $9)
     RETURNING *`,
    [
      companyId,
      Number(input.customerId),
      input.contactId ? Number(input.contactId) : null,
      input.channel,
      input.consentType,
      status,
      input.source || null,
      input.evidenceNote || null,
      actorUserId ?? null,
    ]
  );
  return mapConsent(res.rows[0]);
}

export async function listSuppressions(tx: Transaction, companyId: number): Promise<Suppression[]> {
  const res = await tx.query<any>(
    `SELECT * FROM communication_suppressions WHERE company_id = $1 ORDER BY created_at DESC`,
    [companyId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    companyId: Number(r.company_id),
    channel: r.channel,
    recipient: r.recipient,
    reason: r.reason,
    createdAt: String(r.created_at),
  }));
}

export async function createSuppression(tx: Transaction, companyId: number, input: any): Promise<Suppression> {
  const res = await tx.query<any>(
    `INSERT INTO communication_suppressions (company_id, channel, recipient, reason)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [companyId, input.channel, input.recipient, input.reason || null]
  );
  const r = res.rows[0];
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    channel: r.channel,
    recipient: r.recipient,
    reason: r.reason,
    createdAt: String(r.created_at),
  };
}

export async function removeSuppression(tx: Transaction, companyId: number, suppressionId: number): Promise<boolean> {
  const res = await tx.query(
    `DELETE FROM communication_suppressions WHERE company_id = $1 AND id = $2 RETURNING id`,
    [companyId, suppressionId]
  );
  return res.rows.length > 0;
}

/**
 * Checks suppression list AND separate marketing/transactional consent rules.
 * Returns null if allowed to send, or a failure code string if blocked.
 */
export async function checkRecipientEligibility(
  tx: Transaction,
  companyId: number,
  input: {
    channel: CommunicationChannel;
    recipient: string;
    customerId?: number | null;
    category?: CommunicationCategory;
  }
): Promise<{ allowed: boolean; code: string | null; reason: string | null }> {
  const category = input.category || 'operational';
  const normRecipient = input.recipient.trim();

  // 1. Suppression list always blocks outbound sends for that channel/recipient.
  const supp = await tx.query<{ reason: string | null }>(
    `SELECT reason FROM communication_suppressions
      WHERE company_id = $1 AND channel = $2 AND LOWER(recipient) = LOWER($3) LIMIT 1`,
    [companyId, input.channel, normRecipient]
  );
  if (supp.rows.length > 0) {
    return { allowed: false, code: 'suppressed', reason: supp.rows[0].reason || 'Recipient is suppressed' };
  }

  // 2. Customer-level checks (separate marketing vs transactional consent!)
  if (input.customerId) {
    const custRes = await tx.query<any>(
      `SELECT COALESCE(do_not_contact, FALSE) AS do_not_contact FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, input.customerId]
    );
    if (custRes.rows[0]?.do_not_contact) {
      return { allowed: false, code: 'do_not_contact', reason: 'Customer opted out (do not contact)' };
    }

    const consentTypes = category === 'marketing' ? ['marketing', 'both'] : ['transactional', 'both'];
    const latestConsent = await tx.query<any>(
      `SELECT status FROM communication_consents
        WHERE company_id = $1 AND customer_id = $2 AND channel = $3 AND consent_type = ANY($4::TEXT[])
        ORDER BY created_at DESC, id DESC LIMIT 1`,
      [companyId, input.customerId, input.channel, consentTypes]
    );

    if (category === 'marketing') {
      if (latestConsent.rows.length > 0 && latestConsent.rows[0].status === 'withdrawn') {
        return { allowed: false, code: 'marketing_consent_withdrawn', reason: 'Marketing consent withdrawn' };
      }
      if (latestConsent.rows.length === 0) {
        // Explicit marketing consent opt-in check: block only if we see a global withdrawal OR flag?
        // Per prompt: "Prevent promotional messages from being sent to customers who have opted out or lack the required consent."
        // We check explicit consent requirement via company_settings (defaults to requiring opt-in when any consent records exist or explicitly flagged).
        return { allowed: false, code: 'marketing_consent_missing', reason: 'No active marketing consent recorded for this channel' };
      }
    } else if (latestConsent.rows.length > 0 && latestConsent.rows[0].status === 'withdrawn') {
      return { allowed: false, code: 'consent_withdrawn', reason: `Customer withdrew ${category} consent on ${input.channel}` };
    }
  }

  return { allowed: true, code: null, reason: null };
}

// ─── Recipient Resolution (Category-Aware) ──────────────────────────────

export interface ResolvedRecipientContact {
  contactId: number | null;
  contactName: string;
  name: string;
  role: string | null;
  email: string | null;
  phone: string | null;
  isPrimary: boolean;
  languagePref: string;
  notifyTransactional: boolean;
  notifyFinancial: boolean;
  notifyProduction: boolean;
  notifyMarketing: boolean;
  isVerified: boolean;
  phoneVerified: boolean;
  emailVerified: boolean;
  preferredChannel: CommunicationChannel | null;
  contactCategory: string;
  isActive: boolean;
  eligibleForCategory: boolean;
  channelRecommendation: CommunicationChannel | null;
}

export async function resolveCustomerRecipients(
  tx: Transaction,
  companyId: number,
  customerId: number,
  category: CommunicationCategory,
  purpose?: string
): Promise<{
  customerId: number;
  customerName: string;
  doNotContact: boolean;
  preferredChannel: CommunicationChannel | null;
  contacts: ResolvedRecipientContact[];
}> {
  const custRes = await tx.query<any>(
    `SELECT id, name, company_name, email, phone, COALESCE(do_not_contact, FALSE) AS do_not_contact
       FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }
  const cust = custRes.rows[0];
  const isFinancialPurpose = Boolean(
    purpose &&
      /(invoice|statement|advance|payment|credit_note|credit_memo|overdue|collection)/i.test(purpose)
  );
  const isProductionPurpose = Boolean(purpose && /(production|delivery|collection_ready|exam)/i.test(purpose));

  const contactsRes = await tx.query<any>(
    `SELECT id, contact_name, role, email, phone, is_primary,
            COALESCE(language_pref, 'en') AS language_pref,
            COALESCE(notify_transactional, TRUE) AS notify_transactional,
            COALESCE(notify_financial, FALSE) AS notify_financial,
            COALESCE(notify_production, FALSE) AS notify_production,
            COALESCE(notify_marketing, FALSE) AS notify_marketing,
            COALESCE(is_verified, FALSE) AS is_verified,
            COALESCE(phone_verified, FALSE) AS phone_verified,
            COALESCE(email_verified, FALSE) AS email_verified,
            preferred_channel,
            COALESCE(contact_category, 'general') AS contact_category,
            COALESCE(is_active, TRUE) AS is_active
       FROM customer_contacts
      WHERE company_id = $1 AND customer_id = $2
        AND COALESCE(is_active, TRUE) = TRUE
      ORDER BY is_primary DESC, id ASC`,
    [companyId, customerId]
  );

  const contacts: ResolvedRecipientContact[] = contactsRes.rows.map((r: any) => {
    const eligible =
      category === 'marketing'
        ? Boolean(r.notify_marketing)
        : isFinancialPurpose
        ? Boolean(r.notify_financial)
        : isProductionPurpose
        ? Boolean(r.notify_production || r.notify_transactional)
        : Boolean(r.notify_transactional || r.is_primary);
    const channelRecommendation: CommunicationChannel | null =
      (['whatsapp', 'sms', 'email'].includes(String(r.preferred_channel || ''))
        ? (r.preferred_channel as CommunicationChannel)
        : null) ||
      (r.phone ? 'whatsapp' : r.email ? 'email' : null);
    return {
      contactId: Number(r.id),
      contactName: r.contact_name,
      name: r.contact_name,
      role: r.role ?? null,
      email: r.email ?? null,
      phone: r.phone ?? null,
      isPrimary: Boolean(r.is_primary),
      languagePref: r.language_pref || 'en',
      notifyTransactional: Boolean(r.notify_transactional),
      notifyFinancial: Boolean(r.notify_financial),
      notifyProduction: Boolean(r.notify_production),
      notifyMarketing: Boolean(r.notify_marketing),
      isVerified: Boolean(r.is_verified),
      phoneVerified: Boolean(r.phone_verified),
      emailVerified: Boolean(r.email_verified),
      preferredChannel: ['whatsapp', 'sms', 'email'].includes(String(r.preferred_channel || ''))
        ? (r.preferred_channel as CommunicationChannel)
        : null,
      contactCategory: r.contact_category || 'general',
      isActive: r.is_active !== false,
      eligibleForCategory: eligible,
      channelRecommendation,
    };
  });

  // Always offer the customer master record as fallback when no contacts match or exist
  if (contacts.length === 0 && (cust.email || cust.phone)) {
    contacts.push({
      contactId: null,
      contactName: cust.company_name || cust.name || 'Customer',
      name: cust.company_name || cust.name || 'Customer',
      role: 'Primary Account',
      email: cust.email ?? null,
      phone: cust.phone ?? null,
      isPrimary: true,
      languagePref: 'en',
      notifyTransactional: true,
      notifyFinancial: true,
      notifyProduction: true,
      notifyMarketing: false,
      isVerified: false,
      phoneVerified: false,
      emailVerified: false,
      preferredChannel: cust.phone ? 'whatsapp' : cust.email ? 'email' : null,
      contactCategory: 'general',
      isActive: true,
      eligibleForCategory: category !== 'marketing',
      channelRecommendation: cust.phone ? 'whatsapp' : cust.email ? 'email' : null,
    });
  }

  const prefRes = await tx.query<any>(
    `SELECT channel, preference FROM communication_preferences WHERE company_id = $1 AND customer_id = $2 ORDER BY updated_at DESC LIMIT 1`,
    [companyId, customerId]
  );
  const primaryContactPref = contacts.find(c => c.isPrimary && c.preferredChannel)?.preferredChannel || null;
  const preferredChannel: CommunicationChannel | null =
    (prefRes.rows[0]?.channel as CommunicationChannel) ||
    primaryContactPref ||
    (cust.phone ? 'whatsapp' : cust.email ? 'email' : null);

  return {
    customerId: Number(cust.id),
    customerName: cust.company_name || cust.name || `Customer #${cust.id}`,
    doNotContact: Boolean(cust.do_not_contact),
    preferredChannel,
    contacts,
  };
}

// ─── Outbound Creation, Lifecycle, Retries & Dispatch ───────────────────

export interface QueueMessageInput {
  channel: CommunicationChannel;
  recipient: string;
  body: string;
  subject?: string | null;
  sender?: string | null;
  direction?: CommunicationDirection;
  category?: CommunicationCategory;
  purpose?: string;
  customerId?: number | null;
  contactId?: number | null;
  relatedEntityType?: string | null;
  relatedEntityId?: number | null;
  relatedReminderId?: number | null;
  campaignId?: number | null;
  templateId?: number | null;
  attachmentRefs?: unknown[];
  provider?: string | null;
  providerMessageId?: string | null;
  status?: CommunicationStatus;
  scheduledFor?: string | null;
  idempotencyKey?: string | null;
  maxRetries?: number;
  parentMessageId?: number | null;
  approvalStatus?: CommunicationApprovalStatus;
  aiGenerated?: boolean;
  aiRequestRef?: string | null;
  aiMetadata?: Record<string, unknown>;
  createdBy?: number | null;
  skipConsentCheck?: boolean;
  deliveryMode?: CommunicationDeliveryMode;
  ccRecipients?: string | null;
  handoffMetadata?: Record<string, unknown>;
}

const MESSAGE_SELECT = `
  SELECT cm.*,
         c.company_name AS customer_name_co,
         c.name AS customer_name_person,
         cc.contact_name AS contact_name,
         u.username AS assigned_to_username
    FROM communications_messages cm
    LEFT JOIN customers c ON c.company_id = cm.company_id AND c.id = cm.customer_id
    LEFT JOIN customer_contacts cc ON cc.company_id = cm.company_id AND cc.id = cm.contact_id
    LEFT JOIN users u ON u.id = cm.assigned_to_user_id
`;

function mapMessageJoined(r: any): CommunicationMessage {
  return mapMessage({
    ...r,
    customer_name: r.customer_name_co || r.customer_name_person || null,
  });
}

export async function queueMessage(
  tx: Transaction,
  companyId: number,
  input: QueueMessageInput
): Promise<CommunicationMessage> {
  // 1. Idempotency protection: duplicate creation with same key returns existing record
  if (input.idempotencyKey && input.idempotencyKey.trim()) {
    const existing = await tx.query<any>(
      `${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.idempotency_key = $2 LIMIT 1`,
      [companyId, input.idempotencyKey.trim()]
    );
    if (existing.rows.length > 0) {
      return mapMessageJoined(existing.rows[0]);
    }
  }

  const category: CommunicationCategory = input.category || 'operational';
  const direction: CommunicationDirection = input.direction || 'outbound';

  // 2. Suppression & separate consent check for outbound messages
  let blockedCode: string | null = null;
  let blockedReason: string | null = null;
  if (direction === 'outbound' && !input.skipConsentCheck && input.status !== 'draft') {
    // Backwards compatibility: existing suppression check always runs first
    const eligibility = await checkRecipientEligibility(tx, companyId, {
      channel: input.channel,
      recipient: input.recipient,
      customerId: input.customerId ?? null,
      category,
    });
    if (!eligibility.allowed) {
      // Only hard-block marketing missing consent when explicitly a marketing message;
      // always block suppression & do_not_contact & withdrawn consent!
      if (
        eligibility.code === 'suppressed' ||
        eligibility.code === 'do_not_contact' ||
        eligibility.code === 'marketing_consent_withdrawn' ||
        eligibility.code === 'marketing_consent_missing' ||
        eligibility.code === 'consent_withdrawn'
      ) {
        blockedCode = eligibility.code;
        blockedReason = eligibility.reason;
      }
    }
  }

  const scheduledFor = input.scheduledFor ? new Date(input.scheduledFor) : null;
  const validScheduledFor =
    scheduledFor && !Number.isNaN(scheduledFor.getTime()) ? scheduledFor.toISOString() : null;

  let status: CommunicationStatus;
  if (blockedCode) {
    status = 'failed';
  } else if (input.status === 'draft') {
    status = 'draft';
  } else if (input.approvalStatus === 'pending') {
    status = 'draft';
  } else if (input.providerMessageId) {
    status = 'sent';
  } else {
    status = input.status || 'queued';
  }

  const resolvedDeliveryMode: CommunicationDeliveryMode =
    input.deliveryMode ||
    (direction === 'inbound' ? 'inbound_provider' : 'provider');

  const res = await tx.query<any>(
    `INSERT INTO communications_messages (
       company_id, direction, channel, category, purpose,
       customer_id, contact_id, sender, recipient, subject, body,
       provider, provider_message_id, status, delivery_state, error,
       related_entity_type, related_entity_id, related_reminder_id, campaign_id, template_id,
       attachment_refs_json, created_by, approval_status, scheduled_for,
       idempotency_key, max_retries, parent_message_id,
       ai_generated, ai_request_ref, ai_metadata_json,
       sent_at, document_kind, document_id,
       delivery_mode, cc_recipients, handoff_metadata_json
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9, $10, $11,
       $12, $13, $14::TEXT, $14::TEXT, $15,
       $16::TEXT, $17::INTEGER, $18, $19, $20,
       $21::JSONB, $22, $23, $24::TIMESTAMPTZ,
       $25, $26, $27,
       $28, $29, $30::JSONB,
       CASE WHEN $14::TEXT = 'sent' THEN NOW() ELSE NULL END,
       $16::TEXT, $17::INTEGER,
       $31, $32, $33::JSONB
     ) RETURNING id`,
    [
      companyId,
      direction,
      input.channel,
      category,
      input.purpose || 'general',
      input.customerId ?? null,
      input.contactId ?? null,
      input.sender || null,
      input.recipient,
      input.subject || null,
      input.body,
      input.provider || null,
      input.providerMessageId || null,
      status,
      blockedCode === 'suppressed' ? 'suppressed' : blockedCode ? `${blockedCode}: ${blockedReason}` : null,
      input.relatedEntityType || null,
      input.relatedEntityId ?? null,
      input.relatedReminderId ?? null,
      input.campaignId ?? null,
      input.templateId ?? null,
      JSON.stringify(input.attachmentRefs || []),
      input.createdBy ?? null,
      input.approvalStatus || 'not_required',
      validScheduledFor,
      input.idempotencyKey?.trim() || null,
      Math.max(0, Number(input.maxRetries ?? 3)),
      input.parentMessageId ?? null,
      Boolean(input.aiGenerated),
      input.aiRequestRef || null,
      JSON.stringify(input.aiMetadata || {}),
      resolvedDeliveryMode,
      input.ccRecipients || null,
      JSON.stringify(input.handoffMetadata || {}),
    ]
  );

  const msgId = Number(res.rows[0].id);
  await recordDeliveryEvent(tx, companyId, msgId, {
    eventType: blockedCode ? 'failed' : status === 'draft' ? 'created' : status === 'sent' ? 'sent' : 'queued',
    provider: input.provider || null,
    providerStatus: status,
    detail: blockedCode
      ? `Blocked: ${blockedReason || blockedCode}`
      : validScheduledFor
      ? `Scheduled for ${validScheduledFor}`
      : `Message created (${category} / ${input.purpose || 'general'})`,
    actorUserId: input.createdBy ?? null,
  });

  const fetched = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [
    companyId,
    msgId,
  ]);
  return mapMessageJoined(fetched.rows[0]);
}

export async function dispatchQueuedMessage(
  tx: Transaction,
  companyId: number,
  messageId: number,
  config: ServerConfig,
  actorUserId?: number | null
): Promise<CommunicationMessage> {
  const row = await tx.query<any>(
    `SELECT * FROM communications_messages WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, messageId]
  );
  if (row.rows.length === 0) {
    throw new AccountingError(404, `Communication message ${messageId} not found`, 'MESSAGE_NOT_FOUND');
  }
  const msg = row.rows[0];

  // Duplicate-send & concurrent-dispatch prevention
  if (msg.status === 'sent' || msg.status === 'delivered' || msg.status === 'read' || msg.status === 'cancelled') {
    const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [companyId, messageId]);
    return mapMessageJoined(out.rows[0]);
  }
  if (msg.status === 'sending') {
    const updatedMs = msg.updated_at ? new Date(msg.updated_at).getTime() : 0;
    const isStale = !updatedMs || Date.now() - updatedMs > 5 * 60_000;
    if (!isStale) {
      // Another worker is actively dispatching this message right now.
      const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [companyId, messageId]);
      return mapMessageJoined(out.rows[0]);
    }
  }
  if (msg.approval_status === 'pending' || msg.approval_status === 'rejected') {
    throw new AccountingError(409, 'Message requires approval before dispatch', 'APPROVAL_REQUIRED');
  }
  // Never retry permanently blocked messages
  if (
    msg.status === 'failed' &&
    typeof msg.error === 'string' &&
    /^(suppressed|do_not_contact|marketing_consent_|consent_withdrawn)/.test(msg.error)
  ) {
    const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [companyId, messageId]);
    return mapMessageJoined(out.rows[0]);
  }
  // Respect future scheduled_for unless already due
  if (msg.scheduled_for && new Date(msg.scheduled_for).getTime() > Date.now() + 1000) {
    const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [companyId, messageId]);
    return mapMessageJoined(out.rows[0]);
  }

  const adapter = getChannelAdapter(msg.channel as CommunicationChannel);
  if (!adapter) {
    throw new AccountingError(400, `Unsupported communication channel: ${msg.channel}`, 'UNSUPPORTED_CHANNEL');
  }

  // Transition through 'sending' state
  await tx.query(
    `UPDATE communications_messages SET status = 'sending', delivery_state = 'sending', updated_at = NOW() WHERE company_id = $1 AND id = $2`,
    [companyId, messageId]
  );

  const result = await adapter.send(config, {
    to: msg.recipient,
    subject: msg.subject,
    body: msg.body,
    channel: msg.channel,
  });

  if (result.status === 'queued' && !result.ok) {
    // Provider is honestly unconfigured — keep queued, never fake delivery!
    await tx.query(
      `UPDATE communications_messages
          SET status = 'queued',
              delivery_state = 'queued',
              provider = $3,
              error = $4,
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, messageId, result.provider, result.errorCode || result.errorMessage]
    );
    await recordDeliveryEvent(tx, companyId, messageId, {
      eventType: 'queued',
      provider: result.provider,
      providerStatus: 'unconfigured',
      detail: result.errorMessage || result.errorCode,
      actorUserId: actorUserId ?? null,
    });
  } else if (result.ok) {
    // IMPORTANT: API submission sets status = 'sent', NOT 'delivered'!
    // 'delivered' must only come from provider webhook/receipt confirmation.
    await tx.query(
      `UPDATE communications_messages
          SET status = 'sent',
              delivery_state = 'sent',
              provider = COALESCE($3, provider),
              provider_message_id = COALESCE($4, provider_message_id),
              error = NULL,
              next_retry_at = NULL,
              sent_at = COALESCE(sent_at, NOW()),
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, messageId, result.provider, result.providerMessageId]
    );
    await recordDeliveryEvent(tx, companyId, messageId, {
      eventType: 'sent',
      provider: result.provider,
      providerEventId: result.providerMessageId ? `submit:${result.providerMessageId}` : null,
      providerStatus: 'sent',
      detail: `Submitted to ${result.provider}`,
      actorUserId: actorUserId ?? null,
    });
  } else {
    const retryCount = Number(msg.retry_count || 0) + 1;
    const maxRetries = Number(msg.max_retries ?? 3);
    const canRetry = result.retryable && retryCount <= maxRetries;
    const delayMs = Math.min(60_000 * Math.pow(2, Math.max(0, retryCount - 1)), 60 * 60 * 1000);
    await tx.query(
      `UPDATE communications_messages
          SET status = 'failed',
              delivery_state = 'failed',
              provider = COALESCE($3, provider),
              provider_message_id = COALESCE($4, provider_message_id),
              error = $5,
              retry_count = $6,
              next_retry_at = CASE WHEN $7 THEN NOW() + ($8::NUMERIC * INTERVAL '1 millisecond') ELSE NULL END,
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [
        companyId,
        messageId,
        result.provider,
        result.providerMessageId,
        result.errorMessage || result.errorCode,
        retryCount,
        canRetry,
        delayMs,
      ]
    );
    await recordDeliveryEvent(tx, companyId, messageId, {
      eventType: 'failed',
      provider: result.provider,
      providerStatus: result.errorCode || 'failed',
      detail: result.errorMessage || result.errorCode,
      payload: { retryCount, maxRetries, willRetry: canRetry },
      actorUserId: actorUserId ?? null,
    });
  }

  const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [
    companyId,
    messageId,
  ]);
  return mapMessageJoined(out.rows[0]);
}

export async function retryMessage(
  tx: Transaction,
  companyId: number,
  messageId: number,
  config: ServerConfig,
  actorUserId?: number | null
): Promise<CommunicationMessage> {
  const row = await tx.query<any>(
    `SELECT * FROM communications_messages WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, messageId]
  );
  if (row.rows.length === 0) {
    throw new AccountingError(404, 'Message not found', 'MESSAGE_NOT_FOUND');
  }
  const msg = row.rows[0];
  if (msg.status === 'sent' || msg.status === 'delivered' || msg.status === 'read') {
    throw new AccountingError(409, 'Already sent messages cannot be retried', 'ALREADY_SENT');
  }
  if (
    typeof msg.error === 'string' &&
    /^(suppressed|do_not_contact|marketing_consent_|consent_withdrawn)/.test(msg.error)
  ) {
    throw new AccountingError(422, 'Cannot retry a consent-blocked or suppressed message', 'CONSENT_BLOCKED');
  }
  await tx.query(
    `UPDATE communications_messages
        SET status = 'queued', delivery_state = 'queued', next_retry_at = NULL, error = NULL, updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, messageId]
  );
  await recordDeliveryEvent(tx, companyId, messageId, {
    eventType: 'retried',
    detail: 'Manual retry requested',
    actorUserId: actorUserId ?? null,
  });
  return dispatchQueuedMessage(tx, companyId, messageId, config, actorUserId);
}

/** Scheduler tick: processes due scheduled messages and retryable failed messages. */
export async function processDueCommunicationsForCompany(
  tx: Transaction,
  companyId: number,
  config: ServerConfig,
  limit = 25
): Promise<{ processed: number; sent: number; failed: number; queued: number }> {
  // Recover any stale 'sending' messages interrupted by a crash/restart (> 5 min old),
  // and lock selected rows with SKIP LOCKED so concurrent scheduler ticks never double-dispatch.
  const due = await tx.query<any>(
    `SELECT id FROM communications_messages
      WHERE company_id = $1
        AND direction = 'outbound'
        AND approval_status IN ('not_required', 'approved')
        AND (
          (status = 'queued' AND scheduled_for IS NOT NULL AND scheduled_for <= NOW())
          OR (status = 'sending' AND updated_at < NOW() - INTERVAL '5 minutes')
          OR (status = 'failed' AND next_retry_at IS NOT NULL AND next_retry_at <= NOW() AND retry_count <= max_retries)
        )
      ORDER BY COALESCE(scheduled_for, next_retry_at, created_at) ASC
      LIMIT $2
      FOR UPDATE SKIP LOCKED`,
    [companyId, limit]
  );
  let sent = 0;
  let failed = 0;
  let queued = 0;
  for (const r of due.rows) {
    const id = Number(r.id);
    try {
      const m = await dispatchQueuedMessage(tx, companyId, id, config, null);
      if (m.status === 'sent' || m.status === 'delivered') sent += 1;
      else if (m.status === 'failed') failed += 1;
      else queued += 1;
    } catch {
      failed += 1;
    }
  }
  return { processed: due.rows.length, sent, failed, queued };
}

// ─── Listing, Filtering, Detail, Reply, Assignment, Resolution ──────────

export async function listMessages(
  tx: Transaction,
  companyId: number,
  limit = 100
): Promise<CommunicationMessage[]> {
  const res = await tx.query<any>(
    `${MESSAGE_SELECT} WHERE cm.company_id = $1 ORDER BY cm.created_at DESC, cm.id DESC LIMIT $2`,
    [companyId, Math.min(500, Math.max(1, limit))]
  );
  return res.rows.map(mapMessageJoined);
}

export interface MessageFilterOptions {
  section?: 'all' | 'inbox' | 'outbox' | 'scheduled' | 'drafts' | 'failed';
  channel?: string;
  customerId?: number;
  entityType?: string;
  entityId?: number;
  category?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  assignedToUserId?: number;
  limit?: number;
}

export async function listMessagesFiltered(
  tx: Transaction,
  companyId: number,
  opts: MessageFilterOptions = {}
): Promise<CommunicationMessage[]> {
  const conds: string[] = ['cm.company_id = $1'];
  const params: unknown[] = [companyId];

  switch (opts.section) {
    case 'inbox':
      conds.push(`cm.direction = 'inbound'`);
      break;
    case 'outbox':
      conds.push(`cm.direction = 'outbound' AND cm.status NOT IN ('draft', 'failed', 'undelivered')`);
      break;
    case 'scheduled':
      conds.push(`cm.status = 'queued' AND cm.scheduled_for IS NOT NULL`);
      break;
    case 'drafts':
      conds.push(`cm.status = 'draft'`);
      break;
    case 'failed':
      conds.push(`cm.status IN ('failed', 'undelivered')`);
      break;
    default:
      break;
  }

  if (opts.channel && ['email', 'sms', 'whatsapp'].includes(opts.channel)) {
    params.push(opts.channel);
    conds.push(`cm.channel = $${params.length}`);
  }
  if (opts.customerId && Number.isInteger(opts.customerId)) {
    params.push(opts.customerId);
    conds.push(`cm.customer_id = $${params.length}`);
  }
  if (opts.entityType) {
    params.push(opts.entityType);
    conds.push(`cm.related_entity_type = $${params.length}`);
  }
  if (opts.entityId && Number.isInteger(opts.entityId)) {
    params.push(opts.entityId);
    conds.push(`cm.related_entity_id = $${params.length}`);
  }
  if (opts.category && ['transactional', 'operational', 'marketing', 'internal'].includes(opts.category)) {
    params.push(opts.category);
    conds.push(`cm.category = $${params.length}`);
  }
  if (opts.status) {
    params.push(opts.status);
    conds.push(`cm.status = $${params.length}`);
  }
  if (opts.assignedToUserId && Number.isInteger(opts.assignedToUserId)) {
    params.push(opts.assignedToUserId);
    conds.push(`cm.assigned_to_user_id = $${params.length}`);
  }
  if (opts.dateFrom) {
    params.push(opts.dateFrom);
    conds.push(`cm.created_at >= $${params.length}::TIMESTAMPTZ`);
  }
  if (opts.dateTo) {
    params.push(opts.dateTo);
    conds.push(`cm.created_at <= $${params.length}::TIMESTAMPTZ`);
  }
  if (opts.search && opts.search.trim()) {
    params.push(`%${opts.search.trim()}%`);
    const p = `$${params.length}`;
    conds.push(`(cm.recipient ILIKE ${p} OR cm.body ILIKE ${p} OR COALESCE(cm.subject, '') ILIKE ${p} OR COALESCE(c.company_name, '') ILIKE ${p} OR COALESCE(c.name, '') ILIKE ${p})`);
  }

  const limit = Math.min(500, Math.max(1, Number(opts.limit || 100)));
  params.push(limit);

  const res = await tx.query<any>(
    `${MESSAGE_SELECT} WHERE ${conds.join(' AND ')} ORDER BY cm.created_at DESC, cm.id DESC LIMIT $${params.length}`,
    params
  );
  return res.rows.map(mapMessageJoined);
}

export async function getMessageDetail(
  tx: Transaction,
  companyId: number,
  messageId: number
): Promise<{
  message: CommunicationMessage;
  events: CommunicationDeliveryEvent[];
  thread: CommunicationMessage[];
  candidateCustomers: Array<{ id: number; name: string; phone: string | null; email: string | null }>;
}> {
  const res = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [
    companyId,
    messageId,
  ]);
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Message not found', 'MESSAGE_NOT_FOUND');
  }
  const message = mapMessageJoined(res.rows[0]);

  const eventsRes = await tx.query<any>(
    `SELECT * FROM communication_delivery_events WHERE company_id = $1 AND message_id = $2 ORDER BY occurred_at ASC, id ASC`,
    [companyId, messageId]
  );

  // Thread: same customer or same parent_message_id chain
  let thread: CommunicationMessage[] = [message];
  if (message.customerId) {
    const tRes = await tx.query<any>(
      `${MESSAGE_SELECT}
        WHERE cm.company_id = $1 AND cm.customer_id = $2
        ORDER BY cm.created_at ASC, cm.id ASC LIMIT 100`,
      [companyId, message.customerId]
    );
    thread = tRes.rows.map(mapMessageJoined);
  } else if (message.parentMessageId || message.recipient) {
    const tRes = await tx.query<any>(
      `${MESSAGE_SELECT}
        WHERE cm.company_id = $1
          AND (cm.id = $2 OR cm.parent_message_id = $2 OR cm.recipient = $3 OR cm.sender = $3)
        ORDER BY cm.created_at ASC, cm.id ASC LIMIT 50`,
      [companyId, message.parentMessageId || message.id, message.direction === 'inbound' ? (message.sender || message.recipient) : message.recipient]
    );
    thread = tRes.rows.map(mapMessageJoined);
  }

  let candidateCustomers: Array<{ id: number; name: string; phone: string | null; email: string | null }> = [];
  if (message.matchingStatus === 'ambiguous' && message.candidateCustomerIds.length > 0) {
    const cRes = await tx.query<any>(
      `SELECT id, COALESCE(company_name, name) AS display_name, phone, email
         FROM customers WHERE company_id = $1 AND id = ANY($2::BIGINT[])`,
      [companyId, message.candidateCustomerIds]
    );
    candidateCustomers = cRes.rows.map((r: any) => ({
      id: Number(r.id),
      name: r.display_name,
      phone: r.phone ?? null,
      email: r.email ?? null,
    }));
  }

  return {
    message,
    events: eventsRes.rows.map(mapEvent),
    thread,
    candidateCustomers,
  };
}

export async function assignMessage(
  tx: Transaction,
  companyId: number,
  messageId: number,
  assignedToUserId: number | null,
  actorUserId?: number | null
): Promise<CommunicationMessage> {
  const upd = await tx.query<any>(
    `UPDATE communications_messages
        SET assigned_to_user_id = $3, updated_at = NOW()
      WHERE company_id = $1 AND id = $2
      RETURNING id`,
    [companyId, messageId, assignedToUserId]
  );
  if (upd.rows.length === 0) throw new AccountingError(404, 'Message not found', 'MESSAGE_NOT_FOUND');
  await recordDeliveryEvent(tx, companyId, messageId, {
    eventType: 'assigned',
    detail: assignedToUserId ? `Assigned to user #${assignedToUserId}` : 'Unassigned',
    actorUserId: actorUserId ?? null,
  });
  const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [companyId, messageId]);
  return mapMessageJoined(out.rows[0]);
}

export async function resolveMessage(
  tx: Transaction,
  companyId: number,
  messageId: number,
  resolved: boolean,
  actorUserId?: number | null
): Promise<CommunicationMessage> {
  const upd = await tx.query<any>(
    `UPDATE communications_messages
        SET resolved_at = CASE WHEN $3 THEN NOW() ELSE NULL END,
            resolved_by = CASE WHEN $3 THEN $4 ELSE NULL END,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2
      RETURNING id`,
    [companyId, messageId, resolved, actorUserId ?? null]
  );
  if (upd.rows.length === 0) throw new AccountingError(404, 'Message not found', 'MESSAGE_NOT_FOUND');
  await recordDeliveryEvent(tx, companyId, messageId, {
    eventType: 'resolved',
    detail: resolved ? 'Marked conversation resolved' : 'Re-opened conversation',
    actorUserId: actorUserId ?? null,
  });
  const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [companyId, messageId]);
  return mapMessageJoined(out.rows[0]);
}

// ─── Inbound Message Ingestion & Safe Customer Matching ─────────────────

export async function ingestInboundMessage(
  tx: Transaction,
  companyId: number,
  input: {
    channel: CommunicationChannel;
    sender: string;
    recipient: string;
    subject?: string | null;
    body: string;
    provider?: string | null;
    providerMessageId?: string | null;
    payload?: Record<string, unknown>;
  }
): Promise<CommunicationMessage> {
  // Idempotency by provider_message_id
  if (input.providerMessageId) {
    const existing = await tx.query<any>(
      `${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.provider_message_id = $2 LIMIT 1`,
      [companyId, input.providerMessageId]
    );
    if (existing.rows.length > 0) return mapMessageJoined(existing.rows[0]);
  }

  // Safe deterministic customer matching (never silently pick when ambiguous!)
  const matchedCustomerIds = new Map<number, { contactId: number | null }>();
  if (input.channel === 'email') {
    const senderLower = input.sender.trim().toLowerCase();
    const cRows = await tx.query<any>(
      `SELECT id FROM customers WHERE company_id = $1 AND LOWER(email) = $2`,
      [companyId, senderLower]
    );
    for (const r of cRows.rows) matchedCustomerIds.set(Number(r.id), { contactId: null });
    const ccRows = await tx.query<any>(
      `SELECT id, customer_id FROM customer_contacts WHERE company_id = $1 AND LOWER(email) = $2`,
      [companyId, senderLower]
    );
    for (const r of ccRows.rows) matchedCustomerIds.set(Number(r.customer_id), { contactId: Number(r.id) });
  } else {
    const digits = normalizePhoneDigits(input.sender);
    const tail = digits.length >= 9 ? digits.slice(-9) : digits;
    if (tail.length >= 7) {
      const cRows = await tx.query<any>(
        `SELECT id, phone FROM customers WHERE company_id = $1 AND phone IS NOT NULL`,
        [companyId]
      );
      for (const r of cRows.rows) {
        const d = normalizePhoneDigits(r.phone);
        if (d && (d === digits || (d.length >= 9 && d.slice(-9) === tail))) {
          matchedCustomerIds.set(Number(r.id), { contactId: null });
        }
      }
      const ccRows = await tx.query<any>(
        `SELECT id, customer_id, phone FROM customer_contacts WHERE company_id = $1 AND phone IS NOT NULL`,
        [companyId]
      );
      for (const r of ccRows.rows) {
        const d = normalizePhoneDigits(r.phone);
        if (d && (d === digits || (d.length >= 9 && d.slice(-9) === tail))) {
          matchedCustomerIds.set(Number(r.customer_id), { contactId: Number(r.id) });
        }
      }
    }
  }

  const candidateIds = Array.from(matchedCustomerIds.keys());
  let customerId: number | null = null;
  let contactId: number | null = null;
  let matchingStatus: CommunicationMatchingStatus = 'unmatched';
  if (candidateIds.length === 1) {
    customerId = candidateIds[0];
    contactId = matchedCustomerIds.get(customerId)?.contactId ?? null;
    matchingStatus = 'matched';
  } else if (candidateIds.length > 1) {
    matchingStatus = 'ambiguous';
  }

  const ins = await tx.query<any>(
    `INSERT INTO communications_messages (
       company_id, direction, channel, category, purpose,
       customer_id, contact_id, sender, recipient, subject, body,
       provider, provider_message_id, status, delivery_state,
       matching_status, candidate_customer_ids_json,
       delivered_at, last_event_type, last_event_at, delivery_mode
     ) VALUES (
       $1, 'inbound', $2, 'operational', 'inbound_reply',
       $3, $4, $5, $6, $7, $8,
       $9, $10, 'delivered', 'delivered',
       $11, $12::JSONB,
       NOW(), 'inbound_received', NOW(), 'inbound_provider'
     ) RETURNING id`,
    [
      companyId,
      input.channel,
      customerId,
      contactId,
      input.sender,
      input.recipient,
      input.subject || null,
      input.body,
      input.provider || null,
      input.providerMessageId || null,
      matchingStatus,
      JSON.stringify(matchingStatus === 'ambiguous' ? candidateIds : []),
    ]
  );

  const msgId = Number(ins.rows[0].id);
  await recordDeliveryEvent(tx, companyId, msgId, {
    eventType: matchingStatus === 'ambiguous' ? 'ambiguous_match' : 'inbound_received',
    provider: input.provider || null,
    providerEventId: input.providerMessageId ? `inbound:${input.providerMessageId}` : null,
    providerStatus: 'delivered',
    detail:
      matchingStatus === 'matched'
        ? `Matched to customer #${customerId}`
        : matchingStatus === 'ambiguous'
        ? `Ambiguous match across customers: ${candidateIds.join(', ')} — human resolution required`
        : 'No matching customer found for sender',
    payload: input.payload || {},
  });

  const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [companyId, msgId]);
  return mapMessageJoined(out.rows[0]);
}

export async function resolveInboundCustomer(
  tx: Transaction,
  companyId: number,
  messageId: number,
  customerId: number,
  contactId: number | null,
  actorUserId?: number | null
): Promise<CommunicationMessage> {
  const cust = await tx.query(`SELECT id FROM customers WHERE company_id = $1 AND id = $2`, [companyId, customerId]);
  if (cust.rows.length === 0) throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');

  const upd = await tx.query<any>(
    `UPDATE communications_messages
        SET customer_id = $3,
            contact_id = $4,
            matching_status = 'resolved_manually',
            candidate_customer_ids_json = '[]'::JSONB,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2
      RETURNING id`,
    [companyId, messageId, customerId, contactId]
  );
  if (upd.rows.length === 0) throw new AccountingError(404, 'Message not found', 'MESSAGE_NOT_FOUND');
  await recordDeliveryEvent(tx, companyId, messageId, {
    eventType: 'matched',
    detail: `Manually linked to customer #${customerId}${contactId ? ` (contact #${contactId})` : ''}`,
    actorUserId: actorUserId ?? null,
  });
  const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [companyId, messageId]);
  return mapMessageJoined(out.rows[0]);
}

// ─── Delivery Receipts (Webhooks) ───────────────────────────────────────

const MONOTONIC_STATUS_GUARD_SQL = `
  AND status IS DISTINCT FROM $NEXT$::TEXT
  AND NOT (
    status = 'read'
    OR (status = 'delivered' AND $NEXT$::TEXT IN ('queued', 'sending', 'sent', 'failed', 'undelivered'))
    OR (status = 'sent' AND $NEXT$::TEXT IN ('queued', 'sending'))
  )
`;

export async function recordDeliveryReceipt(
  tx: Transaction,
  companyId: number,
  providerMessageId: string,
  status: CommunicationStatus,
  error?: string | null,
  providerEventId?: string | null
): Promise<boolean> {
  const guard = MONOTONIC_STATUS_GUARD_SQL.replaceAll('$NEXT$', '$3');
  const res = await tx.query<any>(
    `UPDATE communications_messages
        SET status = $3,
            delivery_state = $3,
            error = $4,
            sent_at = COALESCE(sent_at, CASE WHEN $3 IN ('sent', 'delivered', 'read') THEN NOW() ELSE sent_at END),
            delivered_at = COALESCE(delivered_at, CASE WHEN $3 IN ('delivered', 'read') THEN NOW() ELSE delivered_at END),
            read_at = COALESCE(read_at, CASE WHEN $3 = 'read' THEN NOW() ELSE read_at END),
            updated_at = NOW()
      WHERE company_id = $1 AND provider_message_id = $2
        ${guard}
      RETURNING id, provider`,
    [companyId, providerMessageId, status, error || null]
  );
  if (res.rows.length > 0) {
    const row = res.rows[0];
    await recordDeliveryEvent(tx, companyId, Number(row.id), {
      eventType: status === 'read' ? 'read' : status === 'delivered' ? 'delivered' : status === 'sent' ? 'sent' : status === 'undelivered' ? 'undelivered' : 'failed',
      provider: row.provider || null,
      providerEventId: providerEventId || `receipt:${providerMessageId}:${status}`,
      providerStatus: status,
      detail: error || `Provider reported status: ${status}`,
    });
    return true;
  }
  return false;
}

/** Record a receipt without company scoping (provider webhooks use system DB). */
export async function recordReceiptByProviderMessageId(
  tx: Transaction,
  providerMessageId: string,
  status: CommunicationStatus,
  error?: string | null,
  providerEventId?: string | null
): Promise<boolean> {
  const guard = MONOTONIC_STATUS_GUARD_SQL.replaceAll('$NEXT$', '$2');
  const res = await tx.query<any>(
    `UPDATE communications_messages
        SET status = $2,
            delivery_state = $2,
            error = $3,
            sent_at = COALESCE(sent_at, CASE WHEN $2 IN ('sent', 'delivered', 'read') THEN NOW() ELSE sent_at END),
            delivered_at = COALESCE(delivered_at, CASE WHEN $2 IN ('delivered', 'read') THEN NOW() ELSE delivered_at END),
            read_at = COALESCE(read_at, CASE WHEN $2 = 'read' THEN NOW() ELSE read_at END),
            updated_at = NOW()
      WHERE provider_message_id = $1
        ${guard}
      RETURNING id, company_id, provider`,
    [providerMessageId, status, error || null]
  );
  if (res.rows.length > 0) {
    const row = res.rows[0];
    await recordDeliveryEvent(tx, Number(row.company_id), Number(row.id), {
      eventType: status === 'read' ? 'read' : status === 'delivered' ? 'delivered' : status === 'sent' ? 'sent' : status === 'undelivered' ? 'undelivered' : 'failed',
      provider: row.provider || null,
      providerEventId: providerEventId || `receipt:${providerMessageId}:${status}`,
      providerStatus: status,
      detail: error || `Provider reported status: ${status}`,
    });
    return true;
  }
  return false;
}

export function normalizeProviderStatus(raw: unknown): CommunicationStatus | null {
  const value = String(raw || '').toLowerCase();
  if (value === 'read') return 'read';
  if (value === 'delivered') return 'delivered';
  if (value === 'sent' || value === 'accepted') return 'sent';
  if (value === 'sending') return 'sending';
  if (value === 'undelivered') return 'undelivered';
  if (value === 'failed') return 'failed';
  if (value === 'queued') return 'queued';
  if (value === 'whatsapp_opened') return 'whatsapp_opened';
  if (value === 'cancelled') return 'cancelled';
  return null;
}

export async function updateMessageState(
  tx: Transaction,
  companyId: number,
  messageId: number,
  nextStatus: CommunicationStatus,
  failureReason?: string | null,
  actorUserId?: number | null
): Promise<CommunicationMessage> {
  const existing = await tx.query<any>(
    `SELECT * FROM communications_messages WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, messageId]
  );
  if (existing.rows.length === 0) {
    throw new AccountingError(404, `Communication message ${messageId} not found`, 'MESSAGE_NOT_FOUND');
  }
  const row = existing.rows[0];
  const current = row.status as CommunicationStatus;
  // Critical audit guard: employee/UI state updates MUST NEVER fabricate provider delivery evidence.
  if (nextStatus === 'delivered' || nextStatus === 'read' || nextStatus === 'undelivered') {
    throw new AccountingError(
      403,
      'Delivered/Read statuses can only be recorded from verified provider delivery events.',
      'PROVIDER_EVIDENCE_REQUIRED'
    );
  }
  if (
    row.delivery_mode === 'device_assisted' &&
    nextStatus === 'sent'
  ) {
    throw new AccountingError(
      400,
      'Device-assisted messages must use user_confirmed_sent rather than provider sent status.',
      'INVALID_DEVICE_STATUS'
    );
  }
  if (
    (current === 'sent' || current === 'delivered' || current === 'read') &&
    nextStatus !== current
  ) {
    throw new AccountingError(409, 'Cannot revert an already sent communication message.', 'INVALID_TRANSITION');
  }
  const allowed: CommunicationStatus[] = [
    'draft',
    'queued',
    'whatsapp_opened',
    'handed_off',
    'user_confirmed_sent',
    'unknown',
    'sent',
    'cancelled',
    'failed',
  ];
  if (!allowed.includes(nextStatus)) {
    throw new AccountingError(400, `Invalid status transition to '${nextStatus}'`, 'INVALID_TRANSITION');
  }
  await tx.query<any>(
    `UPDATE communications_messages
        SET status = $3,
            delivery_state = $3,
            error = $4,
            sent_at = CASE WHEN $3 = 'sent' THEN COALESCE(sent_at, NOW()) ELSE sent_at END,
            confirmed_sent_by = CASE WHEN $3 = 'user_confirmed_sent' THEN COALESCE($5::BIGINT, confirmed_sent_by) ELSE confirmed_sent_by END,
            confirmed_sent_at = CASE WHEN $3 = 'user_confirmed_sent' THEN COALESCE(confirmed_sent_at, NOW()) ELSE confirmed_sent_at END,
            handoff_at = CASE WHEN $3 IN ('handed_off', 'whatsapp_opened') THEN COALESCE(handoff_at, NOW()) ELSE handoff_at END,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      messageId,
      nextStatus,
      nextStatus === 'cancelled' || nextStatus === 'failed' ? failureReason || null : null,
      actorUserId ?? null,
    ]
  );
  await recordDeliveryEvent(tx, companyId, messageId, {
    eventType:
      nextStatus === 'draft'
        ? 'created'
        : nextStatus === 'user_confirmed_sent'
        ? 'user_confirmed_sent'
        : nextStatus === 'whatsapp_opened'
        ? 'whatsapp_opened'
        : nextStatus === 'handed_off'
        ? 'handed_off'
        : nextStatus === 'unknown'
        ? 'handoff_unknown'
        : nextStatus,
    providerStatus: nextStatus,
    detail: failureReason || `State updated from ${current} to ${nextStatus}`,
    actorUserId: actorUserId ?? null,
  });
  const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [companyId, messageId]);
  return mapMessageJoined(out.rows[0]);
}

// ─── Templates ──────────────────────────────────────────────────────────

export async function listTemplates(tx: Transaction, companyId: number): Promise<CommunicationTemplate[]> {
  const res = await tx.query<any>(
    `SELECT * FROM communication_templates WHERE company_id = $1 ORDER BY channel, name`,
    [companyId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    companyId: Number(r.company_id),
    name: r.name,
    channel: r.channel,
    category: (r.category || 'operational') as CommunicationCategory,
    purpose: r.purpose ?? null,
    subject: r.subject ?? null,
    body: r.body,
    version: Number(r.version),
    isActive: Boolean(r.is_active),
    requiresApproval: Boolean(r.requires_approval),
    createdAt: String(r.created_at),
  }));
}

export async function createTemplate(
  tx: Transaction,
  companyId: number,
  input: {
    name: string;
    channel: CommunicationChannel;
    category?: CommunicationCategory;
    purpose?: string | null;
    subject?: string | null;
    body: string;
    requiresApproval?: boolean;
  },
  actorUserId?: number | null
): Promise<CommunicationTemplate> {
  const res = await tx.query<any>(
    `INSERT INTO communication_templates (
       company_id, name, channel, category, purpose, subject, body, requires_approval, updated_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [
      companyId,
      input.name,
      input.channel,
      input.category || 'operational',
      input.purpose || null,
      input.subject || null,
      input.body,
      Boolean(input.requiresApproval),
      actorUserId ?? null,
    ]
  );
  const r = res.rows[0];
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    name: r.name,
    channel: r.channel,
    category: (r.category || 'operational') as CommunicationCategory,
    purpose: r.purpose ?? null,
    subject: r.subject ?? null,
    body: r.body,
    version: Number(r.version),
    isActive: Boolean(r.is_active),
    requiresApproval: Boolean(r.requires_approval),
    createdAt: String(r.created_at),
  };
}

/** Render a template body with simple {{key}} substitution. */
export function renderTemplate(body: string, values: Record<string, unknown>): string {
  return body.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key: string) =>
    values[key] != null ? String(values[key]) : ''
  );
}

// ─── Provider Cost / Usage Monitoring ───────────────────────────────────

export interface CommunicationsCostSummary {
  total: number;
  totalMessages: number;
  totalCost: string;
  byChannel: Array<{ channel: string; count: number; sent: number; delivered: number; failed: number }>;
  byStatus: Array<{ status: string; count: number }>;
  byProvider: Array<{ provider: string; count: number }>;
}

export async function getCommunicationsCostSummary(
  tx: Transaction,
  companyId: number
): Promise<CommunicationsCostSummary> {
  const totalRes = await tx.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM communications_messages WHERE company_id = $1`,
    [companyId]
  );
  const byChannel = await tx.query<any>(
    `SELECT channel,
            COUNT(*)::int AS count,
            COUNT(*) FILTER (WHERE status IN ('sent', 'delivered', 'read'))::int AS sent,
            COUNT(*) FILTER (WHERE status IN ('delivered', 'read'))::int AS delivered,
            COUNT(*) FILTER (WHERE status IN ('failed', 'undelivered'))::int AS failed
       FROM communications_messages WHERE company_id = $1 GROUP BY channel ORDER BY channel`,
    [companyId]
  );
  const byStatus = await tx.query<{ status: string; count: number }>(
    `SELECT status, COUNT(*)::int AS count
       FROM communications_messages WHERE company_id = $1 GROUP BY status ORDER BY status`,
    [companyId]
  );
  const byProvider = await tx.query<{ provider: string; count: number }>(
    `SELECT COALESCE(provider, 'unknown') AS provider, COUNT(*)::int AS count
       FROM communications_messages WHERE company_id = $1 GROUP BY 1 ORDER BY count DESC`,
    [companyId]
  );
  const total = totalRes.rows[0]?.count ?? 0;
  return {
    total,
    totalMessages: total,
    totalCost: '0.00',
    byChannel: byChannel.rows.map((r: any) => ({
      channel: r.channel,
      count: Number(r.count),
      sent: Number(r.sent),
      delivered: Number(r.delivered),
      failed: Number(r.failed),
    })),
    byStatus: byStatus.rows.map(r => ({ status: r.status, count: Number(r.count) })),
    byProvider: byProvider.rows.map(r => ({ provider: r.provider, count: Number(r.count) })),
  };
}

// ─── Reusable Customer Segments ─────────────────────────────────────────

export interface CommunicationSegment {
  id: number;
  name: string;
  description: string | null;
  criteria: Record<string, unknown>;
  isActive: boolean;
  createdAt: string;
}

export async function listSegments(tx: Transaction, companyId: number): Promise<CommunicationSegment[]> {
  const res = await tx.query<any>(
    `SELECT * FROM communication_segments WHERE company_id = $1 ORDER BY name ASC`,
    [companyId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    name: r.name,
    description: r.description ?? null,
    criteria: parseJsonObject(r.criteria_json),
    isActive: Boolean(r.is_active),
    createdAt: String(r.created_at),
  }));
}

export async function createSegment(
  tx: Transaction,
  companyId: number,
  input: { name: string; description?: string; criteria?: Record<string, unknown> },
  actorUserId?: number | null
): Promise<CommunicationSegment> {
  const name = String(input.name || '').trim();
  if (!name) throw new AccountingError(400, 'Segment name is required', 'INVALID_SEGMENT');
  const res = await tx.query<any>(
    `INSERT INTO communication_segments (company_id, name, description, criteria_json, created_by)
     VALUES ($1, $2, $3, $4::JSONB, $5) RETURNING *`,
    [companyId, name, input.description || null, JSON.stringify(input.criteria || {}), actorUserId ?? null]
  );
  const r = res.rows[0];
  return {
    id: Number(r.id),
    name: r.name,
    description: r.description ?? null,
    criteria: parseJsonObject(r.criteria_json),
    isActive: Boolean(r.is_active),
    createdAt: String(r.created_at),
  };
}

export async function deleteSegment(tx: Transaction, companyId: number, segmentId: number): Promise<boolean> {
  const res = await tx.query(
    `DELETE FROM communication_segments WHERE company_id = $1 AND id = $2 RETURNING id`,
    [companyId, segmentId]
  );
  return res.rows.length > 0;
}

// ─── Reminders & Follow-Ups (Separate from message records!) ────────────

export type ReminderCategory =
  | 'invoice'
  | 'outstanding_balance'
  | 'customer_advance'
  | 'quotation'
  | 'sales_order'
  | 'delivery_note'
  | 'production_job'
  | 'complaint'
  | 'follow_up';

export type ReminderStatus = 'pending' | 'in_progress' | 'completed' | 'snoozed' | 'cancelled';
export type ReminderPriority = 'low' | 'normal' | 'high' | 'urgent';

export interface CommunicationReminder {
  id: number;
  customerId: number | null;
  customerName: string | null;
  relatedEntityType: string | null;
  relatedEntityId: number | null;
  relatedEntityRef: string | null;
  category: ReminderCategory;
  title: string;
  description: string | null;
  dueDate: string;
  isOverdue: boolean;
  snoozedUntil: string | null;
  assignedToUserId: number | null;
  assignedToUsername: string | null;
  priority: ReminderPriority;
  status: ReminderStatus;
  recurrenceRule: string | null;
  escalatedAt: string | null;
  escalatedToUserId: number | null;
  completionNotes: string | null;
  resolutionOutcome: string | null;
  completedAt: string | null;
  communicationMessageId: number | null;
  autoGenerated: boolean;
  createdAt: string;
  updatedAt: string;
}

function formatDateOnly(val: unknown): string {
  if (!val) return '';
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) return '';
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const str = String(val);
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) return str.slice(0, 10);
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, '0');
  const d = String(parsed.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function mapReminder(r: any): CommunicationReminder {
  const dueDate = formatDateOnly(r.due_date);
  const today = new Date().toISOString().slice(0, 10);
  const isOverdue = Boolean(dueDate && dueDate < today && ['pending', 'in_progress'].includes(r.status));
  return {
    id: Number(r.id),
    customerId: r.customer_id != null ? Number(r.customer_id) : null,
    customerName: r.customer_name_co || r.customer_name_person || null,
    relatedEntityType: r.related_entity_type ?? null,
    relatedEntityId: r.related_entity_id != null ? Number(r.related_entity_id) : null,
    relatedEntityRef: r.related_entity_ref ?? null,
    category: r.category,
    title: r.title,
    description: r.description ?? null,
    dueDate,
    isOverdue,
    snoozedUntil: r.snoozed_until ? String(r.snoozed_until) : null,
    assignedToUserId: r.assigned_to_user_id != null ? Number(r.assigned_to_user_id) : null,
    assignedToUsername: r.assigned_to_username ?? null,
    priority: r.priority,
    status: r.status,
    recurrenceRule: r.recurrence_rule ?? null,
    escalatedAt: r.escalated_at ? String(r.escalated_at) : null,
    escalatedToUserId: r.escalated_to_user_id != null ? Number(r.escalated_to_user_id) : null,
    completionNotes: r.completion_notes ?? null,
    resolutionOutcome: r.resolution_outcome ?? null,
    completedAt: r.completed_at ? String(r.completed_at) : null,
    communicationMessageId: r.communication_message_id != null ? Number(r.communication_message_id) : null,
    autoGenerated: Boolean(r.auto_generated),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at || r.created_at),
  };
}

const REMINDER_SELECT = `
  SELECT cr.*,
         c.company_name AS customer_name_co,
         c.name AS customer_name_person,
         u.username AS assigned_to_username
    FROM communication_reminders cr
    LEFT JOIN customers c ON c.company_id = cr.company_id AND c.id = cr.customer_id
    LEFT JOIN users u ON u.id = cr.assigned_to_user_id
`;

export async function listReminders(
  tx: Transaction,
  companyId: number,
  opts: { status?: string; category?: string; customerId?: number; assignedToUserId?: number; limit?: number } = {}
): Promise<CommunicationReminder[]> {
  const conds: string[] = ['cr.company_id = $1'];
  const params: unknown[] = [companyId];
  if (opts.status && opts.status !== 'all') {
    if (opts.status === 'overdue') {
      conds.push(`cr.status IN ('pending', 'in_progress') AND cr.due_date < CURRENT_DATE`);
    } else {
      params.push(opts.status);
      conds.push(`cr.status = $${params.length}`);
    }
  }
  if (opts.category && opts.category !== 'all') {
    params.push(opts.category);
    conds.push(`cr.category = $${params.length}`);
  }
  if (opts.customerId) {
    params.push(opts.customerId);
    conds.push(`cr.customer_id = $${params.length}`);
  }
  if (opts.assignedToUserId) {
    params.push(opts.assignedToUserId);
    conds.push(`cr.assigned_to_user_id = $${params.length}`);
  }
  params.push(Math.min(200, Math.max(1, Number(opts.limit || 100))));
  const res = await tx.query<any>(
    `${REMINDER_SELECT} WHERE ${conds.join(' AND ')} ORDER BY cr.due_date ASC, cr.priority DESC, cr.id DESC LIMIT $${params.length}`,
    params
  );
  return res.rows.map(mapReminder);
}

export async function createReminder(
  tx: Transaction,
  companyId: number,
  input: {
    customerId?: number | null;
    relatedEntityType?: string | null;
    relatedEntityId?: number | null;
    relatedEntityRef?: string | null;
    category?: ReminderCategory;
    title: string;
    description?: string | null;
    dueDate: string;
    assignedToUserId?: number | null;
    priority?: ReminderPriority;
    recurrenceRule?: string | null;
    autoGenerated?: boolean;
    idempotencyKey?: string | null;
  },
  actorUserId?: number | null
): Promise<CommunicationReminder> {
  const title = String(input.title || '').trim();
  if (!title) throw new AccountingError(400, 'Reminder title is required', 'INVALID_REMINDER');
  if (input.idempotencyKey) {
    const existing = await tx.query<any>(
      `${REMINDER_SELECT} WHERE cr.company_id = $1 AND cr.idempotency_key = $2 LIMIT 1`,
      [companyId, input.idempotencyKey]
    );
    if (existing.rows.length > 0) return mapReminder(existing.rows[0]);
  }
  const ins = await tx.query<any>(
    `INSERT INTO communication_reminders (
       company_id, customer_id, related_entity_type, related_entity_id, related_entity_ref,
       category, title, description, due_date, assigned_to_user_id, priority,
       recurrence_rule, auto_generated, idempotency_key, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::DATE, $10, $11, $12, $13, $14, $15)
     RETURNING id`,
    [
      companyId,
      input.customerId ?? null,
      input.relatedEntityType || null,
      input.relatedEntityId ?? null,
      input.relatedEntityRef || null,
      input.category || 'follow_up',
      title,
      input.description || null,
      input.dueDate,
      input.assignedToUserId ?? null,
      input.priority || 'normal',
      input.recurrenceRule || null,
      Boolean(input.autoGenerated),
      input.idempotencyKey || null,
      actorUserId ?? null,
    ]
  );
  const out = await tx.query<any>(`${REMINDER_SELECT} WHERE cr.company_id = $1 AND cr.id = $2`, [
    companyId,
    Number(ins.rows[0].id),
  ]);
  return mapReminder(out.rows[0]);
}

export async function updateReminder(
  tx: Transaction,
  companyId: number,
  reminderId: number,
  input: {
    status?: ReminderStatus;
    priority?: ReminderPriority;
    assignedToUserId?: number | null;
    dueDate?: string;
    snoozedUntil?: string | null;
    completionNotes?: string | null;
    resolutionOutcome?: string | null;
    communicationMessageId?: number | null;
    escalatedToUserId?: number | null;
  },
  actorUserId?: number | null
): Promise<CommunicationReminder> {
  const curRes = await tx.query<any>(
    `SELECT * FROM communication_reminders WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, reminderId]
  );
  if (curRes.rows.length === 0) throw new AccountingError(404, 'Reminder not found', 'REMINDER_NOT_FOUND');
  const cur = curRes.rows[0];
  const nextStatus = input.status || cur.status;
  const isCompleting = nextStatus === 'completed' && cur.status !== 'completed';
  const isEscalating = input.escalatedToUserId !== undefined && input.escalatedToUserId !== cur.escalated_to_user_id;

  // Completing a reminder NEVER alters or deletes the linked communications_messages record!
  await tx.query(
    `UPDATE communication_reminders
        SET status = $3,
            priority = $4,
            assigned_to_user_id = $5,
            due_date = $6::DATE,
            snoozed_until = $7::TIMESTAMPTZ,
            completion_notes = $8,
            resolution_outcome = $9,
            communication_message_id = $10,
            escalated_to_user_id = $11,
            escalated_at = CASE WHEN $12 THEN NOW() ELSE escalated_at END,
            completed_at = CASE WHEN $13 THEN NOW() ELSE completed_at END,
            completed_by = CASE WHEN $13 THEN $14 ELSE completed_by END,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      reminderId,
      nextStatus,
      input.priority || cur.priority,
      input.assignedToUserId !== undefined ? input.assignedToUserId : cur.assigned_to_user_id,
      input.dueDate ? formatDateOnly(input.dueDate) : formatDateOnly(cur.due_date),
      input.snoozedUntil !== undefined ? input.snoozedUntil : cur.snoozed_until,
      input.completionNotes !== undefined ? input.completionNotes : cur.completion_notes,
      input.resolutionOutcome !== undefined ? input.resolutionOutcome : cur.resolution_outcome,
      input.communicationMessageId !== undefined ? input.communicationMessageId : cur.communication_message_id,
      input.escalatedToUserId !== undefined ? input.escalatedToUserId : cur.escalated_to_user_id,
      isEscalating,
      isCompleting,
      actorUserId ?? null,
    ]
  );

  // If recurring and completed, create the next occurrence cleanly
  if (isCompleting && cur.recurrence_rule) {
    const base = new Date(`${formatDateOnly(cur.due_date)}T00:00:00.000Z`);
    if (cur.recurrence_rule === 'weekly') base.setUTCDate(base.getUTCDate() + 7);
    else if (cur.recurrence_rule === 'monthly') base.setUTCMonth(base.getUTCMonth() + 1);
    else base.setUTCDate(base.getUTCDate() + 1);
    const nextDate = base.toISOString().slice(0, 10);
    await createReminder(
      tx,
      companyId,
      {
        customerId: cur.customer_id ? Number(cur.customer_id) : null,
        relatedEntityType: cur.related_entity_type,
        relatedEntityId: cur.related_entity_id ? Number(cur.related_entity_id) : null,
        relatedEntityRef: cur.related_entity_ref,
        category: cur.category,
        title: cur.title,
        description: cur.description,
        dueDate: nextDate,
        assignedToUserId: cur.assigned_to_user_id ? Number(cur.assigned_to_user_id) : null,
        priority: cur.priority,
        recurrenceRule: cur.recurrence_rule,
        autoGenerated: true,
        idempotencyKey: `recur:${cur.id}:${nextDate}`,
      },
      actorUserId
    );
  }

  const out = await tx.query<any>(`${REMINDER_SELECT} WHERE cr.company_id = $1 AND cr.id = $2`, [companyId, reminderId]);
  return mapReminder(out.rows[0]);
}

export async function autoGenerateReminders(
  tx: Transaction,
  companyId: number,
  actorUserId?: number | null
): Promise<{ created: number }> {
  let created = 0;
  // 1. Overdue unpaid invoices
  const overdueInv = await tx.query<any>(
    `SELECT id, invoice_number, customer_id, due_date, total::text AS total_amount, amount_paid::text AS amount_paid
       FROM invoices
      WHERE company_id = $1
        AND status IN ('sent', 'overdue', 'partial')
        AND due_date < CURRENT_DATE
        AND balance_due > 0.01
      ORDER BY due_date ASC LIMIT 50`,
    [companyId]
  );
  for (const inv of overdueInv.rows) {
    const invDueDate = formatDateOnly(inv.due_date);
    const key = `auto:invoice_overdue:${inv.id}:${invDueDate}`;
    const existing = await tx.query(
      `SELECT 1 FROM communication_reminders WHERE company_id = $1 AND idempotency_key = $2 LIMIT 1`,
      [companyId, key]
    );
    if (existing.rows.length === 0) {
      await createReminder(
        tx,
        companyId,
        {
          customerId: Number(inv.customer_id),
          relatedEntityType: 'invoice',
          relatedEntityId: Number(inv.id),
          relatedEntityRef: inv.invoice_number,
          category: 'outstanding_balance',
          title: `Follow up overdue invoice ${inv.invoice_number}`,
          description: `Invoice ${inv.invoice_number} passed due date ${invDueDate}.`,
          dueDate: new Date().toISOString().slice(0, 10),
          priority: 'high',
          autoGenerated: true,
          idempotencyKey: key,
        },
        actorUserId
      );
      created += 1;
    }
  }

  // 2. Sent/open quotes expiring within 3 days
  const expQuotes = await tx.query<any>(
    `SELECT id, quote_number, customer_id, valid_until
       FROM quotes
      WHERE company_id = $1
        AND status IN ('sent', 'draft')
        AND valid_until IS NOT NULL
        AND valid_until BETWEEN CURRENT_DATE AND CURRENT_DATE + INTERVAL '3 days'
      ORDER BY valid_until ASC LIMIT 30`,
    [companyId]
  );
  for (const q of expQuotes.rows) {
    const validUntilStr = formatDateOnly(q.valid_until);
    const key = `auto:quote_expiring:${q.id}:${validUntilStr}`;
    const existing = await tx.query(
      `SELECT 1 FROM communication_reminders WHERE company_id = $1 AND idempotency_key = $2 LIMIT 1`,
      [companyId, key]
    );
    if (existing.rows.length === 0) {
      await createReminder(
        tx,
        companyId,
        {
          customerId: Number(q.customer_id),
          relatedEntityType: 'quote',
          relatedEntityId: Number(q.id),
          relatedEntityRef: q.quote_number,
          category: 'quotation',
          title: `Follow up expiring quotation ${q.quote_number}`,
          description: `Quotation ${q.quote_number} expires on ${validUntilStr}.`,
          dueDate: new Date().toISOString().slice(0, 10),
          priority: 'normal',
          autoGenerated: true,
          idempotencyKey: key,
        },
        actorUserId
      );
      created += 1;
    }
  }
  return { created };
}

// ─── Unified Activity Log (4 Clearly Distinguished Source Kinds) ────────

export type ActivitySourceKind =
  | 'communication'
  | 'manual_activity'
  | 'system_event'
  | 'ai_recommendation';

export interface UnifiedActivityEntry {
  id: string;
  sourceKind: ActivitySourceKind;
  activityType: string;
  timestamp: string;
  customerId: number | null;
  customerName: string | null;
  channel: string | null;
  relatedEntityType: string | null;
  relatedEntityId: number | null;
  actor: string | null;
  title: string;
  description: string | null;
  outcome: string | null;
  status: string | null;
  originalId: number;
}

export async function getActivityLog(
  tx: Transaction,
  companyId: number,
  opts: { customerId?: number; sourceKind?: string; limit?: number } = {}
): Promise<UnifiedActivityEntry[]> {
  const limit = Math.min(200, Math.max(1, Number(opts.limit || 100)));
  const items: UnifiedActivityEntry[] = [];
  const custParam = opts.customerId ? Number(opts.customerId) : null;

  // 1. Actual communication events (communications_messages)
  if (!opts.sourceKind || opts.sourceKind === 'all' || opts.sourceKind === 'communication') {
    const res = await tx.query<any>(
      `SELECT cm.id, cm.created_at, cm.customer_id, COALESCE(c.company_name, c.name) AS customer_name,
              cm.channel, cm.direction, cm.purpose, cm.status, cm.subject, cm.body,
              cm.related_entity_type, cm.related_entity_id, cm.recipient, u.username AS actor_name
         FROM communications_messages cm
         LEFT JOIN customers c ON c.company_id = cm.company_id AND c.id = cm.customer_id
         LEFT JOIN users u ON u.id = cm.created_by
        WHERE cm.company_id = $1 ${custParam ? 'AND cm.customer_id = $2' : ''}
        ORDER BY cm.created_at DESC LIMIT $${custParam ? 3 : 2}`,
      custParam ? [companyId, custParam, limit] : [companyId, limit]
    );
    for (const r of res.rows) {
      items.push({
        id: `comm:${r.id}`,
        sourceKind: 'communication',
        activityType: `${r.direction}_${r.purpose || 'message'}`,
        timestamp: String(r.created_at),
        customerId: r.customer_id != null ? Number(r.customer_id) : null,
        customerName: r.customer_name ?? null,
        channel: r.channel,
        relatedEntityType: r.related_entity_type ?? null,
        relatedEntityId: r.related_entity_id != null ? Number(r.related_entity_id) : null,
        actor: r.actor_name || (r.direction === 'inbound' ? r.recipient : 'System'),
        title: r.subject || `${String(r.channel).toUpperCase()} ${r.direction}: ${r.recipient}`,
        description: r.body,
        outcome: r.status,
        status: r.status,
        originalId: Number(r.id),
      });
    }
  }

  // 2. Manually recorded activities (customer_interactions)
  if (!opts.sourceKind || opts.sourceKind === 'all' || opts.sourceKind === 'manual_activity') {
    const res = await tx.query<any>(
      `SELECT ci.id, ci.created_at, ci.customer_id, COALESCE(c.company_name, c.name) AS customer_name,
              ci.interaction_type, ci.direction, ci.subject, ci.body, ci.status, ci.outcome,
              ci.related_entity_type, ci.related_entity_id, u.username AS actor_name
         FROM customer_interactions ci
         LEFT JOIN customers c ON c.company_id = ci.company_id AND c.id = ci.customer_id
         LEFT JOIN users u ON u.id = ci.created_by_user_id
        WHERE ci.company_id = $1 ${custParam ? 'AND ci.customer_id = $2' : ''}
        ORDER BY ci.created_at DESC LIMIT $${custParam ? 3 : 2}`,
      custParam ? [companyId, custParam, limit] : [companyId, limit]
    );
    for (const r of res.rows) {
      items.push({
        id: `ix:${r.id}`,
        sourceKind: 'manual_activity',
        activityType: r.interaction_type,
        timestamp: String(r.created_at),
        customerId: Number(r.customer_id),
        customerName: r.customer_name ?? null,
        channel: r.interaction_type === 'email' || r.interaction_type === 'whatsapp' ? r.interaction_type : null,
        relatedEntityType: r.related_entity_type ?? null,
        relatedEntityId: r.related_entity_id != null ? Number(r.related_entity_id) : null,
        actor: r.actor_name || 'Staff',
        title: r.subject,
        description: r.body ?? null,
        outcome: r.outcome ?? r.status,
        status: r.status,
        originalId: Number(r.id),
      });
    }
  }

  // 3. System-generated reminder/lifecycle events
  if (!opts.sourceKind || opts.sourceKind === 'all' || opts.sourceKind === 'system_event') {
    const res = await tx.query<any>(
      `SELECT cr.id, cr.created_at, cr.customer_id, COALESCE(c.company_name, c.name) AS customer_name,
              cr.category, cr.title, cr.description, cr.status, cr.resolution_outcome,
              cr.related_entity_type, cr.related_entity_id, cr.auto_generated
         FROM communication_reminders cr
         LEFT JOIN customers c ON c.company_id = cr.company_id AND c.id = cr.customer_id
        WHERE cr.company_id = $1 ${custParam ? 'AND cr.customer_id = $2' : ''}
        ORDER BY cr.created_at DESC LIMIT $${custParam ? 3 : 2}`,
      custParam ? [companyId, custParam, limit] : [companyId, limit]
    );
    for (const r of res.rows) {
      items.push({
        id: `rem:${r.id}`,
        sourceKind: 'system_event',
        activityType: `reminder_${r.category}`,
        timestamp: String(r.created_at),
        customerId: r.customer_id != null ? Number(r.customer_id) : null,
        customerName: r.customer_name ?? null,
        channel: null,
        relatedEntityType: r.related_entity_type ?? null,
        relatedEntityId: r.related_entity_id != null ? Number(r.related_entity_id) : null,
        actor: r.auto_generated ? 'System' : 'Staff',
        title: r.title,
        description: r.description ?? null,
        outcome: r.resolution_outcome ?? r.status,
        status: r.status,
        originalId: Number(r.id),
      });
    }
  }

  // 4. AI-generated recommendations (NEVER presented as actual customer statements!)
  if (!opts.sourceKind || opts.sourceKind === 'all' || opts.sourceKind === 'ai_recommendation') {
    const res = await tx.query<any>(
      `SELECT id, created_at, action_type, description, status, parameters
         FROM ai_proposed_actions
        WHERE company_id = $1
        ORDER BY created_at DESC LIMIT $2`,
      [companyId, limit]
    );
    for (const r of res.rows) {
      const p = parseJsonObject(r.parameters);
      const pCust = p.customerId ? Number(p.customerId) : null;
      if (custParam && pCust !== custParam) continue;
      items.push({
        id: `ai:${r.id}`,
        sourceKind: 'ai_recommendation',
        activityType: `ai_${r.action_type}`,
        timestamp: String(r.created_at),
        customerId: pCust,
        customerName: null,
        channel: null,
        relatedEntityType: null,
        relatedEntityId: null,
        actor: 'Prime Intelligence (AI Proposal)',
        title: r.description,
        description: `AI proposed action (${r.action_type}) — status: ${r.status}`,
        outcome: r.status,
        status: r.status,
        originalId: Number(r.id),
      });
    }
  }

  items.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  return items.slice(0, limit);
}

// ─── Consolidated Customer Communication Timeline ───────────────────────

export type TimelineFilter = 'all' | 'communications' | 'transactions' | 'reminders' | 'interactions' | 'marketing';

export interface ConsolidatedTimelineEntry {
  id: string;
  bucket: Exclude<TimelineFilter, 'all'>;
  source: 'communications_messages' | 'customer_interactions' | 'communication_reminders' | 'notifications' | 'invoices' | 'quotes' | 'payments';
  originalId: number;
  timestamp: string;
  typeLabel: string;
  channel: string | null;
  title: string;
  preview: string | null;
  relatedEntityType: string | null;
  relatedEntityId: number | null;
  actor: string | null;
  status: string | null;
  direction: string | null;
  isAiGenerated: boolean;
  deliveryMode?: CommunicationDeliveryMode;
  recipientMasked?: string | null;
  provider?: string | null;
  hasProviderEvidence?: boolean;
  handoffAt?: string | null;
  confirmedSentAt?: string | null;
}

export async function getCustomerCommunicationTimeline(
  tx: Transaction,
  companyId: number,
  customerId: number,
  filter: TimelineFilter = 'all',
  limit = 150
): Promise<ConsolidatedTimelineEntry[]> {
  const entries: ConsolidatedTimelineEntry[] = [];

  // Central Communication Engine records (Inbox, transactional, marketing, inbound replies)
  if (['all', 'communications', 'marketing', 'transactions'].includes(filter)) {
    const res = await tx.query<any>(
      `SELECT cm.id, cm.created_at, cm.direction, cm.channel, cm.category, cm.purpose,
              cm.subject, cm.body, cm.status, cm.related_entity_type, cm.related_entity_id,
              cm.ai_generated, cm.recipient, cm.delivery_mode, cm.provider,
              cm.delivered_at, cm.handoff_at, cm.confirmed_sent_at,
              u.username AS actor_name
         FROM communications_messages cm
         LEFT JOIN users u ON u.id = cm.created_by
        WHERE cm.company_id = $1 AND cm.customer_id = $2
        ORDER BY cm.created_at DESC LIMIT $3`,
      [companyId, customerId, limit]
    );
    for (const r of res.rows) {
      const bucket: Exclude<TimelineFilter, 'all'> =
        r.category === 'marketing'
          ? 'marketing'
          : r.category === 'transactional'
          ? 'transactions'
          : 'communications';
      if (filter !== 'all' && filter !== bucket && !(filter === 'communications' && r.category !== 'marketing')) {
        continue;
      }
      const deliveryMode = (r.delivery_mode || 'unspecified') as CommunicationDeliveryMode;
      const modeTag =
        deliveryMode === 'device_assisted'
          ? 'Device-Assisted'
          : deliveryMode === 'inbound_provider'
          ? 'Inbound Provider'
          : deliveryMode === 'provider'
          ? 'Provider'
          : deliveryMode === 'manual_record'
          ? 'Manual'
          : 'Legacy';
      entries.push({
        id: `comm:${r.id}`,
        bucket,
        source: 'communications_messages',
        originalId: Number(r.id),
        timestamp: String(r.created_at),
        typeLabel: r.direction === 'inbound' ? `Inbound Reply (${modeTag})` : `${modeTag} · ${r.category} · ${r.purpose}`,
        channel: r.channel,
        title: r.subject || `${String(r.channel).toUpperCase()} (${r.direction})`,
        preview: String(r.body || '').slice(0, 240),
        relatedEntityType: r.related_entity_type ?? null,
        relatedEntityId: r.related_entity_id != null ? Number(r.related_entity_id) : null,
        actor: r.direction === 'inbound' ? 'Customer' : r.actor_name || 'System',
        status: r.status,
        direction: r.direction,
        isAiGenerated: Boolean(r.ai_generated),
        deliveryMode,
        recipientMasked: maskRecipientForAudit(r.channel, r.recipient),
        provider: r.provider ?? null,
        hasProviderEvidence: Boolean(r.delivered_at && (deliveryMode === 'provider' || deliveryMode === 'inbound_provider')),
        handoffAt: r.handoff_at ? String(r.handoff_at) : null,
        confirmedSentAt: r.confirmed_sent_at ? String(r.confirmed_sent_at) : null,
      });
    }
  }

  // Reminders & Follow-ups
  if (filter === 'all' || filter === 'reminders') {
    const res = await tx.query<any>(
      `SELECT cr.id, cr.created_at, cr.due_date, cr.category, cr.title, cr.description,
              cr.status, cr.priority, cr.related_entity_type, cr.related_entity_id,
              u.username AS assigned_name
         FROM communication_reminders cr
         LEFT JOIN users u ON u.id = cr.assigned_to_user_id
        WHERE cr.company_id = $1 AND cr.customer_id = $2
        ORDER BY cr.created_at DESC LIMIT $3`,
      [companyId, customerId, limit]
    );
    for (const r of res.rows) {
      entries.push({
        id: `rem:${r.id}`,
        bucket: 'reminders',
        source: 'communication_reminders',
        originalId: Number(r.id),
        timestamp: String(r.created_at),
        typeLabel: `Reminder · ${r.category}`,
        channel: null,
        title: r.title,
        preview: `${r.description || ''} (Due ${formatDateOnly(r.due_date)})`.trim(),
        relatedEntityType: r.related_entity_type ?? null,
        relatedEntityId: r.related_entity_id != null ? Number(r.related_entity_id) : null,
        actor: r.assigned_name || 'Unassigned',
        status: r.status,
        direction: null,
        isAiGenerated: false,
      });
    }
  }

  // Activity Log manual interactions
  if (filter === 'all' || filter === 'interactions') {
    const res = await tx.query<any>(
      `SELECT ci.id, ci.created_at, ci.interaction_type, ci.direction, ci.subject, ci.body,
              ci.status, ci.related_entity_type, ci.related_entity_id, u.username AS actor_name
         FROM customer_interactions ci
         LEFT JOIN users u ON u.id = ci.created_by_user_id
        WHERE ci.company_id = $1 AND ci.customer_id = $2
        ORDER BY ci.created_at DESC LIMIT $3`,
      [companyId, customerId, limit]
    );
    for (const r of res.rows) {
      entries.push({
        id: `ix:${r.id}`,
        bucket: 'interactions',
        source: 'customer_interactions',
        originalId: Number(r.id),
        timestamp: String(r.created_at),
        typeLabel: r.interaction_type,
        channel: r.interaction_type === 'email' || r.interaction_type === 'whatsapp' ? r.interaction_type : null,
        title: r.subject,
        preview: r.body ? String(r.body).slice(0, 240) : null,
        relatedEntityType: r.related_entity_type ?? null,
        relatedEntityId: r.related_entity_id != null ? Number(r.related_entity_id) : null,
        actor: r.actor_name || 'Staff',
        status: r.status,
        direction: r.direction,
        isAiGenerated: false,
      });
    }
  }

  // Existing Notification Engine records (linked cleanly, read-only)
  if (filter === 'all' || filter === 'communications') {
    const res = await tx.query<any>(
      `SELECT id, created_at, channel, event_type, title, message, status, entity_type, entity_id
         FROM notifications
        WHERE company_id = $1 AND customer_id = $2
        ORDER BY created_at DESC LIMIT $3`,
      [companyId, customerId, limit]
    );
    for (const r of res.rows) {
      entries.push({
        id: `notif:${r.id}`,
        bucket: 'communications',
        source: 'notifications',
        originalId: Number(r.id),
        timestamp: String(r.created_at),
        typeLabel: `Notification · ${r.event_type}`,
        channel: r.channel,
        title: r.title,
        preview: String(r.message || '').slice(0, 240),
        relatedEntityType: r.entity_type ?? null,
        relatedEntityId: r.entity_id != null ? Number(r.entity_id) : null,
        actor: 'Notification Engine',
        status: r.status,
        direction: 'outbound',
        isAiGenerated: false,
      });
    }
  }

  // Authoritative Transaction events
  if (filter === 'all' || filter === 'transactions') {
    const invRes = await tx.query<any>(
      `SELECT id, invoice_number, invoice_date, status, total::text AS total_amount
         FROM invoices WHERE company_id = $1 AND customer_id = $2 ORDER BY invoice_date DESC LIMIT 30`,
      [companyId, customerId]
    );
    for (const r of invRes.rows) {
      entries.push({
        id: `inv:${r.id}`,
        bucket: 'transactions',
        source: 'invoices',
        originalId: Number(r.id),
        timestamp: `${formatDateOnly(r.invoice_date)}T12:00:00.000Z`,
        typeLabel: 'Invoice',
        channel: null,
        title: `Invoice ${r.invoice_number}`,
        preview: `Total: ${r.total_amount} · Status: ${r.status}`,
        relatedEntityType: 'invoice',
        relatedEntityId: Number(r.id),
        actor: 'ERP',
        status: r.status,
        direction: null,
        isAiGenerated: false,
      });
    }
    const qRes = await tx.query<any>(
      `SELECT id, quote_number, created_at, status, total::text AS total_amount
         FROM quotes WHERE company_id = $1 AND customer_id = $2 ORDER BY created_at DESC LIMIT 30`,
      [companyId, customerId]
    );
    for (const r of qRes.rows) {
      entries.push({
        id: `qt:${r.id}`,
        bucket: 'transactions',
        source: 'quotes',
        originalId: Number(r.id),
        timestamp: String(r.created_at),
        typeLabel: 'Quotation',
        channel: null,
        title: `Quotation ${r.quote_number}`,
        preview: `Total: ${r.total_amount} · Status: ${r.status}`,
        relatedEntityType: 'quote',
        relatedEntityId: Number(r.id),
        actor: 'ERP',
        status: r.status,
        direction: null,
        isAiGenerated: false,
      });
    }
  }

  entries.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  return entries.slice(0, limit);
}

// ─── Transaction-Triggered Communication Settings & Prep ────────────────

export type TransactionCommMode = 'suggest_and_confirm' | 'auto_send' | 'disabled';

export const ALLOWED_TRANSACTION_COMM_TYPES: Record<
  string,
  { purpose: string; label: string; category: CommunicationCategory; defaultSubject: string; defaultBody: string }
> = {
  quotation: {
    purpose: 'quote_send',
    label: 'Send Quotation',
    category: 'transactional',
    defaultSubject: 'Quotation {{docNumber}} from {{companyName}}',
    defaultBody: 'Hello {{customerName}}, please find quotation {{docNumber}} for {{amount}} from {{companyName}}. Reply here if you would like to confirm or adjust.',
  },
  invoice: {
    purpose: 'invoice_send',
    label: 'Send Invoice',
    category: 'transactional',
    defaultSubject: 'Invoice {{docNumber}} from {{companyName}}',
    defaultBody: 'Hello {{customerName}}, invoice {{docNumber}} totaling {{amount}} has been issued by {{companyName}}.{{dueClause}} Thank you for your business.',
  },
  customer_advance: {
    purpose: 'advance_receipt',
    label: 'Send Advance Receipt',
    category: 'transactional',
    defaultSubject: 'Advance Receipt {{docNumber}} from {{companyName}}',
    defaultBody: 'Hello {{customerName}}, we confirm receipt of your advance payment {{docNumber}} of {{amount}}. Thank you, {{companyName}}.',
  },
  customer_payment: {
    purpose: 'payment_receipt',
    label: 'Send Payment Receipt',
    category: 'transactional',
    defaultSubject: 'Payment Receipt {{docNumber}} from {{companyName}}',
    defaultBody: 'Hello {{customerName}}, thank you for your payment {{docNumber}} of {{amount}} received by {{companyName}}.',
  },
  credit_memo: {
    purpose: 'credit_note',
    label: 'Send Credit Note',
    category: 'transactional',
    defaultSubject: 'Credit Note {{docNumber}} from {{companyName}}',
    defaultBody: 'Hello {{customerName}}, credit note {{docNumber}} for {{amount}} has been issued to your account by {{companyName}}.',
  },
  sales_order: {
    purpose: 'order_confirmation',
    label: 'Send Order Confirmation',
    category: 'transactional',
    defaultSubject: 'Order Confirmation {{docNumber}} from {{companyName}}',
    defaultBody: 'Hello {{customerName}}, your sales order {{docNumber}} ({{amount}}) is confirmed and queued with {{companyName}}.',
  },
  delivery_note: {
    purpose: 'delivery_confirmation',
    label: 'Send Delivery Confirmation',
    category: 'transactional',
    defaultSubject: 'Delivery Note {{docNumber}} from {{companyName}}',
    defaultBody: 'Hello {{customerName}}, delivery note {{docNumber}} has been prepared/dispatched by {{companyName}}.',
  },
  customer_statement: {
    purpose: 'customer_statement',
    label: 'Send Customer Statement',
    category: 'transactional',
    defaultSubject: 'Account Statement from {{companyName}}',
    defaultBody: 'Hello {{customerName}}, please find your latest account statement from {{companyName}}. Current balance: {{amount}}.',
  },
  production_job: {
    purpose: 'production_update',
    label: 'Production Notification',
    category: 'transactional',
    defaultSubject: 'Production Update — {{docNumber}}',
    defaultBody: 'Hello {{customerName}}, your print job {{docNumber}} at {{companyName}} has an update: {{status}}.',
  },
  job_completion: {
    purpose: 'collection_ready',
    label: 'Ready for Collection',
    category: 'transactional',
    defaultSubject: 'Ready for Collection — {{docNumber}}',
    defaultBody: 'Hello {{customerName}}, great news! Job {{docNumber}} is complete and ready for collection at {{companyName}}.',
  },
};

export const DISALLOWED_CUSTOMER_COMM_TYPES = new Set(['supplier_bill', 'bill', 'general_journal', 'journal_entry']);

const TXN_COMM_SETTINGS_KEY = 'communications.transaction_defaults';

export async function getTransactionCommSettings(
  tx: Transaction,
  companyId: number
): Promise<Record<string, TransactionCommMode>> {
  const defaults: Record<string, TransactionCommMode> = {};
  for (const key of Object.keys(ALLOWED_TRANSACTION_COMM_TYPES)) {
    defaults[key] = 'suggest_and_confirm';
  }
  const res = await tx.query<{ setting_value: string }>(
    `SELECT setting_value FROM company_settings WHERE company_id = $1 AND setting_key = $2 LIMIT 1`,
    [companyId, TXN_COMM_SETTINGS_KEY]
  );
  if (res.rows[0]?.setting_value) {
    try {
      const parsed = JSON.parse(res.rows[0].setting_value);
      for (const [k, v] of Object.entries(parsed)) {
        if (k in ALLOWED_TRANSACTION_COMM_TYPES && ['suggest_and_confirm', 'auto_send', 'disabled'].includes(String(v))) {
          defaults[k] = v as TransactionCommMode;
        }
      }
    } catch {
      // ignore invalid json
    }
  }
  return defaults;
}

export async function saveTransactionCommSettings(
  tx: Transaction,
  companyId: number,
  updates: Record<string, unknown>
): Promise<Record<string, TransactionCommMode>> {
  const current = await getTransactionCommSettings(tx, companyId);
  for (const [k, v] of Object.entries(updates || {})) {
    if (DISALLOWED_CUSTOMER_COMM_TYPES.has(k)) continue;
    if (k in ALLOWED_TRANSACTION_COMM_TYPES && ['suggest_and_confirm', 'auto_send', 'disabled'].includes(String(v))) {
      current[k] = v as TransactionCommMode;
    }
  }
  await tx.query(
    `INSERT INTO company_settings (company_id, setting_key, setting_value)
     VALUES ($1, $2, $3)
     ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
    [companyId, TXN_COMM_SETTINGS_KEY, JSON.stringify(current)]
  );
  return current;
}

export async function prepareTransactionCommunication(
  tx: Transaction,
  companyId: number,
  input: {
    transactionType: string;
    entityId: number;
    customerId: number;
    docNumber: string;
    amount?: string | number | null;
    dueDate?: string | null;
    status?: string | null;
  }
) {
  const typeKey = String(input.transactionType || '').trim().toLowerCase();
  if (DISALLOWED_CUSTOMER_COMM_TYPES.has(typeKey)) {
    throw new AccountingError(
      400,
      `Transaction type '${typeKey}' is an internal workflow and must not trigger customer communications.`,
      'DISALLOWED_TRANSACTION_COMM'
    );
  }
  const spec = ALLOWED_TRANSACTION_COMM_TYPES[typeKey];
  if (!spec) {
    throw new AccountingError(400, `Unsupported transaction communication type '${typeKey}'`, 'UNSUPPORTED_TRANSACTION_TYPE');
  }

  const settings = await getTransactionCommSettings(tx, companyId);
  const compRes = await tx.query<{ name: string; currency_symbol: string }>(
    `SELECT name, currency_symbol FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const companyName = compRes.rows[0]?.name || 'PrintFlow';
  const currency = compRes.rows[0]?.currency_symbol || 'K';
  const recipientInfo = await resolveCustomerRecipients(tx, companyId, input.customerId, spec.category, spec.purpose);

  // Check if already sent for this exact transaction to prevent duplicates on retry/reopen
  const existing = await tx.query<any>(
    `SELECT id, status, channel, sent_at FROM communications_messages
      WHERE company_id = $1 AND related_entity_type = $2 AND related_entity_id = $3
        AND purpose = $4 AND status NOT IN ('failed', 'cancelled')
      ORDER BY created_at DESC LIMIT 1`,
    [companyId, typeKey, input.entityId, spec.purpose]
  );

  // Try matching active custom template first
  const tplRes = await tx.query<any>(
    `SELECT id, subject, body, channel FROM communication_templates
      WHERE company_id = $1 AND is_active = TRUE AND purpose = $2
      ORDER BY version DESC, id DESC LIMIT 1`,
    [companyId, spec.purpose]
  );
  const tpl = tplRes.rows[0] || null;
  const dueClause = input.dueDate ? ` Due date: ${formatDateOnly(input.dueDate)}.` : '';
  const values = {
    customerName: recipientInfo.customerName,
    companyName,
    docNumber: input.docNumber,
    amount: input.amount != null ? `${currency} ${input.amount}` : '',
    dueClause,
    status: input.status || '',
  };

  const policy = await getCommunicationPolicy(tx, companyId);
  return {
    transactionType: typeKey,
    purpose: spec.purpose,
    label: spec.label,
    category: spec.category,
    mode: settings[typeKey],
    policy,
    deviceAssistedAvailable: policy.deviceAssistedEnabled,
    alreadySent: existing.rows.length > 0 ? existing.rows[0] : null,
    idempotencyKey: `txn:${typeKey}:${input.entityId}:${spec.purpose}`,
    templateId: tpl ? Number(tpl.id) : null,
    subject: renderTemplate(tpl?.subject || spec.defaultSubject, values),
    body: renderTemplate(tpl?.body || spec.defaultBody, values),
    recipientInfo,
  };
}

// ─── Company Communication Policy & Device-Assisted Handoff ─────────────

const COMM_POLICY_SETTINGS_KEY = 'communications.policy';

export async function getCommunicationPolicy(
  tx: Transaction,
  companyId: number
): Promise<CompanyCommunicationPolicy> {
  const res = await tx.query<{ setting_value: string }>(
    `SELECT setting_value FROM company_settings WHERE company_id = $1 AND setting_key = $2 LIMIT 1`,
    [companyId, COMM_POLICY_SETTINGS_KEY]
  );
  const policy: CompanyCommunicationPolicy = {
    ...DEFAULT_COMMUNICATION_POLICY,
    approvedChannels: [...DEFAULT_COMMUNICATION_POLICY.approvedChannels],
  };
  if (res.rows[0]?.setting_value) {
    try {
      const parsed = JSON.parse(res.rows[0].setting_value);
      if (typeof parsed.deviceAssistedEnabled === 'boolean') policy.deviceAssistedEnabled = parsed.deviceAssistedEnabled;
      if (Array.isArray(parsed.approvedChannels)) {
        const filtered = parsed.approvedChannels.filter((c: any): c is DeviceChannel =>
          ['whatsapp', 'sms', 'email'].includes(String(c))
        );
        policy.approvedChannels = filtered;
      }
      if (typeof parsed.allowPersonalDevice === 'boolean') policy.allowPersonalDevice = parsed.allowPersonalDevice;
      if (typeof parsed.approvedAccountPolicyNote === 'string') {
        policy.approvedAccountPolicyNote = parsed.approvedAccountPolicyNote.slice(0, 500);
      }
      if (typeof parsed.providerDeliveryEnabled === 'boolean') policy.providerDeliveryEnabled = parsed.providerDeliveryEnabled;
      if (parsed.defaultDeliveryMode === 'device_assisted' || parsed.defaultDeliveryMode === 'provider') {
        policy.defaultDeliveryMode = parsed.defaultDeliveryMode;
      }
      const exp = Number(parsed.handoffExpiryMinutes);
      if (Number.isFinite(exp) && exp >= 5 && exp <= 1440) {
        policy.handoffExpiryMinutes = Math.round(exp);
      }
    } catch {
      // ignore corrupted policy JSON; return safe defaults
    }
  }
  return policy;
}

export async function saveCommunicationPolicy(
  tx: Transaction,
  companyId: number,
  updates: Partial<CompanyCommunicationPolicy>,
  actorUserId?: number | null
): Promise<CompanyCommunicationPolicy> {
  const current = await getCommunicationPolicy(tx, companyId);
  const next: CompanyCommunicationPolicy = {
    deviceAssistedEnabled:
      typeof updates.deviceAssistedEnabled === 'boolean'
        ? updates.deviceAssistedEnabled
        : current.deviceAssistedEnabled,
    approvedChannels: Array.isArray(updates.approvedChannels)
      ? Array.from(
          new Set(
            updates.approvedChannels.filter((c): c is DeviceChannel =>
              ['whatsapp', 'sms', 'email'].includes(String(c))
            )
          )
        )
      : current.approvedChannels,
    allowPersonalDevice:
      typeof updates.allowPersonalDevice === 'boolean'
        ? updates.allowPersonalDevice
        : current.allowPersonalDevice,
    approvedAccountPolicyNote:
      typeof updates.approvedAccountPolicyNote === 'string'
        ? updates.approvedAccountPolicyNote.trim().slice(0, 500)
        : current.approvedAccountPolicyNote,
    providerDeliveryEnabled:
      typeof updates.providerDeliveryEnabled === 'boolean'
        ? updates.providerDeliveryEnabled
        : current.providerDeliveryEnabled,
    defaultDeliveryMode:
      updates.defaultDeliveryMode === 'device_assisted' || updates.defaultDeliveryMode === 'provider'
        ? updates.defaultDeliveryMode
        : current.defaultDeliveryMode,
    handoffExpiryMinutes:
      updates.handoffExpiryMinutes !== undefined
        ? Math.min(1440, Math.max(5, Math.round(Number(updates.handoffExpiryMinutes) || 60)))
        : current.handoffExpiryMinutes,
  };
  await tx.query(
    `INSERT INTO company_settings (company_id, setting_key, setting_value)
     VALUES ($1, $2, $3)
     ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
    [companyId, COMM_POLICY_SETTINGS_KEY, JSON.stringify(next)]
  );
  const changedFields = (Object.keys(next) as (keyof CompanyCommunicationPolicy)[]).filter(
    k => JSON.stringify(current[k]) !== JSON.stringify(next[k])
  );
  if (changedFields.length > 0) {
    await writeAuditLog(tx, {
      companyId,
      actorUserId: actorUserId ?? null,
      action: 'communications.policy.updated',
      tableName: 'company_settings',
      recordId: companyId,
      oldValues: current as unknown as Record<string, unknown>,
      newValues: next as unknown as Record<string, unknown>,
      changedFields,
      source: 'communications',
    });
  }
  return next;
}

export interface PrepareDeviceHandoffInput {
  channel: DeviceChannel;
  recipient: string;
  cc?: string | null;
  subject?: string | null;
  body: string;
  category?: CommunicationCategory;
  purpose?: string;
  customerId?: number | null;
  contactId?: number | null;
  relatedEntityType?: string | null;
  relatedEntityId?: number | null;
  relatedReminderId?: number | null;
  templateId?: number | null;
  hasDocument?: boolean;
  idempotencyKey?: string | null;
  platform?: DevicePlatform;
  aiGenerated?: boolean;
  aiRequestRef?: string | null;
}

export async function prepareDeviceHandoff(
  tx: Transaction,
  companyId: number,
  input: PrepareDeviceHandoffInput,
  actorUserId?: number | null
) {
  const channel = String(input.channel || '').toLowerCase() as DeviceChannel;
  if (!['whatsapp', 'sms', 'email'].includes(channel)) {
    throw new AccountingError(400, 'Channel must be whatsapp, sms, or email', 'INVALID_CHANNEL');
  }

  // Block internal workflows from customer-facing device handoffs
  const entityType = String(input.relatedEntityType || '').trim().toLowerCase();
  if (entityType && DISALLOWED_CUSTOMER_COMM_TYPES.has(entityType)) {
    throw new AccountingError(
      400,
      `Transaction type '${entityType}' is an internal workflow and must not trigger customer communications.`,
      'DISALLOWED_TRANSACTION_COMM'
    );
  }

  // Enforce company-level policy
  const policy = await getCommunicationPolicy(tx, companyId);
  if (!policy.deviceAssistedEnabled) {
    throw new AccountingError(
      403,
      'Device-assisted messaging is disabled by your company communication policy.',
      'DEVICE_HANDOFF_DISABLED'
    );
  }
  if (!policy.approvedChannels.includes(channel)) {
    throw new AccountingError(
      403,
      `Channel '${channel}' is not approved for device-assisted messaging under company policy.`,
      'CHANNEL_NOT_APPROVED'
    );
  }

  const msgBody = String(input.body || '').trim();
  if (!msgBody) {
    throw new AccountingError(400, 'Message body is required.', 'EMPTY_MESSAGE');
  }

  // Validate recipient & construct safe handoff URL (server-side validation + normalization)
  const countryContext = await getCompanyCountryContext(tx, companyId);
  let normalizedRecipient = String(input.recipient || '').trim();
  let normalizedCc = '';
  let handoffUrl = '';
  let scheme = '';
  let privacyNotice = '';
  let attachmentNote: string | null = null;
  let warning: string | null = null;

  if (channel === 'whatsapp') {
    const wa = buildWhatsAppHandoffUrl(normalizedRecipient, msgBody, { countryContext });
    if (!wa.ok) throw new AccountingError(400, wa.reason, wa.code);
    normalizedRecipient = wa.e164 || normalizedRecipient;
    handoffUrl = wa.url;
    scheme = wa.scheme;
    privacyNotice = wa.privacyNotice;
  } else if (channel === 'sms') {
    const sms = buildSmsHandoffUrl(normalizedRecipient, msgBody, {
      countryContext,
      platform: input.platform,
    });
    if (!sms.ok) throw new AccountingError(400, sms.reason, sms.code);
    normalizedRecipient = sms.e164;
    handoffUrl = sms.url;
    scheme = sms.scheme;
    privacyNotice = sms.privacyNotice;
    warning = sms.longMessageWarning;
  } else {
    const emCheck = validateEmailAddress(normalizedRecipient);
    if (!emCheck.ok) throw new AccountingError(400, emCheck.reason, emCheck.code);
    const ccCheck = parseAndValidateCcList(input.cc);
    if (!ccCheck.ok) throw new AccountingError(400, ccCheck.reason, ccCheck.code);
    const em = buildEmailHandoffUrl({
      to: emCheck.email,
      cc: ccCheck.joined,
      subject: input.subject || null,
      body: msgBody,
      hasDocument: Boolean(input.hasDocument),
    });
    if (!em.ok) throw new AccountingError(400, em.reason, em.code);
    normalizedRecipient = em.to;
    normalizedCc = em.cc;
    handoffUrl = em.url;
    scheme = em.scheme;
    privacyNotice = em.privacyNotice;
    attachmentNote = em.attachmentNote;
    warning = em.urlTooLongWarning;
  }

  // Enforce consent, do_not_contact, and suppression lists BEFORE preparing handoff URL!
  const category: CommunicationCategory = input.category || 'operational';
  const eligibility = await checkRecipientEligibility(tx, companyId, {
    channel,
    recipient: normalizedRecipient,
    customerId: input.customerId ?? null,
    category,
  });
  if (!eligibility.allowed) {
    throw new AccountingError(
      422,
      eligibility.reason || `Recipient blocked (${eligibility.code})`,
      String(eligibility.code || 'RECIPIENT_BLOCKED').toUpperCase()
    );
  }

  // Reuse canonical record by idempotency key (zero duplicates on reopen/retry!)
  const maskedRecipient = maskRecipientForAudit(channel, normalizedRecipient);
  const metadata = {
    scheme,
    platform: input.platform || 'unknown',
    recipientMasked: maskedRecipient,
    personalDeviceAllowed: policy.allowPersonalDevice,
    messageLength: msgBody.length,
    hasDocument: Boolean(input.hasDocument),
  };

  const message = await queueMessage(tx, companyId, {
    channel,
    recipient: normalizedRecipient,
    ccRecipients: normalizedCc || null,
    subject: channel === 'email' ? (input.subject ? String(input.subject).replace(/[\r\n]+/g, ' ').trim() : null) : null,
    body: msgBody,
    category,
    purpose: input.purpose || 'general',
    customerId: input.customerId ?? null,
    contactId: input.contactId ?? null,
    relatedEntityType: input.relatedEntityType ?? null,
    relatedEntityId: input.relatedEntityId ?? null,
    relatedReminderId: input.relatedReminderId ?? null,
    templateId: input.templateId ?? null,
    status: 'draft',
    deliveryMode: 'device_assisted',
    handoffMetadata: metadata,
    idempotencyKey: input.idempotencyKey ?? null,
    aiGenerated: Boolean(input.aiGenerated),
    aiRequestRef: input.aiRequestRef ?? null,
    createdBy: actorUserId ?? null,
    skipConsentCheck: true, // already strictly checked above
  });

  return {
    message,
    handoff: {
      channel,
      scheme,
      url: handoffUrl,
      recipient: normalizedRecipient,
      recipientMasked: maskedRecipient,
      cc: normalizedCc || null,
      requiresManualSend: true,
      attachmentNote,
      warning,
      privacyNotice,
      allowPersonalDevice: policy.allowPersonalDevice,
      approvedAccountPolicyNote: policy.approvedAccountPolicyNote,
      expiryMinutes: policy.handoffExpiryMinutes,
    },
  };
}

export type DeviceHandoffAction =
  | 'handed_off'
  | 'user_confirmed_sent'
  | 'cancelled'
  | 'unknown'
  | 'fallback_copied'
  | 'pdf_downloaded';

export async function recordDeviceHandoffEvent(
  tx: Transaction,
  companyId: number,
  messageId: number,
  action: DeviceHandoffAction,
  options: {
    detail?: string | null;
    platform?: DevicePlatform;
    actorUserId?: number | null;
  } = {}
): Promise<CommunicationMessage> {
  const rowRes = await tx.query<any>(
    `SELECT * FROM communications_messages WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, messageId]
  );
  if (rowRes.rows.length === 0) {
    throw new AccountingError(404, `Communication message ${messageId} not found`, 'MESSAGE_NOT_FOUND');
  }
  const msg = rowRes.rows[0];
  const current = msg.status as CommunicationStatus;
  const maskedRecipient = maskRecipientForAudit(msg.channel, msg.recipient);

  // Informational fallback events never mutate status or fabricate delivery
  if (action === 'fallback_copied' || action === 'pdf_downloaded') {
    await recordDeliveryEvent(tx, companyId, messageId, {
      eventType: action === 'fallback_copied' ? 'handoff_fallback_copied' : 'handoff_pdf_downloaded',
      provider: 'device_assisted',
      providerStatus: current,
      detail:
        options.detail ||
        (action === 'fallback_copied'
          ? 'Employee copied message/recipient fallback'
          : 'Employee downloaded PDF for manual email attachment'),
      payload: { recipientMasked: maskedRecipient, platform: options.platform || 'unknown' },
      actorUserId: options.actorUserId ?? null,
    });
    const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [companyId, messageId]);
    return mapMessageJoined(out.rows[0]);
  }

  // Never allow device handoff events to overwrite verified provider delivery evidence
  if (current === 'delivered' || current === 'read' || current === 'sent') {
    throw new AccountingError(
      409,
      'Cannot modify a message with existing provider submission or delivery evidence.',
      'INVALID_TRANSITION'
    );
  }

  // Once confirmed by an employee, attribution and timestamp are permanent unless
  // corrected through a separately authorized administrative process.
  const alreadyConfirmed =
    current === 'user_confirmed_sent' ||
    msg.confirmed_sent_at != null ||
    msg.confirmed_sent_by != null;

  if (alreadyConfirmed && action !== 'user_confirmed_sent') {
    throw new AccountingError(
      409,
      'This message already has a recorded employee send confirmation and cannot be modified via device handoff events.',
      'CONFIRMATION_ALREADY_RECORDED'
    );
  }

  const policy = await getCommunicationPolicy(tx, companyId);
  const existingMeta = parseJsonObject(msg.handoff_metadata_json);
  const nextMeta = {
    ...existingMeta,
    recipientMasked: maskedRecipient,
    platform: options.platform || (existingMeta.platform as string) || 'unknown',
  };

  if (action === 'handed_off') {
    await tx.query(
      `UPDATE communications_messages
          SET status = 'handed_off',
              delivery_state = 'handed_off',
              delivery_mode = 'device_assisted',
              handoff_channel = channel,
              handoff_at = COALESCE(handoff_at, NOW()),
              handoff_expires_at = NOW() + ($3::INTEGER * INTERVAL '1 minute'),
              handoff_metadata_json = $4::JSONB,
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, messageId, policy.handoffExpiryMinutes, JSON.stringify(nextMeta)]
    );
    await recordDeliveryEvent(tx, companyId, messageId, {
      eventType: 'handed_off',
      provider: 'device_assisted',
      providerStatus: 'handed_off',
      detail: options.detail || `External ${msg.channel} application opened (manual send required)`,
      payload: { recipientMasked: maskedRecipient, channel: msg.channel, platform: nextMeta.platform },
      actorUserId: options.actorUserId ?? null,
    });
  } else if (action === 'user_confirmed_sent') {
    const incomingActor = options.actorUserId != null ? Number(options.actorUserId) : null;
    const assertIdempotentOrReject = (row: any) => {
      const existingActor = row.confirmed_sent_by != null ? Number(row.confirmed_sent_by) : null;
      if (incomingActor != null && existingActor != null && existingActor !== incomingActor) {
        throw new AccountingError(
          409,
          'Send confirmation was already recorded by another employee and cannot be overwritten.',
          'CONFIRMATION_ALREADY_RECORDED'
        );
      }
      if (incomingActor != null && existingActor == null) {
        throw new AccountingError(
          409,
          'Send confirmation is already recorded and cannot be reassigned without an authorized correction.',
          'CONFIRMATION_ALREADY_RECORDED'
        );
      }
    };

    if (alreadyConfirmed) {
      assertIdempotentOrReject(msg);
      const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [companyId, messageId]);
      return mapMessageJoined(out.rows[0]);
    }

    // Atomic conditional update guarantees first confirmation wins even under concurrency.
    // Employee confirmation is distinct from provider delivery evidence (never sets delivered_at!).
    const upd = await tx.query<{ id: number }>(
      `UPDATE communications_messages
          SET status = 'user_confirmed_sent',
              delivery_state = 'user_confirmed_sent',
              delivery_mode = 'device_assisted',
              confirmed_sent_by = $3::BIGINT,
              confirmed_sent_at = NOW(),
              handoff_metadata_json = $4::JSONB,
              error = NULL,
              updated_at = NOW()
        WHERE company_id = $1
          AND id = $2
          AND status <> 'user_confirmed_sent'
          AND confirmed_sent_at IS NULL
          AND confirmed_sent_by IS NULL
          AND status NOT IN ('delivered', 'read', 'sent')
        RETURNING id`,
      [companyId, messageId, incomingActor, JSON.stringify(nextMeta)]
    );

    if (upd.rows.length === 0) {
      // Another transaction confirmed or advanced status concurrently — re-check under lock.
      const recheck = await tx.query<any>(
        `SELECT status, confirmed_sent_by, confirmed_sent_at FROM communications_messages WHERE company_id = $1 AND id = $2 FOR UPDATE`,
        [companyId, messageId]
      );
      if (recheck.rows.length > 0) {
        const latest = recheck.rows[0];
        if (latest.status === 'delivered' || latest.status === 'read' || latest.status === 'sent') {
          throw new AccountingError(
            409,
            'Cannot modify a message with existing provider submission or delivery evidence.',
            'INVALID_TRANSITION'
          );
        }
        assertIdempotentOrReject(latest);
        const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [companyId, messageId]);
        return mapMessageJoined(out.rows[0]);
      }
      throw new AccountingError(404, `Communication message ${messageId} not found`, 'MESSAGE_NOT_FOUND');
    }

    await recordDeliveryEvent(tx, companyId, messageId, {
      eventType: 'user_confirmed_sent',
      provider: 'device_assisted',
      providerStatus: 'user_confirmed_sent',
      detail: options.detail || `Employee confirmed pressing Send in ${msg.channel} (not provider delivery evidence)`,
      payload: { recipientMasked: maskedRecipient, channel: msg.channel },
      actorUserId: incomingActor,
    });
  } else if (action === 'cancelled') {
    await tx.query(
      `UPDATE communications_messages
          SET status = 'cancelled',
              delivery_state = 'cancelled',
              error = $3,
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, messageId, options.detail || 'Employee cancelled device-assisted send']
    );
    await recordDeliveryEvent(tx, companyId, messageId, {
      eventType: 'cancelled',
      provider: 'device_assisted',
      providerStatus: 'cancelled',
      detail: options.detail || 'Employee cancelled device-assisted send',
      payload: { recipientMasked: maskedRecipient, channel: msg.channel },
      actorUserId: options.actorUserId ?? null,
    });
  } else if (action === 'unknown') {
    await tx.query(
      `UPDATE communications_messages
          SET status = 'unknown',
              delivery_state = 'unknown',
              error = $3,
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, messageId, options.detail || 'Messaging window closed without confirming send']
    );
    await recordDeliveryEvent(tx, companyId, messageId, {
      eventType: 'handoff_unknown',
      provider: 'device_assisted',
      providerStatus: 'unknown',
      detail: options.detail || 'Sending outcome unknown — handoff closed without employee confirmation',
      payload: { recipientMasked: maskedRecipient, channel: msg.channel },
      actorUserId: options.actorUserId ?? null,
    });
  }

  const out = await tx.query<any>(`${MESSAGE_SELECT} WHERE cm.company_id = $1 AND cm.id = $2`, [companyId, messageId]);
  return mapMessageJoined(out.rows[0]);
}

/**
 * Transitions abandoned `handed_off` / `whatsapp_opened` messages past their expiry
 * to `unknown` (NEVER `cancelled` or `sent`).
 */
export async function expireStaleDeviceHandoffs(
  tx: Transaction,
  companyId: number
): Promise<{ expiredCount: number; messageIds: number[] }> {
  const res = await tx.query<{ id: number; channel: string }>(
    `UPDATE communications_messages
        SET status = 'unknown',
            delivery_state = 'unknown',
            error = COALESCE(error, 'Device handoff expired without employee confirmation'),
            updated_at = NOW()
      WHERE company_id = $1
        AND status IN ('handed_off', 'whatsapp_opened')
        AND handoff_expires_at IS NOT NULL
        AND handoff_expires_at < NOW()
      RETURNING id, channel`,
    [companyId]
  );
  const messageIds: number[] = [];
  for (const r of res.rows) {
    const id = Number(r.id);
    messageIds.push(id);
    await recordDeliveryEvent(tx, companyId, id, {
      eventType: 'handoff_unknown',
      provider: 'device_assisted',
      providerStatus: 'unknown',
      detail: `Device handoff expired without employee confirmation (${r.channel})`,
    });
  }
  return { expiredCount: messageIds.length, messageIds };
}

