import { requestJson } from './http';

export type CostStatus = 'actual' | 'estimated' | 'incomplete' | 'unavailable' | 'restricted';
export type HealthBand = 'healthy' | 'watch' | 'at_risk' | 'critical' | 'insufficient_data';
export type ConfidenceLevel = 'high' | 'medium' | 'low';
export type PaymentReliability = 'excellent' | 'good' | 'fair' | 'poor' | 'insufficient_data';
export type RiskDomain = 'commercial' | 'financial' | 'service';
export type RiskSeverity = 'low' | 'medium' | 'high' | 'critical';

export interface ProductPurchaseSummary {
  key: string;
  itemId: number | null;
  label: string;
  category: string;
  source: 'invoice_line' | 'printing_job';
  orderCount: number;
  totalQuantity: number;
  totalRevenue: number;
  lastPurchaseDate: string;
}

export interface ProfitabilityTrendPoint {
  month: string;
  revenue: number;
  cost: number | null;
  grossProfit: number | null;
  grossMarginPct: number | null;
  costStatus: CostStatus;
}

export interface CustomerProfitability {
  costAccessGranted: boolean;
  costStatus: CostStatus;
  basisLabel: string;
  recognisedRevenue: number;
  creditNoteAdjustments: number;
  netRevenue: number;
  revenueWithCostData: number;
  revenueMissingCostData: number;
  costCoveragePct: number;
  directMaterialCost: number | null;
  productionLabourCost: number | null;
  productionMachineCost: number | null;
  reprintCost: number | null;
  wasteMemoCost: number | null;
  estimatedLegacyPrintCost: number | null;
  totalAttributedCost: number | null;
  grossProfit: number | null;
  grossMarginPct: number | null;
  outstandingReceivables: number;
  paymentExposure: number;
  monthlyTrend: ProfitabilityTrendPoint[];
  calculationSources: string[];
  limitations: string[];
}

export interface HealthFactor {
  key: string;
  label: string;
  weight: number;
  available: boolean;
  score: number | null;
  impact: 'positive' | 'neutral' | 'negative' | 'unavailable';
  evidence: string;
  reason: string;
}

export interface CustomerHealth {
  score: number | null;
  band: HealthBand;
  dataCompletenessPct: number;
  confidence: ConfidenceLevel;
  scorableWeight: number;
  totalWeight: number;
  factors: HealthFactor[];
  positiveContributors: string[];
  negativeContributors: string[];
  unavailableFactors: string[];
  calculatedAt: string;
}

export interface ReorderPrediction {
  id: string;
  customerId: number;
  customerName: string;
  itemId: number | null;
  productLabel: string;
  category: string;
  source: 'invoice_line' | 'printing_job';
  purchaseCount: number;
  averageIntervalDays: number;
  minIntervalDays: number;
  maxIntervalDays: number;
  lastPurchaseDate: string;
  daysSinceLastPurchase: number;
  expectedReorderWindow: { from: string; to: string };
  windowStatus: 'overdue_cycle' | 'due_soon' | 'upcoming' | 'normal';
  averageOrderValue: number | null;
  confidence: ConfidenceLevel;
  evidence: string;
  recommendedAction: string;
}

export interface CustomerOpportunity {
  id: string;
  type: string;
  customerId: number;
  customerName: string;
  title: string;
  estimatedValue: number | null;
  estimatedValueBasis: string | null;
  evidence: string;
  reasoning: string;
  priority: 'low' | 'medium' | 'high';
  suggestedAction: string;
  sourceRecords: Array<{ type: string; id?: number; reference: string }>;
}

export interface CustomerRiskSignal {
  id: string;
  domain: RiskDomain;
  code: string;
  customerId: number;
  customerName: string;
  title: string;
  severity: RiskSeverity;
  evidence: string;
  explanation: string;
  sourceRecords: Array<{ type: string; id?: number; reference: string }>;
}

export interface Customer360Intelligence {
  customer: {
    id: number;
    name: string;
    companyName: string | null;
    customerCode: string | null;
    customerType: string;
    accountRole: string;
    email: string | null;
    phone: string | null;
    currencyCode: string;
    creditLimit: number;
    customerStatus: string;
    isActive: boolean;
    doNotContact: boolean;
    notes: string | null;
    createdAt: string | null;
  };
  period: {
    dateFrom: string | null;
    dateTo: string | null;
    asOfDate: string;
    inactiveThresholdDays: number;
  };
  commercial: {
    totalInvoices: number;
    invoicedRevenue: number;
    netLifetimeRevenue: number;
    totalCreditNotes: number;
    creditNotesValue: number;
    totalQuotes: number;
    totalQuotesValue: number;
    acceptedQuotesCount: number;
    openQuotesCount: number;
    openQuotesValue: number;
    expiringQuotesCount: number;
    quoteConversionRatePct: number | null;
    totalSalesOrders: number;
    salesOrdersValue: number;
    purchaseFrequencyPerMonth: number | null;
    averagePurchaseIntervalDays: number | null;
    averageOrderValue: number | null;
    lastTransactionDate: string | null;
    daysSinceLastTransaction: number | null;
    revenueLast90d: number;
    revenuePrior90d: number;
    salesTrendPct: number | null;
    isInactive: boolean;
    topProducts: ProductPurchaseSummary[];
  };
  financial: {
    outstandingReceivables: number;
    overdueBalance: number;
    overdueInvoicesCount: number;
    agingBuckets: {
      current: number;
      d1_30: number;
      d31_60: number;
      d61_90: number;
      d90plus: number;
    };
    totalPaymentsCount: number;
    totalPaidAmount: number;
    averagePaymentDelayDays: number | null;
    latePaymentsCount: number;
    onTimePaymentsCount: number;
    creditLimit: number;
    creditExposure: number;
    creditUtilizationPct: number | null;
    totalAdvancesAmount: number;
    unappliedAdvancesAmount: number;
    advancesCount: number;
    creditMemosCount: number;
    creditMemosValue: number;
    paymentReliability: PaymentReliability;
  };
  operational: {
    totalProductionJobs: number;
    completedJobs: number;
    activeJobs: number;
    cancelledJobs: number;
    reprintJobsCount: number;
    totalDeliveries: number;
    deliveredCount: number;
    partialDeliveriesCount: number;
    cancelledDeliveriesCount: number;
    avgDispatchToDeliveryDays: number | null;
    disputesCount: number;
    openDisputesCount: number;
    lateDeliveriesCount: number;
    disputesByType: Record<string, number>;
    frequentPrintProducts: Array<{ title: string; jobType: string; count: number; lastJobDate: string }>;
    productionRequirementsNotes: string[];
  };
  engagement: {
    preferredChannel: string | null;
    doNotContact: boolean;
    consentsCount: number;
    marketingConsentActive: boolean;
    transactionalConsentWithdrawn: boolean;
    totalOutboundMessages: number;
    outboundByChannel: Record<string, number>;
    deliveryOutcomes: {
      queued: number;
      sent: number;
      delivered: number;
      read: number;
      failed: number;
    };
    inboundRepliesCount: number;
    unresolvedInboundCount: number;
    openRemindersCount: number;
    overdueRemindersCount: number;
    completedRemindersCount: number;
    interactionsCount: number;
    openComplaintsCount: number;
    marketingMessagesSent: number;
    timelineViewNote: string;
  };
  profitability: CustomerProfitability;
  health: CustomerHealth;
  reorders: ReorderPrediction[];
  opportunities: CustomerOpportunity[];
  risks: CustomerRiskSignal[];
  calculatedAt: string;
  sourceDataFreshness: {
    latestInvoiceDate: string | null;
    latestPaymentDate: string | null;
    latestJobDate: string | null;
    latestCommunicationAt: string | null;
  };
}

export interface PortfolioSummaryRow {
  customerId: number;
  customerName: string;
  customerCode: string | null;
  customerType: string;
  currencyCode: string;
  doNotContact: boolean;
  netRevenue: number;
  grossProfit: number | null;
  grossMarginPct: number | null;
  costStatus: CostStatus;
  costCoveragePct: number;
  outstandingReceivables: number;
  overdueBalance: number;
  overdueInvoicesCount: number;
  paymentReliability: PaymentReliability;
  healthScore: number | null;
  healthBand: HealthBand;
  dataCompletenessPct: number;
  salesTrendPct: number | null;
  lastTransactionDate: string | null;
  daysSinceLastTransaction: number | null;
  isInactive: boolean;
  openQuotesCount: number;
  openQuotesValue: number;
  openRemindersCount: number;
  overdueRemindersCount: number;
  riskCount: number;
  riskDomains: RiskDomain[];
  topRiskReason: string | null;
  opportunityCount: number;
}

export interface PortfolioIntelligenceDashboard {
  calculatedAt: string;
  period: {
    dateFrom: string | null;
    dateTo: string | null;
    asOfDate: string;
    inactiveThresholdDays: number;
  };
  costAccessGranted: boolean;
  kpis: {
    totalCustomers: number;
    activeCustomers: number;
    inactiveCustomers: number;
    noTransactionsYet: number;
    healthDistribution: Record<HealthBand, number>;
    totalNetRevenue: number;
    grossProfit: number | null;
    grossMarginPct: number | null;
    portfolioCostStatus: CostStatus;
    costCoveragePct: number;
    totalOutstandingReceivables: number;
    totalOverdueExposure: number;
    openFollowUpsCount: number;
    overdueFollowUpsCount: number;
    concentration: {
      top1CustomerName: string | null;
      top1SharePct: number | null;
      top3SharePct: number | null;
      concentrationRisk: 'low' | 'medium' | 'high' | 'insufficient_data';
    };
    kpiDefinitions: Record<string, string>;
  };
  topCustomersByRevenue: PortfolioSummaryRow[];
  topCustomersByProfit: PortfolioSummaryRow[];
  decliningCustomers: PortfolioSummaryRow[];
  retentionRiskCustomers: PortfolioSummaryRow[];
  overdueExposureCustomers: PortfolioSummaryRow[];
  reorderRadar: ReorderPrediction[];
  opportunityRadar: CustomerOpportunity[];
  riskRadar: CustomerRiskSignal[];
  followUpsNeedingAttention: Array<{
    id: number;
    customerId: number | null;
    customerName: string | null;
    title: string;
    category: string;
    status: string;
    priority: string;
    dueDate: string | null;
    isOverdue: boolean;
    assignedToUserId: number | null;
    assignedToUsername: string | null;
  }>;
  allCustomers: PortfolioSummaryRow[];
  sourceDataFreshness: {
    latestInvoiceDate: string | null;
    latestPaymentDate: string | null;
    latestJobDate: string | null;
    latestCommunicationAt: string | null;
  };
}

export interface AssistantResponse {
  answer: string;
  aiSource: 'llm' | 'deterministic_fallback';
  providerConfigured: boolean;
  traceRef: string;
  evidence: Array<{ type: string; id?: number; reference: string; detail: string }>;
  limitations: string[];
  claimChecks: Array<{ metric: string; claimedAmount: string; verified: boolean; reason: string }>;
  rejectedClaims: Array<{ metric: string; claimedAmount: string; verified: boolean; reason: string }>;
  generatedAt: string;
}

export interface SalesAssistantBrief {
  calculatedAt: string;
  summary: string;
  priorityContacts: Array<{
    customerId: number;
    customerName: string;
    reasonType: 'pending_quote' | 'reorder_window' | 'retention_risk' | 'overdue_followup';
    priority: 'high' | 'medium' | 'low';
    headline: string;
    evidence: string;
    estimatedValue: number | null;
    doNotContact: boolean;
    suggestedMessageBody: string;
  }>;
  note: string;
}

function buildQs(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export interface FollowUpAssignee {
  id: number;
  username: string;
  displayName: string;
  role: string;
}

export interface CustomerIntelligenceSnapshot {
  id: number;
  calculatedAt: string;
  periodFrom: string | null;
  periodTo: string | null;
  healthScore: number | null;
  healthBand: HealthBand;
  dataCompletenessPct: number;
  netRevenue: number;
  grossProfit: number | null;
  grossMarginPct: number | null;
  costStatus: CostStatus;
  overdueExposure: number;
  riskCount: number;
  opportunityCount: number;
  reorderSignalCount: number;
}

export const customerIntelligenceApi = {
  getDashboard: (params: { dateFrom?: string; dateTo?: string; inactiveDays?: number } = {}) =>
    requestJson<PortfolioIntelligenceDashboard>(
      `/api/customer-intelligence/dashboard${buildQs(params)}`
    ),
  getCustomer360: (
    customerId: number,
    params: { dateFrom?: string; dateTo?: string; inactiveDays?: number } = {}
  ) =>
    requestJson<Customer360Intelligence>(
      `/api/customer-intelligence/customers/${customerId}/360${buildQs(params)}`
    ),
  saveSnapshot: (customerId: number, params: { dateFrom?: string; dateTo?: string; inactiveDays?: number } = {}) =>
    requestJson<{ snapshot: CustomerIntelligenceSnapshot }>(`/api/customer-intelligence/customers/${customerId}/snapshot`, {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  getSnapshots: (customerId: number) =>
    requestJson<{ snapshots: CustomerIntelligenceSnapshot[] }>(`/api/customer-intelligence/customers/${customerId}/snapshots`),
  listAssignees: () =>
    requestJson<{ assignees: FollowUpAssignee[] }>('/api/customer-intelligence/assignees'),
  askCustomerAssistant: (
    customerId: number,
    payload: { question: string; dateFrom?: string; dateTo?: string; inactiveDays?: number }
  ) =>
    requestJson<AssistantResponse>(`/api/customer-intelligence/customers/${customerId}/assistant`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  askManagementSummary: (payload: { question?: string; dateFrom?: string; dateTo?: string; inactiveDays?: number }) =>
    requestJson<AssistantResponse>('/api/customer-intelligence/management-summary', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getSalesBrief: (params: { dateFrom?: string; dateTo?: string; inactiveDays?: number } = {}) =>
    requestJson<SalesAssistantBrief>(`/api/customer-intelligence/sales-brief${buildQs(params)}`),
  createFollowUp: (
    customerId: number,
    payload: {
      title: string;
      description?: string;
      category?: string;
      priority?: string;
      dueDate?: string;
      assignedToUserId?: number | null;
      relatedEntityType?: string | null;
      relatedEntityId?: number | null;
      prepareDraft?: boolean;
      channel?: 'email' | 'sms' | 'whatsapp';
      messageSubject?: string;
      messageBody?: string;
      messageCategory?: 'operational' | 'marketing';
      aiGenerated?: boolean;
    }
  ) =>
    requestJson<{ reminder: any; draftMessage: any; messageBlockedReason: string | null }>(
      `/api/customer-intelligence/customers/${customerId}/follow-up`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
};
