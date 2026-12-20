import { downloadBlob, requestBlob, requestJson } from './http';

export type AgreementStatus =
  | 'draft'
  | 'pending_signature'
  | 'partially_signed'
  | 'executed'
  | 'expired'
  | 'terminated'
  | 'superseded';

export type SupplyArrangement =
  | 'pay_forward_sig'
  | 'deferred_credit'
  | 'institutional_credit'
  | 'cash'
  | 'any';

export type GpsPolicy = 'required' | 'optional' | 'override_allowed';
export type GpsPermissionStatus =
  | 'granted'
  | 'denied'
  | 'unavailable'
  | 'inaccurate'
  | 'not_requested';

export type SignatoryRole =
  | 'Headteacher'
  | 'Deputy Headteacher'
  | 'Director'
  | 'Proprietor'
  | 'Other';

export interface ContractSection {
  number: number;
  heading: string;
  bodyParagraphs: string[];
  bullets?: string[];
  numberedItems?: string[];
  closingParagraphs?: string[];
  legalReviewFlag?: boolean;
  legalReviewNote?: string;
}

export interface CustomerAgreementSummary {
  id: number;
  customerId: number;
  customerName: string;
  customerType: string;
  branchId: number | null;
  branchName: string | null;
  contractReference: string;
  title: string;
  templateId: number;
  templateName: string;
  versionLabel: string;
  supplyArrangement: SupplyArrangement;
  status: AgreementStatus;
  effectiveDate: string | null;
  expiryDate: string | null;
  latePaymentFeePct: number;
  legalReviewFlagged: boolean;
  customerSignedAt: string | null;
  supplierSignedAt: string | null;
  witnessSignedAt: string | null;
  executedAt: string | null;
  adminVerifiedAt: string | null;
  requireSupplierCountersign: boolean;
  requireWitness: boolean;
  requireAdminVerification: boolean;
  publicVerifyRef: string | null;
  executedAttachmentId: number | null;
  lastActivityAt: string;
  createdAt: string;
}

export interface CustomerAgreementSignatory {
  partyType: 'customer' | 'supplier' | 'witness';
  fullLegalName: string;
  positionTitle: string;
  signatoryRole: string | null;
  roleOtherDescription: string | null;
  institutionName: string | null;
  typedSignatureName: string;
  signatureDataUrl: string;
  signedAtUtc: string;
  signedAtLocal: string;
  clientDeviceTime: string | null;
  ipAddress: string | null;
  browserInfo: string | null;
  osInfo: string | null;
  gpsLatitude: number | null;
  gpsLongitude: number | null;
  gpsAccuracyM: number | null;
  gpsPermissionStatus: GpsPermissionStatus;
  otpVerifiedAt: string | null;
}

export interface CustomerAgreementDetail extends CustomerAgreementSummary {
  customerPhone: string | null;
  customerEmail: string | null;
  preamble: string;
  sections: ContractSection[];
  contentSha256: string;
  isLocked: boolean;
  estimatedValue: number | null;
  requireOtpVerification: boolean;
  gpsPolicy: GpsPolicy;
  publicDiscloseCustomerName: boolean;
  adminVerificationNote: string | null;
  executedPdfSha256: string | null;
  terminationReason: string | null;
  terminatedAt: string | null;
  amendedFromId: number | null;
  supersededById: number | null;
  publicVerifyUrl: string | null;
  signatories: CustomerAgreementSignatory[];
  signingLinks: Array<{
    id: number;
    maskedPhone: string | null;
    recipientEmail: string | null;
    dispatchChannel: string;
    expiresAt: string;
    openedAt: string | null;
    consumedAt: string | null;
    revokedAt: string | null;
    createdAt: string;
  }>;
  auditEvents: Array<{
    id: number;
    eventType: string;
    actorType: string;
    actorUserId: number | null;
    documentSha256: string | null;
    ipAddress: string | null;
    metadata: Record<string, unknown>;
    createdAt: string;
  }>;
}

export interface ContractTemplateItem {
  id: number;
  code: string;
  name: string;
  contractType: string;
  description: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  versions: Array<{
    id: number;
    versionNumber: number;
    versionLabel: string;
    title: string;
    subtitle: string | null;
    latePaymentFeePct: number;
    latePaymentLegalReviewFlag: boolean;
    latePaymentLegalReviewNote: string | null;
    interestRateAnnualPct?: number | null;
    interestMethod?: string | null;
    legalApprovalStatus?: 'approved' | 'pending_lawyer_review' | 'rejected' | 'not_required' | null;
    legalApprovedByName?: string | null;
    legalApprovedAt?: string | null;
    legalApprovalRef?: string | null;
    isDefaultTemplate?: boolean;
    deliveryWorkingDays: number;
    paymentDueDays: number;
    defectReplacementDays: number;
    terminationNoticeDays: number;
    requireSupplierCountersign: boolean;
    requireWitness: boolean;
    gpsPolicy: GpsPolicy;
    isPublished: boolean;
    createdAt: string;
  }>;
}

export type SigStatus =
  | 'not_available'
  | 'available_not_received'
  | 'received'
  | 'window_running'
  | 'window_expired'
  | 'overdue'
  | 'partially_settled'
  | 'fully_settled';

export interface SigAuthorisationItem {
  id: number;
  customerId: number;
  customerName: string;
  customerStatus?: string;
  branchId: number | null;
  branchName: string | null;
  agreementId: number;
  contractReference: string;
  agreementVersionLabel: string;
  agreementStatus: string;
  interestMethod: string;
  invoiceId: number | null;
  invoiceNumber: string | null;
  sigReference: string | null;
  authorisedAmount: number | null;
  issueDate: string | null;
  actualReceiptDate: string | null;
  paymentWindowDays: number;
  paymentDeadlineDate: string | null;
  extendedDeadlineDate: string | null;
  interestStartDate: string | null;
  verificationStatus: string;
  sigStatus: SigStatus;
  liveStatus: SigStatus;
  originalPrincipal: string;
  paymentsApplied: string;
  eligiblePrincipal: string;
  overdueDays: number;
  annualRatePct: string;
  dailyInterest: string;
  accruedInterest: string;
  postedInterest: string;
  waivedInterest: string;
  unpostedInterest: string;
  isInterestStopped: boolean;
  disputeNote: string | null;
  promiseToPayDate: string | null;
  promiseToPayNote: string | null;
  updatedAt: string;
}

export interface RecoveryEventItem {
  id: number;
  sig_authorisation_id?: number | null;
  agreement_id: number;
  contract_reference: string;
  customer_id: number;
  customer_name: string;
  branch_id?: number | null;
  branch_name?: string | null;
  stage: string;
  status: string;
  scheduled_for_date?: string;
  eligible_principal?: string | number;
  accrued_interest?: string | number;
  overdue_days?: number;
  summary?: string | null;
  message?: string | null;
  approval_request_id?: number | null;
  dispatched_at?: string | null;
  created_at: string;
}

export interface AutomationRunItem {
  id: number;
  run_source: string;
  as_of_date: string;
  status: string;
  schedules_checked?: number;
  accruals_recorded?: number;
  events_prepared?: number;
  notifications_sent?: number;
  failures_count?: number;
  error_summary?: string | null;
  started_at: string;
  completed_at?: string | null;
}

export interface RecoveryApprovalItem {
  id: number;
  action_type: string;
  entity_type: string;
  entity_id: number;
  status: string;
  reason?: string | null;
  requested_by: number;
  requested_by_username?: string | null;
  decided_by?: number | null;
  decided_by_username?: string | null;
  decision_note?: string | null;
  payload?: Record<string, unknown>;
  created_at: string;
  decided_at?: string | null;
}

export interface ContractPolicyItem {
  id: number;
  policyName: string;
  customerType: string | null;
  customerSegmentId: number | null;
  customerSegmentName: string | null;
  supplyArrangement: SupplyArrangement;
  defaultTemplateId: number | null;
  defaultTemplateName: string | null;
  requiresExecutedContract: boolean;
  requireSupplierCountersign: boolean;
  requireWitness: boolean;
  requireOtpVerification: boolean;
  requireAdminVerifyAboveAmount: number | null;
  gpsPolicy: GpsPolicy;
  signingLinkExpiryHours: number;
  publicDiscloseCustomerName: boolean;
  blockQuotes: boolean;
  blockSalesOrders: boolean;
  blockCreditInvoices: boolean;
  blockCashSales: boolean;
  isActive: boolean;
  updatedAt: string;
}

export interface ContractOverrideItem {
  id: number;
  customerId: number;
  customerName: string;
  branchId: number | null;
  actionType: string;
  documentRef: string | null;
  reason: string;
  complianceStatus: string;
  authorizedBy: number;
  authorizedByName: string | null;
  createdAt: string;
}

export interface PublicSigningSession {
  contractReference: string;
  supplierName: string;
  customerName: string;
  branchName: string | null;
  status: AgreementStatus;
  versionLabel: string;
  title: string;
  preamble: string;
  sections: ContractSection[];
  latePaymentFeePct: number;
  legalReviewFlagged: boolean;
  contentSha256: string;
  effectiveDate: string | null;
  expiryDate: string | null;
  requireOtpVerification: boolean;
  otpVerified: boolean;
  gpsPolicy: GpsPolicy;
  maskedPhone: string | null;
  expiresAt: string;
  alreadySignedByCustomer: boolean;
  allowedRoles: SignatoryRole[];
}

export const customerAgreementsApi = {
  list(params?: { customerId?: number; branchId?: number; status?: string; search?: string }) {
    const qs = new URLSearchParams();
    if (params?.customerId) qs.set('customerId', String(params.customerId));
    if (params?.branchId) qs.set('branchId', String(params.branchId));
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    if (params?.search) qs.set('search', params.search);
    const q = qs.toString();
    return requestJson<{ agreements: CustomerAgreementSummary[] }>(
      `/api/customer-contracts${q ? `?${q}` : ''}`
    );
  },

  get(id: number) {
    return requestJson<{ agreement: CustomerAgreementDetail }>(`/api/customer-contracts/${id}`);
  },

  create(payload: {
    customerId: number;
    branchId?: number | null;
    templateId?: number | null;
    templateVersionId?: number | null;
    supplyArrangement?: SupplyArrangement;
    effectiveDate?: string | null;
    expiryDate?: string | null;
    estimatedValue?: number | null;
    latePaymentFeePct?: number | null;
    requireSupplierCountersign?: boolean;
    requireWitness?: boolean;
    requireOtpVerification?: boolean;
    requireAdminVerification?: boolean;
    gpsPolicy?: GpsPolicy;
    publicDiscloseCustomerName?: boolean;
  }) {
    return requestJson<{ agreement: CustomerAgreementDetail }>('/api/customer-contracts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  sendLink(
    id: number,
    payload: {
      recipientPhone?: string | null;
      recipientEmail?: string | null;
      expiryHours?: number;
      dispatchChannel?: 'link' | 'sms' | 'whatsapp';
    }
  ) {
    return requestJson<{
      linkId: number;
      signingToken: string;
      signingUrl: string;
      expiresAt: string;
      maskedPhone: string | null;
      dispatchResult: { attempted: boolean; ok: boolean; errorCode: string | null };
    }>(`/api/customer-contracts/${id}/send-link`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  revokeLink(id: number, linkId: number) {
    return requestJson<{ ok: boolean }>(`/api/customer-contracts/${id}/links/${linkId}/revoke`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  adminVerify(id: number, note?: string) {
    return requestJson<{ agreement: CustomerAgreementDetail }>(
      `/api/customer-contracts/${id}/admin-verify`,
      { method: 'POST', body: JSON.stringify({ note: note || null }) }
    );
  },

  countersign(
    id: number,
    payload: {
      fullLegalName: string;
      positionTitle: string;
      signatureDataUrl: string;
      typedSignatureName: string;
    }
  ) {
    return requestJson<{ agreement: CustomerAgreementDetail }>(
      `/api/customer-contracts/${id}/countersign`,
      { method: 'POST', body: JSON.stringify(payload) }
    );
  },

  witnessSign(
    id: number,
    payload: {
      fullLegalName: string;
      positionTitle: string;
      signatureDataUrl: string;
      typedSignatureName: string;
    }
  ) {
    return requestJson<{ agreement: CustomerAgreementDetail }>(
      `/api/customer-contracts/${id}/witness-sign`,
      { method: 'POST', body: JSON.stringify(payload) }
    );
  },

  terminate(id: number, reason: string) {
    return requestJson<{ agreement: CustomerAgreementDetail }>(
      `/api/customer-contracts/${id}/terminate`,
      { method: 'POST', body: JSON.stringify({ reason }) }
    );
  },

  amendOrRenew(
    id: number,
    payload: {
      mode: 'amend' | 'renew';
      reason: string;
      effectiveDate?: string | null;
      expiryDate?: string | null;
      latePaymentFeePct?: number | null;
    }
  ) {
    return requestJson<{ agreement: CustomerAgreementDetail }>(
      `/api/customer-contracts/${id}/amend-or-renew`,
      { method: 'POST', body: JSON.stringify(payload) }
    );
  },

  verifyIntegrity(id: number) {
    return requestJson<{
      contractReference: string;
      status: string;
      contentIntact: boolean;
      storedContentSha256: string;
      recomputedContentSha256: string;
      pdfIntact: boolean | null;
      storedPdfSha256: string | null;
      actualPdfSha256: string | null;
      integrityStatus: 'verified' | 'tampered_or_mismatch' | 'draft_unsealed';
    }>(`/api/customer-contracts/${id}/verify-integrity`);
  },

  listTemplates() {
    return requestJson<{ templates: ContractTemplateItem[] }>('/api/customer-contracts/templates');
  },

  createTemplate(payload: {
    code: string;
    name: string;
    title: string;
    subtitle?: string;
    description?: string;
    latePaymentFeePct?: number;
    deliveryWorkingDays?: number;
    paymentDueDays?: number;
    defectReplacementDays?: number;
    terminationNoticeDays?: number;
    requireSupplierCountersign?: boolean;
    requireWitness?: boolean;
    gpsPolicy?: GpsPolicy;
  }) {
    return requestJson<{ templateId: number; versionId: number }>(
      '/api/customer-contracts/templates',
      { method: 'POST', body: JSON.stringify(payload) }
    );
  },

  createTemplateVersion(
    templateId: number,
    payload: {
      versionLabel?: string;
      title?: string;
      latePaymentFeePct?: number;
      latePaymentLegalReviewFlag?: boolean;
      deliveryWorkingDays?: number;
      paymentDueDays?: number;
      defectReplacementDays?: number;
      terminationNoticeDays?: number;
      requireSupplierCountersign?: boolean;
      requireWitness?: boolean;
      gpsPolicy?: GpsPolicy;
    }
  ) {
    return requestJson<{ id: number; versionNumber: number; versionLabel: string }>(
      `/api/customer-contracts/templates/${templateId}/versions`,
      { method: 'POST', body: JSON.stringify(payload) }
    );
  },

  listPolicies() {
    return requestJson<{ policies: ContractPolicyItem[] }>('/api/customer-contracts/policies');
  },

  savePolicy(payload: Partial<ContractPolicyItem> & { policyName: string; supplyArrangement: SupplyArrangement; requiresExecutedContract: boolean }) {
    return requestJson<{ policy: ContractPolicyItem }>('/api/customer-contracts/policies', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listOverrides() {
    return requestJson<{ overrides: ContractOverrideItem[] }>('/api/customer-contracts/overrides');
  },

  getPdfUrl(id: number) {
    return `/api/customer-contracts/${id}/pdf`;
  },

  async downloadPdf(id: number, fallbackFilename?: string): Promise<string> {
    const fileName =
      (fallbackFilename || `contract-${id}.pdf`).replace(/[^a-zA-Z0-9._-]+/g, '-');
    const blob = await requestBlob(`/api/customer-contracts/${id}/pdf?download=1`, {
      headers: { Accept: 'application/pdf' },
    });
    if (!blob || blob.size === 0) {
      throw new Error('The generated contract PDF was empty.');
    }
    const pdfBlob =
      blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
    downloadBlob(pdfBlob, fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName}.pdf`);
    return fileName;
  },

  approveTemplateVersionLegal(
    templateId: number,
    versionId: number,
    payload: {
      lawyerFullName: string;
      approvalReference: string;
      publishImmediately?: boolean;
      setAsDefault?: boolean;
      note?: string;
    }
  ) {
    return requestJson<any>(
      `/api/customer-contracts/templates/${templateId}/versions/${versionId}/legal-approve`,
      { method: 'POST', body: JSON.stringify(payload) }
    );
  },

  listSig(params?: { customerId?: number; branchId?: number; agreementId?: number; status?: string; asOfDate?: string }) {
    const qs = new URLSearchParams();
    if (params?.customerId) qs.set('customerId', String(params.customerId));
    if (params?.branchId) qs.set('branchId', String(params.branchId));
    if (params?.agreementId) qs.set('agreementId', String(params.agreementId));
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    if (params?.asOfDate) qs.set('asOfDate', params.asOfDate);
    const q = qs.toString();
    return requestJson<{ items: SigAuthorisationItem[] }>(`/api/customer-contracts/sig${q ? `?${q}` : ''}`);
  },

  recordSig(payload: {
    agreementId: number;
    invoiceId?: number | null;
    sigReference?: string | null;
    authorisedAmount?: string | number | null;
    issueDate?: string | null;
    actualReceiptDate?: string | null;
    availableNotReceived?: boolean;
    evidenceNote?: string | null;
    disputeNote?: string | null;
    promiseToPayDate?: string | null;
    promiseToPayNote?: string | null;
  }) {
    return requestJson<{ sig: any }>('/api/customer-contracts/sig', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  verifySig(id: number, note?: string) {
    return requestJson<{ sig: any }>(`/api/customer-contracts/sig/${id}/verify`, {
      method: 'POST',
      body: JSON.stringify({ note: note || null }),
    });
  },

  correctSigReceiptDate(id: number, payload: { newReceiptDate: string; reason: string }) {
    return requestJson<any>(`/api/customer-contracts/sig/${id}/correct-receipt-date`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  previewInterest(params: { principal: string; annualRatePct?: string; actualReceiptDate: string; asOfDate: string; paymentWindowDays?: number }) {
    const qs = new URLSearchParams({
      principal: params.principal,
      actualReceiptDate: params.actualReceiptDate,
      asOfDate: params.asOfDate,
    });
    if (params.annualRatePct) qs.set('annualRatePct', params.annualRatePct);
    if (params.paymentWindowDays) qs.set('paymentWindowDays', String(params.paymentWindowDays));
    return requestJson<any>(`/api/customer-contracts/interest-preview?${qs.toString()}`);
  },

  postInterestCharge(id: number, payload: { asOfDate?: string; amount?: string; reason: string }) {
    return requestJson<any>(`/api/customer-contracts/sig/${id}/interest/post`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  waiveInterest(id: number, payload: { amount: string; reason: string }) {
    return requestJson<any>(`/api/customer-contracts/sig/${id}/interest/waive`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  suspendCredit(id: number, payload: { reason: string }) {
    return requestJson<any>(`/api/customer-contracts/sig/${id}/credit-suspension`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  reinstateCredit(id: number, payload: { reason: string }) {
    return requestJson<any>(`/api/customer-contracts/sig/${id}/credit-reinstatement`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  extendPaymentDeadline(id: number, payload: { newDeadlineDate: string; reason: string }) {
    return requestJson<any>(`/api/customer-contracts/sig/${id}/payment-extension`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listRecoveryEvents(params?: { customerId?: number; branchId?: number; stage?: string; status?: string }) {
    const qs = new URLSearchParams();
    if (params?.customerId) qs.set('customerId', String(params.customerId));
    if (params?.branchId) qs.set('branchId', String(params.branchId));
    if (params?.stage && params.stage !== 'all') qs.set('stage', params.stage);
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    const q = qs.toString();
    return requestJson<{ events: RecoveryEventItem[] }>(`/api/customer-contracts/recovery/events${q ? `?${q}` : ''}`);
  },

  dispatchDemand(eventId: number, reason?: string) {
    return requestJson<any>(`/api/customer-contracts/recovery/events/${eventId}/dispatch`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason || 'Approved formal demand dispatch' }),
    });
  },

  listAutomationRuns() {
    return requestJson<{ runs: AutomationRunItem[] }>('/api/customer-contracts/recovery/runs');
  },

  runRecoveryTickNow(asOfDate?: string) {
    return requestJson<any>('/api/customer-contracts/recovery/run-now', {
      method: 'POST',
      body: JSON.stringify(asOfDate ? { asOfDate } : {}),
    });
  },

  listRecoveryApprovals() {
    return requestJson<{ approvals: RecoveryApprovalItem[] }>('/api/customer-contracts/recovery/approvals');
  },

  decideRecoveryApproval(requestId: number, decision: 'approve' | 'reject', note?: string) {
    return requestJson<any>(`/api/customer-contracts/recovery/approvals/${requestId}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision, note: note || null }),
    });
  },

  getSigKpis(asOfDate?: string) {
    const qs = asOfDate ? `?asOfDate=${encodeURIComponent(asOfDate)}` : '';
    return requestJson<{ kpis: SigRecoveryKpiSummary }>(`/api/customer-contracts/sig/kpis${qs}`);
  },

  gatherSchoolsForZones(zoneIds: number[]) {
    return requestJson<{
      zones: Array<{ districtId: number; districtName: string; zoneId: number; zoneName: string }>;
      schools: GatheredZoneSchoolItem[];
      groups: GatheredZoneGroupItem[];
      incompleteSchoolCount: number;
    }>('/api/customer-contracts/sig/batches/gather-schools', {
      method: 'POST',
      body: JSON.stringify({ zoneIds }),
    });
  },

  listSigBatches(status?: 'draft' | 'confirmed' | 'cancelled') {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    return requestJson<{ batches: SigBatchSummary[] }>(`/api/customer-contracts/sig/batches${qs}`);
  },

  getSigBatchDetail(batchId: number) {
    return requestJson<{ batch: SigBatchDetail }>(`/api/customer-contracts/sig/batches/${batchId}`);
  },

  createDraftSigBatch(payload: {
    zoneIds: number[];
    sigReference?: string;
    ministryIssueDate?: string;
    actualZoneReceiptDate?: string;
    authorisedAmount?: number | string | null;
    evidenceNote?: string;
    notes?: string;
    exclusions?: Array<{ customerId: number; reason: string }>;
  }) {
    return requestJson<{ batch: SigBatchDetail }>('/api/customer-contracts/sig/batches', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateDraftSigBatch(
    batchId: number,
    payload: {
      sigReference?: string | null;
      ministryIssueDate?: string | null;
      actualZoneReceiptDate?: string | null;
      authorisedAmount?: number | string | null;
      evidenceNote?: string | null;
      notes?: string | null;
      zoneIds?: number[];
      exclusions?: Array<{ customerId: number; isExcluded: boolean; reason?: string | null }>;
    }
  ) {
    return requestJson<{ batch: SigBatchDetail }>(`/api/customer-contracts/sig/batches/${batchId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  confirmSigBatch(
    batchId: number,
    payload: {
      actualZoneReceiptDate: string;
      sigReference?: string | null;
      ministryIssueDate?: string | null;
      evidenceNote?: string | null;
      exclusions?: Array<{ customerId: number; isExcluded: boolean; reason?: string | null }>;
    }
  ) {
    return requestJson<{ batch: SigBatchDetail }>(`/api/customer-contracts/sig/batches/${batchId}/confirm`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  cancelDraftSigBatch(batchId: number, reason?: string) {
    return requestJson<{ batch: SigBatchDetail }>(`/api/customer-contracts/sig/batches/${batchId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason || null }),
    });
  },

  correctSigBatchDate(
    batchId: number,
    payload: { newActualZoneReceiptDate: string; reason: string; approvalRequestId?: number | null }
  ) {
    return requestJson<{
      approvalRequired: boolean;
      approvalRequest?: any;
      message?: string;
      batch?: SigBatchDetail;
    }>(`/api/customer-contracts/sig/batches/${batchId}/correct-date`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};

export interface SigRecoveryKpiSummary {
  totalCoveredSchools: number;
  selectedZonesCount: number;
  draftBatchesCount: number;
  confirmedBatchesCount: number;
  schoolsWithin14Days: number;
  upcomingDeadlinesCount: number;
  overdueSchoolsCount: number;
  outstandingEligiblePrincipal: number;
  accruedInterestTotal: number;
  partiallySettledCount: number;
  fullySettledCount: number;
  demandsPreparedOrIssuedCount: number;
  managementEscalationsCount: number;
  pendingApprovalsCount: number;
  incompleteSchoolsCount: number;
  asOfDate: string;
}

export interface GatheredZoneSchoolItem {
  customerId: number;
  customerCode: string;
  schoolName: string;
  accountRole: string;
  districtId: number;
  districtName: string;
  zoneId: number;
  zoneName: string;
  agreementId: number | null;
  agreementRef: string | null;
  agreementStatus: string | null;
  agreementVersionLabel: string | null;
  openInvoiceId: number | null;
  openInvoiceNumber: string | null;
  openInvoiceBalance: number;
  openInvoiceCount: number;
  eligibleForSig: boolean;
  ineligibilityReason: string | null;
}

export interface GatheredZoneGroupItem {
  districtId: number;
  districtName: string;
  zones: Array<{
    zoneId: number;
    zoneName: string;
    schools: GatheredZoneSchoolItem[];
  }>;
}

export interface SigBatchSummary {
  id: number;
  batchReference: string;
  sigReference: string | null;
  ministryIssueDate: string | null;
  actualZoneReceiptDate: string | null;
  authorisedAmount: number | null;
  paymentWindowDays: number;
  paymentDeadlineDate: string | null;
  evidenceNote: string | null;
  status: 'draft' | 'confirmed' | 'cancelled';
  zoneCount: number;
  totalSchools: number;
  includedSchools: number;
  excludedSchools: number;
  confirmedBy: number | null;
  confirmedAt: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  zones: Array<{ districtId: number; districtName: string; zoneId: number; zoneName: string }>;
}

export interface SigBatchSchoolItem {
  id: number;
  customerId: number;
  schoolNameSnapshot: string;
  snapshotDistrictId: number;
  snapshotDistrictName: string;
  snapshotZoneId: number;
  snapshotZoneName: string;
  agreementId: number | null;
  agreementRef: string | null;
  invoiceId: number | null;
  invoiceNumber: string | null;
  sigAuthorisationId: number | null;
  isExcluded: boolean;
  exclusionReason: string | null;
  actualZoneReceiptDate: string | null;
  paymentDeadlineDate: string | null;
}

export interface SigBatchDetail extends SigBatchSummary {
  notes: string | null;
  cancelReason: string | null;
  schools: SigBatchSchoolItem[];
}

async function publicFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`) as Error & {
      status?: number;
      code?: string;
    };
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }
  return data as T;
}

export const publicContractsApi = {
  getSigningSession(token: string) {
    return publicFetch<PublicSigningSession>(
      `/api/public/contracts/sign/${encodeURIComponent(token)}`
    );
  },
  recordViewed(token: string) {
    return publicFetch<{ ok: boolean }>(
      `/api/public/contracts/sign/${encodeURIComponent(token)}/view`,
      { method: 'POST', body: JSON.stringify({}) }
    );
  },
  requestOtp(token: string, payload: { phone?: string; channel: 'sms' | 'whatsapp' }) {
    return publicFetch<{
      sent: boolean;
      deliveryStatus: string;
      maskedPhone: string | null;
      expiresAt: string;
      message?: string;
    }>(`/api/public/contracts/sign/${encodeURIComponent(token)}/otp/request`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  verifyOtp(token: string, code: string) {
    return publicFetch<{ verified: boolean; verifiedAt: string }>(
      `/api/public/contracts/sign/${encodeURIComponent(token)}/otp/verify`,
      { method: 'POST', body: JSON.stringify({ code }) }
    );
  },
  submitSignature(
    token: string,
    payload: {
      fullLegalName: string;
      positionTitle: string;
      signatoryRole: SignatoryRole;
      roleOtherDescription?: string;
      institutionName?: string;
      phone?: string;
      email?: string;
      authorityConfirmed: boolean;
      termsAccepted: boolean;
      esignConsentAccepted: boolean;
      signatureDataUrl: string;
      typedSignatureName: string;
      clientDeviceTime?: string;
      gpsPermissionStatus: GpsPermissionStatus;
      gpsLatitude?: number | null;
      gpsLongitude?: number | null;
      gpsAccuracyM?: number | null;
    }
  ) {
    return publicFetch<{
      ok: boolean;
      contractReference: string;
      status: AgreementStatus;
      signedAtUtc: string;
      signedAtLocal: string;
      contentSha256: string;
      executed: boolean;
      verifyRef: string | null;
    }>(`/api/public/contracts/sign/${encodeURIComponent(token)}/submit`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
