import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { BillDetailsWorkspace } from './BillDetailsWorkspace';
import { CreditNoteDetailsWorkspace } from './CreditNoteDetailsWorkspace';

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    companyProfile: { currency: 'ZMW', currencySymbol: 'K' },
    setCurrentView: vi.fn(),
  }),
}));

describe('Document workspace stale/cross-kind safety', () => {
  it('BillDetailsWorkspace does not throw when workspace lacks .bill during loading or transition', () => {
    const { rerender } = render(
      <BillDetailsWorkspace
        workspace={{ goodsReceipt: { id: 9, receiptNumber: 'GRN-009' } }}
        loading={true}
        error={null}
        onBack={vi.fn()}
        onRefresh={vi.fn()}
      />
    );
    expect(screen.getByText(/Loading supplier bill workspace/i)).toBeTruthy();

    rerender(
      <BillDetailsWorkspace
        workspace={{ payment: { id: 4 } }}
        loading={false}
        error={null}
        onBack={vi.fn()}
        onRefresh={vi.fn()}
      />
    );
    expect(document.body.textContent).toBe('');
  });

  it('CreditNoteDetailsWorkspace does not throw when workspace lacks .creditNote during transition', () => {
    render(
      <CreditNoteDetailsWorkspace
        workspace={{ invoice: { id: 3 } }}
        loading={true}
        error={null}
        onBack={vi.fn()}
        onRefresh={vi.fn()}
      />
    );
    expect(screen.getByText(/Loading credit note workspace/i)).toBeTruthy();
  });
});
