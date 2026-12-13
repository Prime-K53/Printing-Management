import ExcelJS from 'exceljs';
import type { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import {
  AccountingError,
  ALL_ACCOUNT_TYPES,
  ALL_DETAIL_TYPES,
  createAccount,
  postJournalEntry,
  updateAccount,
  type AccountType,
  type ActorContext,
  type LedgerBasis,
} from './accountingEngine.ts';
import { createCustomer, updateCustomer } from './salesService.ts';
import { createVendor, updateVendor } from './purchasingService.ts';
import { updateInventoryItem } from './inventoryService.ts';
import { createLotOnReceipt } from './fifoLotService.ts';
import { createExamBatch } from './printingRecordsService.ts';
import { formatDecimal4, parseDecimal4 } from '../lib/decimal.ts';
import { formatDecimal6, parseDecimal6 } from './commercialHelpers.ts';

export type ExcelMasterEntity =
  | 'customers'
  | 'vendors'
  | 'inventory'
  | 'accounts'
  | 'journals'
  | 'exams'
  | 'invoices'
  | 'bills';
export type DuplicateMode = 'skip' | 'update';

const IMPORTABLE_ENTITIES = new Set<ExcelMasterEntity>([
  'customers',
  'vendors',
  'inventory',
  'accounts',
  'journals',
  'exams',
]);

export interface ExcelPreviewRow {
  rowNumber: number;
  identifier: string;
  label: string;
  secondary?: string;
  action: 'create' | 'update' | 'skip' | 'error';
  matchedId?: number;
  reason?: string;
  errors: string[];
}

export interface ExcelPreviewResult {
  entity: ExcelMasterEntity;
  sheetName: string;
  totalRows: number;
  createCount: number;
  updateCount: number;
  skipCount: number;
  errorCount: number;
  warnings: string[];
  rows: ExcelPreviewRow[];
}

export interface ExcelImportResult {
  entity: ExcelMasterEntity;
  totalRows: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: Array<{ rowNumber: number; identifier: string; message: string }>;
}

export const MAX_EXCEL_BYTES = 4 * 1024 * 1024; // 4 MB decoded
export const MAX_EXCEL_ROWS = 2000;

const VALID_CUSTOMER_TYPES = new Set(['school', 'corporate', 'individual', 'government', 'nonprofit']);
const VALID_VENDOR_CATEGORIES = new Set(['goods', 'services', 'logistics', 'utilities', 'contractor', 'other']);
const VALID_ITEM_TYPES = new Set(['raw_material', 'stationery', 'printed_product', 'printing_service']);

const HEADER_FILL: ExcelJS.FillPattern = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF0068C9' },
};

const ZEBRA_FILL: ExcelJS.FillPattern = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF8FAFC' },
};

const HEADER_FONT: Partial<ExcelJS.Font> = {
  name: 'Calibri',
  size: 11,
  bold: true,
  color: { argb: 'FFFFFFFF' },
};

const BODY_FONT: Partial<ExcelJS.Font> = {
  name: 'Calibri',
  size: 10,
  color: { argb: 'FF0F172A' },
};

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
};

/** Neutralise spreadsheet formula injection on exported string values. */
export function safeExcelText(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (!str) return '';
  return /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
}

export function isValidEntity(raw: unknown): raw is ExcelMasterEntity {
  return (
    raw === 'customers' ||
    raw === 'vendors' ||
    raw === 'inventory' ||
    raw === 'accounts' ||
    raw === 'journals' ||
    raw === 'exams' ||
    raw === 'invoices' ||
    raw === 'bills'
  );
}

export function isImportableEntity(entity: ExcelMasterEntity): boolean {
  return IMPORTABLE_ENTITIES.has(entity);
}

export function decodeBase64Workbook(base64Raw: unknown): Buffer {
  if (typeof base64Raw !== 'string' || !base64Raw.trim()) {
    throw new AccountingError(400, 'An .xlsx file payload is required', 'MISSING_FILE');
  }
  const stripped = base64Raw.includes(',') ? base64Raw.split(',').pop() || '' : base64Raw;
  const cleaned = stripped.replace(/\s+/g, '');
  const approxBytes = Math.floor((cleaned.length * 3) / 4);
  if (approxBytes > MAX_EXCEL_BYTES) {
    throw new AccountingError(
      413,
      `Excel file exceeds the ${Math.round(MAX_EXCEL_BYTES / (1024 * 1024))} MB upload limit`,
      'FILE_TOO_LARGE'
    );
  }
  const buf = Buffer.from(cleaned, 'base64');
  if (buf.length === 0) {
    throw new AccountingError(400, 'Uploaded Excel file is empty', 'EMPTY_FILE');
  }
  if (buf.length > MAX_EXCEL_BYTES) {
    throw new AccountingError(
      413,
      `Excel file exceeds the ${Math.round(MAX_EXCEL_BYTES / (1024 * 1024))} MB upload limit`,
      'FILE_TOO_LARGE'
    );
  }
  // Verify ZIP local file header magic bytes (PK\x03\x04) for .xlsx OOXML
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b || buf[2] !== 0x03 || buf[3] !== 0x04) {
    throw new AccountingError(
      400,
      'Invalid file format. Please upload a valid .xlsx Excel workbook.',
      'INVALID_XLSX'
    );
  }
  return buf;
}

function normalizeHeader(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\*/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function cellToString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === 'object') {
    if ('text' in val && typeof (val as any).text === 'string') return (val as any).text.trim();
    if ('result' in val && (val as any).result != null) return String((val as any).result).trim();
    if ('richText' in val && Array.isArray((val as any).richText)) {
      return (val as any).richText.map((r: any) => String(r?.text || '')).join('').trim();
    }
  }
  return String(val).trim();
}

function parseBool(raw: string, fallback = false): boolean {
  const v = raw.trim().toLowerCase();
  if (!v) return fallback;
  if (['yes', 'true', '1', 'y', 'active'].includes(v)) return true;
  if (['no', 'false', '0', 'n', 'inactive'].includes(v)) return false;
  return fallback;
}

function parseOptionalNumber(raw: string): { ok: boolean; value: number | null } {
  const s = raw.replace(/,/g, '').trim();
  if (!s) return { ok: true, value: null };
  const n = Number(s);
  if (!Number.isFinite(n)) return { ok: false, value: null };
  return { ok: true, value: n };
}

function styleWorksheet(ws: ExcelJS.Worksheet, columns: Array<{ header: string; key: string; width: number; numFmt?: string }>) {
  ws.columns = columns.map(c => ({ header: c.header, key: c.key, width: c.width }));
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: columns.length },
  };
  const headerRow = ws.getRow(1);
  headerRow.height = 24;
  headerRow.eachCell(cell => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: false };
  });
  columns.forEach((col, i) => {
    if (col.numFmt) {
      ws.getColumn(i + 1).numFmt = col.numFmt;
    }
  });
}

function styleDataRows(ws: ExcelJS.Worksheet) {
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    row.height = 20;
    const isEven = r % 2 === 0;
    row.eachCell({ includeEmpty: true }, cell => {
      cell.font = BODY_FONT;
      cell.border = THIN_BORDER;
      if (isEven) cell.fill = ZEBRA_FILL;
      cell.alignment = {
        vertical: 'middle',
        horizontal: typeof cell.value === 'number' ? 'right' : 'left',
      };
    });
  }
}

function addInstructionsSheet(
  wb: ExcelJS.Workbook,
  title: string,
  notes: Array<[string, string]>
) {
  const ws = wb.addWorksheet('Instructions');
  ws.columns = [
    { header: 'Field / Rule', key: 'field', width: 28 },
    { header: 'Guidance & Valid Values', key: 'desc', width: 72 },
  ];
  const header = ws.getRow(1);
  header.height = 24;
  header.eachCell(cell => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });
  ws.addRow({ field: 'Template', desc: title });
  for (const [field, desc] of notes) {
    ws.addRow({ field, desc });
  }
  styleDataRows(ws);
}

// ---------------------------------------------------------------------------
// Column definitions
// ---------------------------------------------------------------------------

const CUSTOMER_COLUMNS = [
  { header: 'Customer Code', key: 'customerCode', width: 16 },
  { header: 'Company Name *', key: 'companyName', width: 30 },
  { header: 'Contact Name', key: 'name', width: 24 },
  { header: 'Customer Type', key: 'customerType', width: 16 },
  { header: 'Email', key: 'email', width: 28 },
  { header: 'Phone', key: 'phone', width: 18 },
  { header: 'Billing Address', key: 'billingAddress', width: 30 },
  { header: 'Shipping Address', key: 'shippingAddress', width: 30 },
  { header: 'Terms', key: 'terms', width: 14 },
  { header: 'Currency', key: 'currencyCode', width: 11 },
  { header: 'Credit Limit', key: 'creditLimit', width: 15, numFmt: '#,##0.00' },
  { header: 'Tax Exempt', key: 'isTaxExempt', width: 12 },
  { header: 'Tax Reg #', key: 'taxRegistrationNumber', width: 18 },
  { header: 'Balance', key: 'balance', width: 15, numFmt: '#,##0.00' },
  { header: 'Status', key: 'status', width: 12 },
  { header: 'Notes', key: 'notes', width: 32 },
];

const VENDOR_COLUMNS = [
  { header: 'Vendor Code', key: 'vendorCode', width: 16 },
  { header: 'Company Name *', key: 'companyName', width: 30 },
  { header: 'Contact Name', key: 'name', width: 24 },
  { header: 'Category', key: 'vendorCategory', width: 15 },
  { header: 'Email', key: 'email', width: 28 },
  { header: 'Phone', key: 'phone', width: 18 },
  { header: 'Address', key: 'address', width: 30 },
  { header: 'Tax ID', key: 'taxId', width: 18 },
  { header: 'Terms', key: 'terms', width: 14 },
  { header: 'Currency', key: 'currencyCode', width: 11 },
  { header: 'Preferred', key: 'isPreferred', width: 11 },
  { header: '1099 Eligible', key: 'is1099Eligible', width: 13 },
  { header: 'Bank Name', key: 'bankName', width: 20 },
  { header: 'Bank Account Name', key: 'bankAccountName', width: 24 },
  { header: 'Bank Account #', key: 'bankAccountNumber', width: 20 },
  { header: 'Bank Branch', key: 'bankBranch', width: 18 },
  { header: 'Balance', key: 'balance', width: 15, numFmt: '#,##0.00' },
  { header: 'Status', key: 'status', width: 12 },
  { header: 'Notes', key: 'notes', width: 32 },
];

const INVENTORY_COLUMNS = [
  { header: 'SKU *', key: 'sku', width: 18 },
  { header: 'Item Name *', key: 'name', width: 32 },
  { header: 'Item Type *', key: 'itemType', width: 18 },
  { header: 'Description', key: 'description', width: 34 },
  { header: 'Barcode', key: 'barcode', width: 18 },
  { header: 'Purchase Unit', key: 'purchaseUnit', width: 14 },
  { header: 'Usage Unit', key: 'usageUnit', width: 14 },
  { header: 'Conversion Factor', key: 'conversionFactor', width: 17, numFmt: '#,##0.####' },
  { header: 'Unit Cost', key: 'unitCost', width: 14, numFmt: '#,##0.00' },
  { header: 'Sales Price', key: 'salesPrice', width: 14, numFmt: '#,##0.00' },
  { header: 'On Hand', key: 'onHand', width: 13, numFmt: '#,##0.##' },
  { header: 'Reorder Point', key: 'reorderPoint', width: 14, numFmt: '#,##0.##' },
  { header: 'Location', key: 'location', width: 16 },
  { header: 'Active', key: 'isActive', width: 10 },
];

const ACCOUNT_COLUMNS = [
  { header: 'Code', key: 'code', width: 14 },
  { header: 'Account Name *', key: 'name', width: 30 },
  { header: 'Account Type *', key: 'accountType', width: 22 },
  { header: 'Detail Type', key: 'detailType', width: 22 },
  { header: 'Parent Code', key: 'parentCode', width: 14 },
  { header: 'Description', key: 'description', width: 34 },
  { header: 'Normal Balance', key: 'normalBalance', width: 15 },
  { header: 'Contra', key: 'isContra', width: 10 },
  { header: 'Active', key: 'isActive', width: 10 },
  { header: 'Balance', key: 'balance', width: 16, numFmt: '#,##0.00' },
];

const JOURNAL_COLUMNS = [
  { header: 'Entry #', key: 'entryNumber', width: 16 },
  { header: 'Txn Date *', key: 'txnDate', width: 13 },
  { header: 'Reference *', key: 'reference', width: 18 },
  { header: 'Description *', key: 'description', width: 32 },
  { header: 'Account Code *', key: 'accountCode', width: 16 },
  { header: 'Account Name', key: 'accountName', width: 28 },
  { header: 'Line Description', key: 'lineDescription', width: 28 },
  { header: 'Debit', key: 'debit', width: 15, numFmt: '#,##0.00' },
  { header: 'Credit', key: 'credit', width: 15, numFmt: '#,##0.00' },
  { header: 'Basis', key: 'basis', width: 11 },
  { header: 'Adjusting', key: 'isAdjusting', width: 11 },
  { header: 'Source', key: 'sourceType', width: 16 },
  { header: 'Status', key: 'status', width: 12 },
];

const EXAM_COLUMNS = [
  { header: 'School Code', key: 'schoolCode', width: 16 },
  { header: 'School Name *', key: 'schoolName', width: 28 },
  { header: 'Assessment Name *', key: 'assessmentName', width: 26 },
  { header: 'Class Name *', key: 'className', width: 18 },
  { header: 'Learners *', key: 'learnersCount', width: 12, numFmt: '#,##0' },
  { header: 'Price / Learner', key: 'pricePerLearner', width: 16, numFmt: '#,##0.00' },
  { header: 'Due Date', key: 'dueDate', width: 13 },
  { header: 'Priority', key: 'priority', width: 12 },
  { header: 'Subject Name *', key: 'subjectName', width: 22 },
  { header: 'Pages *', key: 'pages', width: 10, numFmt: '#,##0' },
  { header: 'Copies *', key: 'copies', width: 10, numFmt: '#,##0' },
  { header: 'Print Side', key: 'printSide', width: 14 },
  { header: 'Binding', key: 'bindingType', width: 16 },
  { header: 'Paper SKU', key: 'paperSku', width: 16 },
  { header: 'Toner SKU', key: 'tonerSku', width: 16 },
  { header: 'Production Date', key: 'productionDate', width: 15 },
  { header: 'Job #', key: 'jobNumber', width: 14 },
  { header: 'Status', key: 'status', width: 13 },
];

const INVOICE_COLUMNS = [
  { header: 'Invoice #', key: 'invoiceNumber', width: 18 },
  { header: 'Type', key: 'docType', width: 15 },
  { header: 'Customer Code', key: 'customerCode', width: 16 },
  { header: 'Customer Name', key: 'customerName', width: 30 },
  { header: 'Invoice Date', key: 'invoiceDate', width: 13 },
  { header: 'Due Date', key: 'dueDate', width: 13 },
  { header: 'Terms', key: 'terms', width: 14 },
  { header: 'PO #', key: 'poNumber', width: 16 },
  { header: 'Currency', key: 'currencyCode', width: 10 },
  { header: 'Subtotal', key: 'subtotal', width: 15, numFmt: '#,##0.00' },
  { header: 'Tax', key: 'taxAmount', width: 14, numFmt: '#,##0.00' },
  { header: 'Total', key: 'total', width: 15, numFmt: '#,##0.00' },
  { header: 'Cost', key: 'totalCost', width: 15, numFmt: '#,##0.00' },
  { header: 'Gross Profit', key: 'grossProfit', width: 15, numFmt: '#,##0.00' },
  { header: 'Amount Paid', key: 'amountPaid', width: 15, numFmt: '#,##0.00' },
  { header: 'Balance Due', key: 'balanceDue', width: 15, numFmt: '#,##0.00' },
  { header: 'Status', key: 'status', width: 12 },
];

const BILL_COLUMNS = [
  { header: 'Bill #', key: 'billNumber', width: 18 },
  { header: 'Vendor Code', key: 'vendorCode', width: 16 },
  { header: 'Vendor Name', key: 'vendorName', width: 30 },
  { header: 'Bill Date', key: 'billDate', width: 13 },
  { header: 'Due Date', key: 'dueDate', width: 13 },
  { header: 'Terms', key: 'terms', width: 14 },
  { header: 'Currency', key: 'currencyCode', width: 10 },
  { header: 'Total', key: 'total', width: 15, numFmt: '#,##0.00' },
  { header: 'Amount Paid', key: 'amountPaid', width: 15, numFmt: '#,##0.00' },
  { header: 'Balance Due', key: 'balanceDue', width: 15, numFmt: '#,##0.00' },
  { header: 'Status', key: 'status', width: 12 },
  { header: 'Memo', key: 'memo', width: 32 },
];

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export async function exportMasterDataWorkbook(
  tx: Transaction,
  companyId: number,
  entity: ExcelMasterEntity
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Prime Printing ERP';
  wb.created = new Date();

  if (entity === 'customers') {
    const ws = wb.addWorksheet('Customers');
    styleWorksheet(ws, CUSTOMER_COLUMNS);
    const res = await tx.query<any>(
      `SELECT customer_code, company_name, name, customer_type, email, phone,
              billing_address, shipping_address, terms_label, currency_code,
              credit_limit::text, is_tax_exempt, tax_registration_number,
              balance::text, customer_status, notes
         FROM customers
        WHERE company_id = $1
        ORDER BY LOWER(COALESCE(company_name, name)) ASC, id ASC`,
      [companyId]
    );
    for (const r of res.rows) {
      ws.addRow({
        customerCode: safeExcelText(r.customer_code),
        companyName: safeExcelText(r.company_name || r.name),
        name: safeExcelText(r.name),
        customerType: safeExcelText(r.customer_type || 'corporate'),
        email: safeExcelText(r.email),
        phone: safeExcelText(r.phone),
        billingAddress: safeExcelText(r.billing_address),
        shippingAddress: safeExcelText(r.shipping_address),
        terms: safeExcelText(r.terms_label),
        currencyCode: safeExcelText(r.currency_code || 'MWK'),
        creditLimit: r.credit_limit != null ? Number(r.credit_limit) : null,
        isTaxExempt: r.is_tax_exempt ? 'Yes' : 'No',
        taxRegistrationNumber: safeExcelText(r.tax_registration_number),
        balance: Number(r.balance || 0),
        status: safeExcelText(r.customer_status || 'active'),
        notes: safeExcelText(r.notes),
      });
    }
    styleDataRows(ws);
  } else if (entity === 'vendors') {
    const ws = wb.addWorksheet('Vendors');
    styleWorksheet(ws, VENDOR_COLUMNS);
    const res = await tx.query<any>(
      `SELECT vendor_code, company_name, name, vendor_category, email, phone,
              address, ein_or_ssn, terms_label, currency_code, is_preferred, is_1099_eligible,
              bank_name, bank_account_name, bank_account_number, bank_branch,
              balance::text, status, notes
         FROM vendors
        WHERE company_id = $1
        ORDER BY LOWER(COALESCE(company_name, name)) ASC, id ASC`,
      [companyId]
    );
    for (const r of res.rows) {
      ws.addRow({
        vendorCode: safeExcelText(r.vendor_code),
        companyName: safeExcelText(r.company_name || r.name),
        name: safeExcelText(r.name),
        vendorCategory: safeExcelText(r.vendor_category || 'goods'),
        email: safeExcelText(r.email),
        phone: safeExcelText(r.phone),
        address: safeExcelText(r.address),
        taxId: safeExcelText(r.ein_or_ssn),
        terms: safeExcelText(r.terms_label),
        currencyCode: safeExcelText(r.currency_code || 'MWK'),
        isPreferred: r.is_preferred ? 'Yes' : 'No',
        is1099Eligible: r.is_1099_eligible ? 'Yes' : 'No',
        bankName: safeExcelText(r.bank_name),
        bankAccountName: safeExcelText(r.bank_account_name),
        bankAccountNumber: safeExcelText(r.bank_account_number),
        bankBranch: safeExcelText(r.bank_branch),
        balance: Number(r.balance || 0),
        status: safeExcelText(r.status || 'active'),
        notes: safeExcelText(r.notes),
      });
    }
    styleDataRows(ws);
  } else if (entity === 'inventory') {
    const ws = wb.addWorksheet('Inventory Items');
    styleWorksheet(ws, INVENTORY_COLUMNS);
    const res = await tx.query<any>(
      `SELECT sku, name, item_type, description, barcode,
              purchase_unit, usage_unit, conversion_factor::text,
              unit_cost::text, sales_price::text, on_hand::text,
              reorder_point::text, location, is_active
         FROM inventory_items
        WHERE company_id = $1
        ORDER BY LOWER(name) ASC, id ASC`,
      [companyId]
    );
    for (const r of res.rows) {
      ws.addRow({
        sku: safeExcelText(r.sku),
        name: safeExcelText(r.name),
        itemType: safeExcelText(r.item_type),
        description: safeExcelText(r.description),
        barcode: safeExcelText(r.barcode),
        purchaseUnit: safeExcelText(r.purchase_unit || 'Unit'),
        usageUnit: safeExcelText(r.usage_unit || 'Unit'),
        conversionFactor: Number(r.conversion_factor || 1),
        unitCost: Number(r.unit_cost || 0),
        salesPrice: Number(r.sales_price || 0),
        onHand: Number(r.on_hand || 0),
        reorderPoint: Number(r.reorder_point || 0),
        location: safeExcelText(r.location || 'Main'),
        isActive: r.is_active === false ? 'No' : 'Yes',
      });
    }
    styleDataRows(ws);
  } else if (entity === 'accounts') {
    const ws = wb.addWorksheet('Chart of Accounts');
    styleWorksheet(ws, ACCOUNT_COLUMNS);
    const res = await tx.query<any>(
      `SELECT a.code, a.name, a.account_type, a.detail_type,
              p.code AS parent_code, a.description, a.normal_balance,
              a.is_contra, a.is_active, a.balance::text
         FROM accounts a
         LEFT JOIN accounts p ON p.company_id = a.company_id AND p.id = a.parent_id
        WHERE a.company_id = $1
        ORDER BY COALESCE(a.code, ''), LOWER(a.name) ASC, a.id ASC`,
      [companyId]
    );
    for (const r of res.rows) {
      ws.addRow({
        code: safeExcelText(r.code),
        name: safeExcelText(r.name),
        accountType: safeExcelText(r.account_type),
        detailType: safeExcelText(r.detail_type),
        parentCode: safeExcelText(r.parent_code),
        description: safeExcelText(r.description),
        normalBalance: safeExcelText(r.normal_balance),
        isContra: r.is_contra ? 'Yes' : 'No',
        isActive: r.is_active === false ? 'No' : 'Yes',
        balance: Number(r.balance || 0),
      });
    }
    styleDataRows(ws);
  } else if (entity === 'journals') {
    const ws = wb.addWorksheet('Journal Entries');
    styleWorksheet(ws, JOURNAL_COLUMNS);
    const res = await tx.query<any>(
      `SELECT jt.entry_number, jt.txn_date::text AS txn_date, jt.reference, jt.description,
              a.code AS account_code, a.name AS account_name,
              jl.description AS line_description, jl.debit::text, jl.credit::text,
              jl.basis, jt.is_adjusting, jt.source_type, jt.status
         FROM journal_transactions jt
         JOIN journal_lines jl ON jl.company_id = jt.company_id AND jl.transaction_id = jt.id
         JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
        WHERE jt.company_id = $1
        ORDER BY jt.txn_date DESC, jt.id DESC, jl.line_order ASC`,
      [companyId]
    );
    for (const r of res.rows) {
      ws.addRow({
        entryNumber: safeExcelText(r.entry_number),
        txnDate: safeExcelText(r.txn_date),
        reference: safeExcelText(r.reference),
        description: safeExcelText(r.description),
        accountCode: safeExcelText(r.account_code),
        accountName: safeExcelText(r.account_name),
        lineDescription: safeExcelText(r.line_description),
        debit: Number(r.debit || 0),
        credit: Number(r.credit || 0),
        basis: safeExcelText(r.basis || 'both'),
        isAdjusting: r.is_adjusting ? 'Yes' : 'No',
        sourceType: safeExcelText(r.source_type),
        status: safeExcelText(r.status),
      });
    }
    styleDataRows(ws);
  } else if (entity === 'exams') {
    const ws = wb.addWorksheet('Examinations');
    styleWorksheet(ws, EXAM_COLUMNS);
    const res = await tx.query<any>(
      `SELECT c.customer_code AS school_code, c.company_name AS school_name,
              b.assessment_name, b.class_name, b.learners_count,
              b.price_per_learner::text, b.due_date::text AS due_date, b.priority,
              p.subject_name, p.pages, p.copies, p.print_side, p.binding_type,
              rp.sku AS paper_sku, rt.sku AS toner_sku,
              p.production_date::text AS production_date,
              p.job_number, COALESCE(p.status, b.status) AS status
         FROM exam_assessment_batches b
         JOIN customers c ON c.company_id = b.company_id AND c.id = b.school_customer_id
         LEFT JOIN exam_papers p ON p.company_id = b.company_id AND p.batch_id = b.id
         LEFT JOIN inventory_items rp ON rp.company_id = p.company_id AND rp.id = p.raw_paper_item_id
         LEFT JOIN inventory_items rt ON rt.company_id = p.company_id AND rt.id = p.raw_toner_item_id
        WHERE b.company_id = $1
        ORDER BY b.id DESC, p.id ASC`,
      [companyId]
    );
    for (const r of res.rows) {
      ws.addRow({
        schoolCode: safeExcelText(r.school_code),
        schoolName: safeExcelText(r.school_name),
        assessmentName: safeExcelText(r.assessment_name),
        className: safeExcelText(r.class_name),
        learnersCount: Number(r.learners_count || 0),
        pricePerLearner: Number(r.price_per_learner || 0),
        dueDate: safeExcelText(r.due_date),
        priority: safeExcelText(r.priority || 'normal'),
        subjectName: safeExcelText(r.subject_name),
        pages: Number(r.pages || 0),
        copies: Number(r.copies || 0),
        printSide: safeExcelText(r.print_side || 'Duplex'),
        bindingType: safeExcelText(r.binding_type || 'Stapled'),
        paperSku: safeExcelText(r.paper_sku),
        tonerSku: safeExcelText(r.toner_sku),
        productionDate: safeExcelText(r.production_date),
        jobNumber: safeExcelText(r.job_number),
        status: safeExcelText(r.status || 'scheduled'),
      });
    }
    styleDataRows(ws);
  } else if (entity === 'invoices') {
    const ws = wb.addWorksheet('Invoices Register');
    styleWorksheet(ws, INVOICE_COLUMNS);
    const res = await tx.query<any>(
      `SELECT i.invoice_number, i.is_sales_receipt, c.customer_code, c.company_name AS customer_name,
              i.invoice_date::text AS invoice_date, i.due_date::text AS due_date,
              i.terms_label, i.po_number, COALESCE(i.currency_code, 'MWK') AS currency_code,
              i.subtotal::text, i.tax_amount::text, i.total::text,
              i.total_cost::text, i.gross_profit::text, i.amount_paid::text, i.balance_due::text,
              i.status
         FROM invoices i
         JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
        WHERE i.company_id = $1
        ORDER BY i.invoice_date DESC, i.id DESC`,
      [companyId]
    );
    for (const r of res.rows) {
      ws.addRow({
        invoiceNumber: safeExcelText(r.invoice_number),
        docType: r.is_sales_receipt ? 'Sales Receipt' : 'Invoice',
        customerCode: safeExcelText(r.customer_code),
        customerName: safeExcelText(r.customer_name),
        invoiceDate: safeExcelText(r.invoice_date),
        dueDate: safeExcelText(r.due_date),
        terms: safeExcelText(r.terms_label),
        poNumber: safeExcelText(r.po_number),
        currencyCode: safeExcelText(r.currency_code || 'MWK'),
        subtotal: Number(r.subtotal || 0),
        taxAmount: Number(r.tax_amount || 0),
        total: Number(r.total || 0),
        totalCost: Number(r.total_cost || 0),
        grossProfit: Number(r.gross_profit || 0),
        amountPaid: Number(r.amount_paid || 0),
        balanceDue: Number(r.balance_due || 0),
        status: safeExcelText(r.status),
      });
    }
    styleDataRows(ws);
  } else {
    const ws = wb.addWorksheet('Bills Register');
    styleWorksheet(ws, BILL_COLUMNS);
    const res = await tx.query<any>(
      `SELECT b.bill_number, v.vendor_code, v.company_name AS vendor_name,
              b.bill_date::text AS bill_date, b.due_date::text AS due_date,
              b.terms_label, COALESCE(b.currency_code, 'MWK') AS currency_code,
              b.total::text, b.amount_paid::text, b.balance_due::text,
              b.status, b.memo
         FROM bills b
         JOIN vendors v ON v.company_id = b.company_id AND v.id = b.vendor_id
        WHERE b.company_id = $1
        ORDER BY b.bill_date DESC, b.id DESC`,
      [companyId]
    );
    for (const r of res.rows) {
      ws.addRow({
        billNumber: safeExcelText(r.bill_number),
        vendorCode: safeExcelText(r.vendor_code),
        vendorName: safeExcelText(r.vendor_name),
        billDate: safeExcelText(r.bill_date),
        dueDate: safeExcelText(r.due_date),
        terms: safeExcelText(r.terms_label),
        currencyCode: safeExcelText(r.currency_code || 'MWK'),
        total: Number(r.total || 0),
        amountPaid: Number(r.amount_paid || 0),
        balanceDue: Number(r.balance_due || 0),
        status: safeExcelText(r.status),
        memo: safeExcelText(r.memo),
      });
    }
    styleDataRows(ws);
  }

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export async function buildTemplateWorkbook(entity: ExcelMasterEntity): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Prime Printing ERP';
  wb.created = new Date();

  if (entity === 'customers') {
    const ws = wb.addWorksheet('Customers');
    styleWorksheet(ws, CUSTOMER_COLUMNS);
    ws.addRow({
      customerCode: '',
      companyName: 'Kamuzu Academy Secondary School',
      name: 'Bursar Office',
      customerType: 'school',
      email: 'bursar@example.mw',
      phone: '+265999123456',
      billingAddress: 'Private Bag 1, Kasungu',
      shippingAddress: 'Main Examination Office, Kasungu',
      terms: 'Net 30',
      currencyCode: 'MWK',
      creditLimit: 2500000,
      isTaxExempt: 'No',
      taxRegistrationNumber: '',
      balance: 0,
      status: 'active',
      notes: 'Sample row — replace or delete before importing',
    });
    styleDataRows(ws);
    addInstructionsSheet(wb, 'Customers Import Template (.xlsx)', [
      ['Required columns', 'Company Name (or Contact Name) is required on every row.'],
      ['Customer Code', 'Optional on new records (auto-generated if left blank). Used to match existing records when updating.'],
      ['Customer Type', 'Valid values: school, corporate, individual, government, nonprofit (defaults to corporate).'],
      ['Tax Exempt', 'Yes or No (defaults to No).'],
      ['Balance', 'Read-only on export / ignored on update so ledger integrity is preserved.'],
      ['Duplicate matching', 'Matched by Customer Code, Email, Phone, or Company Name (case-insensitive).'],
      ['Row limit', `Maximum ${MAX_EXCEL_ROWS.toLocaleString()} rows per upload, 4 MB file size limit.`],
    ]);
  } else if (entity === 'vendors') {
    const ws = wb.addWorksheet('Vendors');
    styleWorksheet(ws, VENDOR_COLUMNS);
    ws.addRow({
      vendorCode: '',
      companyName: 'Blantyre Paper Merchants Ltd',
      name: 'Sales Desk',
      vendorCategory: 'goods',
      email: 'orders@papermerchants.example.mw',
      phone: '+265888654321',
      address: 'Ginnery Corner, Blantyre',
      taxId: 'TPIN-10023456',
      terms: 'Net 30',
      currencyCode: 'MWK',
      isPreferred: 'Yes',
      is1099Eligible: 'No',
      bankName: 'National Bank of Malawi',
      bankAccountName: 'Blantyre Paper Merchants Ltd',
      bankAccountNumber: '1001234567',
      bankBranch: 'Victoria Avenue',
      balance: 0,
      status: 'active',
      notes: 'Sample row — replace or delete before importing',
    });
    styleDataRows(ws);
    addInstructionsSheet(wb, 'Vendors / Suppliers Import Template (.xlsx)', [
      ['Required columns', 'Company Name is required on every row.'],
      ['Vendor Code', 'Optional on new records (auto-generated if left blank). Used to match existing records when updating.'],
      ['Category', 'Valid values: goods, services, logistics, utilities, contractor, other (defaults to goods).'],
      ['Preferred / 1099', 'Yes or No (defaults to No).'],
      ['Balance', 'Read-only on export / ignored on update so AP ledger integrity is preserved.'],
      ['Duplicate matching', 'Matched by Vendor Code, Email, Phone, or Company Name (case-insensitive).'],
      ['Row limit', `Maximum ${MAX_EXCEL_ROWS.toLocaleString()} rows per upload, 4 MB file size limit.`],
    ]);
  } else if (entity === 'inventory') {
    const ws = wb.addWorksheet('Inventory Items');
    styleWorksheet(ws, INVENTORY_COLUMNS);
    ws.addRow({
      sku: 'PAP-A4-80',
      name: 'A4 Bond Paper 80gsm',
      itemType: 'raw_material',
      description: 'White photocopy paper, 500 sheets per ream',
      barcode: '',
      purchaseUnit: 'Ream',
      usageUnit: 'Sheet',
      conversionFactor: 500,
      unitCost: 22,
      salesPrice: 0,
      onHand: 5000,
      reorderPoint: 1500,
      location: 'Main Store',
      isActive: 'Yes',
    });
    styleDataRows(ws);
    addInstructionsSheet(wb, 'Inventory Items Import Template (.xlsx)', [
      ['Required columns', 'SKU, Item Name, and Item Type are required on every row.'],
      ['Item Type', 'Valid values: raw_material, stationery, printed_product, printing_service.'],
      ['Raw Materials', 'Sales Price is automatically forced to 0 for raw_material items (consumed via print jobs/BOM).'],
      ['Conversion Factor', 'Number of Usage Units per 1 Purchase Unit (must be > 0, defaults to 1).'],
      ['On Hand', 'Used as opening stock lot for NEW stocked items (raw_material / stationery). Ignored on Update — use Stock Adjustments to change live stock.'],
      ['Duplicate matching', 'Matched by SKU (case-insensitive).'],
      ['Row limit', `Maximum ${MAX_EXCEL_ROWS.toLocaleString()} rows per upload, 4 MB file size limit.`],
    ]);
  } else if (entity === 'accounts') {
    const ws = wb.addWorksheet('Chart of Accounts');
    styleWorksheet(ws, ACCOUNT_COLUMNS);
    ws.addRow({
      code: '6150',
      name: 'Printing Supplies Expense',
      accountType: 'Expense',
      detailType: 'expense',
      parentCode: '',
      description: 'Consumable printing supplies',
      normalBalance: 'debit',
      isContra: 'No',
      isActive: 'Yes',
      balance: 0,
    });
    styleDataRows(ws);
    addInstructionsSheet(wb, 'Chart of Accounts Import Template (.xlsx)', [
      ['Required columns', 'Account Name and Account Type are required on every row.'],
      ['Account Type', `Valid values: ${ALL_ACCOUNT_TYPES.join(', ')}.`],
      ['Detail Type', `Optional (auto-defaults from Account Type). Examples: ${ALL_DETAIL_TYPES.slice(0, 8).join(', ')}.`],
      ['Parent Code', 'Optional existing account code (or earlier row in this sheet) to attach as a sub-account.'],
      ['Contra / Active', 'Yes or No. Balance column is read-only and preserved from posted ledger entries.'],
      ['Duplicate matching', 'Matched by Code (or Account Name when Code is blank, case-insensitive).'],
      ['Row limit', `Maximum ${MAX_EXCEL_ROWS.toLocaleString()} rows per upload, 4 MB file size limit.`],
    ]);
  } else if (entity === 'journals') {
    const today = new Date().toISOString().slice(0, 10);
    const ws = wb.addWorksheet('Journal Entries');
    styleWorksheet(ws, JOURNAL_COLUMNS);
    ws.addRow({
      entryNumber: '',
      txnDate: today,
      reference: 'JV-IMPORT-001',
      description: 'Sample office stationery purchase adjustment',
      accountCode: '6000',
      accountName: '',
      lineDescription: 'Stationery expense line',
      debit: 25000,
      credit: 0,
      basis: 'both',
      isAdjusting: 'No',
      sourceType: 'manual',
      status: 'posted',
    });
    ws.addRow({
      entryNumber: '',
      txnDate: today,
      reference: 'JV-IMPORT-001',
      description: 'Sample office stationery purchase adjustment',
      accountCode: '1000',
      accountName: '',
      lineDescription: 'Cash settlement line',
      debit: 0,
      credit: 25000,
      basis: 'both',
      isAdjusting: 'No',
      sourceType: 'manual',
      status: 'posted',
    });
    styleDataRows(ws);
    addInstructionsSheet(wb, 'Journal Entries Import Template (.xlsx)', [
      ['Grouping lines', 'Rows sharing the same Reference (or Entry # / Date + Description) are combined into one balanced double-entry journal.'],
      ['Required columns', 'Txn Date (YYYY-MM-DD), Reference, Description, Account Code (or Account Name), and either Debit > 0 or Credit > 0.'],
      ['Balance rule', 'Every journal must contain at least 2 lines and Total Debits must equal Total Credits.'],
      ['Basis / Adjusting', 'Basis: both (default), accrual, or cash. Adjusting: Yes or No.'],
      ['Immutability', 'Posted journals cannot be overwritten; existing References or Entry # values are skipped automatically.'],
    ]);
  } else if (entity === 'exams') {
    const today = new Date().toISOString().slice(0, 10);
    const ws = wb.addWorksheet('Examinations');
    styleWorksheet(ws, EXAM_COLUMNS);
    ws.addRow({
      schoolCode: '',
      schoolName: 'Kamuzu Academy Secondary School',
      assessmentName: 'Term 2 Mock Examinations',
      className: 'Form 4',
      learnersCount: 120,
      pricePerLearner: 4500,
      dueDate: today,
      priority: 'normal',
      subjectName: 'Mathematics',
      pages: 8,
      copies: 120,
      printSide: 'Duplex',
      bindingType: 'Stapled',
      paperSku: '',
      tonerSku: '',
      productionDate: today,
      jobNumber: '',
      status: 'scheduled',
    });
    ws.addRow({
      schoolCode: '',
      schoolName: 'Kamuzu Academy Secondary School',
      assessmentName: 'Term 2 Mock Examinations',
      className: 'Form 4',
      learnersCount: 120,
      pricePerLearner: 4500,
      dueDate: today,
      priority: 'normal',
      subjectName: 'English Literature',
      pages: 6,
      copies: 120,
      printSide: 'Duplex',
      bindingType: 'Stapled',
      paperSku: '',
      tonerSku: '',
      productionDate: today,
      jobNumber: '',
      status: 'scheduled',
    });
    styleDataRows(ws);
    addInstructionsSheet(wb, 'Examination Schedules Import Template (.xlsx)', [
      ['Grouping lines', 'Rows sharing the same School, Assessment Name, and Class Name are grouped into one examination class batch with multiple subject papers.'],
      ['Required columns', 'School Name (or School Code matching an existing customer), Assessment Name, Class Name, Learners (> 0), Subject Name, Pages (> 0), and Copies (>= Learners).'],
      ['Materials', 'Paper SKU and Toner SKU match active raw_material items. If left blank, default paper and toner raw materials are selected automatically.'],
      ['Due Date / Priority', 'Due Date must be today or later (YYYY-MM-DD). Priority: low, normal, high, or urgent.'],
      ['Duplicate handling', 'Existing School + Assessment + Class batches are skipped to preserve active press jobs.'],
    ]);
  } else {
    throw new AccountingError(
      400,
      `${entity} is an export-only financial register and does not use an import template.`,
      'EXPORT_ONLY_ENTITY'
    );
  }

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

// ---------------------------------------------------------------------------
// Parsing & Column Aliasing
// ---------------------------------------------------------------------------

type RawRow = { rowNumber: number; values: Record<string, string> };

function pick(values: Record<string, string>, aliases: string[]): string {
  for (const a of aliases) {
    const v = values[a];
    if (v !== undefined && v !== '') return v;
  }
  return '';
}

async function readFirstWorksheetRows(buf: Buffer): Promise<{ sheetName: string; rows: RawRow[] }> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as any);
  } catch {
    throw new AccountingError(
      400,
      'Could not read the Excel workbook. Ensure the file is a valid, unencrypted .xlsx file.',
      'CORRUPT_XLSX'
    );
  }
  const ws = wb.worksheets.find(s => normalizeHeader(s.name) !== 'instructions') ?? wb.worksheets[0];
  if (!ws) {
    throw new AccountingError(400, 'Workbook contains no worksheets.', 'EMPTY_WORKBOOK');
  }

  const headerRow = ws.getRow(1);
  const colMap: Array<{ colIndex: number; key: string }> = [];
  headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    const key = normalizeHeader(cellToString(cell.value));
    if (key) colMap.push({ colIndex: colNumber, key });
  });
  if (colMap.length === 0) {
    throw new AccountingError(400, 'First row must contain column headers.', 'MISSING_HEADERS');
  }

  const rows: RawRow[] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const values: Record<string, string> = {};
    let hasAny = false;
    for (const { colIndex, key } of colMap) {
      const text = cellToString(row.getCell(colIndex).value);
      if (text !== '') hasAny = true;
      if (values[key] === undefined) values[key] = text;
    }
    if (!hasAny) continue;
    rows.push({ rowNumber: r, values });
    if (rows.length > MAX_EXCEL_ROWS) {
      throw new AccountingError(
        400,
        `Workbook exceeds the maximum of ${MAX_EXCEL_ROWS.toLocaleString()} data rows per import.`,
        'TOO_MANY_ROWS'
      );
    }
  }

  return { sheetName: ws.name, rows };
}

// ---------------------------------------------------------------------------
// Parsed typed row helpers
// ---------------------------------------------------------------------------

interface ParsedCustomer {
  rowNumber: number;
  customerCode: string;
  companyName: string;
  name: string;
  customerType: string;
  email: string | null;
  phone: string | null;
  billingAddress: string | null;
  shippingAddress: string | null;
  terms: string | null;
  currencyCode: string | null;
  creditLimit: number | null;
  isTaxExempt: boolean;
  taxRegistrationNumber: string | null;
  notes: string | null;
  errors: string[];
}

function parseCustomerRow(r: RawRow): ParsedCustomer {
  const v = r.values;
  const errors: string[] = [];
  const customerCode = pick(v, ['customer_code', 'code', 'account_code']);
  const rawCompany = pick(v, ['company_name', 'company', 'customer_name', 'customer', 'school_name', 'organization']);
  const rawName = pick(v, ['contact_name', 'name', 'contact', 'primary_contact']);
  const companyName = rawCompany || rawName;
  const name = rawName || rawCompany;
  if (!companyName) errors.push('Company Name or Contact Name is required');

  const rawType = pick(v, ['customer_type', 'type']).toLowerCase() || 'corporate';
  if (!VALID_CUSTOMER_TYPES.has(rawType)) {
    errors.push(`Invalid Customer Type "${rawType}" (use school, corporate, individual, government, or nonprofit)`);
  }

  const email = pick(v, ['email', 'email_address']) || null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.push(`Invalid email "${email}"`);
  }

  const creditParsed = parseOptionalNumber(pick(v, ['credit_limit']));
  if (!creditParsed.ok || (creditParsed.value !== null && creditParsed.value < 0)) {
    errors.push('Credit Limit must be a non-negative number');
  }

  return {
    rowNumber: r.rowNumber,
    customerCode,
    companyName,
    name,
    customerType: VALID_CUSTOMER_TYPES.has(rawType) ? rawType : 'corporate',
    email,
    phone: pick(v, ['phone', 'phone_number', 'telephone', 'mobile', 'whatsapp']) || null,
    billingAddress: pick(v, ['billing_address', 'address']) || null,
    shippingAddress: pick(v, ['shipping_address', 'delivery_address']) || null,
    terms: pick(v, ['terms', 'payment_terms']) || null,
    currencyCode: pick(v, ['currency', 'currency_code']).toUpperCase() || null,
    creditLimit: creditParsed.value,
    isTaxExempt: parseBool(pick(v, ['tax_exempt', 'is_tax_exempt']), false),
    taxRegistrationNumber: pick(v, ['tax_reg', 'tax_reg_no', 'tax_registration_number', 'tpin', 'tin', 'vat_number']) || null,
    notes: pick(v, ['notes', 'memo']) || null,
    errors,
  };
}

interface ParsedVendor {
  rowNumber: number;
  vendorCode: string;
  companyName: string;
  name: string;
  vendorCategory: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  taxId: string | null;
  terms: string | null;
  currencyCode: string | null;
  isPreferred: boolean;
  is1099Eligible: boolean;
  bankName: string | null;
  bankAccountName: string | null;
  bankAccountNumber: string | null;
  bankBranch: string | null;
  notes: string | null;
  errors: string[];
}

function parseVendorRow(r: RawRow): ParsedVendor {
  const v = r.values;
  const errors: string[] = [];
  const vendorCode = pick(v, ['vendor_code', 'supplier_code', 'code']);
  const rawCompany = pick(v, ['company_name', 'company', 'vendor_name', 'supplier_name', 'supplier', 'vendor']);
  const rawName = pick(v, ['contact_name', 'name', 'contact']);
  const companyName = rawCompany || rawName;
  const name = rawName || rawCompany;
  if (!companyName) errors.push('Company Name is required');

  const rawCat = pick(v, ['category', 'vendor_category', 'type']).toLowerCase() || 'goods';
  if (!VALID_VENDOR_CATEGORIES.has(rawCat)) {
    errors.push(`Invalid Category "${rawCat}" (use goods, services, logistics, utilities, contractor, or other)`);
  }

  const email = pick(v, ['email', 'email_address']) || null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.push(`Invalid email "${email}"`);
  }

  return {
    rowNumber: r.rowNumber,
    vendorCode,
    companyName,
    name,
    vendorCategory: VALID_VENDOR_CATEGORIES.has(rawCat) ? rawCat : 'goods',
    email,
    phone: pick(v, ['phone', 'phone_number', 'telephone', 'mobile']) || null,
    address: pick(v, ['address', 'billing_address']) || null,
    taxId: pick(v, ['tax_id', 'tpin', 'tin', 'vat_number']) || null,
    terms: pick(v, ['terms', 'payment_terms']) || null,
    currencyCode: pick(v, ['currency', 'currency_code']).toUpperCase() || null,
    isPreferred: parseBool(pick(v, ['preferred', 'is_preferred']), false),
    is1099Eligible: parseBool(pick(v, ['1099_eligible', 'is_1099_eligible', '1099']), false),
    bankName: pick(v, ['bank_name', 'bank']) || null,
    bankAccountName: pick(v, ['bank_account_name', 'account_name']) || null,
    bankAccountNumber: pick(v, ['bank_account', 'bank_account_number', 'account_number']) || null,
    bankBranch: pick(v, ['bank_branch', 'branch']) || null,
    notes: pick(v, ['notes', 'memo']) || null,
    errors,
  };
}

interface ParsedInventory {
  rowNumber: number;
  sku: string;
  name: string;
  itemType: string;
  description: string | null;
  barcode: string | null;
  purchaseUnit: string;
  usageUnit: string;
  conversionFactor: number;
  unitCost: number;
  salesPrice: number;
  onHand: number;
  reorderPoint: number;
  location: string;
  errors: string[];
}

function parseInventoryRow(r: RawRow): ParsedInventory {
  const v = r.values;
  const errors: string[] = [];
  const sku = pick(v, ['sku', 'item_code', 'code', 'part_number']);
  const name = pick(v, ['item_name', 'name', 'product_name', 'title']);
  if (!sku) errors.push('SKU is required');
  else if (sku.length > 64) errors.push('SKU must be 64 characters or fewer');
  if (!name) errors.push('Item Name is required');

  const rawType = pick(v, ['item_type', 'type', 'category']).toLowerCase().replace(/\s+/g, '_') || 'stationery';
  if (!VALID_ITEM_TYPES.has(rawType)) {
    errors.push(`Invalid Item Type "${rawType}" (use raw_material, stationery, printed_product, or printing_service)`);
  }

  const cf = parseOptionalNumber(pick(v, ['conversion_factor', 'factor', 'pack_size']));
  if (!cf.ok || (cf.value !== null && cf.value <= 0)) errors.push('Conversion Factor must be > 0');

  const cost = parseOptionalNumber(pick(v, ['unit_cost', 'cost', 'purchase_cost', 'purchase_unit_cost']));
  if (!cost.ok || (cost.value !== null && cost.value < 0)) errors.push('Unit Cost must be >= 0');

  const price = parseOptionalNumber(pick(v, ['sales_price', 'selling_price', 'price', 'rate']));
  if (!price.ok || (price.value !== null && price.value < 0)) errors.push('Sales Price must be >= 0');

  const qty = parseOptionalNumber(pick(v, ['on_hand', 'opening_stock', 'quantity', 'qty', 'stock']));
  if (!qty.ok || (qty.value !== null && qty.value < 0)) errors.push('On Hand must be >= 0');

  const reorder = parseOptionalNumber(pick(v, ['reorder_point', 'reorder_level', 'min_stock']));
  if (!reorder.ok || (reorder.value !== null && reorder.value < 0)) errors.push('Reorder Point must be >= 0');

  return {
    rowNumber: r.rowNumber,
    sku,
    name,
    itemType: VALID_ITEM_TYPES.has(rawType) ? rawType : 'stationery',
    description: pick(v, ['description', 'details', 'notes']) || null,
    barcode: pick(v, ['barcode', 'ean', 'upc']) || null,
    purchaseUnit: pick(v, ['purchase_unit', 'buy_unit', 'uom']) || 'Unit',
    usageUnit: pick(v, ['usage_unit', 'base_unit', 'unit']) || 'Unit',
    conversionFactor: cf.value ?? 1,
    unitCost: cost.value ?? 0,
    salesPrice: rawType === 'raw_material' ? 0 : price.value ?? 0,
    onHand: qty.value ?? 0,
    reorderPoint: reorder.value ?? 0,
    location: pick(v, ['location', 'warehouse', 'bin']) || 'Main',
    errors,
  };
}

interface ParsedAccountRow {
  rowNumber: number;
  code: string | null;
  name: string;
  accountType: AccountType;
  detailType: string | null;
  parentCode: string | null;
  description: string | null;
  isContra: boolean;
  isActive: boolean;
  errors: string[];
}

const ACCOUNT_TYPE_LOOKUP = new Map<string, AccountType>(
  ALL_ACCOUNT_TYPES.map(t => [t.toLowerCase(), t])
);

function parseAccountRow(r: RawRow): ParsedAccountRow {
  const v = r.values;
  const errors: string[] = [];
  const code = pick(v, ['code', 'account_code', 'acct_code']) || null;
  const name = pick(v, ['account_name', 'name', 'title']);
  if (!name) errors.push('Account Name is required');

  const rawType = pick(v, ['account_type', 'type', 'category']).replace(/\s+/g, '').toLowerCase();
  const matchedType = ACCOUNT_TYPE_LOOKUP.get(rawType);
  if (!matchedType) {
    errors.push(`Invalid Account Type "${pick(v, ['account_type', 'type']) || ''}" (e.g. Expense, Income, Bank, FixedAsset)`);
  }

  const rawDetail = pick(v, ['detail_type', 'sub_type']).toLowerCase().replace(/\s+/g, '_') || null;
  if (rawDetail && !ALL_DETAIL_TYPES.includes(rawDetail as any)) {
    errors.push(`Invalid Detail Type "${rawDetail}"`);
  }

  return {
    rowNumber: r.rowNumber,
    code,
    name,
    accountType: matchedType ?? 'Expense',
    detailType: rawDetail,
    parentCode: pick(v, ['parent_code', 'parent', 'parent_account']) || null,
    description: pick(v, ['description', 'notes']) || null,
    isContra: parseBool(pick(v, ['contra', 'is_contra']), false),
    isActive: parseBool(pick(v, ['active', 'is_active']), true),
    errors,
  };
}

interface ParsedJournalLineRow {
  rowNumber: number;
  entryNumber: string;
  txnDate: string;
  reference: string;
  description: string;
  accountCode: string;
  accountName: string;
  lineDescription: string | null;
  debit: number;
  credit: number;
  basis: LedgerBasis;
  isAdjusting: boolean;
  errors: string[];
}

interface GroupedJournalImport {
  rowNumber: number;
  groupKey: string;
  entryNumber: string;
  txnDate: string;
  reference: string;
  description: string;
  isAdjusting: boolean;
  rows: ParsedJournalLineRow[];
  totalDebit: number;
  totalCredit: number;
  errors: string[];
}

function parseJournalLineRow(r: RawRow): ParsedJournalLineRow {
  const v = r.values;
  const errors: string[] = [];
  const entryNumber = pick(v, ['entry', 'entry_number', 'entry_no', 'jv_number']);
  const txnDate = pick(v, ['txn_date', 'date', 'journal_date', 'posting_date']);
  const reference = pick(v, ['reference', 'ref', 'journal_ref']);
  const description = pick(v, ['description', 'memo', 'narration']);
  const accountCode = pick(v, ['account_code', 'code', 'acct_code']);
  const accountName = pick(v, ['account_name', 'account', 'acct_name']);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(txnDate)) {
    errors.push('Txn Date must be YYYY-MM-DD');
  }
  if (!reference && !entryNumber && !description) {
    errors.push('Reference (or Entry # / Description) is required');
  }
  if (!description) {
    errors.push('Description is required');
  }
  if (!accountCode && !accountName) {
    errors.push('Account Code or Account Name is required');
  }

  const dr = parseOptionalNumber(pick(v, ['debit', 'dr']));
  const cr = parseOptionalNumber(pick(v, ['credit', 'cr']));
  if (!dr.ok || (dr.value !== null && dr.value < 0)) errors.push('Debit must be >= 0');
  if (!cr.ok || (cr.value !== null && cr.value < 0)) errors.push('Credit must be >= 0');
  const debit = dr.value ?? 0;
  const credit = cr.value ?? 0;
  if (debit > 0 && credit > 0) errors.push('A journal line cannot have both Debit and Credit > 0');
  if (debit <= 0 && credit <= 0) errors.push('Either Debit or Credit must be > 0');

  const rawBasis = (pick(v, ['basis', 'accounting_basis']).toLowerCase() || 'both') as LedgerBasis;
  if (!['both', 'accrual', 'cash'].includes(rawBasis)) {
    errors.push(`Invalid Basis "${rawBasis}" (use both, accrual, or cash)`);
  }

  return {
    rowNumber: r.rowNumber,
    entryNumber,
    txnDate,
    reference,
    description,
    accountCode,
    accountName,
    lineDescription: pick(v, ['line_description', 'line_memo', 'details']) || null,
    debit,
    credit,
    basis: ['both', 'accrual', 'cash'].includes(rawBasis) ? rawBasis : 'both',
    isAdjusting: parseBool(pick(v, ['adjusting', 'is_adjusting']), false),
    errors,
  };
}

function groupJournalRows(rawRows: RawRow[]): GroupedJournalImport[] {
  const map = new Map<string, ParsedJournalLineRow[]>();
  for (const raw of rawRows) {
    const parsed = parseJournalLineRow(raw);
    const key = (
      parsed.entryNumber ||
      parsed.reference ||
      `${parsed.txnDate}::${parsed.description}` ||
      `row_${parsed.rowNumber}`
    ).toLowerCase();
    const list = map.get(key) ?? [];
    list.push(parsed);
    map.set(key, list);
  }
  const groups: GroupedJournalImport[] = [];
  for (const [groupKey, list] of map.entries()) {
    const first = list[0];
    const errors: string[] = [];
    for (const item of list) {
      for (const e of item.errors) {
        errors.push(`Row ${item.rowNumber}: ${e}`);
      }
      if (item.txnDate !== first.txnDate) {
        errors.push(`Row ${item.rowNumber}: Txn Date must match all lines in "${first.reference || groupKey}"`);
      }
    }
    if (list.length < 2) {
      errors.push('A double-entry journal requires at least 2 lines');
    }
    let dr4 = 0n;
    let cr4 = 0n;
    for (const item of list) {
      dr4 += parseDecimal4(item.debit);
      cr4 += parseDecimal4(item.credit);
    }
    if (dr4 <= 0n || dr4 !== cr4) {
      errors.push(`Debits (${formatDecimal4(dr4)}) must equal Credits (${formatDecimal4(cr4)})`);
    }
    groups.push({
      rowNumber: first.rowNumber,
      groupKey,
      entryNumber: first.entryNumber,
      txnDate: first.txnDate,
      reference: first.reference,
      description: first.description,
      isAdjusting: list.some(x => x.isAdjusting),
      rows: list,
      totalDebit: Number(formatDecimal4(dr4)),
      totalCredit: Number(formatDecimal4(cr4)),
      errors,
    });
  }
  return groups;
}

interface ParsedExamRow {
  rowNumber: number;
  schoolCode: string;
  schoolName: string;
  assessmentName: string;
  className: string;
  learnersCount: number;
  pricePerLearner: number;
  dueDate: string | null;
  priority: string;
  subjectName: string;
  pages: number;
  copies: number;
  printSide: 'Single-Sided' | 'Duplex';
  bindingType: 'Stapled' | 'Saddle-Stitched' | 'Loose Leaf' | 'Booklet';
  paperSku: string;
  tonerSku: string;
  productionDate: string;
  errors: string[];
}

interface GroupedExamImport {
  rowNumber: number;
  groupKey: string;
  schoolCode: string;
  schoolName: string;
  assessmentName: string;
  className: string;
  learnersCount: number;
  pricePerLearner: number;
  dueDate: string | null;
  priority: string;
  rows: ParsedExamRow[];
  errors: string[];
}

function parseExamRow(r: RawRow): ParsedExamRow {
  const v = r.values;
  const errors: string[] = [];
  const today = new Date().toISOString().slice(0, 10);
  const schoolCode = pick(v, ['school_code', 'customer_code']);
  const schoolName = pick(v, ['school_name', 'school', 'customer_name', 'company_name']);
  const assessmentName = pick(v, ['assessment_name', 'assessment', 'exam_name', 'term']);
  const className = pick(v, ['class_name', 'class', 'grade', 'form']);
  const subjectName = pick(v, ['subject_name', 'subject', 'paper']);

  if (!schoolCode && !schoolName) errors.push('School Name or School Code is required');
  if (!assessmentName) errors.push('Assessment Name is required');
  if (!className) errors.push('Class Name is required');
  if (!subjectName) errors.push('Subject Name is required');

  const learners = parseOptionalNumber(pick(v, ['learners', 'learners_count', 'students']));
  if (!learners.ok || learners.value === null || !Number.isInteger(learners.value) || learners.value <= 0) {
    errors.push('Learners must be a positive integer');
  }
  const learnersCount = learners.value && learners.value > 0 ? Math.trunc(learners.value) : 1;

  const price = parseOptionalNumber(pick(v, ['price_learner', 'price_per_learner', 'rate', 'fee']));
  if (!price.ok || (price.value !== null && price.value < 0)) {
    errors.push('Price / Learner must be >= 0');
  }

  const pagesParsed = parseOptionalNumber(pick(v, ['pages', 'page_count']));
  if (!pagesParsed.ok || pagesParsed.value === null || !Number.isInteger(pagesParsed.value) || pagesParsed.value <= 0) {
    errors.push('Pages must be a positive integer');
  }

  const copiesParsed = parseOptionalNumber(pick(v, ['copies', 'copy_count']));
  const copiesVal = copiesParsed.value ?? learnersCount;
  if (!copiesParsed.ok || !Number.isInteger(copiesVal) || copiesVal <= 0) {
    errors.push('Copies must be a positive integer');
  } else if (copiesVal < learnersCount) {
    errors.push(`Copies (${copiesVal}) cannot be less than Learners (${learnersCount})`);
  }

  const dueDate = pick(v, ['due_date']) || null;
  if (dueDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      errors.push('Due Date must be YYYY-MM-DD');
    } else if (dueDate < today) {
      errors.push('Due Date cannot be before today');
    }
  }

  const prodDateRaw = pick(v, ['production_date']) || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(prodDateRaw)) {
    errors.push('Production Date must be YYYY-MM-DD');
  }

  const rawPriority = pick(v, ['priority']).toLowerCase() || 'normal';
  const priority = ['low', 'normal', 'high', 'urgent'].includes(rawPriority) ? rawPriority : 'normal';
  const rawSide = pick(v, ['print_side', 'side']).toLowerCase();
  const printSide: 'Single-Sided' | 'Duplex' = rawSide.includes('single') ? 'Single-Sided' : 'Duplex';
  const rawBinding = pick(v, ['binding', 'binding_type']);
  const bindingType: ParsedExamRow['bindingType'] =
    rawBinding === 'Saddle-Stitched' || rawBinding === 'Loose Leaf' || rawBinding === 'Booklet'
      ? rawBinding
      : 'Stapled';

  return {
    rowNumber: r.rowNumber,
    schoolCode,
    schoolName,
    assessmentName,
    className,
    learnersCount,
    pricePerLearner: price.value ?? 0,
    dueDate,
    priority,
    subjectName,
    pages: pagesParsed.value && pagesParsed.value > 0 ? Math.trunc(pagesParsed.value) : 1,
    copies: Math.trunc(copiesVal),
    printSide,
    bindingType,
    paperSku: pick(v, ['paper_sku', 'raw_paper_sku']),
    tonerSku: pick(v, ['toner_sku', 'raw_toner_sku']),
    productionDate: prodDateRaw,
    errors,
  };
}

function groupExamRows(rawRows: RawRow[]): GroupedExamImport[] {
  const map = new Map<string, ParsedExamRow[]>();
  for (const raw of rawRows) {
    const p = parseExamRow(raw);
    const schoolKey = (p.schoolCode || p.schoolName || `row_${p.rowNumber}`).toLowerCase();
    const key = `${schoolKey}::${p.assessmentName.toLowerCase()}::${p.className.toLowerCase()}`;
    const list = map.get(key) ?? [];
    list.push(p);
    map.set(key, list);
  }
  const groups: GroupedExamImport[] = [];
  for (const [groupKey, list] of map.entries()) {
    const first = list[0];
    const errors: string[] = [];
    const seenSubjects = new Set<string>();
    for (const item of list) {
      for (const e of item.errors) {
        errors.push(`Row ${item.rowNumber}: ${e}`);
      }
      const subjKey = item.subjectName.toLowerCase();
      if (subjKey && seenSubjects.has(subjKey)) {
        errors.push(`Row ${item.rowNumber}: Duplicate subject "${item.subjectName}" in ${first.className}`);
      } else if (subjKey) {
        seenSubjects.add(subjKey);
      }
    }
    groups.push({
      rowNumber: first.rowNumber,
      groupKey,
      schoolCode: first.schoolCode,
      schoolName: first.schoolName,
      assessmentName: first.assessmentName,
      className: first.className,
      learnersCount: first.learnersCount,
      pricePerLearner: first.pricePerLearner,
      dueDate: first.dueDate,
      priority: first.priority,
      rows: list,
      errors,
    });
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Matching maps
// ---------------------------------------------------------------------------

async function loadExistingCustomerIndex(tx: Transaction, companyId: number) {
  const res = await tx.query<{
    id: number;
    customer_code: string | null;
    company_name: string | null;
    name: string;
    email: string | null;
    phone: string | null;
  }>(
    `SELECT id, customer_code, company_name, name, email, phone
       FROM customers WHERE company_id = $1`,
    [companyId]
  );
  const byCode = new Map<string, number>();
  const byEmail = new Map<string, number>();
  const byPhone = new Map<string, number>();
  const byName = new Map<string, number>();
  for (const r of res.rows) {
    if (r.customer_code) byCode.set(r.customer_code.trim().toLowerCase(), Number(r.id));
    if (r.email) byEmail.set(r.email.trim().toLowerCase(), Number(r.id));
    if (r.phone) byPhone.set(r.phone.trim(), Number(r.id));
    if (r.company_name) byName.set(r.company_name.trim().toLowerCase(), Number(r.id));
    if (r.name) byName.set(r.name.trim().toLowerCase(), Number(r.id));
  }
  return (p: ParsedCustomer): { id: number; matchedBy: string } | null => {
    if (p.customerCode && byCode.has(p.customerCode.toLowerCase())) {
      return { id: byCode.get(p.customerCode.toLowerCase())!, matchedBy: 'customer code' };
    }
    if (p.email && byEmail.has(p.email.toLowerCase())) {
      return { id: byEmail.get(p.email.toLowerCase())!, matchedBy: 'email' };
    }
    if (p.phone && byPhone.has(p.phone)) {
      return { id: byPhone.get(p.phone)!, matchedBy: 'phone' };
    }
    if (p.companyName && byName.has(p.companyName.toLowerCase())) {
      return { id: byName.get(p.companyName.toLowerCase())!, matchedBy: 'name' };
    }
    return null;
  };
}

async function loadExistingVendorIndex(tx: Transaction, companyId: number) {
  const res = await tx.query<{
    id: number;
    vendor_code: string | null;
    company_name: string | null;
    name: string;
    email: string | null;
    phone: string | null;
  }>(
    `SELECT id, vendor_code, company_name, name, email, phone
       FROM vendors WHERE company_id = $1`,
    [companyId]
  );
  const byCode = new Map<string, number>();
  const byEmail = new Map<string, number>();
  const byPhone = new Map<string, number>();
  const byName = new Map<string, number>();
  for (const r of res.rows) {
    if (r.vendor_code) byCode.set(r.vendor_code.trim().toLowerCase(), Number(r.id));
    if (r.email) byEmail.set(r.email.trim().toLowerCase(), Number(r.id));
    if (r.phone) byPhone.set(r.phone.trim(), Number(r.id));
    if (r.company_name) byName.set(r.company_name.trim().toLowerCase(), Number(r.id));
    if (r.name) byName.set(r.name.trim().toLowerCase(), Number(r.id));
  }
  return (p: ParsedVendor): { id: number; matchedBy: string } | null => {
    if (p.vendorCode && byCode.has(p.vendorCode.toLowerCase())) {
      return { id: byCode.get(p.vendorCode.toLowerCase())!, matchedBy: 'vendor code' };
    }
    if (p.email && byEmail.has(p.email.toLowerCase())) {
      return { id: byEmail.get(p.email.toLowerCase())!, matchedBy: 'email' };
    }
    if (p.phone && byPhone.has(p.phone)) {
      return { id: byPhone.get(p.phone)!, matchedBy: 'phone' };
    }
    if (p.companyName && byName.has(p.companyName.toLowerCase())) {
      return { id: byName.get(p.companyName.toLowerCase())!, matchedBy: 'name' };
    }
    return null;
  };
}

async function loadExistingInventoryIndex(tx: Transaction, companyId: number) {
  const res = await tx.query<{ id: number; sku: string }>(
    `SELECT id, sku FROM inventory_items WHERE company_id = $1`,
    [companyId]
  );
  const bySku = new Map<string, number>();
  for (const r of res.rows) {
    if (r.sku) bySku.set(r.sku.trim().toLowerCase(), Number(r.id));
  }
  return bySku;
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

export async function previewMasterDataImport(
  tx: Transaction,
  companyId: number,
  entity: ExcelMasterEntity,
  buf: Buffer,
  duplicateMode: DuplicateMode
): Promise<ExcelPreviewResult> {
  if (!isImportableEntity(entity)) {
    throw new AccountingError(
      400,
      `${entity} is an export-only financial register and cannot be imported via Excel.`,
      'EXPORT_ONLY_ENTITY'
    );
  }
  const { sheetName, rows } = await readFirstWorksheetRows(buf);
  const warnings: string[] = [];
  const previewRows: ExcelPreviewRow[] = [];

  if (rows.length === 0) {
    warnings.push('No data rows found beneath the header row.');
  }

  const seenKeys = new Set<string>();

  if (entity === 'customers') {
    const matchExisting = await loadExistingCustomerIndex(tx, companyId);
    for (const raw of rows) {
      const p = parseCustomerRow(raw);
      const dedupeKey = (p.customerCode || p.email || p.companyName).toLowerCase();
      if (dedupeKey && seenKeys.has(dedupeKey)) {
        p.errors.push('Duplicate row within the same Excel file');
      } else if (dedupeKey) {
        seenKeys.add(dedupeKey);
      }

      if (p.errors.length > 0) {
        previewRows.push({
          rowNumber: p.rowNumber,
          identifier: p.customerCode || p.email || `Row ${p.rowNumber}`,
          label: p.companyName || '—',
          secondary: p.customerType,
          action: 'error',
          reason: p.errors[0],
          errors: p.errors,
        });
        continue;
      }

      const match = matchExisting(p);
      if (match) {
        previewRows.push({
          rowNumber: p.rowNumber,
          identifier: p.customerCode || p.email || p.phone || `#${match.id}`,
          label: p.companyName,
          secondary: `${p.customerType}${p.phone ? ` · ${p.phone}` : ''}`,
          action: duplicateMode === 'update' ? 'update' : 'skip',
          matchedId: match.id,
          reason:
            duplicateMode === 'update'
              ? `Will update existing (matched by ${match.matchedBy})`
              : `Exists (matched by ${match.matchedBy}) — skipped`,
          errors: [],
        });
      } else {
        previewRows.push({
          rowNumber: p.rowNumber,
          identifier: p.customerCode || 'Auto',
          label: p.companyName,
          secondary: `${p.customerType}${p.phone ? ` · ${p.phone}` : ''}`,
          action: 'create',
          errors: [],
        });
      }
    }
  } else if (entity === 'vendors') {
    const matchExisting = await loadExistingVendorIndex(tx, companyId);
    for (const raw of rows) {
      const p = parseVendorRow(raw);
      const dedupeKey = (p.vendorCode || p.email || p.companyName).toLowerCase();
      if (dedupeKey && seenKeys.has(dedupeKey)) {
        p.errors.push('Duplicate row within the same Excel file');
      } else if (dedupeKey) {
        seenKeys.add(dedupeKey);
      }

      if (p.errors.length > 0) {
        previewRows.push({
          rowNumber: p.rowNumber,
          identifier: p.vendorCode || p.email || `Row ${p.rowNumber}`,
          label: p.companyName || '—',
          secondary: p.vendorCategory,
          action: 'error',
          reason: p.errors[0],
          errors: p.errors,
        });
        continue;
      }

      const match = matchExisting(p);
      if (match) {
        previewRows.push({
          rowNumber: p.rowNumber,
          identifier: p.vendorCode || p.email || p.phone || `#${match.id}`,
          label: p.companyName,
          secondary: `${p.vendorCategory}${p.phone ? ` · ${p.phone}` : ''}`,
          action: duplicateMode === 'update' ? 'update' : 'skip',
          matchedId: match.id,
          reason:
            duplicateMode === 'update'
              ? `Will update existing (matched by ${match.matchedBy})`
              : `Exists (matched by ${match.matchedBy}) — skipped`,
          errors: [],
        });
      } else {
        previewRows.push({
          rowNumber: p.rowNumber,
          identifier: p.vendorCode || 'Auto',
          label: p.companyName,
          secondary: `${p.vendorCategory}${p.phone ? ` · ${p.phone}` : ''}`,
          action: 'create',
          errors: [],
        });
      }
    }
  } else if (entity === 'inventory') {
    const bySku = await loadExistingInventoryIndex(tx, companyId);
    for (const raw of rows) {
      const p = parseInventoryRow(raw);
      const key = p.sku.toLowerCase();
      if (key && seenKeys.has(key)) {
        p.errors.push(`Duplicate SKU "${p.sku}" within the same Excel file`);
      } else if (key) {
        seenKeys.add(key);
      }

      if (p.errors.length > 0) {
        previewRows.push({
          rowNumber: p.rowNumber,
          identifier: p.sku || `Row ${p.rowNumber}`,
          label: p.name || '—',
          secondary: p.itemType,
          action: 'error',
          reason: p.errors[0],
          errors: p.errors,
        });
        continue;
      }

      const existingId = bySku.get(key);
      if (existingId) {
        previewRows.push({
          rowNumber: p.rowNumber,
          identifier: p.sku,
          label: p.name,
          secondary: `${p.itemType.replace(/_/g, ' ')} · cost ${p.unitCost}`,
          action: duplicateMode === 'update' ? 'update' : 'skip',
          matchedId: existingId,
          reason:
            duplicateMode === 'update'
              ? 'Will update existing item by SKU (on-hand stock unchanged)'
              : 'SKU already exists — skipped',
          errors: [],
        });
      } else {
        previewRows.push({
          rowNumber: p.rowNumber,
          identifier: p.sku,
          label: p.name,
          secondary: `${p.itemType.replace(/_/g, ' ')} · cost ${p.unitCost}${p.onHand > 0 ? ` · qty ${p.onHand}` : ''}`,
          action: 'create',
          errors: [],
        });
      }
    }
  } else if (entity === 'accounts') {
    const acctRes = await tx.query<{ id: number; code: string | null; name: string; account_type: string }>(
      `SELECT id, code, name, account_type FROM accounts WHERE company_id = $1`,
      [companyId]
    );
    const byCode = new Map<string, number>();
    const byName = new Map<string, number>();
    for (const a of acctRes.rows) {
      if (a.code) byCode.set(a.code.trim().toLowerCase(), Number(a.id));
      byName.set(a.name.trim().toLowerCase(), Number(a.id));
    }
    for (const raw of rows) {
      const p = parseAccountRow(raw);
      const dedupeKey = (p.code || p.name).toLowerCase();
      if (dedupeKey && seenKeys.has(dedupeKey)) {
        p.errors.push(`Duplicate account "${p.code || p.name}" within the same Excel file`);
      } else if (dedupeKey) {
        seenKeys.add(dedupeKey);
      }

      if (p.errors.length > 0) {
        previewRows.push({
          rowNumber: p.rowNumber,
          identifier: p.code || `Row ${p.rowNumber}`,
          label: p.name || '—',
          secondary: p.accountType,
          action: 'error',
          reason: p.errors[0],
          errors: p.errors,
        });
        continue;
      }

      const matchedByCode = p.code ? byCode.get(p.code.toLowerCase()) : undefined;
      const matchedByName = !p.code ? byName.get(p.name.toLowerCase()) : undefined;
      const existingId = matchedByCode ?? matchedByName;
      if (existingId) {
        previewRows.push({
          rowNumber: p.rowNumber,
          identifier: p.code || `#${existingId}`,
          label: p.name,
          secondary: p.accountType,
          action: duplicateMode === 'update' ? 'update' : 'skip',
          matchedId: existingId,
          reason:
            duplicateMode === 'update'
              ? `Will update existing account (matched by ${matchedByCode ? 'code' : 'name'})`
              : `Account already exists (matched by ${matchedByCode ? 'code' : 'name'}) — skipped`,
          errors: [],
        });
      } else {
        previewRows.push({
          rowNumber: p.rowNumber,
          identifier: p.code || 'Auto',
          label: p.name,
          secondary: p.accountType,
          action: 'create',
          errors: [],
        });
      }
    }
  } else if (entity === 'journals') {
    const [acctRes, existingJnRes] = await Promise.all([
      tx.query<{ id: number; code: string | null; name: string; is_active: boolean }>(
        `SELECT id, code, name, is_active FROM accounts WHERE company_id = $1`,
        [companyId]
      ),
      tx.query<{ id: number; entry_number: string; reference: string | null }>(
        `SELECT id, entry_number, reference FROM journal_transactions WHERE company_id = $1`,
        [companyId]
      ),
    ]);
    const acctByCode = new Map<string, { id: number; isActive: boolean }>();
    const acctByName = new Map<string, { id: number; isActive: boolean }>();
    for (const a of acctRes.rows) {
      const info = { id: Number(a.id), isActive: Boolean(a.is_active) };
      if (a.code) acctByCode.set(a.code.trim().toLowerCase(), info);
      acctByName.set(a.name.trim().toLowerCase(), info);
    }
    const existingByEntry = new Map<string, number>();
    const existingByRef = new Map<string, number>();
    for (const j of existingJnRes.rows) {
      existingByEntry.set(j.entry_number.trim().toLowerCase(), Number(j.id));
      if (j.reference) existingByRef.set(j.reference.trim().toLowerCase(), Number(j.id));
    }

    for (const grp of groupJournalRows(rows)) {
      const groupErrors = [...grp.errors];
      for (const line of grp.rows) {
        const acct =
          (line.accountCode ? acctByCode.get(line.accountCode.toLowerCase()) : undefined) ??
          (line.accountName ? acctByName.get(line.accountName.toLowerCase()) : undefined);
        if (!acct) {
          groupErrors.push(`Row ${line.rowNumber}: Account "${line.accountCode || line.accountName}" not found`);
        } else if (!acct.isActive) {
          groupErrors.push(`Row ${line.rowNumber}: Account "${line.accountCode || line.accountName}" is inactive`);
        }
      }
      if (groupErrors.length > 0) {
        previewRows.push({
          rowNumber: grp.rowNumber,
          identifier: grp.reference || grp.entryNumber || `Row ${grp.rowNumber}`,
          label: `${grp.txnDate || '—'} · ${grp.description || '—'}`,
          secondary: `${grp.rows.length} line(s) · Dr ${grp.totalDebit.toFixed(2)}`,
          action: 'error',
          reason: groupErrors[0],
          errors: groupErrors,
        });
        continue;
      }

      const matchedId =
        (grp.entryNumber ? existingByEntry.get(grp.entryNumber.toLowerCase()) : undefined) ??
        (grp.reference ? existingByRef.get(grp.reference.toLowerCase()) : undefined);
      if (matchedId) {
        previewRows.push({
          rowNumber: grp.rowNumber,
          identifier: grp.reference || grp.entryNumber || `#${matchedId}`,
          label: `${grp.txnDate} · ${grp.description}`,
          secondary: `${grp.rows.length} lines · ${grp.totalDebit.toFixed(2)}`,
          action: 'skip',
          matchedId,
          reason: 'Posted journal already exists — immutable entries are skipped',
          errors: [],
        });
      } else {
        previewRows.push({
          rowNumber: grp.rowNumber,
          identifier: grp.reference || 'New JV',
          label: `${grp.txnDate} · ${grp.description}`,
          secondary: `${grp.rows.length} lines · balanced ${grp.totalDebit.toFixed(2)}`,
          action: 'create',
          errors: [],
        });
      }
    }
  } else {
    const [custMatch, matRes, batchRes] = await Promise.all([
      loadExistingCustomerIndex(tx, companyId),
      tx.query<{ id: number; sku: string; usage_unit: string | null; item_type: string; is_active: boolean }>(
        `SELECT id, sku, usage_unit, item_type, is_active FROM inventory_items WHERE company_id = $1 AND is_active = TRUE`,
        [companyId]
      ),
      tx.query<{ id: number; school_customer_id: number; assessment_name: string; class_name: string }>(
        `SELECT id, school_customer_id, assessment_name, class_name FROM exam_assessment_batches WHERE company_id = $1`,
        [companyId]
      ),
    ]);
    const rawMats = matRes.rows.filter(r => r.item_type === 'raw_material');
    const rawBySku = new Map(rawMats.map(r => [r.sku.trim().toLowerCase(), Number(r.id)]));
    const defaultPaperId =
      rawMats.find(r => (r.usage_unit || '').toLowerCase().includes('sheet'))?.id ?? rawMats[0]?.id ?? null;
    const defaultTonerId =
      rawMats.find(
        r => Number(r.id) !== Number(defaultPaperId) && (r.usage_unit || '').toLowerCase().includes('impression')
      )?.id ??
      rawMats.find(r => Number(r.id) !== Number(defaultPaperId))?.id ??
      null;
    const existingBatches = new Map<string, number>();
    for (const b of batchRes.rows) {
      existingBatches.set(
        `${b.school_customer_id}::${b.assessment_name.trim().toLowerCase()}::${b.class_name.trim().toLowerCase()}`,
        Number(b.id)
      );
    }

    for (const grp of groupExamRows(rows)) {
      const groupErrors = [...grp.errors];
      const schoolMatch = custMatch({
        rowNumber: grp.rowNumber,
        customerCode: grp.schoolCode,
        companyName: grp.schoolName,
        name: grp.schoolName,
        customerType: 'school',
        email: null,
        phone: null,
        billingAddress: null,
        shippingAddress: null,
        terms: null,
        currencyCode: null,
        creditLimit: null,
        isTaxExempt: false,
        taxRegistrationNumber: null,
        notes: null,
        errors: [],
      });
      if (!schoolMatch) {
        groupErrors.push(`School customer "${grp.schoolName || grp.schoolCode}" not found`);
      }
      for (const p of grp.rows) {
        const paperId = p.paperSku ? rawBySku.get(p.paperSku.toLowerCase()) : defaultPaperId;
        const tonerId = p.tonerSku ? rawBySku.get(p.tonerSku.toLowerCase()) : defaultTonerId;
        if (!paperId) groupErrors.push(`Row ${p.rowNumber}: Active raw_material paper SKU "${p.paperSku || 'default'}" not found`);
        if (!tonerId) groupErrors.push(`Row ${p.rowNumber}: Active raw_material toner SKU "${p.tonerSku || 'default'}" not found`);
        if (paperId && tonerId && Number(paperId) === Number(tonerId)) {
          groupErrors.push(`Row ${p.rowNumber}: Paper and toner must be distinct raw_material items`);
        }
      }

      if (groupErrors.length > 0) {
        previewRows.push({
          rowNumber: grp.rowNumber,
          identifier: grp.className || `Row ${grp.rowNumber}`,
          label: `${grp.schoolName || grp.schoolCode || '—'} · ${grp.assessmentName || '—'}`,
          secondary: `${grp.rows.length} paper(s) · ${grp.learnersCount} learners`,
          action: 'error',
          reason: groupErrors[0],
          errors: groupErrors,
        });
        continue;
      }

      const existingBatchId = schoolMatch
        ? existingBatches.get(
            `${schoolMatch.id}::${grp.assessmentName.toLowerCase()}::${grp.className.toLowerCase()}`
          )
        : undefined;
      if (existingBatchId) {
        previewRows.push({
          rowNumber: grp.rowNumber,
          identifier: grp.className,
          label: `${grp.schoolName || grp.schoolCode} · ${grp.assessmentName}`,
          secondary: `${grp.rows.length} subject paper(s) · ${grp.learnersCount} learners`,
          action: 'skip',
          matchedId: existingBatchId,
          reason: 'Examination class batch already exists — skipped',
          errors: [],
        });
      } else {
        previewRows.push({
          rowNumber: grp.rowNumber,
          identifier: grp.className,
          label: `${grp.schoolName || grp.schoolCode} · ${grp.assessmentName}`,
          secondary: `${grp.rows.length} subject paper(s) · ${grp.learnersCount} learners`,
          action: 'create',
          errors: [],
        });
      }
    }
  }

  return {
    entity,
    sheetName,
    totalRows: previewRows.length,
    createCount: previewRows.filter(r => r.action === 'create').length,
    updateCount: previewRows.filter(r => r.action === 'update').length,
    skipCount: previewRows.filter(r => r.action === 'skip').length,
    errorCount: previewRows.filter(r => r.action === 'error').length,
    warnings,
    rows: previewRows,
  };
}

// ---------------------------------------------------------------------------
// Execute Import (per-row SAVEPOINT so valid rows succeed cleanly)
// ---------------------------------------------------------------------------

async function resolveDefaultInventoryAccounts(tx: Transaction, companyId: number) {
  const res = await tx.query<{ id: number; code: string; account_type: string }>(
    `SELECT id, code, account_type
       FROM accounts
      WHERE company_id = $1 AND is_active = TRUE
      ORDER BY code ASC`,
    [companyId]
  );
  const rows = res.rows;
  const assetAcct =
    rows.find(a => a.code === '1200')?.id ??
    rows.find(a => a.account_type === 'Inventory' || a.account_type === 'OtherCurrentAsset')?.id ??
    null;
  const cogsAcct =
    rows.find(a => a.code === '5000')?.id ??
    rows.find(a => a.account_type === 'CostOfGoodsSold' || a.account_type === 'Expense')?.id ??
    null;
  const incomeAcct =
    rows.find(a => a.code === '4000')?.id ??
    rows.find(a => a.account_type === 'Income')?.id ??
    null;
  return { assetAcct, cogsAcct, incomeAcct };
}

export async function importMasterDataWorkbook(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  entity: ExcelMasterEntity,
  buf: Buffer,
  duplicateMode: DuplicateMode,
  fileName?: string
): Promise<ExcelImportResult> {
  if (!isImportableEntity(entity)) {
    throw new AccountingError(
      400,
      `${entity} is an export-only financial register and cannot be imported via Excel.`,
      'EXPORT_ONLY_ENTITY'
    );
  }
  const { rows } = await readFirstWorksheetRows(buf);
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let failed = 0;
  let totalRows = rows.length;
  const errors: Array<{ rowNumber: number; identifier: string; message: string }> = [];

  if (entity === 'customers') {
    const matchExisting = await loadExistingCustomerIndex(tx, companyId);
    for (const raw of rows) {
      const p = parseCustomerRow(raw);
      const idLabel = p.customerCode || p.companyName || `Row ${p.rowNumber}`;
      if (p.errors.length > 0) {
        failed++;
        errors.push({ rowNumber: p.rowNumber, identifier: idLabel, message: p.errors.join('; ') });
        continue;
      }
      const sp = `sp_excel_row_${p.rowNumber}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const match = matchExisting(p);
        if (match) {
          if (duplicateMode === 'skip') {
            skipped++;
          } else {
            await updateCustomer(tx, companyId, actor, match.id, {
              name: p.name,
              companyName: p.companyName,
              customerType: p.customerType,
              email: p.email,
              phone: p.phone,
              billingAddress: p.billingAddress,
              shippingAddress: p.shippingAddress,
              terms: p.terms,
              ...(p.currencyCode ? { currencyCode: p.currencyCode } : {}),
              ...(p.creditLimit !== null ? { creditLimit: p.creditLimit } : {}),
              isTaxExempt: p.isTaxExempt,
              taxRegistrationNumber: p.taxRegistrationNumber,
              notes: p.notes,
            });
            updated++;
          }
        } else {
          await createCustomer(tx, companyId, actor, {
            name: p.name,
            companyName: p.companyName,
            customerType: p.customerType,
            email: p.email,
            phone: p.phone,
            billingAddress: p.billingAddress,
            shippingAddress: p.shippingAddress,
            terms: p.terms,
            currencyCode: p.currencyCode,
            creditLimit: p.creditLimit,
            isTaxExempt: p.isTaxExempt,
            taxRegistrationNumber: p.taxRegistrationNumber,
            notes: p.notes,
          });
          created++;
        }
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (err: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        failed++;
        errors.push({
          rowNumber: p.rowNumber,
          identifier: idLabel,
          message: err?.message || 'Failed to import customer row',
        });
      }
    }
  } else if (entity === 'vendors') {
    const matchExisting = await loadExistingVendorIndex(tx, companyId);
    for (const raw of rows) {
      const p = parseVendorRow(raw);
      const idLabel = p.vendorCode || p.companyName || `Row ${p.rowNumber}`;
      if (p.errors.length > 0) {
        failed++;
        errors.push({ rowNumber: p.rowNumber, identifier: idLabel, message: p.errors.join('; ') });
        continue;
      }
      const sp = `sp_excel_row_${p.rowNumber}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const match = matchExisting(p);
        if (match) {
          if (duplicateMode === 'skip') {
            skipped++;
          } else {
            await updateVendor(tx, companyId, actor, match.id, {
              name: p.name,
              companyName: p.companyName,
              vendorCategory: p.vendorCategory,
              email: p.email,
              phone: p.phone,
              address: p.address,
              taxId: p.taxId,
              terms: p.terms,
              ...(p.currencyCode ? { currencyCode: p.currencyCode } : {}),
              isPreferred: p.isPreferred,
              is1099Eligible: p.is1099Eligible,
              bankName: p.bankName,
              bankAccountName: p.bankAccountName,
              bankAccountNumber: p.bankAccountNumber,
              bankBranch: p.bankBranch,
              notes: p.notes,
            });
            updated++;
          }
        } else {
          await createVendor(tx, companyId, actor, {
            name: p.name,
            companyName: p.companyName,
            vendorCategory: p.vendorCategory,
            email: p.email,
            phone: p.phone,
            address: p.address,
            taxId: p.taxId,
            terms: p.terms,
            currencyCode: p.currencyCode,
            isPreferred: p.isPreferred,
            is1099Eligible: p.is1099Eligible,
            bankName: p.bankName,
            bankAccountName: p.bankAccountName,
            bankAccountNumber: p.bankAccountNumber,
            bankBranch: p.bankBranch,
            notes: p.notes,
          });
          created++;
        }
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (err: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        failed++;
        errors.push({
          rowNumber: p.rowNumber,
          identifier: idLabel,
          message: err?.message || 'Failed to import vendor row',
        });
      }
    }
  } else if (entity === 'inventory') {
    const bySku = await loadExistingInventoryIndex(tx, companyId);
    const { assetAcct, cogsAcct, incomeAcct } = await resolveDefaultInventoryAccounts(tx, companyId);
    for (const raw of rows) {
      const p = parseInventoryRow(raw);
      const idLabel = p.sku || p.name || `Row ${p.rowNumber}`;
      if (p.errors.length > 0) {
        failed++;
        errors.push({ rowNumber: p.rowNumber, identifier: idLabel, message: p.errors.join('; ') });
        continue;
      }
      const sp = `sp_excel_row_${p.rowNumber}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const existingId = bySku.get(p.sku.toLowerCase());
        if (existingId) {
          if (duplicateMode === 'skip') {
            skipped++;
          } else {
            await updateInventoryItem(tx, companyId, actor, existingId, {
              sku: p.sku,
              name: p.name,
              description: p.description,
              barcode: p.barcode,
              purchaseUnit: p.purchaseUnit,
              usageUnit: p.usageUnit,
              conversionFactor: p.conversionFactor,
              unitCost: p.unitCost,
              costBasis: 'usage',
              salesPrice: p.itemType === 'raw_material' ? 0 : p.salesPrice,
              reorderPoint: p.reorderPoint,
            });
            updated++;
          }
        } else {
          const isStockManaged = p.itemType === 'raw_material' || p.itemType === 'stationery';
          const cf6 = parseDecimal6(p.conversionFactor);
          const unitCost6 = parseDecimal6(p.unitCost);
          const onHand6 = isStockManaged ? parseDecimal6(p.onHand) : 0n;
          const reorder6 = parseDecimal6(p.reorderPoint);
          const purchaseUnitCost = Number((p.unitCost * p.conversionFactor).toFixed(6));
          const purchaseUnitCost6 = parseDecimal6(purchaseUnitCost);
          const costingMethod =
            p.itemType === 'printed_product'
              ? 'bom_rollup'
              : p.itemType === 'printing_service'
              ? 'standard_cost'
              : 'weighted_average';

          const ins = await tx.query<{ id: number }>(
            `INSERT INTO inventory_items (
               company_id, sku, name, item_type, description, barcode,
               purchase_unit_cost, unit_cost, avg_cost, sales_price,
               on_hand, reorder_point, purchase_unit, usage_unit,
               conversion_factor, costing_method, location,
               is_stock_managed, asset_account_id, cogs_account_id, income_account_id
             ) VALUES (
               $1, $2, $3, $4, $5, $6,
               $7::NUMERIC(19,6), $8::NUMERIC(19,6), $9::NUMERIC(19,6), $10::NUMERIC(19,4),
               $11::NUMERIC(19,6), $12::NUMERIC(19,6), $13, $14,
               $15::NUMERIC(19,6), $16, $17,
               $18, $19, $20, $21
             ) RETURNING id`,
            [
              companyId,
              p.sku,
              p.name,
              p.itemType,
              p.description,
              p.barcode,
              formatDecimal6(purchaseUnitCost6),
              formatDecimal6(unitCost6),
              formatDecimal6(unitCost6),
              p.itemType === 'raw_material' ? 0 : p.salesPrice,
              formatDecimal6(onHand6),
              formatDecimal6(reorder6),
              p.purchaseUnit,
              p.usageUnit,
              formatDecimal6(cf6),
              costingMethod,
              p.location,
              isStockManaged,
              assetAcct,
              cogsAcct,
              incomeAcct,
            ]
          );
          const newId = Number(ins.rows[0].id);
          bySku.set(p.sku.toLowerCase(), newId);

          if (isStockManaged && onHand6 > 0n) {
            await createLotOnReceipt(tx, companyId, actor, {
              itemId: newId,
              quantityBase: formatDecimal6(onHand6),
              unitCostBase: formatDecimal6(unitCost6),
              sourceType: 'opening_balance',
              sourceId: newId,
              location: p.location || 'Main',
              lotNumber: `OPEN-${p.sku.slice(0, 32)}`,
              isOpeningMigration: true,
              notes: 'Opening stock imported via Excel',
            });
          }
          created++;
        }
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (err: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        failed++;
        errors.push({
          rowNumber: p.rowNumber,
          identifier: idLabel,
          message: err?.message || 'Failed to import inventory item row',
        });
      }
    }
  } else if (entity === 'accounts') {
    const acctRes = await tx.query<{ id: number; code: string | null; name: string }>(
      `SELECT id, code, name FROM accounts WHERE company_id = $1`,
      [companyId]
    );
    const byCode = new Map<string, number>();
    const byName = new Map<string, number>();
    for (const a of acctRes.rows) {
      if (a.code) byCode.set(a.code.trim().toLowerCase(), Number(a.id));
      byName.set(a.name.trim().toLowerCase(), Number(a.id));
    }

    for (const raw of rows) {
      const p = parseAccountRow(raw);
      const idLabel = p.code || p.name || `Row ${p.rowNumber}`;
      if (p.errors.length > 0) {
        failed++;
        errors.push({ rowNumber: p.rowNumber, identifier: idLabel, message: p.errors.join('; ') });
        continue;
      }
      const sp = `sp_excel_row_${p.rowNumber}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const existingId =
          (p.code ? byCode.get(p.code.toLowerCase()) : undefined) ??
          (!p.code ? byName.get(p.name.toLowerCase()) : undefined);
        const parentId = p.parentCode ? byCode.get(p.parentCode.toLowerCase()) ?? null : null;
        if (p.parentCode && !parentId) {
          throw new AccountingError(400, `Parent account code "${p.parentCode}" was not found`, 'PARENT_NOT_FOUND');
        }
        if (existingId) {
          if (duplicateMode === 'skip') {
            skipped++;
          } else {
            await updateAccount(tx, companyId, actor, existingId, {
              code: p.code,
              name: p.name,
              description: p.description,
              parentId,
              detailType: p.detailType ?? undefined,
              isActive: p.isActive,
              isContra: p.isContra,
            });
            updated++;
          }
        } else {
          const createdAcct = await createAccount(tx, companyId, actor, {
            code: p.code,
            name: p.name,
            accountType: p.accountType,
            detailType: p.detailType,
            description: p.description,
            parentId,
            isContra: p.isContra,
          });
          if (createdAcct.code) byCode.set(createdAcct.code.toLowerCase(), createdAcct.id);
          byName.set(createdAcct.name.toLowerCase(), createdAcct.id);
          created++;
        }
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (err: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        failed++;
        errors.push({
          rowNumber: p.rowNumber,
          identifier: idLabel,
          message: err?.message || 'Failed to import account row',
        });
      }
    }
  } else if (entity === 'journals') {
    const [acctRes, existingJnRes] = await Promise.all([
      tx.query<{ id: number; code: string | null; name: string; is_active: boolean }>(
        `SELECT id, code, name, is_active FROM accounts WHERE company_id = $1`,
        [companyId]
      ),
      tx.query<{ id: number; entry_number: string; reference: string | null }>(
        `SELECT id, entry_number, reference FROM journal_transactions WHERE company_id = $1`,
        [companyId]
      ),
    ]);
    const acctByCode = new Map<string, { id: number; isActive: boolean }>();
    const acctByName = new Map<string, { id: number; isActive: boolean }>();
    for (const a of acctRes.rows) {
      const info = { id: Number(a.id), isActive: Boolean(a.is_active) };
      if (a.code) acctByCode.set(a.code.trim().toLowerCase(), info);
      acctByName.set(a.name.trim().toLowerCase(), info);
    }
    const existingByEntry = new Map<string, number>();
    const existingByRef = new Map<string, number>();
    for (const j of existingJnRes.rows) {
      existingByEntry.set(j.entry_number.trim().toLowerCase(), Number(j.id));
      if (j.reference) existingByRef.set(j.reference.trim().toLowerCase(), Number(j.id));
    }

    const groups = groupJournalRows(rows);
    totalRows = groups.length;
    for (const grp of groups) {
      const idLabel = grp.reference || grp.entryNumber || `Row ${grp.rowNumber}`;
      if (grp.errors.length > 0) {
        failed++;
        errors.push({ rowNumber: grp.rowNumber, identifier: idLabel, message: grp.errors.join('; ') });
        continue;
      }
      const existingId =
        (grp.entryNumber ? existingByEntry.get(grp.entryNumber.toLowerCase()) : undefined) ??
        (grp.reference ? existingByRef.get(grp.reference.toLowerCase()) : undefined);
      if (existingId) {
        skipped++;
        continue;
      }
      const sp = `sp_excel_grp_${grp.rowNumber}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const lines = grp.rows.map(line => {
          const acct =
            (line.accountCode ? acctByCode.get(line.accountCode.toLowerCase()) : undefined) ??
            (line.accountName ? acctByName.get(line.accountName.toLowerCase()) : undefined);
          if (!acct) {
            throw new AccountingError(
              400,
              `Row ${line.rowNumber}: Account "${line.accountCode || line.accountName}" not found`,
              'ACCOUNT_NOT_FOUND'
            );
          }
          if (!acct.isActive) {
            throw new AccountingError(
              400,
              `Row ${line.rowNumber}: Account "${line.accountCode || line.accountName}" is inactive`,
              'INACTIVE_ACCOUNT'
            );
          }
          return {
            accountId: acct.id,
            debit: line.debit,
            credit: line.credit,
            basis: line.basis,
            description: line.lineDescription,
          };
        });

        await postJournalEntry(tx, companyId, actor, {
          txnDate: grp.txnDate,
          reference: grp.reference || null,
          description: grp.description,
          sourceType: 'manual',
          isAdjusting: grp.isAdjusting,
          lines,
        });
        if (grp.reference) existingByRef.set(grp.reference.toLowerCase(), -1);
        created++;
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (err: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        failed++;
        errors.push({
          rowNumber: grp.rowNumber,
          identifier: idLabel,
          message: err?.message || 'Failed to post imported journal entry',
        });
      }
    }
  } else {
    const [custMatch, matRes, batchRes] = await Promise.all([
      loadExistingCustomerIndex(tx, companyId),
      tx.query<{ id: number; sku: string; usage_unit: string | null; item_type: string; is_active: boolean }>(
        `SELECT id, sku, usage_unit, item_type, is_active FROM inventory_items WHERE company_id = $1 AND is_active = TRUE`,
        [companyId]
      ),
      tx.query<{ id: number; school_customer_id: number; assessment_name: string; class_name: string }>(
        `SELECT id, school_customer_id, assessment_name, class_name FROM exam_assessment_batches WHERE company_id = $1`,
        [companyId]
      ),
    ]);
    const rawMats = matRes.rows.filter(r => r.item_type === 'raw_material');
    const rawBySku = new Map(rawMats.map(r => [r.sku.trim().toLowerCase(), Number(r.id)]));
    const defaultPaperId =
      rawMats.find(r => (r.usage_unit || '').toLowerCase().includes('sheet'))?.id ?? rawMats[0]?.id ?? null;
    const defaultTonerId =
      rawMats.find(
        r => Number(r.id) !== Number(defaultPaperId) && (r.usage_unit || '').toLowerCase().includes('impression')
      )?.id ??
      rawMats.find(r => Number(r.id) !== Number(defaultPaperId))?.id ??
      null;
    const existingBatches = new Set(
      batchRes.rows.map(
        b => `${b.school_customer_id}::${b.assessment_name.trim().toLowerCase()}::${b.class_name.trim().toLowerCase()}`
      )
    );

    const groups = groupExamRows(rows);
    totalRows = groups.length;
    for (const grp of groups) {
      const idLabel = `${grp.className || 'Class'} (${grp.assessmentName || `Row ${grp.rowNumber}`})`;
      if (grp.errors.length > 0) {
        failed++;
        errors.push({ rowNumber: grp.rowNumber, identifier: idLabel, message: grp.errors.join('; ') });
        continue;
      }
      const sp = `sp_excel_exam_${grp.rowNumber}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const schoolMatch = custMatch({
          rowNumber: grp.rowNumber,
          customerCode: grp.schoolCode,
          companyName: grp.schoolName,
          name: grp.schoolName,
          customerType: 'school',
          email: null,
          phone: null,
          billingAddress: null,
          shippingAddress: null,
          terms: null,
          currencyCode: null,
          creditLimit: null,
          isTaxExempt: false,
          taxRegistrationNumber: null,
          notes: null,
          errors: [],
        });
        if (!schoolMatch) {
          throw new AccountingError(
            404,
            `School customer "${grp.schoolName || grp.schoolCode}" not found`,
            'CUSTOMER_NOT_FOUND'
          );
        }
        const batchKey = `${schoolMatch.id}::${grp.assessmentName.toLowerCase()}::${grp.className.toLowerCase()}`;
        if (existingBatches.has(batchKey)) {
          skipped++;
          await tx.query(`RELEASE SAVEPOINT ${sp}`);
          continue;
        }

        const papers = grp.rows.map(p => {
          const rawPaperItemId = p.paperSku ? rawBySku.get(p.paperSku.toLowerCase()) : defaultPaperId;
          const rawTonerItemId = p.tonerSku ? rawBySku.get(p.tonerSku.toLowerCase()) : defaultTonerId;
          if (!rawPaperItemId || !rawTonerItemId) {
            throw new AccountingError(
              400,
              `Row ${p.rowNumber}: Valid raw_material Paper SKU and Toner SKU are required`,
              'INVALID_MATERIAL'
            );
          }
          return {
            subjectName: p.subjectName,
            pages: p.pages,
            copies: p.copies,
            rawPaperItemId: Number(rawPaperItemId),
            rawTonerItemId: Number(rawTonerItemId),
            printSide: p.printSide,
            bindingType: p.bindingType,
            productionDate: p.productionDate,
          };
        });

        await createExamBatch(tx, companyId, actor, {
          schoolCustomerId: schoolMatch.id,
          assessmentName: grp.assessmentName,
          className: grp.className,
          learnersCount: grp.learnersCount,
          pricePerLearner: grp.pricePerLearner,
          dueDate: grp.dueDate,
          priority: grp.priority,
          papers,
        });
        existingBatches.add(batchKey);
        created++;
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (err: any) {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        failed++;
        errors.push({
          rowNumber: grp.rowNumber,
          identifier: idLabel,
          message: err?.message || 'Failed to import examination class batch',
        });
      }
    }
  }

  const auditTableName =
    entity === 'inventory'
      ? 'inventory_items'
      : entity === 'journals'
      ? 'journal_transactions'
      : entity === 'exams'
      ? 'exam_assessment_batches'
      : entity;

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'MASTER_DATA_EXCEL_IMPORT',
    tableName: auditTableName,
    recordId: companyId,
    newValues: {
      entity,
      fileName: fileName ? String(fileName).slice(0, 160) : null,
      duplicateMode,
      totalRows,
      created,
      updated,
      skipped,
      failed,
    },
  });

  return {
    entity,
    totalRows,
    created,
    updated,
    skipped,
    failed,
    errors,
  };
}
