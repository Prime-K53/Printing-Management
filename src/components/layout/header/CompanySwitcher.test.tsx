import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CompanySwitcher } from './CompanySwitcher';

const authState = {
  activeCompany: { id: 1, name: 'Prime Printing Ltd', role: 'Admin' } as
    | { id: number; name: string; role: string }
    | undefined,
  companies: [{ id: 1, name: 'Prime Printing Ltd', role: 'Admin' }] as Array<{
    id: number;
    name: string;
    role: string;
  }>,
  switchCompany: vi.fn(),
};

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => authState,
}));

vi.mock('../../../hooks/useCompanyIdentity', () => ({
  useCompanyIdentity: () => ({
    company: { name: 'Prime Printing Ltd', baseCurrency: 'MWK' },
    loading: false,
    error: null,
    reload: vi.fn(),
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  authState.activeCompany = { id: 1, name: 'Prime Printing Ltd', role: 'Admin' };
  authState.companies = [{ id: 1, name: 'Prime Printing Ltd', role: 'Admin' }];
});

describe('CompanySwitcher (topbar context)', () => {
  it('renders a static identity pill for single-company users', () => {
    render(<CompanySwitcher open={false} onOpenChange={vi.fn()} />);

    expect(screen.getByText('Prime Printing Ltd')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /switch organisation/i })).toBeNull();
  });

  it('switches organisation from the menu for multi-company users', () => {
    authState.companies = [
      { id: 1, name: 'Prime Printing Ltd', role: 'Admin' },
      { id: 2, name: 'Prime Stationery Annex', role: 'Manager' },
    ];
    const onOpenChange = vi.fn();
    const { rerender } = render(<CompanySwitcher open={false} onOpenChange={onOpenChange} />);

    expect(
      screen.getByRole('button', { name: /Active organisation: Prime Printing Ltd/ })
    ).toBeInTheDocument();

    rerender(<CompanySwitcher open onOpenChange={onOpenChange} />);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Prime Stationery Annex/ }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(authState.switchCompany).toHaveBeenCalledWith(2);
  });
});
