import { downloadBlob, requestBlob, requestJson } from './http';
import type { PricingRulesSettings } from '../shared/settingsSchema';

const apiClient = {
  get: <T>(url: string) => requestJson<T>(url, { method: 'GET' }),
  post: <T>(url: string, body?: unknown) =>
    requestJson<T>(url, { method: 'POST', body: body !== undefined ? JSON.stringify(body) : undefined }),
  patch: <T>(url: string, body?: unknown) =>
    requestJson<T>(url, { method: 'PATCH', body: body !== undefined ? JSON.stringify(body) : undefined }),
};

export interface AdvCustomerSegment {
  id: number;
  code: string;
  name: string;
  description: string | null;
  defaultDiscountPct: number;
  defaultTerms: string;
  sortOrder: number;
  isSystem: boolean;
  isActive: boolean;
  applicableClassifications: string[];
  defaultPriceListId: number | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  customerCount?: number;
}

export interface AdvPriceList {
  id: number;
  code: string;
  name: string;
  description: string | null;
  segmentId: number | null;
  segmentCode: string | null;
  segmentName: string | null;
  currencyCode: string;
  priority: number;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  isDefault: boolean;
  isActive: boolean;
  status: 'active' | 'inactive' | 'archived';
  branchId: number | null;
  warehouseId: number | null;
  parentPriceListId: number | null;
  archivedAt: string | null;
  ruleCount?: number;
}

export interface AdvPricingRule {
  id: number;
  name: string;
  ruleType:
    | 'contract_specific'
    | 'customer_specific'
    | 'customer_promotional'
    | 'customer_tier'
    | 'volume_discount'
    | 'product_pricing'
    | 'service_pricing'
    | 'promotional';
  customerId: number | null;
  customerName?: string | null;
  customerTier: string | null;
  priceListId: number | null;
  priceListName?: string | null;
  itemId: number | null;
  itemName?: string | null;
  itemSku?: string | null;
  itemSalesPrice?: number | null;
  itemCost?: number | null;
  itemType: string | null;
  categoryName?: string | null;
  branchId?: number | null;
  warehouseId?: number | null;
  contractId?: number | null;
  contractRef?: string | null;
  contractNumber?: string | null;
  minQty: number;
  maxQty: number | null;
  priceMode:
    | 'fixed_price'
    | 'percent_discount'
    | 'fixed_discount'
    | 'markup_override'
    | 'fixed_increase'
    | 'fixed_decrease'
    | 'percent_increase'
    | 'percent_decrease';
  ruleClass?: 'base_rate' | 'discount' | 'price_adjustment';
  ruleValue: number;
  minSellingPrice: number | null;
  priority: number;
  isPromotional: boolean;
  stackingMode: 'exclusive' | 'stackable' | 'best_price';
  status: 'active' | 'scheduled' | 'suspended' | 'expired' | 'archived';
  approvalStatus: 'approved' | 'pending_approval' | 'rejected';
  description: string | null;
  reason: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  isActive: boolean;
}

export interface PricingConflict {
  code: string;
  severity: 'warning' | 'error';
  message: string;
  ruleIds: number[];
}

export interface AdvResolvedPrice {
  itemId: number;
  itemName: string;
  itemType: string;
  quantity: number;
  listPrice: number;
  adjustedBasePrice?: number;
  adjustmentAmount?: number;
  adjustmentPct?: number;
  unitCost: number;
  costMethod?: string;
  resolvedPrice: number;
  grossProfit: number;
  grossMarginPct: number;
  markupPct: number;
  discountAmount: number;
  discountPct: number;
  lineTotal: number;
  appliedSource: string;
  ruleClass?: 'base_rate' | 'discount' | 'price_adjustment';
  precedenceLevel: number;
  appliedRuleId: number | null;
  appliedRuleName: string | null;
  floorApplied: boolean;
  minAllowedPrice: number | null;
  belowCost: boolean;
  belowMinMargin: boolean;
  approvalRequired: boolean;
  approvalReasons: string[];
  stackingSteps: string[];
  conflicts: PricingConflict[];
  explanation: {
    policyMode: string;
    stackingPolicy: string;
    promotionCompatibility: string;
    quantityDiscountPolicy: string;
    asOfDate: string;
    winningReason: string;
    candidates: Array<{
      ruleId: number;
      name: string;
      ruleType: string;
      bucket: string;
      precedenceLevel: number;
      computedPrice: number;
      selected: boolean;
      outcome: string;
    }>;
  };
}

export interface PricingAuditLog {
  id: number;
  eventType: string;
  entityType: string;
  entityId: number | null;
  customerId: number | null;
  itemId: number | null;
  priceListId: number | null;
  ruleId: number | null;
  previousPrice: number | null;
  newPrice: number | null;
  costAtEval: number | null;
  marginBeforePct: number | null;
  marginAfterPct: number | null;
  initiatedByName: string | null;
  approvedByName: string | null;
  reason: string | null;
  status: string;
  createdAt: string;
}

export interface PricingApprovalRow {
  id: number;
  action_type: string;
  entity_type: string;
  entity_id: number | null;
  amount: string;
  status: string;
  requested_by: number;
  requested_by_name?: string | null;
  decided_by_name?: string | null;
  decision_note?: string | null;
  requested_at: string;
  payload_json: any;
}

export const advancedPricingApi = {
  // Segments
  listSegments: (includeInactive = true) =>
    apiClient.get<{ segments: AdvCustomerSegment[] }>(`/api/pricing/segments?includeInactive=${includeInactive ? 'true' : 'false'}`),
  createSegment: (payload: Partial<AdvCustomerSegment>) =>
    apiClient.post<{ segment: AdvCustomerSegment }>('/api/pricing/segments', payload),
  updateSegment: (id: number, payload: Partial<AdvCustomerSegment> & { reason?: string }) =>
    apiClient.patch<{ segment: AdvCustomerSegment }>(`/api/pricing/segments/${id}`, payload),
  bulkAssignSegment: (payload: { customerIds: number[]; segmentId: number; priceListId?: number | null; reason?: string }) =>
    apiClient.post<{ updated: number; segmentId: number; segmentName: string }>('/api/pricing/segments/bulk-assign', payload),

  // Price lists
  listPriceLists: (opts?: { includeInactive?: boolean; includeArchived?: boolean }) =>
    apiClient.get<{ priceLists: AdvPriceList[] }>(
      `/api/pricing/price-lists?includeInactive=${opts?.includeInactive !== false ? 'true' : 'false'}&includeArchived=${opts?.includeArchived ? 'true' : 'false'}`
    ),
  createPriceList: (payload: Partial<AdvPriceList> & { reason?: string }) =>
    apiClient.post<{ priceList: AdvPriceList }>('/api/pricing/price-lists', payload),
  updatePriceList: (id: number, payload: Partial<AdvPriceList> & { reason?: string }) =>
    apiClient.patch<{ priceList: AdvPriceList }>(`/api/pricing/price-lists/${id}`, payload),
  duplicatePriceList: (id: number, payload: { name?: string; code?: string; effectiveFrom?: string | null; effectiveTo?: string | null }) =>
    apiClient.post<{ priceList: AdvPriceList }>(`/api/pricing/price-lists/${id}/duplicate`, payload),
  archivePriceList: (id: number, reason?: string) =>
    apiClient.post<{ priceList: AdvPriceList }>(`/api/pricing/price-lists/${id}/archive`, { reason }),
  comparePriceLists: (leftId: number, rightId: number, quantity = 1) =>
    apiClient.get<{
      leftPriceListId: number;
      rightPriceListId: number;
      quantity: number;
      rows: Array<{
        itemId: number;
        sku: string;
        name: string;
        standardPrice: number;
        leftPrice: number;
        leftMarginPct: number;
        leftSource: string;
        rightPrice: number;
        rightMarginPct: number;
        rightSource: string;
        delta: number;
        deltaPct: number;
      }>;
    }>(`/api/pricing/price-lists/compare?leftId=${leftId}&rightId=${rightId}&quantity=${quantity}`),
  previewImport: (priceListId: number, rows: any[]) =>
    apiClient.post<{ totalRows: number; validCount: number; failedCount: number; rows: any[] }>(
      `/api/pricing/price-lists/${priceListId}/import/preview`,
      { rows }
    ),
  executeImport: (priceListId: number, rows: any[], reason?: string) =>
    apiClient.post<{ imported: number; failedCount: number; failedRows: any[] }>(
      `/api/pricing/price-lists/${priceListId}/import`,
      { rows, reason }
    ),
  exportPriceListCsv: async (priceListId: number, code?: string) => {
    const blob = await requestBlob(`/api/pricing/price-lists/${priceListId}/export`);
    const safeCode = (code || `price-list-${priceListId}`).replace(/[^a-zA-Z0-9_-]+/g, '_');
    downloadBlob(blob, `${safeCode}.csv`);
  },

  // Rules
  listRules: (filters?: { priceListId?: number; customerId?: number; onlyPromos?: boolean }) => {
    const qs = new URLSearchParams();
    if (filters?.priceListId) qs.set('priceListId', String(filters.priceListId));
    if (filters?.customerId) qs.set('customerId', String(filters.customerId));
    if (filters?.onlyPromos) qs.set('onlyPromos', 'true');
    const q = qs.toString();
    return apiClient.get<{ rules: AdvPricingRule[]; conflicts: PricingConflict[] }>(`/api/pricing/rules${q ? `?${q}` : ''}`);
  },
  createRule: (payload: Record<string, unknown>) =>
    apiClient.post<{ id: number; approvalStatus: string; approvalRequestId: number | null; approvalReasons: string[]; conflicts: PricingConflict[] }>(
      '/api/pricing/rules',
      payload
    ),
  updateRule: (id: number, payload: Record<string, unknown>) =>
    apiClient.patch<{ id: number; status: string; isActive: boolean }>(`/api/pricing/rules/${id}`, payload),

  // Simulator & Impact
  simulate: (payload: {
    customerId?: number | null;
    segmentCode?: string | null;
    itemId: number;
    quantity: number;
    asOfDate?: string | null;
    proposedPriceListId?: number | null;
    proposedRule?: { name?: string; ruleType?: string; priceMode: string; ruleValue: number; minQty?: number; stackingMode?: string } | null;
    proposedPromo?: { name?: string; priceMode: string; ruleValue: number; minQty?: number; stackingMode?: string } | null;
    proposedAdjustment?: { name?: string; priceMode: string; ruleValue: number; minQty?: number; stackingMode?: string } | null;
    proposedPolicy?: Partial<PricingRulesSettings> | null;
  }) =>
    apiClient.post<{
      readOnly: true;
      current: AdvResolvedPrice;
      proposed: AdvResolvedPrice;
      comparison: {
        priceDelta: number;
        priceDeltaPct: number;
        lineTotalDelta: number;
        grossProfitDelta: number;
        grossMarginDeltaPct: number;
        markupDeltaPct: number;
        approvalRequired: boolean;
        approvalReasons: string[];
      };
    }>('/api/pricing/simulate', payload),
  impactAnalysis: (payload: { priceListId?: number | null; segmentId?: number | null; itemId?: number | null; customerId?: number | null }) =>
    apiClient.post<{
      asOfDate: string;
      historicalDocumentsImmutable: boolean;
      note: string;
      summary: {
        affectedCustomers: number;
        affectedItems: number;
        activeNegotiatedRates: number;
        pendingQuotations: number;
        pendingSalesOrders: number;
        activePrintingContracts: number;
        upcomingPromotions: number;
      };
      customers: Array<{ id: number; customerCode: string; companyName: string; customerType: string }>;
      pendingQuotations: Array<{ id: number; quoteNumber: string; total: number; status: string }>;
      pendingSalesOrders: Array<{ id: number; salesOrderNumber: string; total: number; status: string }>;
      activePrintingContracts: Array<{ id: number; contractNumber: string; title: string; remainingBalance: number; endDate: string }>;
      upcomingPromotions: Array<{ id: number; name: string; effectiveFrom: string | null; effectiveTo: string | null }>;
    }>('/api/pricing/impact-analysis', payload),

  // Bulk updates
  previewBulkUpdate: (payload: {
    scope: 'price_list' | 'category' | 'selected_items';
    priceListId?: number | null;
    category?: string | null;
    itemIds?: number[];
    adjustmentType: 'percent' | 'fixed';
    adjustmentValue: number;
    reason?: string;
  }) =>
    apiClient.post<{ totalRows: number; blockedCount: number; items: any[] }>('/api/pricing/bulk-update/preview', payload),
  executeBulkUpdate: (payload: {
    scope: 'price_list' | 'category' | 'selected_items';
    priceListId?: number | null;
    category?: string | null;
    itemIds?: number[];
    adjustmentType: 'percent' | 'fixed';
    adjustmentValue: number;
    reason?: string;
  }) =>
    apiClient.post<{ updatedCount: number; atomic: boolean; items: any[] }>('/api/pricing/bulk-update/execute', payload),

  // Approvals & Audit
  listApprovals: (status?: string) =>
    apiClient.get<{ approvals: PricingApprovalRow[] }>(`/api/pricing/approvals${status ? `?status=${status}` : ''}`),
  decideApproval: (id: number, decision: 'approve' | 'reject', note: string) =>
    apiClient.post<{ approval: PricingApprovalRow }>(`/api/pricing/approvals/${id}/decide`, { decision, note }),
  listAudit: (filters?: { customerId?: number; priceListId?: number; limit?: number }) => {
    const qs = new URLSearchParams();
    if (filters?.customerId) qs.set('customerId', String(filters.customerId));
    if (filters?.priceListId) qs.set('priceListId', String(filters.priceListId));
    if (filters?.limit) qs.set('limit', String(filters.limit));
    const q = qs.toString();
    return apiClient.get<{ logs: PricingAuditLog[] }>(`/api/pricing/audit${q ? `?${q}` : ''}`);
  },

  // Analytics & Profitability
  getAnalytics: (filters?: { dateFrom?: string | null; dateTo?: string | null; branchId?: number | null }) => {
    const qs = new URLSearchParams();
    if (filters?.dateFrom) qs.set('dateFrom', filters.dateFrom);
    if (filters?.dateTo) qs.set('dateTo', filters.dateTo);
    if (filters?.branchId) qs.set('branchId', String(filters.branchId));
    const q = qs.toString();
    return apiClient.get<{
      analytics: {
        dateFrom: string | null;
        dateTo: string | null;
        branchId: number | null;
        dataCompleteness: {
          totalInvoiceLines: number;
          linesWithPriceSnapshot: number;
          linesWithCostSnapshot: number;
          incompleteHistoricalLines: number;
          note: string;
        };
        totals: {
          grossSalesBeforeDiscounts: number;
          totalDiscounts: number;
          netSalesAfterDiscounts: number;
          costOfGoodsAndServices: number;
          grossProfit: number;
          grossMarginPct: number | null;
          belowMinMarginTransactions: number;
        };
        byCustomer: Array<{ customerId: number; customerName: string; segmentName: string | null; grossSales: number; totalDiscounts: number; netSales: number; lineCount: number }>;
        bySegment: Array<{ segmentName: string; grossSales: number; totalDiscounts: number; netSales: number; lineCount: number }>;
        byBranch: Array<{ branchId: number | null; branchName: string; grossSales: number; totalDiscounts: number; netSales: number; lineCount: number }>;
        byProduct: Array<{ itemId: number; itemName: string; grossSales: number; totalDiscounts: number; netSales: number; costTotal: number; grossProfit: number; grossMarginPct: number | null; lineCount: number }>;
        byRuleSource: Array<{ appliedSource: string; lineCount: number; totalDiscounts: number; netSales: number }>;
        approvalsSummary: { pending: number; approved: number; rejected: number; expired: number; cancelled: number };
        adjustmentsSummary: { increasesCount: number; decreasesCount: number; netAdjustmentDelta: number; manualCorrectionsCount: number };
        belowMarginExceptions: Array<{ invoiceId: number; invoiceNumber: string; invoiceDate: string; customerName: string; itemName: string; soldRate: number; unitCost: number; grossMarginPct: number; appliedRuleName: string | null }>;
      };
    }>(`/api/pricing/analytics${q ? `?${q}` : ''}`);
  },

  // Customer detail pricing profile
  getCustomerProfile: (customerId: number) =>
    apiClient.get<{
      customer: {
        id: number;
        customerCode: string;
        companyName: string;
        customerType: string;
        segmentId: number | null;
        segmentCode: string | null;
        segmentName: string | null;
        segmentDiscountPct: number;
        segmentTerms: string | null;
        priceListId: number | null;
        priceListCode: string | null;
        priceListName: string | null;
        priceListEffectiveFrom: string | null;
        priceListEffectiveTo: string | null;
      };
      contractRates: AdvPricingRule[];
      negotiatedRates: AdvPricingRule[];
      promotions: AdvPricingRule[];
      applicablePriceListRules: AdvPricingRule[];
      contracts: Array<{ id: number; contractNumber: string; title: string; status: string; remainingBalance: number; endDate: string }>;
      segments: AdvCustomerSegment[];
      priceLists: AdvPriceList[];
      history: PricingAuditLog[];
    }>(`/api/pricing/customers/${customerId}`),
};
