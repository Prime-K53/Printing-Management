import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { currency: 'MWK' },
    refreshFinancialData: vi.fn(),
    triggerShortcutNotice: vi.fn(),
  }),
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    getSalesOrderWorkspace: vi.fn(),
    completeAndInvoiceSalesOrder: vi.fn(),
  },
}));

import { SalesOrderCompleteInvoiceModal } from './SalesOrderCompleteInvoiceModal';
import { commercialApi } from '../../services/commercialApi';

const baseWorkspace = (over: Record<string, unknown> = {}) => ({
  salesOrder: {
    id: 7,
    salesOrderNumber: 'SO-1007',
    status: 'confirmed',
    currencyCode: 'MWK',
    dueDate: '2027-01-16',
    invoicingStatus: 'partial',
  },
  customer: { id: 1, name: 'Acme Secondary School' },
  totals: { total: 460 },
  permissions: { canInvoice: true },
  deliveryNotes: [],
  lines: [
    {
      id: 71,
      description: 'Blue Ballpoint Pen Box (12s)',
      quantity: 10,
      qtyCancelled: 0,
      qtyInvoiced: 0,
      qtyDelivered: 0,
      amount: 320,
      fulfillmentType: 'stock',
      itemSku: 'PEN-12',
      // bomComponents intentionally absent (minimal backend shape)
    },
    {
      id: 72,
      description: 'Custom School Exercise Book',
      quantity: 10,
      qtyCancelled: 0,
      qtyInvoiced: 0,
      qtyDelivered: 0,
      amount: 140,
      fulfillmentType: 'custom_print',
      bomComponents: [
        { rawMaterialItemId: 9, sku: 'PAPER', name: 'Bond Paper', usageUnit: 'Sheet', plannedTotalQty: 100, availableQty: 500, usageUnitCost: 2 },
      ],
    },
  ],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SalesOrderCompleteInvoiceModal smoke', () => {
  it('renders with bomComponents absent on stock lines', async () => {
    (commercialApi.getSalesOrderWorkspace as any).mockResolvedValue(baseWorkspace());
    render(<SalesOrderCompleteInvoiceModal open salesOrderId={7} onClose={() => {}} />);
    expect(await screen.findByText(/Complete Fulfilment & Create Invoice — SO-1007/)).toBeInTheDocument();
    expect(await screen.findByText('Blue Ballpoint Pen Box (12s)')).toBeInTheDocument();
  });

  it('renders with null totals and missing deliveryNotes', async () => {
    (commercialApi.getSalesOrderWorkspace as any).mockResolvedValue(baseWorkspace({ totals: null, deliveryNotes: undefined }));
    render(<SalesOrderCompleteInvoiceModal open salesOrderId={7} onClose={() => {}} />);
    expect(await screen.findByText(/Complete Fulfilment & Create Invoice — SO-1007/)).toBeInTheDocument();
  });

  it('pre-populates discount and otherCharges from Sales Order on initial invoice completion', async () => {
    (commercialApi.getSalesOrderWorkspace as any).mockResolvedValue(
      baseWorkspace({
        salesOrder: {
          id: 7,
          salesOrderNumber: 'SO-1007',
          status: 'confirmed',
          currencyCode: 'MWK',
          dueDate: '2027-01-16',
          invoicingStatus: 'uninvoiced',
          taxRate: 0,
          discountType: 'amount',
          discountValue: 12,
          discountAmount: 12,
          otherCharges: 8,
        },
        invoices: [],
        totals: { subtotal: 460, discounts: 12, additionalCharges: 8, total: 456 },
      })
    );
    render(<SalesOrderCompleteInvoiceModal open salesOrderId={7} onClose={() => {}} />);
    const discInput = (await screen.findByLabelText('Discount value')) as HTMLInputElement;
    expect(discInput.value).toBe('12');
    expect((await screen.findAllByText('-K12.00')).length).toBeGreaterThanOrEqual(1);
    expect(await screen.findByText('K456.00')).toBeInTheDocument();
    const deliveryCheckbox = screen.getByLabelText('Complete delivery at invoice time') as HTMLInputElement;
    expect(deliveryCheckbox.checked).toBe(false);
    expect(screen.getByRole('button', { name: 'Convert to Invoice' })).toBeInTheDocument();
  });
});
