import { requestJson } from './http';

export interface QuotePrintSpec {
  paper?: string | null;
  substrate?: string | null;
  dimensions?: string | null;
  sidesOrColors?: string | null;
  finishing?: string | null;
  artworkProofStatus?: string | null;
  notes?: string | null;
}

export interface ApiQuoteLine {
  /** Inventory item this line quotes. Null for free-text lines. */
  itemId?: number | null;
  variantId?: number | null;
  variantName?: string | null;
  description: string;
  quantity: string;
  rate: string;
  unitCost?: string | number | null;
  amount: string;
  taxable?: boolean;
  fulfillmentType?: 'stock' | 'custom_print';
  bomComponentCount?: number;
  printSpec?: QuotePrintSpec | null;
  depositPercent?: string | number;
  preDeliveryInvoiceAllowed?: boolean;
}

export type QuoteLinePayload = {
  itemId?: number | null;
  variantId?: number | null;
  variantName?: string | null;
  description: string;
  quantity: string | number;
  rate: string | number;
  taxable?: boolean;
  unitCost?: string | number | null;
  printSpec?: QuotePrintSpec | null;
  depositPercent?: string | number;
  preDeliveryInvoiceAllowed?: boolean;
};

export interface ApiQuoteCustomer {
  id: number;
  name?: string | null;
  contactName?: string | null;
  code?: string | null;
  email?: string | null;
  phone?: string | null;
  billingAddress?: string | null;
  shippingAddress?: string | null;
  terms?: string | null;
  creditLimit?: string | null;
  balance?: string | null;
  currency?: string | null;
}

export interface ApiQuoteVersion {
  id: number;
  version_no: number;
  lines: ApiQuoteLine[];
  gross_subtotal?: string;
  discount_type?: 'amount' | 'percent' | null;
  discount_value?: string | null;
  discount_amount?: string;
  other_charges?: string;
  subtotal: string;
  tax_rate?: string;
  tax_amount: string;
  total: string;
  notes: string | null;
  created_at: string;
  created_by?: number | null;
  created_by_username?: string | null;
}

export interface ApiQuote {
  id: number;
  quote_number: string;
  customer_id: number;
  branch_id?: number | null;
  customer_name?: string;
  title: string;
  status: 'draft' | 'sent' | 'accepted' | 'declined' | 'expired' | 'converted' | 'converted_to_sales_order';
  current_version: number;
  gross_subtotal?: string;
  discount_type?: 'amount' | 'percent' | null;
  discount_value?: string | null;
  discount_amount?: string;
  other_charges?: string;
  total: string;
  total_cost?: string;
  tax_rate?: string;
  valid_until: string | null;
  created_at?: string;
  updated_at?: string;
  notes?: string | null;
  sales_order_id?: number | null;
  invoice_id?: number | null;
  invoice_number?: string | null;
  payment_terms?: string | null;
  delivery_terms?: string | null;
  /** Only present for callers with estimates:write; stripped server-side otherwise. */
  internal_notes?: string | null;
  created_by?: string | null;
  decided_at?: string | null;
  customer?: ApiQuoteCustomer;
  has_stock?: boolean;
  has_custom_print?: boolean;
  has_deposit?: boolean;
}

export interface ApiTransportReserveEstimate {
  reservePercentage: number;
  baseCurrency?: string;
  currency?: string;
  subtotalExclTax?: number;
  subtotalExclTaxBase?: number;
  exchangeRate?: number;
  estimatedContribution: number;
  versionEstimates?: Record<number, ApiTransportReserveEstimate>;
}

export interface ApiQuoteAdvanceSummary {
  id: number;
  advanceNumber: string;
  paymentDate: string;
  paymentMethod: string;
  referenceNumber: string | null;
  status: string;
  amount: number;
  allocatedAmount: number;
  refundedAmount: number;
  availableBalance: number;
  currencyCode: string;
  memo: string | null;
}

export interface ApiQuoteDetail {
  quote: ApiQuote;
  versions: ApiQuoteVersion[];
  customerAdvances?: ApiQuoteAdvanceSummary[];
  transportReserveEstimate?: ApiTransportReserveEstimate | null;
}

export const quoteApi = {
  async list(): Promise<ApiQuote[]> {
    const d = await requestJson<{ quotes: ApiQuote[] }>('/api/quotes');
    return d.quotes || [];
  },
  async get(id: number): Promise<ApiQuoteDetail> {
    return requestJson<ApiQuoteDetail>(`/api/quotes/${id}`);
  },
  async create(payload: {
    customerId: number;
    title: string;
    validUntil?: string | null;
    notes?: string | null;
    taxRate?: number | string | null;
    discountType?: 'amount' | 'percent' | null;
    discountValue?: string | number | null;
    otherCharges?: string | number | null;
    lines: QuoteLinePayload[];
  }): Promise<ApiQuoteDetail> {
    return requestJson<ApiQuoteDetail>('/api/quotes', {
      method: 'POST',
      headers: { 'Idempotency-Key': `quote-create-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
      body: JSON.stringify(payload),
    });
  },
  async addVersion(
    id: number,
    payload: {
      lines: QuoteLinePayload[];
      notes?: string | null;
      taxRate?: number | string | null;
      discountType?: 'amount' | 'percent' | null;
      discountValue?: string | number | null;
      otherCharges?: string | number | null;
    }
  ): Promise<ApiQuoteDetail> {
    return requestJson<ApiQuoteDetail>(`/api/quotes/${id}/versions`, { method: 'POST', body: JSON.stringify(payload) });
  },
  async setStatus(id: number, status: string): Promise<ApiQuoteDetail> {
    return requestJson<ApiQuoteDetail>(`/api/quotes/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) });
  },
  async approve(id: number): Promise<ApiQuoteDetail> {
    return requestJson<ApiQuoteDetail>(`/api/quotes/${id}/approve`, { method: 'POST' });
  },
  async convert(id: number): Promise<{ quote: ApiQuote; invoice: any; idempotentReplay?: boolean }> {
    return requestJson<{ quote: ApiQuote; invoice: any; idempotentReplay?: boolean }>(`/api/quotes/${id}/convert`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `quote-convert-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
    });
  },
  async convertToSalesOrder(id: number): Promise<{ salesOrder: any; idempotentReplay?: boolean }> {
    return requestJson<{ salesOrder: any; idempotentReplay?: boolean }>(`/api/estimates/${id}/convert-to-sales-order`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `quote-so-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
      body: JSON.stringify({}),
    });
  },
  async convertAndComplete(
    id: number,
    payload: { invoiceDate?: string | null; dueDate?: string | null; recipientName?: string | null; notes?: string | null } = {}
  ): Promise<{
    quote: ApiQuote;
    salesOrder: { id: number; salesOrderNumber: string; status: string };
    deliveryNote: { id: number; deliveryNumber: string; status: string } | null;
    invoice: any;
    wastage?: any;
    printingJobIds?: number[];
    approvalRequired?: boolean;
    message?: string;
  }> {
    return requestJson(`/api/quotes/${id}/convert-and-complete`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `quote-complete-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
      body: JSON.stringify(payload),
    });
  },
  async delete(id: number): Promise<{ deleted: boolean; id: number }> {
    return requestJson<{ deleted: boolean; id: number }>(`/api/quotes/${id}`, { method: 'DELETE' });
  },
  async resend(id: number): Promise<ApiQuoteDetail> {
    return requestJson<ApiQuoteDetail>(`/api/quotes/${id}/resend`, { method: 'POST', body: JSON.stringify({}) });
  },
  async renew(id: number, validUntil?: string | null): Promise<ApiQuoteDetail> {
    return requestJson<ApiQuoteDetail>(`/api/quotes/${id}/renew`, {
      method: 'POST',
      body: JSON.stringify({ validUntil: validUntil || null }),
    });
  },
  async duplicate(id: number): Promise<ApiQuoteDetail> {
    return requestJson<ApiQuoteDetail>(`/api/quotes/${id}/duplicate`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `quote-dup-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
      body: JSON.stringify({}),
    });
  },
  async updateCommercial(
    id: number,
    patch: { paymentTerms?: string | null; deliveryTerms?: string | null; internalNotes?: string | null }
  ): Promise<ApiQuoteDetail> {
    return requestJson<ApiQuoteDetail>(`/api/quotes/${id}/commercial`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },
};
