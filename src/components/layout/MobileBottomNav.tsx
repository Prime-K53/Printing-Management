import React, { useState } from 'react';
import {
  Home,
  Menu,
  Package,
  Plus,
  Receipt,
  Users,
  FileText,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { canAccessView } from '../../config/viewPermissions';
import { useNavigationBadges } from '../../hooks/useNavigationBadges';
import { MobileQuickCreateSheet } from './MobileQuickCreateSheet';

interface MobileBottomNavProps {
  isAllNavOpen: boolean;
  onToggleAllNav: () => void;
  onNavigateView?: () => void;
}

interface PrimaryNavDestination {
  key: string;
  label: string;
  viewId: string;
  matchViews: string[];
  icon: React.ComponentType<{ className?: string; strokeWidth?: number; 'aria-hidden'?: boolean }>;
  badgeCount?: number | null;
  badgeWarning?: boolean;
}

/**
 * Dedicated mobile & tablet bottom navigation bar (< 1200px).
 * Matches the 4-destination + centered elevated gold "+" quick-create bar
 * (Home, Sales, +, Stock, More).
 */
export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  isAllNavOpen,
  onToggleAllNav,
  onNavigateView,
}) => {
  const { currentView, setCurrentView } = useAccounting();
  const { permissions = [] } = useAuth();
  const badges = useNavigationBadges(currentView);
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);

  const homeDest: PrimaryNavDestination = {
    key: 'home',
    label: 'Home',
    viewId: 'dashboard',
    matchViews: ['dashboard', 'workflow'],
    icon: Home,
  };

  const salesDest: PrimaryNavDestination = canAccessView('invoices', permissions)
    ? {
        key: 'sales',
        label: 'Sales',
        viewId: 'invoices',
        matchViews: ['invoices', 'quotes', 'estimates', 'sales-orders', 'payments', 'credit-memos', 'recurring'],
        icon: Receipt,
        badgeCount:
          badges.overdueInvoices && badges.overdueInvoices > 0
            ? badges.overdueInvoices
            : badges.openInvoices,
        badgeWarning: Boolean(badges.overdueInvoices && badges.overdueInvoices > 0),
      }
    : canAccessView('quotes', permissions)
      ? {
          key: 'sales',
          label: 'Sales',
          viewId: 'quotes',
          matchViews: ['quotes', 'estimates', 'sales-orders'],
          icon: FileText,
        }
      : {
          key: 'sales',
          label: 'Clients',
          viewId: 'customers',
          matchViews: ['customers'],
          icon: Users,
        };

  const stockDest: PrimaryNavDestination = canAccessView('inventory', permissions)
    ? {
        key: 'stock',
        label: 'Stock',
        viewId: 'inventory',
        matchViews: ['inventory', 'inventory-operations', 'lots'],
        icon: Package,
        badgeCount: badges.lowStock,
        badgeWarning: Boolean(badges.lowStock && badges.lowStock > 0),
      }
    : {
        key: 'stock',
        label: 'Stock',
        viewId: 'inventory-operations',
        matchViews: ['inventory-operations', 'lots'],
        icon: Package,
      };

  const leftDestinations: PrimaryNavDestination[] = [
    homeDest,
    ...(canAccessView(salesDest.viewId, permissions) ? [salesDest] : []),
  ];

  const rightDestinations: PrimaryNavDestination[] = [
    ...(canAccessView(stockDest.viewId, permissions) ? [stockDest] : []),
  ];

  const allPrimary = [...leftDestinations, ...rightDestinations];
  const isAnyPrimaryActive = allPrimary.some(dest => dest.matchViews.includes(currentView));

  const renderNavItem = (dest: PrimaryNavDestination) => {
    const Icon = dest.icon;
    const isActive = !isAllNavOpen && dest.matchViews.includes(currentView);
    const count = typeof dest.badgeCount === 'number' && dest.badgeCount > 0 ? dest.badgeCount : 0;

    return (
      <button
        key={dest.key}
        type="button"
        data-mobile-tab={dest.key}
        aria-current={isActive ? 'page' : undefined}
        aria-label={count > 0 ? `${dest.label}: ${count}` : dest.label}
        className={`mobile-bottom-nav-item${isActive ? ' is-active' : ''}`}
        onClick={() => {
          setQuickCreateOpen(false);
          onNavigateView?.();
          setCurrentView(dest.viewId);
        }}
      >
        <span className="mobile-bottom-nav-icon-wrap">
          <Icon className="mobile-bottom-nav-icon" strokeWidth={isActive ? 2.15 : 1.75} aria-hidden />
          {count > 0 && (
            <span
              className={`mobile-bottom-nav-badge${dest.badgeWarning ? ' is-warning' : ''}`}
              aria-hidden="true"
            >
              {count > 99 ? '99+' : count}
            </span>
          )}
        </span>
        <span className="mobile-bottom-nav-label">{dest.label}</span>
      </button>
    );
  };

  return (
    <>
      <nav
        id="mobile-bottom-nav"
        aria-label="Mobile primary navigation"
        className="mobile-bottom-nav no-print min-[1200px]:hidden"
      >
        {leftDestinations.map(renderNavItem)}

        <div className="mobile-bottom-nav-fab-slot">
          <button
            type="button"
            data-mobile-tab="quick-create"
            aria-label="Quick create transaction"
            aria-expanded={quickCreateOpen}
            className="mobile-bottom-nav-fab"
            onClick={() => {
              if (isAllNavOpen) onNavigateView?.();
              setQuickCreateOpen(prev => !prev);
            }}
          >
            <Plus className="h-6 w-6" strokeWidth={2.25} aria-hidden="true" />
          </button>
        </div>

        {rightDestinations.map(renderNavItem)}

        <button
          type="button"
          data-mobile-tab="more"
          aria-controls="mobile-navigation-overlay"
          aria-expanded={isAllNavOpen}
          aria-label={isAllNavOpen ? 'Close workspace directory' : 'More workspaces and settings'}
          className={`mobile-bottom-nav-item${
            isAllNavOpen || !isAnyPrimaryActive ? ' is-active' : ''
          }`}
          onClick={() => {
            setQuickCreateOpen(false);
            onToggleAllNav();
          }}
        >
          <span className="mobile-bottom-nav-icon-wrap">
            <Menu
              className="mobile-bottom-nav-icon"
              strokeWidth={isAllNavOpen || !isAnyPrimaryActive ? 2.15 : 1.75}
              aria-hidden
            />
          </span>
          <span className="mobile-bottom-nav-label">More</span>
        </button>
      </nav>

      <MobileQuickCreateSheet
        open={quickCreateOpen}
        onClose={() => setQuickCreateOpen(false)}
      />
    </>
  );
};

