import { requestJson } from './http';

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
};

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
