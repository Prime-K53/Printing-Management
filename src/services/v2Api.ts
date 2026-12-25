/**
 * Typed client for the V2 gap-closure endpoints (WS-2 … WS-9).
 *
 * Everything funnels through `requestJson` from `http.ts` so cookie session,
 * CSRF headers, error shaping and session-expiry handling stay in one place.
 */
import { buildQuery, downloadBlob, getAuthHeaders, requestBlob, requestJson } from './http';

// ─── WS-8 Business intelligence ────────────────────────────────────────────

export interface SalesTrend {
  period: string;
  invoiceCount: number;
  revenue: string;
  cost: string;
  margin: string;
}

export interface GroupedSalesTrend {
  groupKey: string;
  groupLabel: string;
  invoiceCount: number;
  revenue: string;
  cost: string;
  margin: string;
}

export interface KpiScorecard {
  totalInvoices: number;
  totalRevenue: string;
  totalCost: string;
  grossProfit: string;
  grossMargin: string;
  revenueTarget: string | null;
  revenueVariance: string | null;
  totalCustomers: number;
  totalInventoryItems: number;
  outstandingReceivables: string;
}

export interface KpiTarget {
  id: number;
  kpiKey: string;
  targetValue: string;
  period: string;
  effectiveFrom: string;
}

export interface ArAgeingBucket {
  bucket: 'current' | '1-30' | '31-60' | '61-90' | '90+';
  count: number;
  amount: string;
}

export interface SalesSplit {
  settled: string;
  outstanding: string;
  total: string;
}

export interface StockValuationItem {
  itemId: number;
  sku: string;
  name: string;
  itemType: string;
  onHand: string;
  unitCost: string;
  totalValue: string;
}

export interface PrintingJobEfficiency {
  jobId: number;
  jobNumber: string;
  status: string;
  totalCost: string;
  totalRevenue: string;
  margin: string;
  marginPct: string;
}

export interface PayrollCostSummary {
  totalGross: string;
  totalPAYE: string;
  totalPensionEmployee: string;
  totalPensionEmployer: string;
  totalOtherDeductions: string;
  totalNet: string;
  headcount: number;
}

export interface RevenueDrilldownRow {
  id: number;
  number: string;
  customer: string;
  date: string;
  total: string;
  status: string;
}

export interface BiReconciliation {
  balanced: boolean;
  invoiceRevenue: string;
  glRevenue: string;
  invoiceReceivables: string;
  glReceivables: string;
  checks: Array<{
    name: string;
    ok: boolean;
    gated: boolean;
    invoice: string;
    gl: string;
    difference: string;
  }>;
}

export interface CashFlowAccountBalance {
  accountId: number;
  code: string;
  name: string;
  detailType?: string;
  bankKind?: string | null;
  balance: string;
}

export interface CashFlowHorizonBucket {
  bucket: 'overdue' | '0-30d' | '31-60d' | '61-90d' | '90d+';
  expectedReceiptsGross: string;
  expectedReceiptsWeighted: string;
  expectedPayments: string;
  netCashFlow: string;
  receiptCount: number;
  paymentCount: number;
}

export interface CashFlowWeeklyPoint {
  weekIndex: number;
  weekStart: string;
  weekEnd: string;
  expectedInflowsGross: string;
  expectedInflowsWeighted: string;
  expectedOutflows: string;
  netFlowWeighted: string;
  projectedCashGross: string;
  projectedCashWeighted: string;
}

export interface CashFlowLineItem {
  direction: 'inflow' | 'outflow';
  sourceType: 'invoice' | 'sales_order' | 'contract_milestone' | 'bill' | 'purchase_order' | 'payroll_estimate';
  reference: string;
  counterparty: string;
  dueDate: string;
  amount: string;
  weightedAmount: string;
  confidencePct: number;
  daysFromToday: number;
}

export interface CashFlowForecast {
  asOfDate: string;
  horizonDays: number;
  openingCash: string;
  bankAccounts: CashFlowAccountBalance[];
  totalExpectedInflowsGross: string;
  totalExpectedInflowsWeighted: string;
  totalExpectedOutflows: string;
  projectedNetCashFlow: string;
  projectedEndingCash: string;
  lowestProjectedCash: string;
  lowestProjectedDate: string;
  cashShortfallRisk: boolean;
  historical90dInflowRunRatePerWeek: string;
  historical90dOutflowRunRatePerWeek: string;
  estimatedMonthlyPayroll: string;
  buckets: CashFlowHorizonBucket[];
  weeklyProjection: CashFlowWeeklyPoint[];
  upcomingItems: CashFlowLineItem[];
}

export interface ProductionDemandByType {
  jobType: string;
  historicalJobs: number;
  historicalSheets: string;
  historicalImpressions: string;
  backlogJobs: number;
  projectedJobsNextHorizon: number;
  projectedSheetsNextHorizon: string;
  projectedImpressionsNextHorizon: string;
}

export interface ProductionDemandPoint {
  weekStart: string;
  kind: 'actual' | 'forecast';
  jobs: number;
  sheets: number;
  impressions: number;
  committedMilestoneImpressions: number;
}

export interface ProductionMaterialForecast {
  itemId: number;
  sku: string;
  name: string;
  usageUnit: string;
  onHand: string;
  trailing30dDailyRate: string;
  projectedHorizonDemand: string;
  committedMilestoneDemand: string;
  totalProjectedRequired: string;
  projectedGap: string;
  daysCover: string | null;
  status: 'sufficient' | 'tight' | 'shortfall';
}

export interface ProductionDemandForecast {
  horizonDays: number;
  quoteConversionRatePct: string;
  summary: {
    historicalWeeklyJobs: string;
    historicalWeeklyImpressions: string;
    committedBacklogJobs: number;
    committedBacklogImpressions: string;
    pipelineQuotesCount: number;
    pipelineExpectedJobs: string;
    scheduledMilestonesCount: number;
    projectedJobsNextHorizon: number;
    projectedSheetsNextHorizon: string;
    projectedImpressionsNextHorizon: string;
  };
  byJobType: ProductionDemandByType[];
  weeklyTimeline: ProductionDemandPoint[];
  materialDemand: ProductionMaterialForecast[];
}

export interface CustomerSegmentSummary {
  segment: string;
  customerCount: number;
  activeBuyers: number;
  totalRevenue: string;
  totalMargin: string;
  marginPct: string;
  revenueSharePct: string;
}

export interface CustomerPurchasingTrendRow {
  customerId: number;
  customerName: string;
  customerType: string;
  invoiceCount: number;
  totalSpend: string;
  totalMargin: string;
  marginPct: string;
  avgOrderValue: string;
  firstOrderDate: string | null;
  lastOrderDate: string | null;
  daysSinceLastOrder: number | null;
  avgReorderDays: number | null;
  recentPeriodSpend: string;
  priorPeriodSpend: string;
  growthPct: string | null;
  trend: 'growing' | 'stable' | 'declining' | 'new' | 'dormant';
}

export interface MonthlyCustomerActivity {
  month: string;
  activeCustomers: number;
  repeatCustomers: number;
  revenue: string;
}

export interface CustomerPurchasingTrends {
  months: number;
  summary: {
    totalActiveCustomers: number;
    buyersInWindow: number;
    repeatBuyerRatePct: string;
    averageOrderValue: string;
    topCustomerConcentrationPct: string;
    growingCount: number;
    decliningOrDormantCount: number;
  };
  bySegment: CustomerSegmentSummary[];
  customers: CustomerPurchasingTrendRow[];
  monthlyActivity: MonthlyCustomerActivity[];
}

export interface SupplierPerformanceRow {
  vendorId: number;
  vendorCode: string | null;
  vendorName: string;
  category: string;
  status: string;
  isPreferred: boolean;
  poCount: number;
  totalPoValue: string;
  totalBilledValue: string;
  openBalance: string;
  overduePoCount: number;
  onTimeDeliveryPct: number | null;
  fulfillmentRatePct: number | null;
  billingAccuracyPct: number | null;
  avgDeliveryDelayDays: number | null;
  anomalyFlags: number;
  overallScore: number | null;
  tier: 'A' | 'B' | 'C' | 'D' | 'Unrated';
}

export interface SupplierPerformanceSummary {
  summary: {
    totalActiveSuppliers: number;
    ratedSuppliers: number;
    averageScore: string | null;
    preferredCount: number;
    atRiskCount: number;
    overduePoCount: number;
  };
  suppliers: SupplierPerformanceRow[];
}

export interface MachineEfficiencyRow {
  machineId: number;
  machineCode: string;
  name: string;
  machineType: string;
  status: string;
  speedPpm: number | null;
  clickCostPerImp: string;
  meterImpressions: number;
  jobsProcessed: number;
  impressionsProcessed: number;
  sheetsProcessed: number;
  activeHours: string;
  availableHours: string;
  downtimeHours: string;
  downtimeEvents: number;
  topDowntimeReason: string | null;
  utilisationPct: string;
  utilisationBasis: 'logged_hours' | 'throughput_capacity';
  availabilityPct: string;
  goodSheets: number;
  spoilageSheets: number;
  materialYieldPct: string;
  qcInspections: number;
  qcPassRatePct: string | null;
  machineRevenue: string;
  machineCost: string;
  revenuePerHour: string;
  oeePct: string;
}

export interface MachineUtilisationSummary {
  lookbackDays: number;
  availableHoursPerMachine: string;
  summary: {
    totalMachines: number;
    activeMachines: number;
    avgUtilisationPct: string;
    avgOeePct: string;
    totalDowntimeHours: string;
    overallMaterialYieldPct: string;
    overallQcPassRatePct: string | null;
    totalImpressionsInWindow: number;
  };
  machines: MachineEfficiencyRow[];
}

export interface PricingScenarioInput {
  lookbackDays?: number;
  priceChangePct?: number;
  volumeChangePct?: number;
  paperCostChangePct?: number;
  tonerCostChangePct?: number;
  labourOverheadChangePct?: number;
  wasteReductionPct?: number;
  targetGrossMarginPct?: number;
  jobTypeFilter?: string;
}

export interface ScenarioSnapshot {
  revenue: string;
  paperCost: string;
  tonerCost: string;
  wasteCost: string;
  labourAndMachineCost: string;
  otherCogs: string;
  totalCogs: string;
  grossProfit: string;
  grossMarginPct: string;
  operatingExpenses: string;
  netOperatingProfit: string;
  netMarginPct: string;
  breakEvenRevenue: string;
  jobCount: number;
}

export interface ScenarioSensitivityCell {
  priceChangePct: number;
  materialCostChangePct: number;
  projectedGrossMarginPct: string;
  projectedNetProfit: string;
}

export interface ScenarioJobTypeBreakdown {
  jobType: string;
  jobCount: number;
  baselineRevenue: string;
  projectedRevenue: string;
  baselineMarginPct: string;
  projectedMarginPct: string;
  belowMarginFloor: boolean;
}

export interface PricingProfitabilityScenarioResult {
  lookbackDays: number;
  minimumMarginFloorPct: string;
  defaultMarkupPct: string;
  inputs: Required<Omit<PricingScenarioInput, 'lookbackDays' | 'jobTypeFilter'>> & {
    jobTypeFilter: string;
  };
  baseline: ScenarioSnapshot;
  projected: ScenarioSnapshot;
  deltas: {
    revenueDelta: string;
    grossProfitDelta: string;
    grossMarginPtsDelta: string;
    netProfitDelta: string;
  };
  requiredPriceChangeForTargetMarginPct: string | null;
  sensitivityMatrix: ScenarioSensitivityCell[];
  byJobType: ScenarioJobTypeBreakdown[];
}

export const biApi = {
  salesTrends: (period = 'monthly', params?: { startDate?: string; endDate?: string }) =>
    requestJson<{ trends: SalesTrend[] }>(
      `/api/bi/sales-trends${buildQuery({ period, ...(params || {}) })}`
    ),
  salesTrendsGrouped: (groupBy: 'product' | 'category' | 'customer', period = 'monthly') =>
    requestJson<{ trends: GroupedSalesTrend[] }>(
      `/api/bi/sales-trends${buildQuery({ period, groupBy })}`
    ),
  kpiScorecard: (params?: { startDate?: string; endDate?: string }) =>
    requestJson<{ kpis: KpiScorecard }>(`/api/bi/kpi-scorecard${buildQuery(params || {})}`),
  kpiTargets: () => requestJson<{ targets: KpiTarget[] }>('/api/bi/kpi-targets'),
  upsertKpiTarget: (payload: { kpiKey: string; targetValue: number; period?: string }) =>
    requestJson<{ target: KpiTarget }>('/api/bi/kpi-targets', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  arAgeing: (params?: { branchId?: string }) =>
    requestJson<{ buckets: ArAgeingBucket[] }>(`/api/bi/ar-ageing${buildQuery(params || {})}`),
  salesSplit: (params?: { startDate?: string; endDate?: string }) =>
    requestJson<SalesSplit>(`/api/bi/sales-split${buildQuery(params || {})}`),
  stockValuation: () => requestJson<{ items: StockValuationItem[] }>('/api/bi/stock-valuation'),
  jobEfficiency: () =>
    requestJson<{ jobs: PrintingJobEfficiency[] }>('/api/bi/printing-job-efficiency'),
  payrollCost: () => requestJson<PayrollCostSummary>('/api/bi/payroll-cost-analysis'),
  drilldownRevenue: (limit = 50, params?: { startDate?: string; endDate?: string }) =>
    requestJson<{ rows: RevenueDrilldownRow[] }>(
      `/api/bi/drilldown/revenue${buildQuery({ limit, ...(params || {}) })}`
    ),
  reconciliation: () => requestJson<BiReconciliation>('/api/bi/reconciliation'),
  inventoryTurnover: () =>
    requestJson<{ items: Array<{ name: string; sku: string; onHand: string; totalMovement: string }> }>(
      '/api/bi/inventory-turnover'
    ),
  cashierPerformance: () =>
    requestJson<{
      cashiers: Array<{ cashier: string; orderCount: number; totalSales: string }>;
    }>('/api/bi/pos-cashier-performance'),
  cashFlowForecast: (horizonDays = 90, collectionRatePct?: number) =>
    requestJson<EnhancedCashFlowForecast>(
      `/api/bi/cash-flow-forecast${buildQuery({
        horizonDays,
        ...(collectionRatePct !== undefined ? { collectionRatePct } : {}),
      })}`
    ),
  productionDemandForecast: (horizonDays = 60) =>
    requestJson<ProductionDemandForecast>(
      `/api/bi/production-demand-forecast${buildQuery({ horizonDays })}`
    ),
  customerTrends: (months = 12) =>
    requestJson<CustomerPurchasingTrends>(`/api/bi/customer-trends${buildQuery({ months })}`),
  supplierPerformance: () =>
    requestJson<SupplierPerformanceSummary>('/api/bi/supplier-performance'),
  machineEfficiency: (lookbackDays = 30) =>
    requestJson<MachineUtilisationSummary>(
      `/api/bi/machine-efficiency${buildQuery({ lookbackDays })}`
    ),
  pricingScenario: (input: PricingScenarioInput) =>
    requestJson<PricingProfitabilityScenarioResult>('/api/bi/pricing-scenario', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  // Phase B–K Management Intelligence
  branches: () =>
    requestJson<{ branches: AccessibleBranchOption[]; isRestricted: boolean }>('/api/bi/branches'),
  executiveSummary: (params?: { preset?: string; startDate?: string; endDate?: string; branchId?: string }) =>
    requestJson<ExecutiveManagementSummary>(`/api/bi/executive-summary${buildQuery(params || {})}`),
  branchComparison: (params?: { preset?: string; startDate?: string; endDate?: string }) =>
    requestJson<BranchPerformanceComparison>(`/api/bi/branch-comparison${buildQuery(params || {})}`),
  productProfitability: (params?: { preset?: string; startDate?: string; endDate?: string; branchId?: string }) =>
    requestJson<ProductProfitabilityReport>(`/api/bi/product-profitability${buildQuery(params || {})}`),
  customerIntelligence: (params?: { preset?: string; startDate?: string; endDate?: string; branchId?: string }) =>
    requestJson<CustomerIntelligenceReport>(`/api/bi/customer-intelligence${buildQuery(params || {})}`),
  salesForecast: (params?: { horizonMonths?: number; branchId?: string }) =>
    requestJson<SalesForecastReport>(`/api/bi/sales-forecast${buildQuery(params || {})}`),
  stockIntelligence: () =>
    requestJson<StockInvestmentReport>('/api/bi/stock-intelligence'),
  productionWastage: (params?: { preset?: string; startDate?: string; endDate?: string; branchId?: string }) =>
    requestJson<ProductionWastageReport>(`/api/bi/production-wastage${buildQuery(params || {})}`),
  budgetVsActual: (params?: { fiscalYear?: number; startMonth?: number; endMonth?: number }) =>
    requestJson<BudgetVsActualIntelligence>(`/api/bi/budget-vs-actual${buildQuery(params || {})}`),
  exceptions: (params?: { status?: string; category?: string }) =>
    requestJson<ManagementExceptionsResponse>(`/api/bi/exceptions${buildQuery(params || {})}`),
  refreshExceptions: () =>
    requestJson<{ refreshedAlerts: number }>('/api/bi/exceptions/refresh', { method: 'POST' }),
  updateExceptionStatus: (id: number, status: 'open' | 'acknowledged' | 'resolved' | 'dismissed') =>
    requestJson<{ alert: unknown }>(`/api/bi/exceptions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  customerRetention: (params?: { inactiveDays?: number; branchId?: string }) =>
    requestJson<CustomerRetentionAndGrowthReport>(`/api/bi/customer-retention${buildQuery(params || {})}`),
};

export interface CustomerRetentionAndGrowthReport {
  asOfDate: string;
  inactiveThresholdDays: number;
  lifetimeRevenueDefinition: string;
  summary: {
    activeOrderingCustomers: number;
    repeatCustomers: number;
    repeatRatePct: string | null;
    retentionRate90dPct: string | null;
    inactiveCustomersCount: number;
    decliningFrequencyCount: number;
    averageOrderValue: number;
    totalLifetimeRevenue: number;
    openQuoteOpportunitiesCount: number;
    openQuoteOpportunitiesValue: number;
  };
  salesByProductCategory: Array<{
    itemType: string;
    revenue: number;
    invoiceLines: number;
  }>;
  customers: Array<{
    customerId: number;
    companyName: string;
    customerType: string;
    totalOrders: number;
    lifetimeRevenue: number;
    averageOrderValue: number;
    lastOrderDate: string | null;
    daysSinceLastOrder: number | null;
    ordersLast90d: number;
    ordersPrev90d: number;
    isRepeatCustomer: boolean;
    isInactive: boolean;
    isDecliningFrequency: boolean;
    openQuotesCount: number;
    openQuotesValue: number;
    recommendedDraftAction: string | null;
  }>;
  governanceNote: string;
}

// ─── Phase B–K Management Intelligence Types ──────────────────────────────

export interface AccessibleBranchOption {
  id: number | null;
  code: string;
  name: string;
  customerName: string | null;
  isHeadOffice: boolean;
}

export interface ExecutivePeriodMeta {
  preset: string;
  label: string;
  startDate: string;
  endDate: string;
  days: number;
  prevLabel: string;
  prevStartDate: string;
  prevEndDate: string;
  prevDays: number;
  isEqualLength: boolean;
}

export interface ExecutiveKpiCard {
  key: string;
  label: string;
  unit: 'currency' | 'percent' | 'count' | 'unit';
  provenance: 'actual' | 'calculated' | 'estimated';
  sourceLabel: string;
  drilldownRoute: string;
  periodLabel: string;
  hint?: string;
  current: string;
  currentNumber: number;
  previous: string;
  previousNumber: number;
  changeAbs: string;
  changeAbsNumber: number;
  changePct: string | null;
}

export interface ExecutiveManagementSummary {
  period: ExecutivePeriodMeta;
  scope: {
    mode: 'all' | 'head_office' | 'single' | 'subset';
    selectedBranchId: number | null;
    isBranchRestricted: boolean;
    companyWideGlVisible: boolean;
    basis: 'accrual';
    note: string;
  };
  financialBasisDistinction: {
    accrualRevenue: string;
    accrualRevenueNumber: number;
    cashReceivedInPeriod: string;
    cashReceivedInPeriodNumber: number;
    accrualNetProfit: string;
    accrualNetProfitNumber: number;
    receivablesBalance: string;
    receivablesBalanceNumber: number;
    availableCashAndBank: string;
    availableCashAndBankNumber: number;
    customerAdvancesLiability: string;
    customerAdvancesLiabilityNumber: number;
    fifoInventoryValue: string;
    fifoInventoryValueNumber: number;
  };
  liquidBalances: {
    cash: string;
    cashNumber: number;
    bank: string;
    bankNumber: number;
    mobileMoney: string;
    mobileMoneyNumber: number;
    total: string;
    totalNumber: number;
    accounts: Array<{
      id: number;
      code: string;
      name: string;
      bucket: 'cash' | 'bank' | 'mobile_money' | 'credit_card';
      balance: string;
      balanceNumber: number;
    }>;
  };
  financialKpis: ExecutiveKpiCard[];
  operationalKpis: ExecutiveKpiCard[];
  glReconciliationOk: boolean;
  glReconciliationDiff: string;
}

export interface BranchStatementRow {
  branchKey: string;
  branchId: number | null;
  branchCode: string;
  branchName: string;
  isHeadOffice: boolean;
  revenue: string;
  revenueNumber: number;
  costOfSales: string;
  costOfSalesNumber: number;
  grossProfit: string;
  grossProfitNumber: number;
  grossMarginPct: string;
  operatingExpenses: string | null;
  operatingExpensesNumber: number | null;
  operatingProfit: string | null;
  operatingProfitNumber: number | null;
  invoiceCount: number;
  averageTransactionValue: string;
  averageTransactionValueNumber: number;
  cashCollected: string;
  cashCollectedNumber: number;
  outstandingReceivables: string;
  outstandingReceivablesNumber: number;
  collectionEfficiencyPct: string;
  customerCount: number;
  newCustomersInPeriod: number;
  jobsCompleted: number;
  wastageCost: string;
  wastageCostNumber: number;
  reprintCount: number;
  drilldownRoute: string;
}

export interface BranchPerformanceComparison {
  period: ExecutivePeriodMeta;
  isRestricted: boolean;
  headOffice: BranchStatementRow | null;
  branches: BranchStatementRow[];
  consolidated: BranchStatementRow | null;
  unallocatedCosts: {
    operatingExpenses: string;
    operatingExpensesNumber: number;
    note: string;
  } | null;
  rankings: {
    byRevenue: Array<{ branchName: string; value: number; formatted: string }>;
    byProfitability: Array<{ branchName: string; value: number; formatted: string }>;
    byCollectionEfficiency: Array<{ branchName: string; value: number; formatted: string }>;
    byProductionEfficiency: Array<{ branchName: string; jobsCompleted: number; wastageCost: number }>;
  };
  eliminationNote: string;
}

export interface ProductProfitabilityRow {
  itemId: number;
  sku: string;
  name: string;
  itemType: 'raw_material' | 'printed_product' | 'stationery' | 'printing_service';
  unitsSold: number;
  salesRevenue: string;
  salesRevenueNumber: number;
  discounts: string;
  discountsNumber: number;
  returns: string;
  returnsNumber: number;
  actualMaterialAndCogs: string;
  actualMaterialAndCogsNumber: number;
  wastageAndReprintCost: string;
  wastageAndReprintCostNumber: number;
  directLabourAndMachineCost: string;
  directLabourAndMachineCostNumber: number;
  grossProfit: string;
  grossProfitNumber: number;
  grossMarginPct: string;
  netContribution: string;
  netContributionNumber: number;
  prevRevenueNumber: number;
  prevUnitCostNumber: number;
  currentUnitCostNumber: number;
  costBasis: 'fifo_actual' | 'invoice_line_cost' | 'job_actual';
  drilldownRoute: string;
}

export interface ProductProfitabilityReport {
  period: ExecutivePeriodMeta;
  summary: {
    totalRevenue: string;
    totalRevenueNumber: number;
    totalCogs: string;
    totalCogsNumber: number;
    totalGrossProfit: string;
    totalGrossProfitNumber: number;
    overallMarginPct: string;
    totalWastageAndReprint: string;
    totalWastageAndReprintNumber: number;
  };
  byItemType: Array<{
    itemType: string;
    revenue: number;
    cogs: number;
    grossProfit: number;
    marginPct: string;
    itemCount: number;
  }>;
  items: ProductProfitabilityRow[];
  insights: {
    mostProfitable: Array<{ itemId: number; name: string; value: number; drilldownRoute: string }>;
    highestRevenue: Array<{ itemId: number; name: string; value: number; drilldownRoute: string }>;
    lowMargin: Array<{ itemId: number; name: string; marginPct: string; drilldownRoute: string }>;
    lossMaking: Array<{ itemId: number; name: string; netContribution: number; drilldownRoute: string }>;
    increasingCosts: Array<{ itemId: number; name: string; prevUnitCost: number; currentUnitCost: number; drilldownRoute: string }>;
    fallingSales: Array<{ itemId: number; name: string; prevRevenue: number; currentRevenue: number; drilldownRoute: string }>;
    highWastage: Array<{ itemId: number; name: string; wastageCost: number; drilldownRoute: string }>;
  };
}

export interface CustomerIntelligenceRow {
  customerId: number;
  customerName: string;
  customerType: string;
  invoicedRevenue: number;
  actualCogs: number;
  grossProfit: number;
  grossMarginPct: string;
  discounts: number;
  creditNotes: number;
  customerAdvances: number;
  netContribution: number;
  costCoverageComplete: boolean;
  totalReceived: number;
  outstandingBalance: number;
  overdueAmount: number;
  avgPaymentDelayDays: number | null;
  latePaymentCount: number;
  openDisputeCount: number;
  agingBuckets: {
    current: number;
    '1-30': number;
    '31-60': number;
    '61-90': number;
    '90+': number;
  };
  flags: Array<{ code: string; label: string; reason: string; tone: 'success' | 'warning' | 'danger' | 'info' }>;
  drilldownRoute: string;
}

export interface CustomerIntelligenceReport {
  period: ExecutivePeriodMeta;
  asOfDate: string;
  totals: {
    totalRevenue: number;
    totalCogs: number;
    totalGrossProfit: number;
    totalReceivables: number;
    totalOverdue: number;
    totalAdvances: number;
  };
  customers: CustomerIntelligenceRow[];
  policyNote: string;
}

export interface SalesForecastReport {
  horizonMonths: number;
  branchScope: string;
  funnel: {
    quotesTotal: number;
    quotesConverted: number;
    quoteToOrderRatePct: string;
    salesOrdersTotal: number;
    salesOrdersFulfilled: number;
    orderToInvoiceRatePct: string;
  };
  forecast: {
    method: string;
    methodologySummary: string;
    historicalPeriods: number;
    insufficientData: boolean;
    dataQualityWarning: string | null;
    hasSeasonalPattern: boolean;
    series: Array<{
      period: string;
      kind: 'actual' | 'forecast';
      value: number;
      lowerBound: number | null;
      upperBound: number | null;
      seasonalIndex: number | null;
    }>;
  };
}

export interface EnhancedCashFlowForecast extends CashFlowForecast {
  collectionRateAssumptionPct?: number;
  adjustedExpectedInflows?: string;
  adjustedProjectedEndingCash?: string;
  adjustedLowestProjectedCash?: string;
  adjustedCashShortfallRisk?: boolean;
  liquidBreakdown?: {
    cash: string;
    bank: string;
    mobileMoney: string;
    total: string;
  };
  customerAdvancesLiabilityDisclosure?: {
    unallocatedBalance: string;
    note: string;
  };
  postingSideEffects?: 'none';
}

export interface StockInvestmentReport {
  asOfDate: string;
  totals: {
    totalValue: number;
    rawMaterialValue: number;
    finishedGoodsValue: number;
    stationeryValue: number;
    reservedValueEstimate: number;
    fifoIsReconciled: boolean;
    fifoGlVariance: string;
  };
  byCategory: Array<{ categoryName: string; itemCount: number; value: number }>;
  items: Array<{
    itemId: number;
    sku: string;
    name: string;
    itemType: string;
    categoryName: string;
    usageUnit: string;
    onHand: number;
    reservedQty: number;
    availableQty: number;
    reorderPoint: number;
    incomingPoQty: number;
    suggestedReorderQty: number;
    unitCost: number;
    fifoValue: number;
    lastMovementDate: string | null;
    daysSinceMovement: number | null;
    isSlowMoving: boolean;
    isStrategicRawMaterial: boolean;
    isOverstocked: boolean;
    needsReorder: boolean;
    oldestLotDate: string | null;
    expiringLotCount: number;
    drilldownRoute: string;
  }>;
  expiringLots: Array<{
    lotId: number;
    itemId: number;
    itemName: string;
    lotNumber: string;
    receiptDate: string | null;
    expiryDate: string;
    qtyOnHand: number;
    daysToExpiry: number;
  }>;
  reorderPolicyNote: string;
}

export interface ProductionWastageReport {
  period: ExecutivePeriodMeta;
  summary: {
    jobsReceived: number;
    jobsCompleted: number;
    jobsDelayed: number;
    avgTurnaroundDays: number | null;
    turnaroundIsEstimated?: boolean;
    turnaroundBasisNote?: string;
    totalMaterialCost: number;
    totalWasteCost: number;
    reprintCount: number;
    reprintCostInternal: number;
    reprintCostCustomerCharged: number;
    reprintCostUnclassified: number;
  };
  materialVarianceByUnit: Array<{
    itemId: number;
    itemName: string;
    materialRole: string;
    usageUnit: string;
    plannedQty: number;
    issuedQty: number;
    actualGoodQty: number;
    wasteQty: number;
    varianceQty: number;
    wastePct: string;
  }>;
  wastageByReason: Array<{ reason: string; jobCount: number; wasteCost: number }>;
  wastageByBranch: Array<{ branchName: string; jobCount: number; wasteCost: number }>;
  flaggedJobs: Array<{
    jobId: number;
    jobNumber: string;
    title: string;
    status: string;
    dueDate: string | null;
    isDelayed: boolean;
    isReprint: boolean;
    reprintChargeType: string | null;
    totalCost: number;
    wasteCost: number;
    revenue: number;
    marginPct: string;
    drilldownRoute: string;
  }>;
  unitIntegrityNote: string;
}

export interface BudgetVsActualIntelligence {
  fiscalYear: number;
  startMonth: number;
  endMonth: number;
  startDate: string;
  endDate: string;
  basis: 'accrual';
  summary: {
    budgetedRevenue: number;
    actualRevenue: number;
    revenueVariancePct: string | null;
    budgetedExpenses: number;
    actualExpenses: number;
    expenseVariancePct: string | null;
    budgetedGrossProfit: number;
    actualGrossProfit: number;
    budgetedOperatingProfit: number;
    actualOperatingProfit: number;
    utilizationPct: string | null;
  };
  lines: Array<{
    accountId: number;
    code: string;
    name: string;
    accountType: string;
    budget: number;
    actual: number;
    variance: number;
    variancePct: string | null;
    utilizationPct: string | null;
    favorable: boolean;
    exceptionFlag: 'none' | 'overspending' | 'underperforming_revenue' | 'budget_exhaustion';
  }>;
  exceptions: Array<{ code: string; accountName: string; message: string; severity: 'warning' | 'critical' }>;
  branchBudgetScopeNote: string;
}

export interface ManagementExceptionItem {
  id: string;
  alertId: number | null;
  category: 'financial' | 'inventory' | 'production' | 'sales' | 'operations';
  severity: 'critical' | 'high' | 'medium' | 'low';
  title: string;
  description: string;
  evidence: string;
  impact: string;
  recommendedAction: string;
  detectedAt: string;
  status: 'open' | 'acknowledged' | 'resolved' | 'dismissed';
  drilldownRoute: string;
  source: 'persisted_alert' | 'live_check';
}

export interface ManagementExceptionsResponse {
  counts: { critical: number; high: number; medium: number; low: number; total: number };
  exceptions: ManagementExceptionItem[];
  supportedStatuses: string[];
}

// ─── WS-9 System administration ────────────────────────────────────────────

export interface HealthCheck {
  name: string;
  status: 'ok' | 'error' | 'not_configured';
  detail: string;
}

export interface SystemHealth {
  status: 'ok' | 'degraded';
  checks: HealthCheck[];
  uptimeSeconds: number;
  timestamp: string;
}

export interface Integration {
  id: number;
  companyId: number;
  name: string;
  type: string;
  status: string;
  createdAt: string;
}

export interface Subscription {
  id: number;
  companyId: number;
  planId: number;
  planName: string;
  planPrice: string;
  status: string;
  startedAt: string | null;
  endsAt: string | null;
  createdAt: string;
}

export interface ReleaseVersion {
  id: number;
  version: string;
  notes: string | null;
  releasedAt: string;
  isCurrent: boolean;
}

export interface AuditSummary {
  windowHours: number;
  totalActions: number;
  criticalActions: number;
  byAction: Array<{ action: string; count: number }>;
}

export interface AdminMetrics {
  invoiceCount: number;
  customerCount: number;
  inventoryItemCount: number;
}

export const adminApi = {
  health: () => requestJson<SystemHealth>('/api/admin/health'),
  backupStatus: () => requestJson<any>('/api/admin/backup/status'),
  restoreReadiness: () => requestJson<any>('/api/admin/restore/readiness'),
  auditVerify: () => requestJson<any>('/api/admin/audit/verify'),
  jobsStatus: () => requestJson<any>('/api/admin/jobs/status'),
  migrationsStatus: () => requestJson<any>('/api/admin/migrations/status'),
  securityOverview: () => requestJson<any>('/api/admin/security/overview'),
  metrics: () => requestJson<{ metrics: AdminMetrics }>('/api/admin/metrics'),
  integrations: () => requestJson<{ integrations: Integration[] }>('/api/admin/integrations'),
  createIntegration: (payload: { name: string; type: string; config?: unknown }) =>
    requestJson<{ integration: Integration }>('/api/admin/integrations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  rotateIntegrationSecret: (id: number, secret: string) =>
    requestJson<{ integration: Integration }>(`/api/admin/integrations/${id}/rotate-secret`, {
      method: 'POST',
      body: JSON.stringify({ secret }),
    }),
  subscriptions: () =>
    requestJson<{ subscriptions: Subscription[] }>('/api/admin/subscriptions'),
  releases: () => requestJson<{ releases: ReleaseVersion[] }>('/api/admin/releases'),
  auditSummary: () => requestJson<AuditSummary>('/api/admin/audit/summary'),
};

// ─── WS-7 Communications ───────────────────────────────────────────────────

export interface Consent {
  id: number;
  customerId: number;
  contactId?: number | null;
  channel: 'email' | 'sms' | 'whatsapp';
  consentType: 'marketing' | 'transactional' | 'both';
  status: 'granted' | 'withdrawn';
  source: string | null;
  evidenceNote?: string | null;
  withdrawnAt?: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface Suppression {
  id: number;
  channel: string;
  recipient: string;
  reason: string | null;
  createdAt: string;
}

export interface CommunicationDeliveryEvent {
  id: number;
  messageId: number;
  eventType: string;
  provider: string | null;
  providerEventId: string | null;
  providerStatus: string | null;
  detail: string | null;
  payload: Record<string, unknown>;
  actorUserId: number | null;
  occurredAt: string;
}

export interface ProviderStatusInfo {
  channel: 'email' | 'sms' | 'whatsapp';
  provider: string;
  configured: boolean;
  label: string;
  missingEnvVars: string[];
  supportsDeliveryWebhooks: boolean;
  supportsInbound: boolean;
}

export interface CommunicationMessage {
  id: number;
  direction?: 'outbound' | 'inbound';
  channel: string;
  category?: 'transactional' | 'operational' | 'marketing' | 'internal';
  purpose?: string;
  customerId?: number | null;
  customerName?: string | null;
  contactId?: number | null;
  contactName?: string | null;
  sender?: string | null;
  recipient: string;
  subject?: string | null;
  body: string;
  status: string;
  deliveryState?: string | null;
  provider: string | null;
  providerMessageId: string | null;
  deliveryMode?: 'device_assisted' | 'provider' | 'manual_record' | 'inbound_provider' | 'unspecified';
  handoffChannel?: string | null;
  handoffAt?: string | null;
  handoffExpiresAt?: string | null;
  confirmedSentBy?: number | null;
  confirmedSentAt?: string | null;
  ccRecipients?: string | null;
  error: string | null;
  relatedEntityType?: string | null;
  relatedEntityId?: number | null;
  relatedReminderId?: number | null;
  campaignId?: number | null;
  templateId?: number | null;
  assignedToUserId?: number | null;
  assignedToUsername?: string | null;
  resolvedAt?: string | null;
  approvalStatus?: string;
  scheduledFor?: string | null;
  retryCount?: number;
  maxRetries?: number;
  nextRetryAt?: string | null;
  sentAt: string | null;
  deliveredAt?: string | null;
  readAt?: string | null;
  lastEventType?: string | null;
  lastEventAt?: string | null;
  matchingStatus?: 'matched' | 'unmatched' | 'ambiguous' | 'resolved_manually';
  candidateCustomerIds?: number[];
  parentMessageId?: number | null;
  aiGenerated?: boolean;
  aiMetadata?: Record<string, unknown>;
  createdAt: string;
}

export interface CompanyCommunicationPolicy {
  deviceAssistedEnabled: boolean;
  approvedChannels: Array<'whatsapp' | 'sms' | 'email'>;
  allowPersonalDevice: boolean;
  approvedAccountPolicyNote: string;
  providerDeliveryEnabled: boolean;
  defaultDeliveryMode: 'device_assisted' | 'provider';
  handoffExpiryMinutes: number;
}

export interface DeviceHandoffPrepareResponse {
  message: CommunicationMessage;
  handoff: {
    channel: 'whatsapp' | 'sms' | 'email';
    scheme: string;
    url: string;
    recipient: string;
    recipientMasked: string;
    cc: string | null;
    requiresManualSend: boolean;
    attachmentNote: string | null;
    warning: string | null;
    privacyNotice: string;
    allowPersonalDevice: boolean;
    approvedAccountPolicyNote: string;
    expiryMinutes: number;
  };
}

export interface CommunicationTemplate {
  id: number;
  name: string;
  channel: string;
  category?: string;
  purpose?: string;
  subject?: string | null;
  body: string;
  requiresApproval?: boolean;
  version?: number;
  createdAt: string;
}

export interface CommunicationsCostSummary {
  totalMessages: number;
  totalCost: string;
  byChannel: Array<{ channel: string; count: number; cost: string }>;
  byStatus: Array<{ status: string; count: number }>;
  byProvider: Array<{ provider: string; count: number }>;
}

export interface CommunicationReminder {
  id: number;
  customerId: number | null;
  customerName: string | null;
  relatedEntityType: string | null;
  relatedEntityId: number | null;
  relatedEntityRef: string | null;
  category: string;
  title: string;
  description: string | null;
  dueDate: string;
  assignedToUserId: number | null;
  assignedToUsername: string | null;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  status: 'pending' | 'in_progress' | 'completed' | 'snoozed' | 'cancelled';
  snoozedUntil: string | null;
  recurrenceRule: string | null;
  completionNotes: string | null;
  resolutionOutcome: string | null;
  communicationMessageId: number | null;
  autoGenerated: boolean;
  escalatedAt: string | null;
  isOverdue: boolean;
  completedAt: string | null;
  createdAt: string;
}

export interface UnifiedActivityEntry {
  id: string;
  sourceKind: 'communication' | 'manual_activity' | 'system_event' | 'ai_recommendation';
  timestamp: string;
  title: string;
  description: string;
  channel: string | null;
  activityType: string;
  customerId: number | null;
  customerName: string | null;
  relatedEntityType: string | null;
  relatedEntityId: number | null;
  actor: string | null;
  outcome: string | null;
  status: string | null;
  originTable: string;
  originId: number;
  isAiGenerated: boolean;
}

export interface ConsolidatedTimelineEntry {
  id: string;
  bucket: 'communications' | 'transactions' | 'reminders' | 'interactions' | 'marketing';
  sourceKind: 'communication' | 'manual_activity' | 'system_event' | 'ai_recommendation';
  timestamp: string;
  type: string;
  channel: string | null;
  title: string;
  preview: string;
  relatedEntityType: string | null;
  relatedEntityId: number | null;
  actor: string | null;
  status: string | null;
  originTable: string;
  originId: number;
  direction?: 'inbound' | 'outbound';
  deliveryMode?: string | null;
  recipientMasked?: string | null;
  provider?: string | null;
  hasProviderEvidence?: boolean;
  handoffAt?: string | null;
  confirmedSentAt?: string | null;
}

export interface CommunicationSegment {
  id: number;
  name: string;
  description: string | null;
  criteria: Record<string, unknown>;
  isActive: boolean;
  createdAt: string;
}

export interface ResolvedRecipientContact {
  contactId: number | null;
  name: string;
  role: string | null;
  email: string | null;
  phone: string | null;
  isPrimary: boolean;
  isVerified: boolean;
  phoneVerified?: boolean;
  emailVerified?: boolean;
  preferredChannel?: 'whatsapp' | 'sms' | 'email' | null;
  contactCategory?: string;
  isActive?: boolean;
  languagePref: string;
  eligibleForCategory: boolean;
  reason?: string;
}

export interface CustomerHealthReport {
  customerId: number;
  customerName: string;
  score: number;
  band: 'healthy' | 'watch' | 'at_risk';
  factors: Array<{ label: string; impact: number; evidence: string }>;
  verifiedFacts: {
    openInvoices: number;
    overdueInvoices: number;
    outstandingBalance: string;
    totalBilled: string;
    lastInvoiceDate: string | null;
    daysSinceLastOrder: number | null;
    deliveredMessages: number;
    failedMessages: number;
    inboundReplies: number;
    openReminders: number;
  };
  aiSource: 'verified_erp_deterministic';
}

export interface NextBestActionRecommendation {
  id: string;
  actionType: string;
  recommendedAction: string;
  reason: string;
  supportingRecords: Array<{ type: string; id: number | string; ref: string }>;
  confidence: 'high' | 'medium' | 'low';
  evidenceQuality: string;
  businessRelevance: string;
  urgency: 'low' | 'normal' | 'high' | 'urgent';
  isCompleted: false;
  aiGenerated: true;
  source: 'verified_erp_deterministic';
}

export const commsApi = {
  providers: () =>
    requestJson<{
      providers: ProviderStatusInfo[];
      defaultDeliveryMode?: 'device_assisted' | 'provider';
      deviceAssistedEnabled?: boolean;
      providerDeliveryEnabled?: boolean;
    }>('/api/communications/providers'),
  policy: () => requestJson<{ policy: CompanyCommunicationPolicy }>('/api/communications/policy'),
  savePolicy: (policy: Partial<CompanyCommunicationPolicy>) =>
    requestJson<{ policy: CompanyCommunicationPolicy }>('/api/communications/policy', {
      method: 'PUT',
      body: JSON.stringify({ policy }),
    }),
  prepareDeviceHandoff: (payload: {
    channel: 'whatsapp' | 'sms' | 'email';
    recipient: string;
    cc?: string | null;
    subject?: string | null;
    body: string;
    category?: 'transactional' | 'operational' | 'marketing' | 'internal';
    purpose?: string;
    customerId?: number | null;
    contactId?: number | null;
    relatedEntityType?: string | null;
    relatedEntityId?: number | null;
    relatedReminderId?: number | null;
    templateId?: number | null;
    idempotencyKey?: string | null;
    hasDocument?: boolean;
    platform?: 'ios' | 'android' | 'desktop' | 'unknown';
    aiGenerated?: boolean;
    aiRequestRef?: string | null;
  }) =>
    requestJson<DeviceHandoffPrepareResponse>('/api/communications/device-handoff/prepare', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  recordHandoffEvent: (
    messageId: number,
    payload: {
      action:
        | 'handed_off'
        | 'user_confirmed_sent'
        | 'cancelled'
        | 'unknown'
        | 'fallback_copied'
        | 'pdf_downloaded';
      detail?: string | null;
      platform?: 'ios' | 'android' | 'desktop' | 'unknown';
    }
  ) =>
    requestJson<{ message: CommunicationMessage }>(`/api/communications/messages/${messageId}/handoff`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  expireStaleHandoffs: () =>
    requestJson<{ expiredCount: number; messageIds: number[] }>(
      '/api/communications/handoffs/expire-stale',
      { method: 'POST' }
    ),
  consents: (customerId?: number) =>
    requestJson<{ consents: Consent[] }>(
      `/api/communications/consents${buildQuery({ customerId })}`
    ),
  createConsent: (payload: {
    customerId: number;
    contactId?: number | null;
    channel: string;
    consentType: string;
    status?: string;
    source?: string;
    evidenceNote?: string;
  }) =>
    requestJson<{ consent: Consent }>('/api/communications/consents', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  suppressions: () =>
    requestJson<{ suppressions: Suppression[] }>('/api/communications/suppressions'),
  createSuppression: (payload: { channel: string; recipient: string; reason?: string }) =>
    requestJson<{ suppression: Suppression }>('/api/communications/suppressions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  removeSuppression: (id: number) =>
    requestJson<{ deleted: boolean }>(`/api/communications/suppressions/${id}`, {
      method: 'DELETE',
    }),
  send: (payload: {
    channel: string;
    recipient: string;
    body: string;
    subject?: string | null;
    category?: 'transactional' | 'operational' | 'marketing' | 'internal';
    purpose?: string;
    customerId?: number | null;
    contactId?: number | null;
    relatedEntityType?: string | null;
    relatedEntityId?: number | null;
    relatedReminderId?: number | null;
    templateId?: number | null;
    scheduledFor?: string | null;
    idempotencyKey?: string | null;
    parentMessageId?: number | null;
    status?: 'draft' | 'queued';
    aiGenerated?: boolean;
    aiRequestRef?: string | null;
    aiMetadata?: Record<string, unknown>;
  }) =>
    requestJson<{ message: CommunicationMessage }>('/api/communications/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  messages: (
    params:
      | number
      | {
          section?: 'all' | 'inbox' | 'outbox' | 'scheduled' | 'drafts' | 'failed';
          channel?: string;
          customerId?: number;
          entityType?: string;
          entityId?: number;
          category?: string;
          status?: string;
          dateFrom?: string;
          dateTo?: string;
          search?: string;
          limit?: number;
        } = 100
  ) => {
    const query = typeof params === 'number' ? { limit: params } : { limit: 100, ...params };
    return requestJson<{ messages: CommunicationMessage[] }>(
      `/api/communications/messages${buildQuery(query as Record<string, string | number | undefined>)}`
    );
  },
  messageDetail: (id: number) =>
    requestJson<{
      message: CommunicationMessage;
      events: CommunicationDeliveryEvent[];
      thread: CommunicationMessage[];
    }>(`/api/communications/messages/${id}`),
  updateMessageStatus: (
    id: number,
    payload: {
      status:
        | 'draft'
        | 'queued'
        | 'prepared'
        | 'whatsapp_opened'
        | 'handed_off'
        | 'user_confirmed_sent'
        | 'unknown'
        | 'sent'
        | 'cancelled'
        | 'failed';
      failureReason?: string;
    }
  ) =>
    requestJson<{ message: CommunicationMessage }>(`/api/communications/messages/${id}/state`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  retryMessage: (id: number) =>
    requestJson<{ message: CommunicationMessage }>(`/api/communications/messages/${id}/retry`, {
      method: 'POST',
    }),
  assignMessage: (id: number, assignedToUserId: number | null) =>
    requestJson<{ message: CommunicationMessage }>(`/api/communications/messages/${id}/assign`, {
      method: 'POST',
      body: JSON.stringify({ assignedToUserId }),
    }),
  resolveMessage: (id: number, resolved = true) =>
    requestJson<{ message: CommunicationMessage }>(`/api/communications/messages/${id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ resolved }),
    }),
  resolveInboundCustomer: (id: number, customerId: number, contactId?: number | null) =>
    requestJson<{ message: CommunicationMessage }>(`/api/communications/messages/${id}/resolve-customer`, {
      method: 'POST',
      body: JSON.stringify({ customerId, contactId: contactId ?? null }),
    }),
  customerRecipients: (customerId: number, category = 'operational', purpose = 'general') =>
    requestJson<{
      customerId: number;
      customerName: string;
      preferredChannel: string | null;
      doNotContact: boolean;
      contacts: ResolvedRecipientContact[];
      suppressedChannels: string[];
      marketingConsent: Record<string, string>;
    }>(`/api/communications/customers/${customerId}/recipients${buildQuery({ category, purpose })}`),
  customerTimeline: (customerId: number, filter = 'all', limit = 120) =>
    requestJson<{ timeline: ConsolidatedTimelineEntry[] }>(
      `/api/communications/customers/${customerId}/timeline${buildQuery({ filter, limit })}`
    ),
  templates: () =>
    requestJson<{ templates: CommunicationTemplate[] }>('/api/communications/templates'),
  createTemplate: (payload: {
    name: string;
    channel: string;
    body: string;
    category?: string;
    purpose?: string;
    subject?: string | null;
    requiresApproval?: boolean;
  }) =>
    requestJson<{ template: CommunicationTemplate }>('/api/communications/templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  costs: () => requestJson<CommunicationsCostSummary>('/api/communications/costs'),
  segments: () => requestJson<{ segments: CommunicationSegment[] }>('/api/communications/segments'),
  createSegment: (payload: { name: string; description?: string; criteria: Record<string, unknown> }) =>
    requestJson<{ segment: CommunicationSegment }>('/api/communications/segments', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteSegment: (id: number) =>
    requestJson<{ deleted: boolean }>(`/api/communications/segments/${id}`, { method: 'DELETE' }),
  reminders: (params: { status?: string; category?: string; customerId?: number } = {}) =>
    requestJson<{ reminders: CommunicationReminder[] }>(
      `/api/communications/reminders${buildQuery(params as Record<string, string | number | undefined>)}`
    ),
  createReminder: (payload: {
    customerId?: number | null;
    relatedEntityType?: string | null;
    relatedEntityId?: number | null;
    relatedEntityRef?: string | null;
    category?: string;
    title: string;
    description?: string;
    dueDate: string;
    assignedToUserId?: number | null;
    priority?: string;
    recurrenceRule?: string | null;
  }) =>
    requestJson<{ reminder: CommunicationReminder }>('/api/communications/reminders', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateReminder: (id: number, payload: Record<string, unknown>) =>
    requestJson<{ reminder: CommunicationReminder }>(`/api/communications/reminders/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  autoGenerateReminders: () =>
    requestJson<{ created: number; skipped: number }>('/api/communications/reminders/auto-generate', {
      method: 'POST',
    }),
  initiateReminderCommunication: (
    reminderId: number,
    payload: { channel: string; recipient: string; subject?: string; body: string; scheduledFor?: string | null }
  ) =>
    requestJson<{ message: CommunicationMessage; reminder: CommunicationReminder }>(
      `/api/communications/reminders/${reminderId}/initiate-communication`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  activityLog: (params: { source?: string; customerId?: number; search?: string; dateFrom?: string; dateTo?: string; limit?: number } = {}) =>
    requestJson<{ activities: UnifiedActivityEntry[] }>(
      `/api/communications/activity-log${buildQuery(params as Record<string, string | number | undefined>)}`
    ),
  transactionSettings: () =>
    requestJson<{
      settings: Record<string, 'suggest_and_confirm' | 'auto_send' | 'disabled'>;
      types: Array<{ key: string; label: string; category: string; purpose: string; mode: string }>;
      disallowed: string[];
    }>('/api/communications/transaction-settings'),
  saveTransactionSettings: (settings: Record<string, 'suggest_and_confirm' | 'auto_send' | 'disabled'>) =>
    requestJson<{ settings: Record<string, string> }>('/api/communications/transaction-settings', {
      method: 'PUT',
      body: JSON.stringify({ settings }),
    }),
  prepareTransactionComm: (payload: {
    transactionType: string;
    entityId: number;
    customerId: number;
    docNumber: string;
    amount?: string | number | null;
    dueDate?: string | null;
    status?: string | null;
  }) =>
    requestJson<{
      transactionType: string;
      purpose: string;
      label: string;
      category: 'transactional' | 'operational';
      mode: 'suggest_and_confirm' | 'auto_send' | 'disabled';
      alreadySent: { id: number; status: string; channel: string; sent_at: string | null } | null;
      idempotencyKey: string;
      templateId: number | null;
      subject: string;
      body: string;
      recipientInfo: {
        customerId: number;
        customerName: string;
        preferredChannel: string | null;
        doNotContact: boolean;
        contacts: ResolvedRecipientContact[];
      };
      policy?: CompanyCommunicationPolicy;
      deviceAssistedAvailable?: boolean;
    }>('/api/communications/transaction-prepare', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  aiDraft: (payload: {
    scenario: string;
    tone: string;
    channel: 'email' | 'whatsapp' | 'sms';
    customerId?: number | null;
    relatedEntityType?: string | null;
    relatedEntityId?: number | null;
    customInstructions?: string | null;
  }) =>
    requestJson<{
      subject: string;
      body: string;
      tone: string;
      scenario: string;
      aiSource: 'llm' | 'deterministic_fallback';
      providerConfigured: boolean;
      warnings: string[];
      traceRef: string;
    }>('/api/communications/ai/draft', { method: 'POST', body: JSON.stringify(payload) }),
  aiSuggestReply: (messageId: number, tone = 'professional') =>
    requestJson<{
      messageId: number;
      reply: string;
      tone: string;
      aiSource: 'llm' | 'deterministic_fallback';
      providerConfigured: boolean;
      needsHumanInvestigation: boolean;
      investigationNotes: string[];
      traceRef: string;
    }>('/api/communications/ai/suggest-reply', {
      method: 'POST',
      body: JSON.stringify({ messageId, tone }),
    }),
  aiAnalyzeMessage: (messageId: number) =>
    requestJson<{
      summary: string;
      intent: string;
      classification: string;
      complaintDetected: boolean;
      sentiment: 'positive' | 'neutral' | 'negative' | 'urgent';
      extractedDetails: Record<string, unknown>;
      suggestedNextActions: string[];
      sourceMessageId: number;
      aiSource: 'llm' | 'deterministic_fallback';
      generatedAt: string;
    }>(`/api/communications/ai/analyze/${messageId}`, { method: 'POST' }),
  aiCustomerInsights: (customerId: number) =>
    requestJson<{
      health: CustomerHealthReport;
      recommendations: NextBestActionRecommendation[];
    }>(`/api/communications/customers/${customerId}/ai-insights`),
};

// ─── WS-5 Delivery & fleet ─────────────────────────────────────────────────

export interface Vehicle {
  id: number;
  registration: string;
  make: string | null;
  model: string | null;
  capacityKg: string | null;
  status: string;
}

export interface Driver {
  id: number;
  name: string;
  phone: string | null;
  licenseNumber: string;
  licenseExpiry: string | null;
  status: string;
}

export interface DeliverySchedule {
  id: number;
  deliveryNoteId: number;
  scheduledDate: string;
  timeWindow: string | null;
  assignedDriverId: number | null;
  assignedVehicleId: number | null;
  status: string;
}

export interface GpsReadingPayload {
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  capturedAt?: string | null;
}

export type DeliverySyncOpType =
  | 'delivery.assign'
  | 'delivery.dispatch'
  | 'delivery.record_attempt'
  | 'delivery.transit_gps'
  | 'delivery.confirm_pod'
  | 'delivery.cancel';

export interface SyncOpItem {
  clientOpId: string;
  opType: DeliverySyncOpType;
  entityId: number;
  capturedAt?: string | null;
  payload: Record<string, any>;
}

export interface SyncOpResult {
  clientOpId: string;
  opType: string;
  entityId: number;
  status: 'applied' | 'duplicate_replayed' | 'rejected';
  code?: string;
  error?: string;
  deliveryNote?: any;
  processedAt: string;
}

export const syncApi = {
  pushOps: (operations: SyncOpItem[]) =>
    requestJson<{ results: SyncOpResult[]; serverTime: string }>('/api/sync/ops', {
      method: 'POST',
      body: JSON.stringify({ operations }),
    }),
};

export const deliveryApi = {
  vehicles: () => requestJson<{ vehicles: Vehicle[] }>('/api/delivery/vehicles'),
  createVehicle: (payload: {
    registration: string;
    make?: string;
    model?: string;
    capacityKg?: number;
  }) =>
    requestJson<{ vehicle: Vehicle }>('/api/delivery/vehicles', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  drivers: () => requestJson<{ drivers: Driver[] }>('/api/delivery/drivers'),
  createDriver: (payload: {
    name: string;
    phone?: string;
    licenseNumber: string;
    licenseExpiry?: string;
  }) =>
    requestJson<{ driver: Driver }>('/api/delivery/drivers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  schedules: () => requestJson<{ schedules: DeliverySchedule[] }>('/api/delivery/schedules'),
  createSchedule: (payload: {
    deliveryNoteId: number;
    scheduledDate: string;
    timeWindow?: string;
    assignedDriverId?: number;
    assignedVehicleId?: number;
  }) =>
    requestJson<{ schedule: DeliverySchedule }>('/api/delivery/schedules', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  notes: () => requestJson<{ deliveryNotes: any[] }>('/api/delivery/notes'),
  getNote: (id: number) => requestJson<{ deliveryNote: any }>(`/api/delivery/notes/${id}`),
  createNote: (payload: {
    customerId: number;
    dispatchDate: string;
    assignedDriverId?: number;
    driverName?: string;
    assignedVehicleId?: number;
    vehicleReg?: string;
    deliveryAddress?: string;
    notes?: string;
    deliveryCost?: number;
    invoiceId?: number;
    salesOrderId?: number;
    idempotencyKey?: string;
    lines?: Array<{ description: string; quantityDispatched: number; printingJobId?: number; examPaperId?: number; salesOrderLineId?: number; workOrderId?: number; stockReservationId?: number }>;
  }) =>
    requestJson<{ deliveryNote: any }>('/api/delivery/notes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  createNoteFromInvoice: (payload: {
    invoiceId: number;
    dispatchDate?: string;
    assignedDriverId?: number;
    driverName?: string;
    assignedVehicleId?: number;
    vehicleReg?: string;
    deliveryAddress?: string;
    notes?: string;
    deliveryCost?: number;
    idempotencyKey?: string;
  }) =>
    requestJson<{ deliveryNote: any }>('/api/delivery/notes/from-invoice', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  createNoteFromSalesOrder: (payload: {
    salesOrderId: number;
    dispatchDate?: string;
    assignedDriverId?: number;
    driverName?: string;
    assignedVehicleId?: number;
    vehicleReg?: string;
    deliveryAddress?: string;
    notes?: string;
    deliveryCost?: number;
    idempotencyKey?: string;
  }) =>
    requestJson<{ deliveryNote: any }>('/api/delivery/notes/from-sales-order', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  assignNote: (
    id: number,
    payload: {
      assignedDriverId?: number | null;
      driverName?: string | null;
      assignedVehicleId?: number | null;
      vehicleReg?: string | null;
      notes?: string | null;
    }
  ) =>
    requestJson<{ deliveryNote: any }>(`/api/delivery/notes/${id}/assign`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  dispatchNote: (
    id: number,
    payload?: {
      assignedDriverId?: number;
      driverName?: string;
      assignedVehicleId?: number;
      vehicleReg?: string;
      dispatchedAt?: string;
      gps?: GpsReadingPayload | null;
      deviceInfo?: string | null;
      clientOpId?: string;
    }
  ) =>
    requestJson<{ deliveryNote: any }>(`/api/delivery/notes/${id}/dispatch`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
  recordAttempt: (
    id: number,
    payload: {
      reason: string;
      notes?: string | null;
      outcome?: 'failed' | 'rescheduled';
      attemptedAt?: string;
      gps?: GpsReadingPayload | null;
      clientOpId?: string;
    }
  ) =>
    requestJson<{ deliveryNote: any }>(`/api/delivery/notes/${id}/attempts`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  recordTransitGps: (
    id: number,
    payload: {
      gps: GpsReadingPayload;
      deviceInfo?: string | null;
      clientOpId?: string;
    }
  ) =>
    requestJson<{ deliveryNote: any }>(`/api/delivery/notes/${id}/gps`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  markDelivered: (
    id: number,
    payload: {
      recipientName: string;
      signatureDataUrl: string;
      photoDataUrl?: string | null;
      remarks?: string | null;
      notes?: string | null;
      deliveredAt?: string | null;
      gps?: GpsReadingPayload | null;
      gpsException?: boolean;
      exceptionReason?: string | null;
      deviceInfo?: string | null;
      clientOpId?: string;
    }
  ) =>
    requestJson<{ deliveryNote: any }>(`/api/delivery/notes/${id}/deliver`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  cancelNote: (id: number, payload: { reason: string; clientOpId?: string }) =>
    requestJson<{ deliveryNote: any }>(`/api/delivery/notes/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  disputes: (filters?: {
    status?: string;
    deliveryNoteId?: number;
    customerId?: number;
    branchId?: number;
    startDate?: string;
    endDate?: string;
  }) => {
    const q = new URLSearchParams();
    if (filters?.status && filters.status !== 'all') q.set('status', filters.status);
    if (filters?.deliveryNoteId) q.set('deliveryNoteId', String(filters.deliveryNoteId));
    if (filters?.customerId) q.set('customerId', String(filters.customerId));
    if (filters?.branchId) q.set('branchId', String(filters.branchId));
    if (filters?.startDate) q.set('startDate', filters.startDate);
    if (filters?.endDate) q.set('endDate', filters.endDate);
    const qs = q.toString();
    return requestJson<{ disputes: any[] }>(`/api/delivery/disputes${qs ? `?${qs}` : ''}`);
  },
  disputeHistory: (disputeId: number) =>
    requestJson<{ history: any[] }>(`/api/delivery/disputes/${disputeId}/history`),
  createDispute: (
    deliveryNoteId: number,
    payload: {
      deliveryNoteLineId?: number | null;
      disputeType: 'short_delivery' | 'damaged' | 'wrong_item' | 'rejected' | 'late_delivery' | 'other';
      affectedQty?: number;
      reason: string;
      evidenceNote?: string | null;
    }
  ) =>
    requestJson<{ dispute: any }>(`/api/delivery/notes/${deliveryNoteId}/disputes`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateDispute: (
    disputeId: number,
    payload: {
      status: 'open' | 'investigating' | 'resolved' | 'rejected';
      resolutionNote?: string | null;
      evidenceNote?: string | null;
    }
  ) =>
    requestJson<{ dispute: any }>(`/api/delivery/disputes/${disputeId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
};

export const leaveApi = {
  types: () => requestJson<{ leaveTypes: any[] }>('/api/leave/types'),
  createType: (payload: { code: string; name: string; accrualDays?: number; maxCarryForward?: number; isPaid?: boolean }) =>
    requestJson<{ leaveType: any }>('/api/leave/types', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  requests: (params?: { employeeId?: number; status?: string }) => {
    const q = new URLSearchParams();
    if (params?.employeeId) q.set('employeeId', String(params.employeeId));
    if (params?.status) q.set('status', params.status);
    const qs = q.toString();
    return requestJson<{ requests: any[] }>(`/api/leave/requests${qs ? `?${qs}` : ''}`);
  },
  createRequest: (payload: {
    employeeId: number;
    leaveTypeId: number;
    startDate: string;
    endDate: string;
    daysRequested: number;
    reason?: string;
  }) =>
    requestJson<{ request: any }>('/api/leave/requests', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  approveRequest: (id: number) =>
    requestJson<{ request: any }>(`/api/leave/requests/${id}/approve`, {
      method: 'POST',
    }),
  rejectRequest: (id: number, reason: string) =>
    requestJson<{ request: any }>(`/api/leave/requests/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ rejectionReason: reason }),
    }),
  cancelRequest: (id: number) =>
    requestJson<{ request: any }>(`/api/leave/requests/${id}/cancel`, {
      method: 'POST',
    }),
  balances: (employeeId: number, year?: number) =>
    requestJson<{ balances: any[] }>(`/api/leave/balances/${employeeId}${year ? `?year=${year}` : ''}`),
};

// ─── WS-4 Payroll statutory configuration ──────────────────────────────────

export interface PayeBand {
  id: number;
  lowerBound: number;
  upperBound: number | null;
  /** Fraction between 0 and 1. */
  rate: number;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export type StatutoryRateType = 'pension_employee' | 'pension_employer' | 'other_statutory';

export interface StatutoryRate {
  id: number;
  rateType: StatutoryRateType;
  /** Fraction between 0 and 1. */
  rate: number;
  basis: 'gross' | 'basic';
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface StatutoryConfig {
  bands: PayeBand[];
  rates: StatutoryRate[];
}

export interface SalaryStructure {
  id: number;
  companyId: number;
  employeeId: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  payType: string;
  payRate: string;
  payFrequency: string;
  currency: string | null;
  notes: string | null;
}

export interface EmployeeLoan {
  id: number;
  companyId: number;
  employeeId: number;
  principal: string;
  balance: string;
  installment: string;
  status: string;
}

export interface EmployeeDeduction {
  id: number;
  companyId: number;
  employeeId: number;
  deductionType: string;
  amount: string;
  calculationMethod: 'fixed' | 'percentage';
  status: string;
}

export interface Payslip {
  runId: number;
  runNumber: string;
  payPeriodStart: string;
  payPeriodEnd: string;
  payDate: string;
  employeeId: number;
  employeeName: string;
  hoursRegular: number;
  hoursOvertime: number;
  grossPay: number;
  paye: number;
  pensionEmployee: number;
  pensionEmployer: number;
  otherDeductions: number;
  employerOther: number;
  netPay: number;
}

export const payrollConfigApi = {
  statutoryConfig: () => requestJson<StatutoryConfig>('/api/payroll/statutory-config'),
  createPayeBand: (payload: {
    lowerBound: number;
    upperBound?: number | null;
    /** Fraction between 0 and 1. */
    rate: number;
    effectiveFrom?: string;
  }) =>
    requestJson<{ band: PayeBand }>('/api/payroll/paye-bands', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deletePayeBand: (id: number) =>
    requestJson<{ deleted: boolean }>(`/api/payroll/paye-bands/${id}`, { method: 'DELETE' }),
  createStatutoryRate: (payload: {
    rateType: StatutoryRateType;
    rate: number;
    basis?: 'gross' | 'basic';
    effectiveFrom?: string;
  }) =>
    requestJson<{ rate: StatutoryRate }>('/api/payroll/statutory-rates', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteStatutoryRate: (id: number) =>
    requestJson<{ deleted: boolean }>(`/api/payroll/statutory-rates/${id}`, {
      method: 'DELETE',
    }),

  salaryStructures: (employeeId?: number) =>
    requestJson<{ structures: SalaryStructure[] }>(
      `/api/payroll/salary-structures${buildQuery({ employeeId })}`
    ),
  createSalaryStructure: (payload: {
    employeeId: number;
    effectiveFrom?: string;
    effectiveTo?: string | null;
    payType: 'salary' | 'hourly';
    payRate: number;
    payFrequency?: string;
    currency?: string;
    notes?: string;
  }) =>
    requestJson<{ structure: SalaryStructure }>('/api/payroll/salary-structures', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteSalaryStructure: (id: number) =>
    requestJson<{ deleted: boolean }>(`/api/payroll/salary-structures/${id}`, {
      method: 'DELETE',
    }),

  loans: (employeeId?: number) =>
    requestJson<{ loans: EmployeeLoan[] }>(`/api/payroll/loans${buildQuery({ employeeId })}`),
  createLoan: (payload: {
    employeeId: number;
    principal: number;
    installment: number;
  }) =>
    requestJson<{ loan: EmployeeLoan }>('/api/payroll/loans', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deductions: (employeeId?: number) =>
    requestJson<{ deductions: EmployeeDeduction[] }>(
      `/api/payroll/deductions${buildQuery({ employeeId })}`
    ),
  createDeduction: (payload: {
    employeeId: number;
    deductionType: string;
    amount: number;
    calculationMethod?: 'fixed' | 'percentage';
  }) =>
    requestJson<{ deduction: EmployeeDeduction }>('/api/payroll/deductions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  payslips: (runId: number) =>
    requestJson<{ payslips: Payslip[] }>(`/api/payroll/runs/${runId}/payslips`),
  payslipPrintUrl: (runId: number, employeeId: number) =>
    `/api/payroll/runs/${runId}/payslips/${employeeId}/print`,
  reconciliation: (runId: number) =>
    requestJson<any>(`/api/payroll/runs/${runId}/reconciliation`),

  /** Download the bank payment file (CSV or TXT) for a pay run. */
  async downloadBankFile(runId: number, format: 'csv' | 'txt' = 'csv'): Promise<void> {
    const blob = await requestBlob(
      `/api/payroll/runs/${runId}/bank-file${buildQuery({ format })}`
    );
    downloadBlob(blob, `payroll-bank-file-${runId}.${format}`);
  },
};

// ─── WS-6 Documents & QR ───────────────────────────────────────────────────

export interface QrGenerationResult {
  token: string;
  verifyUrl?: string;
  hash: string;
  contentHash?: string | null;
  documentKind?: string;
  documentNumber?: string;
  version?: number;
  reused?: boolean;
  qrDataUrl: string;
  createdAt?: string | null;
  sealedAt?: string | null;
}

export interface EnsureQrPayload {
  documentKind: string;
  documentId?: number | null;
  documentNumber?: string | null;
  docType?: string;
  issueDate?: string;
  version?: number;
  contentHash?: string | null;
  snapshot?: boolean;
  metadata?: Record<string, unknown>;
}

export const documentQrApi = {
  ensure: (payload: EnsureQrPayload) =>
    requestJson<QrGenerationResult>('/api/documents/qr/ensure', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  generate: (kind: string, id: number, payload: { version?: number; contentHash?: string } = {}) =>
    requestJson<QrGenerationResult>(`/api/documents/${kind}/${id}/qr`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  revoke: (kind: string, id: number) =>
    requestJson<{ revoked: boolean }>(`/api/documents/${kind}/${id}/qr/revoke`, {
      method: 'POST',
    }),
  verify: (token: string) => requestJson<any>(`/api/qr-verify/${encodeURIComponent(token)}`),
  verifyPageUrl: (token: string) => `/api/qr-verify/${encodeURIComponent(token)}/page`,
  printUrl: (kind: string, id: number, _withQr = true) =>
    `/api/documents/${kind}/${id}/print`,
};

// ─── WS-1 POS refunds ──────────────────────────────────────────────────────

export interface PosRefund {
  id: number;
  companyId: number;
  posOrderId: number;
  shiftId: number | null;
  refundedBy: number;
  amount: string;
  reason: string | null;
  status: string;
  createdAt: string;
  refundAccountId?: number | null;
}

export const posRefundApi = {
  list: (filters: { posOrderId?: number; shiftId?: number } = {}) =>
    requestJson<{ refunds: PosRefund[] }>(`/api/pos/refunds${buildQuery(filters)}`),
  create: (
    orderId: number,
    payload: { amount: number; reason?: string; shiftId?: number; refundAccountId?: number | null }
  ) =>
    requestJson<{ refund: PosRefund }>(`/api/pos/orders/${orderId}/refund`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

// ─── WS-3 Customers: branches ──────────────────────────────────────────────

export interface CustomerBranch {
  id: number;
  companyId: number;
  customerId: number;
  branchCode?: string | null;
  branchName: string;
  address: string | null;
  phone: string | null;
  isBillingDefault: boolean;
  isShippingDefault: boolean;
  deliveryInstructions: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export const customerBranchApi = {
  list: (customerId: number, includeInactive = false) =>
    requestJson<{ branches: CustomerBranch[] }>(
      `/api/customers/${customerId}/branches${buildQuery({ includeInactive })}`
    ),
  create: (customerId: number, payload: Partial<CustomerBranch>) =>
    requestJson<{ branch: CustomerBranch }>(`/api/customers/${customerId}/branches`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  update: (customerId: number, branchId: number, payload: Partial<CustomerBranch>) =>
    requestJson<{ branch: CustomerBranch }>(
      `/api/customers/${customerId}/branches/${branchId}`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),
  /** Soft-deactivate: keeps the row for historical documents. */
  remove: (customerId: number, branchId: number) =>
    requestJson<{ deactivated: boolean; branch: CustomerBranch }>(
      `/api/customers/${customerId}/branches/${branchId}`,
      { method: 'DELETE' }
    ),
  reactivate: (customerId: number, branchId: number) =>
    requestJson<{ branch: CustomerBranch }>(
      `/api/customers/${customerId}/branches/${branchId}/reactivate`,
      { method: 'POST' }
    ),
};

// ─── WS-2 AI assistant ─────────────────────────────────────────────────────

export interface AiConfig {
  enabled: boolean;
  provider: string | null;
  modelName: string | null;
  hasApiKey: boolean;
  fallbackProvider?: string | null;
  fallbackModel?: string | null;
  hasFallbackApiKey?: boolean;
}

export interface AiConversation {
  id: number;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiCitation {
  kind: string;
  id: number;
  label: string;
}

export interface AiMessage {
  id: number;
  companyId: number;
  conversationId: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
  sourceCitations: { context?: string; citations?: AiCitation[] } | null;
  tokenCount: number | null;
  createdAt: string;
}

export interface AiAnomaly {
  id: number;
  companyId: number;
  anomalyType: string;
  severity: string;
  description: string;
  evidence: string | Record<string, unknown> | null;
  entityType?: string | null;
  entityId?: string | null;
  impactSummary?: string | null;
  recommendedAction?: string | null;
  occurrenceCount?: number;
  lastSeenAt?: string | null;
  status: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface AiProposedAction {
  id: number;
  companyId: number;
  conversationId: number | null;
  actionType: string;
  description: string;
  parameters: unknown;
  status: 'pending' | 'approved' | 'rejected' | 'executed';
  approvalId: number | null;
  createdBy: number;
  createdAt: string;
  updatedAt: string;
}

export interface AiBudget {
  companyId: number;
  monthlyTokenLimit: number;
  monthlyCostLimit: number;
  costPer1kTokens: number;
}

export interface AiClaimCitation { evidenceId: string; kind: string; id: number; label: string; }
export interface AiVerifiedClaim {
  claimType: string;
  metric: string;
  amount?: string;
  entity?: string;
  currency?: string | null;
  unit?: string | null;
  date?: string | null;
  status?: string | null;
  evidenceIds: string[];
  explanation?: string;
  citations: AiClaimCitation[];
}
export interface AiChatResult {
  conversationId: number;
  message: AiMessage;
  response: AiMessage & {
    claims?: AiVerifiedClaim[];
    explanation?: string | null;
    abstained?: boolean;
    abstainReason?: string | null;
    asOf?: string;
    domain?: string;
  };
}

export const aiApi = {
  config: () => requestJson<{ config: AiConfig | null }>('/api/ai/config'),
  saveConfig: (payload: {
    provider: string;
    modelName: string;
    apiKey?: string;
    enabled?: boolean;
    fallbackProvider?: string;
    fallbackModel?: string;
    fallbackApiKey?: string;
  }) =>
    requestJson<{ config: AiConfig }>('/api/ai/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  models: (provider: string, apiKey: string) =>
    requestJson<{ models: Array<{ id: string; name?: string }> }>('/api/ai/models', {
      method: 'POST',
      body: JSON.stringify({ provider, apiKey }),
    }),

  conversations: () =>
    requestJson<{ conversations: AiConversation[] }>('/api/ai/conversations'),
  createConversation: (title: string) =>
    requestJson<{ conversation: AiConversation }>('/api/ai/conversations', {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),
  deleteConversation: (id: number) =>
    requestJson<{ deleted: boolean }>(`/api/ai/conversations/${id}`, { method: 'DELETE' }),
  messages: (conversationId: number) =>
    requestJson<{ messages: AiMessage[] }>(`/api/ai/conversations/${conversationId}/messages`),
  chat: (payload: { message: string; conversationId?: number }) =>
    requestJson<AiChatResult>('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  anomalies: () => requestJson<{ alerts: AiAnomaly[] }>('/api/ai/anomalies'),
  detectAnomalies: () =>
    requestJson<{ alerts: AiAnomaly[] }>('/api/ai/anomalies/detect', { method: 'POST' }),
  setAnomalyStatus: (id: number, status: 'open' | 'acknowledged' | 'resolved' | 'dismissed') =>
    requestJson<{ alert: AiAnomaly }>(`/api/ai/anomalies/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  reindexMemory: () =>
    requestJson<{ ok: boolean; upserted: number; pruned: number }>('/api/ai/memory/reindex', {
      method: 'POST',
    }),

  proposeInvoice: (payload: { customerId: number; request: string }) =>
    requestJson<{
      action: AiProposedAction;
      preview: Array<{ description: string; quantity: number; rate: number; taxable: boolean }>;
    }>('/api/ai/invoice/propose', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  actions: (status?: string) =>
    requestJson<{ actions: AiProposedAction[] }>(
      `/api/ai/actions${buildQuery({ status })}`
    ),
  proposeAction: (payload: {
    actionType: string;
    description: string;
    parameters?: unknown;
    conversationId?: number;
  }) =>
    requestJson<{ action: AiProposedAction }>('/api/ai/actions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  setActionStatus: (id: number, status: 'approved' | 'rejected') =>
    requestJson<{ action: AiProposedAction }>(`/api/ai/actions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  executeAction: (id: number) =>
    requestJson<{ action: AiProposedAction }>(`/api/ai/actions/${id}/execute`, {
      method: 'POST',
    }),

  budget: () => requestJson<{ budget: AiBudget }>('/api/ai/budget'),
  saveBudget: (payload: {
    monthlyTokenLimit?: number;
    monthlyCostLimit?: number;
    costPer1kTokens?: number;
  }) =>
    requestJson<{ budget: AiBudget }>('/api/ai/budget', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  audit: (limit = 50) =>
    requestJson<{
      logs: Array<{
        id: number;
        userId: number;
        action: string;
        query: string;
        responseSummary: string | null;
        createdAt: string;
      }>;
    }>(`/api/ai/audit${buildQuery({ limit })}`),

  purge: (olderThanDays = 90) =>
    requestJson<{ purged: number }>('/api/ai/retention/purge', {
      method: 'POST',
      body: JSON.stringify({ olderThanDays }),
    }),

  // Prime Intelligence endpoints
  tools: () =>
    requestJson<{ tools: Array<{ id: string; name: string; domain: string; authorityLevel: string; description: string }> }>('/api/ai/tools'),
  specialists: () =>
    requestJson<{
      specialists: Array<{
        id: string;
        name: string;
        domain: string;
        description: string;
        toolIds: string[];
        authorizedToolIds: string[];
        workflowTypes: string[];
        samplePrompts: string[];
        available: boolean;
      }>;
    }>('/api/ai/specialists'),
  investigate: (payload: {
    question: string;
    toolIds?: string[];
    context?: { moduleName?: string; entityType?: string; entityId?: number | string; label?: string };
  }) =>
    requestJson<{
      question: string;
      specialistIds: string[];
      asOf: string;
      summary: string;
      kpis: Array<{ label: string; value: string; detail?: string; tone?: 'default' | 'success' | 'warning' | 'danger' }>;
      tables: Array<{ title: string; columns: string[]; rows: Array<Array<string | number>> }>;
      citations: Array<{ kind: string; id: number | string; label: string; routeViewId?: string }>;
      suggestedActions: Array<{ label: string; kind: 'workflow' | 'navigate'; target: string }>;
      warnings: string[];
      completeness?: 'complete' | 'partial' | 'insufficient_evidence';
      modelTier?: 'fast' | 'balanced' | 'deep';
      verifiedFacts?: string[];
      calculatedResults?: string[];
      interpretations?: string[];
      hypotheses?: string[];
      recommendations?: string[];
      evidenceLimitations?: string[];
      specialistFindings?: Array<{
        specialistId: string;
        specialistName: string;
        domain: string;
        toolIds: string[];
        summary: string;
        keySignals: string[];
        confidence: 'high' | 'medium' | 'low';
      }>;
      conflicts?: Array<{
        id: string;
        specialists: string[];
        topic: string;
        tension: string;
        resolution: string;
        priority: 'high' | 'medium' | 'low';
      }>;
      trace?: Array<{
        phase: number;
        toolId: string;
        toolName: string;
        specialistId: string | null;
        status: string;
        durationMs: number;
        detail?: string;
      }>;
      evidenceHash?: string;
    }>('/api/ai/intelligence/investigate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  investigateStream: async (
    payload: {
      question: string;
      toolIds?: string[];
      context?: { moduleName?: string; entityType?: string; entityId?: number | string; label?: string };
      bypassCache?: boolean;
    },
    onEvent: (event: any) => void
  ): Promise<void> => {
    const res = await fetch('/api/ai/intelligence/stream', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders('POST'),
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok || !res.body) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody?.error || `Stream request failed (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() || '';
      for (const chunk of parts) {
        const line = chunk.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        try {
          onEvent(JSON.parse(line.slice(5).trim()));
        } catch {
          /* ignore malformed SSE chunk */
        }
      }
    }
  },
  chatStream: async (
    payload: { message: string; conversationId?: number },
    onEvent: (event: any) => void
  ): Promise<void> => {
    const res = await fetch('/api/ai/chat/stream', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders('POST'),
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok || !res.body) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody?.error || `Chat stream failed (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() || '';
      for (const chunk of parts) {
        const line = chunk.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        try {
          onEvent(JSON.parse(line.slice(5).trim()));
        } catch {
          /* ignore malformed SSE chunk */
        }
      }
    }
  },
  forecastSummary: () =>
    requestJson<{
      toolId: string;
      title: string;
      summary: string;
      kpis: Array<{ label: string; value: string; detail?: string; tone?: 'default' | 'success' | 'warning' | 'danger' }>;
      tables: Array<{ title: string; columns: string[]; rows: Array<Array<string | number>> }>;
      data: {
        assumptions?: string[];
        limitations?: string[];
        forecastPeriod?: { horizonDays: number; startDate: string; endDate: string };
        historicalCoverage?: { daysCovered: number; invoiceRecords: number; upcomingScheduledItems: number };
        sufficientData?: boolean;
        uncertainty?: 'low' | 'medium' | 'high';
        cash?: any;
        demand?: any;
        machines?: any;
      };
      warnings: string[];
    }>('/api/ai/forecasts/summary'),
  workflowCatalog: () =>
    requestJson<{
      workflows: Array<{
        type: string;
        title: string;
        description: string;
        defaultAuthority: string;
        steps: Array<{ stepKey: string; title: string; agentName: string; authorityLevel: string; requiresApproval: boolean }>;
      }>;
    }>('/api/ai/workflows/catalog'),
  workflows: () => requestJson<{ runs: any[] }>('/api/ai/workflows'),
  workflowDetail: (id: number) => requestJson<{ run: any }>(`/api/ai/workflows/${id}`),
  startWorkflow: (payload: { workflowType: string; instruction?: string; idempotencyKey?: string }) =>
    requestJson<{ run: any }>('/api/ai/workflows', { method: 'POST', body: JSON.stringify(payload) }),
  approveWorkflowStep: (runId: number, stepId: number) =>
    requestJson<{ run: any }>(`/api/ai/workflows/${runId}/steps/${stepId}/approve`, { method: 'POST' }),
  rejectWorkflowStep: (runId: number, stepId: number, reason?: string) =>
    requestJson<{ run: any }>(`/api/ai/workflows/${runId}/steps/${stepId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  retryWorkflow: (runId: number) =>
    requestJson<{ run: any }>(`/api/ai/workflows/${runId}/retry`, { method: 'POST' }),
  recoverWorkflow: (runId: number) =>
    requestJson<{ run: any }>(`/api/ai/workflows/${runId}/recover`, { method: 'POST' }),
  cancelWorkflow: (runId: number) =>
    requestJson<{ run: any }>(`/api/ai/workflows/${runId}/cancel`, { method: 'POST' }),
  automationCatalog: () =>
    requestJson<{ catalog: Array<{ type: string; label: string; description: string; defaultFrequency: string; defaultTriggerEvent?: string }>; events?: string[] }>('/api/ai/automations/catalog'),
  automations: () => requestJson<{ automations: any[] }>('/api/ai/automations'),
  automationRuns: () => requestJson<{ runs: any[] }>('/api/ai/automations/runs'),
  createAutomation: (payload: { automationType: string; name?: string; frequency?: string; triggerEvent?: string | null; dedupWindowMinutes?: number }) =>
    requestJson<{ automation: any }>('/api/ai/automations', { method: 'POST', body: JSON.stringify(payload) }),
  updateAutomation: (id: number, patch: { enabled?: boolean; paused?: boolean; frequency?: string; triggerEvent?: string | null; dedupWindowMinutes?: number; name?: string }) =>
    requestJson<{ automation: any }>(`/api/ai/automations/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteAutomation: (id: number) =>
    requestJson<{ deleted: boolean }>(`/api/ai/automations/${id}`, { method: 'DELETE' }),
  runAutomation: (id: number) =>
    requestJson<{ runId: number; status: string; summary?: string; error?: string }>(`/api/ai/automations/${id}/run`, { method: 'POST' }),
  triggerAutomationEvent: (eventName: string, payload: Record<string, unknown> = {}) =>
    requestJson<{ eventName: string; matched: number; executed: number; suppressed: number; results: any[] }>('/api/ai/automations/events', {
      method: 'POST',
      body: JSON.stringify({ eventName, payload }),
    }),
  confirmOcr: (id: string, payload: { counterpartyName?: string; date?: string; total?: number; vendorId?: number | null }) =>
    requestJson<{ id: string; status: string; matchedVendorId: number | null; matchedVendorName: string | null; duplicateBillNumber: string | null; autoCreateDraftEnabled: boolean }>(
      `/api/ai/ocr/${encodeURIComponent(id)}/confirm`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
};