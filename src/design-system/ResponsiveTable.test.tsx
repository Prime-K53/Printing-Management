import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import {
  ResponsiveTable,
  formatShortCardDate,
  type ResponsiveTableColumn,
  type ResponsiveTableRowDetails,
} from './ResponsiveTable';

interface SampleRow {
  id: number;
  docNumber: string;
  customer: string;
  amount: number;
  status: 'open' | 'paid' | 'overdue';
  dueDate: string;
  notes?: string;
}

const sampleRows: SampleRow[] = [
  {
    id: 1,
    docNumber: 'INV-1042',
    customer: 'Mwenda High School',
    amount: 4250,
    status: 'open',
    dueDate: '2026-03-04',
    notes: 'Term 1 exam booklets batch',
  },
  {
    id: 2,
    docNumber: 'INV-1043',
    customer: 'Kabwe Printers Ltd',
    amount: 980,
    status: 'paid',
    dueDate: '2026-03-10',
  },
];

const columns: ResponsiveTableColumn<SampleRow>[] = [
  { id: 'docNumber', header: 'ID', priority: 'hidden', renderCell: (r) => r.docNumber },
  { id: 'customer', header: 'Customer', priority: 'identity', sortKey: 'customer', renderCell: (r) => r.customer },
  { id: 'dueDate', header: 'Due', priority: 'secondary', sortKey: 'dueDate', renderCell: (r) => r.dueDate },
  {
    id: 'amount',
    header: 'Amount',
    priority: 'value',
    numeric: true,
    sortKey: 'amount',
    renderCell: (r) => `$${r.amount.toLocaleString()}`,
  },
  { id: 'status', header: 'Status', priority: 'state', renderCell: (r) => r.status },
];

const fullDetails = (row: SampleRow): ResponsiveTableRowDetails => ({
  title: row.customer,
  subtitle: row.docNumber,
  amount: `$${row.amount.toLocaleString()}`,
  status: row.status,
  fields: [
    { label: 'Invoice ID', value: row.docNumber, mono: true },
    { label: 'Due date', value: formatShortCardDate(row.dueDate) || row.dueDate },
    { label: 'Status', value: row.status },
  ],
  notes: row.notes,
  actions: <button type="button">Send reminder</button>,
});

describe('ResponsiveTable', () => {
  it('wraps desktop table and card views in a container-query shell', () => {
    const { container } = render(
      <ResponsiveTable
        data={sampleRows}
        getRowKey={(r) => r.id}
        columns={columns}
        cardTitle={(r) => r.customer}
        cardAmount={(r) => `$${r.amount.toLocaleString()}`}
        cardStatus={(r) => r.status}
        cardMeta={(r) => `Due ${formatShortCardDate(r.dueDate)}`}
      />,
    );

    const shell = container.querySelector('.responsive-table-shell');
    expect(shell).not.toBeNull();
    expect(shell?.querySelector('[data-rt-view="cards"]')).not.toBeNull();
    expect(shell?.querySelector('[data-rt-view="table"]')).not.toBeNull();
  });

  it('renders 2-line stacked cards with identity left, fixed tabular amount right (no label), labeled due date, and no ID on collapsed face', () => {
    const { container } = render(
      <ResponsiveTable
        data={sampleRows}
        getRowKey={(r) => r.id}
        columns={columns}
        cardTitle={(r) => r.customer}
        cardAmount={(r) => `$${r.amount.toLocaleString()}`}
        cardStatus={(r) => <span className="capitalize">{r.status}</span>}
        cardMeta={(r) => `Due ${formatShortCardDate(r.dueDate)}`}
        getDetails={fullDetails}
      />,
    );

    const cardView = container.querySelector('[data-rt-view="cards"]') as HTMLElement;
    const cards = cardView.querySelectorAll('[data-rt-card="true"]');
    expect(cards).toHaveLength(2);

    const firstCard = cards[0] as HTMLElement;
    // Identity visible, raw ID hidden on collapsed face
    expect(within(firstCard).getByText('Mwenda High School')).toBeInTheDocument();
    expect(within(firstCard).queryByText('INV-1042')).toBeNull();
    // Fixed top-right tabular amount with no label
    const amountEl = firstCard.querySelector('[data-rt-amount="true"]');
    expect(amountEl?.textContent).toBe('$4,250');
    expect(amountEl?.className).toContain('tabular-nums');
    expect(amountEl?.className).toContain('shrink-0');
    expect(amountEl?.className).toContain('whitespace-nowrap');
    // Labeled ambiguous date
    expect(within(firstCard).getByText(/Due Mar 4/)).toBeInTheDocument();
  });

  it('moves sorting to a dropdown + direction toggle in card mode', () => {
    const onSortChange = vi.fn();
    const { container } = render(
      <ResponsiveTable
        data={sampleRows}
        getRowKey={(r) => r.id}
        columns={columns}
        cardTitle={(r) => r.customer}
        cardAmount={(r) => `$${r.amount.toLocaleString()}`}
        sortOptions={[
          { value: 'dueDate', label: 'Due date', defaultDir: 'desc' },
          { value: 'amount', label: 'Amount', defaultDir: 'desc' },
          { value: 'customer', label: 'Customer', defaultDir: 'asc' },
        ]}
        sortKey="dueDate"
        sortDir="desc"
        onSortChange={onSortChange}
        sortLabel="Sort invoices"
      />,
    );

    const cardView = container.querySelector('[data-rt-view="cards"]') as HTMLElement;
    const select = within(cardView).getByLabelText('Sort invoices');
    fireEvent.change(select, { target: { value: 'customer' } });
    expect(onSortChange).toHaveBeenCalledWith('customer', 'asc');

    const toggleBtn = within(cardView).getByRole('button', { name: 'Sort ascending' });
    fireEvent.click(toggleBtn);
    expect(onSortChange).toHaveBeenCalledWith('dueDate', 'asc');
  });

  it('expands simple records (<= 2 hidden fields, no notes/actions) in place on tap', () => {
    const { container } = render(
      <ResponsiveTable
        data={[sampleRows[0]]}
        getRowKey={(r) => r.id}
        columns={columns}
        cardTitle={(r) => r.customer}
        cardAmount={(r) => `$${r.amount.toLocaleString()}`}
        cardStatus={(r) => r.status}
        cardMeta={(r) => `Due ${formatShortCardDate(r.dueDate)}`}
        getDetails={(r) => ({
          title: r.customer,
          fields: [
            { label: 'Invoice ID', value: r.docNumber, mono: true },
            { label: 'Department', value: 'Exams' },
          ],
        })}
      />,
    );

    const cardView = container.querySelector('[data-rt-view="cards"]') as HTMLElement;
    const trigger = within(cardView).getByRole('button');
    expect(cardView.querySelector('[data-rt-inline-details="true"]')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(trigger);
    expect(cardView.querySelector('[data-rt-inline-details="true"]')).not.toBeNull();
    expect(within(cardView).getByText('INV-1042')).toBeInTheDocument();
    expect(within(cardView).getByText('Exams')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(trigger);
    expect(cardView.querySelector('[data-rt-inline-details="true"]')).toBeNull();
  });

  it('opens a bottom sheet for full records (> 2 fields or notes/actions) and closes on Escape or close button', () => {
    const { container } = render(
      <ResponsiveTable
        data={[sampleRows[0]]}
        getRowKey={(r) => r.id}
        columns={columns}
        cardTitle={(r) => r.customer}
        cardAmount={(r) => `$${r.amount.toLocaleString()}`}
        cardStatus={(r) => r.status}
        cardMeta={(r) => `Due ${formatShortCardDate(r.dueDate)}`}
        getDetails={fullDetails}
      />,
    );

    const cardView = container.querySelector('[data-rt-view="cards"]') as HTMLElement;
    fireEvent.click(within(cardView).getByRole('button'));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Mwenda High School')).toBeInTheDocument();
    expect(within(dialog).getByText('Term 1 exam booklets batch')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Send reminder' })).toBeInTheDocument();
    expect(within(dialog).getAllByText('INV-1042').length).toBeGreaterThanOrEqual(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    // Reopen and close via button
    fireEvent.click(within(cardView).getByRole('button'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('supports keyboard activation on card rows', () => {
    const { container } = render(
      <ResponsiveTable
        data={[sampleRows[0]]}
        getRowKey={(r) => r.id}
        columns={columns}
        cardTitle={(r) => r.customer}
        cardAmount={(r) => `$${r.amount.toLocaleString()}`}
        getDetails={fullDetails}
      />,
    );

    const cardView = container.querySelector('[data-rt-view="cards"]') as HTMLElement;
    fireEvent.keyDown(within(cardView).getByRole('button'), { key: 'Enter' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
