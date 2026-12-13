import { describe, it, expect } from 'vitest';
import {
  buildWhatsAppConversationUrl,
  formatDeliveryStateLabel,
  isTerminalDeliveryState,
  maskPhoneForAudit,
  normalizePhoneToInternational,
  resolveCountryCallingCode,
} from './whatsapp';

describe('shared WhatsApp phone normalization & URL construction', () => {
  it('resolves calling codes from explicit code, ISO country, business phone, timezone, locale, or currency', () => {
    expect(resolveCountryCallingCode({ callingCode: '+260' })).toBe('260');
    expect(resolveCountryCallingCode({ countryCode: 'ZA' })).toBe('27');
    expect(resolveCountryCallingCode({ whatsappBusinessNumber: '+254 712 000 111' })).toBe('254');
    expect(resolveCountryCallingCode({ timezone: 'Africa/Lusaka' })).toBe('260');
    expect(resolveCountryCallingCode({ locale: 'en-KE' })).toBe('254');
    expect(resolveCountryCallingCode({ baseCurrency: 'MWK' })).toBe('265');
    expect(resolveCountryCallingCode({})).toBe('265');
  });

  it('normalizes local national and trunk-zero numbers to strict E.164 using configured country context', () => {
    const mwLocalZero = normalizePhoneToInternational('0999 123 456', { baseCurrency: 'MWK' });
    expect(mwLocalZero).toEqual({
      ok: true,
      e164: '+265999123456',
      digits: '265999123456',
      countryCallingCode: '265',
      wasNormalizedFromLocal: true,
    });

    const mwBareSubscriber = normalizePhoneToInternational('999123456', { countryCode: 'MW' });
    expect(mwBareSubscriber.ok).toBe(true);
    if (mwBareSubscriber.ok) {
      expect(mwBareSubscriber.e164).toBe('+265999123456');
    }

    const trunkAfterPlus = normalizePhoneToInternational('+265 0999 123 456', { countryCode: 'MW' });
    expect(trunkAfterPlus.ok).toBe(true);
    if (trunkAfterPlus.ok) {
      expect(trunkAfterPlus.e164).toBe('+265999123456');
    }

    const zmDoubleZero = normalizePhoneToInternational('00260971234567', { baseCurrency: 'MWK' });
    expect(zmDoubleZero.ok).toBe(true);
    if (zmDoubleZero.ok) {
      expect(zmDoubleZero.e164).toBe('+260971234567');
      expect(zmDoubleZero.countryCallingCode).toBe('260');
    }

    const prefixed = normalizePhoneToInternational('whatsapp:+27 82 555 0101', { countryCode: 'ZA' });
    expect(prefixed.ok).toBe(true);
    if (prefixed.ok) {
      expect(prefixed.e164).toBe('+27825550101');
    }
  });

  it('rejects missing, email-shaped, alphabetic, and invalid short phone numbers', () => {
    expect(normalizePhoneToInternational('')).toMatchObject({ ok: false, code: 'MISSING_PHONE' });
    expect(normalizePhoneToInternational('   ')).toMatchObject({ ok: false, code: 'MISSING_PHONE' });
    expect(normalizePhoneToInternational('client@example.com')).toMatchObject({ ok: false, code: 'INVALID_PHONE' });
    expect(normalizePhoneToInternational('099abc123')).toMatchObject({ ok: false, code: 'INVALID_PHONE' });
    expect(normalizePhoneToInternational('0123')).toMatchObject({ ok: false, code: 'INVALID_PHONE' });
  });

  it('builds encoded wa.me conversation URLs and rejects invalid recipients unless allowUnspecifiedRecipient', () => {
    const res = buildWhatsAppConversationUrl('0999123456', 'Hello & Welcome!', { countryContext: { countryCode: 'MW' } });
    expect(res).toEqual({
      ok: true,
      url: 'https://wa.me/265999123456?text=Hello%20%26%20Welcome!',
      e164: '+265999123456',
    });

    const missing = buildWhatsAppConversationUrl('', 'Hello');
    expect(missing.ok).toBe(false);

    const broadcast = buildWhatsAppConversationUrl('', 'New Price List', { allowUnspecifiedRecipient: true });
    expect(broadcast).toEqual({
      ok: true,
      url: 'https://wa.me/?text=New%20Price%20List',
      e164: null,
    });
  });

  it('masks audit phone numbers and labels all delivery states distinctly', () => {
    expect(maskPhoneForAudit('+265999123456')).toBe('+265***456');
    expect(maskPhoneForAudit('')).toBeNull();
    expect(formatDeliveryStateLabel('prepared')).toBe('Prepared');
    expect(formatDeliveryStateLabel('whatsapp_opened')).toBe('WhatsApp opened');
    expect(formatDeliveryStateLabel('user_confirmed_sent')).toBe('Confirmed sent');
    expect(formatDeliveryStateLabel('failed')).toBe('Failed');
    expect(formatDeliveryStateLabel('cancelled')).toBe('Cancelled');
    expect(isTerminalDeliveryState('whatsapp_opened')).toBe(false);
    expect(isTerminalDeliveryState('user_confirmed_sent')).toBe(true);
    expect(isTerminalDeliveryState('cancelled')).toBe(true);
  });
});
