import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AppHeader } from './AppHeader';
import { MobileBottomNav } from './MobileBottomNav';
import { MobileNavigationOverlay } from './MobileNavigationOverlay';

const accountingState = {
  currentView: 'dashboard',
  setCurrentView: vi.fn(),
  companyProfile: { name: 'Prime Printing Press', currency: 'ZMW', theme: 'light' as const, currentUserRole: 'Admin' },
  updateCompanyProfile: vi.fn(),
  setIsNewInvoiceOpen: vi.fn(),
  setIsEnterBillOpen: vi.fn(),
  setIsPayBillsOpen: vi.fn(),
  setIsWriteCheckOpen: vi.fn(),
  setIsReceivePaymentOpen: vi.fn(),
  setIsJournalEntryOpen: vi.fn(),
  setIsOcrScannerOpen: vi.fn(),
  setIsIifImportOpen: vi.fn(),
  setIsStatementOpen: vi.fn(),
  setIsCommandPaletteOpen: vi.fn(),
  setIsPosModalOpen: vi.fn(),
  setIsNewCustomerOpen: vi.fn(),
  resetToDemoData: vi.fn(),
  exportDataToJson: vi.fn(),
  importDataFromJson: vi.fn(),
  isSidebarCollapsed: false,
  setIsSidebarCollapsed: vi.fn(),
  isMobileDrawerOpen: false,
  setIsMobileDrawerOpen: vi.fn(),
  invoices: [],
  bills: [],
  inventoryItems: [],
  quickPrintJobs: [],
  examPapers: [],
  printingContracts: [],
  financialYears: [
    {
      id: 1,
      yearNumber: 1,
      code: 'FY26',
      label: 'FY 2026',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      isCurrent: true,
      status: 'open',
      stats: { invoiceCount: 10, revenueTotal: 10000 },
    },
  ],
  activeFinancialYear: {
    id: 1,
    yearNumber: 1,
    code: 'FY26',
    label: 'FY 2026',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    isCurrent: true,
    status: 'open',
    stats: { invoiceCount: 10, revenueTotal: 10000 },
  },
  activeFinancialYearId: 1,
  setActiveFinancialYearId: vi.fn(),
  openSettingsDestination: vi.fn(),
};

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => accountingState,
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, username: 'admin', displayName: 'Mutinta Banda' },
    activeCompany: { id: 1, name: 'Prime Printing Press', role: 'Admin' },
    companies: [{ id: 1, name: 'Prime Printing Press', role: 'Admin' }],
    switchCompany: vi.fn(),
    logout: vi.fn(),
    permissions: [],
    hasPermission: () => true,
  }),
}));

vi.mock('../../hooks/useCompanyIdentity', () => ({
  useCompanyIdentity: () => ({
    company: { name: 'Prime Printing Press', baseCurrency: 'ZMW' },
    loading: false,
    error: null,
    reload: vi.fn(),
  }),
}));

vi.mock('../../hooks/useNavigationBadges', () => ({
  useNavigationBadges: () => ({
    overdueInvoices: 2,
    openInvoices: 5,
    lowStock: 1,
  }),
}));

vi.mock('../../pwa/installer', () => ({
  requestInstall: vi.fn(),
  useInstaller: () => ({ installed: true }),
}));

function setViewportWidth(w: number) {
  Object.defineProperty(window, 'innerWidth', { value: w, configurable: true, writable: true });
}

beforeEach(() => {
  vi.clearAllMocks();
  setViewportWidth(768);
});

describe('Three-tier responsive navigation (phone <600px, tablet 600–1199px, desktop >=1200px)', () => {
  it('renders the mobile monogram header and overlay toggle on phones (<600px)', () => {
    setViewportWidth(390);
    const onToggleMobileNav = vi.fn();
    const { container } = render(
      <AppHeader isMobileNavOpen={false} onToggleMobileNav={onToggleMobileNav} />
    );

    const header = container.querySelector('header');
    expect(header?.className).toContain('app-topbar-mobile');

    const monogramBtn = screen.getByRole('button', { name: 'Open workspace directory' });
    expect(monogramBtn).toHaveAttribute('aria-controls', 'mobile-navigation-overlay');
    fireEvent.click(monogramBtn);
    expect(onToggleMobileNav).toHaveBeenCalledTimes(1);
    expect(accountingState.setIsMobileDrawerOpen).not.toHaveBeenCalled();
  });

  it.each([768, 1024])('renders the horizontal topbar and slide-over drawer toggle on tablets (%ipx)', width => {
    setViewportWidth(width);
    const onToggleMobileNav = vi.fn();
    const { container } = render(
      <AppHeader isMobileNavOpen={false} onToggleMobileNav={onToggleMobileNav} />
    );

    const header = container.querySelector('header');
    expect(header?.className).toContain('app-topbar');
    expect(header?.className).toContain('app-topbar-tablet');
    expect(header?.className).not.toContain('app-topbar-mobile');

    expect(
      screen.getByRole('button', { name: 'Search records and open the Command Palette' })
    ).toBeInTheDocument();

    if (width >= 900) {
      expect(screen.getByRole('button', { name: 'AI features and intelligent tools' })).toBeInTheDocument();
    } else {
      expect(screen.queryByRole('button', { name: 'AI features and intelligent tools' })).not.toBeInTheDocument();
    }

    const drawerBtn = screen.getByRole('button', { name: 'Open navigation drawer' });
    expect(drawerBtn).toHaveAttribute('aria-controls', 'app-navigation-drawer');
    fireEvent.click(drawerBtn);
    expect(accountingState.setIsMobileDrawerOpen).toHaveBeenCalledTimes(1);
    expect(onToggleMobileNav).not.toHaveBeenCalled();
  });

  it('renders the full desktop header at 1200px and above', () => {
    setViewportWidth(1280);
    const { container } = render(<AppHeader />);

    const header = container.querySelector('header');
    expect(header?.className).not.toContain('app-topbar-mobile');
    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeInTheDocument();
  });

  it('restricts MobileBottomNav and Quick Create to phones (<600px)', () => {
    setViewportWidth(390);
    const onToggleAllNav = vi.fn();
    render(<MobileBottomNav isAllNavOpen={false} onToggleAllNav={onToggleAllNav} />);

    const nav = screen.getByRole('navigation', { name: 'Mobile primary navigation' });
    expect(nav.className).toContain('min-[600px]:hidden');
    expect(nav.className).not.toContain('min-[1200px]:hidden');

    fireEvent.click(screen.getByRole('button', { name: 'Quick create transaction' }));
    const quickDialog = screen.getByRole('dialog', { name: 'Quick Create' });
    expect(quickDialog).toBeInTheDocument();
    expect(quickDialog.parentElement?.className).toContain('min-[600px]:hidden');
    expect(quickDialog.parentElement?.className).not.toContain('min-[1200px]:hidden');
  });

  it('restricts MobileNavigationOverlay to phones (<600px) with Account & Preferences actions', () => {
    setViewportWidth(390);
    const onClose = vi.fn();
    render(<MobileNavigationOverlay open onClose={onClose} />);

    const dialog = screen.getByRole('dialog', { name: 'All workspaces and modules' });
    expect(dialog.className).toContain('min-[600px]:hidden');
    expect(dialog.className).not.toContain('min-[1200px]:hidden');
    expect(screen.getByText('Account & Preferences')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign Out' })).toBeInTheDocument();
  });
});
