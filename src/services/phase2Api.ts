import { buildQuery, requestJson } from './http';

export interface CustomerInteraction {
  id: number;
  customerId: number;
  branchId: number | null;
  interactionType:
    | 'call'
    | 'visit'
    | 'email'
    | 'whatsapp'
    | 'meeting'
    | 'note'
    | 'follow_up'
    | 'complaint'
    | 'enquiry';
  direction: 'inbound' | 'outbound' | 'internal';
  subject: string;
  body: string | null;
  status: 'open' | 'completed' | 'cancelled';
  followUpDueAt: string | null;
  completedAt: string | null;
  assignedToUserId: number | null;
  assignedToUsername: string | null;
  createdByUserId: number | null;
  createdByUsername: string | null;
  relatedEntityType: string | null;
  relatedEntityId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface TimelineEntry {
  id: string;
  eventType:
    | 'customer_created'
    | 'quote'
    | 'sales_order'
    | 'invoice'
    | 'credit_memo'
    | 'payment'
    | 'advance'
    | 'delivery'
    | 'delivery_dispute'
    | 'whatsapp'
    | 'interaction'
    | 'payment_notification';
  timestamp: string;
  reference: string;
  title: string;
  status: string;
  amount: string | null;
  currencyCode: string | null;
  linkRoute: string;
  entityId: number;
}

export interface CustomerCenter360 {
  customer: {
    id: number;
    name: string;
    companyName: string;
    customerCode: string | null;
    customerType: string;
    accountRole: string;
    schoolParentCustomerId: number | null;
    departmentCode: string | null;
    email: string | null;
    phone: string | null;
    billingAddress: string | null;
    shippingAddress: string | null;
    currencyCode: string;
    creditLimit: string;
    balance: string;
    exposure: string;
    customerStatus: string;
    isActive: boolean;
    doNotContact: boolean;
    termsLabel: string | null;
    notes: string | null;
    createdAt: string;
  };
  lifetimeRevenue: {
    amount: number;
    formatted: string;
    definition: string;
  };
  communicationPreferences: {
    doNotContact: boolean;
    consents: Array<{ channel: string; consent_type: string; status: string; created_at: string }>;
  };
  flags: {
    inactiveCustomer: boolean;
    daysSinceLastOrder: number | null;
    repeatCustomer: boolean;
    completedOrdersCount: number;
    hasOutstandingQuotes: boolean;
    openQuotesCount: number;
    expiringQuotesCount: number;
    hasOverdueInvoices: boolean;
    overdueInvoicesCount: number;
    overdueAmount: string;
    hasOpenFollowUps: boolean;
    openFollowUpsCount: number;
    overdueFollowUpsCount: number;
    openDisputesCount: number;
    pendingPaymentNotifications: number;
    doNotContact: boolean;
    needsAttention: boolean;
  };
  interactions: CustomerInteraction[];
  timeline: TimelineEntry[];
}

export interface CrmAttentionItem {
  customerId: number;
  companyName: string;
  customerType: string;
  phone: string | null;
  email: string | null;
  currencyCode: string;
  balance: string;
  repeatCustomer: boolean;
  ordersCount: number;
  lastInvoiceDate: string | null;
  daysSinceLastOrder: number | null;
  overdueInvoices: number;
  openQuotes: number;
  overdueFollowUps: number;
  openDisputes: number;
  pendingClaims: number;
  doNotContact: boolean;
  reasons: string[];
}

export interface SchoolInstitutionalSummary {
  schoolCustomerId: number;
  schoolName: string;
  accountRole: string;
  departmentCount: number;
  departments: Array<{ id: number; name: string; departmentCode: string; balance: string }>;
  examBatchSummary: {
    batchCount: number;
    totalLearners: number;
    totalBatchCharge: string;
    formula: string;
  };
  batches: Array<{
    id: number;
    assessmentNumber: string | null;
    assessmentName: string;
    className: string;
    customerId: number;
    learnersCount: number;
    pricePerLearner: string;
    batchCharge: string;
    status: string;
    dueDate: string | null;
  }>;
}

export interface QuotePipelineSummary {
  deduplicatedBy: string;
  totalQuotes: number;
  totalVersionsRecorded: number;
  openPipelineCount: number;
  openPipelineValue: number;
  wonCount: number;
  wonValue: number;
  convertedCount: number;
  declinedCount: number;
  expiredCount: number;
  totalValue: number;
  winRatePct: string | null;
  overallConversionRatePct: string | null;
  enquiries?: {
    newCount: number;
    reviewingCount: number;
    quotedCount: number;
    convertedCount: number;
    lostCount: number;
  };
  periodComparison?: {
    windowDays: number;
    currentPeriod: {
      startDate: string;
      endDate: string;
      totalQuotes: number;
      wonCount: number;
      winRatePct: string | null;
      wonValue: number;
    };
    previousPeriod: {
      startDate: string;
      endDate: string;
      totalQuotes: number;
      wonCount: number;
      winRatePct: string | null;
      wonValue: number;
    };
  };
  stages: Array<{ status: string; count: number; value: number; valueFormatted: string }>;
  expiringSoonDays: number;
  expiringSoon: Array<{
    id: number;
    quoteNumber: string;
    title: string;
    customerId: number;
    customerName: string;
    validUntil: string;
    total: number;
    currencyCode: string;
    currentVersion: number;
  }>;
  governanceNote: string;
}

export interface AdminCatalogItem {
  itemId: number;
  sku: string;
  name: string;
  itemType: 'printed_product' | 'stationery' | 'printing_service';
  isActive: boolean;
  baseSalesPrice: number;
  isPublished: boolean;
  publicCategory: string;
  publicTitle: string;
  publicDescription: string | null;
  publicImageUrl: string | null;
  publicPriceOverride: number | null;
  availabilityLabel: 'available' | 'made_to_order' | 'low_availability' | 'temporarily_unavailable';
  sortOrder: number;
  updatedAt: string | null;
}

export interface PublicEnquiryRecord {
  id: number;
  enquiryNumber: string;
  enquiryType: 'enquiry' | 'quote_request' | 'order_request';
  sourceChannel: string;
  customerId: number | null;
  customerName: string | null;
  contactName: string;
  organizationName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  preferredChannel: 'whatsapp' | 'email' | 'phone';
  message: string | null;
  requestedItems: Array<{
    itemId: number | null;
    description: string;
    quantity: number;
    referencePrice: number | null;
  }>;
  status: 'new' | 'reviewing' | 'quoted' | 'converted' | 'closed' | 'rejected';
  assignedToUserId: number | null;
  assignedToUsername: string | null;
  convertedQuoteId: number | null;
  internalNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PortalAdminUser {
  id: number;
  customerId: number;
  customerName: string;
  email: string;
  fullName: string;
  phone: string | null;
  portalRole: 'customer_admin' | 'customer_member' | 'department_viewer';
  allowedDepartmentIds: number[];
  canViewConsolidated: boolean;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AdminPaymentNotification {
  id: number;
  customerId: number;
  customerName: string;
  invoiceId: number | null;
  invoiceNumber: string | null;
  paymentMethod: string;
  referenceNumber: string;
  amountClaimed: number;
  currencyCode: string;
  paymentDate: string;
  notes: string | null;
  status: 'pending_verification' | 'verified' | 'rejected';
  reviewNote: string | null;
  reviewedByUsername: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export const crmApi = {
  attentionQueue: (params?: { inactiveDays?: number; limit?: number }) =>
    requestJson<{ items: CrmAttentionItem[] }>(`/api/customers/crm/attention-queue${buildQuery(params || {})}`),
  customerCenter: (customerId: number, inactiveDays?: number) =>
    requestJson<CustomerCenter360>(
      `/api/customers/${customerId}/center${buildQuery(inactiveDays ? { inactiveDays } : {})}`
    ),
  schoolSummary: (customerId: number) =>
    requestJson<SchoolInstitutionalSummary>(`/api/customers/${customerId}/school-summary`),
  createInteraction: (
    customerId: number,
    payload: {
      interactionType: CustomerInteraction['interactionType'];
      direction?: CustomerInteraction['direction'];
      subject: string;
      body?: string | null;
      followUpDueAt?: string | null;
      status?: CustomerInteraction['status'];
    }
  ) =>
    requestJson<{ interaction: CustomerInteraction }>(`/api/customers/${customerId}/interactions`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateInteraction: (
    customerId: number,
    interactionId: number,
    patch: { status?: CustomerInteraction['status']; followUpDueAt?: string | null; body?: string | null }
  ) =>
    requestJson<{ interaction: CustomerInteraction }>(
      `/api/customers/${customerId}/interactions/${interactionId}`,
      { method: 'PATCH', body: JSON.stringify(patch) }
    ),
};

export const quotesPipelineApi = {
  getPipeline: (params?: { startDate?: string; endDate?: string; expiringSoonDays?: number }) =>
    requestJson<QuotePipelineSummary>(`/api/quotes/pipeline${buildQuery(params || {})}`),
};

export const catalogueAdminApi = {
  listItems: () => requestJson<{ items: AdminCatalogItem[] }>('/api/catalogue/admin/items'),
  upsertItem: (
    itemId: number,
    payload: {
      isPublished: boolean;
      publicCategory: string;
      publicTitle?: string | null;
      publicDescription?: string | null;
      publicImageUrl?: string | null;
      publicPriceOverride?: number | string | null;
      availabilityLabel: AdminCatalogItem['availabilityLabel'];
      sortOrder?: number;
    }
  ) =>
    requestJson<{ item: any }>(`/api/catalogue/admin/items/${itemId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
};

export const enquiriesApi = {
  list: (params?: { status?: string; limit?: number }) =>
    requestJson<{ enquiries: PublicEnquiryRecord[] }>(`/api/enquiries${buildQuery(params || {})}`),
  update: (
    id: number,
    patch: { status?: string; internalNotes?: string | null; customerId?: number | null }
  ) =>
    requestJson<{ enquiry: any }>(`/api/enquiries/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  convertToQuote: (
    id: number,
    payload: { customerId: number; title?: string; validUntil?: string | null }
  ) =>
    requestJson<{ quote: any }>(`/api/enquiries/${id}/convert-to-quote`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

export const portalAdminApi = {
  listUsers: (customerId?: number) =>
    requestJson<{ users: PortalAdminUser[] }>(
      `/api/portal/admin/users${buildQuery(customerId ? { customerId } : {})}`
    ),
  createUser: (payload: {
    customerId: number;
    email: string;
    fullName: string;
    phone?: string | null;
    password: string;
    portalRole: PortalAdminUser['portalRole'];
    allowedDepartmentIds?: number[];
    canViewConsolidated?: boolean;
  }) =>
    requestJson<{ user: any }>('/api/portal/admin/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  setUserActive: (id: number, isActive: boolean) =>
    requestJson<{ user: any }>(`/api/portal/admin/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive }),
    }),
  listPaymentNotifications: (status?: string) =>
    requestJson<{ notifications: AdminPaymentNotification[] }>(
      `/api/portal/admin/payment-notifications${buildQuery(status ? { status } : {})}`
    ),
  reviewPaymentNotification: (
    id: number,
    payload: { decision: 'verified' | 'rejected'; reviewNote?: string | null }
  ) =>
    requestJson<{ notification: any; financialPostingNote: string }>(
      `/api/portal/admin/payment-notifications/${id}/review`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
};
