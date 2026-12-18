import {
  ApiError,
  buildQuery,
  downloadBlob,
  getAuthHeaders,
  requestBlob,
  requestJson,
} from './http';

export type TransportLedgerTxnType =
  | 'sales_contribution'
  | 'transport_expense'
  | 'invoice_reversal'
  | 'credit_memo_reversal'
  | 'manual_addition'
  | 'manual_adjustment';

export type TransportReserveReportType =
  | 'fund-statement'
  | 'monthly-summary'
  | 'expense-details'
  | 'sales-contributions';

export interface TransportReserveSettingsRecord {
  companyId: number;
  reservePercentage: number;
  effectiveDate: string;
  isShortfallActive: boolean;
  lastShortfallNotifiedAt: string | null;
  lastShortfallBalance: number | null;
  updatedBy: number | null;
  updatedByUsername: string | null;
  updatedAt: string;
}

export interface TransportReserveRateHistoryRecord {
  id: number;
  previousPercentage: number | null;
  newPercentage: number;
  effectiveDate: string;
  notes: string | null;
  changedBy: number | null;
  changedByUsername: string | null;
  createdAt: string;
}

export interface TransportExpenseCategoryRecord {
  id: number;
  name: string;
  description: string | null;
  isDefault: boolean;
  isActive: boolean;
  sortOrder: number;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TransportExpenseRecord {
  id: number;
  expenseNumber: string;
  expenseDate: string;
  categoryId: number;
  categoryName: string;
  amount: number;
  description: string;
  vendorId: number | null;
  vendorName: string | null;
  transporterName: string | null;
  purchaseOrderId: number | null;
  poNumber: string | null;
  billId: number | null;
  billNumber: string | null;
  salesOrderId: number | null;
  salesOrderNumber: string | null;
  deliveryNoteId: number | null;
  deliveryNumber: string | null;
  referenceNumber: string | null;
  status: 'pending' | 'approved' | 'rejected';
  createdBy: number | null;
  createdByUsername: string | null;
  submittedAt: string;
  approvedBy: number | null;
  approvedByUsername: string | null;
  approvedAt: string | null;
  approvedWithShortfall: boolean;
  rejectedBy: number | null;
  rejectedByUsername: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  notes: string | null;
  attachmentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TransportReserveLedgerRecord {
  id: number;
  txnReference: string;
  txnDate: string;
  txnType: TransportLedgerTxnType;
  direction: 'credit' | 'debit';
  amount: number;
  signedAmount: number;
  runningBalance: number;
  description: string;
  ratePercent: number | null;
  invoiceSubtotalExclTax: number | null;
  invoiceId: number | null;
  invoiceNumber: string | null;
  customerName: string | null;
  creditMemoId: number | null;
  creditNumber: string | null;
  transportExpenseId: number | null;
  expenseNumber: string | null;
  reversedLedgerId: number | null;
  sourceType: string;
  sourceId: number | null;
  sourceReference: string | null;
  reason: string | null;
  createdBy: number | null;
  createdByUsername: string | null;
  createdAt: string;
}

export interface TransportReserveSummaryMetrics {
  totalContributions: number;
  totalReversals: number;
  netContributions: number;
  totalManualAdditions: number;
  totalManualCreditAdjustments: number;
  totalManualDebitAdjustments: number;
  netManualAdjustments: number;
  totalApprovedExpenses: number;
  availableBalance: number;
  isShortfall: boolean;
  shortfallAmount: number;
  pendingApprovalCount: number;
  pendingApprovalAmount: number;
  approvedExpenseCount: number;
  rejectedExpenseCount: number;
}

export interface TransportReserveMonthlyPoint {
  month: string;
  contributions: number;
  reversals: number;
  netContributions: number;
  manualAdditions: number;
  expenses: number;
  netChange: number;
}

export interface TransportReserveCategoryBreakdown {
  categoryId: number;
  categoryName: string;
  count: number;
  totalAmount: number;
}

export interface TransportReserveDashboardResponse {
  currency: string;
  settings: TransportReserveSettingsRecord;
  summary: TransportReserveSummaryMetrics;
  monthlyTrend: TransportReserveMonthlyPoint[];
  categoryBreakdown: TransportReserveCategoryBreakdown[];
  pendingExpenses: TransportExpenseRecord[];
  recentTransactions: TransportReserveLedgerRecord[];
}

export interface TransportExpenseLinkOptions {
  vendors: Array<{ id: number; name: string }>;
  purchaseOrders: Array<{
    id: number;
    poNumber: string;
    vendorName: string | null;
    date: string;
    total: number;
  }>;
  bills: Array<{
    id: number;
    billNumber: string;
    vendorName: string | null;
    date: string;
    total: number;
  }>;
  salesOrders: Array<{
    id: number;
    salesOrderNumber: string;
    customerName: string | null;
    date: string;
  }>;
  deliveryNotes: Array<{
    id: number;
    deliveryNumber: string;
    customerName: string | null;
    date: string;
    status: string;
  }>;
}

export interface TransportExpenseAttachment {
  id: number;
  storedFileId: number;
  originalName: string;
  contentType: string;
  sizeBytes: number;
  notes: string | null;
  uploadedAt: string;
}

export interface PaginationMeta {
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface CreateTransportExpenseInput {
  expenseDate: string;
  categoryId: number;
  amount: number | string;
  description: string;
  vendorId?: number | null;
  transporterName?: string | null;
  purchaseOrderId?: number | null;
  billId?: number | null;
  salesOrderId?: number | null;
  deliveryNoteId?: number | null;
  referenceNumber?: string | null;
  notes?: string | null;
}

export interface CustomerTransportReserveSummary {
  customerId: number;
  customerName: string;
  currency: string;
  grossContributions: number;
  reversals: number;
  netAccumulatedContributions: number;
  contributingInvoiceCount: number;
  ledgerEntryCount: number;
  lastContributionDate: string | null;
}

export interface TransportReserveReconciliationRow {
  invoiceId: number;
  invoiceNumber: string;
  invoiceDate: string;
  customerId: number;
  customerName: string;
  invoiceStatus: string;
  subtotalExclTaxBase: number;
  contributionTxnRef: string | null;
  ratePercent: number | null;
  expectedContribution: number;
  postedContribution: number;
  reversedAmount: number;
  netContribution: number;
  status: 'matched' | 'reversed' | 'not_applicable_zero_rate' | 'discrepancy';
  discrepancies: string[];
}

export interface TransportReserveReconciliationResponse {
  currency: string;
  settings: TransportReserveSettingsRecord;
  ledgerIntegrity: {
    authoritativeBalance: number;
    latestRunningBalance: number;
    componentCalculatedBalance: number;
    variance: number;
    isBalanced: boolean;
  };
  expenseReconciliation: {
    approvedExpensesTotal: number;
    ledgerExpensesTotal: number;
    approvedMissingLedgerCount: number;
    variance: number;
    isBalanced: boolean;
  };
  salesSummary: {
    eligibleInvoiceCount: number;
    eligibleSubtotalExclTaxBase: number;
    contributedInvoiceCount: number;
    postedGrossContributions: number;
    postedReversals: number;
    netSalesContributions: number;
    discrepancyCount: number;
  };
  rows: TransportReserveReconciliationRow[];
  pagination: PaginationMeta;
}

export const transportReserveApi = {
  getDashboard(): Promise<TransportReserveDashboardResponse> {
    return requestJson('/api/transport-reserve/dashboard');
  },

  getSettings(): Promise<{
    settings: TransportReserveSettingsRecord;
    history: TransportReserveRateHistoryRecord[];
  }> {
    return requestJson('/api/transport-reserve/settings');
  },

  updateSettings(payload: {
    reservePercentage: number | string;
    effectiveDate?: string;
    notes?: string;
  }): Promise<{
    settings: TransportReserveSettingsRecord;
    history: TransportReserveRateHistoryRecord[];
  }> {
    return requestJson('/api/transport-reserve/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  listCategories(includeInactive = true): Promise<{ categories: TransportExpenseCategoryRecord[] }> {
    return requestJson(`/api/transport-reserve/categories${buildQuery({ includeInactive })}`);
  },

  createCategory(payload: {
    name: string;
    description?: string;
    sortOrder?: number;
  }): Promise<{ category: TransportExpenseCategoryRecord }> {
    return requestJson('/api/transport-reserve/categories', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateCategory(
    id: number,
    payload: { name?: string; description?: string | null; isActive?: boolean; sortOrder?: number }
  ): Promise<{ category: TransportExpenseCategoryRecord }> {
    return requestJson(`/api/transport-reserve/categories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  getLinkOptions(): Promise<TransportExpenseLinkOptions> {
    return requestJson('/api/transport-reserve/expenses/link-options');
  },

  listExpenses(params: {
    status?: string;
    categoryId?: number;
    vendorId?: number;
    startDate?: string;
    endDate?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{
    expenses: TransportExpenseRecord[];
    pagination: PaginationMeta;
    totals: {
      pendingAmount: number;
      approvedAmount: number;
      rejectedAmount: number;
    };
  }> {
    return requestJson(`/api/transport-reserve/expenses${buildQuery(params)}`);
  },

  getExpense(id: number): Promise<{
    expense: TransportExpenseRecord;
    attachments: any[];
  }> {
    return requestJson(`/api/transport-reserve/expenses/${id}`);
  },

  createExpense(payload: CreateTransportExpenseInput): Promise<{ expense: TransportExpenseRecord }> {
    return requestJson('/api/transport-reserve/expenses', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateExpense(
    id: number,
    payload: Partial<CreateTransportExpenseInput>
  ): Promise<{ expense: TransportExpenseRecord }> {
    return requestJson(`/api/transport-reserve/expenses/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  approveExpense(id: number): Promise<{
    expense: TransportExpenseRecord;
    ledgerEntry: TransportReserveLedgerRecord;
    availableBalance: number;
    isShortfall: boolean;
    shortfallAmount: number;
  }> {
    return requestJson(`/api/transport-reserve/expenses/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  rejectExpense(id: number, reason: string): Promise<{ expense: TransportExpenseRecord }> {
    return requestJson(`/api/transport-reserve/expenses/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  listLedger(params: {
    startDate?: string;
    endDate?: string;
    txnType?: string;
    direction?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{
    entries: TransportReserveLedgerRecord[];
    pagination: PaginationMeta;
    summary: TransportReserveSummaryMetrics;
  }> {
    return requestJson(`/api/transport-reserve/ledger${buildQuery(params)}`);
  },

  recordManualAdjustment(payload: {
    entryType: 'manual_addition' | 'manual_adjustment';
    direction?: 'credit' | 'debit';
    amount: number | string;
    txnDate?: string;
    reason: string;
    description?: string;
    sourceReference?: string;
  }): Promise<{
    entry: TransportReserveLedgerRecord;
    availableBalance: number;
    isShortfall: boolean;
    shortfallAmount: number;
  }> {
    return requestJson('/api/transport-reserve/adjustments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getReport(
    reportType: TransportReserveReportType,
    params: {
      startDate?: string;
      endDate?: string;
      search?: string;
      categoryId?: number;
      status?: string;
      txnType?: string;
      limit?: number;
      offset?: number;
    } = {}
  ): Promise<any> {
    return requestJson(`/api/transport-reserve/reports/${reportType}${buildQuery(params)}`);
  },

  async exportReportExcel(
    reportType: TransportReserveReportType,
    params: {
      startDate?: string;
      endDate?: string;
      search?: string;
      categoryId?: number;
      status?: string;
      txnType?: string;
    } = {}
  ): Promise<void> {
    const blob = await requestBlob(
      `/api/transport-reserve/reports/${reportType}/export/excel${buildQuery(params)}`
    );
    const stamp = new Date().toISOString().slice(0, 10);
    downloadBlob(blob, `transport-reserve-${reportType}-${stamp}.xlsx`);
  },

  async uploadExpenseAttachment(
    expenseId: number,
    file: File,
    notes?: string
  ): Promise<{ attachmentId: number; originalName: string }> {
    const buf = await file.arrayBuffer();
    const qs = buildQuery({
      fileName: file.name,
      contentType: file.type || 'application/octet-stream',
      entityType: 'transport_expense',
      entityId: expenseId,
      notes,
    });
    const res = await fetch(`/api/uploads${qs}`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        ...getAuthHeaders('POST'),
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: buf,
    });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(body?.error || body?.reason || `Upload failed (${res.status})`, res.status, body);
    }
    return body.attachment;
  },

  async downloadAttachment(attachmentId: number, fileName: string): Promise<void> {
    const blob = await requestBlob(`/api/attachments/${attachmentId}/preview`);
    downloadBlob(blob, fileName || `attachment-${attachmentId}`);
  },

  getCustomerSummary(customerId: number): Promise<CustomerTransportReserveSummary> {
    return requestJson(`/api/transport-reserve/customers/${customerId}/summary`);
  },

  getReconciliation(
    params: {
      startDate?: string;
      endDate?: string;
      search?: string;
      limit?: number;
      offset?: number;
    } = {}
  ): Promise<TransportReserveReconciliationResponse> {
    return requestJson(`/api/transport-reserve/reconciliation${buildQuery(params)}`);
  },
};
