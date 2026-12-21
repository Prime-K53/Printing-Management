/**
 * Cross-view record navigation with list open & automatic row highlight.
 *
 * Timing-safe: every open* helper writes a pending target slot AND dispatches
 * a window CustomEvent so both already-mounted views and views that mount on
 * the next render consume the target and highlight/scroll to the row.
 */

export const OPEN_CUSTOMER_EVENT = 'pms:open-customer';
export const OPEN_VENDOR_EVENT = 'pms:open-vendor';
export const OPEN_INVOICE_EVENT = 'pms:open-invoice';
export const OPEN_BILL_EVENT = 'pms:open-bill';
export const OPEN_QUOTE_EVENT = 'pms:open-quote';
export const OPEN_CONTRACT_EVENT = 'pms:open-contract';
export const OPEN_INVENTORY_EVENT = 'pms:open-inventory';
export const OPEN_EXAM_EVENT = 'pms:open-exam';
export const OPEN_JOURNAL_EVENT = 'pms:open-journal';
export const OPEN_JOB_EVENT = 'pms:open-job';
export const OPEN_SALES_ORDER_EVENT = 'pms:open-sales-order';
export const OPEN_ADVANCE_EVENT = 'pms:open-advance';
export const OPEN_VIEW_TAB_EVENT = 'pms:open-view-tab';
export const OPEN_CUSTOMER_STATEMENT_EVENT = 'pms:open-customer-statement';

export interface CustomerStatementOpenTarget {
  customerId: number;
  periodStart?: string;
  periodEnd?: string;
  statementType?: 'individual' | 'consolidated';
  branchId?: number | null;
  saveSnapshot?: boolean;
}

let pendingCustomerStatementTarget: CustomerStatementOpenTarget | null = null;

export function openCustomerStatementTarget(target: CustomerStatementOpenTarget): void {
  const id = Number(target.customerId);
  if (!Number.isInteger(id) || id <= 0) return;
  pendingCustomerStatementTarget = { ...target, customerId: id };
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(OPEN_CUSTOMER_STATEMENT_EVENT, { detail: pendingCustomerStatementTarget })
    );
  }
}

export function consumePendingCustomerStatementTarget(): CustomerStatementOpenTarget | null {
  const next = pendingCustomerStatementTarget;
  pendingCustomerStatementTarget = null;
  return next;
}

export interface ViewTabTarget {
  view: string;
  tab?: string;
  filter?: string;
}

let pendingViewTabTarget: ViewTabTarget | null = null;

export function openViewTabTarget(target: ViewTabTarget): void {
  if (!target.view || (!target.tab && !target.filter)) return;
  pendingViewTabTarget = target;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_VIEW_TAB_EVENT, { detail: target }));
  }
}

export function consumePendingViewTabTarget(view: string): ViewTabTarget | null {
  if (!pendingViewTabTarget || pendingViewTabTarget.view !== view) return null;
  const next = pendingViewTabTarget;
  pendingViewTabTarget = null;
  return next;
}

export type RecordNavigationMode = 'highlight' | 'workspace';

export interface InvoiceOpenTarget {
  invoiceId?: number;
  invoiceNumber?: string;
  paymentId?: number;
  paymentNumber?: string;
  creditMemoId?: number;
  creditNumber?: string;
  tab?: 'invoices' | 'payments' | 'creditMemos';
  mode?: RecordNavigationMode;
}

export interface BillOpenTarget {
  billId?: number;
  billNumber?: string;
  poId?: number;
  poNumber?: string;
  paymentId?: number;
  paymentNumber?: string;
  vendorCreditId?: number;
  creditNumber?: string;
  requisitionId?: number;
  requisitionNumber?: string;
  goodsReceiptId?: number;
  receiptNumber?: string;
  tab?: 'bills' | 'purchaseOrders' | 'billPayments' | 'vendorCredits' | 'requisitions' | 'goodsReceipts';
}

export interface GenericRecordOpenTarget {
  recordId?: number;
  recordNumber?: string;
}

let pendingCustomerId: number | null = null;
let pendingVendorId: number | null = null;
let pendingInvoiceTarget: InvoiceOpenTarget | null = null;
let pendingBillTarget: BillOpenTarget | null = null;
let pendingQuoteTarget: GenericRecordOpenTarget | null = null;
let pendingContractTarget: GenericRecordOpenTarget | null = null;
let pendingInventoryTarget: GenericRecordOpenTarget | null = null;
let pendingExamTarget: GenericRecordOpenTarget | null = null;
let pendingJournalTarget: GenericRecordOpenTarget | null = null;
let pendingJobTarget: GenericRecordOpenTarget | null = null;
let pendingSalesOrderTarget: GenericRecordOpenTarget | null = null;

function toPositiveInt(value: unknown): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Ask the Customer Centre to select and open a specific customer record. */
export function openCustomerRecord(customerId: number): void {
  const id = toPositiveInt(customerId);
  if (id == null) return;
  pendingCustomerId = id;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_CUSTOMER_EVENT, { detail: { customerId: id } }));
  }
}

export function consumePendingCustomer(): number | null {
  const id = pendingCustomerId;
  pendingCustomerId = null;
  return id;
}

/** Ask the Vendor Centre to select and open a specific supplier record. */
export function openVendorRecord(vendorId: number): void {
  const id = toPositiveInt(vendorId);
  if (id == null) return;
  pendingVendorId = id;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_VENDOR_EVENT, { detail: { vendorId: id } }));
  }
}

export function consumePendingVendor(): number | null {
  const id = pendingVendorId;
  pendingVendorId = null;
  return id;
}

/**
 * Ask the Invoices workspace to open either the list view with the target row
 * automatically highlighted (`mode: 'highlight'`) or its detail workspace.
 */
export function openInvoiceRecord(
  target: number | InvoiceOpenTarget,
  opts?: { mode?: RecordNavigationMode }
): void {
  const normalized: InvoiceOpenTarget =
    typeof target === 'number'
      ? { invoiceId: toPositiveInt(target) ?? undefined, tab: 'invoices', mode: opts?.mode ?? 'highlight' }
      : {
          ...target,
          invoiceId: toPositiveInt(target.invoiceId) ?? undefined,
          paymentId: toPositiveInt(target.paymentId) ?? undefined,
          creditMemoId: toPositiveInt(target.creditMemoId) ?? undefined,
          tab: target.tab ?? 'invoices',
          mode: target.mode ?? opts?.mode ?? 'highlight',
        };
  if (
    !normalized.invoiceId &&
    !normalized.invoiceNumber &&
    !normalized.paymentId &&
    !normalized.paymentNumber &&
    !normalized.creditMemoId &&
    !normalized.creditNumber
  ) {
    return;
  }
  pendingInvoiceTarget = normalized;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_INVOICE_EVENT, { detail: normalized }));
  }
}

export function consumePendingInvoiceTarget(): InvoiceOpenTarget | null {
  const next = pendingInvoiceTarget;
  pendingInvoiceTarget = null;
  return next;
}

/** Backward-compatible helper returning only numeric invoiceId if present. */
export function consumePendingInvoice(): number | null {
  const next = pendingInvoiceTarget;
  pendingInvoiceTarget = null;
  return next?.invoiceId ?? null;
}

/** Ask the Bills / AP workspace to switch tab and highlight the target record. */
export function openBillRecord(target: number | BillOpenTarget): void {
  const normalized: BillOpenTarget =
    typeof target === 'number'
      ? { billId: toPositiveInt(target) ?? undefined, tab: 'bills' }
      : {
          ...target,
          billId: toPositiveInt(target.billId) ?? undefined,
          poId: toPositiveInt(target.poId) ?? undefined,
          paymentId: toPositiveInt(target.paymentId) ?? undefined,
          vendorCreditId: toPositiveInt(target.vendorCreditId) ?? undefined,
          requisitionId: toPositiveInt(target.requisitionId) ?? undefined,
          goodsReceiptId: toPositiveInt(target.goodsReceiptId) ?? undefined,
          tab: target.tab ?? 'bills',
        };
  if (
    !normalized.billId &&
    !normalized.billNumber &&
    !normalized.poId &&
    !normalized.poNumber &&
    !normalized.paymentId &&
    !normalized.paymentNumber &&
    !normalized.vendorCreditId &&
    !normalized.creditNumber &&
    !normalized.requisitionId &&
    !normalized.requisitionNumber &&
    !normalized.goodsReceiptId &&
    !normalized.receiptNumber
  ) {
    return;
  }
  pendingBillTarget = normalized;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_BILL_EVENT, { detail: normalized }));
  }
}

export function consumePendingBillTarget(): BillOpenTarget | null {
  const next = pendingBillTarget;
  pendingBillTarget = null;
  return next;
}

export function openQuoteRecord(target: number | GenericRecordOpenTarget): void {
  const normalized: GenericRecordOpenTarget =
    typeof target === 'number'
      ? { recordId: toPositiveInt(target) ?? undefined }
      : { recordId: toPositiveInt(target.recordId) ?? undefined, recordNumber: target.recordNumber };
  if (!normalized.recordId && !normalized.recordNumber) return;
  pendingQuoteTarget = normalized;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_QUOTE_EVENT, { detail: normalized }));
  }
}

export function consumePendingQuoteTarget(): GenericRecordOpenTarget | null {
  const next = pendingQuoteTarget;
  pendingQuoteTarget = null;
  return next;
}

let pendingAdvanceTarget: GenericRecordOpenTarget | null = null;

export function openAdvanceRecord(target: number | GenericRecordOpenTarget): void {
  const normalized: GenericRecordOpenTarget =
    typeof target === 'number'
      ? { recordId: toPositiveInt(target) ?? undefined }
      : { recordId: toPositiveInt(target.recordId) ?? undefined, recordNumber: target.recordNumber };
  if (!normalized.recordId && !normalized.recordNumber) return;
  pendingAdvanceTarget = normalized;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_ADVANCE_EVENT, { detail: normalized }));
  }
}

export function consumePendingAdvanceTarget(): GenericRecordOpenTarget | null {
  const next = pendingAdvanceTarget;
  pendingAdvanceTarget = null;
  return next;
}

export function openContractRecord(target: number | string | GenericRecordOpenTarget): void {
  const normalized: GenericRecordOpenTarget =
    typeof target === 'number'
      ? { recordId: toPositiveInt(target) ?? undefined }
      : typeof target === 'string'
      ? { recordNumber: target }
      : { recordId: toPositiveInt(target.recordId) ?? undefined, recordNumber: target.recordNumber };
  if (!normalized.recordId && !normalized.recordNumber) return;
  pendingContractTarget = normalized;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_CONTRACT_EVENT, { detail: normalized }));
  }
}

export function consumePendingContractTarget(): GenericRecordOpenTarget | null {
  const next = pendingContractTarget;
  pendingContractTarget = null;
  return next;
}

export function openInventoryRecord(target: number | string | GenericRecordOpenTarget): void {
  const normalized: GenericRecordOpenTarget =
    typeof target === 'number'
      ? { recordId: toPositiveInt(target) ?? undefined }
      : typeof target === 'string'
      ? { recordNumber: target }
      : { recordId: toPositiveInt(target.recordId) ?? undefined, recordNumber: target.recordNumber };
  if (!normalized.recordId && !normalized.recordNumber) return;
  pendingInventoryTarget = normalized;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_INVENTORY_EVENT, { detail: normalized }));
  }
}

export function consumePendingInventoryTarget(): GenericRecordOpenTarget | null {
  const next = pendingInventoryTarget;
  pendingInventoryTarget = null;
  return next;
}

export function openExamRecord(target: number | string | GenericRecordOpenTarget): void {
  const normalized: GenericRecordOpenTarget =
    typeof target === 'number'
      ? { recordId: toPositiveInt(target) ?? undefined }
      : typeof target === 'string'
      ? { recordNumber: target }
      : { recordId: toPositiveInt(target.recordId) ?? undefined, recordNumber: target.recordNumber };
  if (!normalized.recordId && !normalized.recordNumber) return;
  pendingExamTarget = normalized;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_EXAM_EVENT, { detail: normalized }));
  }
}

export function consumePendingExamTarget(): GenericRecordOpenTarget | null {
  const next = pendingExamTarget;
  pendingExamTarget = null;
  return next;
}

export function openJournalRecord(target: number | string | GenericRecordOpenTarget): void {
  const normalized: GenericRecordOpenTarget =
    typeof target === 'number'
      ? { recordId: toPositiveInt(target) ?? undefined }
      : typeof target === 'string'
      ? { recordNumber: target }
      : { recordId: toPositiveInt(target.recordId) ?? undefined, recordNumber: target.recordNumber };
  if (!normalized.recordId && !normalized.recordNumber) return;
  pendingJournalTarget = normalized;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_JOURNAL_EVENT, { detail: normalized }));
  }
}

export function consumePendingJournalTarget(): GenericRecordOpenTarget | null {
  const next = pendingJournalTarget;
  pendingJournalTarget = null;
  return next;
}

export function openJobRecord(target: number | string | GenericRecordOpenTarget): void {
  const normalized: GenericRecordOpenTarget =
    typeof target === 'number'
      ? { recordId: toPositiveInt(target) ?? undefined }
      : typeof target === 'string'
      ? { recordNumber: target }
      : { recordId: toPositiveInt(target.recordId) ?? undefined, recordNumber: target.recordNumber };
  if (!normalized.recordId && !normalized.recordNumber) return;
  pendingJobTarget = normalized;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_JOB_EVENT, { detail: normalized }));
  }
}

export function consumePendingJobTarget(): GenericRecordOpenTarget | null {
  const next = pendingJobTarget;
  pendingJobTarget = null;
  return next;
}

export function openSalesOrderRecord(target: number | string | GenericRecordOpenTarget): void {
  const normalized: GenericRecordOpenTarget =
    typeof target === 'number'
      ? { recordId: toPositiveInt(target) ?? undefined }
      : typeof target === 'string'
      ? { recordNumber: target }
      : { recordId: toPositiveInt(target.recordId) ?? undefined, recordNumber: target.recordNumber };
  if (!normalized.recordId && !normalized.recordNumber) return;
  pendingSalesOrderTarget = normalized;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_SALES_ORDER_EVENT, { detail: normalized }));
  }
}

export function consumePendingSalesOrderTarget(): GenericRecordOpenTarget | null {
  const next = pendingSalesOrderTarget;
  pendingSalesOrderTarget = null;
  return next;
}

/**
 * Resolve any document/catalog reference (by explicit type or prefix pattern)
 * and navigate to its list view with automatic row highlight.
 */
export function navigateByRecordReference(params: {
  number?: string | null;
  recordId?: number | null;
  recordType?: string | null;
  setCurrentView: (view: any) => void;
}): void {
  const num = String(params.number || '').trim();
  const id = toPositiveInt(params.recordId) ?? undefined;
  const type = String(params.recordType || '').trim().toLowerCase();
  const upper = num.toUpperCase();

  if (type === 'invoice' || type === 'sales_receipt' || type === 'sales receipt') {
    openInvoiceRecord({ invoiceId: id, invoiceNumber: num || undefined, tab: 'invoices', mode: 'highlight' });
    params.setCurrentView('invoices');
    return;
  }
  if (type === 'payment' || type === 'receipt' || type === 'customer_payment') {
    openInvoiceRecord({ paymentId: id, paymentNumber: num || undefined, tab: 'payments', mode: 'highlight' });
    params.setCurrentView('payments');
    return;
  }
  if (type === 'credit memo' || type === 'credit_memo' || type === 'credit note') {
    openInvoiceRecord({ creditMemoId: id, creditNumber: num || undefined, tab: 'creditMemos', mode: 'highlight' });
    params.setCurrentView('credit-memos');
    return;
  }
  if (type === 'bill') {
    openBillRecord({ billId: id, billNumber: num || undefined, tab: 'bills' });
    params.setCurrentView('bills');
    return;
  }
  if (type === 'bill payment' || type === 'bill_payment') {
    openBillRecord({ paymentId: id, paymentNumber: num || undefined, tab: 'billPayments' });
    params.setCurrentView('bill-payments');
    return;
  }
  if (type === 'vendor credit' || type === 'vendor_credit') {
    openBillRecord({ vendorCreditId: id, creditNumber: num || undefined, tab: 'vendorCredits' });
    params.setCurrentView('vendor-credits');
    return;
  }
  if (type === 'purchase order' || type === 'purchase_order' || type === 'po') {
    openBillRecord({ poId: id, poNumber: num || undefined, tab: 'purchaseOrders' });
    params.setCurrentView('purchase-orders');
    return;
  }
  if (type === 'quote' || type === 'quotation') {
    openQuoteRecord({ recordId: id, recordNumber: num || undefined });
    params.setCurrentView('quotes');
    return;
  }
  if (type === 'contract' || type === 'printing_contract') {
    openContractRecord({ recordId: id, recordNumber: num || undefined });
    params.setCurrentView('contracts');
    return;
  }
  if (type === 'exam' || type === 'exam_paper' || type === 'exam_batch') {
    openExamRecord({ recordId: id, recordNumber: num || undefined });
    params.setCurrentView('examinations');
    return;
  }
  if (type === 'sku' || type === 'inventory' || type === 'item') {
    openInventoryRecord({ recordId: id, recordNumber: num || undefined });
    params.setCurrentView('inventory');
    return;
  }
  if (type === 'journal' || type === 'journal_entry') {
    openJournalRecord({ recordId: id, recordNumber: num || undefined });
    params.setCurrentView('accounts');
    return;
  }
  if (type === 'printing_job' || type === 'job') {
    openJobRecord({ recordId: id, recordNumber: num || undefined });
    params.setCurrentView('production-schedule');
    return;
  }
  if (type === 'sales_order' || type === 'sales order' || type === 'so') {
    openSalesOrderRecord({ recordId: id, recordNumber: num || undefined });
    params.setCurrentView('sales-orders');
    return;
  }
  if (type === 'work_order' || type === 'work order' || type === 'wo') {
    params.setCurrentView('work-orders');
    return;
  }
  if (type === 'delivery_note' || type === 'delivery note' || type === 'delivery' || type === 'dn') {
    params.setCurrentView('delivery-notes');
    return;
  }
  if (type === 'goods_receipt' || type === 'goods receipt' || type === 'grn') {
    openBillRecord({ goodsReceiptId: id, receiptNumber: num || undefined, tab: 'goodsReceipts' });
    params.setCurrentView('goods-receipts');
    return;
  }
  if (type === 'requisition' || type === 'purchase_requisition' || type === 'pr') {
    openBillRecord({ requisitionId: id, requisitionNumber: num || undefined, tab: 'requisitions' });
    params.setCurrentView('requisitions');
    return;
  }
  if (type === 'expense') {
    params.setCurrentView('expenses');
    return;
  }
  if (type === 'expense_claim' || type === 'expense claim') {
    openViewTabTarget({ view: 'finance-controls', tab: 'expenses' });
    params.setCurrentView('finance-controls');
    return;
  }

  // Fallback by prefix
  if (/^(INV|SR)/.test(upper)) {
    openInvoiceRecord({ invoiceId: id, invoiceNumber: num, tab: 'invoices', mode: 'highlight' });
    params.setCurrentView('invoices');
  } else if (/^SO[-#]/.test(upper)) {
    openSalesOrderRecord({ recordId: id, recordNumber: num });
    params.setCurrentView('sales-orders');
  } else if (/^JOB[-#]/.test(upper)) {
    openJobRecord({ recordId: id, recordNumber: num });
    params.setCurrentView('production-schedule');
  } else if (/^WO[-#]/.test(upper)) {
    params.setCurrentView('work-orders');
  } else if (/^DN[-#]/.test(upper)) {
    params.setCurrentView('delivery-notes');
  } else if (/^GRN[-#]/.test(upper)) {
    openBillRecord({ goodsReceiptId: id, receiptNumber: num, tab: 'goodsReceipts' });
    params.setCurrentView('goods-receipts');
  } else if (/^(REQ|PR)[-#]/.test(upper)) {
    openBillRecord({ requisitionId: id, requisitionNumber: num, tab: 'requisitions' });
    params.setCurrentView('requisitions');
  } else if (/^(EXP|EC)[-#]/.test(upper)) {
    openViewTabTarget({ view: 'finance-controls', tab: 'expenses' });
    params.setCurrentView('finance-controls');
  } else if (/^ADV[-#]/.test(upper)) {
    openAdvanceRecord({ recordId: id, recordNumber: num });
    params.setCurrentView('customer-advances');
  } else if (/^(RCP|PMT)/.test(upper)) {
    openInvoiceRecord({ paymentId: id, paymentNumber: num, tab: 'payments', mode: 'highlight' });
    params.setCurrentView('payments');
  } else if (/^CM/.test(upper)) {
    openInvoiceRecord({ creditMemoId: id, creditNumber: num, tab: 'creditMemos', mode: 'highlight' });
    params.setCurrentView('credit-memos');
  } else if (/^BILL/.test(upper)) {
    openBillRecord({ billId: id, billNumber: num, tab: 'bills' });
    params.setCurrentView('bills');
  } else if (/^BP/.test(upper)) {
    openBillRecord({ paymentId: id, paymentNumber: num, tab: 'billPayments' });
    params.setCurrentView('bill-payments');
  } else if (/^VC/.test(upper)) {
    openBillRecord({ vendorCreditId: id, creditNumber: num, tab: 'vendorCredits' });
    params.setCurrentView('vendor-credits');
  } else if (/^PO/.test(upper)) {
    openBillRecord({ poId: id, poNumber: num, tab: 'purchaseOrders' });
    params.setCurrentView('purchase-orders');
  } else if (/^(QT|EST)/.test(upper)) {
    openQuoteRecord({ recordId: id, recordNumber: num });
    params.setCurrentView('quotes');
  } else if (/^CTR/.test(upper)) {
    openContractRecord({ recordId: id, recordNumber: num });
    params.setCurrentView('contracts');
  } else if (/^(EXM|JOB)/.test(upper)) {
    openExamRecord({ recordId: id, recordNumber: num });
    params.setCurrentView('examinations');
  } else if (/^(RAW|PRT|STN|SRV|SKU)/.test(upper)) {
    openInventoryRecord({ recordId: id, recordNumber: num });
    params.setCurrentView('inventory');
  } else if (/^(JE|OB|REV|CLS)/.test(upper)) {
    openJournalRecord({ recordId: id, recordNumber: num });
    params.setCurrentView('accounts');
  } else {
    openInvoiceRecord({ invoiceId: id, invoiceNumber: num, tab: 'invoices', mode: 'highlight' });
    params.setCurrentView('invoices');
  }
}
