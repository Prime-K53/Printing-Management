import { lazyWithRetry, type PreloadableComponent } from '../utils/lazyWithRetry';
import { isTestEnvironment } from '../components/animation/motionTokens';

export const ChartOfAccountsView = lazyWithRetry(() =>
  import('../components/views/ChartOfAccountsView').then(m => ({ default: m.ChartOfAccountsView }))
);
export const ReportsView = lazyWithRetry(() =>
  import('../components/views/ReportsView').then(m => ({ default: m.ReportsView }))
);
export const PrintingContractsView = lazyWithRetry(() =>
  import('../components/views/PrintingContractsView').then(m => ({ default: m.PrintingContractsView }))
);
export const ExaminationView = lazyWithRetry(() =>
  import('../components/views/ExaminationView').then(m => ({ default: m.ExaminationView }))
);
export const AllDocumentsView = lazyWithRetry(() =>
  import('../components/views/AllDocumentsView').then(m => ({ default: m.AllDocumentsView }))
);
export const SmartOperationsView = lazyWithRetry(() =>
  import('../components/views/SmartOperationsView').then(m => ({ default: m.SmartOperationsView }))
);
export const DashboardView = lazyWithRetry(() =>
  import('../components/views/DashboardView').then(m => ({ default: m.DashboardView }))
);
export const InvoicesView = lazyWithRetry(() =>
  import('../components/views/InvoicesView').then(m => ({ default: m.InvoicesView }))
);
export const PaymentsView = lazyWithRetry(() =>
  import('../components/views/PaymentsView').then(m => ({ default: m.PaymentsView }))
);
export const CreditMemosView = lazyWithRetry(() =>
  import('../components/views/CreditMemosView').then(m => ({ default: m.CreditMemosView }))
);
export const RecurringInvoicesView = lazyWithRetry(() =>
  import('../components/views/RecurringInvoicesView').then(m => ({ default: m.RecurringInvoicesView }))
);
export const RemindersLogView = lazyWithRetry(() =>
  import('../components/views/RemindersLogView').then(m => ({ default: m.RemindersLogView }))
);
export const MarketingMessagesView = lazyWithRetry(() =>
  import('../components/views/MarketingMessagesView').then(m => ({ default: m.MarketingMessagesView }))
);
export const PriceCardsView = lazyWithRetry(() =>
  import('../components/views/PriceCardsView').then(m => ({ default: m.PriceCardsView }))
);
export const ReferralsView = lazyWithRetry(() =>
  import('../components/views/ReferralsView').then(m => ({ default: m.ReferralsView }))
);
export const CashierShiftView = lazyWithRetry(() =>
  import('../components/views/CashierShiftView').then(m => ({ default: m.CashierShiftView }))
);
export const PromotionsView = lazyWithRetry(() =>
  import('../components/views/PromotionsView').then(m => ({ default: m.PromotionsView }))
);
export const TranscriptionRedesignView = lazyWithRetry(() =>
  import('../components/views/TranscriptionRedesignView').then(m => ({
    default: m.TranscriptionRedesignView,
  }))
);
export const CustomersView = lazyWithRetry(() =>
  import('../components/views/CustomersView').then(m => ({ default: m.CustomersView }))
);
export const SegmentsPriceListsView = lazyWithRetry(() =>
  import('../components/views/SegmentsPriceListsView').then(m => ({ default: m.SegmentsPriceListsView }))
);
export const CustomerContractsAdminView = lazyWithRetry(() =>
  import('../components/views/CustomerContractsAdminView').then(m => ({ default: m.CustomerContractsAdminView }))
);
export const BillsView = lazyWithRetry(() =>
  import('../components/views/BillsView').then(m => ({ default: m.BillsView }))
);
export const ExpensesView = lazyWithRetry(() =>
  import('../components/views/ExpensesView').then(m => ({ default: m.ExpensesView }))
);
export const PurchaseOrdersView = lazyWithRetry(() =>
  import('../components/views/PurchaseOrdersView').then(m => ({ default: m.PurchaseOrdersView }))
);
export const AutoReplenishView = lazyWithRetry(() =>
  import('../components/views/AutoReplenishView').then(m => ({ default: m.AutoReplenishView }))
);
export const RequisitionsView = lazyWithRetry(() =>
  import('../components/views/RequisitionsView').then(m => ({ default: m.RequisitionsView }))
);
export const GoodsReceiptsView = lazyWithRetry(() =>
  import('../components/views/GoodsReceiptsView').then(m => ({ default: m.GoodsReceiptsView }))
);
export const BillPaymentsView = lazyWithRetry(() =>
  import('../components/views/BillPaymentsView').then(m => ({ default: m.BillPaymentsView }))
);
export const VendorCreditsView = lazyWithRetry(() =>
  import('../components/views/VendorCreditsView').then(m => ({ default: m.VendorCreditsView }))
);
export const VendorsView = lazyWithRetry(() =>
  import('../components/views/VendorsView').then(m => ({ default: m.VendorsView }))
);
export const BankingRegisterView = lazyWithRetry(() =>
  import('../components/views/BankingRegisterView').then(m => ({ default: m.BankingRegisterView }))
);
export const BankReconciliationView = lazyWithRetry(() =>
  import('../components/views/BankReconciliationView').then(m => ({ default: m.BankReconciliationView }))
);
export const InventoryView = lazyWithRetry(() =>
  import('../components/views/InventoryView').then(m => ({ default: m.InventoryView }))
);
export const QuickPrintView = lazyWithRetry(() =>
  import('../components/views/QuickPrintView').then(m => ({ default: m.QuickPrintView }))
);
export const PayrollView = lazyWithRetry(() =>
  import('../components/views/PayrollView').then(m => ({ default: m.PayrollView }))
);
export const TaxFormsView = lazyWithRetry(() =>
  import('../components/views/TaxFormsView').then(m => ({ default: m.TaxFormsView }))
);
export const SalesTrendsView = lazyWithRetry(() =>
  import('../components/bi/SalesTrendsView').then(m => ({ default: m.SalesTrendsView }))
);
export const KpiScorecardView = lazyWithRetry(() =>
  import('../components/bi/SalesTrendsView').then(m => ({ default: m.KpiScorecardView }))
);
export const BiDashboard = lazyWithRetry(() =>
  import('../components/bi/BiDashboard').then(m => ({ default: m.BiDashboard }))
);
export const CustomerIntelligenceDashboard = lazyWithRetry(() =>
  import('../components/views/CustomerIntelligenceDashboard').then(m => ({
    default: m.CustomerIntelligenceDashboard,
  }))
);
export const HealthDashboard = lazyWithRetry(() =>
  import('../components/admin/HealthDashboard').then(m => ({ default: m.HealthDashboard }))
);
export const SubscriptionManager = lazyWithRetry(() =>
  import('../components/admin/SubscriptionManager').then(m => ({ default: m.SubscriptionManager }))
);
export const VehicleManagement = lazyWithRetry(() =>
  import('../components/delivery/VehicleManagement').then(m => ({ default: m.VehicleManagement }))
);
export const DriverManagement = lazyWithRetry(() =>
  import('../components/delivery/VehicleManagement').then(m => ({ default: m.DriverManagement }))
);
export const DeliveryScheduling = lazyWithRetry(() =>
  import('../components/delivery/DeliveryScheduling').then(m => ({ default: m.DeliveryScheduling }))
);
export const DeliveryNotesView = lazyWithRetry(() =>
  import('../components/delivery/DeliveryNotesView').then(m => ({ default: m.DeliveryNotesView }))
);
export const SalesOrdersView = lazyWithRetry(() =>
  import('../components/views/SalesOrdersView').then(m => ({ default: m.SalesOrdersView }))
);
export const WorkOrdersView = lazyWithRetry(() =>
  import('../components/views/WorkOrdersView').then(m => ({ default: m.WorkOrdersView }))
);
export const LeaveManagementView = lazyWithRetry(() =>
  import('../components/payroll/LeaveManagementView').then(m => ({ default: m.LeaveManagementView }))
);
export const ConsentManagement = lazyWithRetry(() =>
  import('../components/communications/ConsentManagement').then(m => ({ default: m.ConsentManagement }))
);
export const InboxView = lazyWithRetry(() =>
  import('../components/communications/InboxView').then(m => ({ default: m.InboxView }))
);
export const NotificationsView = lazyWithRetry(() =>
  import('../components/views/NotificationsView').then(m => ({ default: m.NotificationsView }))
);
export const DeductionRulesView = lazyWithRetry(() =>
  import('../components/payroll/DeductionRulesView').then(m => ({ default: m.DeductionRulesView }))
);
export const SalaryAdvanceModal = lazyWithRetry(() =>
  import('../components/payroll/SalaryAdvanceModal').then(m => ({ default: m.SalaryAdvanceModal }))
);
export const FinanceControlsView = lazyWithRetry(() =>
  import('../components/views/FinanceControlsView').then(m => ({ default: m.FinanceControlsView }))
);
export const TransportReserveView = lazyWithRetry(() =>
  import('../components/views/TransportReserveView').then(m => ({ default: m.TransportReserveView }))
);
export const CustomerAdvancesView = lazyWithRetry(() =>
  import('../components/views/CustomerAdvancesView').then(m => ({ default: m.CustomerAdvancesView }))
);
export const SalesExchangeView = lazyWithRetry(() =>
  import('../components/views/SalesExchangeView').then(m => ({ default: m.SalesExchangeView }))
);
export const SigRecoveryView = lazyWithRetry(() =>
  import('../components/views/SigRecoveryView').then(m => ({ default: m.SigRecoveryView }))
);
export const AiAgentView = lazyWithRetry(() =>
  import('../components/views/AiAgentView').then(m => ({ default: m.AiAgentView }))
);
export const SettingsView = lazyWithRetry(() =>
  import('../components/views/SettingsView').then(m => ({ default: m.SettingsView }))
);
export const AccessControlView = lazyWithRetry(() =>
  import('../components/views/AccessControlView').then(m => ({ default: m.AccessControlView }))
);
export const FixedAssetsView = lazyWithRetry(() =>
  import('../components/views/FixedAssetsView').then(m => ({ default: m.FixedAssetsView }))
);
export const InventoryOperationsView = lazyWithRetry(() =>
  import('../components/views/InventoryOperationsView').then(m => ({
    default: m.InventoryOperationsView,
  }))
);
export const LotsView = lazyWithRetry(() =>
  import('../components/views/LotsView').then(m => ({ default: m.LotsView }))
);
export const ProductionScheduleView = lazyWithRetry(() =>
  import('../components/views/ProductionScheduleView').then(m => ({
    default: m.ProductionScheduleView,
  }))
);
export const TaxCodesView = lazyWithRetry(() =>
  import('../components/views/TaxCodesView').then(m => ({ default: m.TaxCodesView }))
);
export const QuotesView = lazyWithRetry(() =>
  import('../components/views/QuotesView').then(m => ({ default: m.QuotesView }))
);
export const ComplianceView = lazyWithRetry(() =>
  import('../components/views/ComplianceView').then(m => ({ default: m.ComplianceView }))
);
export const GrowthPortalDeskView = lazyWithRetry(() =>
  import('../components/views/GrowthPortalDeskView').then(m => ({
    default: m.GrowthPortalDeskView,
  }))
);

const VIEW_PRELOAD_MAP: Record<string, Array<PreloadableComponent<any>>> = {
  dashboard: [DashboardView],
  workflow: [DashboardView],
  invoices: [InvoicesView],
  payments: [PaymentsView],
  'credit-memos': [CreditMemosView],
  recurring: [RecurringInvoicesView],
  'reminders-log': [RemindersLogView],
  'marketing-messages': [MarketingMessagesView],
  'price-cards': [PriceCardsView],
  referrals: [ReferralsView],
  'cashier-shift': [CashierShiftView],
  promotions: [PromotionsView],
  'transcription-redesign': [TranscriptionRedesignView],
  quotes: [QuotesView],
  estimates: [QuotesView],
  customers: [CustomersView],
  'segments-pricing': [SegmentsPriceListsView],
  'customer-contracts': [CustomerContractsAdminView],
  'growth-portal': [GrowthPortalDeskView],
  bills: [BillsView],
  'purchase-orders': [PurchaseOrdersView],
  'auto-replenish': [AutoReplenishView],
  requisitions: [RequisitionsView],
  'goods-receipts': [GoodsReceiptsView],
  'bill-payments': [BillPaymentsView],
  'vendor-credits': [VendorCreditsView],
  vendors: [VendorsView],
  expenses: [ExpensesView],
  banking: [BankingRegisterView],
  'fixed-assets': [FixedAssetsView],
  reconciliation: [BankReconciliationView],
  inventory: [InventoryView],
  'inventory-operations': [InventoryOperationsView],
  lots: [LotsView],
  'quick-print': [QuickPrintView],
  examinations: [ExaminationView],
  'production-schedule': [ProductionScheduleView],
  contracts: [PrintingContractsView],
  payroll: [PayrollView],
  'tax-forms': [TaxFormsView],
  'tax-codes': [TaxCodesView],
  'customer-statement': [ComplianceView],
  accounts: [ChartOfAccountsView],
  reports: [ReportsView],
  'finance-controls': [FinanceControlsView],
  'transport-reserve': [TransportReserveView],
  'customer-advances': [CustomerAdvancesView],
  'sales-exchanges': [SalesExchangeView],
  'sig-recovery': [SigRecoveryView],
  'ai-agent': [AiAgentView],
  settings: [SettingsView],
  'access-control': [AccessControlView],
  documents: [AllDocumentsView],
  'smart-operations': [SmartOperationsView],
  'sales-trends': [SalesTrendsView],
  'kpi-scorecard': [KpiScorecardView],
  'bi-dashboard': [BiDashboard],
  'customer-intelligence': [CustomerIntelligenceDashboard],
  health: [HealthDashboard],
  'system-admin': [SubscriptionManager],
  'delivery-notes': [DeliveryNotesView],
  'sales-orders': [SalesOrdersView],
  'work-orders': [WorkOrdersView],
  'leave-management': [LeaveManagementView],
  'delivery-fleet': [DeliveryScheduling, VehicleManagement, DriverManagement],
  'consent-management': [ConsentManagement],
  'communications-inbox': [InboxView],
  notifications: [NotificationsView],
  'deduction-rules': [DeductionRulesView],
  'salary-advances': [SalaryAdvanceModal],
};

/**
 * Prefetch the JavaScript bundle for a route view (e.g. on nav hover/focus).
 */
export function preloadViewModule(viewId: string): void {
  if (isTestEnvironment()) return;
  const targets = VIEW_PRELOAD_MAP[viewId];
  if (!targets) return;
  for (const comp of targets) {
    void comp.preload();
  }
}

const CORE_PRELOAD_QUEUE = [
  'dashboard',
  'invoices',
  'payments',
  'customers',
  'bills',
  'vendors',
  'inventory',
  'reports',
  'bi-dashboard',
  'sales-trends',
  'contracts',
  'quotes',
  'sales-orders',
  'work-orders',
  'accounts',
  'banking',
  'documents',
  'settings',
];

let idlePreloadStarted = false;

/**
 * Gently warm the most frequently navigated ERP modules after initial workspace
 * hydration so route changes render immediately without showing loading skeletons.
 */
export function preloadCoreWorkspaceModules(): () => void {
  if (isTestEnvironment() || typeof window === 'undefined' || idlePreloadStarted) {
    return () => {};
  }
  idlePreloadStarted = true;
  let cancelled = false;
  let timer: number | null = null;
  let idx = 0;

  const pump = () => {
    if (cancelled || idx >= CORE_PRELOAD_QUEUE.length) return;
    // Prefetch 2 modules per idle slice so we don't compete with interactive clicks.
    const batch = CORE_PRELOAD_QUEUE.slice(idx, idx + 2);
    idx += 2;
    batch.forEach(preloadViewModule);
    if (idx < CORE_PRELOAD_QUEUE.length) {
      timer = window.setTimeout(scheduleNext, 220);
    }
  };

  const scheduleNext = () => {
    if (cancelled) return;
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof w.requestIdleCallback === 'function') {
      w.requestIdleCallback(() => pump(), { timeout: 1200 });
    } else {
      timer = window.setTimeout(pump, 160);
    }
  };

  timer = window.setTimeout(scheduleNext, 350);

  return () => {
    cancelled = true;
    if (timer !== null) window.clearTimeout(timer);
  };
}
