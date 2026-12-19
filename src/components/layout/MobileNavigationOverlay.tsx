import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  Download,
  LogOut,
  Moon,
  Pin,
  Search,
  Settings,
  Shield,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { useNavigationBadges } from '../../hooks/useNavigationBadges';
import {
  displayLabel,
  orderByIds,
  useSidebarCustomization,
} from '../../hooks/useSidebarCustomization';
import {
  getAuthorizedGlobalItems,
  getAuthorizedHubs,
  getHubActionableBadgeCount,
  resolveHubForView,
  resolveModuleBadge,
  searchNavigation,
  type BusinessHubDefinition,
  type HubModuleDefinition,
} from '../../config/navigationConfig';
import { QUICK_ACTIONS, type HeaderActionId } from '../../config/navigation';
import type { WorkspaceRouteQuery } from '../../routing/workspaceRoutes';
import { FinancialYearSwitcher } from './header/FinancialYearSwitcher';
import { settingsApi } from '../../services/settingsApi';
import { requestInstall, useInstaller } from '../../pwa/installer';
import { preloadViewModule } from '../../routing/lazyViews';

interface MobileNavigationOverlayProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Full-screen searchable mobile & tablet navigation directory (< 1200px).
 * Exposes all authorized hubs, modules, pinned shortcuts, quick actions,
 * fiscal year context, and global record search without hiding features.
 */
export const MobileNavigationOverlay: React.FC<MobileNavigationOverlayProps> = ({
  open,
  onClose,
}) => {
  const {
    currentView,
    setCurrentView,
    companyProfile,
    updateCompanyProfile,
    setIsCommandPaletteOpen,
    setIsNewInvoiceOpen,
    setNewInvoiceMode,
    setIsReceivePaymentOpen,
    setIsEnterBillOpen,
    setIsWriteCheckOpen,
    setIsJournalEntryOpen,
    setIsOcrScannerOpen,
    setIsPosModalOpen,
  } = useAccounting();
  const { user, activeCompany, permissions = [], logout } = useAuth();
  const badges = useNavigationBadges(currentView);
  const { customization } = useSidebarCustomization();
  const { installed: appInstalled } = useInstaller();

  const [query, setQuery] = useState('');
  const [expandedHubIds, setExpandedHubIds] = useState<ReadonlySet<string>>(new Set());
  const [fyOpen, setFyOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);

  const activeHubMatch = useMemo(() => resolveHubForView(currentView), [currentView]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setFyOpen(false);
      return;
    }
    if (activeHubMatch?.hub.id) {
      setExpandedHubIds(prev => {
        if (prev.has(activeHubMatch.hub.id)) return prev;
        const next = new Set(prev);
        next.add(activeHubMatch.hub.id);
        return next;
      });
    }
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 40);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, activeHubMatch?.hub.id, onClose]);

  const authorizedGlobals = useMemo(
    () => orderByIds(getAuthorizedGlobalItems(permissions), customization.globalOrder),
    [permissions, customization.globalOrder]
  );

  const authorizedHubs = useMemo(
    () => orderByIds(getAuthorizedHubs(permissions), customization.hubOrder),
    [permissions, customization.hubOrder]
  );

  const searchResults = useMemo(
    () => (query.trim() ? searchNavigation(query, permissions) : []),
    [query, permissions]
  );

  const pinnedModules = useMemo(() => {
    const items: Array<{ label: string; viewId: string; queryParams?: WorkspaceRouteQuery; icon: HubModuleDefinition['icon'] }> = [];
    for (const ref of customization.pinned) {
      if (ref.kind === 'module') {
        const hub = authorizedHubs.find(h => (ref.hubId ? h.id === ref.hubId : h.modules.some(m => m.id === ref.id)));
        const mod = hub?.modules.find(m => m.id === ref.id);
        if (hub && mod) {
          items.push({
            label: displayLabel(customization, { kind: 'module', id: mod.id, hubId: hub.id }, mod.label),
            viewId: mod.routeViewId,
            queryParams: mod.queryParams,
            icon: mod.icon,
          });
        }
      } else if (ref.kind === 'global') {
        const item = authorizedGlobals.find(g => g.id === ref.id);
        if (item) {
          items.push({
            label: displayLabel(customization, { kind: 'global', id: item.id }, item.label),
            viewId: item.routeViewId,
            icon: item.icon,
          });
        }
      } else {
        const hub = authorizedHubs.find(h => h.id === ref.id);
        if (hub) {
          items.push({
            label: displayLabel(customization, { kind: 'hub', id: hub.id }, hub.title),
            viewId: hub.id,
            icon: hub.icon,
          });
        }
      }
    }
    return items;
  }, [customization, authorizedHubs, authorizedGlobals]);

  if (!open) return null;

  const navigate = (viewId: string, queryParams?: WorkspaceRouteQuery) => {
    setCurrentView(viewId, queryParams);
    onClose();
  };

  const triggerQuickAction = (action: HeaderActionId) => {
    onClose();
    switch (action) {
      case 'activities.pos':
        setIsPosModalOpen(true);
        return;
      case 'activities.invoice':
        setIsNewInvoiceOpen(true);
        return;
      case 'activities.quote':
        setNewInvoiceMode('quote');
        setIsNewInvoiceOpen(true);
        return;
      case 'activities.receive-payment':
        setIsReceivePaymentOpen(true);
        return;
      case 'activities.enter-bill':
        setIsEnterBillOpen(true);
        return;
      case 'activities.write-check':
        setIsWriteCheckOpen(true);
        return;
      case 'activities.payroll':
        setCurrentView('payroll');
        return;
      case 'ai.ocr':
        setIsOcrScannerOpen(true);
        return;
      case 'banking.reconcile':
        setCurrentView('reconciliation');
        return;
      case 'edit.journal':
        setIsJournalEntryOpen(true);
        return;
      default:
        return;
    }
  };

  const toggleHub = (hubId: string) => {
    setExpandedHubIds(prev => {
      const next = new Set(prev);
      if (next.has(hubId)) next.delete(hubId);
      else next.add(hubId);
      return next;
    });
  };

  const orderedModules = (hub: BusinessHubDefinition) =>
    orderByIds(hub.modules, customization.moduleOrders[hub.id]);

  return (
    <div
      id="mobile-navigation-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="All workspaces and modules"
      className="mobile-nav-overlay no-print min-[1200px]:hidden"
    >
      <div className="mobile-nav-overlay-header">
        <div className="min-w-0">
          <h2 className="mobile-nav-overlay-title">Workspaces &amp; Modules</h2>
          <p className="mobile-nav-overlay-subtitle">Search any hub, report, or quick action</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="mobile-nav-close-btn"
          aria-label="Close workspace directory"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>

      <div className="mobile-nav-search-bar">
        <div className="mobile-nav-search-input-wrap">
          <Search className="mobile-nav-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Filter hubs, modules, reports…"
            aria-label="Search hubs and modules"
            className="mobile-nav-search-input"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="mobile-nav-search-clear"
              aria-label="Clear filter"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="mobile-nav-utility-row">
          <button
            type="button"
            className="mobile-nav-command-btn"
            onClick={() => {
              onClose();
              setIsCommandPaletteOpen(true);
            }}
          >
            <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Global Record Search</span>
          </button>

          <FinancialYearSwitcher
            open={fyOpen}
            onOpenChange={setFyOpen}
            variant="header"
            placement="bottom"
            align="end"
          />
        </div>
      </div>

      <div className="mobile-nav-overlay-body">
        {query.trim() ? (
          <section aria-label="Filtered navigation results" className="mobile-nav-section">
            <div className="mobile-nav-section-heading">
              Matching Destinations ({searchResults.length})
            </div>
            {searchResults.length === 0 ? (
              <div className="mobile-nav-empty">
                No module matches &ldquo;{query.trim()}&rdquo;. Try Global Record Search above to search invoices, customers, or jobs.
              </div>
            ) : (
              <div className="mobile-nav-result-list">
                {searchResults.map(res => {
                  const Icon = res.icon;
                  const isActive = currentView === res.routeViewId;
                  return (
                    <button
                      key={`${res.kind}-${res.id}`}
                      type="button"
                      onMouseEnter={() => preloadViewModule(res.routeViewId)}
                      onFocus={() => preloadViewModule(res.routeViewId)}
                      onClick={() => navigate(res.routeViewId, res.queryParams)}
                      className={`mobile-nav-module-card${isActive ? ' is-active' : ''}`}
                    >
                      <span className="mobile-nav-module-icon-box">
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span className="min-w-0 flex-1 text-left">
                        <span className="block truncate text-sm font-semibold">{res.label}</span>
                        <span className="block truncate text-xs opacity-70">
                          {res.parentHubTitle ? `${res.parentHubTitle} · ` : ''}
                          {res.description}
                        </span>
                      </span>
                      <ArrowUpRight className="h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        ) : (
          <>
            <section aria-label="Quick create actions" className="mobile-nav-section">
              <div className="mobile-nav-section-heading">Quick Actions</div>
              <div className="mobile-nav-quick-grid">
                {QUICK_ACTIONS.slice(0, 6).map(action => {
                  const Icon = action.icon;
                  return (
                    <button
                      key={action.id}
                      type="button"
                      onClick={() => triggerQuickAction(action.action)}
                      className="mobile-nav-quick-chip"
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{action.shortLabel}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            {pinnedModules.length > 0 && (
              <section aria-label="Pinned workspaces" className="mobile-nav-section">
                <div className="mobile-nav-section-heading">
                  <Pin className="h-3 w-3" aria-hidden="true" />
                  <span>Pinned</span>
                </div>
                <div className="mobile-nav-quick-grid">
                  {pinnedModules.map(item => {
                    const Icon = item.icon;
                    const isActive = currentView === item.viewId;
                    return (
                      <button
                        key={`pin-${item.viewId}-${item.label}`}
                        type="button"
                        onMouseEnter={() => preloadViewModule(item.viewId)}
                        onFocus={() => preloadViewModule(item.viewId)}
                        onClick={() => navigate(item.viewId, item.queryParams)}
                        className={`mobile-nav-pill-btn${isActive ? ' is-active' : ''}`}
                      >
                        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {authorizedGlobals.length > 0 && (
              <section aria-label="Global workspace" className="mobile-nav-section">
                <div className="mobile-nav-section-heading">Global Workspace</div>
                <div className="mobile-nav-quick-grid">
                  {authorizedGlobals.map(item => {
                    const Icon = item.icon;
                    const isActive = currentView === item.routeViewId;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => preloadViewModule(item.routeViewId)}
                        onFocus={() => preloadViewModule(item.routeViewId)}
                        onClick={() => navigate(item.routeViewId)}
                        className={`mobile-nav-pill-btn${isActive ? ' is-active' : ''}`}
                      >
                        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            <section aria-label="Business hubs" className="mobile-nav-section">
              <div className="mobile-nav-section-heading">Business Hubs</div>
              <div className="mobile-nav-hub-list">
                {authorizedHubs.map(hub => {
                  const HubIcon = hub.icon;
                  const expanded = expandedHubIds.has(hub.id);
                  const hubBadge = getHubActionableBadgeCount(hub.id, permissions, badges);
                  const title = displayLabel(customization, { kind: 'hub', id: hub.id }, hub.title);
                  const isActiveHub = currentView === hub.id || activeHubMatch?.hub.id === hub.id;

                  return (
                    <div key={hub.id} className={`mobile-nav-hub-card${isActiveHub ? ' is-active' : ''}`}>
                      <div className="mobile-nav-hub-row">
                        <button
                          type="button"
                          onClick={() => navigate(hub.id)}
                          className="mobile-nav-hub-trigger"
                        >
                          <span className="mobile-nav-module-icon-box">
                            <HubIcon className="h-4 w-4" aria-hidden="true" />
                          </span>
                          <span className="min-w-0 flex-1 text-left">
                            <span className="block truncate text-sm font-semibold">{title}</span>
                            <span className="block truncate text-[11px] opacity-70">
                              {hub.modules.length} modules
                            </span>
                          </span>
                          {hubBadge.count > 0 && (
                            <span
                              className={`mobile-nav-count${hubBadge.tone === 'warning' ? ' is-warning' : ''}`}
                            >
                              {hubBadge.count > 99 ? '99+' : hubBadge.count}
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleHub(hub.id)}
                          aria-expanded={expanded}
                          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${title} modules`}
                          className="mobile-nav-hub-chevron-btn"
                        >
                          <ChevronDown
                            className={`h-4 w-4 transition-transform${expanded ? ' rotate-180' : ''}`}
                            aria-hidden="true"
                          />
                        </button>
                      </div>

                      {expanded && (
                        <div className="mobile-nav-hub-modules">
                          {orderedModules(hub).map(mod => {
                            const ModIcon = mod.icon;
                            const badge = resolveModuleBadge(mod, badges);
                            const isActive =
                              currentView === mod.routeViewId ||
                              (mod.routeAliases?.includes(currentView) ?? false);
                            const modLabel = displayLabel(
                              customization,
                              { kind: 'module', id: mod.id, hubId: hub.id },
                              mod.label
                            );

                            return (
                              <button
                                key={mod.id}
                                type="button"
                                onMouseEnter={() => preloadViewModule(mod.routeViewId)}
                                onFocus={() => preloadViewModule(mod.routeViewId)}
                                onClick={() => navigate(mod.routeViewId, mod.queryParams)}
                                className={`mobile-nav-subitem${isActive ? ' is-active' : ''}`}
                              >
                                <ModIcon className="h-4 w-4 shrink-0 opacity-80" aria-hidden="true" />
                                <span className="min-w-0 flex-1 truncate text-left">{modLabel}</span>
                                {badge && (
                                  <span
                                    className={`mobile-nav-count${badge.isWarning ? ' is-warning' : ''}`}
                                  >
                                    {badge.count > 99 ? '99+' : badge.count}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            <section aria-label="Account and preferences" className="mobile-nav-section">
              <div className="mobile-nav-section-heading">Account &amp; Preferences</div>
              <div className="mobile-nav-account-card">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-[var(--text)]">
                      {user?.displayName || user?.username || 'Signed-in user'}
                    </div>
                    <div className="truncate text-xs opacity-70">
                      {activeCompany?.name || companyProfile.name || 'Prime Printing'}
                      {activeCompany?.role ? ` · ${activeCompany.role}` : ''}
                    </div>
                  </div>
                </div>
                <div className="mobile-nav-account-actions">
                  <button
                    type="button"
                    onClick={() => {
                      const nextTheme = companyProfile.theme === 'dark' ? 'light' : 'dark';
                      updateCompanyProfile({ theme: nextTheme });
                      void settingsApi.updateSection('appearance', { theme: nextTheme }).catch(() => {});
                    }}
                    className="mobile-nav-pill-btn"
                  >
                    {companyProfile.theme === 'dark' ? (
                      <Sun className="h-4 w-4 shrink-0" aria-hidden="true" />
                    ) : (
                      <Moon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate">
                      {companyProfile.theme === 'dark' ? 'Light Mode' : 'Dark Mode'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('settings')}
                    className="mobile-nav-pill-btn"
                  >
                    <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">Settings</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('access-control')}
                    className="mobile-nav-pill-btn"
                  >
                    <Shield className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">Permissions</span>
                  </button>
                  {!appInstalled && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        void requestInstall();
                      }}
                      className="mobile-nav-pill-btn"
                    >
                      <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">Install App</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      void logout();
                    }}
                    className="mobile-nav-pill-btn text-rose-600 dark:text-rose-400"
                  >
                    <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">Sign Out</span>
                  </button>
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
};
