/**
 * Shared isomorphic device-assisted communication utilities for WhatsApp, SMS, and Email.
 *
 * Design principles:
 * - Mode A (Device-Assisted) prepares links and NEVER sends automatically.
 * - Opening an external app NEVER constitutes sending or delivery.
 * - Email `mailto:` NEVER claims PDF attachments work automatically — always provides
 *   explicit manual attachment guidance + download/copy fallbacks.
 * - PII masking protects recipients in logs and audit metadata.
 */

import {
  buildWhatsAppConversationUrl,
  CountryPhoneContext,
  InvalidPhoneResult,
  maskPhoneForAudit,
  normalizePhoneToInternational,
} from './whatsapp.ts';

export type DeviceChannel = 'whatsapp' | 'sms' | 'email';
export type DevicePlatform = 'ios' | 'android' | 'desktop' | 'unknown';
export type CommunicationDeliveryMode =
  | 'device_assisted'
  | 'provider'
  | 'manual_record'
  | 'inbound_provider'
  | 'unspecified';

export interface CompanyCommunicationPolicy {
  deviceAssistedEnabled: boolean;
  approvedChannels: DeviceChannel[];
  allowPersonalDevice: boolean;
  approvedAccountPolicyNote: string;
  providerDeliveryEnabled: boolean;
  defaultDeliveryMode: 'device_assisted' | 'provider';
  handoffExpiryMinutes: number;
}

export const DEFAULT_COMMUNICATION_POLICY: CompanyCommunicationPolicy = {
  deviceAssistedEnabled: true,
  approvedChannels: ['whatsapp', 'sms', 'email'],
  allowPersonalDevice: true,
  approvedAccountPolicyNote: '',
  providerDeliveryEnabled: false,
  defaultDeliveryMode: 'device_assisted',
  handoffExpiryMinutes: 60,
};

export interface EmailValidationResult {
  ok: true;
  email: string;
}

export interface InvalidEmailResult {
  ok: false;
  code: 'MISSING_EMAIL' | 'INVALID_EMAIL';
  reason: string;
}

const SIMPLE_EMAIL_RE = /^[^\s@,;<>()[\]\\/"]+@[^\s@,;<>()[\]\\/"]+\.[^\s@,;<>()[\]\\/"]{2,}$/;

export function validateEmailAddress(raw: string | null | undefined): EmailValidationResult | InvalidEmailResult {
  const s = String(raw ?? '').trim();
  if (!s) {
    return {
      ok: false,
      code: 'MISSING_EMAIL',
      reason: 'A recipient email address is required before opening your email app.',
    };
  }
  if (/[\r\n]/.test(s)) {
    return {
      ok: false,
      code: 'INVALID_EMAIL',
      reason: 'Email address contains invalid line-break characters.',
    };
  }
  if (!SIMPLE_EMAIL_RE.test(s)) {
    return {
      ok: false,
      code: 'INVALID_EMAIL',
      reason: `"${s}" is not a valid email address.`,
    };
  }
  return { ok: true, email: s };
}

export function parseAndValidateCcList(
  rawCc: string | null | undefined
): { ok: true; emails: string[]; joined: string } | InvalidEmailResult {
  const s = String(rawCc ?? '').trim();
  if (!s) return { ok: true, emails: [], joined: '' };
  if (/[\r\n]/.test(s)) {
    return {
      ok: false,
      code: 'INVALID_EMAIL',
      reason: 'CC field contains invalid line-break characters.',
    };
  }
  const parts = s
    .split(/[,;]+/)
    .map(p => p.trim())
    .filter(Boolean);
  const validated: string[] = [];
  for (const part of parts) {
    const check = validateEmailAddress(part);
    if (!check.ok) {
      return { ok: false, code: 'INVALID_EMAIL', reason: `Invalid CC address: "${part}".` };
    }
    if (!validated.some(e => e.toLowerCase() === check.email.toLowerCase())) {
      validated.push(check.email);
    }
  }
  return { ok: true, emails: validated, joined: validated.join(',') };
}

export function detectDevicePlatform(userAgent?: string | null): DevicePlatform {
  const ua = String(
    userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  ).toLowerCase();
  if (!ua) return 'unknown';
  if (/iphone|ipad|ipod/.test(ua)) return 'ios';
  if (/android/.test(ua)) return 'android';
  if (/windows|macintosh|mac os x|linux|cros/.test(ua)) return 'desktop';
  return 'unknown';
}

export interface WhatsAppHandoffResult {
  ok: true;
  channel: 'whatsapp';
  scheme: 'wa.me';
  url: string;
  e164: string | null;
  requiresManualSend: true;
  privacyNotice: string;
}

export function buildWhatsAppHandoffUrl(
  rawPhone: string | null | undefined,
  message: string,
  options: { countryContext?: CountryPhoneContext | null; allowUnspecifiedRecipient?: boolean } = {}
): WhatsAppHandoffResult | InvalidPhoneResult {
  const res = buildWhatsAppConversationUrl(rawPhone, message, options);
  if (!res.ok) return res;
  return {
    ok: true,
    channel: 'whatsapp',
    scheme: 'wa.me',
    url: res.url,
    e164: res.e164,
    requiresManualSend: true,
    privacyNotice:
      'Opening WhatsApp leaves Prime ERP. Review the message and press Send inside WhatsApp. Prime ERP cannot read or confirm private WhatsApp messages.',
  };
}

export interface SmsSegmentInfo {
  encoding: 'gsm7' | 'unicode';
  chars: number;
  segmentLimit: number;
  segments: number;
  isLongMessage: boolean;
}

const GSM7_EXTENDED_RE = /^[\u000A\u000D\u0020-\u005A\u005B-\u005F\u0061-\u007A\u007E\u00A0\u00A1\u00A3-\u00A5\u00A7\u00BF\u00C4-\u00C6\u00C9\u00D1\u00D6\u00D8\u00DC\u00DF-\u00E0\u00E4-\u00E6\u00E8\u00E9\u00EC\u00F1\u00F2\u00F6\u00F8\u00F9\u00FC\u20AC]*$/;

export function estimateSmsSegments(message: string): SmsSegmentInfo {
  const text = String(message || '');
  const chars = text.length;
  const isGsm7 = GSM7_EXTENDED_RE.test(text);
  const singleLimit = isGsm7 ? 160 : 70;
  const multiLimit = isGsm7 ? 153 : 67;
  const segments = chars === 0 ? 1 : chars <= singleLimit ? 1 : Math.ceil(chars / multiLimit);
  return {
    encoding: isGsm7 ? 'gsm7' : 'unicode',
    chars,
    segmentLimit: segments > 1 ? multiLimit : singleLimit,
    segments,
    isLongMessage: segments > 1,
  };
}

export interface SmsHandoffResult {
  ok: true;
  channel: 'sms';
  scheme: 'sms:';
  url: string;
  e164: string;
  platform: DevicePlatform;
  desktopFallbackRecommended: boolean;
  segmentInfo: SmsSegmentInfo;
  longMessageWarning: string | null;
  requiresManualSend: true;
  privacyNotice: string;
}

/**
 * Build a safe `sms:` URI with E.164 recipient and RFC-compliant percent-encoding.
 * Uses `&body=` on iOS and `?body=` on Android/standard browsers.
 */
export function buildSmsHandoffUrl(
  rawPhone: string | null | undefined,
  message: string,
  options: { countryContext?: CountryPhoneContext | null; platform?: DevicePlatform } = {}
): SmsHandoffResult | InvalidPhoneResult {
  const normalized = normalizePhoneToInternational(rawPhone, options.countryContext);
  if (!normalized.ok) return normalized;

  const platform = options.platform || detectDevicePlatform();
  const body = String(message || '').trim();
  const encoded = encodeURIComponent(body);
  const sep = platform === 'ios' ? '&' : '?';
  const url = encoded ? `sms:${normalized.e164}${sep}body=${encoded}` : `sms:${normalized.e164}`;
  const segmentInfo = estimateSmsSegments(body);

  return {
    ok: true,
    channel: 'sms',
    scheme: 'sms:',
    url,
    e164: normalized.e164,
    platform,
    desktopFallbackRecommended: platform === 'desktop',
    segmentInfo,
    longMessageWarning: segmentInfo.isLongMessage
      ? `Long SMS (${segmentInfo.chars} chars, approx. ${segmentInfo.segments} ${segmentInfo.encoding.toUpperCase()} segments). Some devices or carriers may split or truncate long SMS drafts.`
      : null,
    requiresManualSend: true,
    privacyNotice:
      'Opening your SMS app leaves Prime ERP. Desktop browsers may not have an SMS handler installed — copy fallbacks are available below.',
  };
}

export interface EmailHandoffResult {
  ok: true;
  channel: 'email';
  scheme: 'mailto:';
  url: string;
  to: string;
  cc: string;
  subject: string;
  urlLength: number;
  urlTooLongWarning: string | null;
  attachmentNote: string;
  requiresManualSend: true;
  privacyNotice: string;
}

export const MAILTO_SAFE_MAX_LENGTH = 1800;

/**
 * Build a safe `mailto:` URI using `encodeURIComponent` (NOT URLSearchParams, which
 * turns spaces into `+` and breaks rendering in several desktop mail clients).
 * Never claims PDF attachments can be added automatically via `mailto:`.
 */
export function buildEmailHandoffUrl(params: {
  to: string | null | undefined;
  cc?: string | null;
  subject?: string | null;
  body: string;
  hasDocument?: boolean;
}): EmailHandoffResult | InvalidEmailResult {
  const toCheck = validateEmailAddress(params.to);
  if (!toCheck.ok) return toCheck;

  const ccCheck = parseAndValidateCcList(params.cc);
  if (!ccCheck.ok) return ccCheck;

  const cleanSubject = String(params.subject || '').replace(/[\r\n]+/g, ' ').trim();
  const cleanBody = String(params.body || '').trim();

  const qp: string[] = [];
  if (ccCheck.joined) qp.push(`cc=${encodeURIComponent(ccCheck.joined)}`);
  if (cleanSubject) qp.push(`subject=${encodeURIComponent(cleanSubject)}`);
  if (cleanBody) qp.push(`body=${encodeURIComponent(cleanBody)}`);

  const atIdx = toCheck.email.indexOf('@');
  const encodedTo =
    atIdx > 0
      ? `${encodeURIComponent(toCheck.email.slice(0, atIdx))}@${encodeURIComponent(toCheck.email.slice(atIdx + 1))}`
      : encodeURIComponent(toCheck.email);
  const url = `mailto:${encodedTo}${qp.length ? `?${qp.join('&')}` : ''}`;
  const tooLong = url.length > MAILTO_SAFE_MAX_LENGTH;

  return {
    ok: true,
    channel: 'email',
    scheme: 'mailto:',
    url,
    to: toCheck.email,
    cc: ccCheck.joined,
    subject: cleanSubject,
    urlLength: url.length,
    urlTooLongWarning: tooLong
      ? 'This email draft exceeds typical mailto: length limits (1,800 characters). Some email apps may truncate the body — use Copy Message below if needed.'
      : null,
    attachmentNote: params.hasDocument
      ? 'mailto: cannot attach PDFs automatically. Download the PDF below and attach it manually in your email app before pressing Send.'
      : 'If your email app does not open, use Copy Message and Copy Recipient below.',
    requiresManualSend: true,
    privacyNotice:
      'Opening your email app leaves Prime ERP. Review recipients, attach any downloaded PDF manually, and press Send in your email client.',
  };
}

export function maskEmailForAudit(email: string | null | undefined): string | null {
  const s = String(email || '').trim();
  if (!s) return null;
  const at = s.indexOf('@');
  if (at <= 0) return '***';
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  const maskedLocal = `${local[0] || '*'}***`;
  return `${maskedLocal}@${domain}`;
}

export function maskRecipientForAudit(
  channel: DeviceChannel | string,
  recipient: string | null | undefined
): string | null {
  if (channel === 'email' || String(recipient || '').includes('@')) {
    return maskEmailForAudit(recipient);
  }
  return maskPhoneForAudit(recipient);
}

export function formatMessageStatusLabel(status: string | null | undefined): string {
  switch (String(status || '').toLowerCase()) {
    case 'draft':
    case 'prepared':
      return 'Draft';
    case 'queued':
      return 'Queued';
    case 'sending':
      return 'Sending';
    case 'handed_off':
    case 'whatsapp_opened':
      return 'Handed Off';
    case 'user_confirmed_sent':
      return 'User Confirmed Sent';
    case 'unknown':
      return 'Unknown';
    case 'sent':
      return 'Submitted to Provider';
    case 'delivered':
      return 'Delivered';
    case 'read':
      return 'Read';
    case 'failed':
      return 'Failed';
    case 'undelivered':
      return 'Undelivered';
    case 'cancelled':
      return 'Cancelled';
    default:
      return String(status || 'Draft');
  }
}

export function formatDeliveryModeLabel(mode: string | null | undefined): string {
  switch (String(mode || '').toLowerCase()) {
    case 'device_assisted':
      return 'Device-Assisted';
    case 'provider':
      return 'Provider';
    case 'inbound_provider':
      return 'Inbound (Provider)';
    case 'manual_record':
      return 'Manual Record';
    default:
      return 'Legacy / Unspecified';
  }
}

export function isProviderEvidenceStatus(status: string | null | undefined): boolean {
  const s = String(status || '').toLowerCase();
  return s === 'delivered' || s === 'read' || s === 'undelivered';
}

export type FallbackCopyKind = 'message' | 'recipient' | 'handoff_url' | 'share_link';

/**
 * Builds a strictly non-PII audit detail description for fallback clipboard copies.
 * Never embeds message bodies, email addresses, phone numbers, or tokenized URLs.
 */
export function buildFallbackCopyDetail(kind: FallbackCopyKind, channel: DeviceChannel): string {
  switch (kind) {
    case 'message':
      return `Copied ${channel} message text fallback`;
    case 'recipient':
      return `Copied ${channel} recipient fallback`;
    case 'handoff_url':
      return `Copied ${channel} fallback handoff link`;
    case 'share_link':
      return `Copied ${channel} protected document link fallback`;
  }
}

export interface PerformFallbackCopyOptions {
  kind: FallbackCopyKind;
  channel: DeviceChannel;
  text: string;
  messageId?: number | null;
  platform?: DevicePlatform;
  writeClipboard: (text: string) => Promise<void>;
  recordEvent?: (
    messageId: number,
    payload: { action: 'fallback_copied'; detail: string; platform?: DevicePlatform }
  ) => Promise<unknown>;
}

export interface PerformFallbackCopyResult {
  ok: boolean;
  auditRecorded: boolean;
}

/**
 * Copies fallback content to the clipboard first, then emits at most ONE
 * PII-free `fallback_copied` event if and only if the copy succeeded and a
 * persisted communication message ID exists.
 */
export async function performFallbackCopy(
  options: PerformFallbackCopyOptions
): Promise<PerformFallbackCopyResult> {
  if (!options.text) {
    return { ok: false, auditRecorded: false };
  }
  try {
    await options.writeClipboard(options.text);
  } catch {
    return { ok: false, auditRecorded: false };
  }

  let auditRecorded = false;
  if (
    options.messageId != null &&
    Number.isFinite(Number(options.messageId)) &&
    Number(options.messageId) > 0 &&
    options.recordEvent
  ) {
    try {
      await options.recordEvent(Number(options.messageId), {
        action: 'fallback_copied',
        detail: buildFallbackCopyDetail(options.kind, options.channel),
        platform: options.platform,
      });
      auditRecorded = true;
    } catch {
      auditRecorded = false;
    }
  }

  return { ok: true, auditRecorded };
}

