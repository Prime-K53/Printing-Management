import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  prepareDelivery: vi.fn(),
  updateDeliveryState: vi.fn(),
  getDocumentPreview: vi.fn(),
}));

vi.mock('./whatsappApi', () => ({
  whatsappApi: {
    prepareDelivery: (...args: any[]) => mocks.prepareDelivery(...args),
    updateDeliveryState: (...args: any[]) => mocks.updateDeliveryState(...args),
    listDeliveries: vi.fn(),
    revokeShareLink: vi.fn(),
  },
}));

vi.mock('./documentsApi', () => ({
  documentsApi: {
    getDocumentPreview: (...args: any[]) => mocks.getDocumentPreview(...args),
  },
}));

import {
  confirmWhatsAppSent,
  deliverViaWhatsApp,
  markWhatsAppCancelled,
  resolveRecipientPhoneCandidate,
} from './whatsappDelivery';

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('shared whatsappDelivery service', () => {
  const originalShare = navigator.share;
  const originalCanShare = navigator.canShare;
  const originalOpen = window.open;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
    window.open = vi.fn(() => ({ closed: false } as unknown as Window));
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: originalShare });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: originalCanShare });
    window.open = originalOpen;
  });

  it('resolves phone numbers from customer/vendor directories with normalized numeric ids', () => {
    const res = resolveRecipientPhoneCandidate({
      customerId: '12',
      customers: [{ id: 12 as any, companyName: 'Banda Press', name: 'Banda Press', phone: '0999111222' } as any],
    });
    expect(res).toEqual({ phone: '0999111222', customerId: 12, vendorId: undefined });
  });

  it('uses native Web Share with PDF attachment when supported and stops at whatsapp_opened until user confirms', async () => {
    const shareSpy = vi.fn().mockResolvedValue(undefined);
    const canShareSpy = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareSpy });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: canShareSpy });

    const pdf = new File(['%PDF-1.4'], 'INV-001.pdf', { type: 'application/pdf' });
    mocks.prepareDelivery.mockResolvedValue({
      idempotentReplay: false,
      delivery: {
        id: 50,
        deliveryMode: 'native_pdf_share',
        state: 'prepared',
        recipientPhone: '+265999123456',
        shareUrl: null,
        shareVerificationHint: null,
        communicationMessageId: null,
      },
    });
    mocks.updateDeliveryState.mockImplementation(async (_id: number, body: any) => ({
      delivery: {
        id: 50,
        deliveryMode: 'native_pdf_share',
        state: body.state,
        recipientPhone: '+265999123456',
        shareUrl: null,
        shareVerificationHint: null,
        communicationMessageId: null,
      },
    }));

    const out = await deliverViaWhatsApp({
      sourceModule: 'unit_test_native',
      documentKind: 'invoice',
      documentId: 10,
      documentNumber: 'INV-001',
      recipientPhone: '0999123456',
      countryContext: { baseCurrency: 'MWK' },
      message: 'Please find invoice INV-001.',
      attachmentFile: pdf,
      allowSecureLinkFallback: true,
    });

    expect(out.ok).toBe(true);
    expect(out.state).toBe('whatsapp_opened');
    expect(out.deliveryMode).toBe('native_pdf_share');
    expect(shareSpy).toHaveBeenCalledWith(expect.objectContaining({ files: [pdf] }));
    expect(mocks.prepareDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientPhone: '+265999123456',
        deliveryMode: 'native_pdf_share',
        createShareLink: false,
      })
    );
    // Must not claim sent before explicit user confirmation
    expect(out.state).not.toBe('user_confirmed_sent');

    const confirmed = await confirmWhatsAppSent(out.delivery!);
    expect(confirmed.state).toBe('user_confirmed_sent');
  });

  it('records cancelled state cleanly when user aborts native share sheet', async () => {
    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn().mockRejectedValue(abortErr) });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: vi.fn().mockReturnValue(true) });

    const pdf = new File(['%PDF-1.4'], 'QT-001.pdf', { type: 'application/pdf' });
    mocks.prepareDelivery.mockResolvedValue({
      idempotentReplay: false,
      delivery: {
        id: 51,
        deliveryMode: 'native_pdf_share',
        state: 'prepared',
        recipientPhone: '+265999123456',
        communicationMessageId: null,
      },
    });
    mocks.updateDeliveryState.mockResolvedValue({
      delivery: { id: 51, state: 'cancelled', deliveryMode: 'native_pdf_share', recipientPhone: '+265999123456' },
    });

    const out = await deliverViaWhatsApp({
      sourceModule: 'unit_test_abort',
      documentKind: 'quote',
      documentId: 7,
      documentNumber: 'QT-001',
      recipientPhone: '0999123456',
      message: 'Quotation QT-001',
      attachmentFile: pdf,
      allowSecureLinkFallback: true,
    });

    expect(out.ok).toBe(false);
    expect(out.state).toBe('cancelled');
    expect(out.errorCode).toBe('SHARE_CANCELLED');
    expect(window.open).not.toHaveBeenCalled();
  });

  it('falls back to opening WhatsApp with a protected link when native attachment share is unsupported', async () => {
    mocks.prepareDelivery.mockResolvedValue({
      idempotentReplay: false,
      delivery: {
        id: 52,
        deliveryMode: 'secure_link_fallback',
        state: 'prepared',
        recipientPhone: '+265999123456',
        shareUrl: 'https://prime.test/api/whatsapp/shared/tok123',
        shareVerificationHint: 'Verify with access code 123456 or last 4 digits of recipient phone',
        communicationMessageId: null,
      },
    });
    mocks.updateDeliveryState.mockResolvedValue({
      delivery: {
        id: 52,
        deliveryMode: 'secure_link_fallback',
        state: 'whatsapp_opened',
        recipientPhone: '+265999123456',
        shareUrl: 'https://prime.test/api/whatsapp/shared/tok123',
      },
    });

    const out = await deliverViaWhatsApp({
      sourceModule: 'unit_test_fallback',
      documentKind: 'invoice',
      documentId: 9,
      documentNumber: 'INV-009',
      recipientPhone: '0999123456',
      message: 'Invoice INV-009 ready.',
      allowSecureLinkFallback: true,
    });

    expect(out.ok).toBe(true);
    expect(out.state).toBe('whatsapp_opened');
    expect(out.deliveryMode).toBe('secure_link_fallback');
    expect(out.shareUrl).toBe('https://prime.test/api/whatsapp/shared/tok123');
    expect(out.finalMessage).toContain('Protected document link: https://prime.test/api/whatsapp/shared/tok123');
    expect(window.open).toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\/wa\.me\/265999123456\?text=/),
      '_blank',
      'noopener,noreferrer'
    );
  });

  it('rejects missing or invalid recipient numbers before calling backend or opening WhatsApp', async () => {
    const missing = await deliverViaWhatsApp({
      sourceModule: 'unit_test_invalid',
      recipientPhone: '',
      message: 'Hello',
    });
    expect(missing.ok).toBe(false);
    expect(missing.state).toBe('failed');
    expect(missing.errorCode).toBe('MISSING_PHONE');
    expect(mocks.prepareDelivery).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();

    const invalid = await deliverViaWhatsApp({
      sourceModule: 'unit_test_invalid',
      recipientPhone: 'user@domain.com',
      message: 'Hello',
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.errorCode).toBe('INVALID_PHONE');
    expect(mocks.prepareDelivery).not.toHaveBeenCalled();
  });

  it('detects unavailable WhatsApp popup / handler and marks failed without claiming sent', async () => {
    window.open = vi.fn(() => null);
    mocks.prepareDelivery.mockResolvedValue({
      idempotentReplay: false,
      delivery: { id: 53, deliveryMode: 'message_only', state: 'prepared', recipientPhone: '+265999123456' },
    });
    mocks.updateDeliveryState.mockResolvedValue({
      delivery: { id: 53, deliveryMode: 'message_only', state: 'failed', recipientPhone: '+265999123456' },
    });

    const out = await deliverViaWhatsApp({
      sourceModule: 'unit_test_blocked',
      recipientPhone: '0999123456',
      message: 'Payment reminder',
    });

    expect(out.ok).toBe(false);
    expect(out.state).toBe('failed');
    expect(out.whatsappUnavailable).toBe(true);
    expect(out.errorCode).toBe('WHATSAPP_UNAVAILABLE');
    expect(out.whatsappUrl).toMatch(/^https:\/\/wa\.me\/265999123456/);
  });

  it('prevents duplicate sends from concurrent double-clicks with the same operation key', async () => {
    const d = deferred<any>();
    mocks.prepareDelivery.mockReturnValueOnce(d.promise);
    mocks.updateDeliveryState.mockResolvedValue({
      delivery: { id: 54, deliveryMode: 'message_only', state: 'whatsapp_opened', recipientPhone: '+265999123456' },
    });

    const p1 = deliverViaWhatsApp({
      sourceModule: 'dup_test',
      documentKind: 'quote',
      documentNumber: 'QT-007',
      recipientPhone: '0999123456',
      message: 'Hello',
    });
    const p2 = deliverViaWhatsApp({
      sourceModule: 'dup_test',
      documentKind: 'quote',
      documentNumber: 'QT-007',
      recipientPhone: '0999123456',
      message: 'Hello',
    });

    expect(mocks.prepareDelivery).toHaveBeenCalledTimes(1);
    d.resolve({
      idempotentReplay: false,
      delivery: { id: 54, deliveryMode: 'message_only', state: 'prepared', recipientPhone: '+265999123456' },
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(r2);
    expect(window.open).toHaveBeenCalledTimes(1);

    await markWhatsAppCancelled(r1.delivery!, 'User cancelled');
    expect(mocks.updateDeliveryState).toHaveBeenLastCalledWith(54, expect.objectContaining({ state: 'cancelled' }));
  });
});
