import { emitAccountingUpdated } from './accountingApi';
import { buildQuery, requestJson } from './http';

export interface ApiCustomer {
  id: number;
  customerCode: string;
  customerStatus: string;
  name: string;
  companyName: string;
  email: string;
  phone: string;
  billingAddress: string;
  shippingAddress: string;
  terms: string;
  creditLimit: number | null;
  isTaxExempt: boolean;
  taxExemptionValid: boolean;
  taxExemptionExpiry: string | null;
  taxRegistrationNumber: string;
  currencyCode: string;
  openingBalanceInvoiceId: number | null;
  notes: string;
  balance: number;
  balanceStr: string;
  isActive: boolean;
  dateJoined?: string | null;
  referredByCustomerId?: number | null;
  referredByName?: string | null;
  accountRole?: string;
  schoolParentCustomerId?: number | null;
  departmentCode?: string | null;
  parentSchoolName?: string | null;
  parentBillingAddress?: string | null;
  parentPhone?: string | null;
  customerType?: string | null;
  districtId?: number | null;
  districtName?: string | null;
  zoneId?: number | null;
  zoneName?: string | null;
  locationVerifiedAt?: string | null;
  locationChangeReason?: string | null;
  customerSegmentId?: number | null;
  customerSegmentCode?: string | null;
  customerSegmentName?: string | null;
  priceListId?: number | null;
  priceListName?: string | null;
}

export interface ApiCustomerSegment {
  id: number;
  code: string;
  name: string;
  description: string | null;
  defaultDiscountPct: number;
  defaultTerms: string;
  sortOrder: number;
  isSystem: boolean;
  isActive: boolean;
  customerCount?: number;
}

export interface ApiPriceList {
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
  ruleCount?: number;
}

export interface ApiResolvedPrice {
  itemId: number;
  variantId: number | null;
  itemName: string;
  itemType: string;
  quantity: number;
  customerId: number | null;
  segmentId: number | null;
  segmentCode: string | null;
  segmentName: string | null;
  priceListId: number | null;
  priceListName: string | null;
  listPrice: number;
  resolvedPrice: number;
  discountAmount: number;
  discountPct: number;
  lineTotal: number;
  appliedSource:
    | 'negotiated'
    | 'promotional'
    | 'volume_discount'
    | 'price_list'
    | 'segment_default'
    | 'product_rule'
    | 'markup_default'
    | 'base_list';
  appliedRuleId: number | null;
  appliedRuleName: string | null;
  floorApplied: boolean;
  minAllowedPrice: number | null;
  belowCost: boolean;
  availableTiers: Array<{
    ruleId: number;
    name: string;
    minQty: number;
    maxQty: number | null;
    unitPrice: number;
    discountPct: number;
  }>;
  nextTierBreak: {
    minQty: number;
    unitPrice: number;
    discountPct: number;
    ruleName: string;
  } | null;
}

export interface ApiReorderPricePreview {
  invoiceId: number;
  invoiceNumber: string;
  customerId: number;
  customerName: string;
  changedCount: number;
  previousSubtotal: number;
  currentSubtotal: number;
  netDelta: number;
  lines: Array<{
    lineOrder: number;
    itemId: number | null;
    variantId: number | null;
    variantName: string | null;
    description: string;
    quantity: number;
    taxable: boolean;
    previousRate: number;
    currentRate: number;
    listPrice: number;
    deltaAmount: number;
    deltaPct: number;
    changed: boolean;
    appliedSource: string;
    appliedRuleId: number | null;
    appliedRuleName: string | null;
    appliedPriceListId: number | null;
    appliedDiscountPct: number;
  }>;
}

export interface CustomerReferralEligibility {
  featureEnabled: boolean;
  eligible: boolean;
  isNewCustomer: boolean;
  hasReferrer: boolean;
  referrerCustomerId: number | null;
  referrerName: string | null;
  refereeDiscountPercent: number;
  referrerRewardPercent: number;
  maxRefereeDiscountPerOrder: number | null;
  maxReferrerRewardPerOrder: number | null;
  minQualifyingSpend: number;
  rewardTrigger: 'on_paid' | 'on_invoiced';
  attributionId: number | null;
  referralCode: string | null;
  dateJoined: string | null;
  reason: string | null;
}

export interface ApiDepartment {
  id: number;
  name: string;
  companyName: string;
  departmentCode: string;
  currencyCode: string;
  creditLimit: string | null;
  customerStatus: string;
  balanceDue: string;
  exposure: string;
  notes: string;
}

export interface ApiSchoolConsolidated {
  parentCustomerId: number;
  parentName: string;
  baseCurrency: string;
  departments: Array<{
    id: number;
    name: string;
    departmentCode: string | null;
    currencyCode: string;
    balanceDue: string;
    exposure: string;
    aging: Record<string, string>;
  }>;
  parent: {
    id: number;
    name: string;
    departmentCode: string | null;
    currencyCode: string;
    balanceDue: string;
    exposure: string;
    aging: Record<string, string>;
  };
  byCurrency: Array<{ currencyCode: string; invoiceBalanceForeign: string }>;
  totalsBase: { balanceDue: string; exposure: string };
}

export interface ApiInvoice {
  id: number;
  invoiceNumber: string;
  customerId: number;
  customerName: string;
  invoiceDate: string;
  dueDate: string;
  terms: string;
  status: string;
  isSalesReceipt: boolean;
  currencyCode: string;
  exchangeRate: number;
  grossSubtotal?: number;
  discountType?: 'amount' | 'percent' | null;
  discountValue?: number | null;
  discountAmount?: number;
  otherCharges?: number;
  referralDiscountAmount?: number;
  subtotal: number;
  taxRate: number;
  taxAmount: number;
  total: number;
  amountPaid: number;
  balanceDue: number;
  foreignBalanceDue?: number;
  totalCost: number;
  grossProfit: number;
  journalTxnId: number | null;
  depositAppliedAmount?: number;
  writeOffAmount?: number;
  writeOffReason?: string | null;
  writeOffJournalId?: number | null;
  disputedAt?: string | null;
  disputeReason?: string | null;
  notes: string;
  customerCode?: string | null;
  accountRole?: string | null;
  parentSchoolName?: string | null;
  parentBillingAddress?: string | null;
  parentPhone?: string | null;
  customerBillingAddress?: string | null;
  customerPhone?: string | null;
  departmentName?: string | null;
  departmentCode?: string | null;
  branchId?: number | null;
  branchName?: string | null;
  branchCode?: string | null;
  branchAddress?: string | null;
  branchPhone?: string | null;
  branchAccountCode?: string | null;
  lines: Array<{
    lineOrder: number;
    itemId: number | null;
    variantId: number | null;
    description: string;
    quantity: number;
    unitCost: number;
    rate: number;
    amount: number;
    taxable: boolean;
    listPrice?: number | null;
    appliedPriceListId?: number | null;
    appliedPricingRuleId?: number | null;
    appliedPriceSource?: string | null;
    appliedRuleName?: string | null;
    appliedDiscountPct?: number | null;
  }>;
}

export interface ApiVendor {
  id: number;
  vendorCode: string;
  name: string;
  companyName: string;
  email: string;
  phone: string;
  address: string;
  taxId: string;
  is1099Eligible: boolean;
  defaultExpenseAccountId: number | null;
  paymentTermId: number | null;
  terms: string;
  balance: number;
  balanceStr?: string;
  status: 'active' | 'inactive' | 'on_hold' | 'blocked';
  currencyCode: string;
  openingBalanceBillId: number | null;
  notes: string;
  vendorCategory: string;
  isPreferred: boolean;
  bankName: string;
  bankAccountName: string;
  bankAccountNumber: string;
  bankBranch: string;
  isActive: boolean;
  createdAt?: string;
}

export interface ApiVendorApProfile {
  vendorId: number;
  vendorCode: string;
  vendorName: string;
  email: string;
  phone: string;
  address: string;
  taxId: string;
  is1099Eligible: boolean;
  terms: string;
  status: 'active' | 'inactive' | 'on_hold' | 'blocked';
  currencyCode: string;
  vendorCategory: string;
  isPreferred: boolean;
  notes: string;
  bankName: string;
  bankAccountName: string;
  bankAccountNumber: string;
  bankBranch: string;
  openingBalanceBillId: number | null;
  asOfDate: string;
  exposure: {
    openBillBalance: number;
    unappliedVendorCredits: number;
    unappliedBillPayments: number;
    netExposure: number;
  };
  aging: {
    current: number;
    days1To30: number;
    days31To60: number;
    days61To90: number;
    daysOver90: number;
    total: number;
    unappliedCredit: number;
    unappliedPayment: number;
    bills: Array<{
      billId: number;
      billNumber: string;
      billDate: string;
      dueDate: string;
      daysPastDue: number;
      originalBalance: number;
  balanceDue: number;
  foreignBalanceDue?: number;
      appliedUnapplied: number;
    }>;
  };
  counts: {
    openBills: number;
    openPurchaseOrders: number;
    unappliedCredits: number;
    statements: number;
  };
  lastBillDate: string | null;
  lastPaymentDate: string | null;
  ytdSpend: number;
  createdAt: string;
}

export interface ApiVendorStatementSummary {
  statementId: number;
  statementDate: string;
  periodStart: string;
  periodEnd: string;
  currencyCode: string;
  openingBalance: number;
  closingBalance: number;
  emailedAt: string | null;
  createdAt: string;
}

export interface ApiBill {
  id: number;
  billNumber: string;
  vendorId: number;
  vendorName: string;
  billDate: string;
  dueDate: string;
  terms: string;
  status: string;
  total: number;
  amountPaid: number;
  balanceDue: number;
  purchaseOrderId: number | null;
  currencyCode: string;
  exchangeRate: number;
  foreignTotal?: number;
  foreignBalanceDue?: number;
  journalTxnId: number | null;
  paymentHold?: boolean;
  matchStatus?: 'unmatched' | 'matched' | 'variance_held' | 'approved_override';
  memo: string;
  lines: Array<{
    lineOrder: number;
    accountId: number;
    accountName: string;
    itemId: number | null;
    description: string;
    quantity: number;
    unitCost: number;
    amount: number;
    useTaxRate: number;
  }>;
}

export interface ApiPurchaseOrder {
  id: number;
  poNumber: string;
  vendorId: number;
  vendorName: string;
  poDate: string;
  expectedDate: string | null;
  shipTo: string;
  status: string;
  total: number;
  notes: string;
  lines: Array<{
    id: number;
    lineOrder: number;
    itemId: number | null;
    accountId: number | null;
    description: string;
    quantity: number;
    receivedQty: number;
    rate: number;
    amount: number;
    billedAmount: number;
  }>;
}

export interface ApiReplenishmentVendorOption {
  vendorId: number;
  vendorCode: string;
  vendorName: string;
  status: string;
  tier: string;
  performanceScore: number | null;
  compositeScore: number;
  isPreferredVendor: boolean;
  isItemPreferred: boolean;
  defaultLeadTimeDays: number;
  historicalOrderCount: number;
  lastPurchaseUnitCost: number | null;
  estimatedPurchaseUnitCost: number;
  onTimeDeliveryPct: number | null;
  overduePoCount: number;
  reasonSummary: string;
}

export interface ApiReplenishmentRecommendation {
  itemId: number;
  sku: string;
  name: string;
  itemType: string;
  purchaseUnit: string;
  usageUnit: string;
  conversionFactor: number;
  onHandUsage: number;
  reservedUsage: number;
  availableUsage: number;
  incomingPoUsage: number;
  pendingRequisitionUsage: number;
  committedJobDemandUsage: number;
  committedMilestoneDemandUsage: number;
  totalCommittedDemandUsage: number;
  dailyBurnRateUsage: number;
  reorderPointUsage: number;
  leadTimeDays: number;
  safetyStockDays: number;
  targetCoverDays: number;
  minOrderPurchaseQty: number;
  leadTimeDemandUsage: number;
  safetyBufferUsage: number;
  netSupplyPositionUsage: number;
  projectedStockAtLeadTimeUsage: number;
  daysOfCover: number | null;
  projectedStockoutDate: string | null;
  earliestIncomingPoDate: string | null;
  shortageDetected: boolean;
  alreadyCoveredByRequisition: boolean;
  hasActiveReplenishmentRun: boolean;
  shortageReasons: string[];
  urgency: 'critical' | 'high' | 'medium' | 'low';
  targetStockUsage: number;
  netShortfallUsage: number;
  recommendedPurchaseQty: number;
  recommendedUsageQty: number;
  estimatedPurchaseUnitCost: number;
  estimatedTotalCost: number;
  selectedVendor: ApiReplenishmentVendorOption | null;
  candidateVendors: ApiReplenishmentVendorOption[];
}

export interface ApiReplenishmentTrackingItem {
  id: number;
  runId: number;
  runNumber: string;
  outputMode: 'requisition' | 'draft_po';
  runStatus: string;
  approvalRequestId: number | null;
  approvalStatus: string | null;
  itemId: number;
  itemSku: string;
  itemName: string;
  purchaseUnit: string;
  usageUnit: string;
  conversionFactor: number;
  vendorId: number;
  vendorName: string;
  supplierScore: number;
  selectionReason: string;
  urgency: 'critical' | 'high' | 'medium' | 'low';
  recommendedPurchaseQty: number;
  approvedPurchaseQty: number;
  estimatedUnitCost: number;
  estimatedTotal: number;
  requisitionId: number | null;
  requisitionNumber: string | null;
  requisitionStatus: string | null;
  purchaseOrderId: number | null;
  purchaseOrderLineId: number | null;
  poNumber: string | null;
  poStatus: string | null;
  orderedPurchaseQty: number;
  receivedPurchaseQty: number;
  remainingPurchaseQty: number;
  receiptProgressPct: number;
  expectedDeliveryDate: string | null;
  lastReceiptDate: string | null;
  receiptCount: number;
  daysUntilExpected: number | null;
  deliveryHealth: 'awaiting_approval' | 'on_track' | 'due_soon' | 'overdue' | 'received' | 'cancelled';
  stage:
    | 'pending_approval'
    | 'requisition_approved'
    | 'draft_po_pending_approval'
    | 'po_ordered'
    | 'partially_delivered'
    | 'delivered'
    | 'rejected'
    | 'cancelled';
  createdAt: string;
}

export interface ApiReplenishmentPlan {
  summary: {
    asOfDate: string;
    horizonDays: number;
    totalMonitoredItems: number;
    shortagesDetectedCount: number;
    criticalCount: number;
    highCount: number;
    uncoveredActionableCount: number;
    coveredByRequisitionCount: number;
    estimatedUncoveredOrderValue: number;
    pendingApprovalRunsCount: number;
    awaitingPoConversionCount: number;
    inTransitPoCount: number;
    overdueDeliveriesCount: number;
    deliveredRunsCount: number;
  };
  recommendations: ApiReplenishmentRecommendation[];
  allItemsCount: number;
  trackingItems: ApiReplenishmentTrackingItem[];
  runs: any[];
}

export interface ApiBankAccount {
  id: number;
  glAccountId: number;
  accountCode: string;
  accountName: string;
  accountType: string;
  detailType: string;
  bankKind: 'cash' | 'bank' | 'mobile_money' | 'credit_card' | null;
  accountCategory: 'cash' | 'bank' | 'mobile_money' | 'credit_card' | 'clearing';
  description: string | null;
  isSystem: boolean;
  isControl: boolean;
  isActive: boolean;
  institutionName: string;
  accountMask: string;
  feedProvider: string;
  lastSyncedAt: string | null;
  nextCheckNumber: number;
  glBalance: number;
  pendingImportCount: number;
}

export interface ApiFinancialAccountSummaryRow extends ApiBankAccount {
  periodReceipts: number;
  periodPayments: number;
  periodTransfersIn: number;
  periodTransfersOut: number;
}

export interface ApiFinancialAccountsSummary {
  totalCash: number;
  totalBank: number;
  totalMobileMoney: number;
  totalClearing: number;
  totalCreditCardDebt: number;
  totalBusinessFunds: number;
  netLiquidFunds: number;
  accounts: ApiFinancialAccountSummaryRow[];
}

export interface ApiAccountStatementEntry {
  id: number;
  date: string;
  payee: string;
  type: string;
  refNumber: string;
  memo: string;
  category: string;
  offsetAccountName: string;
  inflow: number;
  outflow: number;
  netAmount: number;
  runningBalance: number;
  cleared: boolean;
  reconciliationId: number | null;
  journalTxnId: number | null;
}

export interface ApiAccountStatement {
  account: ApiBankAccount;
  startDate: string | null;
  endDate: string | null;
  openingBalance: number;
  totalInflows: number;
  totalOutflows: number;
  netChange: number;
  closingBalance: number;
  glBalance: number;
  isReconciledToGl: boolean;
  entries: ApiAccountStatementEntry[];
}

export interface ApiBankTransaction {
  id: number;
  accountId: number;
  accountName: string;
  date: string;
  payee: string;
  type: string;
  refNumber: string;
  memo: string;
  amount: number;
  runningBalance: number;
  cleared: boolean;
  status: 'pending_import' | 'posted' | 'voided';
  reconciliationId: number | null;
  journalTxnId: number | null;
  category: string;
  offsetAccountId: number | null;
  offsetAccountName: string;
  checkNumber: string;
  printLater: boolean;
  printedAt: string | null;
}

function normalizeInvoice(raw: any): ApiInvoice {
  return {
    id: Number(raw.id),
    invoiceNumber: raw.invoiceNumber || raw.invoice_number || '',
    customerId: Number(raw.customerId ?? raw.customer_id),
    customerName: raw.customerName || raw.customer_name || '',
    invoiceDate: raw.invoiceDate || raw.invoice_date || raw.date || '',
    dueDate: raw.dueDate || raw.due_date || '',
    terms: raw.terms || 'Net 30',
    status: raw.status || 'open',
    isSalesReceipt: Boolean(raw.isSalesReceipt),
    currencyCode: raw.currencyCode || raw.currency_code || '',
    exchangeRate: Number(raw.exchangeRate ?? raw.exchange_rate ?? 1),
    grossSubtotal: Number(raw.grossSubtotal ?? raw.gross_subtotal ?? raw.subtotalNum ?? raw.subtotal ?? 0),
    discountType: (raw.discountType ?? raw.discount_type ?? null) as 'amount' | 'percent' | null,
    discountValue:
      raw.discountValue !== null && raw.discountValue !== undefined
        ? Number(raw.discountValue)
        : raw.discount_value !== null && raw.discount_value !== undefined
        ? Number(raw.discount_value)
        : null,
    discountAmount: Number(raw.discountAmount ?? raw.discount_amount ?? 0),
    otherCharges: Number(raw.otherCharges ?? raw.other_charges ?? 0),
    referralDiscountAmount: Number(raw.referralDiscountAmount ?? raw.referral_discount_amount ?? 0),
    subtotal: Number(raw.subtotalNum ?? raw.subtotal ?? 0),
    taxRate: Number(raw.taxRate ?? 0),
    taxAmount: Number(raw.taxAmountNum ?? raw.tax_amount ?? 0),
    total: Number(raw.totalNum ?? raw.total ?? 0),
    amountPaid: Number(raw.amountPaidNum ?? raw.amountPaid ?? 0),
    balanceDue: Number(raw.balanceDueNum ?? raw.balance_due ?? 0),
    foreignBalanceDue: Number(raw.foreignBalanceDue ?? raw.foreign_balance_due ?? raw.balanceDueNum ?? raw.balance_due ?? 0),
    totalCost: Number(raw.totalCostNum ?? raw.total_cost ?? 0),
    grossProfit: Number(raw.grossProfitNum ?? raw.gross_profit ?? 0),
    journalTxnId: raw.journalTxnId !== null && raw.journalTxnId !== undefined ? Number(raw.journalTxnId) : null,
    depositAppliedAmount: Number(raw.depositAppliedAmount ?? raw.deposit_applied_amount ?? 0),
    writeOffAmount: Number(raw.writeOffAmount ?? raw.write_off_amount ?? 0),
    writeOffReason: raw.writeOffReason ?? raw.write_off_reason ?? null,
    writeOffJournalId: raw.writeOffJournalId !== null && raw.writeOffJournalId !== undefined
      ? Number(raw.writeOffJournalId)
      : (raw.write_off_journal_id !== null && raw.write_off_journal_id !== undefined ? Number(raw.write_off_journal_id) : null),
    disputedAt: raw.disputedAt ?? raw.disputed_at ?? null,
    disputeReason: raw.disputeReason ?? raw.dispute_reason ?? null,
    notes: raw.notes || '',
    customerCode: raw.customerCode ?? raw.customer_code ?? null,
    accountRole: raw.accountRole ?? raw.account_role ?? null,
    parentSchoolName: raw.parentSchoolName ?? raw.parent_school_name ?? null,
    parentBillingAddress: raw.parentBillingAddress ?? raw.parent_billing_address ?? null,
    parentPhone: raw.parentPhone ?? raw.parent_phone ?? null,
    customerBillingAddress: raw.customerBillingAddress ?? raw.customer_billing_address ?? null,
    customerPhone: raw.customerPhone ?? raw.customer_phone ?? null,
    departmentName: raw.departmentName ?? raw.department_name ?? null,
    departmentCode: raw.departmentCode ?? raw.department_code ?? null,
    branchId: raw.branchId !== null && raw.branchId !== undefined
      ? Number(raw.branchId)
      : (raw.branch_id !== null && raw.branch_id !== undefined ? Number(raw.branch_id) : null),
    branchName: raw.branchName ?? raw.branch_name ?? null,
    branchCode: raw.branchCode ?? raw.branch_code ?? null,
    branchAddress: raw.branchAddress ?? raw.branch_address ?? null,
    branchPhone: raw.branchPhone ?? raw.branch_phone ?? null,
    branchAccountCode: raw.branchAccountCode ?? raw.branch_account_code ?? null,
    lines: Array.isArray(raw.lines) ? raw.lines : [],
  };
}

export const commercialApi = {
  // Customers & Sales
  async listCustomerSegments(includeInactive = false): Promise<ApiCustomerSegment[]> {
    const d = await requestJson<{ customerSegments: ApiCustomerSegment[] }>(
      `/api/customer-segments${buildQuery({ includeInactive: includeInactive ? 'true' : undefined })}`
    );
    return d.customerSegments || [];
  },
  async listPriceLists(includeInactive = false): Promise<ApiPriceList[]> {
    const d = await requestJson<{ priceLists: ApiPriceList[] }>(
      `/api/price-lists${buildQuery({ includeInactive: includeInactive ? 'true' : undefined })}`
    );
    return d.priceLists || [];
  },
  async resolveItemPrice(payload: {
    customerId?: number | null;
    segmentCode?: string | null;
    priceListId?: number | null;
    itemId: number;
    variantId?: number | null;
    quantity?: number | string;
    asOfDate?: string | null;
  }): Promise<ApiResolvedPrice> {
    const d = await requestJson<{ pricing: ApiResolvedPrice }>('/api/pricing/resolve', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.pricing;
  },
  async resolveBatchPrices(payload: {
    customerId?: number | null;
    segmentCode?: string | null;
    priceListId?: number | null;
    asOfDate?: string | null;
    lines: Array<{ itemId: number; variantId?: number | null; quantity?: number | string }>;
  }): Promise<Array<ApiResolvedPrice | null>> {
    const d = await requestJson<{ lines: Array<ApiResolvedPrice | null> }>('/api/pricing/batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.lines || [];
  },
  async getInvoiceReorderPreview(invoiceId: number): Promise<ApiReorderPricePreview> {
    return requestJson<ApiReorderPricePreview>(`/api/invoices/${invoiceId}/reorder-preview`);
  },
  async listCustomers(): Promise<ApiCustomer[]> {
    const d = await requestJson<{ customers: ApiCustomer[] }>('/api/customers');
    return d.customers;
  },
  async createCustomer(
    payload: Partial<ApiCustomer> & {
      companyName: string;
      openingBalance?: string | number | null;
      openingBalanceDate?: string | null;
      openingBalanceExchangeRate?: string | number | null;
      customerType?: string;
      referredByCustomerId?: number | null;
    },
    idempotencyKey?: string | null
  ): Promise<ApiCustomer> {
    const d = await requestJson<{ customer: ApiCustomer }>('/api/customers', {
      method: 'POST',
      headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    if ((d as any).approvalRequired) return { approvalRequired: true, approvalRequest: (d as any).approvalRequest, message: (d as any).message } as any;
    return d.customer;
  },
  async updateCustomer(id: number, payload: Partial<ApiCustomer>): Promise<ApiCustomer> {
    const d = await requestJson<{ customer: ApiCustomer; approvalRequired?: boolean; approvalRequest?: any; message?: string }>(`/api/customers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    if (d.approvalRequired) return { approvalRequired: true, approvalRequest: d.approvalRequest, message: d.message } as any;
    return d.customer;
  },
  async getCustomerStatement(
    id: number,
    params: {
      periodStart?: string;
      periodEnd?: string;
      saveSnapshot?: boolean;
      statementType?: 'individual' | 'consolidated';
      scope?: 'individual' | 'head_office' | 'branch' | 'consolidated';
      branchId?: number | null;
    } = {}
  ) {
    const d = await requestJson<{ statement: any }>(`/api/customers/${id}/statement${buildQuery(params as any)}`);
    return d.statement;
  },
  async getCustomerCreditProfile(id: number) {
    const d = await requestJson<{ profile: any }>(`/api/customers/${id}/credit-profile`);
    return d.profile;
  },
  async getCustomerReferralEligibility(id: number): Promise<CustomerReferralEligibility> {
    const d = await requestJson<{ eligibility: CustomerReferralEligibility }>(`/api/customers/${id}/referral-eligibility`);
    return d.eligibility;
  },
  async listUnappliedPayments(id: number) {
    const d = await requestJson<{ payments: any[] }>(`/api/customers/${id}/unapplied-payments`);
    return d.payments;
  },
  async applyUnappliedPayment(
    paymentId: number,
    payload: { invoiceId: number; amount?: string | number | null; confirmCrossBranchAllocation?: boolean }
  ) {
    const d = await requestJson<any>(`/api/payments/${paymentId}/allocate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async listCustomerStatements(id: number, limit = 25) {
    const d = await requestJson<{ statements: any[] }>(
      `/api/customers/${id}/statements${buildQuery({ limit })}`
    );
    return d.statements;
  },
  async sendCustomerStatement(
    id: number,
    payload: {
      periodStart?: string;
      periodEnd?: string;
      recipient?: string;
      statementType?: 'individual' | 'consolidated';
      scope?: 'individual' | 'head_office' | 'branch' | 'consolidated';
      branchId?: number | null;
    }
  ) {
    const d = await requestJson<any>(`/api/customers/${id}/statement/send`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d;
  },
  async previewFxRevaluation(params: { asOfDate?: string; currencyCode?: string } = {}) {
    const d = await requestJson<{ preview: any }>(`/api/fx-revaluation/preview${buildQuery(params)}`);
    return d.preview;
  },
  async postFxRevaluation(payload: { asOfDate?: string; currencyCode?: string }) {
    const d = await requestJson<any>('/api/fx-revaluation', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async listFxRevaluationRuns(limit = 20) {
    const d = await requestJson<{ runs: any[] }>(`/api/fx-revaluation/runs${buildQuery({ limit })}`);
    return d.runs;
  },
  async listResellerPermits(customerId?: number) {
    const d = await requestJson<{ permits: any[] }>(`/api/reseller-permits${buildQuery({ customerId })}`);
    return d.permits;
  },
  async createResellerPermit(payload: { customerId: number; permitNumber: string; jurisdiction?: string; expiresAt?: string; notes?: string }) {
    const d = await requestJson<{ permit: any }>('/api/reseller-permits', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.permit;
  },
  async listInvoices(params: { customerId?: number; isSalesReceipt?: boolean; startDate?: string; endDate?: string } = {}): Promise<ApiInvoice[]> {
    const d = await requestJson<{ invoices: any[] }>(`/api/invoices${buildQuery(params)}`);
    return d.invoices.map(normalizeInvoice);
  },
  async listInvoicesPaginated(params: {
    customerId?: number;
    isSalesReceipt?: boolean;
    startDate?: string;
    endDate?: string;
    status?: string;
    search?: string;
    page?: number;
    limit?: number;
  } = {}): Promise<{ invoices: ApiInvoice[]; pagination: any }> {
    const d = await requestJson<{ invoices: any[]; pagination?: any }>(
      `/api/invoices${buildQuery({ ...params, paginated: 'true' })}`
    );
    return { invoices: (d.invoices || []).map(normalizeInvoice), pagination: d.pagination ?? null };
  },
  async getInvoiceDefaults(customerId?: number | null) {
    const d = await requestJson<{ defaults: any }>(
      `/api/invoices/defaults${buildQuery({ customerId: customerId && customerId > 0 ? customerId : undefined })}`
    );
    return d.defaults;
  },
  async getCustomerReconciliation(customerId?: number) {
    return requestJson<{ mismatches: any[]; ok: boolean }>(
      `/api/customers/reconciliation${buildQuery({ customerId })}`
    );
  },
  async recalculateCustomerBalance(customerId: number) {
    const d = await requestJson<{ customerId: number; balance: string }>(
      `/api/customers/${customerId}/recalculate-balance`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    emitAccountingUpdated();
    return d;
  },
  async getCommercialHealth() {
    return requestJson<{ health: any }>('/api/commercial-health');
  },
  async getInvoiceWorkspace(id: number, params: { includeCosts?: boolean; includeProduction?: boolean; includeAudit?: boolean; includeDelivery?: boolean } = {}): Promise<any> {
    const d = await requestJson<{ workspace: any }>(`/api/invoices/${id}/workspace${buildQuery({
      includeCosts: params.includeCosts ? 'true' : undefined,
      includeProduction: params.includeProduction ? 'true' : undefined,
      includeAudit: params.includeAudit ? 'true' : undefined,
      includeDelivery: params.includeDelivery ? 'true' : undefined,
    })}`);
    return d.workspace;
  },
  async getNextNumber(
    scope:
      | 'invoice'
      | 'sales_receipt'
      | 'receipt'
      | 'payment'
      | 'quote'
      | 'estimate'
      | 'bill'
      | 'purchase_order'
      | 'credit_memo'
      | 'vendor_credit'
      | 'delivery_note'
      | 'job'
      | 'pos'
      | 'expense'
      | 'journal'
      | 'sku',
    opts: { itemType?: string } = {}
  ): Promise<string> {
    const d = await requestJson<{ number: string }>(
      `/api/next-number${buildQuery({ scope, itemType: opts.itemType })}`
    );
    return d.number;
  },
  async createInvoice(payload: any): Promise<ApiInvoice> {
    const d = await requestJson<{ invoice: any; approvalRequired?: boolean; approvalRequest?: any; message?: string }>('/api/invoices', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    if (d.approvalRequired) return { approvalRequired: true, approvalRequest: d.approvalRequest, message: d.message } as any;
    return normalizeInvoice(d.invoice);
  },
  async updateInvoiceNotes(id: number, note: string) {
    const d = await requestJson<any>(`/api/invoices/${id}/notes`, {
      method: 'PATCH',
      body: JSON.stringify({ note }),
    });
    emitAccountingUpdated();
    return d;
  },
  async voidInvoice(id: number, reason?: string) {
    const d = await requestJson<any>(`/api/invoices/${id}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    emitAccountingUpdated();
    return d;
  },
  async applyDepositToInvoice(invoiceId: number, amount: number | string, sourceType?: string, idempotencyKey?: string) {
    const d = await requestJson<any>(`/api/invoices/${invoiceId}/apply-deposit`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify({ amount, sourceType }),
    });
    emitAccountingUpdated();
    return d;
  },
  async writeOffInvoiceBalance(invoiceId: number, amount: number | string, reason: string, expenseAccountId?: number, idempotencyKey?: string) {
    const d = await requestJson<any>(`/api/invoices/${invoiceId}/write-off`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify({ amount, reason, expenseAccountId }),
    });
    emitAccountingUpdated();
    return d;
  },
  async toggleInvoiceDispute(invoiceId: number, disputeReason?: string, desiredDisputed?: boolean, idempotencyKey?: string) {
    const d = await requestJson<any>(`/api/invoices/${invoiceId}/toggle-dispute`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify({ disputeReason, disputed: desiredDisputed }),
    });
    emitAccountingUpdated();
    return d;
  },
  async listPayments(customerId?: number) {
    const d = await requestJson<{ payments: any[] }>(`/api/payments${buildQuery({ customerId })}`);
    return d.payments;
  },
  async recordPayment(payload: any, idempotencyKey?: string) {
    const d = await requestJson<any>('/api/payments', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    if (d.approvalRequired) return { approvalRequired: true, approvalRequest: d.approvalRequest, message: d.message };
    return d.payment;
  },
  async listWallets(): Promise<any[]> {
    const d = await requestJson<{ wallets: any[] }>('/api/wallets');
    return d.wallets || [];
  },
  async depositToWallet(walletId: number, payload: { customerId: number; amount: string | number; bankAccountId: number; currencyCode?: string; txnDate?: string; referenceNumber?: string; memo?: string; idempotencyKey?: string }) {
    const d = await requestJson<any>(`/api/wallets/${walletId}/deposits`, {
      method: 'POST',
      headers: payload.idempotencyKey ? { 'Idempotency-Key': payload.idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async voidPayment(id: number, reason?: string) {
    const d = await requestJson<any>(`/api/payments/${id}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    emitAccountingUpdated();
    return d;
  },
  async listCreditMemos(customerId?: number) {
    const d = await requestJson<{ creditMemos: any[] }>(`/api/credit-memos${buildQuery({ customerId })}`);
    return d.creditMemos;
  },
  async createCreditMemo(payload: any) {
    const d = await requestJson<any>('/api/credit-memos', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    if (d.approvalRequired) return { approvalRequired: true, approvalRequest: d.approvalRequest, message: d.message };
    return d.creditMemo;
  },
  async applyCreditMemo(id: number, payload: { invoiceId: number; amount: number | string; appliedDate?: string }) {
    const d = await requestJson<{ creditMemo: any }>(`/api/credit-memos/${id}/apply`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.creditMemo;
  },
  async voidCreditMemo(id: number, reason?: string) {
    const d = await requestJson<{ creditMemo: any }>(`/api/credit-memos/${id}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    emitAccountingUpdated();
    return d.creditMemo;
  },
  async reverseCreditMemoApplication(
    id: number,
    payload: { applicationId?: number; invoiceId?: number; amount?: number | string; reason?: string }
  ) {
    const d = await requestJson<any>(`/api/credit-memos/${id}/reverse-application`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async listEstimates() {
    const d = await requestJson<{ costDetailsIncluded: boolean; estimates: any[] }>('/api/estimates');
    return d;
  },
  async createEstimate(payload: any) {
    const d = await requestJson<{ estimate: any }>('/api/estimates', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.estimate;
  },
  async convertEstimate(id: number) {
    const d = await requestJson<any>(`/api/estimates/${id}/convert`, { method: 'POST', body: '{}' });
    emitAccountingUpdated();
    return d;
  },
  async getArAging(asOfDate?: string) {
    const d = await requestJson<{ report: any }>(`/api/reports/ar-aging${buildQuery({ asOfDate })}`);
    return d.report;
  },
  async listRecurringInvoices() {
    const d = await requestJson<{ recurringInvoices: any[] }>('/api/recurring-invoices');
    return d.recurringInvoices;
  },
  async createRecurringInvoice(payload: any) {
    const d = await requestJson<{ recurringInvoice: any }>('/api/recurring-invoices', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.recurringInvoice;
  },
  async runDueRecurringInvoices(asOfDate?: string) {
    const d = await requestJson<any>('/api/recurring-invoices/run-due', {
      method: 'POST',
      body: JSON.stringify({ asOfDate }),
    });
    emitAccountingUpdated();
    return d;
  },
  async updateRecurringInvoice(id: number, payload: any) {
    const d = await requestJson<{ recurringInvoice: any }>(`/api/recurring-invoices/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    return d.recurringInvoice;
  },
  async pauseRecurringInvoice(id: number, payload: { version?: number; reason?: string } = {}) {
    const d = await requestJson<{ recurringInvoice: any }>(`/api/recurring-invoices/${id}/pause`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.recurringInvoice;
  },
  async resumeRecurringInvoice(id: number, payload: { version?: number; nextRunDate?: string } = {}) {
    const d = await requestJson<{ recurringInvoice: any }>(`/api/recurring-invoices/${id}/resume`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.recurringInvoice;
  },
  async deleteRecurringInvoice(id: number) {
    const d = await requestJson<any>(`/api/recurring-invoices/${id}`, { method: 'DELETE' });
    return d;
  },
  async listRecurringInvoiceRuns(id: number, limit?: number) {
    const d = await requestJson<{ runs: any[] }>(
      `/api/recurring-invoices/${id}/runs${buildQuery({ limit })}`
    );
    return d.runs;
  },
  async getCommunications() {
    return requestJson<any>('/api/communications');
  },
  async sendInvoiceReminder(invoiceId: number, payload: { recipient?: string; subject?: string } = {}) {
    const d = await requestJson<{ reminder: any }>(`/api/invoices/${invoiceId}/remind`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.reminder;
  },

  // Purchasing & Payables
  async listVendors(): Promise<ApiVendor[]> {
    const d = await requestJson<{ vendors: ApiVendor[] }>('/api/vendors');
    return d.vendors;
  },
  async createVendor(payload: any): Promise<ApiVendor> {
    const d = await requestJson<{ vendor: ApiVendor }>('/api/vendors', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    if ((d as any).approvalRequired) return { approvalRequired: true, approvalRequest: (d as any).approvalRequest, message: (d as any).message } as any;
    return d.vendor;
  },
  async updateVendor(id: number, payload: any): Promise<ApiVendor> {
    const d = await requestJson<{ vendor: ApiVendor; approvalRequired?: boolean; approvalRequest?: any; message?: string }>(`/api/vendors/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    if (d.approvalRequired) return { approvalRequired: true, approvalRequest: d.approvalRequest, message: d.message } as any;
    return d.vendor;
  },
  async getVendorApProfile(id: number, asOfDate?: string): Promise<ApiVendorApProfile> {
    const d = await requestJson<{ profile: ApiVendorApProfile }>(
      `/api/vendors/${id}/ap-profile${buildQuery({ asOfDate })}`
    );
    return d.profile;
  },
  async addVendorOpeningBalance(
    id: number,
    payload: {
      openingBalance: number | string;
      openingBalanceDate?: string;
      exchangeRate?: number | string;
      terms?: string;
    }
  ): Promise<ApiVendorApProfile> {
    const d = await requestJson<{ profile: ApiVendorApProfile }>(`/api/vendors/${id}/opening-balance`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    if ((d as any).approvalRequired) return { approvalRequired: true, approvalRequest: (d as any).approvalRequest, message: (d as any).message } as any;
    return d.profile;
  },
  async getVendorStatement(
    id: number,
    params: { periodStart?: string; periodEnd?: string; saveSnapshot?: boolean } = {}
  ) {
    const d = await requestJson<{ statement: any }>(`/api/vendors/${id}/statement${buildQuery(params)}`);
    return d.statement;
  },
  async listVendorStatements(id: number): Promise<ApiVendorStatementSummary[]> {
    const d = await requestJson<{ statements: ApiVendorStatementSummary[] }>(
      `/api/vendors/${id}/statements`
    );
    return d.statements;
  },
  async getVendorStatementSnapshot(id: number, statementId: number) {
    const d = await requestJson<{ statement: any }>(`/api/vendors/${id}/statements/${statementId}`);
    return d.statement;
  },
  async sendVendorStatement(
    id: number,
    payload: { periodStart?: string; periodEnd?: string; recipient?: string } = {}
  ) {
    return requestJson<any>(`/api/vendors/${id}/statement/send`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async listPurchaseOrders(): Promise<ApiPurchaseOrder[]> {
    const d = await requestJson<{ purchaseOrders: ApiPurchaseOrder[] }>('/api/purchase-orders');
    return d.purchaseOrders;
  },
  async createPurchaseOrder(payload: any): Promise<ApiPurchaseOrder> {
    const d = await requestJson<{ purchaseOrder: ApiPurchaseOrder }>('/api/purchase-orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.purchaseOrder;
  },
  async receivePurchaseOrder(poId: number, payload: any = {}) {
    const d = await requestJson<any>(`/api/purchase-orders/${poId}/receive`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async listBills(vendorId?: number, params: { startDate?: string; endDate?: string } = {}): Promise<ApiBill[]> {
    const d = await requestJson<{ bills: ApiBill[] }>(`/api/bills${buildQuery({ vendorId, ...params })}`);
    return d.bills;
  },
  async createBill(payload: any, idempotencyKey?: string): Promise<ApiBill> {
    const d = await requestJson<{ bill: ApiBill }>('/api/bills', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    if ((d as any).approvalRequired) return { approvalRequired: true, approvalRequest: (d as any).approvalRequest, message: (d as any).message } as any;
    return d.bill;
  },
  async voidBill(id: number, reason?: string) {
    const d = await requestJson<any>(`/api/bills/${id}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    emitAccountingUpdated();
    return d;
  },
  async setBillPaymentHold(id: number, hold: boolean, reason?: string) {
    const d = await requestJson<any>(`/api/bills/${id}/payment-hold`, {
      method: 'POST',
      body: JSON.stringify({ hold, reason }),
    });
    emitAccountingUpdated();
    return d;
  },
  async evaluateBillThreeWayMatch(id: number) {
    const d = await requestJson<any>(`/api/bills/${id}/match/evaluate`, { method: 'POST' });
    emitAccountingUpdated();
    return d;
  },
  async approveBillMatchOverride(id: number, reason: string) {
    const d = await requestJson<any>(`/api/bills/${id}/match/override`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    emitAccountingUpdated();
    return d;
  },
  async executeBatchPaymentRun(payload: { bankAccountId: number; billIds: number[]; paymentDate?: string; memo?: string; idempotencyKey?: string }) {
    const d = await requestJson<any>('/api/bill-payments/batch-run', {
      method: 'POST',
      headers: payload.idempotencyKey ? { 'Idempotency-Key': payload.idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async listBillPayments(vendorId?: number) {
    const d = await requestJson<{ billPayments: any[] }>(`/api/bill-payments${buildQuery({ vendorId })}`);
    return d.billPayments;
  },
  async recordBillPayment(payload: any, idempotencyKey?: string) {
    const d = await requestJson<any>('/api/bill-payments', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    if (d.approvalRequired) return { approvalRequired: true, approvalRequest: d.approvalRequest, message: d.message } as any;
    return d.billPayment;
  },
  async voidBillPayment(id: number, reason?: string) {
    const d = await requestJson<any>(`/api/bill-payments/${id}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    emitAccountingUpdated();
    return d;
  },
  async listVendorCredits(vendorId?: number) {
    const d = await requestJson<{ vendorCredits: any[] }>(`/api/vendor-credits${buildQuery({ vendorId })}`);
    return d.vendorCredits;
  },
  async createVendorCredit(payload: any) {
    const d = await requestJson<{ vendorCredit: any }>('/api/vendor-credits', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.vendorCredit;
  },
  async applyVendorCredit(id: number, payload: { billId: number; amount: number | string }) {
    const d = await requestJson<{ vendorCredit: any }>(`/api/vendor-credits/${id}/apply`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.vendorCredit;
  },
  async getApAging(asOfDate?: string) {
    const d = await requestJson<{ report: any }>(`/api/reports/ap-aging${buildQuery({ asOfDate })}`);
    return d.report;
  },
  async getFinancialReport() {
    const d = await requestJson<{ report: any }>('/api/reports/financial');
    return d.report;
  },
  /** Download the audited invoice-ledger CSV (cookie session; GET, no CSRF). */
  async exportLedgerCsv(): Promise<string> {
    const res = await fetch('/api/reports/export', { credentials: 'include' });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    return res.text();
  },
  async listPaymentTerms(): Promise<any[]> {
    const d = await requestJson<{ terms: any[] }>('/api/payment-terms');
    return d.terms || [];
  },
  /** Send reminders for all overdue invoices matching an enabled rule (no recent reminder). */
  async processDueReminders(): Promise<{ processed: number; sent: number; skipped: number }> {
    const d = await requestJson<any>('/api/invoices/reminders/process-due', { method: 'POST' });
    emitAccountingUpdated();
    return d;
  },
  /** Re-queue a failed/sent email for redelivery. */
  async resendEmail(emailLogId: number): Promise<void> {
    await requestJson<any>(`/api/invoices/reminders/${emailLogId}/resend`, { method: 'POST' });
    emitAccountingUpdated();
  },
  async createReminderRule(payload: { daysFromDue: number; subject: string; body: string; enabled?: boolean; channel?: string }): Promise<any> {
    const d = await requestJson<any>('/api/invoices/reminder-rules', { method: 'POST', body: JSON.stringify(payload) });
    emitAccountingUpdated();
    return d.rule;
  },
  async deleteReminderRule(id: number): Promise<void> {
    await requestJson<any>(`/api/invoices/reminder-rules/${id}`, { method: 'DELETE' });
    emitAccountingUpdated();
  },
  /** Convert an estimate into a production job. */
  async createJobFromEstimate(id: number): Promise<any> {
    const d = await requestJson<any>(`/api/estimates/${id}/create-job`, { method: 'POST' });
    emitAccountingUpdated();
    return d;
  },
  async dismissDuplicateBankTransaction(id: number) {
    const d = await requestJson<any>(`/api/banking/transactions/${id}/dismiss-duplicate`, { method: 'POST' });
    emitAccountingUpdated();
    return d;
  },

  // Banking & Reconciliation
  async listBankAccounts(): Promise<ApiBankAccount[]> {
    const d = await requestJson<{ bankAccounts: ApiBankAccount[] }>('/api/banking/accounts');
    return d.bankAccounts;
  },
  async getFinancialAccountsSummary(params: { startDate?: string; endDate?: string } = {}): Promise<ApiFinancialAccountsSummary> {
    const d = await requestJson<{ summary: ApiFinancialAccountsSummary }>(
      `/api/banking/summary${buildQuery(params)}`
    );
    return d.summary;
  },
  async linkBankAccount(payload: {
    glAccountId?: number | null;
    accountName?: string;
    accountCode?: string | null;
    category?: 'cash' | 'bank' | 'mobile_money' | 'credit_card';
    institutionName?: string;
    accountMask?: string;
    openingBalance?: number | string;
    openingBalanceDate?: string;
    description?: string;
    nextCheckNumber?: number;
  }): Promise<ApiBankAccount> {
    const d = await requestJson<{ bankAccount: ApiBankAccount }>('/api/banking/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.bankAccount;
  },
  async updateBankAccount(
    id: number,
    payload: {
      accountName?: string;
      accountCode?: string | null;
      category?: 'cash' | 'bank' | 'mobile_money' | 'credit_card';
      institutionName?: string;
      accountMask?: string;
      description?: string | null;
      nextCheckNumber?: number;
      isActive?: boolean;
    }
  ): Promise<ApiBankAccount> {
    const d = await requestJson<{ bankAccount: ApiBankAccount }>(`/api/banking/accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.bankAccount;
  },
  async getAccountStatement(
    glAccountId: number,
    params: { startDate?: string; endDate?: string } = {}
  ): Promise<ApiAccountStatement> {
    const d = await requestJson<{ statement: any }>(
      `/api/banking/accounts/${glAccountId}/statement${buildQuery(params)}`
    );
    // Backend contract: { account, period, summary, transactions }.
    // Adapt to the flat view shape { ..., summary fields, entries } so the
    // BankingRegisterView never reads entries off the wrong key.
    const raw = d.statement ?? {};
    const summary = raw.summary ?? {};
    const rawEntries: any[] = Array.isArray(raw.transactions) ? raw.transactions : Array.isArray(raw.entries) ? raw.entries : [];
    return {
      account: raw.account,
      startDate: raw.period?.startDate ?? raw.startDate ?? null,
      endDate: raw.period?.endDate ?? raw.endDate ?? null,
      openingBalance: Number(summary.openingBalance ?? raw.openingBalance ?? 0),
      totalInflows: Number(summary.totalInflows ?? raw.totalInflows ?? 0),
      totalOutflows: Number(summary.totalOutflows ?? raw.totalOutflows ?? 0),
      netChange: Number(summary.netChange ?? raw.netChange ?? 0),
      closingBalance: Number(summary.closingBalance ?? raw.closingBalance ?? 0),
      glBalance: Number(summary.glClosingBalance ?? summary.glBalance ?? raw.glBalance ?? 0),
      isReconciledToGl: Boolean(summary.isReconciledToGl ?? raw.isReconciledToGl ?? true),
      entries: rawEntries.map((e: any) => ({
        id: Number(e.id),
        date: e.date || '',
        payee: e.payee || '',
        type: e.type || '',
        refNumber: e.refNumber || '',
        memo: e.memo || '',
        category: e.category || '',
        offsetAccountName: e.offsetAccountName || '',
        inflow: Number(e.inflow ?? 0),
        outflow: Number(e.outflow ?? 0),
        netAmount: Number(e.netAmount ?? e.amount ?? (Number(e.inflow ?? 0) - Number(e.outflow ?? 0))),
        runningBalance: Number(e.runningBalance ?? 0),
        cleared: Boolean(e.cleared),
        reconciliationId: e.reconciliationId != null ? Number(e.reconciliationId) : null,
        journalTxnId: e.journalTxnId != null ? Number(e.journalTxnId) : null,
      })),
    };
  },
  async listBankTransactions(
    params: {
      accountId?: number;
      status?: string;
      cleared?: boolean;
      fromDate?: string;
      toDate?: string;
      limit?: number;
    } = {}
  ): Promise<ApiBankTransaction[]> {
    const d = await requestJson<{ transactions: ApiBankTransaction[] }>(`/api/banking/transactions${buildQuery(params)}`);
    return d.transactions;
  },
  async recordExpenseOrCheck(payload: any, idempotencyKey?: string) {
    const d = await requestJson<{ transaction: ApiBankTransaction }>('/api/banking/expenses', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.transaction;
  },
  async markChecksPrinted(bankTxnIds: number[]) {
    const d = await requestJson<{ printedCount: number }>('/api/banking/checks/print', {
      method: 'POST',
      body: JSON.stringify({ bankTxnIds }),
    });
    return d;
  },
  async recordDeposit(payload: any, idempotencyKey?: string) {
    const d = await requestJson<{ transaction: ApiBankTransaction }>('/api/banking/deposits', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.transaction;
  },
  async recordTransfer(
    payload: {
      fromAccountId: number;
      toAccountId: number;
      amount: string | number;
      txnDate?: string;
      memo?: string;
      referenceNumber?: string;
      feeAmount?: string | number;
      feeAccountId?: number | null;
    },
    idempotencyKey?: string
  ) {
    const d = await requestJson<any>('/api/banking/transfers', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async voidBankTransaction(id: number, reason?: string, idempotencyKey?: string) {
    const d = await requestJson<any>(`/api/banking/transactions/${id}/void`, {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify({ reason }),
    });
    emitAccountingUpdated();
    return d;
  },
  async toggleCleared(id: number, cleared: boolean) {
    return requestJson<any>(`/api/banking/transactions/${id}/cleared`, {
      method: 'PATCH',
      body: JSON.stringify({ cleared }),
    });
  },
  async listBankRules() {
    const d = await requestJson<{ rules: any[] }>('/api/banking/rules');
    return d.rules;
  },
  async createBankRule(payload: any) {
    const d = await requestJson<{ rule: any }>('/api/banking/rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.rule;
  },
  async deleteBankRule(id: number) {
    return requestJson<any>(`/api/banking/rules/${id}`, { method: 'DELETE' });
  },
  async importBankStatement(payload: any) {
    const d = await requestJson<any>('/api/banking/imports', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async categorizeFeedTxn(id: number, payload: { offsetAccountId: number; vendorId?: number | null; customerId?: number | null; memo?: string }) {
    const d = await requestJson<{ transaction: ApiBankTransaction }>(`/api/banking/transactions/${id}/categorize`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.transaction;
  },
  async listReconciliations(accountId?: number) {
    const d = await requestJson<{ reconciliations: any[] }>(`/api/banking/reconciliations${buildQuery({ accountId })}`);
    return d.reconciliations;
  },
  async previewReconciliation(payload: any) {
    const d = await requestJson<{ preview: any }>('/api/banking/reconciliations/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.preview;
  },
  async completeReconciliation(payload: any) {
    const d = await requestJson<{ reconciliation: any }>('/api/banking/reconciliations/complete', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.reconciliation;
  },
  async reverseReconciliation(id: number, reason: string) {
    const d = await requestJson<{ reconciliation: any }>(`/api/banking/reconciliations/${id}/reverse`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    emitAccountingUpdated();
    return d.reconciliation;
  },

  // Budgets, Tax, FX, Saved Reports, Analytics
  async getBudgetMatrix(fiscalYear: number) {
    return requestJson<{ fiscalYear: number; rows: any[] }>(`/api/budgets${buildQuery({ fiscalYear })}`);
  },
  async saveBudgetEntries(fiscalYear: number, entries: Array<{ accountId: number; fiscalMonth: number; amount: number | string }>) {
    return requestJson<{ fiscalYear: number; rows: any[] }>('/api/budgets', {
      method: 'PUT',
      body: JSON.stringify({ fiscalYear, entries }),
    });
  },
  async getBudgetVsActual(fiscalYear: number, startMonth = 1, endMonth = 12) {
    const d = await requestJson<{ report: any }>(`/api/reports/budget-vs-actual${buildQuery({ fiscalYear, startMonth, endMonth })}`);
    return d.report;
  },
  async getTaxSummary(startDate?: string, endDate?: string) {
    const d = await requestJson<{ summary: any }>(`/api/tax/summary${buildQuery({ startDate, endDate })}`);
    return d.summary;
  },
  async upsertTaxMapping(accountId: number, taxLine: string) {
    const d = await requestJson<{ mapping: any }>('/api/tax/mappings', {
      method: 'PUT',
      body: JSON.stringify({ accountId, taxLine }),
    });
    return d.mapping;
  },
  async listExchangeRates() {
    const d = await requestJson<{ rates: any[] }>('/api/fx/rates');
    return d.rates;
  },
  async upsertExchangeRate(payload: { fromCurrency: string; toCurrency?: string; rateDate?: string; rate: number | string; source?: string }) {
    const d = await requestJson<{ rate: any }>('/api/fx/rates', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return d.rate;
  },
  async listSavedReports() {
    const d = await requestJson<{ savedReports: any[] }>('/api/saved-reports');
    return d.savedReports;
  },
  async createSavedReport(payload: { name: string; reportType: string; parameters?: Record<string, any> }) {
    const d = await requestJson<{ savedReport: any }>('/api/saved-reports', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.savedReport;
  },
  async deleteSavedReport(id: number) {
    return requestJson<any>(`/api/saved-reports/${id}`, { method: 'DELETE' });
  },
  async runSavedReport(id: number) {
    return requestJson<any>(`/api/saved-reports/${id}/run`, { method: 'POST', body: '{}' });
  },
  async getAnalyticsOverview(params: { startDate?: string; endDate?: string } = {}) {
    const d = await requestJson<{ overview: any }>(`/api/analytics/overview${buildQuery(params)}`);
    return d.overview;
  },
  async listInventory() {
    const d = await requestJson<{ items: any[] }>('/api/inventory');
    return d.items;
  },

  /** Create an inventory catalog item on the server. */
  async createInventoryItem(payload: {
    name: string;
    sku?: string;
    autoGenerateSku?: boolean;
    itemType: string;
    isStockManaged?: boolean;
    description?: string | null;
    imageUrl?: string | null;
    unitCost?: string | number;
    purchaseUnitCost?: string | number;
    costBasis?: 'purchase' | 'usage';
    salesPrice?: string | number;
    onHand?: string | number;
    quantityUnit?: 'purchase' | 'inventory' | 'usage';
    reorderPoint?: string | number;
    reorderPointUnit?: 'purchase' | 'inventory' | 'usage';
    purchaseUnit?: string;
    usageUnit?: string;
    conversionFactor?: string | number;
    assetAccountId?: number;
    cogsAccountId?: number;
    incomeAccountId?: number;
    bomLines?: { rawMaterialItemId: number; quantityPerUnit: string | number; notes?: string | null }[];
    variants?: {
      id?: number;
      sku: string;
      name?: string;
      unitCost?: number;
      salesPrice?: number;
      onHand?: number;
      reorderPoint?: number;
      bomLines?: { rawMaterialItemId: number; quantityPerUnit: string | number; notes?: string | null }[];
    }[];
  }) {
    const d = await requestJson<{ item: any }>('/api/inventory', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.item;
  },

  /** Replace an item's bill of materials (server-authoritative). */
  async setInventoryItemBom(
    id: number,
    bomLines: { rawMaterialItemId: number; quantityPerUnit: string | number; notes?: string | null }[]
  ) {
    const d = await requestJson<{ itemId: number; componentCount: number }>(`/api/inventory/${id}/bom`, {
      method: 'PUT',
      body: JSON.stringify({ bomLines }),
    });
    emitAccountingUpdated();
    return d;
  },

  /** Replace a specific variant's bill of materials (server-authoritative). */
  async setInventoryItemVariantBom(
    id: number,
    variantId: number,
    bomLines: { rawMaterialItemId: number; quantityPerUnit: string | number; notes?: string | null }[]
  ) {
    const d = await requestJson<{
      itemId: number;
      variantId: number;
      componentCount: number;
      computedUnitCost: string;
    }>(`/api/inventory/${id}/variants/${variantId}/bom`, {
      method: 'PUT',
      body: JSON.stringify({ bomLines }),
    });
    emitAccountingUpdated();
    return d;
  },
  async getWallet(walletId: number) {
    const d = await requestJson<any>(`/api/wallets/${walletId}`);
    return d;
  },
  async getWalletTransactions(walletId: number) {
    const d = await requestJson<any>(`/api/wallets/${walletId}/transactions`);
    return d;
  },
  async getWalletReconciliation(walletId: number) {
    const d = await requestJson<any>(`/api/wallets/${walletId}/reconciliation`);
    return d.items || [];
  },
  async refundWallet(walletId: number, payload: { customerId: number; amount: string | number; bankAccountId: number; txnDate?: string; referenceNumber?: string; memo?: string; idempotencyKey?: string }) {
    const d = await requestJson<any>(`/api/wallets/${walletId}/refunds`, {
      method: 'POST',
      headers: payload.idempotencyKey ? { 'Idempotency-Key': payload.idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async setWalletStatus(walletId: number, status: 'active' | 'frozen' | 'closed', reason?: string) {
    const d = await requestJson<any>(`/api/wallets/${walletId}/status`, { method: 'PATCH', body: JSON.stringify({ status, reason }) });
    emitAccountingUpdated();
    return d;
  },
  async allocateWalletToContract(walletId: number, payload: { customerId: number; contractId: number; amount: string | number; currencyCode?: string; notes?: string; idempotencyKey?: string }) {
    const d = await requestJson<any>(`/api/wallets/${walletId}/allocations`, {
      method: 'POST',
      headers: payload.idempotencyKey ? { 'Idempotency-Key': payload.idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async applyWalletToInvoice(walletId: number, payload: { customerId: number; invoiceId: number; amount: string | number; txnDate?: string; memo?: string; idempotencyKey?: string }) {
    const d = await requestJson<any>(`/api/wallets/${walletId}/payments`, {
      method: 'POST',
      headers: payload.idempotencyKey ? { 'Idempotency-Key': payload.idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async setInventoryItemVariants(
    id: number,
    variants: {
      id?: number;
      sku: string;
      name?: string;
      unitCost?: number;
      salesPrice?: number;
      onHand?: number;
      reorderPoint?: number;
      bomLines?: { rawMaterialItemId: number; quantityPerUnit: string | number; notes?: string | null }[];
    }[]
  ) {
    const d = await requestJson<{ itemId: number; variantCount: number; variants?: any[] }>(
      `/api/inventory/${id}/variants`,
      {
        method: 'PUT',
        body: JSON.stringify({ variants }),
      }
    );
    emitAccountingUpdated();
    return d;
  },

  /** Update inventory item master data (server-owned). */
  async updateInventoryItem(
    id: number,
    payload: {
      sku?: string;
      name?: string;
      description?: string | null;
      reorderPoint?: string | number | null;
      unitCost?: string | number | null;
      purchaseUnitCost?: string | number | null;
      costBasis?: 'purchase' | 'usage' | null;
      salesPrice?: string | number | null;
      purchaseUnit?: string | null;
      usageUnit?: string | null;
      conversionFactor?: string | number | null;
      cogsAccountId?: number | null;
      incomeAccountId?: number | null;
      assetAccountId?: number | null;
      isStockManaged?: boolean;
      imageUrl?: string | null;
    }
  ) {
    const d = await requestJson<{ item: any }>(`/api/inventory/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.item;
  },

  /** Duplicate an inventory item with a freshly generated unique SKU while preserving BOM, variants & specs. */
  async duplicateInventoryItem(
    id: number,
    payload: { name?: string | null; sku?: string | null; description?: string | null } = {}
  ) {
    const res = await requestJson<{
      item: any;
      sourceItemId: number;
      sourceSku: string;
      copiedBomCount: number;
      copiedVariantCount: number;
      copiedVariantBomCount: number;
    }>(`/api/inventory/${id}/duplicate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },

  /**
   * Adjust on-hand stock. The server updates the quantity, writes the
   * perpetual-inventory movement and posts the matching ledger entry.
   */
  async adjustInventoryStock(
    id: number,
    payload: {
      adjustmentQty: string | number;
      quantityUnit?: 'purchase' | 'inventory' | 'usage' | null;
      reason?: string | null;
      adjustmentDate?: string | null;
      counterAccountId?: number | null;
      unitCost?: string | number | null;
      approvalRequestId?: number | null;
      location?: string | null;
      manualLotAllocations?: Array<{ lotId: number; quantityBase: string | number }> | null;
      overrideReason?: string | null;
    }
  ) {
    // 201 → { adjustment } on success; 202 → { approvalRequired, approvalRequest,
    // message } when a shrinkage write-off is routed through maker-checker approval.
    const d = await requestJson<{
      adjustment?: any;
      approvalRequired?: boolean;
      approvalRequest?: any;
      message?: string;
    }>(`/api/inventory/${id}/adjust`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },

  /** Full item detail: master record, variants, BOM components, valuation. */
  async getInventoryItem(id: number) {
    return requestJson<{
      item: any;
      variants: any[];
      bom: any[];
      lastMovement: any | null;
    }>(`/api/inventory/${id}`);
  },

  /** Raw movement audit stream (newest first, paginated). */
  async getInventoryMovements(
    id: number,
    params?: { limit?: number; offset?: number; movementType?: string }
  ) {
    const qs = new URLSearchParams();
    if (params?.limit != null) qs.set('limit', String(params.limit));
    if (params?.offset != null) qs.set('offset', String(params.offset));
    if (params?.movementType) qs.set('movementType', params.movementType);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<{ movements: any[]; total: number; limit: number; offset: number }>(
      `/api/inventory/${id}/movements${suffix}`
    );
  },

  /** Running-balance stock ledger using the stored balances. */
  async getInventoryLedger(id: number) {
    return requestJson<{
      item: any;
      ledger: any[];
      summary: {
        movementCount: number;
        totalReceipts: string;
        totalIssues: string;
        netMovement: string;
      };
    }>(`/api/inventory/${id}/ledger`);
  },

  /** Unified type-aware item details workspace (permission-gated server-side). */
  async getInventoryItemWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/inventory/${id}/workspace`);
    return res.workspace;
  },

  /** Authoritative Receipt Details Workspace (incoming customer payment receipt). */
  async getReceiptWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/payments/${id}/workspace`);
    return res.workspace;
  },

  /** Authoritative Sales Order Details Workspace. */
  async getSalesOrderWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/sales-orders/${id}/workspace`);
    return res.workspace;
  },

  /**
   * Single-click Sales Order completion: records BOM wastage, deducts raw materials
   * and stock items, marks delivery complete (reusing active DN or creating one),
   * updates printing/wastage/GL records, and generates the linked Invoice.
   */
  async completeAndInvoiceSalesOrder(
    id: number,
    payload: {
      invoiceDate?: string | null;
      dueDate?: string | null;
      notes?: string | null;
      deliveryNotes?: string | null;
      driverName?: string | null;
      vehicleReg?: string | null;
      recipientName?: string | null;
      completeDelivery?: boolean;
      discountType?: 'amount' | 'percent';
      discountValue?: string | number;
      otherCharges?: string | number;
      wastageLines?: Array<{
        salesOrderLineId?: number | null;
        rawMaterialItemId: number;
        wasteUsageQty: number | string;
        wasteReason?: string | null;
      }>;
      idempotencyKey?: string | null;
    }
  ) {
    const res = await requestJson<{
      salesOrder: { id: number; salesOrderNumber: string; status: string };
      deliveryNote: { id: number; deliveryNumber: string; status: string } | null;
      invoice: any;
      wastage: {
        totalWasteCost: string;
        journalTxnId: number | null;
        lines: Array<{
          rawMaterialItemId: number;
          sku: string;
          name: string;
          wasteUsageQty: string;
          usageUnit: string;
          wasteCost: string;
          reason: string | null;
        }>;
      };
      printingJobIds: number[];
    }>(`/api/sales-orders/${id}/complete-and-invoice`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },

  /** Complete all remaining physical/production fulfilment for a Sales Order (marks DN delivered, WO delivered, SO fulfilled). */
  async completeSalesOrderFulfilment(
    id: number,
    payload: {
      recipientName?: string | null;
      driverName?: string | null;
      vehicleReg?: string | null;
      notes?: string | null;
      idempotencyKey?: string | null;
    } = {}
  ) {
    const res = await requestJson<{
      salesOrder: { id: number; salesOrderNumber: string; status: string };
      deliveryNote: { id: number; deliveryNumber: string; status: string } | null;
      alreadyFulfilled?: boolean;
    }>(`/api/sales-orders/${id}/complete-fulfilment`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return res;
  },

  /** Authoritative Purchase Order Details Workspace with 3-way matching. */
  async getPurchaseOrderWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/purchase-orders/${id}/workspace`);
    return res.workspace;
  },

  /** Authoritative Expense Claim Details Workspace. */
  async getExpenseClaimWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/expenses/claims/${id}/workspace`);
    return res.workspace;
  },

  /** Authoritative Supplier Bill Details Workspace (with 3-way match). */
  async getBillWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/bills/${id}/workspace`);
    return res.workspace;
  },

  /** Authoritative Goods Received Note (GRN) Workspace. */
  async getGoodsReceiptWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/goods-receipts/${id}/workspace`);
    return res.workspace;
  },

  /** Authoritative Supplier Payment Voucher Workspace. */
  async getBillPaymentWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/bill-payments/${id}/workspace`);
    return res.workspace;
  },

  /** Authoritative Purchase Requisition Workspace. */
  async getPurchaseRequisitionWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/requisitions/${id}/workspace`);
    return res.workspace;
  },

  /** Authoritative Customer Credit Note (Credit Memo) Workspace. */
  async getCreditMemoWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/credit-memos/${id}/workspace`);
    return res.workspace;
  },

  /** Authoritative Supplier Credit Note (Vendor Credit) Workspace. */
  async getVendorCreditWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/vendor-credits/${id}/workspace`);
    return res.workspace;
  },

  /** Authoritative Internal Production Work Order Workspace (cost-redacted by role). */
  async getWorkOrderWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/work-orders/${id}/workspace`);
    return res.workspace;
  },

  /** Authoritative Double-Entry Journal Entry Workspace. */
  async getJournalEntryWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/journals/${id}/workspace`);
    return res.workspace;
  },

  /** Authoritative Delivery Note (POD) Details Workspace. */
  async getDeliveryNoteWorkspace(id: number) {
    const res = await requestJson<{ workspace: any }>(`/api/delivery/notes/${id}/workspace`);
    return res.workspace;
  },

  /** BOM components with rolled-up unit cost at moving average. */
  async getInventoryBom(id: number, variantId?: number | null) {
    const qs = variantId != null && Number(variantId) > 0 ? `?variantId=${Number(variantId)}` : '';
    return requestJson<{ components: any[]; computedUnitCost: string }>(
      `/api/inventory/${id}/bom${qs}`
    );
  },

  /** Actual material consumption for this item across printing jobs. */
  async getInventoryConsumption(id: number) {
    return requestJson<{ jobs: any[]; summary: any }>(`/api/inventory/${id}/consumption`);
  },

  /** Journal transactions and damage register tied to this item. */
  async getInventoryTransactions(id: number) {
    return requestJson<{ transactions: any[]; damages: any[] }>(
      `/api/inventory/${id}/transactions`
    );
  },

  /** Supplier/purchase history for this item, aggregated per vendor. */
  async getInventorySupplierHistory(id: number) {
    return requestJson<{ purchases: any[]; vendors: any[] }>(
      `/api/inventory/${id}/supplier-history`
    );
  },

  /** Company-wide reorder levels and shortfall summary. */
  async getReorderLevels() {
    return requestJson<{ items: any[]; summary: any }>('/api/inventory/reorder-levels');
  },

  /**
   * Write off damaged stock. Decrements on_hand and posts the expense.
   * Returns the damage register row with the resulting on_hand.
   */
  async recordStockDamage(
    id: number,
    payload: {
      quantity: string | number;
      reason?: string | null;
      reasonCode?: string | null;
      damageDate?: string | null;
      counterAccountId?: number | null;
      unitCost?: string | number | null;
      idempotencyKey?: string;
      jobReference?: string | null;
      scrapType?: string | null;
      location?: string | null;
      manualLotAllocations?: Array<{ lotId: number; quantityBase: string | number }> | null;
      overrideReason?: string | null;
    }
  ) {
    const d = await requestJson<{ damage: any }>(`/api/inventory/${id}/damage`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.damage;
  },
  async recordScrapWriteOff(
    id: number,
    payload: {
      quantity: string | number;
      reason?: string | null;
      reasonCode?: string | null;
      jobReference?: string | null;
      damageDate?: string | null;
      location?: string | null;
      manualLotAllocations?: Array<{ lotId: number; quantityBase: string | number }> | null;
      overrideReason?: string | null;
    }
  ) {
    const d = await requestJson<{ scrap: any }>(`/api/inventory/${id}/scrap`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.scrap;
  },
  async receiveStockTransfer(id: number, payload?: { lines?: Array<{ lineId?: number; itemId?: number; variantId?: number | null; lotId?: number | null; receivedQty: string | number }>; idempotencyKey?: string }) {
    const d = await requestJson<{ transfer: any }>(`/api/inventory/transfers/${id}/receive`, { method: 'POST', body: JSON.stringify(payload || {}) });
    emitAccountingUpdated();
    return d.transfer;
  },

  /** Deactivate an item (requires zero on-hand stock and no historical references). */
  async deactivateInventoryItem(id: number) {
    const d = await requestJson<{ item: any }>(`/api/inventory/${id}/deactivate`, {
      method: 'POST',
    });
    emitAccountingUpdated();
    return d.item;
  },

  async listStockTransfers(status?: string) {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    const d = await requestJson<{ transfers: any[] }>(`/api/inventory/transfers${qs}`);
    return d.transfers || [];
  },
  async getStockTransfer(id: number) {
    const d = await requestJson<{ transfer: any }>(`/api/inventory/transfers/${id}`);
    return d.transfer;
  },
  async listInventoryLots(itemId?: number) {
    const qs = itemId ? `?itemId=${encodeURIComponent(String(itemId))}` : '';
    const d = await requestJson<{ lots: any[] }>(`/api/inventory/lots${qs}`);
    return d.lots || [];
  },
  async getFifoValuation(params?: { itemId?: number; location?: string }) {
    const qs = buildQuery(params ?? {});
    return requestJson<{ totalValuation: string; items: any[]; lots: any[]; glBalance: string; glVariance: string }>(
      `/api/inventory/fifo-valuation${qs}`
    );
  },
  async getItemFifoLots(itemId: number) {
    return requestJson<{
      lots: any[];
      allocations: any[];
      costAdjustments: any[];
      oldestOpenLot: any | null;
      latestLot: any | null;
      valuationTotal: string | null;
    }>(`/api/inventory/${itemId}/lots`);
  },
  async applyLotLandedCost(
    lotId: number,
    payload: {
      adjustmentType?: 'freight' | 'duty' | 'tax' | 'discount' | 'vendor_price_variance' | 'other_landed';
      totalAdjustmentAmount: string | number;
      reason: string;
      offsetAccountId?: number | null;
      txnDate?: string | null;
    }
  ) {
    const d = await requestJson<{ adjustment: any }>(`/api/inventory/lots/${lotId}/landed-cost`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.adjustment;
  },
  async migrateOpeningLots(payload?: { asOfDate?: string; offsetAccountId?: number | null }) {
    const d = await requestJson<any>('/api/inventory/migrate-opening-lots', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
    emitAccountingUpdated();
    return d;
  },
  async createInventoryLot(payload: { itemId: number; lotNumber: string; supplierRollId?: string | null; paperGrain?: string | null; receiptDate?: string | null; expiryDate?: string | null; quantityOnHand?: string | number | null }) {
    const d = await requestJson<{ lot: any }>('/api/inventory/lots', { method: 'POST', body: JSON.stringify(payload) });
    emitAccountingUpdated();
    return d.lot;
  },
  async updateInventoryLot(id: number, payload: { lotNumber?: string; quantityOnHand?: string | number | null; expiryDate?: string | null }) {
    const d = await requestJson<{ lot: any }>(`/api/inventory/lots/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
    emitAccountingUpdated();
    return d.lot;
  },
  async voidInventoryLot(id: number) {
    const d = await requestJson<any>(`/api/inventory/lots/${id}`, { method: 'DELETE' });
    emitAccountingUpdated();
    return d;
  },

  /** Move stock between storage locations. Stock-neutral, posts no journal. */
  async transferStock(payload: {
    fromLocation?: string | null;
    toLocation?: string | null;
    transferDate?: string | null;
    notes?: string | null;
    transferMode?: 'direct' | 'two_step';
    lines: Array<{ itemId: number; quantity: string | number; variantId?: number | null; lotId?: number | null }>;
  }) {
    const d = await requestJson<{ transfer: any }>('/api/inventory/transfer', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.transfer;
  },

  /** Distinct locations available for stock counts. */
  async listStockCountLocations(): Promise<string[]> {
    const d = await requestJson<{ locations: string[] }>('/api/stock-counts/locations');
    return d.locations;
  },

  /** Blind-count-safe item catalog (never exposes quantities or costs). */
  async getBlindCountCatalog(location?: string | null): Promise<Array<{
    id: number;
    sku: string;
    name: string;
    itemType: string;
    usageUnit: string;
    location: string;
  }>> {
    const qs = location && location.trim() ? `?location=${encodeURIComponent(location.trim())}` : '';
    const d = await requestJson<{ items: any[] }>(`/api/stock-counts/catalog${qs}`);
    return d.items;
  },

  /** List stock counts (redacted server-side for blind counters). */
  async listStockCounts(filters?: { status?: string; location?: string }): Promise<any[]> {
    const q = new URLSearchParams();
    if (filters?.status && filters.status !== 'all') q.set('status', filters.status);
    if (filters?.location && filters.location.trim()) q.set('location', filters.location.trim());
    const qs = q.toString();
    const d = await requestJson<{ stockCounts: any[] }>(`/api/stock-counts${qs ? `?${qs}` : ''}`);
    return d.stockCounts;
  },

  /** Fetch a single stock count with lines (redacted server-side for blind counters). */
  async getStockCount(id: number): Promise<any> {
    const d = await requestJson<{ stockCount: any }>(`/api/stock-counts/${id}`);
    return d.stockCount;
  },

  /** Create a draft physical stock count. */
  async createStockCount(payload: {
    countDate?: string | null;
    notes?: string | null;
    location?: string | null;
    blindCount?: boolean;
    lines: Array<{
      itemId: number;
      countedQty: string | number;
      variantId?: number | null;
      unitCost?: string | number | null;
    }>;
  }) {
    const d = await requestJson<{ stockCount: any }>('/api/stock-counts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.stockCount;
  },

  /** Update counted quantities and notes on a draft stock count. */
  async updateStockCount(
    id: number,
    payload: {
      notes?: string | null;
      lines?: Array<{ itemId: number; countedQty: string | number; variantId?: number | null }>;
    }
  ) {
    const d = await requestJson<{ stockCount: any }>(`/api/stock-counts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.stockCount;
  },

  /** Submit a draft stock count for independent variance review. */
  async submitStockCount(id: number, notes?: string | null) {
    const d = await requestJson<{ stockCount: any }>(`/api/stock-counts/${id}/submit`, {
      method: 'POST',
      body: JSON.stringify({ notes: notes ?? null }),
    });
    emitAccountingUpdated();
    return d.stockCount;
  },

  /** Record an authorised reviewer's verification on a submitted count. */
  async reviewStockCount(id: number, reviewNote?: string | null) {
    const d = await requestJson<{ stockCount: any }>(`/api/stock-counts/${id}/review`, {
      method: 'POST',
      body: JSON.stringify({ reviewNote: reviewNote ?? null }),
    });
    emitAccountingUpdated();
    return d.stockCount;
  },

  /** Flag a draft or submitted stock count for physical recount. */
  async recountStockCount(id: number, reason?: string | null) {
    const d = await requestJson<{ stockCount: any }>(`/api/stock-counts/${id}/recount`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason ?? null }),
    });
    emitAccountingUpdated();
    return d.stockCount;
  },

  /** Post a draft or submitted stock count, applying variances to stock and the ledger. */
  async postStockCount(
    id: number,
    payload?: {
      counterAccountId?: number | null;
      notes?: string | null;
      idempotencyKey?: string;
      approvalRequestId?: number | null;
    }
  ) {
    const d = await requestJson<{ stockCount?: any; approvalRequired?: boolean; approvalRequest?: any; message?: string }>(
      `/api/stock-counts/${id}/post`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    );
    emitAccountingUpdated();
    return d;
  },

  /** Create an employee in the server-owned HR directory. */
  async createEmployee(payload: {
    firstName: string;
    lastName: string;
    jobTitle?: string | null;
    department?: string | null;
    email?: string | null;
    phone?: string | null;
    hireDate?: string;
    payType: 'hourly' | 'salary';
    payRate: string | number;
    payFrequency: 'weekly' | 'biweekly' | 'semimonthly' | 'monthly';
    filingStatus?: 'single' | 'married' | 'head_of_household';
    w4Allowances?: number;
  }) {
    const d = await requestJson<{ employee: any }>('/api/employees', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.employee;
  },

  // Purchase Requisitions & Goods Receipts (procurement workflow)
  async listRequisitions() {
    const d = await requestJson<{ requisitions: any[] }>('/api/requisitions');
    return d.requisitions;
  },
  async createRequisition(payload: {
    reqDate?: string;
    neededByDate?: string | null;
    demandSource?: 'manual' | 'reorder_level' | 'job_shortfall';
    sourceJobId?: number | null;
    submitImmediately?: boolean;
    notes?: string | null;
    lines: Array<{
      itemId?: number | null;
      preferredVendorId?: number | null;
      description: string;
      quantity: string | number;
      estimatedUnitCost: string | number;
    }>;
  }) {
    const d = await requestJson<{ requisition: any }>('/api/requisitions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.requisition;
  },
  async generateDemandRequisitions(payload: { jobId?: number | null; preferredVendorId?: number | null } = {}) {
    return requestJson<{ generated: boolean; requisition?: any; lines?: any[] }>('/api/requisitions/demand', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async approveRequisition(id: number, note?: string) {
    const d = await requestJson<{ requisition: any }>(`/api/requisitions/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    });
    return d.requisition;
  },
  async convertRequisitionToPo(
    id: number,
    payload: {
      vendorId: number;
      poDate?: string;
      expectedDate?: string | null;
      notes?: string | null;
    }
  ) {
    const d = await requestJson<{ purchaseOrder: any }>(`/api/requisitions/${id}/convert-po`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async createBillFromPurchaseOrder(poId: number, payload: any = {}) {
    const d = await requestJson<any>(`/api/purchase-orders/${poId}/bill`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async listGoodsReceipts(purchaseOrderId?: number) {
    const d = await requestJson<{ goodsReceipts: any[] }>(
      `/api/goods-receipts${buildQuery({ purchaseOrderId })}`
    );
    return d.goodsReceipts;
  },
  async recordGoodsReceipt(payload: {
    purchaseOrderId: number;
    receiptDate?: string;
    notes?: string | null;
    lines?: Array<{ poLineId: number; receiveQty?: string | number; unitCost?: string | number }>;
  }) {
    const d = await requestJson<any>('/api/goods-receipts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async releaseDraftPurchaseOrder(poId: number, note?: string) {
    const d = await requestJson<{ purchaseOrder: any }>(`/api/purchase-orders/${poId}/release`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    });
    emitAccountingUpdated();
    return d.purchaseOrder;
  },
  async getReplenishmentPlan(params: { horizonDays?: number; includeHealthy?: boolean } = {}): Promise<ApiReplenishmentPlan> {
    const d = await requestJson<{ plan: ApiReplenishmentPlan }>(
      `/api/procurement/replenishment/plan${buildQuery({
        horizonDays: params.horizonDays,
        includeHealthy: params.includeHealthy ? 'true' : undefined,
      })}`
    );
    return d.plan;
  },
  async executeReplenishment(payload: {
    outputMode?: 'requisition' | 'draft_po';
    triggerMode?: 'manual' | 'scheduled' | 'job_demand';
    requestApproval?: boolean;
    horizonDays?: number;
    forceDuplicate?: boolean;
    notes?: string | null;
    items?: Array<{
      itemId: number;
      vendorId?: number | null;
      purchaseQty?: string | number | null;
      unitCost?: string | number | null;
    }>;
  }) {
    const d = await requestJson<any>('/api/procurement/replenishment/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async approveReplenishmentRun(id: number, payload: { note?: string; convertToPo?: boolean } = {}) {
    const d = await requestJson<any>(`/api/procurement/replenishment/runs/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async rejectReplenishmentRun(id: number, reason?: string) {
    const d = await requestJson<any>(`/api/procurement/replenishment/runs/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    emitAccountingUpdated();
    return d;
  },
  async updateItemReplenishmentPolicy(
    itemId: number,
    payload: {
      leadTimeDays?: number | null;
      preferredVendorId?: number | null;
      safetyStockDays?: number | null;
      targetCoverDays?: number | null;
      minOrderQty?: string | number | null;
      reorderPoint?: string | number | null;
      autoReplenishEnabled?: boolean;
    }
  ) {
    const d = await requestJson<any>(`/api/procurement/replenishment/items/${itemId}/policy`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },

  // Estimate approval workflow
  async approveEstimate(id: number) {
    const d = await requestJson<{ estimate: any }>(`/api/estimates/${id}/approve`, {
      method: 'POST',
      body: '{}',
    });
    emitAccountingUpdated();
    return d.estimate;
  },
  async rejectEstimate(id: number, reason?: string) {
    const d = await requestJson<{ estimate: any }>(`/api/estimates/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    emitAccountingUpdated();
    return d.estimate;
  },

  // Module 4: Production / Machine Ops & Finite-Capacity Planning
  async assignJobMachine(jobId: number, payload: { machineId: number; notes?: string | null }) {
    const d = await requestJson<any>(`/api/production/jobs/${jobId}/assign-machine`, { method: 'POST', body: JSON.stringify(payload) });
    emitAccountingUpdated(); return d.assignment;
  },
  async moveJobStage(jobId: number, payload: { toStatus: string; reason?: string | null }) {
    const d = await requestJson<any>(`/api/production/jobs/${jobId}/move-stage`, { method: 'POST', body: JSON.stringify(payload) });
    emitAccountingUpdated(); return d.job;
  },
  async logMachineDowntime(machineId: number, payload: any) {
    const d = await requestJson<any>(`/api/production/machines/${machineId}/downtime`, { method: 'POST', body: JSON.stringify(payload) });
    emitAccountingUpdated(); return d.downtime;
  },
  async listMachineDowntime(machineId: number) {
    const d = await requestJson<any>(`/api/production/machines/${machineId}/downtime`);
    return d.events || [];
  },
  async getProductionPlanningOverview(params: { horizonDays?: number; anchorAt?: string } = {}) {
    return requestJson<any>(`/api/production/planning/overview${buildQuery(params)}`);
  },
  async upsertMachineShifts(
    machineId: number,
    shifts: Array<{
      dayOfWeek: number;
      shiftName?: string;
      isWorkingDay: boolean;
      startMinute: number;
      endMinute: number;
      efficiencyPct?: number;
    }>
  ) {
    return requestJson<any>(`/api/production/machines/${machineId}/shifts`, {
      method: 'PUT',
      body: JSON.stringify({ shifts }),
    });
  },
  async addMachineCalendarException(
    machineId: number | null,
    payload: {
      exceptionType: 'maintenance' | 'holiday' | 'blackout' | 'overtime_shift';
      title: string;
      startAt: string;
      endAt: string;
      notes?: string | null;
    }
  ) {
    const targetId = machineId == null ? 0 : machineId;
    const d = await requestJson<any>(`/api/production/machines/${targetId}/calendar-exceptions`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return d.exception;
  },
  async deleteMachineCalendarException(exceptionId: number) {
    return requestJson<any>(`/api/production/calendar-exceptions/${exceptionId}`, { method: 'DELETE' });
  },
  async runProductionAutoSchedule(payload: {
    startAt?: string;
    horizonDays?: number;
    respectLocked?: boolean;
    jobIds?: number[];
    dryRun?: boolean;
  } = {}) {
    const d = await requestJson<any>('/api/production/planning/auto-schedule', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async scheduleProductionJob(payload: {
    jobId: number;
    machineId: number;
    scheduledStart?: string;
    scheduledEnd?: string | null;
    setupMinutes?: number;
    dueDate?: string | null;
    priorityLevel?: 'urgent' | 'high' | 'normal' | 'low';
    isLocked?: boolean;
    notes?: string | null;
    allowConflicts?: boolean;
  }) {
    const d = await requestJson<any>('/api/production/planning/schedule-job', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d;
  },
  async deleteProductionScheduleSlot(slotId: number) {
    const d = await requestJson<any>(`/api/production/planning/slots/${slotId}`, { method: 'DELETE' });
    emitAccountingUpdated();
    return d;
  },
  async updateJobPlanningMetadata(
    jobId: number,
    payload: {
      dueDate?: string | null;
      priorityLevel?: 'urgent' | 'high' | 'normal' | 'low';
      setupMinutes?: number;
      scheduleLocked?: boolean;
    }
  ) {
    const d = await requestJson<any>(`/api/production/jobs/${jobId}/planning`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.planning;
  },

  // Module 5: Expense Claims
  async createExpenseClaim(payload: {
    claimantName?: string;
    claimDate?: string;
    category?: string;
    description?: string;
    amount: number;
    expenseAccountId?: number;
    notes?: string;
  }) {
    const d = await requestJson<any>('/api/expenses/claims', { method: 'POST', body: JSON.stringify(payload) });
    emitAccountingUpdated();
    return d.claim;
  },
  async submitExpenseClaim(id: number) {
    const d = await requestJson<any>(`/api/expenses/claims/${id}/submit`, { method: 'POST' });
    emitAccountingUpdated();
    return d.claim;
  },
  async approveExpenseClaim(id: number, payload: { expenseAccountId?: number } = {}) {
    const d = await requestJson<any>(`/api/expenses/claims/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.claim;
  },
  async rejectExpenseClaim(id: number, reason?: string) {
    const d = await requestJson<any>(`/api/expenses/claims/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    emitAccountingUpdated();
    return d.claim;
  },
  async reimburseExpenseClaim(
    id: number,
    payload: {
      bankAccountId: number;
      expenseAccountId?: number;
      paymentDate?: string;
      method?: string;
      reference?: string;
      idempotencyKey?: string;
    }
  ) {
    const d = await requestJson<any>(`/api/expenses/claims/${id}/reimburse`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.claim;
  },
  async listExpenseClaims(status?: string) {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    const d = await requestJson<any>(`/api/expenses/claims${qs}`);
    return d.claims || [];
  },

  // Module 6: Banking controls
  async listBankReconRules() { const d = await requestJson<any>('/api/banking/recon-rules'); return d.rules || []; },
  async upsertBankReconRule(payload: any) { const d = await requestJson<any>('/api/banking/recon-rules', { method: 'POST', body: JSON.stringify(payload) }); emitAccountingUpdated(); return d.rule; },
  async exportBankReconRules() { return requestJson<any>('/api/banking/recon-rules/export'); },
  async importBankReconRules(rules: any[]) { const d = await requestJson<any>('/api/banking/recon-rules/import', { method: 'POST', body: JSON.stringify({ rules }) }); emitAccountingUpdated(); return d; },
  async getBankGlDrilldown(accountId: number) { const d = await requestJson<any>(`/api/banking/accounts/${accountId}/gl-drilldown`); return d.rows || []; },

  // Module 7: Tax controls
  async listTaxFilingPeriods() { const d = await requestJson<any>('/api/tax/filing-periods'); return d.periods || []; },
  async upsertTaxFilingPeriod(payload: any) { const d = await requestJson<any>('/api/tax/filing-periods', { method: 'POST', body: JSON.stringify(payload) }); emitAccountingUpdated(); return d.period; },
  async fileTaxFilingPeriod(id: number, reference?: string) { const d = await requestJson<any>(`/api/tax/filing-periods/${id}/file`, { method: 'POST', body: JSON.stringify({ reference }) }); emitAccountingUpdated(); return d.period; },
  async listTaxAccountMappings() { const d = await requestJson<any>('/api/tax/account-mappings'); return d.mappings || []; },
  async upsertTaxAccountMapping(payload: any) { const d = await requestJson<any>('/api/tax/account-mappings', { method: 'POST', body: JSON.stringify(payload) }); emitAccountingUpdated(); return d.mapping; },

  // Module 8: Reporting controls
  async listReportExportSnapshots(reportKey?: string) { const qs = reportKey ? `?reportKey=${encodeURIComponent(reportKey)}` : ''; const d = await requestJson<any>(`/api/reports/export-snapshots${qs}`); return d.snapshots || []; },
  async createReportExportSnapshot(payload: any) { const d = await requestJson<any>('/api/reports/export-snapshots', { method: 'POST', body: JSON.stringify(payload) }); emitAccountingUpdated(); return d.snapshot; },

  // Module 9: Document control
  async listDocumentVersions(entityType: string, entityId: number) { const d = await requestJson<any>(`/api/documents/${encodeURIComponent(entityType)}/${entityId}/versions`); return d.documents || []; },
  async approveDocument(id: number, approved: boolean, reason?: string | null) { const d = await requestJson<any>(`/api/documents/${id}/approve`, { method: 'POST', body: JSON.stringify({ approved, reason }) }); emitAccountingUpdated(); return d.document; },
  async setDocumentRetention(id: number, retentionUntil: string | null) { const d = await requestJson<any>(`/api/documents/${id}/retention`, { method: 'POST', body: JSON.stringify({ retentionUntil }) }); emitAccountingUpdated(); return d.document; },

  // Module 10: Accounting controls
  async listAccountingControlEvents(limit = 100) { const d = await requestJson<any>(`/api/accounting/control-events?limit=${limit}`); return d.events || []; },
  async logAccountingControlEvent(payload: any) { const d = await requestJson<any>('/api/accounting/control-events', { method: 'POST', body: JSON.stringify(payload) }); emitAccountingUpdated(); return d.event; },
  async setJournalApprovalStatus(id: number, status: 'approved' | 'rejected', reason?: string | null) { const d = await requestJson<any>(`/api/accounting/journals/${id}/approval`, { method: 'POST', body: JSON.stringify({ status, reason }) }); emitAccountingUpdated(); return d.journal; },

  // Stage 3: Departmental Customer Accounts & School Consolidation
  async listDepartments(customerId: number): Promise<ApiDepartment[]> {
    const d = await requestJson<{ departments: ApiDepartment[] }>(`/api/customers/${customerId}/departments`);
    return d.departments || [];
  },
  async createDepartment(
    customerId: number,
    payload: { name: string; departmentCode: string; email?: string; phone?: string; creditLimit?: string | number | null; currencyCode?: string }
  ): Promise<ApiDepartment> {
    const d = await requestJson<{ department: ApiDepartment }>(`/api/customers/${customerId}/departments`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitAccountingUpdated();
    return d.department;
  },
  async getSchoolConsolidated(customerId: number, asOfDate?: string): Promise<ApiSchoolConsolidated> {
    const qs = asOfDate ? `?asOfDate=${encodeURIComponent(asOfDate)}` : '';
    const d = await requestJson<{ consolidated: ApiSchoolConsolidated }>(`/api/customers/${customerId}/consolidated${qs}`);
    return d.consolidated;
  },
  async getSchoolConsolidatedStatement(customerId: number, periodStart: string, periodEnd: string) {
    const qs = buildQuery({ periodStart, periodEnd });
    const d = await requestJson<{ statement: any }>(`/api/customers/${customerId}/consolidated-statement${qs}`);
    return d.statement;
  },
};
