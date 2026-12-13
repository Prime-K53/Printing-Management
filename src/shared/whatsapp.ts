/**
 * Shared WhatsApp normalization, international phone validation, URL building,
 * and honest delivery-state semantics used across frontend and backend.
 */

export type WhatsAppDeliveryState =
  | 'prepared'
  | 'whatsapp_opened'
  | 'user_confirmed_sent'
  | 'failed'
  | 'cancelled';

export type WhatsAppDeliveryMode =
  | 'message_only'
  | 'native_pdf_share'
  | 'secure_link_fallback';

export interface CountryPhoneContext {
  countryCode?: string | null; // e.g. 'MW', 'ZM', 'ZA'
  callingCode?: string | null; // e.g. '265', '+265'
  locale?: string | null;
  timezone?: string | null;
  baseCurrency?: string | null;
  companyPhone?: string | null;
  whatsappBusinessNumber?: string | null;
}

export interface NormalizedPhoneResult {
  ok: true;
  e164: string; // e.g. '+265999123456'
  digits: string; // e.g. '265999123456'
  countryCallingCode: string; // e.g. '265'
  wasNormalizedFromLocal: boolean;
}

export interface InvalidPhoneResult {
  ok: false;
  code: 'MISSING_PHONE' | 'INVALID_PHONE';
  reason: string;
}

export type PhoneNormalizationOutcome = NormalizedPhoneResult | InvalidPhoneResult;

const COUNTRY_TO_CALLING_CODE: Record<string, string> = {
  MW: '265',
  ZM: '260',
  ZW: '263',
  ZA: '27',
  TZ: '255',
  KE: '254',
  UG: '256',
  RW: '250',
  MZ: '258',
  BW: '267',
  NA: '264',
  NG: '234',
  GH: '233',
  GB: '44',
  US: '1',
  CA: '1',
  IN: '91',
  AE: '971',
};

const CURRENCY_TO_CALLING_CODE: Record<string, string> = {
  MWK: '265',
  ZMW: '260',
  ZWG: '263',
  ZWL: '263',
  ZAR: '27',
  TZS: '255',
  KES: '254',
  UGX: '256',
  RWF: '250',
  MZN: '258',
  BWP: '267',
  NAD: '264',
  NGN: '234',
  GHS: '233',
  GBP: '44',
};

const TIMEZONE_TO_CALLING_CODE: Record<string, string> = {
  'Africa/Blantyre': '265',
  'Africa/Lusaka': '260',
  'Africa/Harare': '263',
  'Africa/Johannesburg': '27',
  'Africa/Dar_es_Salaam': '255',
  'Africa/Nairobi': '254',
  'Africa/Kampala': '256',
  'Africa/Kigali': '250',
  'Africa/Maputo': '258',
  'Africa/Gaborone': '267',
  'Africa/Windhoek': '264',
  'Africa/Lagos': '234',
  'Africa/Accra': '233',
  'Europe/London': '44',
};

const KNOWN_CALLING_CODES = Array.from(
  new Set(Object.values(COUNTRY_TO_CALLING_CODE))
).sort((a, b) => b.length - a.length);

function extractExplicitCallingCode(phone?: string | null): string | null {
  if (!phone) return null;
  const trimmed = String(phone).trim();
  if (!trimmed.startsWith('+') && !trimmed.startsWith('00')) return null;
  const digits = trimmed.replace(/^(\+|00)/, '').replace(/[^\d]/g, '');
  if (!digits) return null;
  for (const cc of KNOWN_CALLING_CODES) {
    if (digits.startsWith(cc) && digits.length >= cc.length + 7) {
      return cc;
    }
  }
  return null;
}

/**
 * Resolve the configured country calling code (without '+') using explicit
 * calling/country settings first, then WhatsApp business number / company phone,
 * timezone, locale, currency, and finally defaulting to Malawi (+265).
 */
export function resolveCountryCallingCode(ctx?: CountryPhoneContext | null): string {
  if (ctx?.callingCode) {
    const cleaned = String(ctx.callingCode).replace(/[^\d]/g, '');
    if (cleaned.length >= 1 && cleaned.length <= 4) return cleaned;
  }

  if (ctx?.countryCode) {
    const iso = String(ctx.countryCode).trim().toUpperCase();
    if (COUNTRY_TO_CALLING_CODE[iso]) return COUNTRY_TO_CALLING_CODE[iso];
  }

  const fromWaBiz = extractExplicitCallingCode(ctx?.whatsappBusinessNumber);
  if (fromWaBiz) return fromWaBiz;

  const fromCompanyPhone = extractExplicitCallingCode(ctx?.companyPhone);
  if (fromCompanyPhone) return fromCompanyPhone;

  if (ctx?.timezone) {
    const tz = String(ctx.timezone).trim();
    if (TIMEZONE_TO_CALLING_CODE[tz]) return TIMEZONE_TO_CALLING_CODE[tz];
  }

  if (ctx?.locale) {
    const loc = String(ctx.locale).trim();
    const regionMatch = loc.match(/[-_]([A-Za-z]{2})\b/);
    if (regionMatch) {
      const region = regionMatch[1].toUpperCase();
      if (COUNTRY_TO_CALLING_CODE[region]) return COUNTRY_TO_CALLING_CODE[region];
    }
  }

  if (ctx?.baseCurrency) {
    const cur = String(ctx.baseCurrency).trim().toUpperCase();
    if (CURRENCY_TO_CALLING_CODE[cur]) return CURRENCY_TO_CALLING_CODE[cur];
  }

  // Prime Printing default country context: Malawi (+265)
  return '265';
}

/**
 * Normalize and validate a recipient phone number to strict international E.164 format.
 * Does NOT silently accept emails, letters, or ambiguous short numbers.
 */
export function normalizePhoneToInternational(
  rawPhone: string | null | undefined,
  ctx?: CountryPhoneContext | null
): PhoneNormalizationOutcome {
  const raw = String(rawPhone ?? '').trim();
  if (!raw) {
    return {
      ok: false,
      code: 'MISSING_PHONE',
      reason: 'A recipient phone number is required before opening WhatsApp.',
    };
  }

  // Strip optional Twilio `whatsapp:` prefix
  const unwrapped = raw.replace(/^whatsapp:/i, '').trim();
  if (!unwrapped) {
    return {
      ok: false,
      code: 'MISSING_PHONE',
      reason: 'A recipient phone number is required before opening WhatsApp.',
    };
  }

  if (unwrapped.includes('@') || /[a-zA-Z]/.test(unwrapped)) {
    return {
      ok: false,
      code: 'INVALID_PHONE',
      reason: 'Enter a valid WhatsApp phone number (e.g. +265 999 123 456), not an email or text.',
    };
  }

  // Reject characters outside standard phone punctuation
  if (/[^0-9+\s().\-/]/.test(unwrapped)) {
    return {
      ok: false,
      code: 'INVALID_PHONE',
      reason: 'Phone number contains unsupported characters.',
    };
  }

  const defaultCc = resolveCountryCallingCode(ctx);
  let digits = '';
  let wasNormalizedFromLocal = false;

  if (unwrapped.startsWith('+')) {
    digits = unwrapped.slice(1).replace(/[^\d]/g, '');
    // Handle common mistake like `+265 0999123456` -> strip trunk `0` right after defaultCc/known cc
    for (const cc of [defaultCc, ...KNOWN_CALLING_CODES]) {
      if (digits.startsWith(`${cc}0`) && digits.length >= cc.length + 8) {
        digits = `${cc}${digits.slice(cc.length + 1)}`;
        wasNormalizedFromLocal = true;
        break;
      }
    }
  } else if (unwrapped.startsWith('00')) {
    digits = unwrapped.slice(2).replace(/[^\d]/g, '');
    wasNormalizedFromLocal = true;
  } else {
    const rawDigits = unwrapped.replace(/[^\d]/g, '');
    if (!rawDigits) {
      return {
        ok: false,
        code: 'MISSING_PHONE',
        reason: 'A recipient phone number is required before opening WhatsApp.',
      };
    }

    if (rawDigits.startsWith('0')) {
      // National trunk prefix (e.g. 0999123456 -> +265999123456)
      const national = rawDigits.replace(/^0+/, '');
      if (national.length < 6) {
        return {
          ok: false,
          code: 'INVALID_PHONE',
          reason: 'Recipient phone number is too short after removing leading 0.',
        };
      }
      digits = `${defaultCc}${national}`;
      wasNormalizedFromLocal = true;
    } else if (
      rawDigits.startsWith(defaultCc) &&
      rawDigits.length >= defaultCc.length + 7 &&
      rawDigits.length <= 15
    ) {
      digits = rawDigits;
      wasNormalizedFromLocal = true;
    } else if (rawDigits.length >= 7 && rawDigits.length <= 10) {
      // Local subscriber number without leading zero (e.g. 999123456)
      digits = `${defaultCc}${rawDigits}`;
      wasNormalizedFromLocal = true;
    } else {
      // Check if it already begins with another known international calling code
      const matchedCc = KNOWN_CALLING_CODES.find(
        cc => rawDigits.startsWith(cc) && rawDigits.length >= cc.length + 7 && rawDigits.length <= 15
      );
      if (matchedCc) {
        digits = rawDigits;
        wasNormalizedFromLocal = true;
      } else {
        digits = rawDigits;
      }
    }
  }

  if (!/^[1-9]\d{6,14}$/.test(digits)) {
    return {
      ok: false,
      code: 'INVALID_PHONE',
      reason: `Phone number "${raw}" is not a valid international WhatsApp number (expected 7–15 digits with country code, e.g. +${defaultCc} 999 123 456).`,
    };
  }

  const matchedCallingCode =
    (digits.startsWith(defaultCc) ? defaultCc : KNOWN_CALLING_CODES.find(cc => digits.startsWith(cc))) ||
    defaultCc;

  return {
    ok: true,
    e164: `+${digits}`,
    digits,
    countryCallingCode: matchedCallingCode,
    wasNormalizedFromLocal,
  };
}

/**
 * Build a safe `https://wa.me/...` URL. For recipient-directed deliveries, an E.164
 * phone number is required unless `allowUnspecifiedRecipient` is explicitly true
 * (e.g., Price Card broadcast or Referral share).
 */
export function buildWhatsAppConversationUrl(
  rawPhone: string | null | undefined,
  message: string,
  options: {
    countryContext?: CountryPhoneContext | null;
    allowUnspecifiedRecipient?: boolean;
  } = {}
): { ok: true; url: string; e164: string | null } | InvalidPhoneResult {
  const encodedText = encodeURIComponent(String(message || ''));
  const raw = String(rawPhone ?? '').trim();

  if (!raw && options.allowUnspecifiedRecipient) {
    return {
      ok: true,
      url: encodedText ? `https://wa.me/?text=${encodedText}` : 'https://wa.me/',
      e164: null,
    };
  }

  const normalized = normalizePhoneToInternational(rawPhone, options.countryContext);
  if (!normalized.ok) {
    if (options.allowUnspecifiedRecipient && normalized.code === 'MISSING_PHONE') {
      return {
        ok: true,
        url: encodedText ? `https://wa.me/?text=${encodedText}` : 'https://wa.me/',
        e164: null,
      };
    }
    return normalized;
  }

  const query = encodedText ? `?text=${encodedText}` : '';
  return {
    ok: true,
    url: `https://wa.me/${normalized.digits}${query}`,
    e164: normalized.e164,
  };
}

/**
 * Mask a phone number for safe audit logs without exposing unnecessary PII.
 */
export function maskPhoneForAudit(phone: string | null | undefined): string | null {
  const s = String(phone || '').trim();
  if (!s) return null;
  if (s.length <= 6) return '***';
  return `${s.slice(0, 4)}***${s.slice(-3)}`;
}

export function isTerminalDeliveryState(state: WhatsAppDeliveryState): boolean {
  return state === 'user_confirmed_sent' || state === 'failed' || state === 'cancelled';
}

export function formatDeliveryStateLabel(state: WhatsAppDeliveryState): string {
  switch (state) {
    case 'prepared':
      return 'Prepared';
    case 'whatsapp_opened':
      return 'WhatsApp opened';
    case 'user_confirmed_sent':
      return 'Confirmed sent';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
  }
}
