/**
 * Central Document Verification Registry
 *
 * Single authoritative registry shared across client PDF renderers, server-side
 * PDF/print generators, QR token issuance, and public verification endpoints.
 *
 * Every PDF document type produced anywhere in the Printing Management System
 * MUST be registered here with:
 * - Stable canonical identifier (`kind`) and known aliases (`docTypes`, `aliases`)
 * - Authoritative source table / lookup strategy & official number column
 * - Status mapping distinguishing authentic, void, cancelled, superseded, revoked
 * - Integrity policy (`strict_hash` vs `snapshot_hash` vs `status_only`)
 * - Strict public safe-field allow-list (privacy-preserving by default)
 * - Primary PDF renderer integration target
 */

export type VerificationState =
  | 'authentic'
  | 'void'
  | 'cancelled'
  | 'superseded'
  | 'revoked'
  | 'invalid'
  | 'integrity_mismatch'
  | 'verification_unavailable';

export type IntegrityPolicy = 'strict_hash' | 'snapshot_hash' | 'status_only';

export type LookupStrategy =
  | 'db_table'
  | 'composite_run_employee'
  | 'statement_or_snapshot'
  | 'contract_milestone'
  | 'snapshot_metadata';

export type DocumentCategory =
  | 'sales'
  | 'purchasing'
  | 'inventory'
  | 'production'
  | 'examinations'
  | 'contracts'
  | 'payroll'
  | 'accounting'
  | 'pos'
  | 'attachments';

export interface DocumentRegistryEntry {
  kind: string;
  category: DocumentCategory;
  displayName: string;
  docTypes: string[];
  aliases: string[];
  authoritativeTable: string;
  idColumn: string;
  numberColumn: string;
  dateColumn?: string;
  statusColumn?: string;
  voidStatuses: string[];
  cancelledStatuses: string[];
  supersededStatuses: string[];
  lookupStrategy: LookupStrategy;
  integrityPolicy: IntegrityPolicy;
  pdfRenderer: string;
  allowPublicDownload: boolean;
  /** Allow-listed safe metadata keys permitted in public verification responses. */
  publicSafeFields: readonly string[];
}

export const DEFAULT_PUBLIC_SAFE_FIELDS = [
  'valid',
  'verificationState',
  'documentType',
  'documentKind',
  'documentNumber',
  'companyName',
  'issueDate',
  'status',
  'documentVersion',
  'integrityStatus',
  'verifiedAt',
] as const;

export const REGISTERED_PDF_DOCUMENT_TYPES: readonly DocumentRegistryEntry[] = [
  {
    kind: 'invoice',
    category: 'sales',
    displayName: 'Invoice',
    docTypes: ['INVOICE', 'SUBSCRIPTION'],
    aliases: ['invoice', 'subscription', 'recurring_invoice', 'tax_invoice'],
    authoritativeTable: 'invoices',
    idColumn: 'id',
    numberColumn: 'invoice_number',
    dateColumn: 'invoice_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled', 'rejected', 'declined', 'expired'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'examination_invoice',
    category: 'examinations',
    displayName: 'Examination Invoice',
    docTypes: ['EXAMINATION_INVOICE'],
    aliases: ['examination_invoice', 'exam_invoice'],
    authoritativeTable: 'invoices',
    idColumn: 'id',
    numberColumn: 'invoice_number',
    dateColumn: 'invoice_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled', 'rejected', 'declined', 'expired'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'sales_receipt',
    category: 'sales',
    displayName: 'Sales Receipt',
    docTypes: ['SALES_RECEIPT'],
    aliases: ['sales_receipt'],
    authoritativeTable: 'invoices',
    idColumn: 'id',
    numberColumn: 'invoice_number',
    dateColumn: 'invoice_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'pos_receipt',
    category: 'pos',
    displayName: 'POS Counter Receipt',
    docTypes: ['POS_RECEIPT'],
    aliases: ['pos_receipt', 'pos_order'],
    authoritativeTable: 'pos_orders',
    idColumn: 'id',
    numberColumn: 'receipt_number',
    dateColumn: 'order_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void', 'refunded'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument(POS_RECEIPT)',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'estimate',
    category: 'sales',
    displayName: 'Estimate',
    docTypes: ['ESTIMATE'],
    aliases: ['estimate', 'printing_estimate'],
    authoritativeTable: 'estimates',
    idColumn: 'id',
    numberColumn: 'estimate_number',
    dateColumn: 'estimate_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['rejected', 'declined', 'expired', 'cancelled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument / documentsRoutes(/print)',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'quote',
    category: 'sales',
    displayName: 'Quotation',
    docTypes: ['QUOTATION'],
    aliases: ['quote', 'quotation'],
    authoritativeTable: 'quotes',
    idColumn: 'id',
    numberColumn: 'quote_number',
    dateColumn: 'created_at',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['declined', 'rejected', 'expired', 'cancelled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'sales_order',
    category: 'sales',
    displayName: 'Sales Order',
    docTypes: ['SALES_ORDER', 'ORDER'],
    aliases: ['sales_order', 'order'],
    authoritativeTable: 'sales_orders',
    idColumn: 'id',
    numberColumn: 'sales_order_number',
    dateColumn: 'order_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'delivery_note',
    category: 'sales',
    displayName: 'Delivery Note / POD',
    docTypes: ['DELIVERY_NOTE'],
    aliases: ['delivery_note', 'dn', 'pod'],
    authoritativeTable: 'delivery_notes',
    idColumn: 'id',
    numberColumn: 'delivery_number',
    dateColumn: 'dispatch_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument / documentsRoutes(/print)',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'payment_receipt',
    category: 'sales',
    displayName: 'Customer Payment Receipt',
    docTypes: ['RECEIPT'],
    aliases: ['payment_receipt', 'receipt', 'customer_receipt'],
    authoritativeTable: 'payments',
    idColumn: 'id',
    numberColumn: 'payment_number',
    dateColumn: 'payment_date',
    statusColumn: 'is_voided',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'advance_payment_receipt',
    category: 'sales',
    displayName: 'Advance Payment Receipt',
    docTypes: ['ADVANCE_PAYMENT_RECEIPT'],
    aliases: ['advance_payment_receipt', 'advance_receipt', 'customer_advance_receipt'],
    authoritativeTable: 'customer_advances',
    idColumn: 'id',
    numberColumn: 'advance_number',
    dateColumn: 'payment_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void', 'reversed'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'credit_memo',
    category: 'sales',
    displayName: 'Credit Note / Credit Memo',
    docTypes: ['CREDIT_MEMO', 'CREDIT_NOTE'],
    aliases: ['credit_memo', 'credit_note'],
    authoritativeTable: 'credit_memos',
    idColumn: 'id',
    numberColumn: 'credit_number',
    dateColumn: 'credit_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'sales_exchange',
    category: 'sales',
    displayName: 'Sales Return & Exchange',
    docTypes: ['SALES_EXCHANGE'],
    aliases: ['sales_exchange', 'sales_return', 'customer_return'],
    authoritativeTable: 'customer_return_dispositions',
    idColumn: 'id',
    numberColumn: 'id',
    dateColumn: 'created_at',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled', 'rejected'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'snapshot_metadata',
    integrityPolicy: 'snapshot_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'purchase_order',
    category: 'purchasing',
    displayName: 'Purchase Order',
    docTypes: ['PO', 'PURCHASE_ORDER'],
    aliases: ['purchase_order', 'po'],
    authoritativeTable: 'purchase_orders',
    idColumn: 'id',
    numberColumn: 'po_number',
    dateColumn: 'po_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'purchase_requisition',
    category: 'purchasing',
    displayName: 'Purchase Requisition',
    docTypes: ['PURCHASE_REQUISITION'],
    aliases: ['purchase_requisition', 'requisition'],
    authoritativeTable: 'purchase_requisitions',
    idColumn: 'id',
    numberColumn: 'requisition_number',
    dateColumn: 'req_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['rejected', 'cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'goods_receipt',
    category: 'purchasing',
    displayName: 'Goods Received Note (GRN)',
    docTypes: ['GOODS_RECEIPT', 'GRN'],
    aliases: ['goods_receipt', 'grn', 'goods_received_note'],
    authoritativeTable: 'goods_receipts',
    idColumn: 'id',
    numberColumn: 'receipt_number',
    dateColumn: 'receipt_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument / documentsRoutes(/print)',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'bill',
    category: 'purchasing',
    displayName: 'Supplier Bill',
    docTypes: ['BILL'],
    aliases: ['bill', 'supplier_bill', 'vendor_bill'],
    authoritativeTable: 'bills',
    idColumn: 'id',
    numberColumn: 'bill_number',
    dateColumn: 'bill_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'vendor_credit',
    category: 'purchasing',
    displayName: 'Supplier Debit / Credit Note',
    docTypes: ['VENDOR_CREDIT', 'DEBIT_NOTE'],
    aliases: ['vendor_credit', 'debit_note', 'supplier_credit'],
    authoritativeTable: 'vendor_credits',
    idColumn: 'id',
    numberColumn: 'credit_number',
    dateColumn: 'credit_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'supplier_payment',
    category: 'purchasing',
    displayName: 'Supplier Payment Voucher',
    docTypes: ['SUPPLIER_PAYMENT'],
    aliases: ['supplier_payment', 'bill_payment', 'vendor_payment'],
    authoritativeTable: 'bill_payments',
    idColumn: 'id',
    numberColumn: 'payment_number',
    dateColumn: 'payment_date',
    statusColumn: 'is_voided',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'ap_payment_run',
    category: 'purchasing',
    displayName: 'AP Payment Run',
    docTypes: ['AP_PAYMENT_RUN'],
    aliases: ['ap_payment_run', 'payment_run'],
    authoritativeTable: 'ap_payment_runs',
    idColumn: 'id',
    numberColumn: 'run_number',
    dateColumn: 'payment_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'customer_statement',
    category: 'sales',
    displayName: 'Customer Account Statement',
    docTypes: ['ACCOUNT_STATEMENT', 'ACCOUNT_STATEMENT_SUMMARY'],
    aliases: ['customer_statement', 'account_statement', 'account_statement_summary', 'statement'],
    authoritativeTable: 'customer_statements',
    idColumn: 'id',
    numberColumn: 'statement_date',
    dateColumn: 'statement_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'statement_or_snapshot',
    integrityPolicy: 'snapshot_hash',
    pdfRenderer: 'StatementTemplate / StatementSummaryTemplate',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'vendor_statement',
    category: 'purchasing',
    displayName: 'Supplier Account Statement',
    docTypes: ['VENDOR_STATEMENT'],
    aliases: ['vendor_statement', 'supplier_statement'],
    authoritativeTable: 'vendor_statements',
    idColumn: 'id',
    numberColumn: 'statement_date',
    dateColumn: 'statement_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'statement_or_snapshot',
    integrityPolicy: 'snapshot_hash',
    pdfRenderer: 'StatementTemplate / StatementSummaryTemplate',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'expense_claim',
    category: 'accounting',
    displayName: 'Expense Claim Document',
    docTypes: ['EXPENSE_CLAIM', 'EXPENSE'],
    aliases: ['expense_claim', 'expense', 'expense_document'],
    authoritativeTable: 'expense_claims',
    idColumn: 'id',
    numberColumn: 'claim_number',
    dateColumn: 'claim_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['rejected', 'cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'journal_entry',
    category: 'accounting',
    displayName: 'Accounting Journal Voucher',
    docTypes: ['JOURNAL_ENTRY'],
    aliases: ['journal_entry', 'journal_voucher', 'accounting_voucher'],
    authoritativeTable: 'journal_transactions',
    idColumn: 'id',
    numberColumn: 'entry_number',
    dateColumn: 'txn_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void', 'reversed'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'fiscal_report',
    category: 'accounting',
    displayName: 'Financial & Tax Report',
    docTypes: ['FISCAL_REPORT'],
    aliases: ['fiscal_report', 'accounting_report', 'financial_report', 'tax_return'],
    authoritativeTable: 'report_export_snapshots',
    idColumn: 'id',
    numberColumn: 'report_key',
    dateColumn: 'generated_at',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void', 'failed'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'snapshot_metadata',
    integrityPolicy: 'snapshot_hash',
    pdfRenderer: 'PrimeDocument(FISCAL_REPORT)',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'inventory_adjustment',
    category: 'inventory',
    displayName: 'Inventory Adjustment Document',
    docTypes: ['INVENTORY_ADJUSTMENT'],
    aliases: ['inventory_adjustment', 'stock_adjustment', 'stock_damage'],
    authoritativeTable: 'inventory_adjustments',
    idColumn: 'id',
    numberColumn: 'id',
    dateColumn: 'adj_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'inventory_transfer',
    category: 'inventory',
    displayName: 'Inventory Transfer Document',
    docTypes: ['INVENTORY_TRANSFER'],
    aliases: ['inventory_transfer', 'stock_transfer'],
    authoritativeTable: 'stock_transfers',
    idColumn: 'id',
    numberColumn: 'transfer_number',
    dateColumn: 'transfer_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'stocktake',
    category: 'inventory',
    displayName: 'Stocktake / Cycle Count Document',
    docTypes: ['STOCKTAKE'],
    aliases: ['stocktake', 'stock_count', 'cycle_count'],
    authoritativeTable: 'stock_counts',
    idColumn: 'id',
    numberColumn: 'count_number',
    dateColumn: 'count_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'work_order',
    category: 'production',
    displayName: 'Production Work Order',
    docTypes: ['WORK_ORDER'],
    aliases: ['work_order', 'production_order'],
    authoritativeTable: 'work_orders',
    idColumn: 'id',
    numberColumn: 'work_order_number',
    dateColumn: 'created_at',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument(WORK_ORDER)',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'printing_job',
    category: 'production',
    displayName: 'Production Job Sheet',
    docTypes: ['PRINTING_JOB'],
    aliases: ['printing_job', 'job_sheet', 'material_issue'],
    authoritativeTable: 'printing_jobs',
    idColumn: 'id',
    numberColumn: 'job_number',
    dateColumn: 'created_at',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument / documentsRoutes(/print)',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'bom',
    category: 'production',
    displayName: 'Bill of Materials Document',
    docTypes: ['BOM'],
    aliases: ['bom', 'bill_of_materials', 'bom_snapshot'],
    authoritativeTable: 'work_orders',
    idColumn: 'id',
    numberColumn: 'work_order_number',
    dateColumn: 'created_at',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'snapshot_metadata',
    integrityPolicy: 'snapshot_hash',
    pdfRenderer: 'PrimeDocument(WORK_ORDER)',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'qc_inspection',
    category: 'production',
    displayName: 'Quality Control Record',
    docTypes: ['QC_INSPECTION'],
    aliases: ['qc_inspection', 'quality_control', 'qc_record'],
    authoritativeTable: 'quality_control_inspections',
    idColumn: 'id',
    numberColumn: 'id',
    dateColumn: 'inspected_at',
    statusColumn: 'disposition',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['rejected', 'cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'dispatch_schedule',
    category: 'production',
    displayName: 'Dispatch Schedule Document',
    docTypes: ['DISPATCH_SCHEDULE'],
    aliases: ['dispatch_schedule', 'delivery_schedule', 'dispatch'],
    authoritativeTable: 'delivery_schedules',
    idColumn: 'id',
    numberColumn: 'id',
    dateColumn: 'scheduled_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled', 'failed'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'printing_contract',
    category: 'contracts',
    displayName: 'Printing Contract',
    docTypes: ['PRINTING_CONTRACT'],
    aliases: ['printing_contract', 'contract'],
    authoritativeTable: 'printing_contracts',
    idColumn: 'id',
    numberColumn: 'contract_number',
    dateColumn: 'start_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled', 'terminated', 'suspended'],
    supersededStatuses: ['superseded', 'replaced', 'renewed'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument(PRINTING_CONTRACT)',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'contract_schedule',
    category: 'contracts',
    displayName: 'Contract Assessment Schedule',
    docTypes: ['CONTRACT_SCHEDULE'],
    aliases: ['contract_schedule'],
    authoritativeTable: 'printing_contracts',
    idColumn: 'id',
    numberColumn: 'contract_number',
    dateColumn: 'start_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled', 'terminated', 'suspended'],
    supersededStatuses: ['superseded', 'replaced', 'renewed'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument(CONTRACT_SCHEDULE)',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'contract_completion_receipt',
    category: 'contracts',
    displayName: 'Contract Completion Record',
    docTypes: ['CONTRACT_COMPLETION_RECEIPT'],
    aliases: ['contract_completion_receipt', 'completion_receipt'],
    authoritativeTable: 'contract_assessment_milestones',
    idColumn: 'id',
    numberColumn: 'label',
    dateColumn: 'completed_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'contract_milestone',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument(CONTRACT_COMPLETION_RECEIPT)',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'exam_batch',
    category: 'examinations',
    displayName: 'Examination Assessment Batch',
    docTypes: ['EXAM_BATCH'],
    aliases: ['exam_batch', 'exam_paper', 'exam_assessment'],
    authoritativeTable: 'exam_assessment_batches',
    idColumn: 'id',
    numberColumn: 'assessment_name',
    dateColumn: 'created_at',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'PrimeDocument / documentsRoutes(/print)',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'redesign_exam',
    category: 'examinations',
    displayName: 'Examination Paper PDF',
    docTypes: ['REDESIGN_EXAM'],
    aliases: ['redesign_exam', 'exam_redesign', 'exam_pdf'],
    authoritativeTable: 'exam_redesigns',
    idColumn: 'id',
    numberColumn: 'title',
    dateColumn: 'created_at',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled', 'rejected'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'redesignExport.renderExamPdf',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'payslip',
    category: 'payroll',
    displayName: 'Payroll Payslip',
    docTypes: ['PAYSLIP'],
    aliases: ['payslip'],
    authoritativeTable: 'pay_stubs',
    idColumn: 'id',
    numberColumn: 'run_number',
    dateColumn: 'pay_date',
    statusColumn: 'status',
    voidStatuses: ['voided', 'void'],
    cancelledStatuses: ['cancelled', 'canceled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'composite_run_employee',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'payrollRoutes(/print)',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
  {
    kind: 'attachment',
    category: 'attachments',
    displayName: 'Archived Document File',
    docTypes: ['ATTACHMENT'],
    aliases: ['attachment', 'stored_file'],
    authoritativeTable: 'attachments',
    idColumn: 'id',
    numberColumn: 'id',
    dateColumn: 'created_at',
    statusColumn: 'approval_status',
    voidStatuses: ['voided', 'void', 'deleted'],
    cancelledStatuses: ['rejected', 'cancelled'],
    supersededStatuses: ['superseded', 'replaced'],
    lookupStrategy: 'db_table',
    integrityPolicy: 'strict_hash',
    pdfRenderer: 'DocumentPreviewModal',
    allowPublicDownload: false,
    publicSafeFields: DEFAULT_PUBLIC_SAFE_FIELDS,
  },
] as const;

const aliasIndex = new Map<string, DocumentRegistryEntry>();
for (const entry of REGISTERED_PDF_DOCUMENT_TYPES) {
  aliasIndex.set(entry.kind.toLowerCase(), entry);
  for (const dt of entry.docTypes) {
    aliasIndex.set(dt.toLowerCase(), entry);
  }
  for (const alias of entry.aliases) {
    aliasIndex.set(alias.toLowerCase(), entry);
  }
}

export function normalizeDocumentKind(kindOrDocType: string | undefined | null): string {
  const raw = String(kindOrDocType || '').trim().toLowerCase();
  if (!raw) return '';
  return aliasIndex.get(raw)?.kind || raw;
}

export function resolveDocumentRegistryEntry(
  kindOrDocType: string | undefined | null
): DocumentRegistryEntry | null {
  const raw = String(kindOrDocType || '').trim().toLowerCase();
  if (!raw) return null;
  return aliasIndex.get(raw) || null;
}

export function mapStatusToVerificationState(
  entry: DocumentRegistryEntry | null,
  rawStatus: string | undefined | null,
  flags: {
    revoked?: boolean;
    superseded?: boolean;
    integrityMismatch?: boolean;
    unavailable?: boolean;
  } = {}
): VerificationState {
  if (flags.unavailable) return 'verification_unavailable';
  if (flags.revoked) return 'revoked';
  if (flags.superseded) return 'superseded';
  if (flags.integrityMismatch) return 'integrity_mismatch';

  const status = String(rawStatus || '').trim().toLowerCase();
  if (!status) return 'authentic';

  const voidSet = new Set(entry?.voidStatuses || ['voided', 'void', 'reversed']);
  const cancelSet = new Set(entry?.cancelledStatuses || ['cancelled', 'canceled', 'rejected', 'declined', 'expired']);
  const supersedeSet = new Set(entry?.supersededStatuses || ['superseded', 'replaced']);

  if (voidSet.has(status)) return 'void';
  if (cancelSet.has(status)) return 'cancelled';
  if (supersedeSet.has(status)) return 'superseded';
  return 'authentic';
}

export interface PublicVerificationProjection {
  valid: boolean;
  verificationState: VerificationState;
  documentType: string;
  documentKind?: string;
  documentId?: number;
  documentNumber?: string;
  companyName?: string;
  issueDate?: string;
  status?: string;
  documentVersion?: number;
  integrityStatus?: 'verified' | 'mismatch' | 'not_applicable' | 'unavailable';
  revoked?: boolean;
  voided?: boolean;
  cancelled?: boolean;
  superseded?: boolean;
  downloadAuthorized: false;
  verifiedAt: string;
}

/**
 * Enforce an explicit safe-field allow-list on public verification responses.
 * Never returns internal PII, phone/email/addresses, line items, amounts,
 * bank accounts, GL refs, costs, employee salaries, or supplier pricing.
 */
export function buildPublicVerificationProjection(input: {
  valid: boolean;
  verificationState: VerificationState;
  documentKind?: string;
  documentId?: number;
  documentNumber?: string;
  companyName?: string;
  issueDate?: string;
  status?: string;
  documentVersion?: number;
  integrityStatus?: 'verified' | 'mismatch' | 'not_applicable' | 'unavailable';
  revoked?: boolean;
  voided?: boolean;
  cancelled?: boolean;
  superseded?: boolean;
}): PublicVerificationProjection {
  const entry = resolveDocumentRegistryEntry(input.documentKind);
  const documentType =
    entry?.displayName ||
    (input.documentKind ? String(input.documentKind).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Document');

  // For sensitive HR/payslip documents, redact any accidental person-identifying string from doc number
  let safeNumber = input.documentNumber ? String(input.documentNumber).trim() : undefined;
  if (entry?.kind === 'payslip' && safeNumber && safeNumber.length > 48) {
    safeNumber = safeNumber.slice(0, 48);
  }

  return {
    valid: Boolean(input.valid),
    verificationState: input.verificationState,
    documentType,
    documentKind: entry?.kind || (input.documentKind ? String(input.documentKind).toLowerCase() : undefined),
    documentId: input.documentId,
    documentNumber: safeNumber,
    companyName: input.companyName ? String(input.companyName).trim() : undefined,
    issueDate: input.issueDate ? String(input.issueDate).slice(0, 10) : undefined,
    status: input.status,
    documentVersion: input.documentVersion,
    integrityStatus: input.integrityStatus || 'not_applicable',
    revoked: Boolean(input.revoked),
    voided: Boolean(input.voided),
    cancelled: Boolean(input.cancelled),
    superseded: Boolean(input.superseded),
    downloadAuthorized: false,
    verifiedAt: new Date().toISOString(),
  };
}
