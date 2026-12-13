import React from 'react';
import {
  LayoutDashboard,
  LayoutGrid,
  Package,
  Printer,
  Receipt,
  Users,
  FileText,
  Calendar,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { canAccessView } from '../../config/viewPermissions';
import { useNavigationBadges } from '../../hooks/useNavigationBadges';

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
 * Dedicated mobile bottom navigation bar (< 600px).
 * Exposes high-frequency authorized ERP destinations without inventing new
 * modules, plus the full searchable Hubs/Modules directory trigger.
 */
export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  isAllNavOpen,
  onToggleAllNav,
  onNavigateView,
}) => {
  const { currentView, setCurrentView } = useAccounting();
  const { permissions = [] } = useAuth();
  const badges = useNavigationBadges(currentView);

  const salesDest: PrimaryNavDestination = canAccessView('invoices', permissions)
    ? {
        key: 'sales',
        label: 'Invoices',
        viewId: 'invoices',
        matchViews: ['invoices', 'payments', 'credit-memos', 'recurring'],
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
          label: 'Quotes',
          viewId: 'quotes',
          matchViews: ['quotes', 'estimates', 'sales-orders'],
          icon: FileText,
        }
      : {
          key: 'sales',
          label: 'Customers',
          viewId: 'customers',
          matchViews: ['customers'],
          icon: Users,
        };

  const productionDest: PrimaryNavDestination = canAccessView('quick-print', permissions)
    ? {
        key: 'production',
        label: 'Print',
        viewId: 'quick-print',
        matchViews: ['quick-print', 'work-orders'],
        icon: Printer,
        badgeCount: badges.activeQuickJobs,
      }
    : canAccessView('examinations', permissions)
      ? {
          key: 'production',
          label: 'Exams',
          viewId: 'examinations',
          matchViews: ['examinations', 'contracts'],
          icon: Printer,
          badgeCount: badges.readyExams,
        }
      : {
          key: 'production',
          label: 'Schedule',
          viewId: 'production-schedule',
          matchViews: ['production-schedule'],
          icon: Calendar,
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
        label: 'Stock Ops',
        viewId: 'inventory-operations',
        matchViews: ['inventory-operations', 'lots'],
        icon: Package,
      };

  const primaryDestinations: PrimaryNavDestination[] = [
    {
      key: 'home',
      label: 'Home',
      viewId: 'dashboard',
      matchViews: ['dashboard', 'workflow'],
      icon: LayoutDashboard,
    },
    ...(canAccessView(salesDest.viewId, permissions) ? [salesDest] : []),
    ...(canAccessView(productionDest.viewId, permissions) ? [productionDest] : []),
    ...(canAccessView(stockDest.viewId, permissions) ? [stockDest] : []),
  ];

  const isAnyPrimaryActive = primaryDestinations.some(dest =>
    dest.matchViews.includes(currentView)
  );

  return (
    <nav
      id="mobile-bottom-nav"
      aria-label="Mobile primary navigation"
      className="mobile-bottom-nav no-print min-[600px]:hidden"
    >
      {primaryDestinations.map(dest => {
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
              onNavigateView?.();
              setCurrentView(dest.viewId);
            }}
          >
            <span className="mobile-bottom-nav-icon-wrap">
              <Icon className="mobile-bottom-nav-icon" strokeWidth={isActive ? 2.2 : 1.85} aria-hidden />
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
      })}

      <button
        type="button"
        data-mobile-tab="hubs"
        aria-controls="mobile-navigation-overlay"
        aria-expanded={isAllNavOpen}
        aria-label={isAllNavOpen ? 'Close all hubs and modules' : 'Browse all hubs and modules'}
        className={`mobile-bottom-nav-item${
          isAllNavOpen || !isAnyPrimaryActive ? ' is-active' : ''
        }`}
        onClick={onToggleAllNav}
      >
        <span className="mobile-bottom-nav-icon-wrap">
          <LayoutGrid
            className="mobile-bottom-nav-icon"
            strokeWidth={isAllNavOpen || !isAnyPrimaryActive ? 2.2 : 1.85}
            aria-hidden
          />
        </span>
        <span className="mobile-bottom-nav-label">Hubs</span>
      </button>
    </nav>
  );
};
