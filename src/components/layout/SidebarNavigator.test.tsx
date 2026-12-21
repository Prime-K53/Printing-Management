import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { SidebarNavigator } from './SidebarNavigator';
import { SIDEBAR_CUSTOMIZATION_STORAGE_KEY } from '../../hooks/useSidebarCustomization';

const accountingState = {
  currentView: 'dashboard',
  setCurrentView: vi.fn(),
  invoices: [
    { status: 'overdue', dueDate: '2025-01-01', balanceDue: 500 },
    { status: 'paid', dueDate: '2025-02-01', balanceDue: 0 },
  ],
  bills: [{ status: 'open' }],
  inventoryItems: [{ type: 'stationery', onHand: 1, reorderPoint: 5 }],
  quickPrintJobs: [{}],
  examPapers: [{ status: 'completed' }],
  printingContracts: [{ status: 'active' }],
  financialYears: [
    {
      id: 1,
      yearNumber: 2,
      code: 'FY26',
      label: 'Financial Year 2026',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      isCurrent: true,
      status: 'open',
      stats: { invoiceCount: 10, revenueTotal: 10000 },
    },
  ],
  activeFinancialYear: {
    id: 1,
    yearNumber: 2,
    code: 'FY26',
    label: 'Financial Year 2026',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    isCurrent: true,
    status: 'open',
    stats: { invoiceCount: 10, revenueTotal: 10000 },
  },
  activeFinancialYearId: 1,
  setActiveFinancialYearId: vi.fn(),
  openSettingsDestination: vi.fn(),
  companyProfile: { currency: 'K' },
  triggerShortcutNotice: vi.fn(),
  setIsNewInvoiceOpen: vi.fn(),
  setIsReceivePaymentOpen: vi.fn(),
  setIsEnterBillOpen: vi.fn(),
  setIsWriteCheckOpen: vi.fn(),
  setIsPosModalOpen: vi.fn(),
  isSidebarCollapsed: false,
  setIsSidebarCollapsed: vi.fn(),
  isMobileDrawerOpen: false,
  setIsMobileDrawerOpen: vi.fn(),
};

let authState: {
  permissions: string[];
  activeCompany: { id: number; name: string; role: string } | undefined;
  companies: Array<{ id: number; name: string; role: string }>;
  switchCompany: ReturnType<typeof vi.fn>;
  user: { username: string } | undefined;
} = {
  permissions: [],
  activeCompany: { id: 1, name: 'Prime Printing Ltd', role: 'Admin' },
  companies: [{ id: 1, name: 'Prime Printing Ltd', role: 'Admin' }],
  switchCompany: vi.fn(),
  user: { username: 'admin' },
};

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => accountingState,
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => authState,
}));

vi.mock('../../hooks/useCompanyIdentity', () => ({
  useCompanyIdentity: () => ({
    company: authState.activeCompany
      ? { name: authState.activeCompany.name, baseCurrency: 'MWK' }
      : null,
    loading: false,
    error: null,
    reload: vi.fn(),
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  accountingState.currentView = 'dashboard';
  accountingState.isSidebarCollapsed = false;
  accountingState.isMobileDrawerOpen = false;
  authState = {
    permissions: [],
    activeCompany: { id: 1, name: 'Prime Printing Ltd', role: 'Admin' },
    companies: [{ id: 1, name: 'Prime Printing Ltd', role: 'Admin' }],
    switchCompany: vi.fn(),
    user: { username: 'admin' },
  };
  window.localStorage.clear();
  window.location.hash = '#/workspace/dashboard';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: false, json: async () => ({}) }))
  );
});

const navIds = (root: HTMLElement): Array<string | undefined> =>
  Array.from(root.querySelectorAll<HTMLElement>('[data-nav-id]')).map(el => el.dataset.navId);

const storedCustomization = () =>
  JSON.parse(
    window.localStorage.getItem(SIDEBAR_CUSTOMIZATION_STORAGE_KEY) ?? '{}'
  ) as Record<string, unknown>;

describe('SidebarNavigator (Hub-Based)', () => {
  it('renders pinned modules, global workspace and business hub accordions', () => {
    render(<SidebarNavigator />);

    // Pinned daily-work modules are one click away (no hub landing first)
    expect(screen.getByRole('link', { name: /Quick Photocopy & Print/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Invoices & A\/R/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Printing Contracts/ })).toBeInTheDocument();

    expect(screen.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Flow Navigator' })).toBeNull();
    expect(screen.getByRole('link', { name: 'All Documents' })).toBeInTheDocument();

    // Hub names are links (open the hub); the chevron is a separate toggle button
    expect(screen.getByRole('link', { name: /^Sales/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Customers/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Operations/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Procurement/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Inventory/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Production/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Finance/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Workforce/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Communications/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Analytics/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Administration/ })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Expand Customers modules' })
    ).toBeInTheDocument();

    // The separate ArrowUpRight "open hub" icon beside the chevron is gone
    expect(document.querySelector('.nav-hub-open')).toBeNull();

    // Non-pinned modules stay hidden until their hub accordion is expanded
    expect(screen.queryByRole('link', { name: /Payroll Center/ })).toBeNull();

    // Expanding Customers via its chevron exposes Customer Center, Segments & Price Lists, Vendor Center, and Customer Statements
    fireEvent.click(screen.getByRole('button', { name: 'Expand Customers modules' }));
    expect(screen.getByRole('link', { name: /^Customer Center$/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Segments & Price Lists$/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Vendor Center$/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Customer Statements$/ })).toBeInTheDocument();
  });

  it('opens a hub landing page from the hub name and highlights active parent hub for child modules', () => {
    accountingState.currentView = 'invoices';
    render(<SidebarNavigator />);

    // data-nav-id scopes to the hub name link (expanded Sales modules also
    // start with "Sales", e.g. Sales Receipts, so a name query is ambiguous)
    const salesHub = document.querySelector<HTMLElement>('[data-nav-id="hub-customers-sales"]');
    expect(salesHub).not.toBeNull();
    expect(salesHub).toHaveAttribute('data-hub-active', 'true');

    // Clicking the item name opens the hub (no separate open-hub icon needed)
    fireEvent.click(screen.getByRole('link', { name: /^Procurement/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith(
      'hub-purchasing-suppliers',
      undefined
    );
  });

  it('expands a hub accordion on the chevron toggle (without navigating) and navigates to a module with its route query', () => {
    render(<SidebarNavigator />);

    const procurementToggle = screen.getByRole('button', {
      name: 'Expand Procurement modules',
    });
    expect(procurementToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: /^Bills\b/ })).toBeNull();

    fireEvent.click(procurementToggle);
    expect(procurementToggle).toHaveAttribute('aria-expanded', 'true');
    // Chevron only opens the dropdown list — it does not navigate to the hub
    expect(accountingState.setCurrentView).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('link', { name: /^Bills\b/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('bills', {
      tab: 'bills',
      filter: 'open',
    });
  });

  it('does not render Quick Action or sidebar navigation search', () => {
    render(<SidebarNavigator />);

    expect(screen.queryByRole('button', { name: 'Quick Action' })).toBeNull();
    expect(screen.queryByLabelText('Search hubs and modules')).toBeNull();
    expect(screen.queryByPlaceholderText(/Search hubs & modules/)).toBeNull();
  });

  it('filters hubs strictly by user permissions', () => {
    authState.permissions = ['invoices:read'];
    render(<SidebarNavigator />);

    expect(screen.getByRole('link', { name: /^Sales/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Workforce/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /^Administration/ })).toBeNull();
  });

  it('renders consolidated badge counts on hubs and supports collapsed mode with a flyout preview', () => {
    const { rerender } = render(<SidebarNavigator />);

    const procurementHub = screen.getByRole('link', {
      name: /Procurement: 1 items needing attention/,
    });
    expect(procurementHub.querySelector('.nav-count-warning')?.textContent).toBe('1');

    accountingState.isSidebarCollapsed = true;
    rerender(<SidebarNavigator />);

    const aside = document.getElementById('app-navigation-sidebar');
    expect(aside?.className).toContain('w-[68px]');

    const collapsedProcurement = screen.getByRole('link', {
      name: /Procurement: 1 items needing attention/,
    });
    expect(collapsedProcurement.querySelector('.nav-count-dot')).not.toBeNull();

    // Hovering (or focusing) a rail icon opens the fixed flyout with the
    // hub's modules, so collapsed navigation stays one click from a module.
    fireEvent.mouseEnter(collapsedProcurement);
    const flyout = screen.getByRole('menu', { name: 'Procurement' });
    expect(flyout.className).toContain('sidebar-flyout');
    fireEvent.click(screen.getByRole('link', { name: /^Bills\b/ }));
    expect(accountingState.setCurrentView).toHaveBeenCalledWith('bills', {
      tab: 'bills',
      filter: 'open',
    });
  });

  it('shows Pin/Rename/Move actions on right-click and pins an unpinned module everywhere it is listed', () => {
    const { unmount } = render(<SidebarNavigator />);

    fireEvent.click(screen.getByRole('button', { name: 'Expand Procurement modules' }));
    const billsLink = screen.getByRole('link', { name: /^Bills\b/ });
    fireEvent.contextMenu(billsLink);

    const menu = screen.getByRole('menu', { name: 'Bills actions' });
    expect(within(menu).getByRole('menuitem', { name: 'Pin' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Rename' })).toBeInTheDocument();
    // Bills is the first Procurement module: up is disabled, down is not
    expect(within(menu).getByRole('menuitem', { name: 'Move up' })).toBeDisabled();
    expect(within(menu).getByRole('menuitem', { name: 'Move down' })).toBeEnabled();
    // Right-click does not navigate
    expect(accountingState.setCurrentView).not.toHaveBeenCalledWith('bills', expect.anything());

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Pin' }));
    expect(screen.queryByRole('menu', { name: 'Bills actions' })).toBeNull();

    // Bills now also appears in the Pinned section, one click away
    const pinnedGroup = screen.getByRole('group', { name: 'Pinned' });
    expect(within(pinnedGroup).getByRole('link', { name: /^Bills\b/ })).toBeInTheDocument();
    expect(navIds(pinnedGroup)).toContain('bills');
    expect(storedCustomization().pinned).toEqual(
      expect.arrayContaining([{ kind: 'module', id: 'bills', hubId: 'hub-purchasing-suppliers' }])
    );

    // Pin survives a remount because it is persisted to localStorage
    unmount();
    render(<SidebarNavigator />);
    expect(
      within(screen.getByRole('group', { name: 'Pinned' })).getByRole('link', {
        name: /^Bills\b/,
      })
    ).toBeInTheDocument();
  });

  it('unpins a default pinned module from the pinned row right-click menu', () => {
    render(<SidebarNavigator />);

    const invoicesLink = screen.getByRole('link', { name: /Invoices & A\/R/ });
    fireEvent.contextMenu(invoicesLink);

    const menu = screen.getByRole('menu', { name: /Invoices & A\/R actions/ });
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Unpin' }));

    expect(screen.queryByRole('link', { name: /Invoices & A\/R/ })).toBeNull();
    expect(navIds(screen.getByRole('group', { name: 'Pinned' }))).toEqual([
      'quick-print',
      'contracts',
    ]);
    expect(storedCustomization().pinned).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'invoices' })])
    );
  });

  it('renames a sidebar item via the dialog, persists it, and restores the default when cleared', () => {
    render(<SidebarNavigator />);

    fireEvent.contextMenu(screen.getByRole('link', { name: 'Dashboard' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));

    const dialog = screen.getByRole('dialog', { name: 'Rename item' });
    const input = within(dialog).getByLabelText(/Name for/);
    expect(input).toHaveValue('Dashboard');

    fireEvent.change(input, { target: { value: '  Home Base  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(screen.getByRole('link', { name: 'Home Base' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Dashboard' })).toBeNull();
    expect(storedCustomization().labels).toEqual({ 'global:dashboard': 'Home Base' });

    // Renaming back to empty restores the original label
    fireEvent.contextMenu(screen.getByRole('link', { name: 'Home Base' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const dialogAgain = screen.getByRole('dialog', { name: 'Rename item' });
    fireEvent.change(within(dialogAgain).getByLabelText(/Name for/), {
      target: { value: '' },
    });
    fireEvent.click(within(dialogAgain).getByRole('button', { name: 'Save' }));

    expect(screen.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument();
    expect(storedCustomization().labels).toEqual({});
  });

  it('cancels rename without changing the label', () => {
    render(<SidebarNavigator />);

    fireEvent.contextMenu(screen.getByRole('link', { name: 'Dashboard' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const dialog = screen.getByRole('dialog', { name: 'Rename item' });
    fireEvent.change(within(dialog).getByLabelText(/Name for/), {
      target: { value: 'Nope' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Rename item' })).toBeNull();
    expect(storedCustomization().labels).toEqual({});
  });

  it('moves hubs up/down and modules within their hub, disabling moves at the ends', () => {
    render(<SidebarNavigator />);
    const hubsGroup = screen.getByRole('group', { name: 'Business Hubs' });

    // Customers is the second hub: Move up swaps it with Sales
    fireEvent.contextMenu(screen.getByRole('link', { name: /^Customers/ }));
    let menu = screen.getByRole('menu', { name: 'Customers actions' });
    expect(within(menu).getByRole('menuitem', { name: 'Move up' })).toBeEnabled();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move up' }));
    expect(navIds(hubsGroup).slice(0, 2)).toEqual(['hub-customers', 'hub-customers-sales']);

    // Customers is now first: Move up is disabled on reopen
    fireEvent.contextMenu(screen.getByRole('link', { name: /^Customers/ }));
    menu = screen.getByRole('menu', { name: 'Customers actions' });
    expect(within(menu).getByRole('menuitem', { name: 'Move up' })).toBeDisabled();
    fireEvent.keyDown(window, { key: 'Escape' });

    // Move a module up within its hub's dropdown list
    fireEvent.click(screen.getByRole('button', { name: 'Expand Procurement modules' }));
    const modulesGroup = screen.getByRole('group', { name: 'Procurement modules' });
    expect(navIds(modulesGroup).slice(0, 2)).toEqual(['bills', 'purchase-orders']);

    fireEvent.contextMenu(screen.getByRole('link', { name: /^Purchase Orders/ }));
    menu = screen.getByRole('menu', { name: 'Purchase Orders actions' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move up' }));

    expect(navIds(modulesGroup).slice(0, 2)).toEqual(['purchase-orders', 'bills']);
    const stored = storedCustomization() as { moduleOrders: Record<string, string[]> };
    expect(stored.moduleOrders['hub-purchasing-suppliers']?.slice(0, 2)).toEqual([
      'purchase-orders',
      'bills',
    ]);
  });

  it('moves items within the Pinned section and disables Move down at the end', () => {
    render(<SidebarNavigator />);
    const pinnedGroup = screen.getByRole('group', { name: 'Pinned' });
    expect(navIds(pinnedGroup)).toEqual(['quick-print', 'invoices', 'contracts']);

    fireEvent.contextMenu(screen.getByRole('link', { name: /Printing Contracts/ }));
    const menu = screen.getByRole('menu', { name: /Printing Contracts actions/ });
    expect(within(menu).getByRole('menuitem', { name: 'Move down' })).toBeDisabled();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move up' }));

    expect(navIds(pinnedGroup)).toEqual(['quick-print', 'contracts', 'invoices']);
  });

  it('supports the right-click menu from the collapsed rail and moves the hub there', () => {
    const { rerender } = render(<SidebarNavigator />);

    accountingState.isSidebarCollapsed = true;
    rerender(<SidebarNavigator />);

    const collapsedProcurement = screen.getByRole('link', {
      name: /Procurement: 1 items needing attention/,
    });
    fireEvent.contextMenu(collapsedProcurement);
    const menu = screen.getByRole('menu', { name: /Procurement actions/ });
    // Procurement can be pinned from the rail too (it is not pinned by default)
    expect(within(menu).getByRole('menuitem', { name: 'Pin' })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move down' }));

    accountingState.isSidebarCollapsed = false;
    rerender(<SidebarNavigator />);
    const order = navIds(screen.getByRole('group', { name: 'Business Hubs' }));
    expect(order.indexOf('hub-purchasing-suppliers')).toBe(
      order.indexOf('hub-inventory-materials') + 1
    );
  });

  it('closes the context menu on Escape and on an outside click', () => {
    render(<SidebarNavigator />);

    fireEvent.contextMenu(screen.getByRole('link', { name: 'Dashboard' }));
    expect(screen.getByRole('menu', { name: 'Dashboard actions' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Dashboard actions' })).toBeNull();

    fireEvent.contextMenu(screen.getByRole('link', { name: 'Dashboard' }));
    expect(screen.getByRole('menu', { name: 'Dashboard actions' })).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu', { name: 'Dashboard actions' })).toBeNull();
  });

  it('keeps company and financial-year context out of both desktop and mobile drawer sidebar footers', () => {
    accountingState.isMobileDrawerOpen = true;
    const { container } = render(<SidebarNavigator />);

    // Tablet drawer: scrim is transparent at >=600px so the pushed main
    // content behind it is not dimmed (click-outside still closes).
    expect(screen.getByRole('dialog', { name: 'Navigation menu' })).toBeInTheDocument();
    expect(container.querySelector('[class*="min-[600px]:bg-transparent"]')).not.toBeNull();

    // Neither the desktop sidebar nor the small-device drawer renders Company or FY switchers.
    expect(screen.queryByRole('button', { name: /Year 2 · FY26/ })).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Click to switch organisation/ })
    ).toBeNull();
    expect(screen.queryByText('Prime Printing Ltd')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Collapse sidebar' })).toBeNull();
    expect(screen.getAllByText('© 2026 Printing System').length).toBeGreaterThanOrEqual(1);
  });
});
