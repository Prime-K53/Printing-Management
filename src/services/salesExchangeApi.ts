import { buildQuery, downloadBlob, requestBlob, requestJson } from './http';

export type ExchangeProductCategory = 'printed_product' | 'stationery';
export type ReturnPolicy = 'return_before_replacement' | 'replacement_before_return';
export type ExchangeReportType =
  | 'register'
  | 'details'
  | 'by-product'
  | 'reasons'
  | 'by-customer'
  | 'destructions'
  | 'inspections'
  | 'production'
  | 'deliveries'
  | 'transport-costs';

export interface ExchangeReason {
  id: number;
  code: string;
  label: string;
  description: string | null;
  appliesTo: 'all' | 'printed_product' | 'stationery';
  isSystem: boolean;
  isActive: boolean;
  sortOrder: number;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SalesExchangeSummary {
  id: number;
  exchangeNumber: string;
  customerId: number;
  customerName: string;
  invoiceId: number;
  invoiceNumber: string;
  invoiceLineId: number;
  deliveryNoteId: number;
  deliveryNumber: string;
  itemId: number;
  variantId: number | null;
  productName: string;
  productSku: string | null;
  productCategory: ExchangeProductCategory;
  originalDeliveredQty: number;
  previouslyExchangedQty: number;
  remainingEligibleQty: number;
  requestedQty: number;
  returnedQty: number;
  inspectedQty: number;
  inspectedReusableQty: number;
  inspectedDamagedQty: number;
  destroyedQty: number;
  producedQty: number;
  issuedQty: number;
  deliveredReplacementQty: number;
  originalDeliveryDate: string;
  deadlineDate: string;
  reportedDate: string;
  submittedAt: string | null;
  isLate: boolean;
  lateExceptionRequested: boolean;
  lateExceptionApproved: boolean;
  lateExceptionReason: string | null;
  lateExceptionApprovedByName: string | null;
  lateExceptionApprovedAt: string | null;
  reasonId: number;
  reasonCode: string;
  reasonLabel: string;
  problemDescription: string;
  internalNotes: string | null;
  approvalStatus: 'draft' | 'awaiting_approval' | 'approved' | 'rejected' | 'cancelled';
  approvedByName: string | null;
  approvedAt: string | null;
  rejectedByName: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  returnPolicy: ReturnPolicy | null;
  returnPolicyNote: string | null;
  isLocked: boolean;
  overallStatus: string;
  returnStatus: string;
  inspectionStatus: string;
  destructionStatus: string;
  productionStatus: string;
  replacementIssueStatus: string;
  replacementDeliveryStatus: string;
  internalTransportCostTotal: number;
  closedAt: string | null;
  closedByName: string | null;
  closureNotes: string | null;
  cancelledAt: string | null;
  cancelledByName: string | null;
  cancellationReason: string | null;
  createdBy: number | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SalesExchangeDetail {
  exchange: SalesExchangeSummary;
  invoice: {
    id: number;
    invoiceNumber: string;
    invoiceDate: string;
    status: string;
    total: number;
    balanceDue: number;
  };
  delivery: {
    id: number;
    deliveryNumber: string;
    dispatchDate: string;
    deliveredAt: string | null;
    status: string;
    recipientName: string | null;
  };
  currentStockOnHand: number | null;
  closureBlockers: string[];
  attachments: Array<{
    id: number;
    stage: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    dataUrl: string | null;
    caption: string | null;
    uploadedByName: string | null;
    createdAt: string;
  }>;
  returns: Array<{
    id: number;
    receivedQty: number;
    receivedDate: string;
    collectionMode: string;
    receivedByName: string | null;
    conditionNotes: string | null;
    createdAt: string;
  }>;
  inspections: Array<{
    id: number;
    inspectedQty: number;
    reusableQty: number;
    damagedQty: number;
    outcome: string;
    inspectionDate: string;
    inspectedByName: string | null;
    reusableMovementId: number | null;
    notes: string | null;
    createdAt: string;
  }>;
  destructions: Array<{
    id: number;
    destroyedQty: number;
    reason: string;
    destructionMethod: string;
    destructionDate: string;
    responsibleName: string;
    confirmed: boolean;
    notes: string | null;
    createdAt: string;
  }>;
  productionRun: {
    id: number;
    productionRef: string;
    quantity: number;
    printingJobId: number | null;
    status: string;
    startedAt: string | null;
    startedByName: string | null;
    completedAt: string | null;
    completedByName: string | null;
    notes: string | null;
  } | null;
  stockIssues: Array<{
    id: number;
    issuedQty: number;
    issueDate: string;
    stockMovementId: number | null;
    issuedByName: string | null;
    notes: string | null;
    createdAt: string;
  }>;
  deliveries: Array<{
    id: number;
    deliveryNoteId: number | null;
    deliveredQty: number;
    deliveredDate: string;
    deliveredAt: string;
    driverName: string | null;
    vehicleReg: string | null;
    recipientName: string;
    deliveryRef: string | null;
    notes: string | null;
    recordedByName: string | null;
    createdAt: string;
  }>;
  transportCosts: Array<{
    id: number;
    costType: string;
    amount: number;
    expenseDate: string;
    transporterName: string | null;
    referenceNumber: string | null;
    description: string;
    linkedTransportExpenseId: number | null;
    linkedExpenseClaimId: number | null;
    paidByCompany: boolean;
    createdByName: string | null;
    createdAt: string;
  }>;
  auditLog: Array<{
    id: number;
    action: string;
    actorUsername: string | null;
    notes: string | null;
    beforeJson: unknown;
    afterJson: unknown;
    createdAt: string;
  }>;
}

export interface ExchangeDashboardCounts {
  total: number;
  draft: number;
  awaitingApproval: number;
  approved: number;
  rejected: number;
  awaitingReturn: number;
  awaitingInspection: number;
  awaitingDestruction: number;
  awaitingProduction: number;
  inProduction: number;
  replacementReady: number;
  awaitingReplacementDelivery: number;
  partiallyCompleted: number;
  completed: number;
  closed: number;
  cancelled: number;
  lateRequests: number;
  totalInternalTransportCost: number;
}

export interface ExchangeLookupResponse {
  customers: Array<{ id: number; name: string; companyName: string; customerType: string }>;
  invoices: Array<{ id: number; invoiceNumber: string; invoiceDate: string; status: string; total: number; balanceDue: number }>;
  deliveries: Array<{
    id: number;
    deliveryNumber: string;
    dispatchDate: string;
    deliveredAt: string | null;
    originalDeliveryDate: string;
    deadlineDate: string;
    isWithinDeadline: boolean;
    status: string;
    recipientName: string | null;
    linkedDirectly: boolean;
  }>;
  lines: Array<{
    invoiceLineId: number;
    itemId: number;
    variantId: number | null;
    productName: string;
    productSku: string | null;
    description: string;
    productCategory: ExchangeProductCategory;
    currentStockOnHand: number | null;
    originalDeliveredQty: number;
    previouslyExchangedQty: number;
    activeReservedQty: number;
    remainingEligibleQty: number;
    originalDeliveryDate: string;
    deadlineDate: string;
    isWithinDeadline: boolean;
  }>;
}

export interface ExchangeReportResponse {
  reportType: ExchangeReportType;
  title: string;
  columns: Array<{ key: string; label: string }>;
  rows: Array<Record<string, unknown>>;
  totals?: Record<string, number>;
}

export const salesExchangeApi = {
  getDashboard(): Promise<ExchangeDashboardCounts> {
    return requestJson('/api/sales-exchanges/dashboard');
  },
  getLookup(params: { customerId?: number; invoiceId?: number; deliveryNoteId?: number }): Promise<ExchangeLookupResponse> {
    return requestJson(`/api/sales-exchanges/lookup${buildQuery(params)}`);
  },
  listReasons(includeInactive = false): Promise<{ reasons: ExchangeReason[] }> {
    return requestJson(`/api/sales-exchanges/reasons${buildQuery({ includeInactive })}`);
  },
  createReason(payload: { label: string; description?: string; appliesTo?: string; sortOrder?: number }): Promise<{ reason: ExchangeReason }> {
    return requestJson('/api/sales-exchanges/reasons', { method: 'POST', body: JSON.stringify(payload) });
  },
  updateReason(id: number, payload: { label?: string; description?: string; appliesTo?: string; isActive?: boolean; sortOrder?: number }): Promise<{ reason: ExchangeReason }> {
    return requestJson(`/api/sales-exchanges/reasons/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
  },
  list(params: {
    search?: string;
    status?: string;
    approvalStatus?: string;
    productCategory?: string;
    customerId?: number;
    isLate?: boolean;
    startDate?: string;
    endDate?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{ exchanges: SalesExchangeSummary[]; total: number }> {
    return requestJson(`/api/sales-exchanges${buildQuery(params)}`);
  },
  getById(id: number): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}`);
  },
  create(payload: Record<string, unknown>): Promise<SalesExchangeDetail> {
    return requestJson('/api/sales-exchanges', { method: 'POST', body: JSON.stringify(payload) });
  },
  updatePending(id: number, payload: Record<string, unknown>): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  submit(id: number): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/submit`, { method: 'POST' });
  },
  authorizeLate(id: number, reason: string): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/authorize-late`, { method: 'POST', body: JSON.stringify({ reason }) });
  },
  approve(id: number, payload: {
    returnPolicy: ReturnPolicy;
    returnPolicyNote: string;
    authorizeLateException?: boolean;
    lateExceptionReason?: string;
  }): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/approve`, { method: 'POST', body: JSON.stringify(payload) });
  },
  reject(id: number, reason: string): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/reject`, { method: 'POST', body: JSON.stringify({ reason }) });
  },
  recordReturn(id: number, payload: { receivedQty: number; receivedDate?: string; collectionMode?: string; conditionNotes?: string }): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/returns`, { method: 'POST', body: JSON.stringify(payload) });
  },
  recordInspection(id: number, payload: { reusableQty: number; damagedQty: number; inspectionDate?: string; notes?: string }): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/inspections`, { method: 'POST', body: JSON.stringify(payload) });
  },
  recordDestruction(id: number, payload: {
    destroyedQty: number;
    reason: string;
    destructionMethod?: string;
    destructionDate?: string;
    responsibleName?: string;
    confirmed: boolean;
    notes?: string;
    attachments?: Array<{ fileName: string; mimeType: string; sizeBytes?: number; dataUrl?: string | null; caption?: string | null }>;
  }): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/destructions`, { method: 'POST', body: JSON.stringify(payload) });
  },
  startProduction(id: number, payload: { notes?: string } = {}): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/production/start`, { method: 'POST', body: JSON.stringify(payload) });
  },
  completeProduction(id: number, payload: { notes?: string } = {}): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/production/complete`, { method: 'POST', body: JSON.stringify(payload) });
  },
  issueStock(id: number, payload: { issuedQty: number; issueDate?: string; notes?: string }): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/issue-stock`, { method: 'POST', body: JSON.stringify(payload) });
  },
  recordDelivery(id: number, payload: {
    deliveredQty: number;
    deliveredDate?: string;
    recipientName: string;
    driverName?: string;
    vehicleReg?: string;
    deliveryRef?: string;
    notes?: string;
  }): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/deliveries`, { method: 'POST', body: JSON.stringify(payload) });
  },
  addTransportCost(id: number, payload: {
    costType: string;
    amount: number;
    expenseDate?: string;
    transporterName?: string;
    referenceNumber?: string;
    description: string;
  }): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/transport-costs`, { method: 'POST', body: JSON.stringify(payload) });
  },
  addAttachment(id: number, payload: { stage: string; fileName: string; mimeType: string; sizeBytes?: number; dataUrl?: string; caption?: string }): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/attachments`, { method: 'POST', body: JSON.stringify(payload) });
  },
  close(id: number, closureNotes?: string): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/close`, { method: 'POST', body: JSON.stringify({ closureNotes }) });
  },
  cancel(id: number, reason: string): Promise<SalesExchangeDetail> {
    return requestJson(`/api/sales-exchanges/${id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) });
  },
  getReport(reportType: ExchangeReportType, params: { startDate?: string; endDate?: string } = {}): Promise<ExchangeReportResponse> {
    return requestJson(`/api/sales-exchanges/reports/${reportType}${buildQuery(params)}`);
  },
  async exportReportCsv(reportType: ExchangeReportType, params: { startDate?: string; endDate?: string } = {}): Promise<void> {
    const blob = await requestBlob(`/api/sales-exchanges/reports/${reportType}/export/csv${buildQuery(params)}`);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadBlob(blob, `sales-exchange-${reportType}-${stamp}.csv`);
  },
};
