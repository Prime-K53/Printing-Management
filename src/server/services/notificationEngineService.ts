import crypto from 'node:crypto';
import { Transaction } from '@electric-sql/pglite';
import { ServerDatabase } from '../db.ts';
import { writeAuditLog } from '../audit.ts';
import { AccountingError, ActorContext } from './accountingEngine.ts';
import {
  getCompanyCountryContext,
  prepareWhatsAppDelivery,
  updateWhatsAppDeliveryState,
} from './whatsappDeliveryService.ts';
import { renderTemplate } from './communicationsService.ts';
import { isTwilioConfigured, sendTwilioMessage, twilioConfigFromEnv } from './twilioService.ts';
import {
  buildWhatsAppConversationUrl,
  maskPhoneForAudit,
  normalizePhoneToInternational,
} from '../../shared/whatsapp.ts';

// ─── Types ──────────────────────────────────────────────────────────────

export type NotificationCategory =
  | 'assessment'
  | 'contract'
  | 'payment'
  | 'billing'
  | 'inventory'
  | 'purchasing'
  | 'production'
  | 'delivery'
  | 'system';

export type NotificationPriority = 'low' | 'normal' | 'high' | 'urgent';
export type NotificationChannel = 'internal' | 'whatsapp' | 'both';
export type NotificationStatus =
  | 'scheduled'
  | 'late_scheduled'
  | 'queued'
  | 'processing'
  | 'prepared'
  | 'sent'
  | 'delivered'
  | 'failed'
  | 'cancelled'
  | 'superseded'
  | 'skipped';

export type DeliveryStatus =
  | 'pending'
  | 'processing'
  | 'prepared'
  | 'opened'
  | 'user_confirmed_sent'
  | 'confirmed_delivered'
  | 'failed_retryable'
  | 'failed_permanent'
  | 'cancelled';

export type ConfirmationStatus =
  | 'unconfirmed'
  | 'awaiting_user_send'
  | 'user_confirmed'
  | 'provider_confirmed'
  | 'in_app_available'
  | 'failed'
  | 'cancelled';

export interface NotificationRuleRecord {
  id: number;
  companyId: number;
  ruleKey: string;
  eventType: string;
  name: string;
  description: string | null;
  category: NotificationCategory;
  priority: NotificationPriority;
  channel: NotificationChannel;
  offsetDays: number;
  sendTimeLocal: string;
  isEnabled: boolean;
  isSystemProtected: boolean;
  recipientStrategy: string;
  targetRoles: string[];
  templateTitle: string;
  templateBody: string;
  config: Record<string, unknown>;
  updatedAt: string;
}

export interface DeliveryAttemptEntry {
  attempt: number;
  at: string;
  outcome: 'prepared' | 'sent' | 'delivered' | 'failed_retryable' | 'failed_permanent';
  provider: string;
  providerRef?: string | null;
  errorCode?: string | null;
  errorReason?: string | null;
  nextRetryAt?: string | null;
}

export interface NotificationDeliveryRecord {
  id: number;
  companyId: number;
  notificationId: number;
  channel: 'internal' | 'whatsapp';
  destination: string | null;
  destinationMasked: string | null;
  whatsappDeliveryId: number | null;
  communicationMessageId: number | null;
  deliveryMode: 'in_app' | 'twilio_api' | 'click_to_chat' | 'adapter';
  deliveryStatus: DeliveryStatus;
  confirmationStatus: ConfirmationStatus;
  attemptCount: number;
  maxAttempts: number;
  lastAttemptAt: string | null;
  nextRetryAt: string | null;
  provider: string | null;
  providerRef: string | null;
  whatsappUrl: string | null;
  failureCode: string | null;
  failureReason: string | null;
  isPermanentFailure: boolean;
  attemptHistory: DeliveryAttemptEntry[];
  preparedAt: string | null;
  openedAt: string | null;
  userConfirmedSentAt: string | null;
  confirmedDeliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationRecord {
  id: number;
  companyId: number;
  ruleId: number | null;
  ruleKey: string | null;
  eventType: string;
  category: NotificationCategory;
  priority: NotificationPriority;
  channel: NotificationChannel;
  title: string;
  message: string;
  recipientType: string;
  recipientUserId: number | null;
  recipientRole: string | null;
  recipientCustomerId: number | null;
  recipientContactId: number | null;
  recipientName: string | null;
  entityType: string | null;
  entityId: number | null;
  customerId: number | null;
  contractId: number | null;
  assessmentId: number | null;
  assessmentNumber: number | null;
  assessmentDate: string | null;
  scheduleVersion: number;
  dueDate: string | null;
  scheduledFor: string;
  timezone: string;
  status: NotificationStatus;
  lateReason: string | null;
  metadata: Record<string, unknown>;
  isRead: boolean;
  readAt: string | null;
  processedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
  deliveries?: NotificationDeliveryRecord[];
}

export interface WhatsAppSendResult {
  ok: boolean;
  mode?: 'twilio_api' | 'click_to_chat' | 'adapter';
  provider?: string;
  providerMessageId?: string | null;
  deliveryState?: 'prepared' | 'sent' | 'delivered';
  permanent?: boolean;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export type WhatsAppSenderFn = (params: {
  to: string;
  body: string;
  notificationId: number;
  companyId: number;
  idempotencyKey: string;
}) => Promise<WhatsAppSendResult>;

export interface NotificationTickSummary {
  companyId: number;
  reconciled: number;
  scheduled: number;
  lateScheduled: number;
  superseded: number;
  cancelled: number;
  claimed: number;
  prepared: number;
  sent: number;
  delivered: number;
  retried: number;
  failedPermanent: number;
  skipped: number;
}

// ─── Constants & Default Rules ──────────────────────────────────────────

export const ASSESSMENT_REMINDER_RULE_KEY = 'assessment_reminder_14d';
const DEFAULT_TIMEZONE = 'Africa/Blantyre';
const DEFAULT_CLAIM_TTL_MS = 5 * 60 * 1000;
const DEFAULT_RETRY_BASE_MS = 60 * 1000;
const MAX_RETRY_DELAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 5;

const PERMANENT_ERROR_CODES = new Set([
  'MISSING_PHONE',
  'INVALID_PHONE',
  'CUSTOMER_DO_NOT_CONTACT',
  'WHATSAPP_CONSENT_WITHDRAWN',
  'WHATSAPP_SUPPRESSED',
  'PERMANENT_PROVIDER_ERROR',
  'UNSUBSCRIBED',
  'RECIPIENT_BLOCKED',
  '21211', // Twilio invalid 'To' phone number
  '21610', // Twilio unsubscribed recipient
  '21614', // Twilio not a mobile/valid number
  '63003', // Twilio WhatsApp channel cannot find To address
]);

export interface DefaultRuleSeed {
  ruleKey: string;
  eventType: string;
  name: string;
  description: string;
  category: NotificationCategory;
  priority: NotificationPriority;
  channel: NotificationChannel;
  offsetDays: number;
  sendTimeLocal: string;
  isEnabled: boolean;
  isSystemProtected: boolean;
  recipientStrategy: string;
  targetRoles: string[];
  templateTitle: string;
  templateBody: string;
}

export const DEFAULT_NOTIFICATION_RULES: DefaultRuleSeed[] = [
  {
    ruleKey: ASSESSMENT_REMINDER_RULE_KEY,
    eventType: 'assessment.scheduled_reminder',
    name: '14-Day Assessment Reminder',
    description:
      'Automatically reminds the customer via WhatsApp 14 calendar days before every scheduled assessment in an active contract. Protected default business rule.',
    category: 'assessment',
    priority: 'high',
    channel: 'whatsapp',
    offsetDays: -14,
    sendTimeLocal: '08:00',
    isEnabled: true,
    isSystemProtected: true,
    recipientStrategy: 'primary_contact_or_customer',
    targetRoles: ['Administrator', 'Bookkeeper', 'Accountant', 'ProductionManager'],
    templateTitle: 'Assessment Reminder: {{assessment_name}} ({{contract_reference}})',
    templateBody:
      'Dear {{customer_name}}, this is a reminder from Prime Printing services that your {{assessment_name}} is scheduled for {{assessment_date}}, in accordance with your contract {{contract_reference}}{{department_clause}}. Please contact us if you need to discuss the arrangements. Thank you for choosing Prime Printing services.',
  },
  {
    ruleKey: 'assessment_approaching_internal',
    eventType: 'assessment.approaching',
    name: 'Assessment Approaching (Staff Alert)',
    description: 'Internal alert for staff when a scheduled contract assessment is approaching or late-scheduled.',
    category: 'assessment',
    priority: 'normal',
    channel: 'internal',
    offsetDays: -14,
    sendTimeLocal: '08:00',
    isEnabled: true,
    isSystemProtected: false,
    recipientStrategy: 'staff_role',
    targetRoles: ['Administrator', 'Bookkeeper', 'Accountant', 'ProductionManager'],
    templateTitle: 'Assessment approaching: {{assessment_name}} — {{customer_name}}',
    templateBody:
      '{{assessment_name}} for {{customer_name}}{{department_clause}} (contract {{contract_reference}}) is scheduled for {{assessment_date}}. {{note}}',
  },
  {
    ruleKey: 'assessment_notification_failed',
    eventType: 'assessment.notification_failed',
    name: 'Assessment Notification Failed',
    description: 'Alerts staff immediately when a customer assessment reminder cannot be delivered.',
    category: 'assessment',
    priority: 'urgent',
    channel: 'internal',
    offsetDays: 0,
    sendTimeLocal: '08:00',
    isEnabled: true,
    isSystemProtected: false,
    recipientStrategy: 'staff_role',
    targetRoles: ['Administrator', 'Bookkeeper', 'Accountant'],
    templateTitle: 'Assessment notification failed: {{customer_name}}',
    templateBody:
      'Reminder for {{assessment_name}} ({{contract_reference}}, scheduled {{assessment_date}}) could not be delivered: {{failure_reason}}',
  },
  {
    ruleKey: 'contract_approaching_expiry',
    eventType: 'contract.approaching_expiry',
    name: 'Contract Approaching Expiry',
    description: 'Notifies staff when an active printing contract approaches its end date.',
    category: 'contract',
    priority: 'high',
    channel: 'internal',
    offsetDays: -14,
    sendTimeLocal: '08:00',
    isEnabled: true,
    isSystemProtected: false,
    recipientStrategy: 'staff_role',
    targetRoles: ['Administrator', 'Bookkeeper', 'Accountant'],
    templateTitle: 'Contract expiring soon: {{contract_reference}}',
    templateBody: 'Contract {{contract_reference}} for {{customer_name}} expires on {{end_date}}.',
  },
  {
    ruleKey: 'customer_payment_received',
    eventType: 'payment.received',
    name: 'Customer Payment Received',
    description: 'Notifies finance staff when a customer payment is posted.',
    category: 'payment',
    priority: 'normal',
    channel: 'internal',
    offsetDays: 0,
    sendTimeLocal: '08:00',
    isEnabled: true,
    isSystemProtected: false,
    recipientStrategy: 'staff_role',
    targetRoles: ['Administrator', 'Bookkeeper', 'Accountant'],
    templateTitle: 'Payment received from {{customer_name}}',
    templateBody: 'Payment {{reference}} has been recorded for {{customer_name}}.',
  },
  {
    ruleKey: 'outstanding_customer_balance',
    eventType: 'billing.outstanding_balance',
    name: 'Outstanding Customer Balance',
    description: 'Alerts finance staff when an invoice becomes overdue.',
    category: 'billing',
    priority: 'normal',
    channel: 'internal',
    offsetDays: 0,
    sendTimeLocal: '08:00',
    isEnabled: true,
    isSystemProtected: false,
    recipientStrategy: 'staff_role',
    targetRoles: ['Administrator', 'Bookkeeper', 'Accountant'],
    templateTitle: 'Overdue balance: {{customer_name}}',
    templateBody: 'Invoice {{invoice_number}} for {{customer_name}} is overdue (due {{due_date}}).',
  },
  {
    ruleKey: 'low_stock_alert',
    eventType: 'inventory.low_stock',
    name: 'Low Stock Alert',
    description: 'Notifies staff when paper, toner, or inventory drops below reorder level.',
    category: 'inventory',
    priority: 'high',
    channel: 'internal',
    offsetDays: 0,
    sendTimeLocal: '08:00',
    isEnabled: true,
    isSystemProtected: false,
    recipientStrategy: 'staff_role',
    targetRoles: ['Administrator', 'Bookkeeper', 'ProductionManager'],
    templateTitle: 'Low stock: {{item_name}}',
    templateBody: '{{item_name}} is below its reorder threshold.',
  },
  {
    ruleKey: 'po_awaiting_action',
    eventType: 'purchasing.po_awaiting_action',
    name: 'Purchase Order Awaiting Action',
    description: 'Notifies purchasing staff when a purchase order requires approval or receiving.',
    category: 'purchasing',
    priority: 'normal',
    channel: 'internal',
    offsetDays: 0,
    sendTimeLocal: '08:00',
    isEnabled: true,
    isSystemProtected: false,
    recipientStrategy: 'staff_role',
    targetRoles: ['Administrator', 'Bookkeeper', 'Accountant'],
    templateTitle: 'Purchase order awaiting action: {{po_number}}',
    templateBody: 'Purchase order {{po_number}} requires review or receipt.',
  },
  {
    ruleKey: 'production_job_overdue',
    eventType: 'production.job_overdue',
    name: 'Production Job Overdue',
    description: 'Notifies production staff when a printing job passes its scheduled due date.',
    category: 'production',
    priority: 'high',
    channel: 'internal',
    offsetDays: 0,
    sendTimeLocal: '08:00',
    isEnabled: true,
    isSystemProtected: false,
    recipientStrategy: 'staff_role',
    targetRoles: ['Administrator', 'ProductionManager'],
    templateTitle: 'Production job overdue: {{job_number}}',
    templateBody: 'Printing job {{job_number}} passed its due date ({{due_date}}).',
  },
  {
    ruleKey: 'document_delivery_failed',
    eventType: 'delivery.document_failed',
    name: 'Document Delivery Failed',
    description: 'Notifies staff when an outbound customer document delivery fails.',
    category: 'delivery',
    priority: 'high',
    channel: 'internal',
    offsetDays: 0,
    sendTimeLocal: '08:00',
    isEnabled: true,
    isSystemProtected: false,
    recipientStrategy: 'staff_role',
    targetRoles: ['Administrator', 'Bookkeeper', 'Accountant'],
    templateTitle: 'Document delivery failed: {{document_number}}',
    templateBody: 'Delivery of {{document_number}} failed: {{failure_reason}}',
  },
];

// ─── Optional global sender override (used by isolated automated tests) ─

let customSenderOverride: WhatsAppSenderFn | null = null;

export function setWhatsAppSenderForTesting(sender: WhatsAppSenderFn | null): void {
  customSenderOverride = sender;
}

// ─── Layer 3: Calendar-Day & Timezone / DST-Safe Date Math ──────────────

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function normalizeDateOnly(value: string | Date | null | undefined): string {
  if (!value) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const str = String(value).trim();
  const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

/** Add/subtract pure Gregorian calendar days (never 24h*N timestamp drift across DST). */
export function addCalendarDays(isoDate: string, deltaDays: number): string {
  const clean = normalizeDateOnly(isoDate);
  if (!isValidIsoDate(clean)) {
    throw new Error(`Invalid ISO date: ${isoDate}`);
  }
  const [y, m, d] = clean.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = String(utc.getUTCFullYear()).padStart(4, '0');
  const mm = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(utc.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function subtractCalendarDays(isoDate: string, days: number): string {
  return addCalendarDays(isoDate, -Math.abs(days));
}

/** Pure calendar-day difference: `toIsoDate - fromIsoDate`. */
export function diffCalendarDays(fromIsoDate: string, toIsoDate: string): number {
  const a = normalizeDateOnly(fromIsoDate);
  const b = normalizeDateOnly(toIsoDate);
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  const msA = Date.UTC(ay, am - 1, ad);
  const msB = Date.UTC(by, bm - 1, bd);
  return Math.round((msB - msA) / 86_400_000);
}

export function isValidTimeZone(tz: string | null | undefined): boolean {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function getLocalDateInTimezone(date: Date, timeZone: string): string {
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  return `${map.year}-${map.month}-${map.day}`;
}

function getLocalWallParts(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = Number(p.value);
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour === 24 ? 0 : map.hour,
    minute: map.minute,
    second: map.second,
  };
}

/**
 * Convert a business-local calendar date + HH:MM wall time in `timeZone` to an exact UTC Date,
 * accurately respecting DST transitions.
 */
export function calendarDateTimeToUtc(
  isoDate: string,
  timeHHMM = '08:00',
  timeZone = DEFAULT_TIMEZONE
): Date {
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const clean = normalizeDateOnly(isoDate);
  const [year, month, day] = clean.split('-').map(Number);
  const timeMatch = String(timeHHMM || '08:00').match(/^(\d{1,2}):(\d{2})$/);
  const hour = timeMatch ? Math.min(23, Math.max(0, Number(timeMatch[1]))) : 8;
  const minute = timeMatch ? Math.min(59, Math.max(0, Number(timeMatch[2]))) : 0;

  const targetWallMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guessMs = targetWallMs;
  for (let i = 0; i < 4; i++) {
    const wall = getLocalWallParts(new Date(guessMs), tz);
    const actualWallMs = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second, 0);
    const diff = targetWallMs - actualWallMs;
    if (diff === 0) break;
    guessMs += diff;
  }
  return new Date(guessMs);
}

export function formatReadableDate(isoDate: string): string {
  const clean = normalizeDateOnly(isoDate);
  if (!isValidIsoDate(clean)) return String(isoDate || '');
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

export async function getCompanyBusinessTimezone(tx: Transaction, companyId: number): Promise<string> {
  const res = await tx.query<{ setting_value: string }>(
    `SELECT setting_value
       FROM company_settings
      WHERE company_id = $1 AND setting_key = 'master_settings.organization'
      LIMIT 1`,
    [companyId]
  );
  if (res.rows[0]?.setting_value) {
    try {
      const parsed = JSON.parse(res.rows[0].setting_value);
      if (isValidTimeZone(parsed?.timezone)) return String(parsed.timezone).trim();
    } catch {
      // ignore malformed JSON
    }
  }
  return DEFAULT_TIMEZONE;
}

export function computeBackoffDelayMs(attemptCount: number, baseMs = DEFAULT_RETRY_BASE_MS): number {
  const exp = Math.max(0, Math.min(attemptCount - 1, 8));
  return Math.min(baseMs * 2 ** exp, MAX_RETRY_DELAY_MS);
}

// ─── Row Mappers ────────────────────────────────────────────────────────

function mapRuleRow(r: any): NotificationRuleRecord {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    ruleKey: String(r.rule_key),
    eventType: String(r.event_type),
    name: String(r.name),
    description: r.description ?? null,
    category: r.category,
    priority: r.priority,
    channel: r.channel,
    offsetDays: Number(r.offset_days ?? 0),
    sendTimeLocal: String(r.send_time_local || '08:00'),
    isEnabled: Boolean(r.is_enabled),
    isSystemProtected: Boolean(r.is_system_protected),
    recipientStrategy: String(r.recipient_strategy || 'staff_role'),
    targetRoles: Array.isArray(r.target_roles) ? r.target_roles.map(String) : [],
    templateTitle: String(r.template_title),
    templateBody: String(r.template_body),
    config: (r.config_json && typeof r.config_json === 'object' ? r.config_json : {}) as Record<string, unknown>,
    updatedAt: String(r.updated_at),
  };
}

function mapDeliveryRow(r: any): NotificationDeliveryRecord {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    notificationId: Number(r.notification_id),
    channel: r.channel,
    destination: r.destination ?? null,
    destinationMasked: r.destination_masked ?? null,
    whatsappDeliveryId: r.whatsapp_delivery_id != null ? Number(r.whatsapp_delivery_id) : null,
    communicationMessageId: r.communication_message_id != null ? Number(r.communication_message_id) : null,
    deliveryMode: r.delivery_mode,
    deliveryStatus: r.delivery_status,
    confirmationStatus: r.confirmation_status,
    attemptCount: Number(r.attempt_count ?? 0),
    maxAttempts: Number(r.max_attempts ?? DEFAULT_MAX_ATTEMPTS),
    lastAttemptAt: r.last_attempt_at ? String(r.last_attempt_at) : null,
    nextRetryAt: r.next_retry_at ? String(r.next_retry_at) : null,
    provider: r.provider ?? null,
    providerRef: r.provider_ref ?? null,
    whatsappUrl: r.whatsapp_url ?? null,
    failureCode: r.failure_code ?? null,
    failureReason: r.failure_reason ?? null,
    isPermanentFailure: Boolean(r.is_permanent_failure),
    attemptHistory: Array.isArray(r.attempt_history_json) ? r.attempt_history_json : [],
    preparedAt: r.prepared_at ? String(r.prepared_at) : null,
    openedAt: r.opened_at ? String(r.opened_at) : null,
    userConfirmedSentAt: r.user_confirmed_sent_at ? String(r.user_confirmed_sent_at) : null,
    confirmedDeliveredAt: r.confirmed_delivered_at ? String(r.confirmed_delivered_at) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function mapNotificationRow(r: any, deliveries?: NotificationDeliveryRecord[]): NotificationRecord {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    ruleId: r.rule_id != null ? Number(r.rule_id) : null,
    ruleKey: r.rule_key ?? null,
    eventType: String(r.event_type),
    category: r.category,
    priority: r.priority,
    channel: r.channel,
    title: String(r.title),
    message: String(r.message),
    recipientType: String(r.recipient_type),
    recipientUserId: r.recipient_user_id != null ? Number(r.recipient_user_id) : null,
    recipientRole: r.recipient_role ?? null,
    recipientCustomerId: r.recipient_customer_id != null ? Number(r.recipient_customer_id) : null,
    recipientContactId: r.recipient_contact_id != null ? Number(r.recipient_contact_id) : null,
    recipientName: r.recipient_name ?? null,
    entityType: r.entity_type ?? null,
    entityId: r.entity_id != null ? Number(r.entity_id) : null,
    customerId: r.customer_id != null ? Number(r.customer_id) : null,
    contractId: r.contract_id != null ? Number(r.contract_id) : null,
    assessmentId: r.assessment_id != null ? Number(r.assessment_id) : null,
    assessmentNumber: r.assessment_number != null ? Number(r.assessment_number) : null,
    assessmentDate: r.assessment_date ? normalizeDateOnly(r.assessment_date) : null,
    scheduleVersion: Number(r.schedule_version ?? 1),
    dueDate: r.due_date ? normalizeDateOnly(r.due_date) : null,
    scheduledFor: String(r.scheduled_for),
    timezone: String(r.timezone || DEFAULT_TIMEZONE),
    status: r.status,
    lateReason: r.late_reason ?? null,
    metadata: (r.metadata_json && typeof r.metadata_json === 'object' ? r.metadata_json : {}) as Record<string, unknown>,
    isRead: Boolean(r.read_at),
    readAt: r.read_at ? String(r.read_at) : null,
    processedAt: r.processed_at ? String(r.processed_at) : null,
    cancelledAt: r.cancelled_at ? String(r.cancelled_at) : null,
    cancelReason: r.cancel_reason ?? null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    ...(deliveries ? { deliveries } : {}),
  };
}

// ─── Layer 2: Notification Rules ────────────────────────────────────────

export async function ensureDefaultNotificationRules(
  tx: Transaction,
  companyId: number
): Promise<void> {
  for (const seed of DEFAULT_NOTIFICATION_RULES) {
    await tx.query(
      `INSERT INTO notification_rules (
         company_id, rule_key, event_type, name, description,
         category, priority, channel, offset_days, send_time_local,
         is_enabled, is_system_protected, recipient_strategy, target_roles,
         template_title, template_body
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::text[],$15,$16)
       ON CONFLICT (company_id, rule_key) DO NOTHING`,
      [
        companyId,
        seed.ruleKey,
        seed.eventType,
        seed.name,
        seed.description,
        seed.category,
        seed.priority,
        seed.channel,
        seed.offsetDays,
        seed.sendTimeLocal,
        seed.isEnabled,
        seed.isSystemProtected,
        seed.recipientStrategy,
        seed.targetRoles,
        seed.templateTitle,
        seed.templateBody,
      ]
    );
  }
}

export async function listNotificationRules(
  tx: Transaction,
  companyId: number
): Promise<NotificationRuleRecord[]> {
  await ensureDefaultNotificationRules(tx, companyId);
  const res = await tx.query<any>(
    `SELECT * FROM notification_rules
      WHERE company_id = $1
      ORDER BY is_system_protected DESC, category ASC, name ASC`,
    [companyId]
  );
  return res.rows.map(mapRuleRow);
}

export async function getNotificationRuleByKey(
  tx: Transaction,
  companyId: number,
  ruleKey: string
): Promise<NotificationRuleRecord | null> {
  await ensureDefaultNotificationRules(tx, companyId);
  const res = await tx.query<any>(
    `SELECT * FROM notification_rules WHERE company_id = $1 AND rule_key = $2 LIMIT 1`,
    [companyId, ruleKey]
  );
  return res.rows[0] ? mapRuleRow(res.rows[0]) : null;
}

export async function updateNotificationRule(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  ruleId: number,
  patch: {
    name?: string;
    description?: string | null;
    priority?: NotificationPriority;
    channel?: NotificationChannel;
    offsetDays?: number;
    sendTimeLocal?: string;
    isEnabled?: boolean;
    recipientStrategy?: string;
    targetRoles?: string[];
    templateTitle?: string;
    templateBody?: string;
    confirmProtectedOverride?: boolean;
  }
): Promise<NotificationRuleRecord> {
  const existingRes = await tx.query<any>(
    `SELECT * FROM notification_rules WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, ruleId]
  );
  if (existingRes.rows.length === 0) {
    throw new AccountingError(404, 'Notification rule not found', 'RULE_NOT_FOUND');
  }
  const existing = mapRuleRow(existingRes.rows[0]);

  if (existing.isSystemProtected) {
    if (actor.role !== 'Administrator') {
      throw new AccountingError(
        403,
        'Only an Administrator may modify or disable the default protected business rule.',
        'PROTECTED_RULE_FORBIDDEN'
      );
    }
    if (patch.isEnabled === false && patch.confirmProtectedOverride !== true) {
      throw new AccountingError(
        409,
        'The 14-day assessment reminder is a protected default business rule. Explicit confirmation (confirmProtectedOverride: true) is required to disable it.',
        'PROTECTED_RULE_CONFIRMATION_REQUIRED'
      );
    }
  }

  const nextName = patch.name !== undefined ? String(patch.name).trim() : existing.name;
  if (!nextName) {
    throw new AccountingError(400, 'Rule name cannot be empty', 'INVALID_RULE_NAME');
  }

  const nextSendTime =
    patch.sendTimeLocal !== undefined ? String(patch.sendTimeLocal).trim() : existing.sendTimeLocal;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(nextSendTime)) {
    throw new AccountingError(400, 'sendTimeLocal must be in HH:MM (24-hour) format', 'INVALID_SEND_TIME');
  }

  const nextOffset =
    patch.offsetDays !== undefined ? Math.trunc(Number(patch.offsetDays)) : existing.offsetDays;
  if (!Number.isFinite(nextOffset) || nextOffset < -365 || nextOffset > 365) {
    throw new AccountingError(400, 'offsetDays must be between -365 and 365', 'INVALID_OFFSET_DAYS');
  }

  const allowedPriorities: NotificationPriority[] = ['low', 'normal', 'high', 'urgent'];
  const nextPriority = patch.priority ?? existing.priority;
  if (!allowedPriorities.includes(nextPriority)) {
    throw new AccountingError(400, 'Invalid priority', 'INVALID_PRIORITY');
  }

  const allowedChannels: NotificationChannel[] = ['internal', 'whatsapp', 'both'];
  const nextChannel = patch.channel ?? existing.channel;
  if (!allowedChannels.includes(nextChannel)) {
    throw new AccountingError(400, 'Invalid channel', 'INVALID_CHANNEL');
  }

  const nextEnabled = patch.isEnabled !== undefined ? Boolean(patch.isEnabled) : existing.isEnabled;
  const nextStrategy = patch.recipientStrategy ?? existing.recipientStrategy;
  const nextRoles = Array.isArray(patch.targetRoles) ? patch.targetRoles : existing.targetRoles;
  const nextTitle = patch.templateTitle !== undefined ? String(patch.templateTitle) : existing.templateTitle;
  const nextBody = patch.templateBody !== undefined ? String(patch.templateBody) : existing.templateBody;
  const nextDesc = patch.description !== undefined ? patch.description : existing.description;

  const upd = await tx.query<any>(
    `UPDATE notification_rules
        SET name = $3,
            description = $4,
            priority = $5,
            channel = $6,
            offset_days = $7,
            send_time_local = $8,
            is_enabled = $9,
            recipient_strategy = $10,
            target_roles = $11::text[],
            template_title = $12,
            template_body = $13,
            updated_by = $14
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    [
      companyId,
      ruleId,
      nextName,
      nextDesc,
      nextPriority,
      nextChannel,
      nextOffset,
      nextSendTime,
      nextEnabled,
      nextStrategy,
      nextRoles,
      nextTitle,
      nextBody,
      actor.userId,
    ]
  );

  const updated = mapRuleRow(upd.rows[0]);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'NOTIFICATION_RULE_UPDATED',
    tableName: 'notification_rules',
    recordId: ruleId,
    oldValues: {
      isEnabled: existing.isEnabled,
      offsetDays: existing.offsetDays,
      channel: existing.channel,
      priority: existing.priority,
      sendTimeLocal: existing.sendTimeLocal,
    },
    newValues: {
      ruleKey: updated.ruleKey,
      isEnabled: updated.isEnabled,
      offsetDays: updated.offsetDays,
      channel: updated.channel,
      priority: updated.priority,
      sendTimeLocal: updated.sendTimeLocal,
    },
  });

  return updated;
}

// ─── Layer 1: Business Event Emission (Reusable across ERP modules) ─────

export interface EmitNotificationEventInput {
  ruleKey?: string;
  eventType: string;
  category: NotificationCategory;
  priority?: NotificationPriority;
  channel?: NotificationChannel;
  title?: string;
  message?: string;
  templateVars?: Record<string, unknown>;
  recipientType?: 'internal_role' | 'internal_user' | 'customer' | 'customer_contact';
  recipientUserId?: number | null;
  recipientRole?: string | null;
  recipientCustomerId?: number | null;
  recipientContactId?: number | null;
  recipientName?: string | null;
  entityType?: string | null;
  entityId?: number | null;
  customerId?: number | null;
  contractId?: number | null;
  assessmentId?: number | null;
  assessmentNumber?: number | null;
  assessmentDate?: string | null;
  scheduledFor?: Date;
  dueDate?: string | null;
  idempotencyKey?: string | null;
  metadata?: Record<string, unknown>;
}

export async function emitNotificationEvent(
  tx: Transaction,
  companyId: number,
  actor: ActorContext | null,
  input: EmitNotificationEventInput
): Promise<{ notification: NotificationRecord | null; deduplicated: boolean }> {
  await ensureDefaultNotificationRules(tx, companyId);
  const rule = input.ruleKey
    ? await getNotificationRuleByKey(tx, companyId, input.ruleKey)
    : null;

  if (rule && !rule.isEnabled) {
    return { notification: null, deduplicated: false };
  }

  const tz = await getCompanyBusinessTimezone(tx, companyId);
  const vars = input.templateVars || {};
  const title = (input.title || (rule ? renderTemplate(rule.templateTitle, vars) : input.eventType)).slice(0, 240);
  const message = input.message || (rule ? renderTemplate(rule.templateBody, vars) : title);
  const channel: NotificationChannel = input.channel || rule?.channel || 'internal';
  const priority: NotificationPriority = input.priority || rule?.priority || 'normal';
  const category: NotificationCategory = input.category || rule?.category || 'system';
  const recipientType =
    input.recipientType ||
    (channel === 'whatsapp' ? 'customer' : input.recipientUserId ? 'internal_user' : 'internal_role');
  const now = new Date();
  const scheduledFor = input.scheduledFor || now;
  const isImmediateInternal = channel === 'internal' && scheduledFor.getTime() <= now.getTime();
  const initialStatus: NotificationStatus = isImmediateInternal ? 'delivered' : 'scheduled';

  if (input.idempotencyKey) {
    const existing = await tx.query<any>(
      `SELECT * FROM notifications WHERE company_id = $1 AND idempotency_key = $2 LIMIT 1`,
      [companyId, input.idempotencyKey]
    );
    if (existing.rows.length > 0) {
      return { notification: mapNotificationRow(existing.rows[0]), deduplicated: true };
    }
  }

  const ins = await tx.query<any>(
    `INSERT INTO notifications (
       company_id, rule_id, rule_key, event_type, category, priority, channel,
       title, message, recipient_type, recipient_user_id, recipient_role,
       recipient_customer_id, recipient_contact_id, recipient_name,
       entity_type, entity_id, customer_id, contract_id, assessment_id,
       assessment_number, assessment_date, due_date, scheduled_for, timezone,
       status, idempotency_key, metadata_json, processed_at, created_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,
       $8,$9,$10,$11,$12,
       $13,$14,$15,
       $16,$17,$18,$19,$20,
       $21,$22::date,$23::date,$24::timestamptz,$25,
       $26,$27,$28::jsonb,$29::timestamptz,$30
     )
     ON CONFLICT (company_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING *`,
    [
      companyId,
      rule?.id ?? null,
      rule?.ruleKey ?? input.ruleKey ?? null,
      input.eventType,
      category,
      priority,
      channel,
      title,
      message,
      recipientType,
      input.recipientUserId ?? null,
      input.recipientRole ?? (recipientType === 'internal_role' ? (rule?.targetRoles?.[0] || 'Administrator') : null),
      input.recipientCustomerId ?? null,
      input.recipientContactId ?? null,
      input.recipientName ?? null,
      input.entityType ?? null,
      input.entityId ?? null,
      input.customerId ?? input.recipientCustomerId ?? null,
      input.contractId ?? null,
      input.assessmentId ?? null,
      input.assessmentNumber ?? null,
      input.assessmentDate ? normalizeDateOnly(input.assessmentDate) : null,
      input.dueDate ? normalizeDateOnly(input.dueDate) : getLocalDateInTimezone(scheduledFor, tz),
      scheduledFor.toISOString(),
      tz,
      initialStatus,
      input.idempotencyKey ?? null,
      JSON.stringify(input.metadata || {}),
      isImmediateInternal ? now.toISOString() : null,
      actor?.userId ?? null,
    ]
  );

  if (ins.rows.length === 0 && input.idempotencyKey) {
    const existing = await tx.query<any>(
      `SELECT * FROM notifications WHERE company_id = $1 AND idempotency_key = $2 LIMIT 1`,
      [companyId, input.idempotencyKey]
    );
    return {
      notification: existing.rows[0] ? mapNotificationRow(existing.rows[0]) : null,
      deduplicated: true,
    };
  }

  const row = ins.rows[0];
  const notifId = Number(row.id);

  if (channel === 'internal' || channel === 'both') {
    await tx.query(
      `INSERT INTO notification_deliveries (
         company_id, notification_id, channel, destination, destination_masked,
         delivery_mode, delivery_status, confirmation_status,
         attempt_count, last_attempt_at, confirmed_delivered_at
       ) VALUES ($1,$2,'internal',$3::text,$3::text,'in_app',$4,$5,$6,$7::timestamptz,$7::timestamptz)
       ON CONFLICT (company_id, notification_id, channel) DO NOTHING`,
      [
        companyId,
        notifId,
        input.recipientUserId ? `user:${input.recipientUserId}` : `role:${row.recipient_role || 'staff'}`,
        isImmediateInternal ? 'confirmed_delivered' : 'pending',
        isImmediateInternal ? 'in_app_available' : 'unconfirmed',
        isImmediateInternal ? 1 : 0,
        isImmediateInternal ? now.toISOString() : null,
      ]
    );
  }

  if (channel === 'whatsapp' || channel === 'both') {
    await tx.query(
      `INSERT INTO notification_deliveries (
         company_id, notification_id, channel, delivery_mode,
         delivery_status, confirmation_status, next_retry_at
       ) VALUES ($1,$2,'whatsapp','click_to_chat','pending','unconfirmed',$3::timestamptz)
       ON CONFLICT (company_id, notification_id, channel) DO NOTHING`,
      [companyId, notifId, scheduledFor.toISOString()]
    );
  }

  return { notification: mapNotificationRow(row), deduplicated: false };
}

// ─── Layer 5: Recipient & Authorized Contact Resolution ─────────────────

export interface ResolvedCustomerRecipient {
  ok: true;
  customerId: number;
  customerName: string;
  parentSchoolName: string | null;
  departmentCode: string | null;
  contactId: number | null;
  recipientName: string;
  phoneE164: string;
  phoneMasked: string;
}

export interface InvalidCustomerRecipient {
  ok: false;
  code: string;
  reason: string;
  permanent: boolean;
  customerName: string;
  recipientName: string;
}

export async function resolveCustomerRecipient(
  tx: Transaction,
  companyId: number,
  customerId: number,
  strategy = 'primary_contact_or_customer'
): Promise<ResolvedCustomerRecipient | InvalidCustomerRecipient> {
  const cRes = await tx.query<any>(
    `SELECT c.id, c.name, c.company_name, c.phone, c.do_not_contact,
            c.account_role, c.department_code, c.school_parent_customer_id,
            p.company_name AS parent_school_name
       FROM customers c
       LEFT JOIN customers p
         ON p.company_id = c.company_id AND p.id = c.school_parent_customer_id
      WHERE c.company_id = $1 AND c.id = $2
      LIMIT 1`,
    [companyId, customerId]
  );

  if (cRes.rows.length === 0) {
    return {
      ok: false,
      code: 'CUSTOMER_NOT_FOUND',
      reason: `Customer #${customerId} not found.`,
      permanent: true,
      customerName: 'Unknown Customer',
      recipientName: 'Unknown',
    };
  }

  const cust = cRes.rows[0];
  const customerName = String(cust.company_name || cust.name || 'Customer').trim();
  const parentSchoolName = cust.parent_school_name ? String(cust.parent_school_name).trim() : null;
  const departmentCode = cust.department_code ? String(cust.department_code).trim() : null;

  if (cust.do_not_contact) {
    return {
      ok: false,
      code: 'CUSTOMER_DO_NOT_CONTACT',
      reason: 'Customer has opted out of outbound messages (do not contact).',
      permanent: true,
      customerName,
      recipientName: customerName,
    };
  }

  // Check WhatsApp consent withdrawal
  const consentRes = await tx.query<{ status: string }>(
    `SELECT status FROM communication_consents
      WHERE company_id = $1 AND customer_id = $2 AND channel = 'whatsapp'
      ORDER BY created_at DESC LIMIT 1`,
    [companyId, customerId]
  );
  if (consentRes.rows[0]?.status === 'withdrawn') {
    return {
      ok: false,
      code: 'WHATSAPP_CONSENT_WITHDRAWN',
      reason: 'Customer has withdrawn WhatsApp communication consent.',
      permanent: true,
      customerName,
      recipientName: customerName,
    };
  }

  let contactId: number | null = null;
  let recipientName = cust.name ? String(cust.name).trim() : customerName;
  let rawPhone: string | null = null;

  if (strategy !== 'customer_phone') {
    const ctRes = await tx.query<any>(
      `SELECT id, contact_name, phone, is_primary
         FROM customer_contacts
        WHERE company_id = $1 AND customer_id = $2 AND phone IS NOT NULL AND BTRIM(phone) <> ''
        ORDER BY is_primary DESC, id ASC
        LIMIT 1`,
      [companyId, customerId]
    );
    if (ctRes.rows.length > 0) {
      contactId = Number(ctRes.rows[0].id);
      recipientName = String(ctRes.rows[0].contact_name || recipientName).trim();
      rawPhone = String(ctRes.rows[0].phone).trim();
    }
  }

  if (!rawPhone && cust.phone && String(cust.phone).trim()) {
    rawPhone = String(cust.phone).trim();
  }

  const countryCtx = await getCompanyCountryContext(tx, companyId);
  const norm = normalizePhoneToInternational(rawPhone, countryCtx);
  if (!norm.ok) {
    return {
      ok: false,
      code: norm.code,
      reason: norm.reason,
      permanent: true,
      customerName,
      recipientName,
    };
  }

  // Check WhatsApp suppression list
  const candidates = Array.from(new Set([norm.e164, String(rawPhone || '').trim()].filter(Boolean)));
  const suppRes = await tx.query<{ reason: string | null }>(
    `SELECT reason FROM communication_suppressions
      WHERE company_id = $1 AND channel = 'whatsapp' AND recipient = ANY($2::text[])
      LIMIT 1`,
    [companyId, candidates]
  );
  if (suppRes.rows.length > 0) {
    return {
      ok: false,
      code: 'WHATSAPP_SUPPRESSED',
      reason: `Recipient is suppressed for WhatsApp (${suppRes.rows[0].reason || 'suppressed'}).`,
      permanent: true,
      customerName,
      recipientName,
    };
  }

  return {
    ok: true,
    customerId,
    customerName,
    parentSchoolName,
    departmentCode,
    contactId,
    recipientName,
    phoneE164: norm.e164,
    phoneMasked: maskPhoneForAudit(norm.e164) || '***',
  };
}

// ─── Layer 4 & 6: Assessment Reminder Reconciliation & Composition ──────

interface AssessmentContextRow {
  assessment_id: number;
  contract_id: number;
  assessment_number: number;
  label: string;
  scheduled_date: string;
  milestone_status: string;
  schedule_version: number;
  contract_number: string;
  contract_title: string;
  contract_status: string;
  contract_start_date: string;
  contract_end_date: string;
  contract_activated_at: string | null;
  contract_created_at: string;
  school_customer_id: number;
  customer_name: string;
  account_role: string | null;
  department_code: string | null;
  parent_school_name: string | null;
}

function composeAssessmentReminder(
  rule: NotificationRuleRecord,
  row: AssessmentContextRow
): { title: string; message: string; vars: Record<string, string> } {
  const isDepartment = row.account_role === 'department' && Boolean(row.parent_school_name);
  const displayCustomerName = isDepartment
    ? `${row.parent_school_name} (${row.customer_name})`
    : row.customer_name;
  const departmentClause = isDepartment
    ? row.department_code
      ? ` for the ${row.customer_name} department (${row.department_code})`
      : ` for the ${row.customer_name} department`
    : '';
  const assessmentName = String(row.label || `Assessment ${row.assessment_number}`).trim();
  const isoDate = normalizeDateOnly(row.scheduled_date);
  const formattedDate = formatReadableDate(isoDate);

  // Strictly non-financial, authorized contract schedule details only.
  const vars: Record<string, string> = {
    customer_name: displayCustomerName,
    school_name: row.parent_school_name || row.customer_name,
    department_name: isDepartment ? row.customer_name : '',
    department_code: row.department_code || '',
    department_clause: departmentClause,
    assessment_name: assessmentName,
    assessment_number: String(row.assessment_number),
    assessment_date: formattedDate,
    assessment_date_iso: isoDate,
    contract_reference: row.contract_number,
    contract_title: row.contract_title,
  };

  return {
    title: renderTemplate(rule.templateTitle, vars).slice(0, 240),
    message: renderTemplate(rule.templateBody, vars),
    vars,
  };
}

async function cancelPendingAssessmentNotifications(
  tx: Transaction,
  companyId: number,
  assessmentId: number,
  ruleId: number,
  newStatus: 'cancelled' | 'superseded',
  reason: string,
  excludeNotificationId?: number | null
): Promise<number> {
  const params: unknown[] = [companyId, assessmentId, ruleId, newStatus, reason];
  let excludeSql = '';
  if (excludeNotificationId) {
    params.push(excludeNotificationId);
    excludeSql = ` AND id <> $6`;
  }
  const res = await tx.query<{ id: number }>(
    `UPDATE notifications
        SET status = $4,
            cancelled_at = COALESCE(cancelled_at, NOW()),
            cancel_reason = $5
      WHERE company_id = $1
        AND assessment_id = $2
        AND rule_id = $3
        AND status IN ('scheduled', 'late_scheduled', 'queued', 'failed')
        ${excludeSql}
      RETURNING id`,
    params
  );
  if (res.rows.length > 0) {
    const ids = res.rows.map(r => Number(r.id));
    await tx.query(
      `UPDATE notification_deliveries
          SET delivery_status = 'cancelled',
              confirmation_status = 'cancelled',
              next_retry_at = NULL
        WHERE company_id = $1
          AND notification_id = ANY($2::bigint[])
          AND delivery_status IN ('pending', 'failed_retryable', 'failed_permanent', 'prepared')`,
      [companyId, ids]
    );
  }
  return res.rows.length;
}

export interface SyncResult {
  scheduled: number;
  lateScheduled: number;
  superseded: number;
  cancelled: number;
  unchanged: number;
}

function emptySyncResult(): SyncResult {
  return { scheduled: 0, lateScheduled: 0, superseded: 0, cancelled: 0, unchanged: 0 };
}

function mergeSyncResult(target: SyncResult, add: SyncResult): void {
  target.scheduled += add.scheduled;
  target.lateScheduled += add.lateScheduled;
  target.superseded += add.superseded;
  target.cancelled += add.cancelled;
  target.unchanged += add.unchanged;
}

async function syncSingleAssessmentRow(
  tx: Transaction,
  companyId: number,
  rule: NotificationRuleRecord,
  row: AssessmentContextRow,
  tz: string,
  now: Date,
  options: { actor?: ActorContext | null; createdNow?: boolean } = {}
): Promise<SyncResult> {
  const result = emptySyncResult();
  const todayLocal = getLocalDateInTimezone(now, tz);
  const assessmentDate = normalizeDateOnly(row.scheduled_date);
  const contractEndDate = normalizeDateOnly(row.contract_end_date);

  // Check eligibility
  let ineligibilityReason: string | null = null;
  if (!rule.isEnabled) {
    ineligibilityReason = 'rule_disabled';
  } else if (row.contract_status !== 'active') {
    ineligibilityReason = `contract_${row.contract_status}`;
  } else if (contractEndDate && contractEndDate < todayLocal) {
    ineligibilityReason = 'contract_expired';
  } else if (row.milestone_status === 'completed') {
    ineligibilityReason = 'assessment_completed';
  } else if (row.milestone_status === 'cancelled') {
    ineligibilityReason = 'assessment_cancelled';
  } else if (row.milestone_status !== 'pending') {
    ineligibilityReason = `assessment_${row.milestone_status}`;
  } else if (!assessmentDate || assessmentDate < todayLocal) {
    ineligibilityReason = 'assessment_date_passed';
  }

  if (ineligibilityReason) {
    result.cancelled += await cancelPendingAssessmentNotifications(
      tx,
      companyId,
      Number(row.assessment_id),
      rule.id,
      'cancelled',
      ineligibilityReason
    );
    return result;
  }

  const offsetAbs = Math.abs(rule.offsetDays || 14);
  const dueDate = subtractCalendarDays(assessmentDate, offsetAbs);
  const scheduledFor = calendarDateTimeToUtc(dueDate, rule.sendTimeLocal, tz);
  const scheduleVersion = Number(row.schedule_version || 1);

  // Check if an active reminder already exists for this assessment + rule
  const existingRes = await tx.query<any>(
    `SELECT id, schedule_version, assessment_date::text AS assessment_date, due_date::text AS due_date, status
       FROM notifications
      WHERE company_id = $1
        AND assessment_id = $2
        AND rule_id = $3
        AND status IN ('scheduled', 'late_scheduled', 'queued', 'processing', 'prepared', 'sent', 'delivered')
      ORDER BY id DESC`,
    [companyId, Number(row.assessment_id), rule.id]
  );

  // Already has a matching reminder for the exact same scheduled_date & due_date & schedule_version?
  const exactMatch = existingRes.rows.find(
    (e: any) =>
      Number(e.schedule_version) === scheduleVersion &&
      normalizeDateOnly(e.assessment_date) === assessmentDate &&
      normalizeDateOnly(e.due_date) === dueDate
  );
  if (exactMatch) {
    result.unchanged += 1;
    return result;
  }

  // If the date changed or schedule_version changed, supersede older pending reminders
  // and ensure we pick a monotonically increasing schedule_version if an already-sent one exists for same version.
  let effectiveVersion = scheduleVersion;
  if (existingRes.rows.length > 0) {
    result.superseded += await cancelPendingAssessmentNotifications(
      tx,
      companyId,
      Number(row.assessment_id),
      rule.id,
      'superseded',
      `rescheduled_to_${assessmentDate}`
    );
    const maxVer = Math.max(
      scheduleVersion,
      ...existingRes.rows.map((e: any) => Number(e.schedule_version || 1))
    );
    const hasTerminalAtSameVersion = existingRes.rows.some(
      (e: any) =>
        Number(e.schedule_version) === effectiveVersion &&
        ['processing', 'prepared', 'sent', 'delivered'].includes(String(e.status))
    );
    if (hasTerminalAtSameVersion) {
      effectiveVersion = maxVer + 1;
      await tx.query(
        `UPDATE contract_assessment_milestones
            SET schedule_version = $3
          WHERE company_id = $1 AND id = $2`,
        [companyId, Number(row.assessment_id), effectiveVersion]
      );
    }
  }

  // Determine normal schedule vs explicit late-scheduling (< 14 calendar days when added)
  // vs overdue recovery (contract was already active on or before dueDate, scheduler missed it).
  const daysUntilAssessment = diffCalendarDays(todayLocal, assessmentDate);
  const contractRefInstant = row.contract_activated_at || row.contract_created_at;
  const contractActiveLocalDate = contractRefInstant
    ? getLocalDateInTimezone(new Date(contractRefInstant), tz)
    : todayLocal;
  const isWindowMissed = dueDate < todayLocal;
  const isLateAdded =
    isWindowMissed && (options.createdNow === true || contractActiveLocalDate > dueDate);

  const status: NotificationStatus = isLateAdded ? 'late_scheduled' : 'scheduled';
  const lateReason = isLateAdded
    ? `Assessment was scheduled ${daysUntilAssessment} calendar day(s) before ${assessmentDate}, missing the standard ${offsetAbs}-day reminder window (due ${dueDate}). Recorded as late-scheduled for explicit staff review instead of silent backdating.`
    : null;

  const { title, message, vars } = composeAssessmentReminder(rule, row);
  const recipientPreview = await resolveCustomerRecipient(
    tx,
    companyId,
    Number(row.school_customer_id),
    rule.recipientStrategy
  );

  const ins = await tx.query<any>(
    `INSERT INTO notifications (
       company_id, rule_id, rule_key, event_type, category, priority, channel,
       title, message, recipient_type, recipient_customer_id, recipient_contact_id, recipient_name,
       entity_type, entity_id, customer_id, contract_id, assessment_id,
       assessment_number, assessment_date, schedule_version, due_date, scheduled_for,
       timezone, status, late_reason, metadata_json, created_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,
       $8,$9,$10,$11,$12,$13,
       'assessment',$14,$15,$16,$14,
       $17,$18::date,$19,$20::date,$21::timestamptz,
       $22,$23,$24,$25::jsonb,$26
     )
     ON CONFLICT (company_id, assessment_id, rule_id, schedule_version)
       WHERE assessment_id IS NOT NULL
         AND rule_id IS NOT NULL
         AND status IN ('scheduled', 'late_scheduled', 'queued', 'processing', 'prepared', 'sent', 'delivered')
     DO NOTHING
     RETURNING id`,
    [
      companyId,
      rule.id,
      rule.ruleKey,
      rule.eventType,
      rule.category,
      rule.priority,
      rule.channel,
      title,
      message,
      recipientPreview.ok && recipientPreview.contactId ? 'customer_contact' : 'customer',
      Number(row.school_customer_id),
      recipientPreview.ok ? recipientPreview.contactId : null,
      recipientPreview.recipientName,
      Number(row.assessment_id),
      Number(row.school_customer_id),
      Number(row.contract_id),
      Number(row.assessment_number),
      assessmentDate,
      effectiveVersion,
      dueDate,
      scheduledFor.toISOString(),
      tz,
      status,
      lateReason,
      JSON.stringify({
        contractNumber: row.contract_number,
        contractTitle: row.contract_title,
        assessmentLabel: vars.assessment_name,
        schoolName: vars.school_name,
        departmentName: vars.department_name || null,
        departmentCode: vars.department_code || null,
        offsetDays: rule.offsetDays,
        daysUntilAssessmentAtSchedule: daysUntilAssessment,
      }),
      options.actor?.userId ?? null,
    ]
  );

  if (ins.rows.length === 0) {
    result.unchanged += 1;
    return result;
  }

  const notifId = Number(ins.rows[0].id);

  // Create delivery row(s)
  if (rule.channel === 'whatsapp' || rule.channel === 'both') {
    await tx.query(
      `INSERT INTO notification_deliveries (
         company_id, notification_id, channel, destination, destination_masked,
         delivery_mode, delivery_status, confirmation_status, next_retry_at
       ) VALUES ($1,$2,'whatsapp',$3,$4,'click_to_chat','pending','unconfirmed',$5::timestamptz)
       ON CONFLICT (company_id, notification_id, channel) DO NOTHING`,
      [
        companyId,
        notifId,
        recipientPreview.ok ? recipientPreview.phoneE164 : null,
        recipientPreview.ok ? recipientPreview.phoneMasked : null,
        isLateAdded ? null : scheduledFor.toISOString(),
      ]
    );
  }
  if (rule.channel === 'internal' || rule.channel === 'both') {
    await tx.query(
      `INSERT INTO notification_deliveries (
         company_id, notification_id, channel, destination, destination_masked,
         delivery_mode, delivery_status, confirmation_status
       ) VALUES ($1,$2,'internal','role:staff','role:staff','in_app','pending','unconfirmed')
       ON CONFLICT (company_id, notification_id, channel) DO NOTHING`,
      [companyId, notifId]
    );
  }

  if (isLateAdded) {
    result.lateScheduled += 1;
    // Emit an internal ERP notification informing staff that this assessment missed the 14-day window
    await emitNotificationEvent(tx, companyId, options.actor ?? null, {
      ruleKey: 'assessment_approaching_internal',
      eventType: 'assessment.late_scheduled',
      category: 'assessment',
      priority: 'high',
      channel: 'internal',
      title: `Late-scheduled assessment: ${vars.assessment_name} (${row.contract_number})`,
      message: `${lateReason} Review notification #${notifId} if you wish to send a customer WhatsApp reminder manually.`,
      entityType: 'assessment',
      entityId: Number(row.assessment_id),
      customerId: Number(row.school_customer_id),
      contractId: Number(row.contract_id),
      assessmentId: Number(row.assessment_id),
      assessmentNumber: Number(row.assessment_number),
      assessmentDate,
      idempotencyKey: `late_assess:${row.assessment_id}:v${effectiveVersion}:${assessmentDate}`,
      metadata: {
        reminderNotificationId: notifId,
        contractNumber: row.contract_number,
        daysUntilAssessment,
        lateReason,
      },
    });
  } else {
    result.scheduled += 1;
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: options.actor?.userId ?? null,
    actorUsername: options.actor?.username ?? 'system',
    action: isLateAdded ? 'ASSESSMENT_REMINDER_LATE_SCHEDULED' : 'ASSESSMENT_REMINDER_SCHEDULED',
    tableName: 'notifications',
    recordId: notifId,
    newValues: {
      contractId: Number(row.contract_id),
      contractNumber: row.contract_number,
      assessmentId: Number(row.assessment_id),
      assessmentNumber: Number(row.assessment_number),
      assessmentDate,
      dueDate,
      scheduleVersion: effectiveVersion,
      timezone: tz,
      status,
      lateReason,
    },
  });

  return result;
}

const ASSESSMENT_CONTEXT_SQL = `
  SELECT m.id AS assessment_id,
         m.contract_id,
         m.assessment_number,
         m.label,
         m.scheduled_date::text AS scheduled_date,
         m.status AS milestone_status,
         m.schedule_version,
         pc.contract_number,
         pc.title AS contract_title,
         pc.status AS contract_status,
         pc.start_date::text AS contract_start_date,
         pc.end_date::text AS contract_end_date,
         pc.activated_at::text AS contract_activated_at,
         pc.created_at::text AS contract_created_at,
         pc.school_customer_id,
         c.company_name AS customer_name,
         c.account_role,
         c.department_code,
         p.company_name AS parent_school_name
    FROM contract_assessment_milestones m
    JOIN printing_contracts pc
      ON pc.company_id = m.company_id AND pc.id = m.contract_id
    JOIN customers c
      ON c.company_id = pc.company_id AND c.id = pc.school_customer_id
    LEFT JOIN customers p
      ON p.company_id = c.company_id AND p.id = c.school_parent_customer_id
`;

export async function syncAssessmentReminder(
  tx: Transaction,
  companyId: number,
  assessmentId: number,
  options: { now?: Date; actor?: ActorContext | null; createdNow?: boolean } = {}
): Promise<SyncResult> {
  const rule = await getNotificationRuleByKey(tx, companyId, ASSESSMENT_REMINDER_RULE_KEY);
  if (!rule) return emptySyncResult();
  const tz = await getCompanyBusinessTimezone(tx, companyId);
  const now = options.now || new Date();

  const res = await tx.query<AssessmentContextRow>(
    `${ASSESSMENT_CONTEXT_SQL} WHERE m.company_id = $1 AND m.id = $2 LIMIT 1`,
    [companyId, assessmentId]
  );

  if (res.rows.length === 0) {
    // Milestone was deleted — cancel any pending reminders while retaining history
    const cancelled = await cancelPendingAssessmentNotifications(
      tx,
      companyId,
      assessmentId,
      rule.id,
      'cancelled',
      'assessment_deleted'
    );
    return { ...emptySyncResult(), cancelled };
  }

  return syncSingleAssessmentRow(tx, companyId, rule, res.rows[0], tz, now, options);
}

export async function syncContractAssessmentReminders(
  tx: Transaction,
  companyId: number,
  contractId: number,
  options: { now?: Date; actor?: ActorContext | null; createdNow?: boolean } = {}
): Promise<SyncResult> {
  const rule = await getNotificationRuleByKey(tx, companyId, ASSESSMENT_REMINDER_RULE_KEY);
  if (!rule) return emptySyncResult();
  const tz = await getCompanyBusinessTimezone(tx, companyId);
  const now = options.now || new Date();
  const total = emptySyncResult();

  const res = await tx.query<AssessmentContextRow>(
    `${ASSESSMENT_CONTEXT_SQL} WHERE m.company_id = $1 AND m.contract_id = $2 ORDER BY m.assessment_number ASC`,
    [companyId, contractId]
  );

  const liveIds = new Set<number>();
  for (const row of res.rows) {
    liveIds.add(Number(row.assessment_id));
    mergeSyncResult(total, await syncSingleAssessmentRow(tx, companyId, rule, row, tz, now, options));
  }

  // Cancel any orphaned pending reminders for deleted milestones under this contract
  const orphanRes = await tx.query<{ assessment_id: number }>(
    `SELECT DISTINCT assessment_id
       FROM notifications
      WHERE company_id = $1
        AND contract_id = $2
        AND rule_id = $3
        AND assessment_id IS NOT NULL
        AND status IN ('scheduled', 'late_scheduled', 'queued', 'failed')`,
    [companyId, contractId, rule.id]
  );
  for (const o of orphanRes.rows) {
    const aid = Number(o.assessment_id);
    if (!liveIds.has(aid)) {
      total.cancelled += await cancelPendingAssessmentNotifications(
        tx,
        companyId,
        aid,
        rule.id,
        'cancelled',
        'assessment_deleted'
      );
    }
  }

  return total;
}

export async function reconcileAllContractAssessments(
  tx: Transaction,
  companyId: number,
  options: { now?: Date; actor?: ActorContext | null } = {}
): Promise<SyncResult & { inspected: number }> {
  const rule = await getNotificationRuleByKey(tx, companyId, ASSESSMENT_REMINDER_RULE_KEY);
  if (!rule) return { ...emptySyncResult(), inspected: 0 };
  const tz = await getCompanyBusinessTimezone(tx, companyId);
  const now = options.now || new Date();
  const total = emptySyncResult();

  const res = await tx.query<AssessmentContextRow>(
    `${ASSESSMENT_CONTEXT_SQL}
      WHERE m.company_id = $1
        AND (
          pc.status = 'active'
          OR EXISTS (
            SELECT 1 FROM notifications n
             WHERE n.company_id = m.company_id
               AND n.assessment_id = m.id
               AND n.rule_id = $2
               AND n.status IN ('scheduled', 'late_scheduled', 'queued', 'failed')
          )
        )
      ORDER BY pc.id ASC, m.assessment_number ASC`,
    [companyId, rule.id]
  );

  for (const row of res.rows) {
    mergeSyncResult(total, await syncSingleAssessmentRow(tx, companyId, rule, row, tz, now, options));
  }

  // Also cancel any orphaned reminders whose assessment row no longer exists
  const orphanRes = await tx.query<{ id: number }>(
    `UPDATE notifications n
        SET status = 'cancelled',
            cancelled_at = COALESCE(cancelled_at, NOW()),
            cancel_reason = 'assessment_deleted'
      WHERE n.company_id = $1
        AND n.rule_id = $2
        AND n.assessment_id IS NOT NULL
        AND n.status IN ('scheduled', 'late_scheduled', 'queued', 'failed')
        AND NOT EXISTS (
          SELECT 1 FROM contract_assessment_milestones m
           WHERE m.company_id = n.company_id AND m.id = n.assessment_id
        )
      RETURNING n.id`,
    [companyId, rule.id]
  );
  if (orphanRes.rows.length > 0) {
    total.cancelled += orphanRes.rows.length;
    await tx.query(
      `UPDATE notification_deliveries
          SET delivery_status = 'cancelled', confirmation_status = 'cancelled', next_retry_at = NULL
        WHERE company_id = $1 AND notification_id = ANY($2::bigint[])`,
      [companyId, orphanRes.rows.map(r => Number(r.id))]
    );
  }

  return { ...total, inspected: res.rows.length };
}

// ─── Layer 7 & 8: Transactional Claim, Delivery & Backoff Retry ─────────

export async function getNextDueNotificationAt(
  tx: Transaction,
  companyId: number
): Promise<Date | null> {
  const res = await tx.query<{ next_at: string | null }>(
    `SELECT LEAST(
        (SELECT MIN(scheduled_for) FROM notifications
          WHERE company_id = $1 AND status IN ('scheduled', 'queued')),
        (SELECT MIN(next_retry_at) FROM notification_deliveries
          WHERE company_id = $1
            AND delivery_status IN ('pending', 'failed_retryable')
            AND is_permanent_failure = FALSE
            AND next_retry_at IS NOT NULL)
      )::text AS next_at`,
    [companyId]
  );
  const val = res.rows[0]?.next_at;
  if (!val) return null;
  const dt = new Date(val);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

interface ClaimedDeliveryRow {
  delivery_id: number;
  notification_id: number;
  channel: 'internal' | 'whatsapp';
  attempt_count: number;
  max_attempts: number;
  attempt_history_json: DeliveryAttemptEntry[];
  event_type: string;
  rule_key: string | null;
  title: string;
  message: string;
  customer_id: number | null;
  contract_id: number | null;
  assessment_id: number | null;
  assessment_number: number | null;
  assessment_date: string | null;
  schedule_version: number;
  timezone: string;
  metadata_json: Record<string, unknown>;
}

async function verifyAssessmentStillEligible(
  tx: Transaction,
  companyId: number,
  assessmentId: number,
  now: Date,
  tz: string
): Promise<{ eligible: true; contractNumber: string } | { eligible: false; reason: string }> {
  const res = await tx.query<any>(
    `SELECT m.status AS milestone_status, m.scheduled_date::text AS scheduled_date,
            pc.status AS contract_status, pc.end_date::text AS contract_end_date,
            pc.contract_number
       FROM contract_assessment_milestones m
       JOIN printing_contracts pc ON pc.company_id = m.company_id AND pc.id = m.contract_id
      WHERE m.company_id = $1 AND m.id = $2
      LIMIT 1`,
    [companyId, assessmentId]
  );
  if (res.rows.length === 0) return { eligible: false, reason: 'assessment_deleted' };
  const r = res.rows[0];
  const todayLocal = getLocalDateInTimezone(now, tz);
  if (r.contract_status !== 'active') return { eligible: false, reason: `contract_${r.contract_status}` };
  if (normalizeDateOnly(r.contract_end_date) < todayLocal) return { eligible: false, reason: 'contract_expired' };
  if (r.milestone_status === 'completed') return { eligible: false, reason: 'assessment_completed' };
  if (r.milestone_status === 'cancelled') return { eligible: false, reason: 'assessment_cancelled' };
  if (r.milestone_status !== 'pending') return { eligible: false, reason: `assessment_${r.milestone_status}` };
  if (normalizeDateOnly(r.scheduled_date) < todayLocal) return { eligible: false, reason: 'assessment_date_passed' };
  return { eligible: true, contractNumber: String(r.contract_number) };
}

async function emitFailureStaffAlert(
  tx: Transaction,
  companyId: number,
  row: ClaimedDeliveryRow,
  failureReason: string,
  isPermanent: boolean
): Promise<void> {
  const meta = row.metadata_json || {};
  const isAssessment = row.rule_key === ASSESSMENT_REMINDER_RULE_KEY || row.assessment_id != null;
  await emitNotificationEvent(tx, companyId, null, {
    ruleKey: isAssessment ? 'assessment_notification_failed' : 'document_delivery_failed',
    eventType: isAssessment ? 'assessment.notification_failed' : 'delivery.document_failed',
    category: isAssessment ? 'assessment' : 'delivery',
    priority: isPermanent ? 'urgent' : 'high',
    channel: 'internal',
    title: isAssessment
      ? `Assessment reminder failed: ${String(meta.schoolName || row.title)}`
      : `Notification delivery failed: ${row.title}`,
    message: `${failureReason} (${isPermanent ? 'permanent failure — requires correction and retry' : 'will retry automatically'})`,
    entityType: row.assessment_id ? 'assessment' : row.contract_id ? 'contract' : 'customer',
    entityId: row.assessment_id ?? row.contract_id ?? row.customer_id ?? row.notification_id,
    customerId: row.customer_id,
    contractId: row.contract_id,
    assessmentId: row.assessment_id,
    assessmentNumber: row.assessment_number,
    assessmentDate: row.assessment_date,
    idempotencyKey: `notif_fail:${row.notification_id}:a${row.attempt_count + 1}:${isPermanent ? 'perm' : 'temp'}`,
    metadata: {
      failedNotificationId: row.notification_id,
      failedDeliveryId: row.delivery_id,
      isPermanent,
      failureReason,
      contractNumber: meta.contractNumber || null,
    },
  });
}

export async function processDueNotificationsForCompany(
  db: ServerDatabase,
  companyId: number,
  options: {
    now?: Date;
    workerId?: string;
    batchSize?: number;
    sender?: WhatsAppSenderFn;
    retryBaseMs?: number;
    skipReconcile?: boolean;
  } = {}
): Promise<NotificationTickSummary> {
  const now = options.now || new Date();
  const workerId = options.workerId || `worker:${process.pid}:${crypto.randomBytes(3).toString('hex')}`;
  const batchSize = Math.min(100, Math.max(1, Number(options.batchSize || 25)));
  const retryBaseMs = Math.max(100, Number(options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS));
  const claimUntil = new Date(now.getTime() + DEFAULT_CLAIM_TTL_MS).toISOString();

  const summary: NotificationTickSummary = {
    companyId,
    reconciled: 0,
    scheduled: 0,
    lateScheduled: 0,
    superseded: 0,
    cancelled: 0,
    claimed: 0,
    prepared: 0,
    sent: 0,
    delivered: 0,
    retried: 0,
    failedPermanent: 0,
    skipped: 0,
  };

  // Step A: Reconcile authoritative contract assessment schedules first (restart / downtime safe)
  if (!options.skipReconcile) {
    const sync = await db.withCompanyDb(companyId, tx =>
      reconcileAllContractAssessments(tx, companyId, { now })
    );
    summary.reconciled = sync.inspected;
    summary.scheduled = sync.scheduled;
    summary.lateScheduled = sync.lateScheduled;
    summary.superseded = sync.superseded;
    summary.cancelled = sync.cancelled;
  }

  // Step B: Transactional claim with FOR UPDATE SKIP LOCKED (prevents concurrent duplicate sends)
  const claimed = await db.withCompanyDb(companyId, async tx => {
    const res = await tx.query<ClaimedDeliveryRow>(
      `SELECT d.id AS delivery_id,
              d.notification_id,
              d.channel,
              d.attempt_count,
              d.max_attempts,
              d.attempt_history_json,
              n.event_type,
              n.rule_key,
              n.title,
              n.message,
              n.customer_id,
              n.contract_id,
              n.assessment_id,
              n.assessment_number,
              n.assessment_date::text AS assessment_date,
              n.schedule_version,
              n.timezone,
              n.metadata_json
         FROM notification_deliveries d
         JOIN notifications n
           ON n.company_id = d.company_id AND n.id = d.notification_id
        WHERE d.company_id = $1
          AND d.is_permanent_failure = FALSE
          AND (
            (d.delivery_status = 'pending' AND n.status IN ('scheduled', 'queued') AND n.scheduled_for <= $2::timestamptz)
            OR (d.delivery_status = 'failed_retryable' AND n.status IN ('scheduled', 'queued', 'failed') AND d.next_retry_at IS NOT NULL AND d.next_retry_at <= $2::timestamptz)
            OR (d.delivery_status = 'processing' AND d.claimed_until IS NOT NULL AND d.claimed_until <= $2::timestamptz)
          )
          AND (d.claimed_until IS NULL OR d.claimed_until <= $2::timestamptz)
        ORDER BY n.scheduled_for ASC, d.id ASC
        LIMIT $3
        FOR UPDATE OF d SKIP LOCKED`,
      [companyId, now.toISOString(), batchSize]
    );

    const rows = res.rows;
    if (rows.length > 0) {
      const deliveryIds = rows.map(r => Number(r.delivery_id));
      const notifIds = Array.from(new Set(rows.map(r => Number(r.notification_id))));
      await tx.query(
        `UPDATE notification_deliveries
            SET delivery_status = 'processing',
                claimed_until = $3::timestamptz,
                claimed_by = $4
          WHERE company_id = $1 AND id = ANY($2::bigint[])`,
        [companyId, deliveryIds, claimUntil, workerId]
      );
      await tx.query(
        `UPDATE notifications
            SET status = 'processing'
          WHERE company_id = $1 AND id = ANY($2::bigint[])
            AND status IN ('scheduled', 'queued', 'failed')`,
        [companyId, notifIds]
      );
    }
    return rows;
  });

  summary.claimed = claimed.length;

  // Step C: Execute each claimed delivery
  for (const row of claimed) {
    const attemptNo = Number(row.attempt_count || 0) + 1;
    const history: DeliveryAttemptEntry[] = Array.isArray(row.attempt_history_json)
      ? [...row.attempt_history_json]
      : [];

    // Re-verify assessment/contract eligibility right before sending
    if (row.assessment_id != null && row.rule_key === ASSESSMENT_REMINDER_RULE_KEY) {
      const check = await db.withCompanyDb(companyId, tx =>
        verifyAssessmentStillEligible(tx, companyId, Number(row.assessment_id), now, row.timezone)
      );
      if (!check.eligible) {
        await db.withCompanyDb(companyId, async tx => {
          await tx.query(
            `UPDATE notification_deliveries
                SET delivery_status = 'cancelled',
                    confirmation_status = 'cancelled',
                    claimed_until = NULL,
                    claimed_by = NULL,
                    next_retry_at = NULL,
                    failure_reason = $3
              WHERE company_id = $1 AND id = $2`,
            [companyId, Number(row.delivery_id), check.reason]
          );
          await tx.query(
            `UPDATE notifications
                SET status = 'cancelled',
                    cancelled_at = COALESCE(cancelled_at, NOW()),
                    cancel_reason = $3
              WHERE company_id = $1 AND id = $2`,
            [companyId, Number(row.notification_id), check.reason]
          );
        });
        summary.cancelled += 1;
        continue;
      }
    }

    // Internal in-app delivery
    if (row.channel === 'internal') {
      await db.withCompanyDb(companyId, async tx => {
        history.push({
          attempt: attemptNo,
          at: now.toISOString(),
          outcome: 'delivered',
          provider: 'in_app',
        });
        await tx.query(
          `UPDATE notification_deliveries
              SET delivery_status = 'confirmed_delivered',
                  confirmation_status = 'in_app_available',
                  attempt_count = $3,
                  last_attempt_at = $4::timestamptz,
                  confirmed_delivered_at = $4::timestamptz,
                  claimed_until = NULL,
                  claimed_by = NULL,
                  attempt_history_json = $5::jsonb
            WHERE company_id = $1 AND id = $2`,
          [companyId, Number(row.delivery_id), attemptNo, now.toISOString(), JSON.stringify(history)]
        );
        await tx.query(
          `UPDATE notifications
              SET status = 'delivered', processed_at = $3::timestamptz
            WHERE company_id = $1 AND id = $2`,
          [companyId, Number(row.notification_id), now.toISOString()]
        );
      });
      summary.delivered += 1;
      continue;
    }

    // WhatsApp customer delivery (reusing whatsappDeliveryService + communications_messages + twilioService)
    const recipient = await db.withCompanyDb(companyId, async tx => {
      if (!row.customer_id) {
        return {
          ok: false as const,
          code: 'MISSING_CUSTOMER',
          reason: 'No customer is linked to this notification.',
          permanent: true,
          customerName: 'Unknown',
          recipientName: 'Unknown',
        };
      }
      return resolveCustomerRecipient(tx, companyId, Number(row.customer_id));
    });

    if (!recipient.ok) {
      await db.withCompanyDb(companyId, async tx => {
        history.push({
          attempt: attemptNo,
          at: now.toISOString(),
          outcome: 'failed_permanent',
          provider: 'recipient_validation',
          errorCode: recipient.code,
          errorReason: recipient.reason,
        });
        await tx.query(
          `UPDATE notification_deliveries
              SET delivery_status = 'failed_permanent',
                  confirmation_status = 'failed',
                  attempt_count = $3,
                  last_attempt_at = $4::timestamptz,
                  next_retry_at = NULL,
                  claimed_until = NULL,
                  claimed_by = NULL,
                  failure_code = $5,
                  failure_reason = $6,
                  is_permanent_failure = TRUE,
                  attempt_history_json = $7::jsonb
            WHERE company_id = $1 AND id = $2`,
          [
            companyId,
            Number(row.delivery_id),
            attemptNo,
            now.toISOString(),
            recipient.code,
            recipient.reason,
            JSON.stringify(history),
          ]
        );
        await tx.query(
          `UPDATE notifications
              SET status = 'failed', processed_at = $3::timestamptz
            WHERE company_id = $1 AND id = $2`,
          [companyId, Number(row.notification_id), now.toISOString()]
        );
        await emitFailureStaffAlert(tx, companyId, row, recipient.reason, true);
        await writeAuditLog(tx, {
          companyId,
          actorUsername: 'system',
          action: 'NOTIFICATION_DELIVERY_FAILED_PERMANENT',
          tableName: 'notification_deliveries',
          recordId: Number(row.delivery_id),
          newValues: {
            notificationId: Number(row.notification_id),
            errorCode: recipient.code,
            errorReason: recipient.reason,
            attemptCount: attemptNo,
          },
        });
      });
      summary.failedPermanent += 1;
      continue;
    }

    const activeSender = options.sender ?? customSenderOverride;
    const twilioCfg = twilioConfigFromEnv(db.config);
    const useTwilio = !activeSender && isTwilioConfigured(twilioCfg);
    const idempotencyKey = `notif:${companyId}:${row.notification_id}:v${row.schedule_version}:wa`;

    // Path 1: Automated API delivery (Twilio or test sender adapter)
    if (activeSender || useTwilio) {
      let sendRes: WhatsAppSendResult;
      try {
        if (activeSender) {
          sendRes = await activeSender({
            to: recipient.phoneE164,
            body: row.message,
            notificationId: Number(row.notification_id),
            companyId,
            idempotencyKey,
          });
        } else {
          const tw = await sendTwilioMessage(twilioCfg, {
            to: recipient.phoneE164,
            body: row.message,
            channel: 'whatsapp',
          });
          sendRes = {
            ok: tw.ok,
            mode: 'twilio_api',
            provider: 'twilio',
            providerMessageId: tw.providerMessageId,
            deliveryState: 'sent',
            permanent: tw.errorCode ? PERMANENT_ERROR_CODES.has(String(tw.errorCode)) : false,
            errorCode: tw.errorCode,
            errorMessage: tw.errorMessage,
          };
        }
      } catch (err: any) {
        sendRes = {
          ok: false,
          provider: activeSender ? 'adapter' : 'twilio',
          permanent: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: err?.message || String(err),
        };
      }

      if (sendRes.ok) {
        const isDelivered = sendRes.deliveryState === 'delivered';
        const isPreparedOnly = sendRes.deliveryState === 'prepared';
        const delStatus: DeliveryStatus = isDelivered
          ? 'confirmed_delivered'
          : isPreparedOnly
            ? 'prepared'
            : 'user_confirmed_sent';
        const confStatus: ConfirmationStatus = isDelivered
          ? 'provider_confirmed'
          : isPreparedOnly
            ? 'awaiting_user_send'
            : 'provider_confirmed';
        const notifStatus: NotificationStatus = isDelivered
          ? 'delivered'
          : isPreparedOnly
            ? 'prepared'
            : 'sent';

        await db.withCompanyDb(companyId, async tx => {
          const commIns = await tx.query<{ id: number }>(
            `INSERT INTO communications_messages (company_id, channel, recipient, body, provider, provider_message_id, status, sent_at)
             VALUES ($1, 'whatsapp', $2, $3, $4, $5, $6, $7::timestamptz)
             RETURNING id`,
            [
              companyId,
              recipient.phoneE164,
              row.message,
              sendRes.provider || (useTwilio ? 'twilio' : 'adapter'),
              sendRes.providerMessageId ?? null,
              isDelivered ? 'delivered' : isPreparedOnly ? 'queued' : 'sent',
              isPreparedOnly ? null : now.toISOString(),
            ]
          );
          const commId = Number(commIns.rows[0].id);

          history.push({
            attempt: attemptNo,
            at: now.toISOString(),
            outcome: isDelivered ? 'delivered' : isPreparedOnly ? 'prepared' : 'sent',
            provider: sendRes.provider || (useTwilio ? 'twilio' : 'adapter'),
            providerRef: sendRes.providerMessageId ?? null,
          });

          await tx.query(
            `UPDATE notification_deliveries
                SET destination = $3,
                    destination_masked = $4,
                    communication_message_id = $5,
                    delivery_mode = $6,
                    delivery_status = $7::varchar,
                    confirmation_status = $8,
                    attempt_count = $9,
                    last_attempt_at = $10::timestamptz,
                    next_retry_at = NULL,
                    claimed_until = NULL,
                    claimed_by = NULL,
                    provider = $11,
                    provider_ref = $12,
                    failure_code = NULL,
                    failure_reason = NULL,
                    is_permanent_failure = FALSE,
                    prepared_at = COALESCE(prepared_at, $10::timestamptz),
                    user_confirmed_sent_at = CASE WHEN $7::text IN ('user_confirmed_sent','confirmed_delivered') THEN COALESCE(user_confirmed_sent_at, $10::timestamptz) ELSE user_confirmed_sent_at END,
                    confirmed_delivered_at = CASE WHEN $7::text = 'confirmed_delivered' THEN $10::timestamptz ELSE confirmed_delivered_at END,
                    attempt_history_json = $13::jsonb
              WHERE company_id = $1 AND id = $2`,
            [
              companyId,
              Number(row.delivery_id),
              recipient.phoneE164,
              recipient.phoneMasked,
              commId,
              sendRes.mode || (useTwilio ? 'twilio_api' : 'adapter'),
              delStatus,
              confStatus,
              attemptNo,
              now.toISOString(),
              sendRes.provider || (useTwilio ? 'twilio' : 'adapter'),
              sendRes.providerMessageId ?? null,
              JSON.stringify(history),
            ]
          );
          await tx.query(
            `UPDATE notifications
                SET status = $3, processed_at = $4::timestamptz
              WHERE company_id = $1 AND id = $2`,
            [companyId, Number(row.notification_id), notifStatus, now.toISOString()]
          );
          await writeAuditLog(tx, {
            companyId,
            actorUsername: 'system',
            action: isDelivered ? 'NOTIFICATION_DELIVERED' : 'NOTIFICATION_SENT',
            tableName: 'notification_deliveries',
            recordId: Number(row.delivery_id),
            newValues: {
              notificationId: Number(row.notification_id),
              channel: 'whatsapp',
              recipientPhoneMasked: recipient.phoneMasked,
              provider: sendRes.provider || 'twilio',
              providerRef: sendRes.providerMessageId ?? null,
              status: delStatus,
            },
          });
        });
        if (isDelivered) summary.delivered += 1;
        else if (isPreparedOnly) summary.prepared += 1;
        else summary.sent += 1;
      } else {
        const errCode = String(sendRes.errorCode || 'PROVIDER_ERROR');
        const errMsg = String(sendRes.errorMessage || 'WhatsApp provider error').slice(0, 500);
        const maxAttempts = Number(row.max_attempts || DEFAULT_MAX_ATTEMPTS);
        const isPermanent =
          Boolean(sendRes.permanent) ||
          PERMANENT_ERROR_CODES.has(errCode) ||
          attemptNo >= maxAttempts;
        const delayMs = computeBackoffDelayMs(attemptNo, retryBaseMs);
        const nextRetryAt = isPermanent ? null : new Date(now.getTime() + delayMs).toISOString();

        await db.withCompanyDb(companyId, async tx => {
          history.push({
            attempt: attemptNo,
            at: now.toISOString(),
            outcome: isPermanent ? 'failed_permanent' : 'failed_retryable',
            provider: sendRes.provider || (useTwilio ? 'twilio' : 'adapter'),
            errorCode: errCode,
            errorReason: errMsg,
            nextRetryAt,
          });
          await tx.query(
            `UPDATE notification_deliveries
                SET destination = $3,
                    destination_masked = $4,
                    delivery_status = $5,
                    confirmation_status = 'failed',
                    attempt_count = $6,
                    last_attempt_at = $7::timestamptz,
                    next_retry_at = $8::timestamptz,
                    claimed_until = NULL,
                    claimed_by = NULL,
                    provider = $9,
                    failure_code = $10,
                    failure_reason = $11,
                    is_permanent_failure = $12,
                    attempt_history_json = $13::jsonb
              WHERE company_id = $1 AND id = $2`,
            [
              companyId,
              Number(row.delivery_id),
              recipient.phoneE164,
              recipient.phoneMasked,
              isPermanent ? 'failed_permanent' : 'failed_retryable',
              attemptNo,
              now.toISOString(),
              nextRetryAt,
              sendRes.provider || (useTwilio ? 'twilio' : 'adapter'),
              errCode,
              errMsg,
              isPermanent,
              JSON.stringify(history),
            ]
          );
          await tx.query(
            `UPDATE notifications
                SET status = $3, processed_at = $4::timestamptz
              WHERE company_id = $1 AND id = $2`,
            [companyId, Number(row.notification_id), isPermanent ? 'failed' : 'queued', now.toISOString()]
          );
          await emitFailureStaffAlert(tx, companyId, row, errMsg, isPermanent);
          await writeAuditLog(tx, {
            companyId,
            actorUsername: 'system',
            action: isPermanent
              ? 'NOTIFICATION_DELIVERY_FAILED_PERMANENT'
              : 'NOTIFICATION_DELIVERY_RETRY_SCHEDULED',
            tableName: 'notification_deliveries',
            recordId: Number(row.delivery_id),
            newValues: {
              notificationId: Number(row.notification_id),
              attemptCount: attemptNo,
              errorCode: errCode,
              errorReason: errMsg,
              nextRetryAt,
              isPermanent,
            },
          });
        });

        if (isPermanent) summary.failedPermanent += 1;
        else summary.retried += 1;
      }
      continue;
    }

    // Path 2: No automated provider configured — reuse existing prepareWhatsAppDelivery
    // and honestly mark as `prepared` / `awaiting_user_send` (NEVER claim auto-sent!).
    const urlRes = buildWhatsAppConversationUrl(recipient.phoneE164, row.message);
    if (!urlRes.ok) {
      summary.failedPermanent += 1;
      continue;
    }

    await db.withCompanyDb(companyId, async tx => {
      const adminRes = await tx.query<{ id: number; username: string }>(
        `SELECT u.id, u.username
           FROM company_memberships m
           JOIN users u ON u.id = m.user_id
          WHERE m.company_id = $1 AND m.role = 'Administrator' AND m.is_active = TRUE
          ORDER BY m.id ASC LIMIT 1`,
        [companyId]
      );
      const sysActor: ActorContext = adminRes.rows[0]
        ? { userId: Number(adminRes.rows[0].id), username: adminRes.rows[0].username, role: 'Administrator' }
        : { userId: 0, username: 'system', role: 'Administrator' };

      const prepared = await prepareWhatsAppDelivery(tx, companyId, sysActor, {
        clientRequestId: `${idempotencyKey}:a${attemptNo}`,
        sourceModule: 'notification_engine',
        documentKind: row.contract_id ? 'contract' : null,
        documentId: row.contract_id,
        documentNumber: String(row.metadata_json?.contractNumber || '') || null,
        customerId: recipient.customerId,
        recipientName: recipient.recipientName,
        recipientPhone: recipient.phoneE164,
        deliveryMode: 'message_only',
        messageLength: row.message.length,
        syncCommunicationsInbox: true,
        messageBodyForInbox: row.message,
        attachmentsDir: db.config.attachmentsDir,
      });

      history.push({
        attempt: attemptNo,
        at: now.toISOString(),
        outcome: 'prepared',
        provider: 'whatsapp_link',
        providerRef: String(prepared.delivery.id),
      });

      await tx.query(
        `UPDATE notification_deliveries
            SET destination = $3,
                destination_masked = $4,
                whatsapp_delivery_id = $5,
                communication_message_id = $6,
                delivery_mode = 'click_to_chat',
                delivery_status = 'prepared',
                confirmation_status = 'awaiting_user_send',
                attempt_count = $7,
                last_attempt_at = $8::timestamptz,
                next_retry_at = NULL,
                claimed_until = NULL,
                claimed_by = NULL,
                provider = 'whatsapp_link',
                provider_ref = $9,
                whatsapp_url = $10,
                failure_code = NULL,
                failure_reason = NULL,
                is_permanent_failure = FALSE,
                prepared_at = $8::timestamptz,
                attempt_history_json = $11::jsonb
          WHERE company_id = $1 AND id = $2`,
        [
          companyId,
          Number(row.delivery_id),
          recipient.phoneE164,
          recipient.phoneMasked,
          prepared.delivery.id,
          prepared.delivery.communicationMessageId,
          attemptNo,
          now.toISOString(),
          String(prepared.delivery.id),
          urlRes.url,
          JSON.stringify(history),
        ]
      );

      await tx.query(
        `UPDATE notifications
            SET status = 'prepared', processed_at = $3::timestamptz
          WHERE company_id = $1 AND id = $2`,
        [companyId, Number(row.notification_id), now.toISOString()]
      );

      // Also emit an internal staff notification so staff know a WhatsApp reminder is prepared and ready to send
      if (row.rule_key === ASSESSMENT_REMINDER_RULE_KEY) {
        const meta = row.metadata_json || {};
        await emitNotificationEvent(tx, companyId, null, {
          ruleKey: 'assessment_approaching_internal',
          eventType: 'assessment.reminder_prepared',
          category: 'assessment',
          priority: 'high',
          channel: 'internal',
          title: `WhatsApp reminder ready: ${String(meta.assessmentLabel || row.title)}`,
          message: `14-day reminder for ${String(meta.schoolName || recipient.customerName)} (${String(meta.contractNumber || '')}) is prepared and awaiting staff WhatsApp send confirmation.`,
          entityType: 'assessment',
          entityId: row.assessment_id ?? row.contract_id,
          customerId: row.customer_id,
          contractId: row.contract_id,
          assessmentId: row.assessment_id,
          assessmentNumber: row.assessment_number,
          assessmentDate: row.assessment_date,
          idempotencyKey: `wa_prepared:${row.notification_id}`,
          metadata: {
            customerNotificationId: row.notification_id,
            deliveryId: row.delivery_id,
            contractNumber: meta.contractNumber || null,
          },
        });
      }
    });

    summary.prepared += 1;
  }

  return summary;
}

// ─── Layer 9: Queries, Read/Unread, Manual Retry, Delivery State Updates ─

export async function listNotifications(
  tx: Transaction,
  companyId: number,
  userId: number,
  filters: {
    status?: string;
    category?: string;
    priority?: string;
    channel?: string;
    unreadOnly?: boolean;
    failedOnly?: boolean;
    customerId?: number;
    contractId?: number;
    assessmentId?: number;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<{ items: NotificationRecord[]; total: number }> {
  const conds: string[] = ['n.company_id = $1'];
  const params: unknown[] = [companyId, userId];
  let idx = 3;

  if (filters.status) {
    conds.push(`n.status = $${idx++}`);
    params.push(filters.status);
  }
  if (filters.category) {
    conds.push(`n.category = $${idx++}`);
    params.push(filters.category);
  }
  if (filters.priority) {
    conds.push(`n.priority = $${idx++}`);
    params.push(filters.priority);
  }
  if (filters.channel) {
    conds.push(`n.channel = $${idx++}`);
    params.push(filters.channel);
  }
  if (filters.unreadOnly) {
    conds.push(`r.read_at IS NULL`);
  }
  if (filters.failedOnly) {
    conds.push(
      `(n.status = 'failed' OR EXISTS (SELECT 1 FROM notification_deliveries d WHERE d.company_id = n.company_id AND d.notification_id = n.id AND d.delivery_status IN ('failed_retryable', 'failed_permanent')))`
    );
  }
  if (filters.customerId && Number.isInteger(filters.customerId)) {
    conds.push(`n.customer_id = $${idx++}`);
    params.push(filters.customerId);
  }
  if (filters.contractId && Number.isInteger(filters.contractId)) {
    conds.push(`n.contract_id = $${idx++}`);
    params.push(filters.contractId);
  }
  if (filters.assessmentId && Number.isInteger(filters.assessmentId)) {
    conds.push(`n.assessment_id = $${idx++}`);
    params.push(filters.assessmentId);
  }
  if (filters.search && filters.search.trim()) {
    conds.push(`(n.title ILIKE $${idx} OR n.message ILIKE $${idx} OR COALESCE(n.recipient_name,'') ILIKE $${idx})`);
    params.push(`%${filters.search.trim()}%`);
    idx++;
  }

  const whereSql = conds.join(' AND ');
  const countRes = await tx.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt
       FROM notifications n
       LEFT JOIN notification_reads r
         ON r.company_id = n.company_id AND r.notification_id = n.id AND r.user_id = $2
      WHERE ${whereSql}`,
    params
  );

  const limit = Math.min(200, Math.max(1, Number(filters.limit || 50)));
  const offset = Math.max(0, Number(filters.offset || 0));
  const listParams = [...params, limit, offset];

  const rowsRes = await tx.query<any>(
    `SELECT n.*, r.read_at::text AS read_at
       FROM notifications n
       LEFT JOIN notification_reads r
         ON r.company_id = n.company_id AND r.notification_id = n.id AND r.user_id = $2
      WHERE ${whereSql}
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT $${idx} OFFSET $${idx + 1}`,
    listParams
  );

  const ids = rowsRes.rows.map((r: any) => Number(r.id));
  const delByNotif = new Map<number, NotificationDeliveryRecord[]>();
  if (ids.length > 0) {
    const delRes = await tx.query<any>(
      `SELECT * FROM notification_deliveries
        WHERE company_id = $1 AND notification_id = ANY($2::bigint[])
        ORDER BY id ASC`,
      [companyId, ids]
    );
    for (const dr of delRes.rows) {
      const mapped = mapDeliveryRow(dr);
      const arr = delByNotif.get(mapped.notificationId) || [];
      arr.push(mapped);
      delByNotif.set(mapped.notificationId, arr);
    }
  }

  return {
    items: rowsRes.rows.map((r: any) => mapNotificationRow(r, delByNotif.get(Number(r.id)) || [])),
    total: Number(countRes.rows[0]?.cnt ?? 0),
  };
}

export async function getUnreadNotificationCount(
  tx: Transaction,
  companyId: number,
  userId: number
): Promise<{ unread: number; failed: number; preparedWhatsApp: number }> {
  const res = await tx.query<{ unread: number; failed: number; prepared_wa: number }>(
    `SELECT
        COUNT(*) FILTER (
          WHERE r.read_at IS NULL
            AND n.status NOT IN ('cancelled', 'superseded', 'skipped')
            AND (n.channel IN ('internal', 'both') OR n.status IN ('failed', 'prepared', 'late_scheduled'))
        )::int AS unread,
        COUNT(*) FILTER (WHERE n.status = 'failed')::int AS failed,
        COUNT(*) FILTER (WHERE n.status = 'prepared' AND n.channel IN ('whatsapp', 'both'))::int AS prepared_wa
       FROM notifications n
       LEFT JOIN notification_reads r
         ON r.company_id = n.company_id AND r.notification_id = n.id AND r.user_id = $2
      WHERE n.company_id = $1`,
    [companyId, userId]
  );
  return {
    unread: Number(res.rows[0]?.unread ?? 0),
    failed: Number(res.rows[0]?.failed ?? 0),
    preparedWhatsApp: Number(res.rows[0]?.prepared_wa ?? 0),
  };
}

export async function getNotificationDetail(
  tx: Transaction,
  companyId: number,
  userId: number,
  notificationId: number
): Promise<NotificationRecord> {
  const res = await tx.query<any>(
    `SELECT n.*, r.read_at::text AS read_at
       FROM notifications n
       LEFT JOIN notification_reads r
         ON r.company_id = n.company_id AND r.notification_id = n.id AND r.user_id = $2
      WHERE n.company_id = $1 AND n.id = $3
      LIMIT 1`,
    [companyId, userId, notificationId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Notification not found', 'NOTIFICATION_NOT_FOUND');
  }
  const delRes = await tx.query<any>(
    `SELECT * FROM notification_deliveries
      WHERE company_id = $1 AND notification_id = $2
      ORDER BY id ASC`,
    [companyId, notificationId]
  );
  return mapNotificationRow(res.rows[0], delRes.rows.map(mapDeliveryRow));
}

export async function markNotificationRead(
  tx: Transaction,
  companyId: number,
  userId: number,
  notificationId: number
): Promise<void> {
  const exists = await tx.query(
    `SELECT 1 FROM notifications WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, notificationId]
  );
  if (exists.rows.length === 0) {
    throw new AccountingError(404, 'Notification not found', 'NOTIFICATION_NOT_FOUND');
  }
  await tx.query(
    `INSERT INTO notification_reads (company_id, notification_id, user_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (company_id, notification_id, user_id) DO NOTHING`,
    [companyId, notificationId, userId]
  );
}

export async function markNotificationUnread(
  tx: Transaction,
  companyId: number,
  userId: number,
  notificationId: number
): Promise<void> {
  await tx.query(
    `DELETE FROM notification_reads
      WHERE company_id = $1 AND notification_id = $2 AND user_id = $3`,
    [companyId, notificationId, userId]
  );
}

export async function markAllNotificationsRead(
  tx: Transaction,
  companyId: number,
  userId: number
): Promise<number> {
  const res = await tx.query<{ notification_id: number }>(
    `INSERT INTO notification_reads (company_id, notification_id, user_id)
     SELECT n.company_id, n.id, $2
       FROM notifications n
      WHERE n.company_id = $1
        AND n.status NOT IN ('cancelled', 'superseded', 'skipped')
        AND NOT EXISTS (
          SELECT 1 FROM notification_reads r
           WHERE r.company_id = n.company_id AND r.notification_id = n.id AND r.user_id = $2
        )
     ON CONFLICT (company_id, notification_id, user_id) DO NOTHING
     RETURNING notification_id`,
    [companyId, userId]
  );
  return res.rows.length;
}

export async function retryNotification(
  db: ServerDatabase,
  companyId: number,
  actor: ActorContext,
  notificationId: number,
  options: { now?: Date; sender?: WhatsAppSenderFn } = {}
): Promise<NotificationRecord> {
  const now = options.now || new Date();
  await db.withCompanyDb(companyId, async tx => {
    const nRes = await tx.query<any>(
      `SELECT * FROM notifications WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, notificationId]
    );
    if (nRes.rows.length === 0) {
      throw new AccountingError(404, 'Notification not found', 'NOTIFICATION_NOT_FOUND');
    }
    const notif = nRes.rows[0];
    if (['cancelled', 'superseded', 'delivered', 'sent'].includes(String(notif.status))) {
      throw new AccountingError(
        409,
        `Cannot retry a notification in '${notif.status}' state.`,
        'INVALID_RETRY_STATE'
      );
    }

    await tx.query(
      `UPDATE notifications
          SET status = 'queued',
              scheduled_for = LEAST(scheduled_for, $3::timestamptz)
        WHERE company_id = $1 AND id = $2`,
      [companyId, notificationId, now.toISOString()]
    );
    await tx.query(
      `UPDATE notification_deliveries
          SET delivery_status = 'pending',
              confirmation_status = 'unconfirmed',
              is_permanent_failure = FALSE,
              next_retry_at = $3::timestamptz,
              claimed_until = NULL,
              claimed_by = NULL
        WHERE company_id = $1 AND notification_id = $2
          AND delivery_status IN ('failed_retryable', 'failed_permanent', 'pending', 'prepared')`,
      [companyId, notificationId, now.toISOString()]
    );

    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'NOTIFICATION_MANUAL_RETRY',
      tableName: 'notifications',
      recordId: notificationId,
      oldValues: { status: notif.status },
      newValues: { status: 'queued' },
    });
  });

  // Immediately process the queued retry
  await processDueNotificationsForCompany(db, companyId, {
    now,
    sender: options.sender,
    skipReconcile: true,
  });

  return db.withCompanyDb(companyId, tx =>
    getNotificationDetail(tx, companyId, actor.userId, notificationId)
  );
}

export async function cancelNotificationById(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  notificationId: number,
  reason = 'cancelled_by_user'
): Promise<NotificationRecord> {
  const nRes = await tx.query<any>(
    `SELECT * FROM notifications WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, notificationId]
  );
  if (nRes.rows.length === 0) {
    throw new AccountingError(404, 'Notification not found', 'NOTIFICATION_NOT_FOUND');
  }
  const current = String(nRes.rows[0].status);
  if (['sent', 'delivered', 'cancelled', 'superseded'].includes(current)) {
    throw new AccountingError(409, `Cannot cancel a notification in '${current}' state.`, 'INVALID_CANCEL_STATE');
  }

  await tx.query(
    `UPDATE notifications
        SET status = 'cancelled', cancelled_at = NOW(), cancel_reason = $3
      WHERE company_id = $1 AND id = $2`,
    [companyId, notificationId, String(reason || 'cancelled_by_user').slice(0, 240)]
  );
  await tx.query(
    `UPDATE notification_deliveries
        SET delivery_status = 'cancelled', confirmation_status = 'cancelled', next_retry_at = NULL
      WHERE company_id = $1 AND notification_id = $2
        AND delivery_status NOT IN ('user_confirmed_sent', 'confirmed_delivered')`,
    [companyId, notificationId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'NOTIFICATION_CANCELLED',
    tableName: 'notifications',
    recordId: notificationId,
    oldValues: { status: current },
    newValues: { status: 'cancelled', reason },
  });

  return getNotificationDetail(tx, companyId, actor.userId, notificationId);
}

export async function transitionDeliveryLifecycle(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  deliveryId: number,
  action: 'opened' | 'user_confirmed_sent' | 'confirmed_delivered',
  providerRef?: string | null
): Promise<NotificationDeliveryRecord> {
  const dRes = await tx.query<any>(
    `SELECT * FROM notification_deliveries WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, deliveryId]
  );
  if (dRes.rows.length === 0) {
    throw new AccountingError(404, 'Notification delivery not found', 'DELIVERY_NOT_FOUND');
  }
  const existing = dRes.rows[0];
  const cur = String(existing.delivery_status) as DeliveryStatus;

  if (cur === 'cancelled') {
    throw new AccountingError(409, 'Cannot update a cancelled delivery.', 'INVALID_STATE_TRANSITION');
  }
  if (cur === 'confirmed_delivered' && action !== 'confirmed_delivered') {
    throw new AccountingError(409, 'Delivered notification cannot revert backward.', 'INVALID_STATE_TRANSITION');
  }
  if (cur === 'user_confirmed_sent' && action === 'opened') {
    throw new AccountingError(409, 'Confirmed sent delivery cannot revert to opened.', 'INVALID_STATE_TRANSITION');
  }

  const nextConfirmation: ConfirmationStatus =
    action === 'opened'
      ? 'awaiting_user_send'
      : action === 'user_confirmed_sent'
        ? 'user_confirmed'
        : 'provider_confirmed';

  const upd = await tx.query<any>(
    `UPDATE notification_deliveries
        SET delivery_status = $3::varchar,
            confirmation_status = $4,
            provider_ref = COALESCE($5, provider_ref),
            opened_at = CASE WHEN $3::text = 'opened' THEN COALESCE(opened_at, NOW()) ELSE opened_at END,
            user_confirmed_sent_at = CASE WHEN $3::text IN ('user_confirmed_sent','confirmed_delivered') THEN COALESCE(user_confirmed_sent_at, NOW()) ELSE user_confirmed_sent_at END,
            confirmed_delivered_at = CASE WHEN $3::text = 'confirmed_delivered' THEN COALESCE(confirmed_delivered_at, NOW()) ELSE confirmed_delivered_at END
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    [companyId, deliveryId, action, nextConfirmation, providerRef ?? null]
  );

  // IMPORTANT: Opening WhatsApp does NOT mark notification as 'sent' or 'delivered'!
  const nextNotifStatus: NotificationStatus | null =
    action === 'confirmed_delivered'
      ? 'delivered'
      : action === 'user_confirmed_sent'
        ? 'sent'
        : null;
  if (nextNotifStatus) {
    await tx.query(
      `UPDATE notifications SET status = $3 WHERE company_id = $1 AND id = $2`,
      [companyId, Number(existing.notification_id), nextNotifStatus]
    );
  }

  // Sync linked whatsapp_deliveries & communications_messages record
  if (existing.whatsapp_delivery_id) {
    const waState =
      action === 'opened' ? 'whatsapp_opened' : 'user_confirmed_sent';
    try {
      await updateWhatsAppDeliveryState(tx, companyId, actor, Number(existing.whatsapp_delivery_id), {
        state: waState,
        communicationMessageId: existing.communication_message_id
          ? Number(existing.communication_message_id)
          : null,
      });
    } catch {
      // Do not fail if already in terminal confirmed state
    }
  }
  if (action === 'confirmed_delivered' && existing.communication_message_id) {
    await tx.query(
      `UPDATE communications_messages
          SET status = 'delivered', updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(existing.communication_message_id)]
    );
  }

  const auditAction =
    action === 'opened'
      ? 'NOTIF_DELIVERY_OPENED'
      : action === 'user_confirmed_sent'
        ? 'NOTIF_DELIVERY_CONFIRMED_SENT'
        : 'NOTIF_DELIVERY_DELIVERED';

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: auditAction,
    tableName: 'notification_deliveries',
    recordId: deliveryId,
    oldValues: { deliveryStatus: cur },
    newValues: {
      notificationId: Number(existing.notification_id),
      deliveryStatus: action,
      confirmationStatus: nextConfirmation,
    },
  });

  return mapDeliveryRow(upd.rows[0]);
}

export interface CustomerCommunicationHistoryEntry {
  notificationId: number;
  deliveryId: number | null;
  purpose: string;
  eventType: string;
  category: NotificationCategory;
  channel: string;
  contractId: number | null;
  contractNumber: string | null;
  assessmentId: number | null;
  assessmentNumber: number | null;
  assessmentLabel: string | null;
  assessmentDate: string | null;
  recipientName: string | null;
  destinationMasked: string | null;
  notificationStatus: NotificationStatus;
  deliveryMode: string | null;
  deliveryStatus: DeliveryStatus | null;
  confirmationStatus: ConfirmationStatus | null;
  preparedAt: string | null;
  openedAt: string | null;
  userConfirmedSentAt: string | null;
  confirmedDeliveredAt: string | null;
  attemptCount: number;
  maxAttempts: number;
  lastAttemptAt: string | null;
  nextRetryAt: string | null;
  failureCode: string | null;
  failureReason: string | null;
  isPermanentFailure: boolean;
  lateReason: string | null;
  whatsappUrl: string | null;
  attemptHistory: DeliveryAttemptEntry[];
  createdAt: string;
  scheduledFor: string;
}

export async function getCustomerCommunicationHistory(
  tx: Transaction,
  companyId: number,
  customerId: number,
  limit = 100
): Promise<CustomerCommunicationHistoryEntry[]> {
  const lim = Math.min(200, Math.max(1, Number(limit || 100)));
  const res = await tx.query<any>(
    `SELECT n.id AS notification_id,
            d.id AS delivery_id,
            n.title AS purpose,
            n.event_type,
            n.category,
            COALESCE(d.channel, n.channel) AS channel,
            n.contract_id,
            pc.contract_number,
            n.assessment_id,
            n.assessment_number,
            COALESCE(m.label, n.metadata_json->>'assessmentLabel') AS assessment_label,
            n.assessment_date::text AS assessment_date,
            n.recipient_name,
            d.destination_masked,
            n.status AS notification_status,
            d.delivery_mode,
            d.delivery_status,
            d.confirmation_status,
            d.prepared_at::text AS prepared_at,
            d.opened_at::text AS opened_at,
            d.user_confirmed_sent_at::text AS user_confirmed_sent_at,
            d.confirmed_delivered_at::text AS confirmed_delivered_at,
            COALESCE(d.attempt_count, 0) AS attempt_count,
            COALESCE(d.max_attempts, 5) AS max_attempts,
            d.last_attempt_at::text AS last_attempt_at,
            d.next_retry_at::text AS next_retry_at,
            d.failure_code,
            d.failure_reason,
            COALESCE(d.is_permanent_failure, FALSE) AS is_permanent_failure,
            n.late_reason,
            d.whatsapp_url,
            COALESCE(d.attempt_history_json, '[]'::jsonb) AS attempt_history_json,
            n.created_at::text AS created_at,
            n.scheduled_for::text AS scheduled_for
       FROM notifications n
       LEFT JOIN notification_deliveries d
         ON d.company_id = n.company_id AND d.notification_id = n.id AND d.channel = 'whatsapp'
       LEFT JOIN printing_contracts pc
         ON pc.company_id = n.company_id AND pc.id = n.contract_id
       LEFT JOIN contract_assessment_milestones m
         ON m.company_id = n.company_id AND m.id = n.assessment_id
      WHERE n.company_id = $1
        AND n.customer_id = $2
        AND n.channel IN ('whatsapp', 'both')
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT $3`,
    [companyId, customerId, lim]
  );

  return res.rows.map((r: any) => ({
    notificationId: Number(r.notification_id),
    deliveryId: r.delivery_id != null ? Number(r.delivery_id) : null,
    purpose: String(r.purpose),
    eventType: String(r.event_type),
    category: r.category,
    channel: String(r.channel),
    contractId: r.contract_id != null ? Number(r.contract_id) : null,
    contractNumber: r.contract_number ?? null,
    assessmentId: r.assessment_id != null ? Number(r.assessment_id) : null,
    assessmentNumber: r.assessment_number != null ? Number(r.assessment_number) : null,
    assessmentLabel: r.assessment_label ?? null,
    assessmentDate: r.assessment_date ? normalizeDateOnly(r.assessment_date) : null,
    recipientName: r.recipient_name ?? null,
    destinationMasked: r.destination_masked ?? null,
    notificationStatus: r.notification_status,
    deliveryMode: r.delivery_mode ?? null,
    deliveryStatus: r.delivery_status ?? null,
    confirmationStatus: r.confirmation_status ?? null,
    preparedAt: r.prepared_at ?? null,
    openedAt: r.opened_at ?? null,
    userConfirmedSentAt: r.user_confirmed_sent_at ?? null,
    confirmedDeliveredAt: r.confirmed_delivered_at ?? null,
    attemptCount: Number(r.attempt_count ?? 0),
    maxAttempts: Number(r.max_attempts ?? 5),
    lastAttemptAt: r.last_attempt_at ?? null,
    nextRetryAt: r.next_retry_at ?? null,
    failureCode: r.failure_code ?? null,
    failureReason: r.failure_reason ?? null,
    isPermanentFailure: Boolean(r.is_permanent_failure),
    lateReason: r.late_reason ?? null,
    whatsappUrl: r.whatsapp_url ?? null,
    attemptHistory: Array.isArray(r.attempt_history_json) ? r.attempt_history_json : [],
    createdAt: String(r.created_at),
    scheduledFor: String(r.scheduled_for),
  }));
}
