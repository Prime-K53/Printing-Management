import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  prepareDelivery: vi.fn(),
  updateDeliveryState: vi.fn(),
  triggerShortcutNotice: vi.fn(),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { name: 'Prime Printing Press', currency: 'MWK', phone: '+265991000001' },
    customers: [{ id: 5, companyName: 'Acme Print Co', name: 'Acme Print Co', phone: '0999123456' }],
    vendors: [],
    triggerShortcutNotice: mocks.triggerShortcutNotice,
  }),
}));

vi.mock('../../services/whatsappApi', () => ({
  whatsappApi: {
    prepareDelivery: (...args: any[]) => mocks.prepareDelivery(...args),
    updateDeliveryState: (...args: any[]) => mocks.updateDeliveryState(...args),
    listDeliveries: vi.fn(),
    revokeShareLink: vi.fn(),
  },
}));

vi.mock('../../services/documentsApi', () => ({
  documentsApi: {
    getDocumentPreview: vi.fn(),
  },
}));

import { SendDocumentModal } from './SendDocumentModal';

describe('SendDocumentModal universal WhatsApp workflow', () => {
  const originalOpen = window.open;
  const originalShare = navigator.share;
  const originalCanShare = navigator.canShare;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
    window.open = vi.fn(() => ({ closed: false } as unknown as Window));
  });

  afterEach(() => {
    window.open = originalOpen;
    Object.defineProperty(navigator, 'share', { configurable: true, value: originalShare });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: originalCanShare });
  });

  it('preserves existing Send labels, normalizes customer phone, and requires explicit Confirm Sent before triggering onCustomSend', async () => {
    const onCustomSend = vi.fn().mockResolvedValue(undefined);
    const onSent = vi.fn();
    const onClose = vi.fn();

    mocks.prepareDelivery.mockResolvedValue({
      idempotentReplay: false,
      delivery: {
        id: 88,
        deliveryMode: 'secure_link_fallback',
        state: 'prepared',
        recipientPhone: '+265999123456',
        shareUrl: 'https://prime.test/api/whatsapp/shared/securetok',
        shareVerificationHint: 'Verify with access code 654321 or last 4 digits of recipient phone',
        communicationMessageId: null,
      },
    });
    mocks.updateDeliveryState.mockImplementation(async (_id: number, body: any) => ({
      delivery: {
        id: 88,
        deliveryMode: 'secure_link_fallback',
        state: body.state,
        recipientPhone: '+265999123456',
        shareUrl: 'https://prime.test/api/whatsapp/shared/securetok',
        communicationMessageId: null,
      },
    }));

    render(
      <SendDocumentModal
        open
        onClose={onClose}
        onSent={onSent}
        document={{
          documentType: 'Quotation',
          documentNumber: 'QT-0007',
          documentKind: 'quote',
          documentId: 7,
          customerId: 5,
          recipientName: 'Acme Print Co',
          onCustomSend,
        }}
      />
    );

    // Preserved user-facing labels (must not be renamed to "WhatsApp")
    expect(screen.getByRole('heading', { name: 'Send Quotation' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    // Auto-resolved & normalized customer phone
    expect(screen.getByDisplayValue('0999123456')).toBeInTheDocument();
    expect(screen.getAllByText('+265999123456', { exact: false }).length).toBeGreaterThanOrEqual(1);

    // Message stays editable before sending
    const msgInput = screen.getByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(msgInput, { target: { value: `${msgInput.value}\nPlease confirm artwork today.` } });

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(window.open).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/Conversation opened/i)).toBeInTheDocument();

    // Opening WhatsApp MUST NOT prematurely run onCustomSend or mark sent
    expect(onCustomSend).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();

    // Explicit user confirmation advances to user_confirmed_sent and invokes callbacks
    const confirmButtons = screen.getAllByRole('button', { name: 'Confirm Sent' });
    fireEvent.click(confirmButtons[0]);
    await waitFor(() => expect(onCustomSend).toHaveBeenCalledTimes(1));
    expect(onSent).toHaveBeenCalledWith('whatsapp', '+265999123456');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('blocks invalid recipient numbers with clear validation and supports Cancel without claiming sent', async () => {
    const onCustomSend = vi.fn();
    const onClose = vi.fn();

    render(
      <SendDocumentModal
        open
        onClose={onClose}
        document={{
          documentType: 'Invoice',
          documentNumber: 'INV-0022',
          documentKind: 'invoice',
          documentId: 22,
          recipientPhone: 'billing@acme.test',
          onCustomSend,
        }}
      />
    );

    expect(screen.getByRole('heading', { name: 'Send Invoice' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/valid WhatsApp phone number/i);
    expect(mocks.prepareDelivery).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
    expect(onCustomSend).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('preserves deliveryState and Confirm Sent when parent re-renders with a new inline document object', async () => {
    const onCustomSend = vi.fn().mockResolvedValue(undefined);
    const onSent = vi.fn();
    const onClose = vi.fn();

    mocks.prepareDelivery.mockResolvedValue({
      idempotentReplay: false,
      delivery: {
        id: 91,
        deliveryMode: 'secure_link_fallback',
        state: 'prepared',
        recipientPhone: '+265999123456',
        shareUrl: 'https://prime.test/api/whatsapp/shared/tok91',
        communicationMessageId: null,
      },
    });
    mocks.updateDeliveryState.mockImplementation(async (_id: number, body: any) => ({
      delivery: {
        id: 91,
        deliveryMode: 'secure_link_fallback',
        state: body.state,
        recipientPhone: '+265999123456',
        shareUrl: 'https://prime.test/api/whatsapp/shared/tok91',
        communicationMessageId: null,
      },
    }));

    const { rerender } = render(
      <SendDocumentModal
        open
        onClose={onClose}
        onSent={onSent}
        document={{
          sourceModule: 'quote_list',
          documentType: 'Quotation',
          documentNumber: 'QT-0009',
          documentKind: 'quote',
          documentId: 9,
          customerId: 5,
          recipientName: 'Acme Print Co',
          onCustomSend,
        }}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Confirm Sent' }).length).toBeGreaterThanOrEqual(1));

    // Parent re-renders with a fresh inline object reference (e.g. after triggerShortcutNotice updates context)
    rerender(
      <SendDocumentModal
        open
        onClose={onClose}
        onSent={onSent}
        document={{
          sourceModule: 'quote_list',
          documentType: 'Quotation',
          documentNumber: 'QT-0009',
          documentKind: 'quote',
          documentId: 9,
          customerId: 5,
          recipientName: 'Acme Print Co',
          onCustomSend,
        }}
      />
    );

    const confirmButtons = screen.getAllByRole('button', { name: 'Confirm Sent' });
    fireEvent.click(confirmButtons[0]);
    await waitFor(() => expect(onCustomSend).toHaveBeenCalledTimes(1));
    expect(onSent).toHaveBeenCalledWith('whatsapp', '+265999123456');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('offers Confirm Sent in fallback alert when popup window is blocked', async () => {
    window.open = vi.fn(() => null);
    const onCustomSend = vi.fn().mockResolvedValue(undefined);
    const onSent = vi.fn();
    const onClose = vi.fn();

    mocks.prepareDelivery.mockResolvedValue({
      idempotentReplay: false,
      delivery: {
        id: 92,
        deliveryMode: 'secure_link_fallback',
        state: 'prepared',
        recipientPhone: '+265999123456',
        shareUrl: 'https://prime.test/api/whatsapp/shared/tok92',
        communicationMessageId: null,
      },
    });
    mocks.updateDeliveryState.mockImplementation(async (_id: number, body: any) => ({
      delivery: {
        id: 92,
        deliveryMode: 'secure_link_fallback',
        state: body.state,
        recipientPhone: '+265999123456',
        shareUrl: 'https://prime.test/api/whatsapp/shared/tok92',
        communicationMessageId: null,
      },
    }));

    render(
      <SendDocumentModal
        open
        onClose={onClose}
        onSent={onSent}
        document={{
          sourceModule: 'quote_list',
          documentType: 'Quotation',
          documentNumber: 'QT-0010',
          documentKind: 'quote',
          documentId: 10,
          customerId: 5,
          recipientName: 'Acme Print Co',
          onCustomSend,
        }}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const confirmBtn = await screen.findByRole('button', { name: 'Confirm Sent' });
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(onCustomSend).toHaveBeenCalledTimes(1));
    expect(onSent).toHaveBeenCalledWith('whatsapp', '+265999123456');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
