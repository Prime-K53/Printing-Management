import React, { useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  ClipboardCheck,
  FileText,
  Gauge,
  HelpCircle,
  Landmark,
  Menu,
  Moon,
  Package,
  Percent,
  Printer,
  RefreshCw,
  Receipt,
  Settings,
  Shield,
  Sparkles,
  Sun,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { QUICK_ACTIONS, type HeaderActionId, type HeaderMenuItem } from '../../config/navigation';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { CompanySwitcher } from './header/CompanySwitcher';
import { FinancialYearSwitcher } from './header/FinancialYearSwitcher';
import { GlobalSearch } from './header/GlobalSearch';
import { NotificationsBell } from './header/NotificationsBell';
import { UserProfileMenu } from './header/UserProfileMenu';
import { DropdownPanel } from './header/DropdownPanel';
import { HeaderHelpContent, HeaderMenuItems } from './header/HeaderMenuItems';
import { appDialog } from '../../design-system';
import { printWorkspaceWithVerifiedQr } from '../../pdf/verifiedPrint';
import { settingsApi } from '../../services/settingsApi';
import { useSpotlight } from '../animation';

/**
 * Application top bar.
 *
 * Clean three-zone white header:
 *  - Left: printer avatar (toggles sidebar collapse/drawer), Printing Management
 *    brand button, vertical divider, and active company switcher.
 *  - Center: wide pill-shaped global search trigger.
 *  - Right: financial-year switcher, tasks & quick-create checklist, AI tools
 *    menu, notifications bell, settings gear, help shortcuts, and user avatar.
 */
interface AppHeaderProps {
  isMobileNavOpen?: boolean;
  onToggleMobileNav?: () => void;
}

export const AppHeader: React.FC<AppHeaderProps> = ({
  isMobileNavOpen = false,
  onToggleMobileNav,
}) => {
  const { activeCompany } = useAuth();
  const {
    currentView,
    setCurrentView,
    companyProfile,
    updateCompanyProfile,
    setIsNewInvoiceOpen,
    setNewInvoiceMode,
    setIsEnterBillOpen,
    setIsPayBillsOpen,
    setIsWriteCheckOpen,
    setIsReceivePaymentOpen,
    setIsJournalEntryOpen,
    setIsOcrScannerOpen,
    setIsIifImportOpen,
    setIsStatementOpen,
    setIsCommandPaletteOpen,
    setIsPosModalOpen,
    resetToDemoData,
    exportDataToJson,
    importDataFromJson,
    isSidebarCollapsed,
    setIsSidebarCollapsed,
    isMobileDrawerOpen,
    setIsMobileDrawerOpen,
  } = useAccounting();

  const { triggerSpotlight } = useSpotlight();
  const { tier, band, width, isPhone, isTablet, isNarrow } = useResponsiveHeader();
  const effectiveSearchTier = isPhone ? 'mobile' : tier === 'mobile' ? 'compact' : tier;

  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const tasksTriggerRef = useRef<HTMLButtonElement>(null);
  const aiTriggerRef = useRef<HTMLButtonElement>(null);
  const settingsTriggerRef = useRef<HTMLButtonElement>(null);
  const helpTriggerRef = useRef<HTMLButtonElement>(null);

  // Navigation and drawer changes should never leave a stale dropdown open.
  useEffect(() => {
    setOpenMenuId(null);
  }, [currentView]);

  useEffect(() => {
    if (isMobileDrawerOpen) setOpenMenuId(null);
  }, [isMobileDrawerOpen]);

  const handleImportFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = loadEvent => {
        const content = loadEvent.target?.result as string;
        if (content) {
          importDataFromJson(content);
        }
      };
      reader.readAsText(file);
    }
    if (event.target) event.target.value = '';
  };

  const handlePrint = () => {
    void printWorkspaceWithVerifiedQr({
      documentKind: 'fiscal_report',
      documentNumber: `VIEW-${String(currentView || 'app').toUpperCase()}-${new Date().toISOString().slice(0, 10)}`,
      title: `Workspace Print (${currentView})`,
    }).catch(err => {
      void appDialog.alert({
        title: 'Verification QR Required',
        message: err?.message || 'Unable to prepare a verified QR printout right now.',
        tone: 'amber',
      });
    });
  };

  const handleSidebarAvatarClick = () => {
    if (isPhone && onToggleMobileNav) {
      onToggleMobileNav();
      return;
    }
    if (isNarrow) {
      setIsMobileDrawerOpen(!isMobileDrawerOpen);
    } else {
      setIsSidebarCollapsed(!isSidebarCollapsed);
    }
  };

  const runAction = (action: HeaderActionId) => {
    switch (action) {
      case 'file.export':
        exportDataToJson();
        return;
      case 'file.restore':
        fileInputRef.current?.click();
        return;
      case 'file.import':
        setIsIifImportOpen(true);
        return;
      case 'file.print':
        handlePrint();
        return;
      case 'file.reset':
        void (async () => {
          const confirmed = await appDialog.confirm({
            title: 'Reload from server ledger?',
            message:
              'Clear local display preferences and re-fetch authoritative company records from the server?',
            confirmLabel: 'Reload from server',
            tone: 'amber',
          });
          if (confirmed) {
            resetToDemoData();
          }
        })();
        return;
      case 'edit.settings':
        setCurrentView('settings');
        return;
      case 'edit.journal':
        setIsJournalEntryOpen(true);
        return;
      case 'lists.accounts':
        setCurrentView('accounts');
        return;
      case 'lists.inventory':
        setCurrentView('inventory');
        return;
      case 'lists.customers':
        setCurrentView('customers');
        return;
      case 'lists.vendors':
        setCurrentView('vendors');
        return;
      case 'lists.payroll':
        setCurrentView('payroll');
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
      case 'activities.pay-bills':
        setIsPayBillsOpen(true);
        return;
      case 'activities.write-check':
        setIsWriteCheckOpen(true);
        return;
      case 'activities.statements':
        setIsStatementOpen(true);
        return;
      case 'activities.payroll':
        setCurrentView('payroll');
        return;
      case 'activities.pos':
        setIsPosModalOpen(true);
        return;
      case 'smart-ops.open':
        setCurrentView('smart-operations');
        return;
      case 'reports.open':
        setCurrentView('reports');
        return;
      case 'banking.register':
        setCurrentView('banking');
        return;
      case 'banking.reconcile':
        setCurrentView('reconciliation');
        return;
      case 'banking.feeds':
        setCurrentView('banking');
        return;
      case 'ai.ocr':
        setIsOcrScannerOpen(true);
        return;
      case 'ai.agent':
        setCurrentView('ai-agent');
        return;
      default:
        return;
    }
  };

  const quickCreateItems: HeaderMenuItem[] = QUICK_ACTIONS.map(action => ({
    id: `quick-${action.id}`,
    label: action.label,
    icon: action.icon,
    shortcut: action.shortcut,
    action: action.action,
    tone: action.tone === 'gold' ? 'accent' : 'default',
  }));

  const sidebarToggleLabel = isPhone
    ? isMobileNavOpen
      ? 'Close workspace directory'
      : 'Open workspace directory'
    : isNarrow
      ? isMobileDrawerOpen
        ? 'Close navigation drawer'
        : 'Open navigation drawer'
      : isSidebarCollapsed
        ? 'Expand sidebar'
        : 'Collapse sidebar';

  const companyNameForMonogram = (activeCompany?.name || companyProfile.name || 'Prime Printing').trim();
  const companyMonogram =
    companyNameForMonogram
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(part => part[0]?.toUpperCase() || '')
      .join('') || 'PP';

  const toggleMenu = (id: string) => setOpenMenuId(prev => (prev === id ? null : id));
  const closeAndNavigate = (view: string) => {
    setOpenMenuId(null);
    setCurrentView(view);
  };

  if (isPhone) {
    return (
      <header
        className="app-topbar app-topbar-mobile no-print select-none"
        data-header-tier={tier}
        data-viewport-band={band}
      >
        <input
          type="file"
          ref={fileInputRef}
          onChange={handleImportFile}
          accept=".sbp,.json"
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
        />
        <div className="app-topbar-mobile-row">
          <div className="app-topbar-mobile-left">
            <button
              type="button"
              className="hdr-mobile-monogram"
              onClick={handleSidebarAvatarClick}
              title={sidebarToggleLabel}
              aria-label={sidebarToggleLabel}
              aria-controls="mobile-navigation-overlay"
              aria-expanded={isMobileNavOpen}
            >
              <span>{companyMonogram}</span>
            </button>

            <div className="app-topbar-mobile-identity">
              <CompanySwitcher
                open={openMenuId === 'company'}
                onOpenChange={open => setOpenMenuId(open ? 'company' : null)}
                compactName
              />
              <div className="app-topbar-mobile-period">
                <FinancialYearSwitcher
                  open={openMenuId === 'fy'}
                  onOpenChange={open => setOpenMenuId(open ? 'fy' : null)}
                  variant="header"
                  placement="bottom"
                  align="start"
                  compact
                />
              </div>
            </div>
          </div>

          <div className="app-topbar-mobile-right">
            <GlobalSearch
              tier="mobile"
              onOpen={() => {
                setOpenMenuId(null);
                setIsCommandPaletteOpen(true);
              }}
            />
            <NotificationsBell
              open={openMenuId === 'bell'}
              onOpenChange={open => setOpenMenuId(open ? 'bell' : null)}
            />
          </div>
        </div>
      </header>
    );
  }

  if (isTablet) {
    const showExpandedTabletActions = width >= 900;
    const isDarkTheme = companyProfile.theme === 'dark';

    const handleQuickThemeToggle = (event: React.MouseEvent<HTMLButtonElement>) => {
      const nextTheme = isDarkTheme ? 'light' : 'dark';
      setOpenMenuId(null);
      triggerSpotlight({
        origin: event,
        onReveal: () => {
          updateCompanyProfile({ theme: nextTheme });
          void settingsApi.updateSection('appearance', { theme: nextTheme }).catch(() => {});
        },
      });
    };

    return (
      <header
        className="app-topbar app-topbar-tablet no-print select-none"
        data-header-tier={tier}
        data-viewport-band={band}
      >
        <input
          type="file"
          ref={fileInputRef}
          onChange={handleImportFile}
          accept=".sbp,.json"
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
        />

        <div className="app-topbar-tablet-row">
          {/* Left: Drawer trigger + stacked company / financial year identity */}
          <div className="app-topbar-tablet-left">
            <button
              type="button"
              className="hdr-tablet-nav-btn"
              onClick={handleSidebarAvatarClick}
              title={sidebarToggleLabel}
              aria-label={sidebarToggleLabel}
              aria-controls="app-navigation-drawer"
              aria-expanded={isMobileDrawerOpen}
              data-header-nav-toggle=""
            >
              <Menu aria-hidden="true" className="h-[19px] w-[19px]" strokeWidth={2.1} />
            </button>

            <div className="app-topbar-tablet-identity">
              <CompanySwitcher
                open={openMenuId === 'company'}
                onOpenChange={open => setOpenMenuId(open ? 'company' : null)}
                compactName={width < 768}
              />
              <div className="app-topbar-tablet-period">
                <FinancialYearSwitcher
                  open={openMenuId === 'fy'}
                  onOpenChange={open => setOpenMenuId(open ? 'fy' : null)}
                  variant="header"
                  placement="bottom"
                  align="start"
                  compact={width < 768}
                />
              </div>
            </div>
          </div>

          {/* Right: Touch-friendly curated action controls (including Search icon) */}
          <div className="app-topbar-tablet-right">
            <GlobalSearch
              tier="mobile"
              onOpen={() => {
                setOpenMenuId(null);
                setIsCommandPaletteOpen(true);
              }}
            />

            {/* Quick Create */}
            <div className="hdr-menu-wrap">
              <button
                ref={tasksTriggerRef}
                id="hdr-tasks-button"
                type="button"
                className="hdr-icon-btn"
                aria-haspopup="menu"
                aria-expanded={openMenuId === 'tasks'}
                aria-controls="hdr-tasks-menu"
                aria-label="Quick create transactions and tasks"
                title="Quick create & tasks"
                onClick={() => toggleMenu('tasks')}
              >
                <ClipboardCheck aria-hidden="true" className="h-[19px] w-[19px]" strokeWidth={1.85} />
              </button>

              <DropdownPanel
                id="hdr-tasks-menu"
                open={openMenuId === 'tasks'}
                onClose={() => setOpenMenuId(null)}
                anchorRef={tasksTriggerRef}
                labelledBy="hdr-tasks-button"
                align="end"
                className="hdr-quick-panel hdr-quick-panel-wide"
              >
                <div className="hdr-menu-heading" aria-hidden="true">
                  Create &amp; Quick Tasks
                </div>
                <HeaderMenuItems
                  items={quickCreateItems}
                  onSelect={item => {
                    setOpenMenuId(null);
                    if (item.action) runAction(item.action);
                  }}
                />
              </DropdownPanel>
            </div>

            {/* AI Features (landscape tablets 900px+; available inside Settings menu below 900px) */}
            {showExpandedTabletActions && (
              <div className="hdr-menu-wrap">
                <button
                  ref={aiTriggerRef}
                  id="hdr-ai-button"
                  type="button"
                  className="hdr-icon-btn hdr-ai-btn"
                  aria-haspopup="menu"
                  aria-expanded={openMenuId === 'ai'}
                  aria-controls="hdr-ai-menu"
                  aria-label="AI features and intelligent tools"
                  title="AI Features"
                  onClick={() => toggleMenu('ai')}
                >
                  <Sparkles aria-hidden="true" className="h-[19px] w-[19px]" strokeWidth={1.85} />
                </button>

                <DropdownPanel
                  id="hdr-ai-menu"
                  open={openMenuId === 'ai'}
                  onClose={() => setOpenMenuId(null)}
                  anchorRef={aiTriggerRef}
                  labelledBy="hdr-ai-button"
                  align="end"
                  className="hdr-quick-panel"
                >
                  <div className="hdr-menu-heading" aria-hidden="true">
                    AI Features
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    data-menu-item
                    className="hdr-menu-item hdr-menu-item-accent"
                    onClick={() => closeAndNavigate('ai-agent')}
                  >
                    <Sparkles aria-hidden="true" className="hdr-menu-item-icon" />
                    <span className="hdr-menu-item-label">AI Assistant &amp; Ledger Auditor</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-menu-item
                    className="hdr-menu-item"
                    onClick={() => {
                      setOpenMenuId(null);
                      runAction('ai.ocr');
                    }}
                  >
                    <Receipt aria-hidden="true" className="hdr-menu-item-icon" />
                    <span className="hdr-menu-item-label">AI Receipt OCR Scanner</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-menu-item
                    className="hdr-menu-item"
                    onClick={() => closeAndNavigate('transcription-redesign')}
                  >
                    <FileText aria-hidden="true" className="hdr-menu-item-icon" />
                    <span className="hdr-menu-item-label">AI Transcription &amp; Exam Redesign</span>
                  </button>
                  <div className="hdr-menu-separator" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    data-menu-item
                    className="hdr-menu-item"
                    onClick={() => closeAndNavigate('bi-dashboard')}
                  >
                    <Gauge aria-hidden="true" className="hdr-menu-item-icon" />
                    <span className="hdr-menu-item-label">BI &amp; Forecasting Suite</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-menu-item
                    className="hdr-menu-item"
                    onClick={() => closeAndNavigate('auto-replenish')}
                  >
                    <RefreshCw aria-hidden="true" className="hdr-menu-item-icon" />
                    <span className="hdr-menu-item-label">Smart Auto-Replenish Forecast</span>
                  </button>
                </DropdownPanel>
              </div>
            )}

            {/* Notifications */}
            <NotificationsBell
              open={openMenuId === 'bell'}
              onOpenChange={open => setOpenMenuId(open ? 'bell' : null)}
            />

            {/* Settings, Lists & Overflow Tools */}
            <div className="hdr-menu-wrap">
              <button
                ref={settingsTriggerRef}
                id="hdr-settings-button"
                type="button"
                className="hdr-icon-btn"
                aria-haspopup="menu"
                aria-expanded={openMenuId === 'settings'}
                aria-controls="hdr-settings-menu"
                aria-label="Settings, lists, and company tools"
                title="Settings & Tools"
                onClick={() => toggleMenu('settings')}
              >
                <Settings aria-hidden="true" className="h-[19px] w-[19px]" strokeWidth={1.85} />
              </button>

              <DropdownPanel
                id="hdr-settings-menu"
                open={openMenuId === 'settings'}
                onClose={() => setOpenMenuId(null)}
                anchorRef={settingsTriggerRef}
                labelledBy="hdr-settings-button"
                align="end"
                className="hdr-quick-panel"
              >
                <div className="hdr-menu-heading" aria-hidden="true">
                  Settings &amp; Lists
                </div>
                <button
                  type="button"
                  role="menuitem"
                  data-menu-item
                  className="hdr-menu-item"
                  onClick={() => closeAndNavigate('settings')}
                >
                  <Settings aria-hidden="true" className="hdr-menu-item-icon" />
                  <span className="hdr-menu-item-label">Master Settings Centre</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-menu-item
                  className="hdr-menu-item"
                  onClick={() => closeAndNavigate('access-control')}
                >
                  <Shield aria-hidden="true" className="hdr-menu-item-icon" />
                  <span className="hdr-menu-item-label">Users &amp; Permissions</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-menu-item
                  className="hdr-menu-item"
                  onClick={() => closeAndNavigate('accounts')}
                >
                  <BookOpen aria-hidden="true" className="hdr-menu-item-icon" />
                  <span className="hdr-menu-item-label">Chart of Accounts</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-menu-item
                  className="hdr-menu-item"
                  onClick={() => closeAndNavigate('inventory')}
                >
                  <Package aria-hidden="true" className="hdr-menu-item-icon" />
                  <span className="hdr-menu-item-label">Item &amp; Service List</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-menu-item
                  className="hdr-menu-item"
                  onClick={() => closeAndNavigate('tax-codes')}
                >
                  <Percent aria-hidden="true" className="hdr-menu-item-icon" />
                  <span className="hdr-menu-item-label">Tax Codes &amp; Rates</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-menu-item
                  className="hdr-menu-item"
                  onClick={() => closeAndNavigate('banking')}
                >
                  <Landmark aria-hidden="true" className="hdr-menu-item-icon" />
                  <span className="hdr-menu-item-label">Bank Feeds &amp; Register</span>
                </button>
                {!showExpandedTabletActions && (
                  <>
                    <div className="hdr-menu-separator" role="separator" />
                    <div className="hdr-menu-heading" aria-hidden="true">
                      Intelligent Tools &amp; View
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      data-menu-item
                      className="hdr-menu-item hdr-menu-item-accent"
                      onClick={() => closeAndNavigate('ai-agent')}
                    >
                      <Sparkles aria-hidden="true" className="hdr-menu-item-icon" />
                      <span className="hdr-menu-item-label">AI Assistant &amp; Auditor</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-menu-item
                      className="hdr-menu-item"
                      onClick={() => {
                        setOpenMenuId(null);
                        runAction('ai.ocr');
                      }}
                    >
                      <Receipt aria-hidden="true" className="hdr-menu-item-icon" />
                      <span className="hdr-menu-item-label">AI Receipt OCR Scanner</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-menu-item
                      className="hdr-menu-item"
                      onClick={handleQuickThemeToggle}
                    >
                      {isDarkTheme ? (
                        <Sun aria-hidden="true" className="hdr-menu-item-icon" />
                      ) : (
                        <Moon aria-hidden="true" className="hdr-menu-item-icon" />
                      )}
                      <span className="hdr-menu-item-label">
                        {isDarkTheme ? 'Switch to Light Theme' : 'Switch to Dark Theme'}
                      </span>
                    </button>
                  </>
                )}
                <div className="hdr-menu-separator" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  data-menu-item
                  className="hdr-menu-item"
                  onClick={() => {
                    setOpenMenuId(null);
                    runAction('file.import');
                  }}
                >
                  <FileText aria-hidden="true" className="hdr-menu-item-icon" />
                  <span className="hdr-menu-item-label">Import QuickBooks IIF / OFX…</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-menu-item
                  className="hdr-menu-item"
                  onClick={() => {
                    setOpenMenuId(null);
                    runAction('file.print');
                  }}
                >
                  <Printer aria-hidden="true" className="hdr-menu-item-icon" />
                  <span className="hdr-menu-item-label">Print Current View</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-menu-item
                  className="hdr-menu-item"
                  onClick={() => closeAndNavigate('reports')}
                >
                  <BarChart3 aria-hidden="true" className="hdr-menu-item-icon" />
                  <span className="hdr-menu-item-label">Open Report Center</span>
                </button>
              </DropdownPanel>
            </div>

            {/* Theme toggle (landscape tablets 900px+) */}
            {showExpandedTabletActions && (
              <button
                id="hdr-theme-button"
                type="button"
                className="hdr-icon-btn"
                aria-label={isDarkTheme ? 'Switch to light theme' : 'Switch to dark theme'}
                title={isDarkTheme ? 'Switch to light theme' : 'Switch to dark theme'}
                onClick={handleQuickThemeToggle}
              >
                {isDarkTheme ? (
                  <Sun aria-hidden="true" className="h-[19px] w-[19px]" strokeWidth={1.85} />
                ) : (
                  <Moon aria-hidden="true" className="h-[19px] w-[19px]" strokeWidth={1.85} />
                )}
              </button>
            )}

            <span className="hdr-tablet-divider" aria-hidden="true" />

            {/* User Profile Avatar */}
            <UserProfileMenu
              open={openMenuId === 'user'}
              onOpenChange={open => setOpenMenuId(open ? 'user' : null)}
              onPrint={handlePrint}
            />
          </div>
        </div>
      </header>
    );
  }

  return (
    <header className="app-topbar no-print select-none" data-header-tier={tier} data-viewport-band={band}>
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleImportFile}
        accept=".sbp,.json"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />

      <div className="app-topbar-row">
        {/* Zone 1: Printer Avatar (Sidebar/Drawer/Mobile Directory Toggle) + Brand + Company */}
        <div className="app-topbar-left">
          <div className="hdr-brand-lockup">
            <button
              type="button"
              className="hdr-brand-circle"
              onClick={handleSidebarAvatarClick}
              title={sidebarToggleLabel}
              aria-label={sidebarToggleLabel}
              aria-controls={isNarrow ? 'app-navigation-drawer' : 'app-navigation-sidebar'}
              aria-expanded={isNarrow ? isMobileDrawerOpen : !isSidebarCollapsed}
              data-header-nav-toggle={isNarrow ? '' : undefined}
            >
              <Printer aria-hidden="true" className="h-4 w-4" strokeWidth={2} />
            </button>

            <button
              type="button"
              className="hdr-brand-btn"
              onClick={() => setCurrentView('dashboard')}
              title="Printing Management — Go to Dashboard"
              aria-label="Printing Management Home"
            >
              <span className="hdr-brand-wordmark">
                <span className="hdr-brand-name">Printing Management</span>
              </span>
            </button>
          </div>

          <span className="hdr-brand-divider" aria-hidden="true" />

          <div className="app-topbar-context">
            <CompanySwitcher
              open={openMenuId === 'company'}
              onOpenChange={open => setOpenMenuId(open ? 'company' : null)}
            />
          </div>
        </div>

        {/* Zone 2: Centered Pill Global Search (tablet & desktop) or search button (mobile) */}
        <div className="app-topbar-center">
          <GlobalSearch
            tier={effectiveSearchTier}
            onOpen={() => {
              setOpenMenuId(null);
              setIsCommandPaletteOpen(true);
            }}
          />
        </div>

        {/* Zone 3: FY Switcher + Tasks + AI Features + Bell + Settings + Help + User */}
        <div className="app-topbar-right">
          {width >= 600 && (
            <FinancialYearSwitcher
              open={openMenuId === 'fy'}
              onOpenChange={open => setOpenMenuId(open ? 'fy' : null)}
              variant="header"
              placement="bottom"
              align="end"
              compact={width < 900}
            />
          )}

          {/* Checklist: Tasks & Quick Create */}
          <div className="hdr-menu-wrap">
            <button
              ref={tasksTriggerRef}
              id="hdr-tasks-button"
              type="button"
              className="hdr-icon-btn"
              aria-haspopup="menu"
              aria-expanded={openMenuId === 'tasks'}
              aria-controls="hdr-tasks-menu"
              aria-label="Quick create transactions and tasks"
              title="Quick create & tasks"
              onClick={() => toggleMenu('tasks')}
            >
              <ClipboardCheck aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </button>

            <DropdownPanel
              id="hdr-tasks-menu"
              open={openMenuId === 'tasks'}
              onClose={() => setOpenMenuId(null)}
              anchorRef={tasksTriggerRef}
              labelledBy="hdr-tasks-button"
              align="end"
              className="hdr-quick-panel hdr-quick-panel-wide"
            >
              <div className="hdr-menu-heading" aria-hidden="true">
                Create &amp; Quick Tasks
              </div>
              <HeaderMenuItems
                items={quickCreateItems}
                onSelect={item => {
                  setOpenMenuId(null);
                  if (item.action) runAction(item.action);
                }}
              />
            </DropdownPanel>
          </div>

          {/* AI Features Menu (tablet landscape 900px+ & desktop; smaller screens access via drawer/overlay) */}
          {width >= 900 && (
          <div className="hdr-menu-wrap">
            <button
              ref={aiTriggerRef}
              id="hdr-ai-button"
              type="button"
              className="hdr-icon-btn hdr-ai-btn"
              aria-haspopup="menu"
              aria-expanded={openMenuId === 'ai'}
              aria-controls="hdr-ai-menu"
              aria-label="AI features and intelligent tools"
              title="AI Features"
              onClick={() => toggleMenu('ai')}
            >
              <Sparkles aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </button>

            <DropdownPanel
              id="hdr-ai-menu"
              open={openMenuId === 'ai'}
              onClose={() => setOpenMenuId(null)}
              anchorRef={aiTriggerRef}
              labelledBy="hdr-ai-button"
              align="end"
              className="hdr-quick-panel"
            >
              <div className="hdr-menu-heading" aria-hidden="true">
                AI Features
              </div>
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item hdr-menu-item-accent"
                onClick={() => closeAndNavigate('ai-agent')}
              >
                <Sparkles aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">AI Assistant &amp; Ledger Auditor</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => {
                  setOpenMenuId(null);
                  runAction('ai.ocr');
                }}
              >
                <Receipt aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">AI Receipt OCR Scanner</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => closeAndNavigate('transcription-redesign')}
              >
                <FileText aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">AI Transcription &amp; Exam Redesign</span>
              </button>
              <div className="hdr-menu-separator" role="separator" />
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => closeAndNavigate('bi-dashboard')}
              >
                <Gauge aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">BI &amp; Forecasting Suite</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => closeAndNavigate('auto-replenish')}
              >
                <RefreshCw aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">Smart Auto-Replenish Forecast</span>
              </button>
            </DropdownPanel>
          </div>
          )}

          {/* Bell: Notifications */}
          <NotificationsBell
            open={openMenuId === 'bell'}
            onOpenChange={open => setOpenMenuId(open ? 'bell' : null)}
          />

          {/* Gear: Settings, Lists & Banking (tablet 600px+ & desktop) */}
          {!isPhone && (
          <div className="hdr-menu-wrap">
            <button
              ref={settingsTriggerRef}
              id="hdr-settings-button"
              type="button"
              className="hdr-icon-btn"
              aria-haspopup="menu"
              aria-expanded={openMenuId === 'settings'}
              aria-controls="hdr-settings-menu"
              aria-label="Settings, lists, and company tools"
              title="Settings & Company Lists"
              onClick={() => toggleMenu('settings')}
            >
              <Settings aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </button>

            <DropdownPanel
              id="hdr-settings-menu"
              open={openMenuId === 'settings'}
              onClose={() => setOpenMenuId(null)}
              anchorRef={settingsTriggerRef}
              labelledBy="hdr-settings-button"
              align="end"
              className="hdr-quick-panel"
            >
              <div className="hdr-menu-heading" aria-hidden="true">
                Settings &amp; Lists
              </div>
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => closeAndNavigate('settings')}
              >
                <Settings aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">Master Settings Centre</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => closeAndNavigate('access-control')}
              >
                <Shield aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">Users &amp; Permissions</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => closeAndNavigate('accounts')}
              >
                <BookOpen aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">Chart of Accounts</span>
                <kbd className="hdr-menu-shortcut">Ctrl+A</kbd>
              </button>
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => closeAndNavigate('inventory')}
              >
                <Package aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">Item &amp; Service List</span>
                <kbd className="hdr-menu-shortcut">Ctrl+I</kbd>
              </button>
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => closeAndNavigate('tax-codes')}
              >
                <Percent aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">Tax Codes &amp; Rates</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => closeAndNavigate('banking')}
              >
                <Landmark aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">Bank Feeds &amp; Register</span>
              </button>
              <div className="hdr-menu-separator" role="separator" />
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => {
                  setOpenMenuId(null);
                  runAction('file.import');
                }}
              >
                <FileText aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">Import QuickBooks IIF / OFX…</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => {
                  setOpenMenuId(null);
                  runAction('file.print');
                }}
              >
                <Printer aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">Print Current View</span>
                <kbd className="hdr-menu-shortcut">Ctrl+P</kbd>
              </button>
            </DropdownPanel>
          </div>
          )}

          {/* Help Circle (768px+ topbar; smaller screens reach Help inside User menu) */}
          {width >= 768 && (
          <div className="hdr-menu-wrap">
            <button
              ref={helpTriggerRef}
              id="hdr-help-button"
              type="button"
              className="hdr-icon-btn"
              aria-haspopup="menu"
              aria-expanded={openMenuId === 'help'}
              aria-controls="hdr-help-menu"
              aria-label="Help and keyboard shortcuts"
              title="Help & Keyboard Shortcuts"
              onClick={() => toggleMenu('help')}
            >
              <HelpCircle aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </button>

            <DropdownPanel
              id="hdr-help-menu"
              open={openMenuId === 'help'}
              onClose={() => setOpenMenuId(null)}
              anchorRef={helpTriggerRef}
              labelledBy="hdr-help-button"
              align="end"
              className="hdr-quick-panel"
            >
              <HeaderHelpContent />
              <div className="hdr-menu-separator" role="separator" />
              <button
                type="button"
                role="menuitem"
                data-menu-item
                className="hdr-menu-item"
                onClick={() => closeAndNavigate('reports')}
              >
                <BarChart3 aria-hidden="true" className="hdr-menu-item-icon" />
                <span className="hdr-menu-item-label">Open Report Center</span>
              </button>
            </DropdownPanel>
          </div>
          )}

          {/* Quick Spotlight Theme Switcher (desktop header bar) */}
          <button
            id="hdr-theme-button"
            type="button"
            className="hdr-icon-btn"
            aria-label={companyProfile.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={companyProfile.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={event => {
              const nextTheme = companyProfile.theme === 'dark' ? 'light' : 'dark';
              setOpenMenuId(null);
              triggerSpotlight({
                origin: event,
                onReveal: () => {
                  updateCompanyProfile({ theme: nextTheme });
                  void settingsApi.updateSection('appearance', { theme: nextTheme }).catch(() => {});
                },
              });
            }}
          >
            {companyProfile.theme === 'dark' ? (
              <Sun aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
            ) : (
              <Moon aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
            )}
          </button>

          {/* Blue User Initial Circle */}
          <UserProfileMenu
            open={openMenuId === 'user'}
            onOpenChange={open => setOpenMenuId(open ? 'user' : null)}
            onPrint={handlePrint}
          />
        </div>
      </div>
    </header>
  );
};