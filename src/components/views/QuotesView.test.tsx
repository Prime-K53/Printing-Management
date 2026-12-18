import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { OPEN_CUSTOMER_EVENT } from '../../services/recordNavigation';

/**
 * Quotations list + Quotation Details Workspace interaction tests.
 *
 * Covers: row click opens the workspace exactly once (double-click guarded),
 * Back preserves list filters/search, status-aware lifecycle actions per
 * status, permission gating (write actions + internal notes), customer link
 * navigation, record-scoped activity timeline, the revision editor entry
 * points, and the convert-to-invoice confirmation flow.
 */

const mocks = vi.hoisted(() => {
  const state = {
    perms: new Set<string>([
      'estimates:read',
      'estimates:write',
      'invoices:write',
      'audit:read',
      'attachments:read',
    ]),
    auditLogs: [] as any[],
  };
  return {
    state,
    quoteApi: {
      list: vi.fn(),
      get: vi.fn(),
      addVersion: vi.fn(),
      setStatus: vi.fn(),
      convert: vi.fn(),
      convertToSalesOrder: vi.fn(),
      delete: vi.fn(),
      resend: vi.fn(),
      renew: vi.fn(),
      duplicate: vi.fn(),
      updateCommercial: vi.fn(),
    },
    commercialApi: { listInventory: vi.fn() },
    documentsApi: { getDocumentPreview: vi.fn() },
    requestJson: vi.fn(),
    appDialogConfirm: vi.fn(),
    openQuotationPreview: vi.fn(),
    downloadQuotationPdf: vi.fn(),
    triggerShortcutNotice: vi.fn(),
    openPrimePreview: vi.fn(),
    setCurrentView: vi.fn(),
  };
});

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { name: 'Prime Printing Press', currency: 'K' },
    triggerShortcutNotice: mocks.triggerShortcutNotice,
    openPrimePreview: mocks.openPrimePreview,
    setCurrentView: mocks.setCurrentView,
    accounts: [],
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    activeCompany: { id: 1, name: 'Prime Printing Press', slug: 'prime', role: 'Administrator' },
    hasPermission: (perm: string) => mocks.state.perms.has(perm),
  }),
}));

vi.mock('../../services/quoteApi', () => ({
  quoteApi: mocks.quoteApi,
}));

vi.mock('../../services/documentsApi', () => ({
  documentsApi: mocks.documentsApi,
}));

vi.mock('../../services/commercialApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/commercialApi')>();
  return {
    ...actual,
    commercialApi: {
      ...actual.commercialApi,
      listInventory: (...args: any[]) => mocks.commercialApi.listInventory(...args),
    },
  };
});

vi.mock('../../services/http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/http')>();
  return {
    ...actual,
    requestJson: (...args: any[]) => mocks.requestJson(...args),
  };
});

vi.mock('../../design-system', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../design-system')>();
  return {
    ...actual,
    appDialog: {
      ...actual.appDialog,
      confirm: (...args: any[]) => mocks.appDialogConfirm(...args),
    },
  };
});

vi.mock('../modals/NewInvoiceModal', async () => {
  const React = await import('react');
  return {
    NewInvoiceModal: ({ open, quotePrefill }: any) =>
      !open
        ? null
        : React.createElement(
            'div',
            { 'data-testid': 'quote-create-modal' },
            React.createElement(
              'span',
              null,
              quotePrefill
                ? `prefill customer=${quotePrefill.customerId} title=${quotePrefill.title ?? ''} lines=${(quotePrefill.lines || []).map((l: any) => l.description).join('|')}`
                : 'blank-form'
            )
          ),
  };
});

// Stub the WhatsApp dispatch modal: "Confirm dispatch" runs the payload's
// onCustomSend (the quote status flip) exactly as Confirm Sent does.
vi.mock('../modals/SendDocumentModal', async () => {
  const React = await import('react');
  return {
    SendDocumentModal: ({ open, document: doc, onClose }: any) =>
      !open || !doc
        ? null
        : React.createElement(
            'div',
            null,
            React.createElement('span', null, `Send ${doc.documentType}`),
            React.createElement(
              'button',
              {
                type: 'button',
                onClick: async () => {
                  await doc.onCustomSend?.({ channel: 'whatsapp', recipient: '', subject: '', body: '' });
                  onClose();
                },
              },
              'Confirm dispatch'
            )
          ),
  };
});

vi.mock('./quotationDocument', () => ({
  openQuotationPreview: (...args: any[]) => mocks.openQuotationPreview(...args),
  downloadQuotationPdf: (...args: any[]) => mocks.downloadQuotationPdf(...args),
}));

import { QuotesView } from './QuotesView';

// ── Fixtures ──────────────────────────────────────────────────────────────

const FULL_PERMS = ['estimates:read', 'estimates:write', 'invoices:write', 'audit:read', 'attachments:read'];

const makeVersion = (over: Record<string, any> = {}) => ({
  id: 11,
  version_no: 1,
  lines: [{ description: 'A4 book block', quantity: '10', rate: '100', amount: '1000' }],
  subtotal: '1000',
  tax_rate: '16',
  tax_amount: '160',
  total: '1160',
  notes: null,
  created_at: '2026-06-01T09:00:00Z',
  created_by: 1,
  created_by_username: 'admin',
  ...over,
});

const makeQuote = (status: string, over: Record<string, any> = {}) => ({
  id: 7,
  quote_number: 'QT-0007',
  customer_id: 5,
  customer_name: 'Acme Print Co',
  title: 'Book block run',
  status,
  current_version: 1,
  total: '1160',
  tax_rate: '16',
  valid_until: '2099-12-31',
  created_at: '2026-06-01T09:00:00Z',
  updated_at: '2026-06-02T09:00:00Z',
  notes: 'Customer facing note',
  sales_order_id: null,
  invoice_id: null,
  invoice_number: null,
  payment_terms: '50% deposit',
  delivery_terms: '5 working days',
  internal_notes: 'INTERNAL-SECRET-XYZ',
  created_by: 'admin',
  decided_at: null,
  customer: {
    id: 5,
    name: 'Acme Print Co',
    contactName: 'Jane Banda',
    email: 'jane@acme.test',
    phone: '+265 99 000 0001',
    billingAddress: 'Plot 1, Lilongwe',
    terms: 'Net 30',
    creditLimit: '5000',
    balance: '1200',
    currency: 'K',
    code: 'C-001',
  },
  ...over,
});

const makeDetail = (status: string, over: Record<string, any> = {}) => ({
  quote: makeQuote(status, over),
  versions: [makeVersion()],
});

const makeListQuote = (over: Record<string, any> = {}) => ({
  id: 7,
  quote_number: 'QT-0007',
  customer_id: 5,
  customer_name: 'Acme Print Co',
  title: 'Book block run',
  status: 'draft',
  current_version: 1,
  total: '1160',
  valid_until: '2099-12-31',
  created_at: '2026-06-01T09:00:00Z',
  has_stock: false,
  has_custom_print: true,
  has_deposit: false,
  ...over,
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => {
    resolve = r;
  });
  return { promise, resolve };
}

function setPerms(...perms: string[]) {
  mocks.state.perms = new Set(perms);
}

function quoteRow(container: HTMLElement, id: number) {
  return container.querySelector(`[data-record-id="quote-${id}"]`);
}

async function findQuoteRow(container: HTMLElement, id: number) {
  return waitFor(() => {
    const row = quoteRow(container, id);
    if (!row) throw new Error(`quote row ${id} not found`);
    return row;
  });
}

/** Render the list, open a quotation row, and wait for the workspace. */
async function openWorkspace(id = 7) {
  const { container } = render(<QuotesView />);
  const row = await findQuoteRow(container, id);
  fireEvent.click(row);
  await screen.findByTestId('quote-details-workspace');
}

beforeEach(() => {
  mocks.state.perms = new Set(FULL_PERMS);
  mocks.state.auditLogs = [
    {
      id: 1,
      occurredAt: '2026-06-01T10:00:00Z',
      actorUsername: 'admin',
      action: 'quote.create',
      tableName: 'quotes',
      recordId: 7,
      newValues: {},
      sha256Hash: 'a'.repeat(64),
      source: 'ui',
    },
    {
      id: 2,
      occurredAt: '2026-06-02T10:00:00Z',
      actorUsername: 'admin',
      action: 'quote.status_change',
      tableName: 'quotes',
      recordId: 7,
      newValues: { status: 'sent' },
      sha256Hash: 'b'.repeat(64),
      source: 'ui',
    },
    {
      id: 3,
      occurredAt: '2026-06-03T10:00:00Z',
      actorUsername: 'admin',
      action: 'invoice.create',
      tableName: 'invoices',
      recordId: 7,
      newValues: {},
      sha256Hash: 'c'.repeat(64),
      source: 'ui',
    },
  ];
  mocks.quoteApi.list.mockImplementation(async () => [makeListQuote()]);
  mocks.quoteApi.get.mockImplementation(async () => makeDetail('draft'));
  mocks.quoteApi.convert.mockResolvedValue({
    quote: makeQuote('converted', { invoice_id: 9, invoice_number: 'INV-0009' }),
    invoice: { id: 9, invoiceNumber: 'INV-0009' },
  });
  mocks.quoteApi.setStatus.mockResolvedValue(makeDetail('sent'));
  mocks.quoteApi.resend.mockResolvedValue(makeDetail('sent'));
  mocks.quoteApi.convertToSalesOrder.mockResolvedValue({
    salesOrder: { id: 21, salesOrderNumber: 'SO-0021' },
  });
  // Backend preview payload for the converted invoice (INV-0009). The
  // workspace must map this through the preview model — spreading the raw
  // convert response (ApiInvoice `lines`) fails PDF validation.
  mocks.documentsApi.getDocumentPreview.mockResolvedValue({
    kind: 'invoice',
    id: 9,
    documentNumber: 'INV-0009',
    title: 'INVOICE',
    status: 'sent',
    documentDate: '2026-12-14',
    currencyCode: 'K',
    company: { name: 'Prime Printing Press', currency: 'K' },
    counterparty: { roleLabel: 'Bill To', name: 'Acme Print Co' },
    lines: [{ description: 'A4 book block', quantity: 10, rate: 100, amount: 1000 }],
    totals: { subtotal: 1000, taxAmount: 160, total: 1160 },
  });
  mocks.commercialApi.listInventory.mockResolvedValue([]);
  mocks.requestJson.mockImplementation(async () => ({ logs: mocks.state.auditLogs }));
  mocks.appDialogConfirm.mockResolvedValue(true);
  mocks.openQuotationPreview.mockResolvedValue(undefined);
  mocks.downloadQuotationPdf.mockResolvedValue('quotation-QT-0007.pdf');
});

// ── Navigation ────────────────────────────────────────────────────────────

describe('row navigation', () => {
  it('single click opens the workspace once; a double-click does not double-load', async () => {
    const d = deferred<any>();
    mocks.quoteApi.get.mockImplementation(() => d.promise);

    const { container } = render(<QuotesView />);
    const row = await findQuoteRow(container, 7);
    fireEvent.click(row);
    fireEvent.click(row); // second click of a double-click

    expect(await screen.findByText('Opening quotation...')).toBeInTheDocument();
    expect(mocks.quoteApi.get).toHaveBeenCalledTimes(1);

    d.resolve(makeDetail('draft'));
    await screen.findByTestId('quote-details-workspace');
    expect(mocks.quoteApi.get).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Opening quotation...')).not.toBeInTheDocument();
  });

  it('Back returns to the list with search and filters preserved', async () => {
    mocks.quoteApi.list.mockImplementation(async () => [
      makeListQuote(),
      makeListQuote({
        id: 8,
        quote_number: 'QT-0008',
        customer_name: 'Beta Traders',
        status: 'sent',
      }),
    ]);
    mocks.quoteApi.get.mockImplementation(async () =>
      makeDetail('sent', { id: 8, quote_number: 'QT-0008', customer_name: 'Beta Traders', customer_id: 6 })
    );

    const { container } = render(<QuotesView />);
    const search = await screen.findByPlaceholderText(/Search quote/);
    fireEvent.change(search, { target: { value: 'Beta' } });
    const statusSelect = screen.getByDisplayValue('All statuses');
    fireEvent.change(statusSelect, { target: { value: 'sent' } });

    expect(quoteRow(container, 8)).toBeInTheDocument();
    expect(quoteRow(container, 7)).toBeNull();

    fireEvent.click(quoteRow(container, 8)!);
    await screen.findByTestId('quote-details-workspace');

    fireEvent.click(screen.getByRole('button', { name: 'Back to quotations' }));

    expect(screen.getByPlaceholderText(/Search quote/)).toHaveValue('Beta');
    expect(screen.getByDisplayValue('Sent')).toBeInTheDocument();
    expect(quoteRow(container, 8)).toBeInTheDocument();
    expect(quoteRow(container, 7)).toBeNull();
  });
});

// ── Display ───────────────────────────────────────────────────────────────

describe('workspace display', () => {
  it('shows document header, customer, versioned items and the exact-money breakdown', async () => {
    await openWorkspace();

    expect(screen.getByRole('heading', { name: 'QT-0007' })).toBeInTheDocument();
    expect(screen.getByText(/Created 2026-06-01 by admin/)).toBeInTheDocument();
    expect(screen.getByText(/Last modified/)).toBeInTheDocument();
    // Customer appears both in the header link and the customer panel.
    expect(screen.getAllByRole('button', { name: /Acme Print Co/ }).length).toBeGreaterThan(0);

    // Items table + version pill.
    expect(screen.getByText('A4 book block')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View version 1' })).toBeInTheDocument();

    // Exact-money breakdown from the server snapshot.
    expect(screen.getByText('Subtotal')).toBeInTheDocument();
    expect(screen.getByText(/Tax \(16%\)/)).toBeInTheDocument();
    expect(screen.getByText('Grand total')).toBeInTheDocument();

    // Commercial + revision history + linked documents sections.
    expect(screen.getByText('50% deposit')).toBeInTheDocument();
    expect(screen.getByText('5 working days')).toBeInTheDocument();
    expect(screen.getByText('Revision history')).toBeInTheDocument();
    expect(screen.getByText(/Not yet converted/)).toBeInTheDocument();

    // Internal notes are shown to write-permitted users inside the workspace.
    expect(screen.getByText('INTERNAL-SECRET-XYZ')).toBeInTheDocument();
  });
});

// ── Status-aware actions ──────────────────────────────────────────────────

describe('status-aware actions', () => {
  const cases: Array<[string, string[], string[]]> = [
    [
      'draft',
      ['Send', 'Edit', 'Duplicate', 'Delete', 'Print', 'Download'],
      ['Accept', 'Decline', 'Resend', 'Convert to Invoice', 'Convert to Sales Order', 'Renew', 'View linked invoice', 'Open sales order'],
    ],
    [
      'sent',
      ['Accept', 'Decline', 'Resend', 'Convert to Invoice', 'Convert to Sales Order', 'Edit', 'Duplicate', 'Delete', 'Print', 'Download'],
      ['Send', 'Renew'],
    ],
    [
      'accepted',
      ['Convert to Invoice', 'Convert to Sales Order', 'Duplicate', 'Edit', 'Print', 'Download'],
      ['Delete', 'Send', 'Accept', 'Renew'],
    ],
    [
      'declined',
      ['Duplicate', 'Delete', 'Print', 'Download'],
      ['Edit', 'Send', 'Accept', 'Convert to Invoice'],
    ],
    [
      'expired',
      ['Renew', 'Duplicate', 'Delete', 'Print', 'Download'],
      ['Edit', 'Send', 'Convert to Invoice'],
    ],
    [
      'converted',
      ['View linked invoice', 'Duplicate', 'Print', 'Download'],
      ['Edit', 'Delete', 'Convert to Invoice', 'Renew'],
    ],
    [
      'converted_to_sales_order',
      ['Open sales order', 'Duplicate', 'Print', 'Download'],
      ['Edit', 'Delete', 'Convert to Invoice'],
    ],
  ];

  it.each(cases)('%s quotation exposes exactly its valid actions', async (status, present, absent) => {
    const over =
      status === 'converted'
        ? { invoice_id: 9, invoice_number: 'INV-0009' }
        : status === 'converted_to_sales_order'
          ? { sales_order_id: 12 }
          : {};
    mocks.quoteApi.get.mockImplementation(async () => makeDetail(status, over));

    await openWorkspace();

    for (const label of present) {
      expect(screen.getByRole('button', { name: label }), `expected "${label}" for ${status}`).toBeInTheDocument();
    }
    for (const label of absent) {
      expect(screen.queryByRole('button', { name: label }), `did not expect "${label}" for ${status}`).toBeNull();
    }
  });

  it('duplicating from the workspace opens the creation modal pre-filled and creates nothing yet', async () => {
    mocks.quoteApi.get.mockImplementation(async () => makeDetail('draft'));

    await openWorkspace();
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));

    expect(await screen.findByTestId('quote-create-modal')).toBeInTheDocument();
    expect(screen.getByText(/prefill customer=5 title=Book block run lines=A4 book block/)).toBeInTheDocument();
    expect(mocks.quoteApi.duplicate).not.toHaveBeenCalled();
  });

  it('duplicating from the list row menu opens the creation modal pre-filled', async () => {
    mocks.quoteApi.get.mockImplementation(async () => makeDetail('draft'));

    const { container } = render(<QuotesView />);
    await findQuoteRow(container, 7);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for QT-0007' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));

    expect(await screen.findByTestId('quote-create-modal')).toBeInTheDocument();
    expect(screen.getByText(/prefill customer=5 title=Book block run lines=A4 book block/)).toBeInTheDocument();
    expect(mocks.quoteApi.get).toHaveBeenCalledWith(7);
    expect(mocks.quoteApi.duplicate).not.toHaveBeenCalled();
  });
});

// ── Permissions ───────────────────────────────────────────────────────────

describe('permission gating', () => {
  it('hides write actions and internal notes from read-only roles', async () => {
    setPerms('estimates:read', 'audit:read', 'attachments:read');
    mocks.quoteApi.get.mockImplementation(async () => makeDetail('draft'));

    await openWorkspace();

    // Read-only: no lifecycle/edit/delete/commercial-edit affordances.
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit terms' })).toBeNull();

    // Internal notes never render for read-only callers.
    expect(screen.queryByText('INTERNAL-SECRET-XYZ')).toBeNull();

    // Reading and printing remain available.
    expect(screen.getByRole('button', { name: 'Print' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();
  });

  it('requires invoices:write before offering Convert to Invoice', async () => {
    setPerms('estimates:read', 'estimates:write', 'audit:read', 'attachments:read');
    mocks.quoteApi.get.mockImplementation(async () => makeDetail('accepted'));

    await openWorkspace();

    expect(screen.queryByRole('button', { name: 'Convert to Invoice' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Convert to Sales Order' })).toBeInTheDocument();
  });
});

// ── Cross-view links ──────────────────────────────────────────────────────

describe('cross-view navigation', () => {
  it('customer link dispatches the open-customer event and switches view', async () => {
    const seen: any[] = [];
    const onOpen = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(OPEN_CUSTOMER_EVENT, onOpen);
    try {
      await openWorkspace();
      const links = screen.getAllByRole('button', { name: /Acme Print Co/ });
      fireEvent.click(links[0]);
      expect(mocks.setCurrentView).toHaveBeenCalledWith('customers');
      await waitFor(() => expect(seen).toContainEqual({ customerId: 5 }));
    } finally {
      window.removeEventListener(OPEN_CUSTOMER_EVENT, onOpen);
    }
  });
});

// ── Activity timeline ─────────────────────────────────────────────────────

describe('activity timeline', () => {
  it('renders record-scoped audit entries only for this quotation', async () => {
    await openWorkspace();

    expect(await screen.findByText('Created')).toBeInTheDocument();
    expect(screen.getByText('Status changed to sent')).toBeInTheDocument();
    // Same record id, different table — must be filtered out.
    expect(screen.queryByText('invoice.create')).toBeNull();
    expect(screen.getAllByText('admin').length).toBeGreaterThan(0);
  });

  it('asks for audit permission instead of loading when audit:read is missing', async () => {
    setPerms('estimates:read', 'estimates:write', 'attachments:read');
    await openWorkspace();

    expect(
      await screen.findByText(/requires permission to read audit logs/i)
    ).toBeInTheDocument();
    expect(mocks.requestJson).not.toHaveBeenCalled();
  });
});

// ── Revision editor entry points ──────────────────────────────────────────

describe('revision editor', () => {
  it('header Edit opens the revision form', async () => {
    await openWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByText('New revision')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Revision' })).toBeInTheDocument();
  });

  it('the row ⋯ menu Edit action opens the workspace straight into the editor', async () => {
    const { container } = render(<QuotesView />);
    await findQuoteRow(container, 7);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for QT-0007' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit quotation' }));

    await screen.findByTestId('quote-details-workspace');
    expect(screen.getByText('New revision')).toBeInTheDocument();
    expect(mocks.quoteApi.get).toHaveBeenCalledTimes(1);
  });
});

// ── Conversion confirmation ───────────────────────────────────────────────

describe('convert to invoice', () => {
  it('confirms, converts once, and surfaces the linked invoice', async () => {
    mocks.quoteApi.get.mockImplementation(async () => makeDetail('accepted'));
    await openWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Convert to Invoice' }));

    await waitFor(() => expect(mocks.quoteApi.convert).toHaveBeenCalledTimes(1));
    expect(mocks.quoteApi.convert).toHaveBeenCalledWith(7);
    expect(mocks.appDialogConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Convert to invoice' })
    );
    expect(mocks.documentsApi.getDocumentPreview).toHaveBeenCalledWith('invoice', 9);
    await waitFor(() => expect(mocks.openPrimePreview).toHaveBeenCalledWith(
      'INVOICE',
      expect.objectContaining({
        items: expect.arrayContaining([expect.objectContaining({ desc: 'A4 book block', qty: 10, price: 100 })]),
      }),
      expect.stringContaining('INV-0009')
    ));
    expect(mocks.triggerShortcutNotice).toHaveBeenCalled();
  });

  it('does not convert when the confirmation is dismissed', async () => {
    mocks.quoteApi.get.mockImplementation(async () => makeDetail('accepted'));
    mocks.appDialogConfirm.mockResolvedValue(false);
    await openWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Convert to Invoice' }));
    await waitFor(() => expect(mocks.appDialogConfirm).toHaveBeenCalled());

    expect(mocks.quoteApi.convert).not.toHaveBeenCalled();
    expect(mocks.openPrimePreview).not.toHaveBeenCalled();
  });

  it('marks a sent (not yet accepted) quotation accepted before converting to invoice', async () => {
    mocks.quoteApi.get.mockImplementation(async () => makeDetail('sent'));
    mocks.quoteApi.setStatus.mockResolvedValue(makeDetail('accepted'));
    await openWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Convert to Invoice' }));

    await waitFor(() => expect(mocks.quoteApi.convert).toHaveBeenCalledWith(7));
    expect(mocks.quoteApi.setStatus).toHaveBeenCalledWith(7, 'accepted');
    const acceptOrder = mocks.quoteApi.setStatus.mock.invocationCallOrder[0];
    const convertOrder = mocks.quoteApi.convert.mock.invocationCallOrder[0];
    expect(acceptOrder).toBeLessThan(convertOrder);
  });
});

// ── List-level Send → Resend lifecycle ──────────────────────────────────────

describe('list send/resend actions', () => {
  it('draft row offers Send; after dispatch the status is sent and the action reads Resend', async () => {
    let listCalls = 0;
    mocks.quoteApi.list.mockImplementation(async () => {
      listCalls += 1;
      return [makeListQuote({ status: listCalls > 1 ? 'sent' : 'draft' })];
    });

    const { container } = render(<QuotesView />);
    await findQuoteRow(container, 7);

    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resend' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Convert to Invoice' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Convert to SO' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm dispatch' }));

    await waitFor(() => expect(mocks.quoteApi.setStatus).toHaveBeenCalledWith(7, 'sent'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Resend' })).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    // Once sent, both conversions become available directly from the list row.
    expect(screen.getByRole('button', { name: 'Convert to Invoice' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Convert to SO' })).toBeInTheDocument();
  });

  it('sent row menu offers Resend, Accept and both conversions; draft conversion stays hidden', async () => {
    mocks.quoteApi.list.mockImplementation(async () => [
      makeListQuote({ status: 'sent' }),
    ]);

    const { container } = render(<QuotesView />);
    await findQuoteRow(container, 7);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for QT-0007' }));

    expect(await screen.findByRole('menuitem', { name: 'Resend quotation' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Accept quotation' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Convert to Invoice' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Convert to Sales Order' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Send quotation' })).toBeNull();
  });
});

describe('Transport Reserve estimate visibility in quotation workspace', () => {
  it('shows estimated contribution for users with transport_reserve:read and hides it for users without permission', async () => {
    const estimate = {
      reservePercentage: 5,
      baseCurrency: 'MWK',
      subtotalExclTax: 1000,
      subtotalExclTaxBase: 1000,
      exchangeRate: 1,
      estimatedContribution: 50,
    };

    setPerms(...FULL_PERMS, 'transport_reserve:read');
    mocks.quoteApi.get.mockImplementation(async () => ({
      ...makeDetail('draft'),
      transportReserveEstimate: estimate,
      versionEstimates: { 1: estimate },
    }));

    const { unmount } = render(<QuotesView />);
    const row1 = await findQuoteRow(document.body, 7);
    fireEvent.click(row1);
    await screen.findByTestId('quote-details-workspace');
    expect(screen.getByTestId('quote-workspace-transport-reserve-estimate')).toBeInTheDocument();
    expect(screen.getByText('Logistics (5%)')).toBeInTheDocument();
    expect(screen.queryByText(/Internal ERP estimate only/i)).toBeNull();
    unmount();

    // Without transport_reserve:read, estimate card must never appear
    setPerms(...FULL_PERMS);
    mocks.quoteApi.get.mockImplementation(async () => makeDetail('draft'));
    render(<QuotesView />);
    const row2 = await findQuoteRow(document.body, 7);
    fireEvent.click(row2);
    await screen.findByTestId('quote-details-workspace');
    expect(screen.queryByTestId('quote-workspace-transport-reserve-estimate')).toBeNull();
  });
});

