import React from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ExpenseBreakdownDonut } from './FinancialCharts';

const slices = [
  {
    label: 'Cost of Goods Sold',
    shortLabel: 'COGS',
    amount: 3000,
    color: '#146b60',
    strokeClass: 'stroke-brand-600',
    dotClass: 'bg-brand-600',
  },
  {
    label: 'Operating Expenses',
    shortLabel: 'OpEx',
    amount: 1000,
    color: '#d99a3f',
    strokeClass: 'stroke-amber-500',
    dotClass: 'bg-amber-500',
  },
];

describe('ExpenseBreakdownDonut', () => {
  it('renders an empty state instead of a blank ring when there are no slices', () => {
    render(<ExpenseBreakdownDonut slices={[]} currency="ZMW" />);

    expect(screen.getByText('No expenses recorded yet')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('lets the legend shrink instead of overflowing a narrow panel', () => {
    render(<ExpenseBreakdownDonut slices={slices} currency="ZMW" />);

    const legendButton = screen.getByRole('button', { name: /Cost of Goods Sold:/ });
    expect(legendButton.parentElement?.className).toContain('min-w-0');
  });

  it('exposes a text summary of the mix on the chart', () => {
    render(<ExpenseBreakdownDonut slices={slices} currency="ZMW" />);

    expect(
      screen.getByRole('img', {
        name: /Expense mix donut chart\. Cost of Goods Sold K3,000 \(75\.0%\)\. Operating Expenses K1,000 \(25\.0%\)\./,
      })
    ).toBeInTheDocument();
  });

  it('constrains centre readout text so words never spill onto the ring', () => {
    const big = [
      { ...slices[0], amount: 123456789 },
      { ...slices[1], amount: 1000 },
    ];
    render(<ExpenseBreakdownDonut slices={big} currency="ZMW" />);

    const label = screen.getByText('Total Outflow');
    // Label wraps within the inner hole instead of overlapping the ring.
    expect(label.className).toContain('max-w-[84px]');
    // Large centre amount steps down a font size to stay inside the hole.
    expect(label.nextElementSibling?.className).toContain('text-[11px]');
    // Default centre readout is the total outflow (123,456,789 + 1,000).
    expect(label.nextElementSibling?.textContent).toContain('K123,457,789');
  });

  it('reveals slice detail on keyboard focus of the legend (same as hover)', () => {
    render(<ExpenseBreakdownDonut slices={slices} currency="ZMW" />);

    expect(screen.getByText('Total Outflow')).toBeInTheDocument();
    // Only the legend shows the percentage before focus.
    expect(screen.getAllByText('25.0%')).toHaveLength(1);

    const legendButton = screen.getByRole('button', { name: /Operating Expenses: K1,000 \(25\.0%\)/ });
    fireEvent.focus(legendButton);

    expect(screen.getByText('OpEx')).toBeInTheDocument();
    // Centre readout now also shows the percentage.
    expect(screen.getAllByText('25.0%')).toHaveLength(2);
    expect(legendButton).toHaveAttribute('aria-pressed', 'true');
  });
});
