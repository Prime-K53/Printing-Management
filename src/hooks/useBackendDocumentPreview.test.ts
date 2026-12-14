import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useBackendDocumentPreview } from './useBackendDocumentPreview';

const mocks = vi.hoisted(() => ({
  openDocumentPreview: vi.fn(),
  triggerShortcutNotice: vi.fn(),
  getDocumentPreview: vi.fn(),
}));

vi.mock('../context/AccountingContext', () => ({
  useAccounting: () => ({
    openDocumentPreview: mocks.openDocumentPreview,
    triggerShortcutNotice: mocks.triggerShortcutNotice,
    companyProfile: { currency: 'ZMW' },
  }),
}));

vi.mock('../services/documentsApi', () => ({
  documentsApi: {
    getDocumentPreview: (...args: any[]) => mocks.getDocumentPreview(...args),
  },
}));

const deliveryNoteRaw = {
  kind: 'delivery_note',
  id: 42,
  documentNumber: 'DN-0042',
  title: 'DELIVERY NOTE / POD',
  status: 'delivered',
  documentDate: '2026-12-10',
  currencyCode: 'ZMW',
  company: { name: 'Prime Educational Press', currency: 'ZMW' },
  counterparty: { roleLabel: 'Deliver To', name: 'Lusaka Boys Secondary School' },
  lines: [{ description: 'Exercise Books', quantity: 60, rate: 0, amount: 0 }],
  totals: { subtotal: 0, taxAmount: 0, total: 0 },
  deliveryMeta: {
    driverName: 'Chanda Mwila',
    vehicleReg: 'BAF 1234',
    recipientName: 'Mr. Banda',
    proof: {
      recipientName: 'Mr. Banda',
      signatureDataUrl: 'data:image/png;base64,abc',
      gpsLatitude: -15.3875,
      gpsLongitude: 28.3228,
    },
  },
};

describe('useBackendDocumentPreview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetches the backend preview and opens the preview modal (Print POD path)', async () => {
    mocks.getDocumentPreview.mockResolvedValue(deliveryNoteRaw);
    const { result } = renderHook(() => useBackendDocumentPreview());

    let opened = false;
    await act(async () => {
      opened = await result.current('delivery_note', 42, 'Unable to load POD preview');
    });

    expect(opened).toBe(true);
    expect(mocks.getDocumentPreview).toHaveBeenCalledWith('delivery_note', 42);
    expect(mocks.openDocumentPreview).toHaveBeenCalledTimes(1);
    const model = mocks.openDocumentPreview.mock.calls[0][0];
    expect(model.kind).toBe('delivery_note');
    expect(model.backendId).toBe(42);
    expect(model.documentNumber).toBe('DN-0042');
    expect(model.deliveryMeta?.driverName).toBe('Chanda Mwila');
    expect(model.deliveryMeta?.proof?.signatureDataUrl).toContain('data:image/png;base64,');
    expect(mocks.triggerShortcutNotice).not.toHaveBeenCalled();
  });

  it('surfaces load failures via the shortcut notice and does not open the preview', async () => {
    mocks.getDocumentPreview.mockRejectedValue(new Error('Delivery note not found'));
    const { result } = renderHook(() => useBackendDocumentPreview());

    let opened = true;
    await act(async () => {
      opened = await result.current('delivery_note', 404, 'Unable to load POD preview');
    });

    expect(opened).toBe(false);
    expect(mocks.openDocumentPreview).not.toHaveBeenCalled();
    expect(mocks.triggerShortcutNotice).toHaveBeenCalledWith('Delivery note not found', 'error');
  });
});
