import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    isNewCustomerOpen: true,
    setIsNewCustomerOpen: vi.fn(),
    triggerShortcutNotice: vi.fn(),
  }),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: () => true,
    companies: [{ id: 1, baseCurrency: 'MWK' }],
    activeCompany: { id: 1 },
  }),
}));

const commercialMocks = vi.hoisted(() => ({
  listCustomers: vi.fn(),
  listCustomerSegments: vi.fn(),
  listPriceLists: vi.fn(),
}));

vi.mock('../../services/commercialApi', () => ({
  commercialApi: {
    listCustomers: (...args: any[]) => commercialMocks.listCustomers(...args),
    listCustomerSegments: (...args: any[]) => commercialMocks.listCustomerSegments(...args),
    listPriceLists: (...args: any[]) => commercialMocks.listPriceLists(...args),
  },
}));

const locationMocks = vi.hoisted(() => ({
  listDistricts: vi.fn(),
  listZones: vi.fn(),
}));

vi.mock('../../services/schoolLocationsApi', () => ({
  schoolLocationsApi: {
    listDistricts: (...args: any[]) => locationMocks.listDistricts(...args),
    listZones: (...args: any[]) => locationMocks.listZones(...args),
  },
}));

import { NewCustomerModal } from './NewCustomerModal';

beforeEach(() => {
  vi.clearAllMocks();
  commercialMocks.listCustomers.mockResolvedValue([]);
  commercialMocks.listCustomerSegments.mockResolvedValue([
    { id: 1, name: 'School', code: 'school', defaultTerms: 'Net 30' },
  ]);
  commercialMocks.listPriceLists.mockResolvedValue([]);
  locationMocks.listDistricts.mockResolvedValue([{ id: 1, name: 'Lilongwe' }]);
  locationMocks.listZones.mockResolvedValue([{ id: 11, districtId: 1, name: 'Zone A' }]);
});

describe('NewCustomerModal school location fields', () => {
  it('renders District/Zone as plain main-column fields below Email/Phone (no special card)', async () => {
    render(<NewCustomerModal />);

    const districtOption = await screen.findByText('Select district…');
    const districtSelect = districtOption.closest('select');
    expect(districtSelect).not.toBeNull();

    // No special "School Location (Required)" card anywhere.
    expect(screen.queryByText('School Location (Required)')).not.toBeInTheDocument();

    // Fields live in the main column, not the left aside.
    expect(districtSelect!.closest('aside')).toBeNull();

    // District/Zone come after Phone in document order.
    const phoneInput = screen.getByPlaceholderText('(555) 000-0000');
    expect(phoneInput.compareDocumentPosition(districtSelect!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Zone stays disabled until a district is picked, then enables.
    const zoneOption = screen.getByText('Select district first');
    const zoneSelect = zoneOption.closest('select');
    expect(zoneSelect).not.toBeNull();
    expect(zoneSelect).toBeDisabled();

    fireEvent.change(districtSelect!, { target: { value: '1' } });
    await waitFor(() => expect(zoneSelect).not.toBeDisabled());
    expect(screen.getByText('Zone A')).toBeInTheDocument();
  });

  it('matches the Create Quotation modal size (1040px wide, 80dvh)', async () => {
    render(<NewCustomerModal />);
    expect(await screen.findByText('New Customer')).toBeInTheDocument();

    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('max-w-[1040px]');
    expect(dialog.className).toContain('max-h-[80dvh]');
  });
});
