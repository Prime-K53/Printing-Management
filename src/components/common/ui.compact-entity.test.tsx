import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { CompactEntityCard, CompactEntityContactActions, CompactTxnMeta } from './ui';

describe('CompactEntityCard', () => {
  it('renders the name-led 3-line layout: name + balance, code · contact, count · terms', () => {
    render(
      <CompactEntityCard
        recordId="customer-1"
        title="Acme Secondary School"
        subtitle="CUST-000001 · The Headteacher"
        amount="K78.00"
        amountTone="open"
        meta={<CompactTxnMeta items={['4 invoices', 'Net 30']} />}
      />
    );

    const card = screen.getByText('Acme Secondary School').closest('article');
    expect(card).not.toBeNull();
    expect(card?.className).toContain('compact-entity-card');
    expect(card?.dataset.recordId).toBe('customer-1');
    expect(screen.getByText('CUST-000001 · The Headteacher')).toBeTruthy();
    expect(screen.getByText('4 invoices')).toBeTruthy();
    expect(screen.getByText('Net 30')).toBeTruthy();
    expect(screen.getByText('K78.00').className).toContain('text-[#7a5910]');
  });

  it('uses the muted paid tone for a zero balance', () => {
    render(
      <CompactEntityCard
        title="Kasungu Day School"
        subtitle="CUST-000004 · Deputy Head"
        amount="K0.00"
        amountTone="paid"
        meta={<CompactTxnMeta items={['6 invoices', 'Net 30']} />}
      />
    );
    expect(screen.getByText('K0.00').className).toContain('text-slate-600');
  });

  it('opens the entity profile when the card body is clicked', () => {
    const onClick = vi.fn();
    render(
      <CompactEntityCard
        title="Acme Secondary School"
        subtitle="CUST-000001 · The Headteacher"
        amount="K78.00"
        meta={<CompactTxnMeta items={['4 invoices', 'Net 30']} />}
        onClick={onClick}
      />
    );
    fireEvent.click(screen.getByText('Acme Secondary School'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('CompactEntityContactActions', () => {
  it('renders sanitized tel: and mailto: links with accessible labels', () => {
    render(
      <CompactEntityContactActions
        phone="+265 999-960 7377"
        email="bursar@lbs.edu.zm"
        name="Acme Secondary School"
      />
    );
    const call = screen.getByRole('link', { name: 'Call Acme Secondary School' });
    expect(call.getAttribute('href')).toBe('tel:+2659999607377');
    const email = screen.getByRole('link', { name: 'Email Acme Secondary School' });
    expect(email.getAttribute('href')).toBe('mailto:bursar@lbs.edu.zm');
  });

  it('does not open the card behind the action when a contact link is clicked', () => {
    const onClick = vi.fn();
    render(
      <div onClick={onClick}>
        <CompactEntityContactActions phone="0999000111" email="a@example.com" name="Acme" />
      </div>
    );
    fireEvent.click(screen.getByRole('link', { name: 'Call Acme' }));
    fireEvent.click(screen.getByRole('link', { name: 'Email Acme' }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders only the available contact channel', () => {
    render(<CompactEntityContactActions phone="0999000111" email="" name="Acme" />);
    expect(screen.getByRole('link', { name: 'Call Acme' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Email Acme' })).toBeNull();
  });

  it('renders nothing when the entity has no phone or email on file', () => {
    const { container } = render(<CompactEntityContactActions phone="  " email="" name="Acme" />);
    expect(container.querySelector('a')).toBeNull();
  });
});
