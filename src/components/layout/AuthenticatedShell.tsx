import React, { Suspense, useEffect, useMemo } from 'react';
import { AlertTriangle, CheckCircle2, ChevronRight, Home, Info, Loader2, RefreshCw, WifiOff, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { AccountingProvider, useAccounting } from '../../context/AccountingContext';
import { canAccessView, VIEW_REQUIRED_PERMISSION } from '../../config/viewPermissions';
import { isHubViewId, resolveHubForView } from '../../config/navigationConfig';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { isDynamicImportError, lazyWithRetry } from '../../utils/lazyWithRetry';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  buildWorkspaceHash,
  dispatchRecordDeepLink,
  parseWorkspaceLocation,
} from '../../routing/workspaceRoutes';
import { WORKSPACE_READY_EVENT } from '../../services/workspaceEvents';
import { AppHeader } from './AppHeader';
import { SidebarNavigator } from './SidebarNavigator';
import { StatusBar } from './StatusBar';
import { MobileBottomNav } from './MobileBottomNav';
import { MobileNavigationOverlay } from './MobileNavigationOverlay';
import { WorkspaceHubView } from '../views/WorkspaceHubView';

// Route-level code splitting for all feature workspaces.
const ChartOfAccountsView = lazyWithRetry(() =>
  import('../views/ChartOfAccountsView').then(m => ({ default: m.ChartOfAccountsView }))
);
const ReportsView = lazyWithRetry(() =>
  import('../views/ReportsView').then(m => ({ default: m.ReportsView }))
);
const PrintingContractsView = lazyWithRetry(() =>
  import('../views/PrintingContractsView').then(m => ({ default: m.PrintingContractsView }))
);
const ExaminationView = lazyWithRetry(() =>
  import('../views/ExaminationView').then(m => ({ default: m.ExaminationView }))
);
const AllDocumentsView = lazyWithRetry(() =>
  import('../views/AllDocumentsView').then(m => ({ default: m.AllDocumentsView }))
);
const SmartOperationsView = lazyWithRetry(() =>
  import('../views/SmartOperationsView').then(m => ({ default: m.SmartOperationsView }))
);
const DashboardView = lazyWithRetry(() =>
  import('../views/DashboardView').then(m => ({ default: m.DashboardView }))
);
const InvoicesView = lazyWithRetry(() =>
  import('../views/InvoicesView').then(m => ({ default: m.InvoicesView }))
);
const PaymentsView = lazyWithRetry(() =>
  import('../views/PaymentsView').then(m => ({ default: m.PaymentsView }))
);
const CreditMemosView = lazyWithRetry(() =>
  import('../views/CreditMemosView').then(m => ({ default: m.CreditMemosView }))
);
const RecurringInvoicesView = lazyWithRetry(() =>
  import('../views/RecurringInvoicesView').then(m => ({ default: m.RecurringInvoicesView }))
);
const RemindersLogView = lazyWithRetry(() =>
  import('../views/RemindersLogView').then(m => ({ default: m.RemindersLogView }))
);
const MarketingMessagesView = lazyWithRetry(() =>
  import('../views/MarketingMessagesView').then(m => ({ default: m.MarketingMessagesView }))
);
const PriceCardsView = lazyWithRetry(() =>
  import('../views/PriceCardsView').then(m => ({ default: m.PriceCardsView }))
);
const ReferralsView = lazyWithRetry(() =>
  import('../views/ReferralsView').then(m => ({ default: m.ReferralsView }))
);
const CashierShiftView = lazyWithRetry(() =>
  import('../views/CashierShiftView').then(m => ({ default: m.CashierShiftView }))
);
const PromotionsView = lazyWithRetry(() =>
  import('../views/PromotionsView').then(m => ({ default: m.PromotionsView }))
);
const TranscriptionRedesignView = lazyWithRetry(() =>
  import('../views/TranscriptionRedesignView').then(m => ({ default: m.TranscriptionRedesignView }))
);
const CustomersView = lazyWithRetry(() =>
  import('../views/CustomersView').then(m => ({ default: m.CustomersView }))
);
const BillsView = lazyWithRetry(() =>
  import('../views/BillsView').then(m => ({ default: m.BillsView }))
);
const ExpensesView = lazyWithRetry(() =>
  import('../views/ExpensesView').then(m => ({ default: m.ExpensesView }))
);
const PurchaseOrdersView = lazyWithRetry(() =>
  import('../views/PurchaseOrdersView').then(m => ({ default: m.PurchaseOrdersView }))
);
const AutoReplenishView = lazyWithRetry(() =>
  import('../views/AutoReplenishView').then(m => ({ default: m.AutoReplenishView }))
);
const RequisitionsView = lazyWithRetry(() =>
  import('../views/RequisitionsView').then(m => ({ default: m.RequisitionsView }))
);
const GoodsReceiptsView = lazyWithRetry(() =>
  import('../views/GoodsReceiptsView').then(m => ({ default: m.GoodsReceiptsView }))
);
const BillPaymentsView = lazyWithRetry(() =>
  import('../views/BillPaymentsView').then(m => ({ default: m.BillPaymentsView }))
);
const VendorCreditsView = lazyWithRetry(() =>
  import('../views/VendorCreditsView').then(m => ({ default: m.VendorCreditsView }))
);
const VendorsView = lazyWithRetry(() =>
  import('../views/VendorsView').then(m => ({ default: m.VendorsView }))
);
const BankingRegisterView = lazyWithRetry(() =>
  import('../views/BankingRegisterView').then(m => ({ default: m.BankingRegisterView }))
);
const BankReconciliationView = lazyWithRetry(() =>
  import('../views/BankReconciliationView').then(m => ({ default: m.BankReconciliationView }))
);
const InventoryView = lazyWithRetry(() =>
  import('../views/InventoryView').then(m => ({ default: m.InventoryView }))
);
const QuickPrintView = lazyWithRetry(() =>
  import('../views/QuickPrintView').then(m => ({ default: m.QuickPrintView }))
);
const PayrollView = lazyWithRetry(() =>
  import('../views/PayrollView').then(m => ({ default: m.PayrollView }))
);
const TaxFormsView = lazyWithRetry(() =>
  import('../views/TaxFormsView').then(m => ({ default: m.TaxFormsView }))
);
const SalesTrendsView = lazyWithRetry(() =>
  import('../bi/SalesTrendsView').then(m => ({ default: m.SalesTrendsView }))
);
const KpiScorecardView = lazyWithRetry(() =>
  import('../bi/SalesTrendsView').then(m => ({ default: m.KpiScorecardView }))
);
const BiDashboard = lazyWithRetry(() =>
  import('../bi/BiDashboard').then(m => ({ default: m.BiDashboard }))
);
const HealthDashboard = lazyWithRetry(() =>
  import('../admin/HealthDashboard').then(m => ({ default: m.HealthDashboard }))
);
const SubscriptionManager = lazyWithRetry(() =>
  import('../admin/SubscriptionManager').then(m => ({ default: m.SubscriptionManager }))
);
const VehicleManagement = lazyWithRetry(() =>
  import('../delivery/VehicleManagement').then(m => ({ default: m.VehicleManagement }))
);
const DriverManagement = lazyWithRetry(() =>
  import('../delivery/VehicleManagement').then(m => ({ default: m.DriverManagement }))
);
const DeliveryScheduling = lazyWithRetry(() =>
  import('../delivery/DeliveryScheduling').then(m => ({ default: m.DeliveryScheduling }))
);
const DeliveryNotesView = lazyWithRetry(() =>
  import('../delivery/DeliveryNotesView').then(m => ({ default: m.DeliveryNotesView }))
);
const SalesOrdersView = lazyWithRetry(() =>
  import('../views/SalesOrdersView').then(m => ({ default: m.SalesOrdersView }))
);
const WorkOrdersView = lazyWithRetry(() =>
  import('../views/WorkOrdersView').then(m => ({ default: m.WorkOrdersView }))
);
const LeaveManagementView = lazyWithRetry(() =>
  import('../payroll/LeaveManagementView').then(m => ({ default: m.LeaveManagementView }))
);
const ConsentManagement = lazyWithRetry(() =>
  import('../communications/ConsentManagement').then(m => ({ default: m.ConsentManagement }))
);
const InboxView = lazyWithRetry(() =>
  import('../communications/InboxView').then(m => ({ default: m.InboxView }))
);
const NotificationsView = lazyWithRetry(() =>
  import('../views/NotificationsView').then(m => ({ default: m.NotificationsView }))
);
const DeductionRulesView = lazyWithRetry(() =>
  import('../payroll/DeductionRulesView').then(m => ({ default: m.DeductionRulesView }))
);
const SalaryAdvanceModal = lazyWithRetry(() =>
  import('../payroll/SalaryAdvanceModal').then(m => ({ default: m.SalaryAdvanceModal }))
);
const FinanceControlsView = lazyWithRetry(() =>
  import('../views/FinanceControlsView').then(m => ({ default: m.FinanceControlsView }))
);
const TransportReserveView = lazyWithRetry(() =>
  import('../views/TransportReserveView').then(m => ({ default: m.TransportReserveView }))
);
const AiAgentView = lazyWithRetry(() =>
  import('../views/AiAgentView').then(m => ({ default: m.AiAgentView }))
);
const SettingsView = lazyWithRetry(() =>
  import('../views/SettingsView').then(m => ({ default: m.SettingsView }))
);
const AccessControlView = lazyWithRetry(() =>
  import('../views/AccessControlView').then(m => ({ default: m.AccessControlView }))
);
const FixedAssetsView = lazyWithRetry(() =>
  import('../views/FixedAssetsView').then(m => ({ default: m.FixedAssetsView }))
);
const InventoryOperationsView = lazyWithRetry(() =>
  import('../views/InventoryOperationsView').then(m => ({ default: m.InventoryOperationsView }))
);
const LotsView = lazyWithRetry(() =>
  import('../views/LotsView').then(m => ({ default: m.LotsView }))
);
const ProductionScheduleView = lazyWithRetry(() =>
  import('../views/ProductionScheduleView').then(m => ({ default: m.ProductionScheduleView }))
);
const TaxCodesView = lazyWithRetry(() =>
  import('../views/TaxCodesView').then(m => ({ default: m.TaxCodesView }))
);
const QuotesView = lazyWithRetry(() =>
  import('../views/QuotesView').then(m => ({ default: m.QuotesView }))
);
const ComplianceView = lazyWithRetry(() =>
  import('../views/ComplianceView').then(m => ({ default: m.ComplianceView }))
);

// Lazy-loaded global modals and PDF preview renderer so initial bundle stays compact
// and @react-pdf/renderer is fetched only when a document preview is opened.
const CommandPalette = lazyWithRetry(() =>
  import('../modals/CommandPalette').then(m => ({ default: m.CommandPalette }))
);
const NewInvoiceModal = lazyWithRetry(() =>
  import('../modals/NewInvoiceModal').then(m => ({ default: m.NewInvoiceModal }))
);
const ReceivePaymentModal = lazyWithRetry(() =>
  import('../modals/ReceivePaymentModal').then(m => ({ default: m.ReceivePaymentModal }))
);
const EnterBillModal = lazyWithRetry(() =>
  import('../modals/EnterBillModal').then(m => ({ default: m.EnterBillModal }))
);
const WriteCheckModal = lazyWithRetry(() =>
  import('../modals/WriteCheckModal').then(m => ({ default: m.WriteCheckModal }))
);
const JournalEntryModal = lazyWithRetry(() =>
  import('../modals/JournalEntryModal').then(m => ({ default: m.JournalEntryModal }))
);
const NewCustomerModal = lazyWithRetry(() =>
  import('../modals/NewCustomerModal').then(m => ({ default: m.NewCustomerModal }))
);
const NewVendorModal = lazyWithRetry(() =>
  import('../modals/NewVendorModal').then(m => ({ default: m.NewVendorModal }))
);
const NewItemModal = lazyWithRetry(() =>
  import('../modals/NewItemModal').then(m => ({ default: m.NewItemModal }))
);
const NewEmployeeModal = lazyWithRetry(() =>
  import('../modals/NewEmployeeModal').then(m => ({ default: m.NewEmployeeModal }))
);
const AiDocumentOcrModal = lazyWithRetry(() =>
  import('../modals/AiDocumentOcrModal').then(m => ({ default: m.AiDocumentOcrModal }))
);
const PayBillsModal = lazyWithRetry(() =>
  import('../modals/PayBillsModal').then(m => ({ default: m.PayBillsModal }))
);
const IifImportModal = lazyWithRetry(() =>
  import('../modals/IifImportModal').then(m => ({ default: m.IifImportModal }))
);
const CustomerStatementModal = lazyWithRetry(() =>
  import('../modals/CustomerStatementModal').then(m => ({ default: m.CustomerStatementModal }))
);
const PrimeDocumentPreviewModal = lazyWithRetry(() =>
  import('../modals/PrimeDocumentPreviewModal').then(m => ({ default: m.PrimeDocumentPreviewModal }))
);
const PreviewModal = lazyWithRetry(() =>
  import('../../pdf/PreviewModal').then(m => ({ default: m.PreviewModal }))
);
const PosModal = lazyWithRetry(() =>
  import('../modals/PosModal').then(m => ({ default: m.PosModal }))
);
const TransactionSuccessModal = lazyWithRetry(() =>
  import('../modals/TransactionSuccessModal').then(m => ({ default: m.TransactionSuccessModal }))
);

const ViewLoadingFallback: React.FC = () => (
  <div className="p-6 sm:p-8" role="status" aria-busy="true" aria-label="Loading workspace module">
    <div className="flex items-center gap-2.5 text-xs font-medium text-slate-500 dark:text-slate-400">
      <Loader2 className="h-4 w-4 animate-spin text-brand-600 dark:text-brand-400" />
      <span>Loading workspace module…</span>
    </div>
    <div className="mt-5 space-y-4">
      <div className="skeleton h-9 w-72 max-w-full" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <div className="skeleton h-36 rounded-2xl" />
        <div className="skeleton h-36 rounded-2xl" />
        <div className="skeleton h-36 rounded-2xl" />
      </div>
      <div className="skeleton h-56 w-full rounded-2xl" />
    </div>
  </div>
);

const ModalLoadingFallback: React.FC<{ label: string; onDismiss: () => void }> = ({ label, onDismiss }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onDismiss();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDismiss]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-busy="true"
      aria-label={`Loading ${label}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4 backdrop-blur-xs"
      onClick={onDismiss}
    >
      <div
        className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-4 text-sm font-medium text-slate-700 shadow-pop dark:border-white/10 dark:bg-slate-900 dark:text-slate-200"
        onClick={e => e.stopPropagation()}
      >
        <Loader2 className="h-4 w-4 animate-spin text-brand-600 dark:text-brand-400" />
        <span>Loading {label}…</span>
        <button
          type="button"
          onClick={onDismiss}
          className="ml-2 inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
          aria-label={`Cancel loading ${label}`}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};

class ViewErrorBoundary extends React.Component<
  { viewKey: string; onHome: () => void; children: React.ReactNode },
  { error: Error | null; prevViewKey: string; retryCount: number; stack: string | null }
> {
  state = {
    error: null as Error | null,
    prevViewKey: this.props.viewKey,
    retryCount: 0,
    stack: null as string | null,
  };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  static getDerivedStateFromProps(
    props: { viewKey: string },
    state: { error: Error | null; prevViewKey: string; stack: string | null }
  ) {
    if (props.viewKey !== state.prevViewKey) {
      return { error: null, prevViewKey: props.viewKey, stack: null };
    }
    return null;
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[View Error Boundary]', this.props.viewKey, error, info.componentStack);
    this.setState({ stack: info.componentStack ?? null });
  }

  render() {
    if (this.state.error) {
      const chunkError = isDynamicImportError(this.state.error);
      return (
        <div className="p-6 sm:p-8" role="alert">
          <div className="w-full max-w-lg overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-pop dark:border-white/10 dark:bg-slate-900">
            <div className="h-1.5 w-full bg-gradient-to-r from-rose-500 via-rose-400 to-amber-400" />
            <div className="space-y-4 p-7">
              <span className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-rose-50 text-rose-600 dark:bg-rose-500/10 dark:text-rose-400">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <div className="space-y-1.5">
                <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
                  {chunkError ? 'Could not load this workspace' : 'This screen hit a display error'}
                </h1>
                <p className="text-body leading-relaxed text-slate-500 dark:text-slate-400">
                  {chunkError
                    ? 'The module failed to download—often due to a brief network interruption or an updated workspace build. Retry or reload the page.'
                    : 'An unexpected rendering error interrupted this view. Your server data was not modified.'}
                </p>
              </div>
              <pre className="max-h-28 overflow-auto rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-2xs leading-relaxed whitespace-pre-wrap text-rose-700 dark:border-white/10 dark:bg-slate-950 dark:text-rose-300">
                {this.state.error.message}
              </pre>
              {this.state.stack && (
                <details className="rounded-xl border border-slate-200 bg-slate-50 dark:border-white/10 dark:bg-slate-950">
                  <summary className="cursor-pointer px-3 py-2 text-2xs font-semibold text-slate-500">
                    Error details (component stack) — include this when reporting
                  </summary>
                  <pre className="max-h-40 overflow-auto px-3 pb-3 font-mono text-2xs leading-relaxed whitespace-pre-wrap text-slate-500 dark:text-slate-400">
                    {`[${this.props.viewKey}] ${this.state.stack}`}
                  </pre>
                </details>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    this.setState(prev => ({ error: null, retryCount: prev.retryCount + 1 }))
                  }
                  className="btn btn-primary"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Try again
                </button>
                {this.props.viewKey !== 'dashboard' && (
                  <button
                    type="button"
                    onClick={() => {
                      this.setState({ error: null });
                      this.props.onHome();
                    }}
                    className="btn btn-secondary"
                  >
                    Back to Dashboard
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="btn btn-secondary"
                >
                  Reload workspace
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return <React.Fragment key={this.state.retryCount}>{this.props.children}</React.Fragment>;
  }
}

class ModalErrorBoundary extends React.Component<
  { label: string; onDismiss: () => void; children: React.ReactNode },
  { error: Error | null; retryCount: number }
> {
  state = { error: null as Error | null, retryCount: 0 };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label={`${this.props.label} failed to load`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-md rounded-2xl border border-rose-200 bg-white p-6 shadow-pop dark:border-rose-500/30 dark:bg-slate-900">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" />
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Could not open {this.props.label}
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {this.state.error.message || 'An unexpected loading error occurred.'}
                </p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  this.setState({ error: null });
                  this.props.onDismiss();
                }}
              >
                Close
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  this.setState(prev => ({ error: null, retryCount: prev.retryCount + 1 }))
                }
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Try again
              </button>
            </div>
          </div>
        </div>
      );
    }
    return <React.Fragment key={this.state.retryCount}>{this.props.children}</React.Fragment>;
  }
}

const LazyModalSlot: React.FC<{
  open: boolean;
  label: string;
  onDismiss: () => void;
  children: React.ReactNode;
}> = ({ open, label, onDismiss, children }) => {
  if (!open) return null;
  return (
    <ModalErrorBoundary label={label} onDismiss={onDismiss}>
      <Suspense fallback={<ModalLoadingFallback label={label} onDismiss={onDismiss} />}>
        {children}
      </Suspense>
    </ModalErrorBoundary>
  );
};

const AccessDeniedView: React.FC<{ viewId: string; onHome: () => void }> = ({ viewId, onHome }) => {
  const required = VIEW_REQUIRED_PERMISSION[viewId];
  const label = viewId.replace(/-/g, ' ');
  return (
    <div className="p-6 sm:p-8">
      <div className="w-full max-w-md overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-pop dark:border-white/10 dark:bg-slate-900">
        <div className="h-1.5 w-full bg-gradient-to-r from-amber-400 via-amber-300 to-slate-300" />
        <div className="space-y-4 p-7">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-400">
            <AlertTriangle className="h-5 w-5" />
          </span>
          <div className="space-y-1.5">
            <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
              You do not have access to this module
            </h1>
            <p className="text-body leading-relaxed text-slate-500 dark:text-slate-400">
              The <strong className="text-slate-700 dark:text-slate-300">{label}</strong> module
              {required ? (
                <>
                  {' '}requires the{' '}
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-2xs text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    {required}
                  </span>{' '}
                  permission
                </>
              ) : null}
              , which your role does not hold. Ask an administrator to grant it, or return to the
              dashboard overview.
            </p>
          </div>
          <button type="button" onClick={onHome} className="btn btn-primary w-full">
            Back to Dashboard
          </button>
        </div>
      </div>
    </div>
  );
};

const AppContent: React.FC = () => {
  const { activeCompany, permissions } = useAuth();
  const isOnline = useOnlineStatus();
  const {
    currentView,
    setCurrentView,
    companyProfile,
    updateCompanyProfile,
    activeShortcutNotice,
    dismissShortcutNotice,
    isCommandPaletteOpen,
    setIsCommandPaletteOpen,
    isNewInvoiceOpen,
    setIsNewInvoiceOpen,
    isReceivePaymentOpen,
    setIsReceivePaymentOpen,
    isEnterBillOpen,
    setIsEnterBillOpen,
    isWriteCheckOpen,
    setIsWriteCheckOpen,
    isJournalEntryOpen,
    setIsJournalEntryOpen,
    isNewCustomerOpen,
    setIsNewCustomerOpen,
    isNewVendorOpen,
    setIsNewVendorOpen,
    isNewItemOpen,
    setIsNewItemOpen,
    isNewEmployeeOpen,
    setIsNewEmployeeOpen,
    isOcrScannerOpen,
    setIsOcrScannerOpen,
    isPayBillsOpen,
    setIsPayBillsOpen,
    isIifImportOpen,
    setIsIifImportOpen,
    isStatementOpen,
    setIsStatementOpen,
    isPosModalOpen,
    setIsPosModalOpen,
    previewDocument,
    closeDocumentPreview,
    primePreview,
    closePrimePreview,
    transactionSuccess,
    closeTransactionSuccess,
    setIsMobileDrawerOpen,
  } = useAccounting();
  const [routeHydrated, setRouteHydrated] = React.useState(false);
  const [isMobileNavOpen, setIsMobileNavOpen] = React.useState(false);
  const { isDesktop } = useResponsiveHeader();

  useEffect(() => {
    setIsMobileNavOpen(false);
  }, [currentView]);

  useEffect(() => {
    if (isDesktop) {
      setIsMobileNavOpen(false);
      setIsMobileDrawerOpen(false);
    }
  }, [isDesktop, setIsMobileDrawerOpen]);

  useEffect(() => {
    if (!activeCompany) return;
    if (
      companyProfile.name !== activeCompany.name ||
      companyProfile.currentUserRole !== activeCompany.role
    ) {
      updateCompanyProfile({
        name: activeCompany.name,
        currentUserRole: activeCompany.role,
      });
    }
  }, [activeCompany, companyProfile.name, companyProfile.currentUserRole, updateCompanyProfile]);

  useEffect(() => {
    const applyLocation = () => {
      const parsed = parseWorkspaceLocation(window.location);
      if (parsed) {
        setCurrentView(parsed.view, parsed.query);
        dispatchRecordDeepLink(parsed);
      }
    };

    applyLocation();
    setRouteHydrated(true);
    window.addEventListener('hashchange', applyLocation);
    window.addEventListener('popstate', applyLocation);
    return () => {
      window.removeEventListener('hashchange', applyLocation);
      window.removeEventListener('popstate', applyLocation);
    };
  }, [setCurrentView]);

  useEffect(() => {
    if (!routeHydrated) return;
    const parsed = parseWorkspaceLocation(window.location);
    const keepRecord = parsed && parsed.view === currentView ? parsed.recordRef : null;
    const keepQuery = parsed && parsed.view === currentView ? parsed.query : undefined;
    const nextHash = buildWorkspaceHash(currentView, keepRecord, keepQuery);
    if (!window.location.hash) {
      window.history.replaceState(null, '', nextHash);
    } else if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  }, [currentView, routeHydrated]);

  // Entry-route splash signal for non-dashboard views: there is no dashboard
  // load to wait for (DashboardView signals WORKSPACE_READY_EVENT itself on
  // dashboard/workflow entries), so release the splash once the shell has
  // rendered the entry view. Idempotent at the gate; later navigations are
  // no-ops there.
  useEffect(() => {
    if (!routeHydrated) return;
    if (currentView === 'dashboard' || currentView === 'workflow') return;
    window.dispatchEvent(new Event(WORKSPACE_READY_EVENT));
  }, [routeHydrated, currentView]);

  const currentRouteQuery = useMemo(() => {
    if (typeof window === 'undefined') return undefined;
    const parsed = parseWorkspaceLocation(window.location);
    if (parsed && parsed.view === currentView) return parsed.query;
    return undefined;
  }, [currentView]);

  const activeHubContext = useMemo(
    () => resolveHubForView(currentView, currentRouteQuery),
    [currentView, currentRouteQuery]
  );

  const renderActiveView = () => {
    if (isHubViewId(currentView)) {
      return <WorkspaceHubView hubId={currentView} />;
    }
    switch (currentView) {
      case 'workflow':
      case 'dashboard':
        return <DashboardView />;
      case 'invoices':
        return <InvoicesView />;
      case 'payments':
        return <PaymentsView />;
      case 'credit-memos':
        return <CreditMemosView />;
      case 'recurring':
        return <RecurringInvoicesView />;
      case 'reminders-log':
        return <RemindersLogView />;
      case 'marketing-messages':
        return <MarketingMessagesView />;
      case 'price-cards':
        return <PriceCardsView />;
      case 'referrals':
        return <ReferralsView />;
      case 'cashier-shift':
        return <CashierShiftView />;
      case 'promotions':
        return <PromotionsView />;
      case 'transcription-redesign':
        return <TranscriptionRedesignView />;
      case 'quotes':
        return <QuotesView />;
      case 'customers':
        return <CustomersView />;
      case 'bills':
        return <BillsView />;
      case 'purchase-orders':
        return <PurchaseOrdersView />;
      case 'auto-replenish':
        return <AutoReplenishView />;
      case 'requisitions':
        return <RequisitionsView />;
      case 'goods-receipts':
        return <GoodsReceiptsView />;
      case 'bill-payments':
        return <BillPaymentsView />;
      case 'vendor-credits':
        return <VendorCreditsView />;
      case 'vendors':
        return <VendorsView />;
      case 'expenses':
        return <ExpensesView />;
      case 'banking':
        return <BankingRegisterView />;
      case 'fixed-assets':
        return <FixedAssetsView />;
      case 'reconciliation':
        return <BankReconciliationView />;
      case 'inventory':
        return <InventoryView />;
      case 'inventory-operations':
        return <InventoryOperationsView />;
      case 'lots':
        return <LotsView />;
      case 'estimates':
        return <QuotesView />;
      case 'quick-print':
        return <QuickPrintView />;
      case 'examinations':
        return <ExaminationView />;
      case 'production-schedule':
        return <ProductionScheduleView />;
      case 'contracts':
        return <PrintingContractsView />;
      case 'payroll':
        return <PayrollView />;
      case 'tax-forms':
        return <TaxFormsView />;
      case 'tax-codes':
        return <TaxCodesView />;
      case 'customer-statement':
        return <ComplianceView />;
      case 'accounts':
        return <ChartOfAccountsView />;
      case 'reports':
        return <ReportsView />;
      case 'finance-controls':
        return <FinanceControlsView />;
      case 'transport-reserve':
        return <TransportReserveView />;
      case 'ai-agent':
        return <AiAgentView />;
      case 'settings':
        return <SettingsView />;
      case 'access-control':
        return <AccessControlView />;
      case 'documents':
        return <AllDocumentsView />;
      case 'smart-operations':
        return <SmartOperationsView />;
      case 'sales-trends':
        return <SalesTrendsView />;
      case 'kpi-scorecard':
        return <KpiScorecardView />;
      case 'bi-dashboard':
        return <BiDashboard />;
      case 'health':
        return <HealthDashboard />;
      case 'system-admin':
        return <SubscriptionManager />;
      case 'delivery-notes':
        return <DeliveryNotesView />;
      case 'sales-orders':
        return <SalesOrdersView />;
      case 'work-orders':
        return <WorkOrdersView />;
      case 'leave-management':
        return <LeaveManagementView />;
      case 'delivery-fleet':
        return (
          <div className="space-y-4 p-3 sm:space-y-6 sm:p-6">
            <DeliveryScheduling />
            <VehicleManagement />
            <DriverManagement />
          </div>
        );
      case 'consent-management':
        return <ConsentManagement />;
      case 'communications-inbox':
        return <InboxView />;
      case 'notifications':
        return <NotificationsView />;
      case 'deduction-rules':
        return <DeductionRulesView />;
      case 'salary-advances':
        return <SalaryAdvanceModal onClose={() => setCurrentView('payroll')} />;
      default:
        return <DashboardView />;
    }
  };

  return (
    <div
      className={`theme-${companyProfile.theme} app-root flex h-[100dvh] min-h-0 flex-col overflow-hidden font-sans text-slate-900 transition-colors dark:text-slate-100`}
    >
      <a href="#main-workspace" className="skip-link">
        Skip to main content
      </a>

      <AppHeader
        isMobileNavOpen={isMobileNavOpen}
        onToggleMobileNav={() => setIsMobileNavOpen(v => !v)}
      />

      <div className="flex-1 flex overflow-hidden min-h-0 min-w-0">
        <SidebarNavigator />

        <main
          id="main-workspace"
          tabIndex={-1}
          className="app-canvas flex-1 min-w-0 overflow-y-auto overflow-x-hidden pb-4 min-[1200px]:pb-0 focus:outline-none print:overflow-visible"
        >
          {!isOnline && (
            <div
              role="status"
              aria-live="polite"
              className="no-print mx-3 mt-3 sm:mx-4 flex items-center gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
            >
              <WifiOff className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
              <span>
                <strong>Offline — online-only mode.</strong> Financial, inventory, payroll, and settings changes require an active server connection and are not queued in the background. Leave open forms intact, reconnect, and retry.
              </span>
            </div>
          )}
          {activeHubContext && activeHubContext.module && canAccessView(currentView, permissions) && (
            <nav aria-label="Module breadcrumb" className="module-breadcrumb no-print">
              <button
                type="button"
                onClick={() => setCurrentView('dashboard')}
                className="module-breadcrumb-btn"
              >
                <Home className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Home</span>
              </button>
              <ChevronRight className="h-3.5 w-3.5 opacity-45" aria-hidden="true" />
              <button
                type="button"
                onClick={() => setCurrentView(activeHubContext.hub.id)}
                className="module-breadcrumb-btn"
              >
                <span>{activeHubContext.hub.title}</span>
              </button>
              <ChevronRight className="h-3.5 w-3.5 opacity-45" aria-hidden="true" />
              <span aria-current="page" className="module-breadcrumb-current">
                {activeHubContext.module.label}
              </span>
            </nav>
          )}
          <ViewErrorBoundary viewKey={currentView} onHome={() => setCurrentView('dashboard')}>
            <Suspense fallback={<ViewLoadingFallback />}>
              {canAccessView(currentView, permissions) ? (
                renderActiveView()
              ) : (
                <AccessDeniedView viewId={currentView} onHome={() => setCurrentView('dashboard')} />
              )}
            </Suspense>
          </ViewErrorBoundary>
        </main>
      </div>

      <StatusBar />

      <MobileBottomNav
        isAllNavOpen={isMobileNavOpen}
        onToggleAllNav={() => setIsMobileNavOpen(v => !v)}
        onNavigateView={() => setIsMobileNavOpen(false)}
      />

      <MobileNavigationOverlay
        open={isMobileNavOpen}
        onClose={() => setIsMobileNavOpen(false)}
      />

      {activeShortcutNotice && (
        <div
          role="status"
          aria-live="polite"
          className={`animate-toast-enter no-print fixed right-3 left-3 bottom-[calc(4.35rem+env(safe-area-inset-bottom,0px))] z-50 flex items-center gap-3 rounded-xl border py-3 pr-2.5 pl-3.5 text-body font-medium shadow-pop backdrop-blur-md min-[600px]:left-auto min-[600px]:right-4 min-[600px]:max-w-sm min-[1200px]:bottom-11 ${
            activeShortcutNotice.tone === 'error'
              ? 'border-rose-500/30 bg-rose-600 text-white'
              : activeShortcutNotice.tone === 'warning'
              ? 'border-amber-400/40 bg-amber-400 text-amber-950'
              : activeShortcutNotice.tone === 'info'
              ? 'border-brand-500/40 bg-brand-600 text-white'
              : 'border-slate-200/80 bg-white text-slate-800 dark:border-white/10 dark:bg-slate-900 dark:text-slate-100'
          }`}
        >
          <span
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
              activeShortcutNotice.tone === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-500/15'
                : 'bg-white/15'
            }`}
            aria-hidden="true"
          >
            {activeShortcutNotice.tone === 'error' ? (
              <AlertTriangle className="h-4 w-4" strokeWidth={1.75} />
            ) : activeShortcutNotice.tone === 'warning' ? (
              <AlertTriangle className="h-4 w-4" strokeWidth={1.75} />
            ) : activeShortcutNotice.tone === 'info' ? (
              <Info className="h-4 w-4" strokeWidth={1.75} />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" strokeWidth={1.75} />
            )}
          </span>
          <span className="min-w-0 flex-1 leading-snug">{activeShortcutNotice.text}</span>
          {activeShortcutNotice.onAction && (
            <button
              type="button"
              onClick={() => {
                const action = activeShortcutNotice.onAction;
                dismissShortcutNotice();
                action?.();
              }}
              className={`shrink-0 rounded-lg px-2.5 py-1 text-2xs font-bold transition-colors ${
                activeShortcutNotice.tone === 'error' || activeShortcutNotice.tone === 'info'
                  ? 'bg-white/20 text-white hover:bg-white/30'
                  : activeShortcutNotice.tone === 'warning'
                  ? 'bg-amber-950/15 text-amber-950 hover:bg-amber-950/25'
                  : 'bg-brand-600 text-white hover:bg-brand-700'
              }`}
            >
              {activeShortcutNotice.actionLabel || 'Retry'}
            </button>
          )}
          <button
            type="button"
            onClick={dismissShortcutNotice}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-black/10 dark:hover:bg-white/10"
            aria-label="Dismiss notification"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      )}

      <LazyModalSlot open={isCommandPaletteOpen} label="Command Palette" onDismiss={() => setIsCommandPaletteOpen(false)}>
        <CommandPalette />
      </LazyModalSlot>
      <LazyModalSlot open={isNewInvoiceOpen} label="New Invoice" onDismiss={() => setIsNewInvoiceOpen(false)}>
        <NewInvoiceModal />
      </LazyModalSlot>
      <LazyModalSlot open={isReceivePaymentOpen} label="Receive Payment" onDismiss={() => setIsReceivePaymentOpen(false)}>
        <ReceivePaymentModal />
      </LazyModalSlot>
      <LazyModalSlot open={isEnterBillOpen} label="Enter Bill" onDismiss={() => setIsEnterBillOpen(false)}>
        <EnterBillModal />
      </LazyModalSlot>
      <LazyModalSlot open={isWriteCheckOpen} label="Write Check" onDismiss={() => setIsWriteCheckOpen(false)}>
        <WriteCheckModal />
      </LazyModalSlot>
      <LazyModalSlot open={isJournalEntryOpen} label="Journal Entry" onDismiss={() => setIsJournalEntryOpen(false)}>
        <JournalEntryModal />
      </LazyModalSlot>
      <LazyModalSlot open={isNewCustomerOpen} label="New Customer" onDismiss={() => setIsNewCustomerOpen(false)}>
        <NewCustomerModal />
      </LazyModalSlot>
      <LazyModalSlot open={isNewVendorOpen} label="New Vendor" onDismiss={() => setIsNewVendorOpen(false)}>
        <NewVendorModal />
      </LazyModalSlot>
      <LazyModalSlot open={isNewItemOpen} label="New Inventory Item" onDismiss={() => setIsNewItemOpen(false)}>
        <NewItemModal />
      </LazyModalSlot>
      <LazyModalSlot open={isNewEmployeeOpen} label="New Employee" onDismiss={() => setIsNewEmployeeOpen(false)}>
        <NewEmployeeModal />
      </LazyModalSlot>
      <LazyModalSlot open={isOcrScannerOpen} label="AI Document OCR" onDismiss={() => setIsOcrScannerOpen(false)}>
        <AiDocumentOcrModal />
      </LazyModalSlot>
      <LazyModalSlot open={isPayBillsOpen} label="Pay Bills" onDismiss={() => setIsPayBillsOpen(false)}>
        <PayBillsModal />
      </LazyModalSlot>
      <LazyModalSlot open={isIifImportOpen} label="IIF Import" onDismiss={() => setIsIifImportOpen(false)}>
        <IifImportModal />
      </LazyModalSlot>
      <LazyModalSlot open={isStatementOpen} label="Customer Statement" onDismiss={() => setIsStatementOpen(false)}>
        <CustomerStatementModal />
      </LazyModalSlot>
      <LazyModalSlot open={Boolean(previewDocument)} label="Document Preview" onDismiss={closeDocumentPreview}>
        <PrimeDocumentPreviewModal />
      </LazyModalSlot>
      <LazyModalSlot open={Boolean(primePreview)} label="PDF Document Preview" onDismiss={closePrimePreview}>
        <PreviewModal
          isOpen={!!primePreview}
          onClose={closePrimePreview}
          type={primePreview?.type as any}
          data={primePreview?.data ?? null}
          title={primePreview?.title}
        />
      </LazyModalSlot>
      <LazyModalSlot open={isPosModalOpen} label="Point of Sale Terminal" onDismiss={() => setIsPosModalOpen(false)}>
        <PosModal />
      </LazyModalSlot>
      <LazyModalSlot open={Boolean(transactionSuccess)} label="Transaction Confirmation" onDismiss={closeTransactionSuccess}>
        <TransactionSuccessModal payload={transactionSuccess} onClose={closeTransactionSuccess} />
      </LazyModalSlot>
    </div>
  );
};

export const AuthenticatedShell: React.FC = () => (
  <AccountingProvider>
    <AppContent />
  </AccountingProvider>
);

export default AuthenticatedShell;
