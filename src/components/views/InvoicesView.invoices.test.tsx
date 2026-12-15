import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { InvoicesTable, resolveInvoicePartyDisplay, HEAD_OFFICE_DEPARTMENT_LABEL } from './InvoicesView';
import type { ApiInvoice } from '../../services/commercialApi';

const inv = (over: Partial<ApiInvoice> = {}): ApiInvoice => ({
  id: 1,
  invoiceNumber: 'INV-1',
  customerId: 5,
  customerName: 'Acme',
  invoiceDate: '2026-06-01',
  dueDate: '2026-06-30',
  terms: 'Net 30',
  status: 'open',
  isSalesReceipt: false,
  currencyCode: 'MWK',
  exchangeRate: 1,
  subtotal: 1000,
  taxRate: 0,
  taxAmount: 0,
  total: 1000,
  totalCost: 400,
  grossProfit: 600,
  amountPaid: 0,
  balanceDue: 1000,
  lines: [],
  ...over,
} as ApiInvoice);

const props = (over: Partial<React.ComponentProps<typeof InvoicesTable>> = {}) => ({
  rows: [inv()],
  colSpan: 2,
  emptyMessage: 'No invoices.',
  selectedId: null,
  notify: vi.fn(),
  renderHeader: () => (
    <>
      <th>DOC #</th>
      <th>STATUS</th>
    </>
  ),
  renderCells: (r: ApiInvoice) => (
    <>
      <td>{r.invoiceNumber}</td>
      <td>{r.status}</td>
    </>
  ),
  onRowClick: vi.fn(),
  onRowContextMenu: vi.fn(),
  ...over,
});

beforeEach(() => {
  vi.restoreAllMocks();
  (globalThis as any).URL.createObjectURL = vi.fn(() => 'blob:x');
  (globalThis as any).URL.revokeObjectURL = vi.fn();
});

describe('InvoicesTable', () => {
  it('renders header and rows via render props', () => {
    render(<InvoicesTable {...props()} />);
    expect(screen.getByText('DOC #')).toBeInTheDocument();
    expect(screen.getByText('INV-1')).toBeInTheDocument();
  });

  it('left-click opens detail (onRowClick) and right-click opens context menu', () => {
    const onRowClick = vi.fn();
    const onRowContextMenu = vi.fn();
    render(<InvoicesTable {...props({ onRowClick, onRowContextMenu })} />);
    fireEvent.click(screen.getByText('INV-1'));
    expect(onRowClick).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(screen.getByText('INV-1'));
    expect(onRowContextMenu).toHaveBeenCalledTimes(1);
    expect(onRowContextMenu.mock.calls[0][1]).toEqual({ x: expect.any(Number), y: expect.any(Number) });
  });

  it('supports select-all and exports selected rows', () => {
    const rows = [inv({ id: 1, invoiceNumber: 'INV-1' }), inv({ id: 2, invoiceNumber: 'INV-2' })];
    render(<InvoicesTable {...props({ rows })} />);
    fireEvent.click(screen.getByLabelText('Select all invoices'));
    const btn = screen.getByRole('button', { name: /Export selected/i });
    expect(within(btn).getByText(/2/)).toBeInTheDocument();
    fireEvent.click(btn);
    expect((globalThis as any).URL.createObjectURL).toHaveBeenCalled();
  });

  it('shows the empty message when there are no rows', () => {
    render(<InvoicesTable {...props({ rows: [] })} />);
    expect(screen.getByText('No invoices.')).toBeInTheDocument();
  });

  it('highlights matching row via data-highlighted when highlightedId is set', () => {
    const rows = [
      inv({ id: 1, invoiceNumber: 'INV-P24-015-0001' }),
      inv({ id: 2, invoiceNumber: 'INV-P24-015-0002' }),
    ];
    const { container } = render(<InvoicesTable {...props({ rows, highlightedId: 2 })} />);
    const row1 = container.querySelector('tr[data-record-id="invoice-1"]');
    const row2 = container.querySelector('tr[data-record-id="invoice-2"]');
    expect(row1?.getAttribute('data-highlighted')).toBeNull();
    expect(row2?.getAttribute('data-highlighted')).toBe('true');
  });

  it('separates parent school/customer and department/branch for Model A, Model B, and [Branch:] notes', () => {
    const modelA = resolveInvoicePartyDisplay(
      inv({
        customerName: 'MANKHAMBA SECONDARY SCHOOL',
        branchId: 2,
        branchName: 'Examination Department',
        branchCode: 'SCH-BR-002',
      }),
    );
    expect(modelA).toEqual({
      parentCustomer: 'MANKHAMBA SECONDARY SCHOOL',
      departmentBranch: 'Examination Department',
      branchAccountCode: 'SCH-BR-002',
    });

    const modelB = resolveInvoicePartyDisplay(
      inv({
        customerId: 9,
        customerName: 'Science Department',
        accountRole: 'department',
        parentSchoolName: 'Kabwe National Secondary School',
        departmentName: 'Science Department',
        departmentCode: 'SCI-01',
      }),
    );
    expect(modelB).toEqual({
      parentCustomer: 'Kabwe National Secondary School',
      departmentBranch: 'Science Department',
      branchAccountCode: 'SCI-01',
    });

    const noteFallback = resolveInvoicePartyDisplay(
      inv({
        customerName: 'Dedza Secondary School',
        notes: 'Mock papers [Branch: Bursar Office]',
      }),
    );
    expect(noteFallback).toEqual({
      parentCustomer: 'Dedza Secondary School',
      departmentBranch: 'Bursar Office',
      branchAccountCode: null,
    });

    const plain = resolveInvoicePartyDisplay(
      inv({
        customerName: 'Plain Walk-In Customer',
        customerCode: 'CUST-99',
      }),
    );
    expect(plain).toEqual({
      parentCustomer: 'Plain Walk-In Customer',
      departmentBranch: HEAD_OFFICE_DEPARTMENT_LABEL,
      branchAccountCode: null,
    });

    const headOffice = resolveInvoicePartyDisplay(
      inv({
        customerName: 'Kabwe National Secondary School',
        accountRole: 'parent_school',
        customerCode: 'SCH-001',
      }),
    );
    expect(headOffice).toEqual({
      parentCustomer: 'Kabwe National Secondary School',
      departmentBranch: HEAD_OFFICE_DEPARTMENT_LABEL,
      branchAccountCode: null,
    });
  });

  it('renders parent school and department/branch in separate columns when configured', () => {
    const rows = [
      inv({
        id: 10,
        invoiceNumber: 'INV-BR-10',
        customerName: 'MANKHAMBA SECONDARY SCHOOL',
        branchId: 2,
        branchName: 'Examination Department',
        branchCode: 'SCH-BR-002',
      }),
    ];
    render(
      <InvoicesTable
        {...props({
          rows,
          colSpan: 3,
          renderHeader: () => (
            <>
              <th>DOC #</th>
              <th>CUSTOMER</th>
              <th>DEPARTMENT</th>
            </>
          ),
          renderCells: (r) => {
            const party = resolveInvoicePartyDisplay(r);
            return (
              <>
                <td>{r.invoiceNumber}</td>
                <td>{party.parentCustomer}</td>
                <td>
                  {party.departmentBranch ? (
                    <>
                      <span>{party.departmentBranch}</span>
                      {party.branchAccountCode && <span>{party.branchAccountCode}</span>}
                    </>
                  ) : (
                    '—'
                  )}
                </td>
              </>
            );
          },
        })}
      />,
    );
    expect(screen.getByText('CUSTOMER')).toBeInTheDocument();
    expect(screen.getByText('DEPARTMENT')).toBeInTheDocument();
    expect(screen.getByText('MANKHAMBA SECONDARY SCHOOL')).toBeInTheDocument();
    expect(screen.getByText('Examination Department')).toBeInTheDocument();
    expect(screen.getByText('SCH-BR-002')).toBeInTheDocument();
  });
});