import { buildQuery, requestJson } from './http';

export type AdvanceSourceType = 'quote' | 'sales_order' | 'printing_contract' | 'unallocated';
export type AdvanceDestType = 'quote' | 'sales_order';
export type AdvanceAllocationDestinationType = 'invoice' | 'printing_contract';

export type AdvanceReportType =
  | 'register'
  | 'available'
  | 'partially_allocated'
  | 'fully_allocated'
  | 'allocation_history'
  | 'refunds'
  | 'liability_summary'
  | 'ageing'
  | 'customer_balances'
  | 'invoice_reconciliation';

export interface AdvanceOverview {
  totalAdvancesReceived: number;
  totalAdvancesReceived4: string;
  totalAllocated: number;
  totalAllocated4: string;
  totalRefunded: number;
  totalRefunded4: string;
  totalUnallocated: number;
  totalUnallocated4: string;
  unallocatedCount?: number;
  partiallyAllocatedCount?: number;
  partiallyAllocatedAmount?: number;
  partiallyAllocatedAmount4?: string;
  fullyAllocatedCount?: number;
  fullyAllocatedAmount?: number;
  fullyAllocatedAmount4?: string;
  outstandingLiability?: number;
  outstandingLiability4?: string;
  liabilityAccountCode?: string;
  liabilityAccountName?: string;
  activeReceiptCount: number;
  pendingTransferApprovals: number;
  pendingTransferAmount: number;
  pendingRefundApprovals: number;
  pendingRefundAmount: number;
  outstandingRefundDisbursements: number;
  outstandingRefundDisbursementAmount: number;
}

export interface AdvanceRecord {
  id: number;
  advanceNumber: string;
  customerId: number;
  customerName: string;
  customerAccountRole: string;
  departmentCode: string | null;
  departmentCustomerId: number;
  parentSchoolCustomerId: number | null;
  parentSchoolName: string | null;
  receivingBranchId: number | null;
  receivingBranchName: string | null;
  receivingBranchCode: string | null;
  sourceType: AdvanceSourceType;
  sourceId: number | null;
  sourceNumber: string | null;
  paymentDate: string;
  paymentMethod: string;
  referenceNumber: string | null;
  depositToAccountId: number;
  depositToAccountName: string;
  liabilityAccountId: number;
  originalLiabilityAccountId: number;
  reclassifiedToAccountId: number | null;
  reclassificationJournalTxnId: number | null;
  liabilityAccountCode: string | null;
  liabilityAccountName: string;
  currencyCode: string;
  exchangeRate: string;
  amount: number;
  amount4: string;
  allocatedAmount: number;
  allocatedAmount4: string;
  refundedAmount: number;
  refundedAmount4: string;
  availableBalance: number;
  availableBalance4: string;
  reservedRefundAmount: number;
  refundableBalance: number;
  status: string;
  supportingEvidenceNote: string | null;
  supportingEvidenceUrl: string | null;
  externalPaymentReference?: string | null;
  description?: string | null;
  relatedQuoteId?: number | null;
  relatedQuoteNumber?: string | null;
  relatedSalesOrderId?: number | null;
  relatedSalesOrderNumber?: string | null;
  relatedContractId?: number | null;
  relatedContractNumber?: string | null;
  relatedPrintingJobId?: number | null;
  relatedPrintingJobNumber?: string | null;
  relatedInvoiceId?: number | null;
  relatedInvoiceNumber?: string | null;
  memo: string | null;
  journalTxnId: number | null;
  bankTxnId: number | null;
  createdByUserId: number;
  createdByUsername: string | null;
  reversedAt: string | null;
  reversedByUsername: string | null;
  reversalReason: string | null;
  reversalJournalTxnId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdvanceBucketDto {
  docType: AdvanceSourceType;
  docId: number | null;
  docNumber: string | null;
  received: number;
  allocated: number;
  transferredOut: number;
  transferredIn: number;
  pendingTransferOut: number;
  available: number;
}

export interface AdvanceAllocationRecord {
  id: number;
  advanceId: number;
  advanceNumber?: string;
  customerId?: number;
  customerName?: string;
  destinationType?: AdvanceAllocationDestinationType;
  invoiceId: number | null;
  invoiceNumber: string;
  invoiceStatus: string;
  invoiceBalanceDue: number;
  printingContractId?: number | null;
  contractNumber?: string | null;
  contractStatus?: string | null;
  contractRemainingBalance?: number | null;
  entryType: 'allocation' | 'reversal';
  reversesAllocationId: number | null;
  reversedByAllocationId?: number | null;
  isReversed?: boolean;
  amount: number;
  sourceDocType: AdvanceSourceType;
  sourceDocId: number | null;
  journalTxnId: number | null;
  journalEntryNumber?: string | null;
  reason: string | null;
  createdByUsername: string | null;
  createdAt: string;
}

export interface AdvanceTransferRecord {
  id: number;
  transferNumber: string;
  advanceId: number;
  advanceNumber: string | null;
  customerId: number;
  customerName: string | null;
  departmentCustomerId: number;
  sourceDocType: AdvanceSourceType;
  sourceDocId: number | null;
  sourceDocNumber: string | null;
  destDocType: AdvanceDestType;
  destDocId: number;
  destDocNumber: string | null;
  amount: number;
  amount4: string;
  reason: string;
  status: 'pending_approval' | 'approved' | 'rejected' | 'cancelled';
  requestedByUserId: number;
  requestedByUsername: string | null;
  requestedAt: string;
  approvedByUserId: number | null;
  approvedByUsername: string | null;
  approvedAt: string | null;
  decisionNote: string | null;
  postedAt: string | null;
  postingRef: string | null;
}

export interface AdvanceRefundRecord {
  id: number;
  refundNumber: string;
  advanceId: number;
  advanceNumber: string | null;
  customerId: number;
  customerName: string | null;
  departmentCustomerId: number;
  amount: number;
  amount4: string;
  reason: string;
  status: 'pending_approval' | 'approved' | 'rejected' | 'disbursed' | 'cancelled';
  requestedByUserId: number;
  requestedByUsername: string | null;
  requestedAt: string;
  approvedByUserId: number | null;
  approvedByUsername: string | null;
  approvedAt: string | null;
  decisionNote: string | null;
  disbursedByUserId: number | null;
  disbursedByUsername: string | null;
  disbursedAt: string | null;
  disbursementDate: string | null;
  paymentMethod: string | null;
  payoutAccountId: number | null;
  payoutAccountName: string | null;
  referenceNumber: string | null;
  supportingEvidenceNote: string | null;
  supportingEvidenceUrl: string | null;
  journalTxnId: number | null;
  bankTxnId: number | null;
  reconciliationStatus: string;
}

export interface AdvanceJournalEntryDto {
  id: number;
  entryNumber: string;
  txnDate: string;
  description: string;
  reference: string | null;
  sourceType: string;
  isReversal: boolean;
  lines: Array<{
    id: number;
    accountId: number;
    accountCode: string | null;
    accountName: string;
    debit: number;
    credit: number;
    description: string | null;
  }>;
}

export interface AdvanceAuditEventDto {
  id: number;
  advanceId: number;
  customerId: number;
  eventType: string;
  amount: number;
  previousAvailableBalance: number | null;
  resultingAvailableBalance: number | null;
  relatedDocType: string | null;
  relatedDocId: number | null;
  relatedDocNumber: string | null;
  journalTxnId: number | null;
  journalEntryNumber: string | null;
  actorUserId: number | null;
  actorUsername: string | null;
  reason: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface AdvanceAttachmentDto {
  id: string;
  label: string;
  source: 'receipt' | 'refund';
  url: string | null;
  note: string | null;
  createdAt: string;
}

export interface AdvanceDetailResponse {
  advance: AdvanceRecord;
  buckets: AdvanceBucketDto[];
  allocations: AdvanceAllocationRecord[];
  transfers: AdvanceTransferRecord[];
  refunds: AdvanceRefundRecord[];
  journalEntries?: AdvanceJournalEntryDto[];
  auditEvents?: AdvanceAuditEventDto[];
  attachments?: AdvanceAttachmentDto[];
}

export interface CustomerAdvanceSummaryResponse {
  customerId: number;
  summary: {
    activeCount: number;
    totalReceived: number;
    totalAllocated: number;
    totalRefunded: number;
    availableBalance: number;
    reservedForPendingRefunds: number;
    ordinaryUnappliedPaymentsCount: number;
    ordinaryUnappliedPaymentsTotal: number;
  };
  advances: AdvanceRecord[];
  allocations: AdvanceAllocationRecord[];
}

export interface AdvanceReportResponse {
  reportType: AdvanceReportType;
  title: string;
  asOfDate: string;
  filters: Record<string, unknown>;
  rows: any[];
  summary: Record<string, number>;
  reconciliation: AdvanceReconciliationResponse | null;
}

export interface AdvanceSuggestion {
  advanceId: number;
  advanceNumber: string;
  paymentDate: string;
  sourceDocType: AdvanceSourceType;
  sourceDocId: number | null;
  sourceDocNumber: string | null;
  availableBalance: number;
  suggestedAmount: number;
  matchPriority: string;
}

export interface AdvanceSuggestionsResponse {
  invoiceId: number;
  invoiceNumber: string;
  balanceDue: number;
  suggestions: AdvanceSuggestion[];
}

export interface AdvanceReconciliationResponse {
  liabilityAccount: { id: number; code: string | null; name: string };
  subledger: {
    activeReceipts: number;
    reversedReceipts: number;
    grossAllocations: number;
    allocationReversals: number;
    netAllocations: number;
    invoiceAllocations?: number;
    contractGrossAllocations?: number;
    contractAllocationReversals?: number;
    contractNetAllocations?: number;
    approvedTransfersCount: number;
    approvedTransfersTotal: number;
    disbursedRefunds: number;
    approvedUndisbursedRefunds: number;
    pendingRefundRequests: number;
    netSubledgerLiability: number;
    netSubledgerLiability4: string;
  };
  generalLedger: {
    totalAccountBalance: number;
    totalAccountBalance4: string;
    customerAdvanceModuleBalance: number;
    customerAdvanceModuleBalance4: string;
    unreclassifiedLegacyBalance: number;
    unreclassifiedLegacyBalance4: string;
    otherLiabilityActivity: number;
    contractLiabilityBalance2300?: number;
    customerWalletBalance2310?: number;
  };
  discrepancies?: {
    missingAllocationJournalCount: number;
    missingAllocationJournals?: Array<{ allocationId: number; advanceNumber: string; destinationType: string; amount: number }>;
    overAllocatedAdvancesCount: number;
    contractReclassParityOk: boolean;
  };
  variance: number;
  variance4: string;
  isReconciled: boolean;
  allocationParityOk: boolean;
}

export interface AdvanceOptionsResponse {
  customers: Array<{
    id: number;
    name: string;
    accountRole: string;
    departmentCode: string | null;
    parentSchoolCustomerId: number | null;
  }>;
  branches: Array<{
    id: number;
    customerId: number;
    branchName: string;
    branchCode: string | null;
  }>;
  eligibleQuotes: Array<{
    id: number;
    quoteNumber: string;
    customerId: number;
    customerName: string;
    branchId: number | null;
    status: string;
    total: number;
  }>;
  eligibleSalesOrders: Array<{
    id: number;
    salesOrderNumber: string;
    customerId: number;
    customerName: string;
    branchId: number | null;
    status: string;
    total: number;
  }>;
  eligibleContracts?: Array<{
    id: number;
    contractNumber: string;
    customerId: number;
    customerName: string;
    branchId: number | null;
    status: string;
    fundingSource: string;
    totalPrepaidAmount: number;
  }>;
  openInvoices: Array<{
    id: number;
    invoiceNumber: string;
    customerId: number;
    customerName: string;
    branchId: number | null;
    status: string;
    total: number;
    balanceDue: number;
  }>;
  financialAccounts: Array<{
    id: number;
    code: string;
    name: string;
    accountType: string;
    bankKind: string;
  }>;
}

function makeIdempotencyKey(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

export const customerAdvancesApi = {
  getOverview(params: { customerId?: number; branchId?: number } = {}): Promise<AdvanceOverview> {
    return requestJson(`/api/customer-advances/overview${buildQuery(params)}`);
  },

  getOptions(customerId?: number): Promise<AdvanceOptionsResponse> {
    return requestJson(`/api/customer-advances/options${buildQuery({ customerId })}`);
  },

  listAdvances(params: {
    customerId?: number;
    branchId?: number;
    status?: string;
    sourceType?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    paymentMethod?: string;
    depositToAccountId?: number;
    allocationStatus?: string;
  } = {}): Promise<{ advances: AdvanceRecord[] }> {
    return requestJson(`/api/customer-advances${buildQuery(params)}`);
  },

  getAdvanceDetails(id: number): Promise<AdvanceDetailResponse> {
    return requestJson(`/api/customer-advances/${id}`);
  },

  getAdvanceAudit(id: number): Promise<{ events: AdvanceAuditEventDto[] }> {
    return requestJson(`/api/customer-advances/${id}/audit`);
  },

  getCustomerSummary(customerId: number): Promise<CustomerAdvanceSummaryResponse> {
    return requestJson(`/api/customer-advances/customer/${customerId}/summary`);
  },

  getReport(
    reportType: AdvanceReportType,
    params: {
      startDate?: string;
      endDate?: string;
      customerId?: number;
      status?: string;
      paymentMethod?: string;
      depositToAccountId?: number;
      allocationStatus?: string;
    } = {}
  ): Promise<AdvanceReportResponse> {
    return requestJson(`/api/customer-advances/reports/${reportType}${buildQuery(params)}`);
  },

  reverseAllocation(
    allocationId: number,
    reason: string
  ): Promise<{
    reversalId: number;
    reversedAllocationId: number;
    advanceId: number;
    advanceNumber: string;
    invoiceId: number;
    invoiceNumber: string;
    restoredAmount: number;
    availableBalance: number;
    advanceStatus: string;
    invoiceStatus: string;
    invoiceBalanceDue: number;
    reversalJournalTxnId: number;
  }> {
    return requestJson(`/api/customer-advances/allocations/${allocationId}/reverse`, {
      method: 'POST',
      headers: { 'idempotency-key': makeIdempotencyKey('adv-alloc-rev') },
      body: JSON.stringify({ reason }),
    });
  },

  reallocate(
    advanceId: number,
    payload: {
      reverseAllocationId: number;
      allocations: Array<{ invoiceId: number; amount: string | number }>;
      reason: string;
    }
  ): Promise<{ reversed: any; reallocated: any }> {
    return requestJson(`/api/customer-advances/${advanceId}/reallocate`, {
      method: 'POST',
      headers: { 'idempotency-key': makeIdempotencyKey('adv-realloc') },
      body: JSON.stringify(payload),
    });
  },

  createReceipt(payload: {
    customerId: number;
    receivingBranchId?: number | null;
    sourceType?: AdvanceSourceType;
    sourceId?: number | null;
    paymentDate: string;
    paymentMethod: string;
    referenceNumber?: string | null;
    externalPaymentReference?: string | null;
    description?: string | null;
    relatedQuoteId?: number | null;
    relatedSalesOrderId?: number | null;
    relatedContractId?: number | null;
    relatedPrintingJobId?: number | null;
    relatedInvoiceId?: number | null;
    depositToAccountId: number;
    amount: string | number;
    supportingEvidenceNote?: string | null;
    supportingEvidenceUrl?: string | null;
    memo?: string | null;
  }): Promise<{
    advance: AdvanceRecord;
    journalTxnId: number;
    bankTxnId: number;
    excessAmount: number;
  }> {
    return requestJson('/api/customer-advances', {
      method: 'POST',
      headers: { 'idempotency-key': makeIdempotencyKey('adv-rcpt') },
      body: JSON.stringify(payload),
    });
  },

  reverseReceipt(id: number, reason: string): Promise<{ advance: AdvanceRecord; reversalJournalId: number | null }> {
    return requestJson(`/api/customer-advances/${id}/reverse`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  listAllocations(params: {
    customerId?: number;
    invoiceId?: number;
    contractId?: number;
    destinationType?: AdvanceAllocationDestinationType;
    advanceId?: number;
  } = {}): Promise<{
    allocations: AdvanceAllocationRecord[];
  }> {
    return requestJson(`/api/customer-advances/allocations${buildQuery(params)}`);
  },

  getSuggestionsForInvoice(invoiceId: number): Promise<AdvanceSuggestionsResponse> {
    return requestJson(`/api/customer-advances/suggestions/${invoiceId}`);
  },

  allocate(
    advanceId: number,
    payload: {
      allocations: Array<{
        invoiceId: number;
        amount: string | number;
        sourceDocType?: AdvanceSourceType;
        sourceDocId?: number | null;
      }>;
      reason?: string | null;
    }
  ): Promise<{
    advanceId: number;
    advanceNumber: string;
    allocatedTotal: number;
    remainingAdvanceBalance: number;
    advanceStatus: string;
    allocations: Array<{
      id: number;
      invoiceId: number;
      invoiceNumber: string;
      amount: number;
      remainingInvoiceBalance: number;
      invoiceStatus: string;
      journalTxnId: number;
    }>;
  }> {
    return requestJson(`/api/customer-advances/${advanceId}/allocate`, {
      method: 'POST',
      headers: { 'idempotency-key': makeIdempotencyKey('adv-alloc') },
      body: JSON.stringify(payload),
    });
  },

  allocateToContract(
    advanceId: number,
    payload: {
      contractId: number;
      amount: string | number;
      purpose?: 'funding' | 'topup';
      sourceDocType?: AdvanceSourceType | null;
      sourceDocId?: number | null;
      reason?: string | null;
      idempotencyKey?: string | null;
    }
  ): Promise<any> {
    return requestJson(`/api/customer-advances/${advanceId}/allocate-contract`, {
      method: 'POST',
      headers: { 'idempotency-key': payload.idempotencyKey?.trim() || makeIdempotencyKey('adv-contract-alloc') },
      body: JSON.stringify(payload),
    });
  },

  listTransfers(params: { status?: string; advanceId?: number } = {}): Promise<{
    transfers: AdvanceTransferRecord[];
  }> {
    return requestJson(`/api/customer-advances/transfers${buildQuery(params)}`);
  },

  requestTransfer(payload: {
    advanceId: number;
    sourceDocType?: AdvanceSourceType;
    sourceDocId?: number | null;
    destDocType: AdvanceDestType;
    destDocId: number;
    amount: string | number;
    reason: string;
  }): Promise<{ transfer: AdvanceTransferRecord }> {
    return requestJson('/api/customer-advances/transfers', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  decideTransfer(
    id: number,
    decision: 'approve' | 'reject',
    note?: string
  ): Promise<{ transfer: AdvanceTransferRecord }> {
    return requestJson(`/api/customer-advances/transfers/${id}/${decision}`, {
      method: 'POST',
      body: JSON.stringify({ note: note || '' }),
    });
  },

  listRefunds(params: { status?: string; advanceId?: number } = {}): Promise<{
    refunds: AdvanceRefundRecord[];
  }> {
    return requestJson(`/api/customer-advances/refunds${buildQuery(params)}`);
  },

  requestRefund(payload: {
    advanceId: number;
    amount: string | number;
    reason: string;
    paymentMethod?: string | null;
    supportingEvidenceNote?: string | null;
    supportingEvidenceUrl?: string | null;
  }): Promise<{ refund: AdvanceRefundRecord }> {
    return requestJson('/api/customer-advances/refunds', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  decideRefund(
    id: number,
    decision: 'approve' | 'reject',
    note?: string
  ): Promise<{ refund: AdvanceRefundRecord }> {
    return requestJson(`/api/customer-advances/refunds/${id}/${decision}`, {
      method: 'POST',
      body: JSON.stringify({ note: note || '' }),
    });
  },

  disburseRefund(
    id: number,
    payload: {
      payoutAccountId: number;
      paymentMethod: string;
      disbursementDate: string;
      referenceNumber?: string | null;
      supportingEvidenceNote?: string | null;
      supportingEvidenceUrl?: string | null;
    }
  ): Promise<{ refund: AdvanceRefundRecord }> {
    return requestJson(`/api/customer-advances/refunds/${id}/disburse`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getReconciliation(): Promise<AdvanceReconciliationResponse> {
    return requestJson('/api/customer-advances/reconciliation');
  },
};
