import crypto from 'node:crypto';
import { Transaction } from '@electric-sql/pglite';
import {
  AccountingError,
  ActorContext,
  createAccount,
  getCompanyAccountingPrefs,
} from './accountingEngine.ts';
import { formatDecimal4, parseDecimal4, RoundingMode } from '../lib/decimal.ts';
import { readMasterSettingsBundle } from './settingsService.ts';
import {
  DEFAULT_MASTER_SETTINGS,
  DocumentNumberingSettings,
  formatUnifiedDocumentNumber,
  normalizeUnifiedDesign,
} from '../../shared/settingsSchema.ts';

export interface ControlAccountMap {
  bank1010: number;
  ar1100: number;
  inventory1200: number;
  ap2000: number;
  salesTax2200: number;
  useTax1300: number;
  revenue4000: number;
  fxGain4900: number;
  cogs5000: number;
  fxLoss6900: number;
  openingBalanceEquity3900: number;
  baseCurrency: string;
  roundingMode: RoundingMode;
}

export async function resolveCommercialContext(
  tx: Transaction,
  companyId: number,
  actor: ActorContext
): Promise<ControlAccountMap> {
  const prefs = await getCompanyAccountingPrefs(tx, companyId);
  const compRes = await tx.query<{ base_currency: string }>(
    `SELECT base_currency FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const baseCurrency = compRes.rows[0]?.base_currency || 'MWK';

  const acctsRes = await tx.query<{
    id: number;
    code: string | null;
    account_type: string;
    is_active: boolean;
  }>(
    `SELECT id, code, account_type, is_active
       FROM accounts
      WHERE company_id = $1 AND is_active = TRUE
      ORDER BY id ASC`,
    [companyId]
  );

  const byCode = new Map<string, number>();
  const byType = new Map<string, number>();
  for (const r of acctsRes.rows) {
    if (r.code) byCode.set(r.code, Number(r.id));
    if (!byType.has(r.account_type)) byType.set(r.account_type, Number(r.id));
  }

  const ensureAccount = async (
    code: string,
    fallbackType: string,
    createSpec: { name: string; accountType: any; detailType: any; description: string }
  ): Promise<number> => {
    const exact = byCode.get(code) ?? byType.get(fallbackType);
    if (exact) return exact;
    const created = await createAccount(tx, companyId, actor, {
      code,
      name: createSpec.name,
      accountType: createSpec.accountType,
      detailType: createSpec.detailType,
      description: createSpec.description,
    });
    return created.id;
  };

  const bank1010 = await ensureAccount('1010', 'Bank', {
    name: 'Operating Checking',
    accountType: 'Bank',
    detailType: 'bank',
    description: 'Primary operating bank account',
  });
  const ar1100 = await ensureAccount('1100', 'AccountsReceivable', {
    name: 'Accounts Receivable',
    accountType: 'AccountsReceivable',
    detailType: 'accounts_receivable',
    description: 'Customer trade receivables',
  });
  const inventory1200 = await ensureAccount('1200', 'Inventory', {
    name: 'Inventory Asset',
    accountType: 'Inventory',
    detailType: 'other_current_asset',
    description: 'Stocked stationery and raw materials',
  });
  const ap2000 = await ensureAccount('2000', 'AccountsPayable', {
    name: 'Accounts Payable',
    accountType: 'AccountsPayable',
    detailType: 'accounts_payable',
    description: 'Vendor payables',
  });
  const salesTax2200 =
    byCode.get('2200') ??
    byType.get('OtherCurrentLiability') ??
    (
      await createAccount(tx, companyId, actor, {
        code: '2200',
        name: 'Sales Tax Payable',
        accountType: 'OtherCurrentLiability',
        detailType: 'other_current_liability',
        description: 'Collected sales & use tax liability',
      })
    ).id;

  const revenue4000 = await ensureAccount('4000', 'Income', {
    name: 'Printing & Sales Revenue',
    accountType: 'Income',
    detailType: 'income',
    description: 'Primary operating sales revenue',
  });
  // Use-tax clearing: holds use tax accrued on purchases until it is
  // reclassified to inventory/expense (or remitted). Resolved by code only —
  // never fall back to the sales-tax liability by type, or the entry would net.
  const useTax1300 =
    byCode.get('1300') ??
    (
      await createAccount(tx, companyId, actor, {
        code: '1300',
        name: 'Use Tax Clearing',
        accountType: 'OtherCurrentAsset',
        detailType: 'other_current_asset',
        description: 'Use tax accrued on purchases, pending reclassification or remittance',
      })
    ).id;
  const fxGain4900 =
    byCode.get('4900') ??
    revenue4000;
  const cogs5000 = await ensureAccount('5000', 'CostOfGoodsSold', {
    name: 'Cost of Goods Sold',
    accountType: 'CostOfGoodsSold',
    detailType: 'cost_of_goods_sold',
    description: 'Direct production & inventory COGS',
  });
  const fxLoss6900 =
    byCode.get('6900') ??
    byType.get('OtherExpense') ??
    byType.get('Expense') ??
    (
      await createAccount(tx, companyId, actor, {
        code: '6900',
        name: 'Other Non-Operating Expense',
        accountType: 'OtherExpense',
        detailType: 'other_expense',
        description: 'Foreign exchange loss & non-operating charges',
      })
    ).id;
  const openingBalanceEquity3900 =
    byCode.get('3900') ??
    (
      await createAccount(tx, companyId, actor, {
        code: '3900',
        name: 'Opening Balance Equity',
        accountType: 'Equity',
        detailType: 'equity',
        description: 'Offset for customer and supplier opening balances (D-2)',
      })
    ).id;

  return {
    bank1010,
    ar1100,
    inventory1200,
    ap2000,
    salesTax2200,
    useTax1300,
    revenue4000,
    fxGain4900,
    cogs5000,
    fxLoss6900,
    openingBalanceEquity3900,
    baseCurrency,
    roundingMode: prefs.roundingMode,
  };
}

export interface WorkflowControlAccounts extends ControlAccountMap {
  undeposited1050: number;
  purchasesInTransit1210: number;
  wip1250: number;
  grni2055: number;
  directLabourAbsorbed2110: number;
  spoilageVariance5100: number;
  machineOverhead6310: number;
}

export async function resolveWorkflowAccounts(
  tx: Transaction,
  companyId: number,
  actor: ActorContext
): Promise<WorkflowControlAccounts> {
  const base = await resolveCommercialContext(tx, companyId, actor);
  const acctsRes = await tx.query<{ id: number; code: string | null }>(
    `SELECT id, code FROM accounts WHERE company_id = $1 AND code IS NOT NULL`,
    [companyId]
  );
  const byCode = new Map<string, number>();
  for (const r of acctsRes.rows) {
    if (r.code) byCode.set(r.code, Number(r.id));
  }

  const ensureByCode = async (
    code: string,
    name: string,
    accountType: any,
    detailType: any,
    description: string
  ): Promise<number> => {
    const existing = byCode.get(code);
    if (existing) return existing;
    const created = await createAccount(tx, companyId, actor, {
      code,
      name,
      accountType,
      detailType,
      description,
    });
    byCode.set(code, created.id);
    return created.id;
  };

  const undeposited1050 = await ensureByCode(
    '1050',
    'Undeposited Funds',
    'OtherCurrentAsset',
    'other_current_asset',
    'Customer payments and cash receipts awaiting bank deposit'
  );
  const purchasesInTransit1210 = await ensureByCode(
    '1210',
    'Purchases In Transit',
    'OtherCurrentAsset',
    'other_current_asset',
    'Billed supplier inventory awaiting physical goods receipt'
  );
  const wip1250 = await ensureByCode(
    '1250',
    'Work in Progress (WIP)',
    'OtherCurrentAsset',
    'other_current_asset',
    'Issued raw materials, direct labour, and machine overhead on active print jobs'
  );
  const grni2055 = await ensureByCode(
    '2055',
    'Accrued Purchases (GRNI)',
    'OtherCurrentLiability',
    'other_current_liability',
    'Goods received not yet invoiced by supplier'
  );
  const directLabourAbsorbed2110 = await ensureByCode(
    '2110',
    'Direct Labour Absorbed',
    'OtherCurrentLiability',
    'other_current_liability',
    'Production labour cost absorbed into Work in Progress'
  );
  const spoilageVariance5100 = await ensureByCode(
    '5100',
    'Spoilage & Production Variance',
    'CostOfGoodsSold',
    'cost_of_goods_sold',
    'Production material waste, rework, and sunk WIP write-offs'
  );
  const machineOverhead6310 = await ensureByCode(
    '6310',
    'Machine Overhead Applied',
    'Expense',
    'expense',
    'Press and finishing machine click/running overhead absorbed to WIP'
  );

  return {
    ...base,
    undeposited1050,
    purchasesInTransit1210,
    wip1250,
    grni2055,
    directLabourAbsorbed2110,
    spoilageVariance5100,
    machineOverhead6310,
  };
}

/**
 * Exact 6-decimal parser for exchange rates and quantities.
 */
export function parseDecimal6(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined || value === '') return 0n;
  if (typeof value === 'bigint') return value * 1000000n;
  const raw = typeof value === 'number' ? String(value) : value.trim();
  if (!raw) return 0n;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) {
    throw new AccountingError(400, `Invalid numeric quantity/rate: "${raw}"`, 'INVALID_DECIMAL');
  }
  const neg = raw.startsWith('-');
  const unsigned = raw.replace(/^[+-]/, '');
  const [intRaw, fracRaw = ''] = unsigned.split('.');
  const intPart = BigInt(intRaw || '0');
  if (fracRaw.length <= 6) {
    const scaled = intPart * 1000000n + BigInt(fracRaw.padEnd(6, '0'));
    return neg ? -scaled : scaled;
  }
  const head6 = BigInt(fracRaw.slice(0, 6));
  const nextDigit = Number(fracRaw[6]);
  const restNonZero = /[1-9]/.test(fracRaw.slice(7));
  let rounded = head6;
  if (nextDigit > 5 || (nextDigit === 5 && (restNonZero || head6 % 2n === 1n))) {
    rounded += 1n;
  }
  const scaled = intPart * 1000000n + rounded;
  return neg ? -scaled : scaled;
}

export function formatDecimal6(scaled6: bigint): string {
  const neg = scaled6 < 0n;
  const abs = neg ? -scaled6 : scaled6;
  const whole = abs / 1000000n;
  const frac = (abs % 1000000n).toString().padStart(6, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/**
 * Exact BigInt rounding division: returns (numerator / denominator) rounded using HALF_EVEN or HALF_UP.
 */
export function divRoundBigInt(
  numerator: bigint,
  denominator: bigint,
  mode: RoundingMode = 'HALF_UP'
): bigint {
  if (denominator === 0n) throw new AccountingError(400, 'Division by zero in financial calculation');
  const neg = (numerator < 0n) !== (denominator < 0n);
  const a = numerator < 0n ? -numerator : numerator;
  const b = denominator < 0n ? -denominator : denominator;
  const q = a / b;
  const r = a % b;
  const twiceR = r * 2n;
  let rounded = q;
  if (twiceR > b) {
    rounded += 1n;
  } else if (twiceR === b) {
    if (mode === 'HALF_UP' || q % 2n === 1n) {
      rounded += 1n;
    }
  }
  return neg ? -rounded : rounded;
}

/**
 * Multiplies a 6-decimal quantity (qty6) by a 4-decimal rate (rate4) -> exact 4-decimal monetary amount.
 */
export function multiplyQty6ByRate4(
  qty6: bigint,
  rate4: bigint,
  mode: RoundingMode = 'HALF_UP'
): bigint {
  return divRoundBigInt(qty6 * rate4, 1000000n, mode);
}

/**
 * Multiplies a 4-decimal foreign monetary amount by a 6-decimal FX rate -> exact 4-decimal base currency amount.
 */
export function convertForeign4ToBase4(
  foreign4: bigint,
  exchangeRate6: bigint,
  mode: RoundingMode = 'HALF_UP'
): bigint {
  return divRoundBigInt(foreign4 * exchangeRate6, 1000000n, mode);
}

/**
 * Computes tax4 = subtotal4 * taxRatePct / 100 using exact BigInt arithmetic.
 */
export function computeTax4(
  taxableSubtotal4: bigint,
  taxRatePct6: bigint,
  mode: RoundingMode = 'HALF_UP'
): bigint {
  if (taxableSubtotal4 <= 0n || taxRatePct6 <= 0n) return 0n;
  return divRoundBigInt(taxableSubtotal4 * taxRatePct6, 100000000n, mode);
}

export function assertIsoDate(value: unknown, fieldName: string): string {
  const s = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new AccountingError(400, `${fieldName} must be formatted as YYYY-MM-DD`, 'INVALID_DATE');
  }
  const parsed = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== s) {
    throw new AccountingError(400, `${fieldName} is not a calendar-valid date`, 'INVALID_DATE');
  }
  return s;
}

export function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function addDaysToIso(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/** Robustly format a DATE/DATE-like value (string or JS Date) as YYYY-MM-DD. */
export function isoDateOnly(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const s = String(value);
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s.slice(0, 10) : d.toISOString().slice(0, 10);
}

/** Robustly format a TIMESTAMPTZ/date-like value (string or JS Date) as an ISO timestamp. */
export function toIsoTimestamp(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  const s = String(value);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toISOString();
}

export function advanceRecurringDate(
  dateIso: string,
  frequency: 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'annual'
): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  if (frequency === 'weekly') return addDaysToIso(dateIso, 7);
  if (frequency === 'biweekly') return addDaysToIso(dateIso, 14);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (frequency === 'monthly') dt.setUTCMonth(dt.getUTCMonth() + 1);
  else if (frequency === 'quarterly') dt.setUTCMonth(dt.getUTCMonth() + 3);
  else if (frequency === 'annual') dt.setUTCFullYear(dt.getUTCFullYear() + 1);
  return dt.toISOString().slice(0, 10);
}

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function resolveUnifiedNumberingConfig(
  tx: Transaction,
  companyId: number
): Promise<{ unifiedDesign: string; zeroPadding: number; documentNumbering: DocumentNumberingSettings }> {
  try {
    const { settings } = await readMasterSettingsBundle(tx, companyId);
    const dn = settings.documentNumbering;
    return {
      unifiedDesign: normalizeUnifiedDesign(dn.unifiedDesign),
      zeroPadding: Math.min(8, Math.max(3, Number(dn.zeroPadding) || 4)),
      documentNumbering: dn,
    };
  } catch {
    return {
      unifiedDesign: '',
      zeroPadding: 4,
      documentNumbering: DEFAULT_MASTER_SETTINGS.documentNumbering,
    };
  }
}

async function resolveDocNumberPolicy(
  tx: Transaction,
  companyId: number,
  fallbackPrefix: string
): Promise<{ prefix: string; unifiedDesign: string; zeroPadding: number }> {
  const { unifiedDesign, zeroPadding, documentNumbering: dn } = await resolveUnifiedNumberingConfig(tx, companyId);
  const map: Record<string, string> = {
    INV: dn.invoicePrefix,
    SR: dn.salesReceiptPrefix,
    EST: dn.quotePrefix,
    QT: dn.quotePrefix,
    CM: dn.creditNotePrefix,
    PMT: dn.receiptPrefix,
    RCP: dn.receiptPrefix,
    DN: dn.deliveryNotePrefix,
    PO: dn.purchaseOrderPrefix,
    BILL: dn.billPrefix,
    JOB: dn.jobPrefix,
    POS: dn.posPrefix,
  };
  const configured = map[fallbackPrefix.toUpperCase()];
  return {
    prefix: (configured || fallbackPrefix).trim().toUpperCase(),
    unifiedDesign,
    zeroPadding,
  };
}

async function nextSequenceForDesign(
  tx: Transaction,
  companyId: number,
  tableName: string,
  columnName: string,
  prefix: string,
  unifiedDesign: string,
  zeroPadding: number
): Promise<number> {
  if (unifiedDesign) {
    const pattern = `^${escapeRegex(prefix)}-${escapeRegex(unifiedDesign)}-([0-9]+)$`;
    const matchRes = await tx.query<{ max_seq: string | null }>(
      `SELECT MAX(SUBSTRING(${columnName} FROM $2)::BIGINT)::text AS max_seq
         FROM ${tableName}
        WHERE company_id = $1
          AND ${columnName} ~ $2`,
      [companyId, pattern]
    );
    const maxMatching = Number(matchRes.rows[0]?.max_seq ?? 0);
    return Number.isFinite(maxMatching) && maxMatching > 0 ? maxMatching + 1 : 1;
  }

  // Legacy path when no unified design is configured: monotonic MAX(id)+1000.
  const res = await tx.query<{ cnt: string | null }>(
    `SELECT (COALESCE(MAX(id), 0) + 1)::text AS cnt FROM ${tableName} WHERE company_id = $1`,
    [companyId]
  );
  void zeroPadding;
  return Number(res.rows[0]?.cnt ?? 1) + 1000;
}

export async function generateNextDocNumber(
  tx: Transaction,
  companyId: number,
  tableName: string,
  columnName: string,
  prefix: string
): Promise<string> {
  await tx.query(`SELECT id FROM companies WHERE id = $1 FOR UPDATE`, [companyId]);
  const policy = await resolveDocNumberPolicy(tx, companyId, prefix);
  const seq = await nextSequenceForDesign(
    tx,
    companyId,
    tableName,
    columnName,
    policy.prefix,
    policy.unifiedDesign,
    policy.zeroPadding
  );
  for (let i = 0; i < 40; i++) {
    const candidate = policy.unifiedDesign
      ? formatUnifiedDocumentNumber(policy.prefix, policy.unifiedDesign, seq + i, policy.zeroPadding)
      : `${policy.prefix}-${
          policy.zeroPadding > 4 ? String(seq + i).padStart(policy.zeroPadding, '0') : String(seq + i)
        }`;
    const exists = await tx.query<{ id: number }>(
      `SELECT id FROM ${tableName} WHERE company_id = $1 AND ${columnName} = $2 LIMIT 1`,
      [companyId, candidate]
    );
    if (exists.rows.length === 0) return candidate;
  }
  return policy.unifiedDesign
    ? formatUnifiedDocumentNumber(policy.prefix, policy.unifiedDesign, Date.now(), policy.zeroPadding)
    : `${policy.prefix}-${Date.now()}`;
}

/**
 * Read-only preview of the next number `generateNextDocNumber` would allocate.
 * Mirrors that function's math exactly so the UI shows what the commit path will
 * produce on an idle system. Never inserts or updates any row.
 */
export async function previewNextDocNumber(
  tx: Transaction,
  companyId: number,
  tableName: string,
  columnName: string,
  prefix: string
): Promise<string> {
  const policy = await resolveDocNumberPolicy(tx, companyId, prefix);
  const seq = await nextSequenceForDesign(
    tx,
    companyId,
    tableName,
    columnName,
    policy.prefix,
    policy.unifiedDesign,
    policy.zeroPadding
  );
  if (policy.unifiedDesign) {
    return formatUnifiedDocumentNumber(policy.prefix, policy.unifiedDesign, seq, policy.zeroPadding);
  }
  const numStr = policy.zeroPadding > 4 ? String(seq).padStart(policy.zeroPadding, '0') : String(seq);
  return `${policy.prefix}-${numStr}`;
}

export type SkuItemType =
  | 'raw_material'
  | 'printed_product'
  | 'stationery'
  | 'printing_service';

export const SKU_PREFIX: Record<SkuItemType, string> = {
  raw_material: 'RAW',
  printed_product: 'PRT',
  stationery: 'STN',
  printing_service: 'SRV',
};

function skuPrefix(itemType: string): string {
  return SKU_PREFIX[itemType as SkuItemType] || 'SKU';
}

/**
 * Read-only preview of the next auto-generated SKU for an item type. Mirrors
 * `generateSkuCode`'s math without consuming.
 */
export async function previewSkuCode(
  tx: Transaction,
  companyId: number,
  itemType: string
): Promise<string> {
  const prefix = skuPrefix(itemType);
  const { unifiedDesign, zeroPadding } = await resolveUnifiedNumberingConfig(tx, companyId);
  if (unifiedDesign) {
    const seq = await nextSequenceForDesign(
      tx,
      companyId,
      'inventory_items',
      'sku',
      prefix,
      unifiedDesign,
      zeroPadding
    );
    return formatUnifiedDocumentNumber(prefix, unifiedDesign, seq, zeroPadding);
  }
  const res = await tx.query<{ cnt: string | null }>(
    `SELECT (COALESCE(MAX(id), 0) + 1)::text AS cnt FROM inventory_items WHERE company_id = $1`,
    [companyId]
  );
  const seq = Number(res.rows[0]?.cnt ?? 1);
  return `${prefix}-${String(seq).padStart(4, '0')}`;
}

/**
 * Allocate the next auto-generated SKU for an item type. Race-safe: locks the
 * company row, then probes for a free case-insensitive code (mirrors
 * `generateNextDocNumber`). Used when the caller leaves the SKU blank or requests auto-generation.
 */
export async function generateSkuCode(
  tx: Transaction,
  companyId: number,
  itemType: string
): Promise<string> {
  await tx.query(`SELECT id FROM companies WHERE id = $1 FOR UPDATE`, [companyId]);
  const prefix = skuPrefix(itemType);
  const { unifiedDesign, zeroPadding } = await resolveUnifiedNumberingConfig(tx, companyId);
  let start: number;
  if (unifiedDesign) {
    start = await nextSequenceForDesign(
      tx,
      companyId,
      'inventory_items',
      'sku',
      prefix,
      unifiedDesign,
      zeroPadding
    );
  } else {
    const res = await tx.query<{ cnt: string | null }>(
      `SELECT (COALESCE(MAX(id), 0) + 1)::text AS cnt FROM inventory_items WHERE company_id = $1`,
      [companyId]
    );
    start = Number(res.rows[0]?.cnt ?? 1);
  }
  for (let i = 0; i < 40; i++) {
    const candidate = unifiedDesign
      ? formatUnifiedDocumentNumber(prefix, unifiedDesign, start + i, zeroPadding)
      : `${prefix}-${String(start + i).padStart(4, '0')}`;
    const exists = await tx.query<{ id: number }>(
      `SELECT id FROM inventory_items WHERE company_id = $1 AND LOWER(sku) = LOWER($2) LIMIT 1`,
      [companyId, candidate]
    );
    if (exists.rows.length === 0) return candidate;
  }
  return unifiedDesign
    ? formatUnifiedDocumentNumber(prefix, unifiedDesign, Date.now(), zeroPadding)
    : `${prefix}-${Date.now()}`;
}

export async function checkRouteIdempotency<T>(
  tx: Transaction,
  companyId: number,
  route: string,
  idempotencyKey: string | null | undefined,
  payload: unknown
): Promise<{ hit: true; statusCode: number; response: T } | { hit: false; payloadHash: string }> {
  const payloadHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  if (!idempotencyKey || !idempotencyKey.trim()) {
    return { hit: false, payloadHash };
  }
  const cleanKey = idempotencyKey.trim().slice(0, 128);
  const existing = await tx.query<{
    payload_hash: string;
    status_code: number;
    response_json: T;
  }>(
    `SELECT payload_hash, status_code, response_json
       FROM request_keys
      WHERE company_id = $1 AND route = $2 AND idempotency_key = $3
      LIMIT 1`,
    [companyId, route, cleanKey]
  );
  if (existing.rows.length === 0) {
    return { hit: false, payloadHash };
  }
  const prev = existing.rows[0];
  if (prev.payload_hash !== payloadHash) {
    throw new AccountingError(
      409,
      `Idempotency key "${cleanKey}" was already used with a different request payload`,
      'IDEMPOTENCY_CONFLICT'
    );
  }
  return { hit: true, statusCode: Number(prev.status_code) || 200, response: prev.response_json };
}

export async function saveRouteIdempotency(
  tx: Transaction,
  companyId: number,
  route: string,
  idempotencyKey: string | null | undefined,
  payloadHash: string,
  statusCode: number,
  responseJson: unknown,
  actorUserId: number
): Promise<void> {
  if (!idempotencyKey || !idempotencyKey.trim()) return;
  const cleanKey = idempotencyKey.trim().slice(0, 128);
  await tx.query(
    `INSERT INTO request_keys (
       company_id, route, idempotency_key, payload_hash, status_code, response_json, actor_user_id
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
     ON CONFLICT (company_id, route, idempotency_key) DO NOTHING`,
    [companyId, route, cleanKey, payloadHash, statusCode, JSON.stringify(responseJson), actorUserId]
  );
}

export interface CustomerCreditExposure {
  openInvoiceBalance4: bigint;
  unappliedCreditMemos4: bigint;
  unappliedReceipts4: bigint;
  exposure4: bigint;
  baseCurrencyCode: string;
  reportingCurrencyCode: string;
  reportingRate6: bigint;
  reportingOpenInvoiceBalance4: bigint;
  reportingUnappliedCreditMemos4: bigint;
  reportingUnappliedReceipts4: bigint;
  reportingExposure4: bigint;
  /** 'historical' = per-document FX at document date; 'current' = today's aggregate rate; 'base' = reporting currency is the base currency. */
  reportingRateMode: 'historical' | 'current' | 'base';
  mixedCurrenciesDetected: boolean;
}

/**
 * Authoritative credit exposure (D-9): open invoice balance minus unapplied
 * credit memos and unapplied ordinary receipts. Wallet funds are a separate
 * liability and deliberately excluded (D-4).
 *
 * All open documents are normalized into base currency (verified via each
 * document's stored FX snapshot) and also converted to the customer's
 * reporting currency when FX rates are available.
 */
export async function getCustomerCreditExposure(
  tx: Transaction,
  companyId: number,
  customerId: number
): Promise<CustomerCreditExposure> {
  const metaRes = await tx.query<{
    customer_currency: string | null;
    base_currency: string | null;
  }>(
    `SELECT c.currency_code AS customer_currency, co.base_currency
       FROM customers c
       JOIN companies co ON co.id = c.company_id
      WHERE c.company_id = $1 AND c.id = $2
      LIMIT 1`,
    [companyId, customerId]
  );
  const baseCurrencyCode = String(metaRes.rows[0]?.base_currency || 'MWK').trim().toUpperCase() || 'MWK';
  const reportingCurrencyCode =
    String(metaRes.rows[0]?.customer_currency || baseCurrencyCode).trim().toUpperCase() || baseCurrencyCode;

  const openInv = await tx.query<{
    currency_code: string | null;
    exchange_rate: string | null;
    balance_due: string;
    foreign_balance_due: string | null;
    invoice_date: string | null;
  }>(
    `SELECT currency_code, exchange_rate::text, balance_due::text, foreign_balance_due::text,
            invoice_date::text AS invoice_date
       FROM invoices
      WHERE company_id = $1 AND customer_id = $2
        AND is_sales_receipt = FALSE
        AND status NOT IN ('voided', 'draft')`,
    [companyId, customerId]
  );
  const openCm = await tx.query<{
    currency_code: string | null;
    exchange_rate: string | null;
    remaining_credit: string;
    foreign_remaining_credit: string | null;
    credit_date: string | null;
  }>(
    `SELECT currency_code, exchange_rate::text, remaining_credit::text, foreign_remaining_credit::text,
            credit_date::text AS credit_date
       FROM credit_memos
      WHERE company_id = $1 AND customer_id = $2 AND status <> 'voided'`,
    [companyId, customerId]
  );
  const unappliedPmt = await tx.query<{
    currency_code: string | null;
    exchange_rate: string | null;
    unapplied: string;
    payment_date: string | null;
  }>(
    `SELECT p.currency_code, p.exchange_rate::text, p.payment_date::text AS payment_date,
            (p.amount - COALESCE(alloc.alloc_sum, 0))::NUMERIC(19,4)::text AS unapplied
       FROM payments p
       LEFT JOIN (
         SELECT payment_id, SUM(amount) AS alloc_sum
           FROM payment_allocations
          WHERE company_id = $1
            AND reversed_at IS NULL
          GROUP BY payment_id
       ) alloc ON alloc.payment_id = p.id
      WHERE p.company_id = $1 AND p.customer_id = $2 AND p.is_voided = FALSE`,
    [companyId, customerId]
  );

  const { roundingMode } = await getCompanyAccountingPrefs(tx, companyId);
  const distinctCurrencies = new Set<string>();
  let openInvoiceBalance4 = 0n;
  let reportingOpenInvoiceBalance4 = 0n;
  let reportingUnappliedCreditMemos4 = 0n;
  let reportingUnappliedReceipts4 = 0n;

  // Historical reporting conversion: each document converts at the reporting->base
  // FX rate effective on its own document date, not today's rate applied to the
  // aggregate. Rates are cached per document date for this call.
  let reportingRate6 = 1000000n;
  if (reportingCurrencyCode !== baseCurrencyCode) {
    try {
      const fx = await resolveExchangeRate6(tx, companyId, reportingCurrencyCode, baseCurrencyCode, todayIsoDate());
      if (fx.rate6 > 0n) reportingRate6 = fx.rate6;
    } catch {
      reportingRate6 = 1000000n;
    }
  }
  const reportingRateCache = new Map<string, bigint>();
  const reportingRateAt = async (docDate: string | null | undefined): Promise<bigint> => {
    if (reportingCurrencyCode === baseCurrencyCode) return 1000000n;
    const key = docDate ? String(docDate).slice(0, 10) : '';
    const cached = reportingRateCache.get(key);
    if (cached !== undefined) return cached;
    let rate6 = reportingRate6;
    if (key) {
      try {
        const fx = await resolveExchangeRate6(tx, companyId, reportingCurrencyCode, baseCurrencyCode, key);
        if (fx.rate6 > 0n) rate6 = fx.rate6;
      } catch {
        // Fall back to today's rate for this document date.
      }
    }
    reportingRateCache.set(key, rate6);
    return rate6;
  };
  const toReportingHistorical = async (
    base4: bigint,
    docCurr: string,
    docRateStr: string | null,
    foreign4Known: bigint | null,
    docDate: string | null | undefined
  ): Promise<bigint> => {
    if (reportingCurrencyCode === baseCurrencyCode) return base4;
    let foreign4: bigint;
    if (foreign4Known !== null) {
      foreign4 = foreign4Known;
    } else if (docCurr === baseCurrencyCode) {
      foreign4 = base4;
    } else {
      const r6 = parseDecimal6(docRateStr || '1');
      foreign4 = r6 > 0n ? divRoundBigInt(base4 * 1000000n, r6, roundingMode) : base4;
    }
    if (docCurr === reportingCurrencyCode) return foreign4;
    const rateAt6 = await reportingRateAt(docDate);
    // foreign -> base via the document's stored snapshot, then base -> reporting
    // at the reporting rate effective on the document date.
    const docRate6 = docCurr === baseCurrencyCode ? 1000000n : parseDecimal6(docRateStr || '1');
    const baseEquivalent4 =
      docRate6 === 1000000n ? foreign4 : divRoundBigInt(foreign4 * docRate6, 1000000n, roundingMode);
    return rateAt6 > 0n ? divRoundBigInt(baseEquivalent4 * 1000000n, rateAt6, roundingMode) : baseEquivalent4;
  };

  for (const row of openInv.rows) {
    const docCurr = String(row.currency_code || baseCurrencyCode).trim().toUpperCase();
    distinctCurrencies.add(docCurr);
    const storedBase4 = parseDecimal4(row.balance_due);
    let contrib4: bigint;
    if (storedBase4 > 0n) {
      contrib4 = storedBase4;
    } else if (row.foreign_balance_due !== null && docCurr !== baseCurrencyCode) {
      const f4 = parseDecimal4(row.foreign_balance_due);
      const r6 = parseDecimal6(row.exchange_rate || '1');
      contrib4 = f4 > 0n && r6 > 0n ? convertForeign4ToBase4(f4, r6, roundingMode) : storedBase4;
    } else {
      contrib4 = storedBase4;
    }
    openInvoiceBalance4 += contrib4;
    const foreignKnown4 =
      row.foreign_balance_due !== null && docCurr !== baseCurrencyCode
        ? parseDecimal4(row.foreign_balance_due)
        : null;
    reportingOpenInvoiceBalance4 += await toReportingHistorical(
      contrib4,
      docCurr,
      row.exchange_rate,
      foreignKnown4,
      row.invoice_date
    );
  }

  let unappliedCreditMemos4 = 0n;
  for (const row of openCm.rows) {
    const docCurr = String(row.currency_code || baseCurrencyCode).trim().toUpperCase();
    distinctCurrencies.add(docCurr);
    const storedBase4 = parseDecimal4(row.remaining_credit);
    let contrib4: bigint;
    if (storedBase4 > 0n) {
      contrib4 = storedBase4;
    } else if (row.foreign_remaining_credit !== null && docCurr !== baseCurrencyCode) {
      const f4 = parseDecimal4(row.foreign_remaining_credit);
      const r6 = parseDecimal6(row.exchange_rate || '1');
      contrib4 = f4 > 0n && r6 > 0n ? convertForeign4ToBase4(f4, r6, roundingMode) : storedBase4;
    } else {
      contrib4 = storedBase4;
    }
    unappliedCreditMemos4 += contrib4;
    const foreignKnown4 =
      row.foreign_remaining_credit !== null && docCurr !== baseCurrencyCode
        ? parseDecimal4(row.foreign_remaining_credit)
        : null;
    reportingUnappliedCreditMemos4 += await toReportingHistorical(
      contrib4,
      docCurr,
      row.exchange_rate,
      foreignKnown4,
      row.credit_date
    );
  }

  let unappliedReceipts4 = 0n;
  for (const row of unappliedPmt.rows) {
    const docCurr = row.currency_code
      ? String(row.currency_code).trim().toUpperCase()
      : baseCurrencyCode;
    if (row.currency_code) distinctCurrencies.add(docCurr);
    const contrib4 = parseDecimal4(row.unapplied);
    unappliedReceipts4 += contrib4;
    reportingUnappliedReceipts4 += await toReportingHistorical(
      contrib4,
      docCurr,
      row.exchange_rate,
      null,
      row.payment_date
    );
  }

  const exposure4 = openInvoiceBalance4 - unappliedCreditMemos4 - unappliedReceipts4;
  const reportingExposure4 = reportingOpenInvoiceBalance4 - reportingUnappliedCreditMemos4 - reportingUnappliedReceipts4;
  const reportingRateMode: CustomerCreditExposure['reportingRateMode'] =
    reportingCurrencyCode === baseCurrencyCode ? 'base' : 'historical';

  return {
    openInvoiceBalance4,
    unappliedCreditMemos4,
    unappliedReceipts4,
    exposure4,
    baseCurrencyCode,
    reportingCurrencyCode,
    reportingRate6,
    reportingOpenInvoiceBalance4,
    reportingUnappliedCreditMemos4,
    reportingUnappliedReceipts4,
    reportingExposure4,
    reportingRateMode,
    mixedCurrenciesDetected: distinctCurrencies.size > 1,
  };
}

/**
 * Reconciles customers.balance against normalized base-currency AR exposure.
 */
export async function checkCustomerBalanceReconciliation(
  tx: Transaction,
  companyId: number,
  customerId?: number
): Promise<Array<{ customerId: number; storedBalance: string; normalizedExposure: string; variance: string }>> {
  const res = await tx.query<{ id: number; balance: string }>(
    `SELECT id, balance::text FROM customers WHERE company_id = $1 ${customerId ? 'AND id = $2' : ''} ORDER BY id ASC`,
    customerId ? [companyId, customerId] : [companyId]
  );
  const mismatches: Array<{ customerId: number; storedBalance: string; normalizedExposure: string; variance: string }> = [];
  for (const row of res.rows) {
    const cid = Number(row.id);
    const stored4 = parseDecimal4(row.balance);
    const { exposure4 } = await getCustomerCreditExposure(tx, companyId, cid);
    const diff4 = stored4 - exposure4;
    if (diff4 !== 0n) {
      mismatches.push({
        customerId: cid,
        storedBalance: formatDecimal4(stored4),
        normalizedExposure: formatDecimal4(exposure4),
        variance: formatDecimal4(diff4),
      });
    }
  }
  return mismatches;
}

/**
 * Recomputes customer AR balance deterministically from posted non-voided invoices,
 * unapplied credit memos, and unapplied payment remainders.
 */
export async function recalculateCustomerBalance(
  tx: Transaction,
  companyId: number,
  customerId: number
): Promise<string> {
  const { exposure4: net4 } = await getCustomerCreditExposure(tx, companyId, customerId);

  const formatted = formatDecimal4(net4);
  await tx.query(
    `UPDATE customers SET balance = $3::NUMERIC(19,4) WHERE company_id = $1 AND id = $2`,
    [companyId, customerId, formatted]
  );
  return formatted;
}

export interface VendorApExposure {
  openBillBalance4: bigint;
  unappliedVendorCredits4: bigint;
  unappliedBillPayments4: bigint;
  exposure4: bigint;
}

/**
 * Authoritative supplier exposure: open bills less unapplied vendor credits and
 * any cash advanced to the supplier. A negative exposure is a supplier
 * prepayment/credit position, not a customer-style credit limit.
 */
export async function getVendorApExposure(
  tx: Transaction,
  companyId: number,
  vendorId: number
): Promise<VendorApExposure> {
  const openBills = await tx.query<{ total_due: string }>(
    `SELECT COALESCE(SUM(balance_due), 0)::NUMERIC(19,4)::text AS total_due
       FROM bills
      WHERE company_id = $1 AND vendor_id = $2 AND status <> 'voided'`,
    [companyId, vendorId]
  );
  const credits = await tx.query<{ total_credit: string }>(
    `SELECT COALESCE(SUM(remaining_credit), 0)::NUMERIC(19,4)::text AS total_credit
       FROM vendor_credits
      WHERE company_id = $1 AND vendor_id = $2 AND status <> 'voided'`,
    [companyId, vendorId]
  );
  const unappliedPayments = await tx.query<{ unapplied: string }>(
    `SELECT COALESCE(SUM(bp.amount - COALESCE(alloc.alloc_sum, 0)), 0)::NUMERIC(19,4)::text AS unapplied
       FROM bill_payments bp
       LEFT JOIN (
         SELECT bill_payment_id, SUM(amount) AS alloc_sum
           FROM bill_payment_allocations
          WHERE company_id = $1
          GROUP BY bill_payment_id
       ) alloc ON alloc.bill_payment_id = bp.id
      WHERE bp.company_id = $1 AND bp.vendor_id = $2 AND bp.is_voided = FALSE`,
    [companyId, vendorId]
  );

  const openBillBalance4 = parseDecimal4(openBills.rows[0].total_due);
  const unappliedVendorCredits4 = parseDecimal4(credits.rows[0].total_credit);
  const unappliedBillPayments4 = parseDecimal4(unappliedPayments.rows[0].unapplied);

  return {
    openBillBalance4,
    unappliedVendorCredits4,
    unappliedBillPayments4,
    exposure4:
      openBillBalance4 - unappliedVendorCredits4 - unappliedBillPayments4,
  };
}

/**
 * Recomputes vendor AP balance deterministically from open bills, unapplied
 * vendor credits, and any unapplied supplier payment/prepayment.
 */
export async function recalculateVendorBalance(
  tx: Transaction,
  companyId: number,
  vendorId: number
): Promise<string> {
  const { exposure4: net4 } = await getVendorApExposure(tx, companyId, vendorId);
  const formatted = formatDecimal4(net4);
  await tx.query(
    `UPDATE vendors SET balance = $3::NUMERIC(19,4) WHERE company_id = $1 AND id = $2`,
    [companyId, vendorId, formatted]
  );
  return formatted;
}

/**
 * Resolves FX rate for (currencyCode -> baseCurrency) on txnDate. Returns '1.000000' when matching baseCurrency.
 */
export async function resolveExchangeRate6(
  tx: Transaction,
  companyId: number,
  currencyCode: string | undefined | null,
  baseCurrency: string,
  txnDate: string,
  explicitRate?: string | number | null
): Promise<{ currencyCode: string; rate6: bigint; rateStr: string }> {
  const code = String(currencyCode || baseCurrency).trim().toUpperCase().slice(0, 3) || baseCurrency;
  if (code === baseCurrency) {
    return { currencyCode: baseCurrency, rate6: 1000000n, rateStr: '1.000000' };
  }
  if (explicitRate !== undefined && explicitRate !== null && explicitRate !== '') {
    const r6 = parseDecimal6(explicitRate);
    if (r6 <= 0n) throw new AccountingError(400, 'Exchange rate must be greater than zero', 'INVALID_FX_RATE');
    return { currencyCode: code, rate6: r6, rateStr: formatDecimal6(r6) };
  }
  const res = await tx.query<{ rate: string }>(
    `SELECT rate::text
       FROM exchange_rates
      WHERE company_id = $1 AND from_currency = $2 AND to_currency = $3 AND rate_date <= $4::DATE
      ORDER BY rate_date DESC, id DESC
      LIMIT 1`,
    [companyId, code, baseCurrency, txnDate]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(
      400,
      `No exchange rate configured for ${code} -> ${baseCurrency} on or before ${txnDate}`,
      'MISSING_FX_RATE'
    );
  }
  const r6 = parseDecimal6(res.rows[0].rate);
  return { currencyCode: code, rate6: r6, rateStr: formatDecimal6(r6) };
}

export interface PaginationParams {
  enabled: boolean;
  limit: number;
  offset: number;
  page: number;
  search?: string;
  sortBy?: string;
  sortDir: 'ASC' | 'DESC';
}

export interface PaginationMeta {
  total: number;
  limit: number;
  offset: number;
  page: number;
  totalPages: number;
  hasMore: boolean;
}

export function parsePaginationParams(
  query: Record<string, any> | undefined,
  opts: { defaultLimit?: number; maxLimit?: number } = {}
): PaginationParams {
  const defaultLimit = opts.defaultLimit ?? 50;
  const maxLimit = opts.maxLimit ?? 200;
  const q = query || {};
  const hasPagingParam =
    q.limit !== undefined ||
    q.offset !== undefined ||
    q.page !== undefined ||
    q.cursor !== undefined ||
    q.paginated === 'true' ||
    q.paginated === '1';

  const rawLimit = q.limit !== undefined ? Number(q.limit) : defaultLimit;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), maxLimit) : defaultLimit;
  const rawPage = q.page !== undefined ? Number(q.page) : 1;
  const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1;
  const rawOffset = q.offset !== undefined ? Number(q.offset) : q.cursor !== undefined ? Number(q.cursor) : (page - 1) * limit;
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;
  const search = q.search !== undefined && String(q.search).trim() !== '' ? String(q.search).trim() : undefined;
  const sortBy = q.sortBy !== undefined && String(q.sortBy).trim() !== '' ? String(q.sortBy).trim() : undefined;
  const sortDir = String(q.sortDir || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  return {
    enabled: hasPagingParam,
    limit,
    offset,
    page: Math.floor(offset / limit) + 1,
    search,
    sortBy,
    sortDir,
  };
}

export function buildPaginationMeta(total: number, limit: number, offset: number): PaginationMeta {
  const safeLimit = limit > 0 ? limit : 50;
  const page = Math.floor(offset / safeLimit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));
  return {
    total,
    limit: safeLimit,
    offset,
    page,
    totalPages,
    hasMore: offset + safeLimit < total,
  };
}
