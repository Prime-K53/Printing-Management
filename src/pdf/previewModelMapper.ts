import type { DocumentPreviewModel, DocumentPreviewKind } from '../types/documents';
import type { DocType } from './stubs/stores/documentStore';
import type { PrimeDocData } from './schemas';
import { stripTransportReserveFields } from '../shared/transportReserveSanitizer';

/**
 * Map the app's DocumentPreviewKind to the PrimeERPsystem DocType used by
 * PrimeDocument / PreviewModal.
 */
export function mapKindToDocType(kind: DocumentPreviewKind): DocType | null {
  switch (kind) {
    case 'invoice':
      return 'INVOICE';
    case 'sales_receipt':
      return 'SALES_RECEIPT';
    case 'estimate':
    case 'quote':
      return 'QUOTATION';
    case 'credit_memo':
      return 'CREDIT_MEMO';
    case 'payment_receipt':
      return 'RECEIPT';
    case 'advance_payment_receipt':
      return 'ADVANCE_PAYMENT_RECEIPT';
    case 'bill':
      return 'BILL';
    case 'purchase_order':
      return 'PO';
    case 'contract':
      return 'PRINTING_CONTRACT';
    case 'exam_batch':
      return 'EXAMINATION_INVOICE';
    case 'printing_job':
    case 'work_order':
      return 'WORK_ORDER';
    case 'sales_order':
      return 'SALES_ORDER';
    case 'delivery_note':
      return 'DELIVERY_NOTE';
    case 'supplier_payment':
      return 'SUPPLIER_PAYMENT';
    case 'goods_receipt':
      return 'GOODS_RECEIPT';
    case 'purchase_requisition':
      return 'PURCHASE_REQUISITION';
    case 'vendor_credit':
      return 'VENDOR_CREDIT';
    case 'expense_claim':
      return 'EXPENSE_CLAIM';
    case 'journal_entry':
      return 'JOURNAL_ENTRY';
    case 'attachment':
    default:
      return null;
  }
}

/**
 * Convert a DocumentPreviewModel (the app's internal preview shape) into the
 * PrimeDocData shape consumed by the real PrimeDocument renderer.
 */
export function mapPreviewModelToPrimeDoc(rawDoc: DocumentPreviewModel): {
  type: DocType;
  data: PrimeDocData;
} | null {
  const doc = stripTransportReserveFields(rawDoc);
  const type = mapKindToDocType(doc.kind);
  if (!type) return null;

  const rawCurrency = String(doc.currencyCode || doc.company.currency || 'K').trim();
  const currency = rawCurrency.toUpperCase() === 'MWK' ? 'K' : rawCurrency;
  const totals = doc.totals || ({} as DocumentPreviewModel['totals']);

  // POS counter receipts render with the dedicated thermal POS_RECEIPT layout.
  if (doc.posMeta) {
    const pm = doc.posMeta;
    const posData: Record<string, unknown> = {
      ...(typeof doc.backendId === 'number' && doc.backendId > 0
        ? { backendId: doc.backendId, documentId: doc.backendId }
        : {}),
      number: doc.documentNumber,
      receiptNumber: doc.documentNumber,
      date: doc.documentDate,
      customerName: doc.counterparty?.name || '',
      address: doc.counterparty?.address || '',
      phone: doc.counterparty?.phone || '',
      customerAddress: doc.counterparty?.address || '',
      customerPhone: doc.counterparty?.phone || '',
      accountRole: doc.counterparty?.accountRole,
      departmentName: doc.counterparty?.departmentName,
      departmentCode: doc.counterparty?.departmentCode,
      parentSchoolName: doc.counterparty?.parentSchoolName,
      parentAddress: doc.counterparty?.parentAddress,
      parentPhone: doc.counterparty?.parentPhone,
      branchId: doc.counterparty?.branchId,
      branchName: doc.counterparty?.branchName,
      branchCode: doc.counterparty?.branchCode,
      branchAddress: doc.counterparty?.branchAddress,
      branchPhone: doc.counterparty?.branchPhone,
      branchAccountCode: doc.counterparty?.branchAccountCode,
      customerCode: doc.counterparty?.accountCode,
      // Receipt validation requires a cashier name; legacy orders whose
      // creator account was deleted have none — match the renderer's
      // existing "System User" display fallback instead of failing preview.
      cashierName: pm.cashierName?.trim() || 'System User',
      paymentMethod: pm.paymentMethod,
      items: pm.items,
      subtotal: totals.subtotal ?? 0,
      discount: totals.discount ?? pm.discount ?? 0,
      discountType: totals.discountType ?? (pm as any).discountType ?? null,
      discountValue: totals.discountValue ?? (pm as any).discountValue ?? null,
      otherCharges: totals.otherCharges ?? (pm as any).otherCharges ?? 0,
      tax: totals.taxAmount ?? 0,
      taxAmount: totals.taxAmount ?? 0,
      taxRate: totals.taxRate,
      totalAmount: totals.total ?? 0,
      total: totals.total ?? 0,
      amount: totals.total ?? 0,
      amountTendered: pm.amountTendered ?? 0,
      changeGiven: pm.changeGiven ?? 0,
      status: doc.status,
      currency,
      currencyCode: currency,
      documentType: 'POS_RECEIPT',
      securityQrCodeDataUrl: (doc as any).securityQrCodeDataUrl,
      verificationToken: (doc as any).verificationToken,
      // Issuer snapshot so the receipt header can print the company address
      // and contact line even when the stored PDF config has neither.
      company: doc.company,
    };
    return { type: 'POS_RECEIPT', data: stripTransportReserveFields(posData) as unknown as PrimeDocData };
  }

  const items = (doc.lines || []).map(l => ({
    desc: l.description,
    qty: l.quantity,
    price: l.rate,
    total: l.amount,
  }));

  const totalAmount = totals.total ?? 0;
  const counterpartyName = doc.counterparty?.name || '';
  const taxAmt = totals.taxAmount ?? 0;

  const base: Record<string, unknown> = {
    // Backend identity rides along so verification-QR preparation resolves
    // the stored record (and its authoritative content hash — the printed
    // fingerprint) instead of minting a number-only snapshot token.
    ...(typeof doc.backendId === 'number' && doc.backendId > 0
      ? { backendId: doc.backendId, documentId: doc.backendId }
      : {}),
    number: doc.documentNumber,
    documentNumber: doc.documentNumber,
    invoiceNumber: doc.documentNumber,
    billNumber: doc.documentNumber,
    creditNumber: doc.documentNumber,
    receiptNumber: doc.documentNumber,
    quotationNumber: doc.documentNumber,
    orderNumber: doc.documentNumber,
    exchangeNumber: doc.documentNumber,
    paymentNumber: doc.documentNumber,
    paymentId: doc.documentNumber,
    contractNumber: doc.documentNumber,
    date: doc.documentDate,
    dueDate: doc.dueDate,
    paymentTerms: doc.terms,
    paymentMethod: doc.terms || 'Cash',
    clientName: counterpartyName,
    customerName: counterpartyName,
    supplierName:
      type === 'BILL' || type === 'PO' || type === 'SUPPLIER_PAYMENT' || type === 'GOODS_RECEIPT' || type === 'VENDOR_CREDIT'
        ? counterpartyName
        : '',
    supplier:
      type === 'BILL' || type === 'PO' || type === 'SUPPLIER_PAYMENT' || type === 'GOODS_RECEIPT' || type === 'VENDOR_CREDIT'
        ? counterpartyName
        : '',
    accountRole: doc.counterparty?.accountRole,
    departmentName: doc.counterparty?.departmentName,
    departmentCode: doc.counterparty?.departmentCode,
    parentSchoolName: doc.counterparty?.parentSchoolName,
    parentAddress: doc.counterparty?.parentAddress,
    parentPhone: doc.counterparty?.parentPhone,
    branchId: doc.counterparty?.branchId,
    branchName: doc.counterparty?.branchName,
    branchCode: doc.counterparty?.branchCode,
    branchAddress: doc.counterparty?.branchAddress,
    branchPhone: doc.counterparty?.branchPhone,
    branchAccountCode: doc.counterparty?.branchAccountCode,
    customerTaxId: type === 'BILL' || type === 'PO' ? undefined : doc.counterparty?.taxId,
    vendorTaxId: type === 'BILL' || type === 'PO' ? doc.counterparty?.taxId : undefined,
    customerCode: doc.counterparty?.accountCode,
    address: doc.counterparty?.address || '',
    customerAddress: doc.counterparty?.address || '',
    phone: doc.counterparty?.phone || '',
    customerPhone: doc.counterparty?.phone || '',
    email: doc.counterparty?.email || '',
    reason: doc.notes || '',
    status: doc.status,
    currency,
    currencyCode: currency,
    items,
    lines: items,
    subtotal: totals.subtotal ?? 0,
    discount: totals.discount ?? 0,
    discountType: totals.discountType ?? null,
    discountValue: totals.discountValue ?? null,
    otherCharges: totals.otherCharges ?? 0,
    referralDiscountAmount: totals.referralDiscountAmount ?? 0,
    tax: taxAmt,
    taxAmount: taxAmt,
    taxRate: totals.taxRate,
    totalAmount,
    total: totalAmount,
    amount: totalAmount,
    amountPaid: totals.amountPaid ?? 0,
    amountReceived: doc.receiptMeta?.amountReceived ?? totalAmount,
    balanceDue:
      type === 'RECEIPT' && doc.receiptMeta?.remainingBalance !== undefined
        ? doc.receiptMeta.remainingBalance
        : totals.balanceDue,
    ...(type === 'RECEIPT' && doc.receiptMeta
      ? {
          paymentMethod: doc.receiptMeta.paymentMethod || doc.terms || 'Cash',
          paymentReference: doc.receiptMeta.paymentReference || undefined,
          account: doc.receiptMeta.depositAccountName || undefined,
          amountApplied: doc.receiptMeta.amountApplied,
          unallocatedAmount: doc.receiptMeta.unallocatedAmount,
          invoiceTotal: doc.receiptMeta.invoiceTotal,
          allocations: doc.receiptMeta.allocations,
          paymentStatus:
            (doc.receiptMeta.unallocatedAmount ?? 0) > 0.005
              ? 'OVERPAID'
              : (doc.receiptMeta.remainingBalance ?? 0) > 0.005
                ? 'PARTIALLY PAID'
                : 'PAID',
          overpaymentAmount:
            (doc.receiptMeta.unallocatedAmount ?? 0) > 0.005
              ? doc.receiptMeta.unallocatedAmount
              : undefined,
          walletDeposit:
            (doc.receiptMeta.unallocatedAmount ?? 0) > 0.005
              ? doc.receiptMeta.unallocatedAmount
              : 0,
        }
      : {}),
    ...(type === 'ADVANCE_PAYMENT_RECEIPT' && doc.advanceMeta
      ? {
          advanceNumber: doc.advanceMeta.advanceNumber || doc.documentNumber,
          paymentMethod: doc.advanceMeta.paymentMethod || doc.terms || 'Cash',
          paymentReference: doc.advanceMeta.paymentReference || undefined,
          account: doc.advanceMeta.depositAccountName || undefined,
          liabilityAccountCode: doc.advanceMeta.liabilityAccountCode || undefined,
          liabilityAccountName: doc.advanceMeta.liabilityAccountName || undefined,
          sourceType: doc.advanceMeta.sourceType || 'unallocated',
          sourceNumber: doc.advanceMeta.sourceNumber ?? null,
          sourceDocTotal: doc.advanceMeta.sourceDocTotal ?? null,
          amountReceived: doc.advanceMeta.amountReceived,
          allocatedAmount: doc.advanceMeta.allocatedAmount,
          refundedAmount: doc.advanceMeta.refundedAmount,
          availableBalance: doc.advanceMeta.availableBalance,
          supportingEvidenceNote: doc.advanceMeta.supportingEvidenceNote ?? null,
          advanceAllocations: doc.advanceMeta.allocations ?? [],
        }
      : {}),
    appliedInvoices:
      type === 'RECEIPT'
        ? doc.appliedInvoices?.length
          ? [...new Set(doc.appliedInvoices)]
          : [
              ...new Set(
                items
                  .map(l => /Invoice\s+(\S+)\s+\(dated/.exec(l.desc)?.[1])
                  .filter((v): v is string => Boolean(v)),
              ),
            ]
        : [],
    currentBalance:
      type === 'RECEIPT' && doc.receiptMeta?.remainingBalance !== undefined
        ? doc.receiptMeta.remainingBalance
        : totals.balanceDue ?? 0,
    notes: doc.notes,
    instructions: doc.notes || doc.title || 'Work Order',
    documentType: type,
    company: doc.company,
    verificationToken: (doc as any).verificationToken,
    documentHash: (doc as any).documentHash,
    sealedAt: (doc as any).sealedAt || (doc as any).createdAt,
  };

  if (type === 'PRINTING_CONTRACT' && doc.contractMeta) {
    const cm = doc.contractMeta;
    base.contractNumber = doc.documentNumber;
    base.title = cm.contractTitle;
    base.academicYear = cm.academicYear;
    base.totalPrepaidAmount = cm.totalPrepaidAmount;
    base.prepaidAmount = cm.totalPrepaidAmount;
    base.remainingBalance = cm.remainingBalance;
    base.status = doc.status;
    base.periodStart = doc.documentDate || cm.startDate || '';
    base.periodEnd = doc.dueDate || cm.endDate || '';
    base.customerSignedAt = cm.customerSignedAt || '';
    base.contentHash = (doc.contractMeta as any).contentHash || doc.documentNumber;
    const sig = (cm as any).signatures;
    if (sig) {
      const toBlock = (b: any) =>
        b
          ? {
              name: b.name || '',
              role: b.role || 'Authorised signatory',
              method: b.method || '',
              signatureDataUrl: b.signatureDataUrl || null,
              signatureText: b.signatureText || null,
              signedAt: b.signedAt || '',
            }
          : undefined;
      base.signatures = {
        company: toBlock(sig.company),
        customer: toBlock(sig.customer),
      };
    }
    const companySigned = Boolean(
      sig?.company?.signedAt || sig?.company?.signatureDataUrl || sig?.company?.signatureText
    );
    const customerSigned = Boolean(
      sig?.customer?.signedAt ||
        sig?.customer?.signatureDataUrl ||
        sig?.customer?.signatureText ||
        cm.customerSignedAt
    );
    const lifecycle = String(doc.status || '').trim().toLowerCase();
    base.fullySigned =
      Boolean((cm as any).fullySigned) ||
      (companySigned && customerSigned) ||
      ['active', 'completed', 'exhausted'].includes(lifecycle);
    base.assessments = (cm.assessments || []).map(a => ({
      description: a.label,
      amount: a.agreedAmount,
      status: a.status,
    }));
  }

  if (type === 'PRINTING_CONTRACT' && doc.contractExtras) {
    const ex = doc.contractExtras;
    if (ex.schoolZone) base.schoolZone = ex.schoolZone;
    if (ex.customerPhone) base.customerPhone = ex.customerPhone;
    if (ex.totalCandidature != null) base.totalCandidature = ex.totalCandidature;
    if (ex.sittings) base.assessmentSittings = ex.sittings;
    if (ex.chargePerCandidate != null) base.chargePerCandidate = ex.chargePerCandidate;
    if (ex.printSpecSummary) base.printSpecSummary = ex.printSpecSummary;
    if (ex.printPaperSummary) base.printPaperSummary = ex.printPaperSummary;
    if (ex.printColorSummary) base.printColorSummary = ex.printColorSummary;
    if (ex.printTypeSummary) base.printTypeSummary = ex.printTypeSummary;
    if (ex.printOrientation) base.printOrientation = ex.printOrientation;
    if (ex.printFinishing) base.printFinishing = ex.printFinishing;
    if (ex.printPackaging) base.printPackaging = ex.printPackaging;
    if (ex.pricingRulesSummary) base.pricingRulesSummary = ex.pricingRulesSummary;
    if (ex.deliveryTermsSummary) base.deliveryTermsSummary = ex.deliveryTermsSummary;
    if (ex.deliveryMethod) base.deliveryMethod = ex.deliveryMethod;
    if (ex.deliveryTimeline) base.deliveryTimeline = ex.deliveryTimeline;
    if (ex.deliveryAddress) base.deliveryAddress = ex.deliveryAddress;
    if (ex.deliveryNotes) base.deliveryNotes = ex.deliveryNotes;
    if (ex.terms) base.terms = ex.terms;
    if (ex.notes) base.notes = ex.notes;
  }

  if (type === 'DELIVERY_NOTE' && doc.deliveryMeta) {
    const dm = doc.deliveryMeta;
    const proof = dm.proof;
    base.deliveryNoteNumber = doc.documentNumber;
    base.dnNumber = doc.documentNumber;
    base.driverName = dm.driverName || '';
    base.vehicleNo = dm.vehicleReg || '';
    base.deliveryAddress = dm.deliveryAddress || doc.counterparty?.address || '';
    base.recipientName = proof?.recipientName || dm.recipientName || '';
    base.invoiceNumber = dm.invoiceNumber || doc.documentNumber;
    base.linkedInvoiceNumber = dm.invoiceNumber || '';
    base.salesOrderNumber = dm.salesOrderNumber || '';
    if (proof?.signatureDataUrl) {
      base.signatureDataUrl = proof.signatureDataUrl;
    }
    base.pod = proof
      ? {
          recipientName: proof.recipientName,
          signatureDataUrl: proof.signatureDataUrl,
          remarks: proof.remarks || '',
          locationStamp:
            proof.gpsLatitude != null && proof.gpsLongitude != null
              ? { lat: proof.gpsLatitude, lng: proof.gpsLongitude }
              : undefined,
        }
      : undefined;
  }

  if (
    type === 'GOODS_RECEIPT' ||
    type === 'PURCHASE_REQUISITION' ||
    type === 'VENDOR_CREDIT' ||
    type === 'EXPENSE_CLAIM' ||
    type === 'JOURNAL_ENTRY'
  ) {
    // Shared voucher renderer (PrimeDocument) keys off the server preview's
    // own title/counterparty label.
    base.documentTitle = doc.title;
    base.counterpartyLabel = doc.counterparty?.roleLabel || '';
    if (doc.journalEntryNumber) base.journalEntryNumber = doc.journalEntryNumber;
  }

  return { type, data: stripTransportReserveFields(base) as unknown as PrimeDocData };
}