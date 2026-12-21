import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Building2,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileText,
  Gift,
  Landmark,
  Package,
  RefreshCw,
  Search,
  Server,
  Settings,
  ShieldCheck,
  ShoppingBag,
  TrendingUp,
  X,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { appDialog } from '../../design-system';
import {
  MasterSettingsBundle,
  MasterSettingsSectionKey,
  SETTINGS_CATEGORIES,
  SettingsCategoryId,
  SettingsDestinationId,
} from '../../shared/settingsSchema';
import { getOwnershipMeta } from '../../shared/settingsOwnership';
import { MasterSettingsPayload, settingsApi } from '../../services/settingsApi';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { Button, ErrorState, LoadingState, PageHeader, PageShell, StatusBadge } from '../common/ui';

const AiIntelligencePanels = lazyWithRetry(() =>
  import('./settings/AiIntelligencePanels').then(m => ({ default: m.AiIntelligencePanels }))
);
const DocumentsAutomationPanels = lazyWithRetry(() =>
  import('./settings/DocumentsAutomationPanels').then(m => ({ default: m.DocumentsAutomationPanels }))
);
const FinancialPanels = lazyWithRetry(() =>
  import('./settings/FinancialPanels').then(m => ({ default: m.FinancialPanels }))
);
const GovernanceAndSystemPanels = lazyWithRetry(() =>
  import('./settings/GovernanceAndSystemPanels').then(m => ({ default: m.GovernanceAndSystemPanels }))
);
const InventoryAndProductionPanels = lazyWithRetry(() =>
  import('./settings/InventoryAndProductionPanels').then(m => ({ default: m.InventoryAndProductionPanels }))
);
const OrgAndAccountPanels = lazyWithRetry(() =>
  import('./settings/OrgAndAccountPanels').then(m => ({ default: m.OrgAndAccountPanels }))
);
const PricingProfitabilityPanels = lazyWithRetry(() =>
  import('./settings/PricingProfitabilityPanels').then(m => ({ default: m.PricingProfitabilityPanels }))
);
const ReferralProgramPanels = lazyWithRetry(() =>
  import('./settings/ReferralProgramPanels').then(m => ({ default: m.ReferralProgramPanels }))
);
const SalesAndCustomerPanels = lazyWithRetry(() =>
  import('./settings/SalesAndCustomerPanels').then(m => ({ default: m.SalesAndCustomerPanels }))
);
import {
  OwnershipMetadataBanner,
  SettingsDirtyProvider,
  SettingsPanelProps,
} from './settings/SettingsSectionShell';

const CATEGORY_ICONS: Record<SettingsCategoryId, React.ElementType> = {
  '01_account_organization': Building2,
  '02_financial_management': Landmark,
  '03_sales_customer': ShoppingBag,
  '04_inventory_production': Package,
  '05_pricing_profitability': TrendingUp,
  '06_documents_automation': FileText,
  '07_referral_program': Gift,
  '08_ai_intelligence': Cpu,
  '09_governance_security': ShieldCheck,
  '10_system_administration': Server,
};

export const SettingsView: React.FC = () => {
  const {
    triggerShortcutNotice,
    refreshMasterSettings,
    requestedSettingsDestination,
    clearRequestedSettingsDestination,
  } = useAccounting();
  const { activeCompany, hasPermission, refreshStatus } = useAuth();
  const canEdit = hasPermission('companies:settings:write');

  // Seed from the tenant-scoped cache so repeat visits paint instantly; the
  // background refetch in `loadSettings` still runs but never overwrites
  // unsaved edits (dirty guard below).
  const initialCache = useMemo(
    () => getViewCache<MasterSettingsPayload>('settings:payload', activeCompany?.id),
    [activeCompany?.id]
  );
  const [payload, setPayload] = useState<MasterSettingsPayload | null>(() => initialCache ?? null);
  const [loading, setLoading] = useState(() => !initialCache);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingSection, setSavingSection] = useState<string | null>(null);

  const [activeDestId, setActiveDestId] = useState<SettingsDestinationId>('organization_profile');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<SettingsCategoryId | 'all'>('all');
  const [expandedCategories, setExpandedCategories] = useState<Set<SettingsCategoryId>>(
    () => new Set(SETTINGS_CATEGORIES.map(c => c.id))
  );

  // Track unsaved changes across any mounted SectionSaveBar or custom settings form
  const dirtyKeysRef = useRef<Set<string>>(new Set());
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  const reportDirtyKey = useCallback((key: string, dirty: boolean) => {
    const set = dirtyKeysRef.current;
    const prevSize = set.size;
    if (dirty) set.add(key);
    else set.delete(key);
    if ((set.size > 0) !== (prevSize > 0)) {
      setHasUnsavedChanges(set.size > 0);
    }
  }, []);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsavedChanges]);

  const confirmNavigationIfDirty = useCallback(async (): Promise<boolean> => {
    if (!hasUnsavedChanges) return true;
    return appDialog.confirm({
      title: 'Unsaved Configuration Changes',
      message: 'You have unsaved settings in this destination. Discard changes and switch destinations?',
      confirmLabel: 'Discard Changes',
      cancelLabel: 'Stay Here',
      destructive: true,
    });
  }, [hasUnsavedChanges]);

  const selectDestination = useCallback(
    async (destId: SettingsDestinationId) => {
      if (destId === activeDestId) return;
      const ok = await confirmNavigationIfDirty();
      if (!ok) return;
      dirtyKeysRef.current.clear();
      setHasUnsavedChanges(false);
      setActiveDestId(destId);
      const parentCat = SETTINGS_CATEGORIES.find(cat =>
        cat.destinations.some(d => d.id === destId)
      );
      if (parentCat) {
        setExpandedCategories(prev => new Set(prev).add(parentCat.id));
      }
    },
    [activeDestId, confirmNavigationIfDirty]
  );

  const loadSettings = useCallback(
    async (opts?: { force?: boolean }) => {
      if (opts?.force || !getViewCache('settings:payload', activeCompany?.id)) {
        setLoading(true);
      }
      setLoadError(null);
      try {
        const data = await settingsApi.getAll();
        setViewCache('settings:payload', data, activeCompany?.id);
        // Background refetches must not clobber unsaved form edits; an explicit
        // Reload (force) discards them as before.
        if (opts?.force || dirtyKeysRef.current.size === 0) {
          setPayload(data);
        }
      } catch (err: any) {
        setLoadError(err?.message || 'Unable to load Master Settings Centre configuration');
      } finally {
        setLoading(false);
      }
    },
    [activeCompany?.id]
  );

  useEffect(() => {
    void loadSettings();
  }, [loadSettings, activeCompany?.id]);

  // Honor deep links dispatched via openSettingsDestination(destId)
  useEffect(() => {
    if (!requestedSettingsDestination) return;
    dirtyKeysRef.current.clear();
    setHasUnsavedChanges(false);
    setActiveDestId(requestedSettingsDestination);
    const parentCat = SETTINGS_CATEGORIES.find(cat =>
      cat.destinations.some(d => d.id === requestedSettingsDestination)
    );
    if (parentCat) {
      setExpandedCategories(prev => new Set(prev).add(parentCat.id));
    }
    setSearchQuery('');
    setCategoryFilter('all');
    clearRequestedSettingsDestination();
  }, [requestedSettingsDestination, clearRequestedSettingsDestination]);

  const handleSaveSection = useCallback(
    async <K extends MasterSettingsSectionKey>(
      section: K,
      patch: Partial<MasterSettingsBundle[K]>
    ) => {
      if (!canEdit) return;
      setSavingSection(String(section));
      try {
        const updated = await settingsApi.updateSection(section, patch);
        setPayload(prev => {
          const next = prev ? { ...prev, settings: updated.settings } : prev;
          if (next) setViewCache('settings:payload', next, activeCompany?.id);
          return next;
        });
        await Promise.all([refreshMasterSettings(), refreshStatus()]);
        triggerShortcutNotice('Settings saved to server configuration ledger', 'success');
      } catch (err: any) {
        triggerShortcutNotice(err?.message || 'Failed to save configuration section', 'error');
      } finally {
        setSavingSection(null);
      }
    },
    [canEdit, refreshMasterSettings, refreshStatus, triggerShortcutNotice, activeCompany?.id]
  );

  const totalDestinations = useMemo(
    () => SETTINGS_CATEGORIES.reduce((sum, cat) => sum + cat.destinations.length, 0),
    []
  );

  const filteredCategories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const scoped =
      categoryFilter === 'all'
        ? SETTINGS_CATEGORIES
        : SETTINGS_CATEGORIES.filter(cat => cat.id === categoryFilter);

    if (!q) return scoped;
    return scoped
      .map(cat => ({
        ...cat,
        destinations: cat.destinations.filter(
          d =>
            d.title.toLowerCase().includes(q) ||
            d.summary.toLowerCase().includes(q) ||
            cat.title.toLowerCase().includes(q) ||
            d.keywords.some(k => k.toLowerCase().includes(q)) ||
            String(d.number).padStart(2, '0') === q
        ),
      }))
      .filter(cat => cat.destinations.length > 0);
  }, [searchQuery, categoryFilter]);

  const activeCategory = useMemo(
    () =>
      SETTINGS_CATEGORIES.find(cat => cat.destinations.some(d => d.id === activeDestId)) ||
      SETTINGS_CATEGORIES[0],
    [activeDestId]
  );

  const activeDestination = useMemo(
    () =>
      activeCategory.destinations.find(d => d.id === activeDestId) ||
      activeCategory.destinations[0],
    [activeCategory, activeDestId]
  );

  const toggleCategory = (catId: SettingsCategoryId) => {
    setExpandedCategories(prev => {
      const next = new Set(prev);
      if (next.has(catId)) next.delete(catId);
      else next.add(catId);
      return next;
    });
  };

  const renderPanel = (p: MasterSettingsPayload) => {
    const panelProps: SettingsPanelProps = {
      destinationId: activeDestination.id,
      payload: p,
      canEdit,
      savingSection,
      onSaveSection: handleSaveSection,
      onRefresh: loadSettings,
    };

    switch (activeCategory.id) {
      case '01_account_organization':
        return <OrgAndAccountPanels {...panelProps} />;
      case '02_financial_management':
        return <FinancialPanels {...panelProps} />;
      case '03_sales_customer':
        return <SalesAndCustomerPanels {...panelProps} />;
      case '04_inventory_production':
        return <InventoryAndProductionPanels {...panelProps} />;
      case '05_pricing_profitability':
        return <PricingProfitabilityPanels {...panelProps} />;
      case '06_documents_automation':
        return <DocumentsAutomationPanels {...panelProps} />;
      case '07_referral_program':
        return <ReferralProgramPanels {...panelProps} />;
      case '08_ai_intelligence':
        return <AiIntelligencePanels {...panelProps} />;
      case '09_governance_security':
      case '10_system_administration':
        return <GovernanceAndSystemPanels {...panelProps} />;
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="Master Settings & Configuration Centre"
        subtitle="Authoritative server-backed company, financial, operational, pricing, AI, referral, governance, and system controls."
        icon={<Settings className="h-5 w-5" />}
        actions={
          <div className="flex items-center gap-2">
            {hasUnsavedChanges && (
              <StatusBadge tone="warning" showIcon>
                Unsaved edits
              </StatusBadge>
            )}
            <StatusBadge tone={canEdit ? 'success' : 'warning'} showIcon>
              {canEdit ? 'Admin Write Access' : 'Read-Only Mode'}
            </StatusBadge>
            <Button
              variant="secondary"
              size="sm"
              loading={loading}
              onClick={() => void loadSettings({ force: true })}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              Reload
            </Button>
          </div>
        }
      />

      {loading && !payload ? (
        <LoadingState label="Loading Master Settings Centre..." />
      ) : loadError && !payload ? (
        <ErrorState title="Failed to load settings" message={loadError} onRetry={() => void loadSettings({ force: true })} />
      ) : payload ? (
        <SettingsDirtyProvider value={reportDirtyKey}>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[296px_minmax(0,1fr)]">
            {/* Left Authoritative 10-Category / 36-Destination Navigation Rail */}
            <aside className="space-y-3 rounded-lg border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-slate-900 lg:sticky lg:top-4 lg:max-h-[calc(100vh-8rem)] lg:overflow-y-auto">
              <div className="space-y-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder={`Search ${totalDestinations} destinations...`}
                    aria-label="Search settings destinations"
                    className="app-input pl-8 pr-7 text-xs"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear search"
                      className="absolute top-2 right-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <select
                  aria-label="Filter settings by category"
                  value={categoryFilter}
                  onChange={e => {
                    const next = e.target.value as SettingsCategoryId | 'all';
                    setCategoryFilter(next);
                    if (next !== 'all') {
                      setExpandedCategories(prev => new Set(prev).add(next));
                    }
                  }}
                  className="app-input text-xs"
                >
                  <option value="all">
                    All {SETTINGS_CATEGORIES.length} Categories ({totalDestinations} Destinations)
                  </option>
                  {SETTINGS_CATEGORIES.map(cat => (
                    <option key={cat.id} value={cat.id}>
                      {cat.code} · {cat.title} ({cat.destinations.length})
                    </option>
                  ))}
                </select>
              </div>

              {/* Mobile quick-switcher */}
              <div className="lg:hidden">
                <label className="mb-1 block text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Jump to Destination
                </label>
                <select
                  value={activeDestId}
                  onChange={e => void selectDestination(e.target.value as SettingsDestinationId)}
                  className="app-input text-xs"
                >
                  {SETTINGS_CATEGORIES.map(cat => (
                    <optgroup key={cat.id} label={`${cat.code} · ${cat.title}`}>
                      {cat.destinations.map(dest => (
                        <option key={dest.id} value={dest.id}>
                          {String(dest.number).padStart(2, '0')} · {dest.title}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>

              <nav aria-label="Settings categories" className="hidden space-y-2 lg:block">
                {filteredCategories.map(cat => {
                  const CatIcon = CATEGORY_ICONS[cat.id];
                  const isExpanded =
                    searchQuery.trim().length > 0 ||
                    categoryFilter !== 'all' ||
                    expandedCategories.has(cat.id);
                  const hasActiveChild = cat.destinations.some(d => d.id === activeDestId);

                  return (
                    <div
                      key={cat.id}
                      className="rounded-md border border-slate-200/80 dark:border-white/[0.07]"
                    >
                      <button
                        type="button"
                        onClick={() => toggleCategory(cat.id)}
                        aria-expanded={isExpanded}
                        className={`flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-xs font-semibold transition-colors ${
                          hasActiveChild
                            ? 'bg-brand-50/70 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300'
                            : 'text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-white/[0.04]'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <CatIcon className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate font-mono text-2xs opacity-75">{cat.code}</span>
                          <span className="truncate">{cat.title}</span>
                        </span>
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-60" />
                        )}
                      </button>

                      {isExpanded && (
                        <div className="space-y-0.5 border-t border-slate-200/70 p-1 dark:border-white/[0.06]">
                          {cat.destinations.map(dest => {
                            const active = dest.id === activeDestId;
                            const ownership = getOwnershipMeta(dest.id);
                            return (
                              <button
                                key={dest.id}
                                type="button"
                                onClick={() => void selectDestination(dest.id)}
                                aria-current={active ? 'page' : undefined}
                                className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors ${
                                  active
                                    ? 'bg-brand-600 font-semibold text-white dark:bg-brand-500'
                                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/[0.05]'
                                }`}
                              >
                                <span className="flex min-w-0 items-center gap-2">
                                  <span
                                    className={`font-mono text-2xs tabular-nums ${
                                      active ? 'text-white/80' : 'text-slate-400 dark:text-slate-500'
                                    }`}
                                  >
                                    {String(dest.number).padStart(2, '0')}
                                  </span>
                                  <span className="truncate">{dest.title}</span>
                                </span>
                                {ownership.wiringStatus !== 'wired' && (
                                  <span
                                    title={
                                      ownership.wiringStatus === 'centrally_managed'
                                        ? 'Centrally managed'
                                        : 'Not wired'
                                    }
                                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                      active
                                        ? 'bg-white/80'
                                        : ownership.wiringStatus === 'centrally_managed'
                                          ? 'bg-sky-500'
                                          : 'bg-amber-500'
                                    }`}
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}

                {filteredCategories.length === 0 && (
                  <p className="px-2 py-4 text-center text-xs text-slate-500 dark:text-slate-400">
                    No destinations match “{searchQuery}”.
                  </p>
                )}
              </nav>
            </aside>

            {/* Right Destination Detail Workspace */}
            <main className="min-w-0 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-slate-200 bg-white px-5 py-4 dark:border-white/10 dark:bg-slate-900">
                <div className="min-w-0 space-y-1">
                  <nav
                    aria-label="Settings breadcrumb"
                    className="flex flex-wrap items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setCategoryFilter('all');
                        setSearchQuery('');
                      }}
                      className="hover:text-brand-600 dark:hover:text-brand-400"
                    >
                      Master Settings
                    </button>
                    <span>/</span>
                    <button
                      type="button"
                      onClick={() => {
                        setCategoryFilter(activeCategory.id);
                        setExpandedCategories(prev => new Set(prev).add(activeCategory.id));
                      }}
                      className="font-mono hover:text-brand-600 dark:hover:text-brand-400"
                    >
                      {activeCategory.code} · {activeCategory.title}
                    </button>
                    <span>/</span>
                    <span className="font-mono text-brand-600 dark:text-brand-400">
                      #{String(activeDestination.number).padStart(2, '0')} · {activeDestination.title}
                    </span>
                  </nav>
                  <h2 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
                    {activeDestination.title}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {activeDestination.summary}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-2xs text-slate-500 dark:text-slate-400">
                  <Activity className="h-3.5 w-3.5 text-emerald-600" />
                  <span className="font-mono">
                    Tenant #{payload.companyId} ({payload.slug})
                  </span>
                </div>
              </div>

              <OwnershipMetadataBanner destinationId={activeDestination.id} />

              <Suspense fallback={<LoadingState label="Loading settings panel..." />}>
                {renderPanel(payload)}
              </Suspense>
            </main>
          </div>
        </SettingsDirtyProvider>
      ) : null}
    </PageShell>
  );
};