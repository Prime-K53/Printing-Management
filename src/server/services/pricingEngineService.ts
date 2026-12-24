import type { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { formatDecimal4, parseDecimal4, type RoundingMode, toMoneyNumber } from '../lib/decimal.ts';
import { AccountingError, ActorContext, getCompanyAccountingPrefs } from './accountingEngine.ts';
import { divRoundBigInt, todayIsoDate } from './commercialHelpers.ts';
import { resolveAuthoritativeItemCost } from './costingService.ts';
import { readMasterSettingsBundle } from './settingsService.ts';
import type { PricingRulesSettings } from '../../shared/settingsSchema.ts';

export type PricingRuleClass = 'base_rate' | 'discount' | 'price_adjustment';

export type PricingPriceMode =
  | 'fixed_price'
  | 'percent_discount'
  | 'fixed_discount'
  | 'markup_override'
  | 'fixed_increase'
  | 'fixed_decrease'
  | 'percent_increase'
  | 'percent_decrease';

export const VALID_PRICE_MODES: ReadonlySet<string> = new Set([
  'fixed_price',
  'percent_discount',
  'fixed_discount',
  'markup_override',
  'fixed_increase',
  'fixed_decrease',
  'percent_increase',
  'percent_decrease',
]);

export function isPriceAdjustmentMode(mode: string | null | undefined): boolean {
  return (
    mode === 'fixed_increase' ||
    mode === 'fixed_decrease' ||
    mode === 'percent_increase' ||
    mode === 'percent_decrease'
  );
}

export function inferRuleClass(
  priceMode: string | null | undefined,
  ruleType?: string | null,
  explicitClass?: string | null
): PricingRuleClass {
  if (isPriceAdjustmentMode(priceMode) || explicitClass === 'price_adjustment') {
    return 'price_adjustment';
  }
  if (
    explicitClass === 'discount' ||
    priceMode === 'percent_discount' ||
    priceMode === 'fixed_discount' ||
    ruleType === 'volume_discount' ||
    ruleType === 'promotional' ||
    ruleType === 'customer_promotional'
  ) {
    return 'discount';
  }
  return 'base_rate';
}

export type Queryable = {
  query: <T = any>(sql: string, params?: any[]) => Promise<{ rows: T[] }>;
};

export interface CustomerSegmentRecord {
  id: number;
  code: string;
  name: string;
  description: string | null;
  defaultDiscountPct: number;
  defaultTerms: string;
  sortOrder: number;
  isSystem: boolean;
  isActive: boolean;
  applicableClassifications: string[];
  defaultPriceListId: number | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  customerCount?: number;
}

export interface PriceListRecord {
  id: number;
  code: string;
  name: string;
  description: string | null;
  segmentId: number | null;
  segmentCode: string | null;
  segmentName: string | null;
  currencyCode: string;
  priority: number;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  isDefault: boolean;
  isActive: boolean;
  status: 'active' | 'inactive' | 'archived';
  branchId: number | null;
  warehouseId: number | null;
  parentPriceListId: number | null;
  archivedAt: string | null;
  ruleCount?: number;
}

export type AppliedPriceSource =
  | 'contract_specific'
  | 'negotiated'
  | 'customer_promotional'
  | 'price_list'
  | 'promotional'
  | 'volume_discount'
  | 'segment_default'
  | 'product_rule'
  | 'markup_default'
  | 'base_list';

export interface CandidateRuleExplanation {
  ruleId: number;
  name: string;
  ruleType: string;
  bucket: AppliedPriceSource;
  precedenceLevel: number;
  computedPrice: number;
  minQty: number;
  maxQty: number | null;
  stackingMode: string;
  selected: boolean;
  outcome: string;
}

export interface PricingConflictNotice {
  code: string;
  severity: 'warning' | 'error';
  message: string;
  ruleIds: number[];
}

export interface ResolvedPriceResult {
  itemId: number;
  variantId: number | null;
  itemName: string;
  itemType: string;
  quantity: number;
  customerId: number | null;
  branchId: number | null;
  warehouseId: number | null;
  segmentId: number | null;
  segmentCode: string | null;
  segmentName: string | null;
  priceListId: number | null;
  priceListName: string | null;
  listPrice: number;
  adjustedBasePrice: number;
  adjustmentAmount: number;
  adjustmentPct: number;
  unitCost: number;
  costMethod: string;
  resolvedPrice: number;
  grossProfit: number;
  grossMarginPct: number;
  markupPct: number;
  discountAmount: number;
  discountPct: number;
  lineTotal: number;
  appliedSource: AppliedPriceSource;
  ruleClass: PricingRuleClass;
  precedenceLevel: number;
  appliedRuleId: number | null;
  appliedRuleName: string | null;
  floorApplied: boolean;
  minAllowedPrice: number | null;
  belowCost: boolean;
  belowMinMargin: boolean;
  approvalRequired: boolean;
  approvalReasons: string[];
  stackingSteps: string[];
  conflicts: PricingConflictNotice[];
  explanation: {
    policyMode: string;
    stackingPolicy: string;
    promotionCompatibility: string;
    quantityDiscountPolicy: string;
    asOfDate: string;
    winningReason: string;
    candidates: CandidateRuleExplanation[];
  };
  availableTiers: Array<{
    ruleId: number;
    name: string;
    minQty: number;
    maxQty: number | null;
    unitPrice: number;
    discountPct: number;
  }>;
  nextTierBreak: {
    minQty: number;
    unitPrice: number;
    discountPct: number;
    ruleName: string;
  } | null;
}

export interface ReorderPriceChangeLine {
  lineOrder: number;
  itemId: number | null;
  variantId: number | null;
  variantName: string | null;
  description: string;
  quantity: number;
  taxable: boolean;
  previousRate: number;
  currentRate: number;
  listPrice: number;
  deltaAmount: number;
  deltaPct: number;
  changed: boolean;
  appliedSource: AppliedPriceSource | 'manual_item';
  appliedRuleId: number | null;
  appliedRuleName: string | null;
  appliedPriceListId: number | null;
  appliedDiscountPct: number;
}

export interface ProposedRuleInput {
  name?: string;
  ruleType?: string;
  ruleClass?: PricingRuleClass;
  priceMode: PricingPriceMode;
  ruleValue: number;
  minQty?: number;
  maxQty?: number | null;
  isPromotional?: boolean;
  stackingMode?: 'exclusive' | 'stackable' | 'best_price';
}

export interface ResolveItemPriceInput {
  customerId?: number | null;
  branchId?: number | null;
  warehouseId?: number | null;
  contractId?: number | null;
  segmentCode?: string | null;
  priceListId?: number | null;
  itemId: number;
  variantId?: number | null;
  quantity?: number | string;
  asOfDate?: string | null;
  /** Read-only simulation overrides (never persisted). */
  policyOverride?: Partial<PricingRulesSettings>;
  proposedRule?: ProposedRuleInput | null;
  proposedPromo?: ProposedRuleInput | null;
  proposedAdjustment?: ProposedRuleInput | null;
}

export const DEFAULT_CUSTOMER_SEGMENTS: Array<{
  code: string;
  name: string;
  description: string;
  defaultTerms: string;
  sortOrder: number;
  priceListCode: string;
  priceListName: string;
  priceListDescription: string;
  isDefaultPriceList: boolean;
}> = [
  {
    code: 'individual',
    name: 'Individual customers',
    description: 'Walk-in and retail individual buyers.',
    defaultTerms: 'Due on Receipt',
    sortOrder: 10,
    priceListCode: 'PL_INDIVIDUAL',
    priceListName: 'Individual retail',
    priceListDescription: 'Standard retail pricing for individual walk-in customers.',
    isDefaultPriceList: true,
  },
  {
    code: 'school',
    name: 'Schools',
    description: 'Primary, secondary, and tertiary educational institutions.',
    defaultTerms: 'Net 30',
    sortOrder: 20,
    priceListCode: 'PL_SCHOOL',
    priceListName: 'Schools',
    priceListDescription: 'Institutional pricing list for schools and exam printing.',
    isDefaultPriceList: false,
  },
  {
    code: 'corporate',
    name: 'Companies and offices',
    description: 'Private companies, SMEs, and corporate offices.',
    defaultTerms: 'Net 30',
    sortOrder: 30,
    priceListCode: 'PL_COMPANY',
    priceListName: 'Companies',
    priceListDescription: 'Corporate and office account pricing list.',
    isDefaultPriceList: false,
  },
  {
    code: 'wholesale',
    name: 'Wholesale retailers',
    description: 'High-volume retail shops and wholesale accounts.',
    defaultTerms: 'Net 15',
    sortOrder: 40,
    priceListCode: 'PL_WHOLESALE',
    priceListName: 'Wholesale retailers',
    priceListDescription: 'Wholesale pricing tiers for bulk retail buyers.',
    isDefaultPriceList: false,
  },
  {
    code: 'government',
    name: 'Government institutions and NGOs',
    description: 'Public ministries, parastatals, and non-governmental organizations.',
    defaultTerms: 'Net 30',
    sortOrder: 50,
    priceListCode: 'PL_GOVERNMENT',
    priceListName: 'Government institutions and NGOs',
    priceListDescription: 'Public sector and NGO contract pricing list.',
    isDefaultPriceList: false,
  },
  {
    code: 'reseller',
    name: 'Resellers and distributors',
    description: 'Trade resellers, print brokers, and regional distributors.',
    defaultTerms: 'Net 30',
    sortOrder: 60,
    priceListCode: 'PL_RESELLER',
    priceListName: 'Resellers and distributors',
    priceListDescription: 'Trade pricing list for resellers and distributors.',
    isDefaultPriceList: false,
  },
];

export const DETERMINISTIC_7_TIER_LABELS: Record<number, string> = {
  1: 'Valid contract-specific agreed price',
  2: 'Active approved customer-product negotiated price',
  3: 'Applicable customer-specific promotional price',
  4: 'Assigned customer price list',
  5: 'Applicable standard promotional price',
  6: 'Customer segment pricing',
  7: 'Standard selling price',
};

export function normalizeSegmentCode(raw: string | null | undefined): string {
  const v = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (v === 'nonprofit' || v === 'ngo') return 'government';
  if (v === 'retail') return 'individual';
  if (v === 'company' || v === 'companies') return 'corporate';
  return v || 'corporate';
}

/**
 * Authoritative BigInt fixed-precision profit metrics.
 * Gross Margin % = (Selling Price - Cost) / Selling Price * 100
 * Markup %       = (Selling Price - Cost) / Cost * 100
 * Never uses JS floating-point math as authority.
 */
export function computeProfitMetrics4(sellingPrice4: bigint, unitCost4: bigint): {
  grossProfit4: bigint;
  grossMarginPct: number;
  markupPct: number;
  grossMarginPct4: bigint;
  markupPct4: bigint;
} {
  const grossProfit4 = sellingPrice4 - unitCost4;
  // Scale by 1_000_000 = 100% * 10_000 (4 decimal places of %)
  const grossMarginPct4 =
    sellingPrice4 > 0n
      ? divRoundBigInt(grossProfit4 * 1000000n, sellingPrice4, 'HALF_EVEN')
      : 0n;
  const markupPct4 =
    unitCost4 > 0n
      ? divRoundBigInt(grossProfit4 * 1000000n, unitCost4, 'HALF_EVEN')
      : 0n;
  return {
    grossProfit4,
    grossMarginPct4,
    markupPct4,
    grossMarginPct: toMoneyNumber(grossMarginPct4),
    markupPct: toMoneyNumber(markupPct4),
  };
}

export function pctOf4(base4: bigint, pct4: bigint, roundingMode: RoundingMode = 'HALF_UP'): bigint {
  return divRoundBigInt(base4 * pct4, 1000000n, roundingMode);
}

export function computeGrossMarginFloor4(unitCost4: bigint, minMarginPct: number): bigint | null {
  if (unitCost4 <= 0n || minMarginPct <= 0 || minMarginPct >= 100) return null;
  const pct4 = parseDecimal4(minMarginPct);
  const denom4 = 1000000n - pct4;
  if (denom4 <= 0n) return null;
  // Ceiling division so resulting margin is ALWAYS >= minMarginPct
  const num = unitCost4 * 1000000n;
  const q = num / denom4;
  const r = num % denom4;
  return r > 0n ? q + 1n : q;
}

export async function ensureDefaultSegmentsAndPriceLists(
  tx: Queryable,
  companyId: number,
  baseCurrency = 'MWK'
): Promise<void> {
  const existingCount = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM customer_segments WHERE company_id = $1`,
    [companyId]
  );
  if (Number(existingCount.rows[0]?.cnt ?? 0) >= 6) return;

  for (const s of DEFAULT_CUSTOMER_SEGMENTS) {
    const segRes = await tx.query<{ id: number }>(
      `INSERT INTO customer_segments (
         company_id, code, name, description, default_discount_pct, default_terms, sort_order, is_system, is_active
       ) VALUES ($1, $2, $3, $4, 0, $5, $6, TRUE, TRUE)
       ON CONFLICT (company_id, code) DO UPDATE SET name = customer_segments.name
       RETURNING id`,
      [companyId, s.code, s.name, s.description, s.defaultTerms, s.sortOrder]
    );
    const segId = Number(segRes.rows[0].id);

    const plRes = await tx.query<{ id: number }>(
      `INSERT INTO price_lists (
         company_id, code, name, description, segment_id, currency_code, priority, is_default, is_active, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, 'active')
       ON CONFLICT (company_id, code) DO UPDATE SET segment_id = COALESCE(price_lists.segment_id, EXCLUDED.segment_id)
       RETURNING id`,
      [
        companyId,
        s.priceListCode,
        s.priceListName,
        s.priceListDescription,
        segId,
        baseCurrency,
        s.sortOrder,
        s.isDefaultPriceList,
      ]
    );
    const plId = Number(plRes.rows[0]?.id ?? 0);
    if (plId > 0) {
      await tx.query(
        `UPDATE customer_segments
            SET default_price_list_id = COALESCE(default_price_list_id, $3)
          WHERE company_id = $1 AND id = $2`,
        [companyId, segId, plId]
      );
    }
  }
}

export async function listCustomerSegments(
  tx: Queryable,
  companyId: number,
  opts: { includeInactive?: boolean } = {}
): Promise<CustomerSegmentRecord[]> {
  await ensureDefaultSegmentsAndPriceLists(tx, companyId);
  const res = await tx.query<any>(
    `SELECT cs.id, cs.code, cs.name, cs.description,
            cs.default_discount_pct::text AS default_discount_pct,
            cs.default_terms, cs.sort_order, cs.is_system, cs.is_active,
            cs.applicable_classifications, cs.default_price_list_id,
            cs.effective_from::text, cs.effective_to::text,
            (SELECT COUNT(*)::int FROM customers c
              WHERE c.company_id = cs.company_id
                AND (c.customer_segment_id = cs.id OR (c.customer_segment_id IS NULL AND c.customer_type = cs.code))) AS customer_count
       FROM customer_segments cs
      WHERE cs.company_id = $1
        ${opts.includeInactive ? '' : 'AND cs.is_active = TRUE'}
      ORDER BY cs.sort_order ASC, cs.name ASC`,
    [companyId]
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    code: r.code,
    name: r.name,
    description: r.description || null,
    defaultDiscountPct: Number(r.default_discount_pct ?? 0),
    defaultTerms: r.default_terms || 'Net 30',
    sortOrder: Number(r.sort_order ?? 100),
    isSystem: Boolean(r.is_system),
    isActive: Boolean(r.is_active),
    applicableClassifications: Array.isArray(r.applicable_classifications) ? r.applicable_classifications : [],
    defaultPriceListId: r.default_price_list_id != null ? Number(r.default_price_list_id) : null,
    effectiveFrom: r.effective_from ? String(r.effective_from).slice(0, 10) : null,
    effectiveTo: r.effective_to ? String(r.effective_to).slice(0, 10) : null,
    customerCount: Number(r.customer_count ?? 0),
  }));
}

export async function listPriceLists(
  tx: Queryable,
  companyId: number,
  opts: { includeInactive?: boolean; includeArchived?: boolean } = {}
): Promise<PriceListRecord[]> {
  await ensureDefaultSegmentsAndPriceLists(tx, companyId);
  const filters: string[] = ['pl.company_id = $1'];
  if (!opts.includeArchived) filters.push(`pl.status <> 'archived'`);
  if (!opts.includeInactive) filters.push(`pl.is_active = TRUE`);
  const res = await tx.query<any>(
    `SELECT pl.id, pl.code, pl.name, pl.description, pl.segment_id,
            cs.code AS segment_code, cs.name AS segment_name,
            pl.currency_code, pl.priority, pl.effective_from::text, pl.effective_to::text,
            pl.is_default, pl.is_active, pl.status, pl.branch_id, pl.warehouse_id,
            pl.parent_price_list_id, pl.archived_at::text,
            (SELECT COUNT(*)::int FROM pricing_rules pr
              WHERE pr.company_id = pl.company_id AND pr.price_list_id = pl.id
                AND pr.is_active = TRUE AND pr.status <> 'archived') AS rule_count
       FROM price_lists pl
       LEFT JOIN customer_segments cs ON cs.company_id = pl.company_id AND cs.id = pl.segment_id
      WHERE ${filters.join(' AND ')}
      ORDER BY pl.is_default DESC, pl.priority ASC, pl.name ASC`,
    [companyId]
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    code: r.code,
    name: r.name,
    description: r.description || null,
    segmentId: r.segment_id != null ? Number(r.segment_id) : null,
    segmentCode: r.segment_code || null,
    segmentName: r.segment_name || null,
    currencyCode: r.currency_code || 'MWK',
    priority: Number(r.priority ?? 100),
    effectiveFrom: r.effective_from ? String(r.effective_from).slice(0, 10) : null,
    effectiveTo: r.effective_to ? String(r.effective_to).slice(0, 10) : null,
    isDefault: Boolean(r.is_default),
    isActive: Boolean(r.is_active),
    status: (r.status || (r.is_active ? 'active' : 'inactive')) as PriceListRecord['status'],
    branchId: r.branch_id != null ? Number(r.branch_id) : null,
    warehouseId: r.warehouse_id != null ? Number(r.warehouse_id) : null,
    parentPriceListId: r.parent_price_list_id != null ? Number(r.parent_price_list_id) : null,
    archivedAt: r.archived_at ? String(r.archived_at) : null,
    ruleCount: Number(r.rule_count ?? 0),
  }));
}

export async function resolveCustomerSegmentAndPriceList(
  tx: Queryable,
  companyId: number,
  input: { customerType?: string | null; customerSegmentId?: number | null; priceListId?: number | null }
): Promise<{ customerType: string; segmentId: number | null; priceListId: number | null }> {
  await ensureDefaultSegmentsAndPriceLists(tx, companyId);

  let segRow: { id: number; code: string; default_price_list_id: number | null } | null = null;
  if (input.customerSegmentId && Number.isInteger(Number(input.customerSegmentId))) {
    const r = await tx.query<{ id: number; code: string; default_price_list_id: number | null }>(
      `SELECT id, code, default_price_list_id FROM customer_segments WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, Number(input.customerSegmentId)]
    );
    if (r.rows.length > 0) {
      segRow = {
        id: Number(r.rows[0].id),
        code: r.rows[0].code,
        default_price_list_id: r.rows[0].default_price_list_id != null ? Number(r.rows[0].default_price_list_id) : null,
      };
    }
  }

  const rawType = String(input.customerType || '').trim().toLowerCase();
  if (!segRow && rawType) {
    const lookupCode = normalizeSegmentCode(rawType);
    const r = await tx.query<{ id: number; code: string; default_price_list_id: number | null }>(
      `SELECT id, code, default_price_list_id FROM customer_segments WHERE company_id = $1 AND LOWER(code) = LOWER($2) LIMIT 1`,
      [companyId, lookupCode]
    );
    if (r.rows.length > 0) {
      segRow = {
        id: Number(r.rows[0].id),
        code: r.rows[0].code,
        default_price_list_id: r.rows[0].default_price_list_id != null ? Number(r.rows[0].default_price_list_id) : null,
      };
    }
  }

  if (!segRow) {
    const r = await tx.query<{ id: number; code: string; default_price_list_id: number | null }>(
      `SELECT id, code, default_price_list_id FROM customer_segments WHERE company_id = $1 AND code = 'corporate' LIMIT 1`,
      [companyId]
    );
    if (r.rows.length > 0) {
      segRow = {
        id: Number(r.rows[0].id),
        code: r.rows[0].code,
        default_price_list_id: r.rows[0].default_price_list_id != null ? Number(r.rows[0].default_price_list_id) : null,
      };
    }
  }

  const allowedTypes = new Set(['individual', 'school', 'corporate', 'wholesale', 'government', 'nonprofit', 'reseller']);
  const customerType =
    rawType && allowedTypes.has(rawType)
      ? rawType
      : segRow && allowedTypes.has(segRow.code)
      ? segRow.code
      : 'corporate';

  let priceListId: number | null = null;
  if (input.priceListId && Number.isInteger(Number(input.priceListId))) {
    const pl = await tx.query<{ id: number; status: string }>(
      `SELECT id, status FROM price_lists WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, Number(input.priceListId)]
    );
    if (pl.rows.length === 0) {
      throw new AccountingError(400, 'Selected price list does not exist', 'INVALID_PRICE_LIST');
    }
    if (pl.rows[0].status === 'archived') {
      throw new AccountingError(400, 'Archived price lists cannot be newly assigned', 'PRICE_LIST_ARCHIVED');
    }
    priceListId = Number(pl.rows[0].id);
  } else if (segRow?.default_price_list_id) {
    priceListId = segRow.default_price_list_id;
  } else if (segRow) {
    const pl = await tx.query<{ id: number }>(
      `SELECT id FROM price_lists
        WHERE company_id = $1 AND segment_id = $2 AND is_active = TRUE AND status = 'active'
        ORDER BY priority ASC, id ASC LIMIT 1`,
      [companyId, segRow.id]
    );
    if (pl.rows.length > 0) priceListId = Number(pl.rows[0].id);
  }

  return {
    customerType,
    segmentId: segRow?.id ?? null,
    priceListId,
  };
}

export async function upsertCustomerSegment(
  tx: Queryable,
  companyId: number,
  actor: ActorContext,
  id: number | null,
  input: {
    code?: string;
    name?: string;
    description?: string | null;
    defaultDiscountPct?: number | string;
    defaultTerms?: string;
    sortOrder?: number;
    isActive?: boolean;
    applicableClassifications?: string[];
    defaultPriceListId?: number | null;
    effectiveFrom?: string | null;
    effectiveTo?: string | null;
  }
): Promise<CustomerSegmentRecord> {
  if (input.effectiveFrom && input.effectiveTo && input.effectiveTo < input.effectiveFrom) {
    throw new AccountingError(400, 'Effective to date cannot precede effective from date', 'INVALID_DATE_RANGE');
  }
  const cleanClassifications = Array.isArray(input.applicableClassifications)
    ? Array.from(new Set(input.applicableClassifications.map(v => String(v || '').trim().toLowerCase()).filter(Boolean)))
    : undefined;

  if (id === null) {
    const name = String(input.name || '').trim();
    const code = normalizeSegmentCode(input.code || name);
    if (!name || !code) throw new AccountingError(400, 'Segment name and code are required');
    const disc = Math.min(100, Math.max(0, Number(input.defaultDiscountPct) || 0));
    const terms = String(input.defaultTerms || 'Net 30').trim().slice(0, 60) || 'Net 30';
    const r = await tx.query<any>(
      `INSERT INTO customer_segments (
         company_id, code, name, description, default_discount_pct, default_terms,
         sort_order, is_system, is_active, applicable_classifications,
         default_price_list_id, effective_from, effective_to, updated_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE,$8,$9::TEXT[],$10,$11,$12,$13)
       RETURNING *`,
      [
        companyId,
        code,
        name,
        input.description ? String(input.description).trim() : null,
        disc,
        terms,
        Math.trunc(Number(input.sortOrder) || 100),
        input.isActive !== false,
        cleanClassifications ?? [],
        input.defaultPriceListId ? Number(input.defaultPriceListId) : null,
        input.effectiveFrom || null,
        input.effectiveTo || null,
        actor.userId,
      ]
    );
    const row = r.rows[0];
    await writeAuditLog(tx as Transaction, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'CUSTOMER_SEGMENT_CREATED',
      tableName: 'customer_segments',
      recordId: Number(row.id),
      newValues: { code, name, defaultDiscountPct: disc },
    });
    const list = await listCustomerSegments(tx, companyId, { includeInactive: true });
    return list.find(s => s.id === Number(row.id))!;
  }

  const prevRes = await tx.query<any>(
    `SELECT * FROM customer_segments WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, id]
  );
  if (prevRes.rows.length === 0) throw new AccountingError(404, 'Customer segment not found');
  const prev = prevRes.rows[0];
  const nextName = input.name !== undefined ? String(input.name).trim() || prev.name : prev.name;
  const nextDesc = input.description !== undefined ? (input.description ? String(input.description).trim() : null) : prev.description;
  const nextDisc =
    input.defaultDiscountPct !== undefined
      ? Math.min(100, Math.max(0, Number(input.defaultDiscountPct) || 0))
      : Number(prev.default_discount_pct ?? 0);
  const nextTerms = input.defaultTerms !== undefined ? String(input.defaultTerms).trim().slice(0, 60) || prev.default_terms : prev.default_terms;
  const nextSort = input.sortOrder !== undefined ? Math.trunc(Number(input.sortOrder) || 100) : Number(prev.sort_order ?? 100);
  const nextActive = input.isActive !== undefined ? Boolean(input.isActive) : Boolean(prev.is_active);
  const nextClass = cleanClassifications !== undefined ? cleanClassifications : (prev.applicable_classifications ?? []);
  const nextDefPl = input.defaultPriceListId !== undefined
    ? (input.defaultPriceListId ? Number(input.defaultPriceListId) : null)
    : prev.default_price_list_id;
  const nextFrom = input.effectiveFrom !== undefined ? (input.effectiveFrom || null) : prev.effective_from;
  const nextTo = input.effectiveTo !== undefined ? (input.effectiveTo || null) : prev.effective_to;

  await tx.query<any>(
    `UPDATE customer_segments
        SET name = $3, description = $4, default_discount_pct = $5,
            default_terms = $6, sort_order = $7, is_active = $8,
            applicable_classifications = $9::TEXT[], default_price_list_id = $10,
            effective_from = $11, effective_to = $12, updated_by = $13
      WHERE company_id = $1 AND id = $2`,
    [companyId, id, nextName, nextDesc, nextDisc, nextTerms, nextSort, nextActive, nextClass, nextDefPl, nextFrom, nextTo, actor.userId]
  );
  await writeAuditLog(tx as Transaction, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_SEGMENT_UPDATED',
    tableName: 'customer_segments',
    recordId: id,
    oldValues: { name: prev.name, defaultDiscountPct: Number(prev.default_discount_pct), isActive: prev.is_active },
    newValues: { name: nextName, defaultDiscountPct: nextDisc, isActive: nextActive },
  });
  const list = await listCustomerSegments(tx, companyId, { includeInactive: true });
  return list.find(s => s.id === id)!;
}

export async function upsertPriceList(
  tx: Queryable,
  companyId: number,
  actor: ActorContext,
  id: number | null,
  input: {
    code?: string;
    name?: string;
    description?: string | null;
    segmentId?: number | null;
    currencyCode?: string;
    priority?: number;
    effectiveFrom?: string | null;
    effectiveTo?: string | null;
    isDefault?: boolean;
    isActive?: boolean;
    branchId?: number | null;
    warehouseId?: number | null;
  }
): Promise<PriceListRecord> {
  if (input.effectiveFrom && input.effectiveTo && input.effectiveTo < input.effectiveFrom) {
    throw new AccountingError(400, 'Effective to date cannot precede effective from date', 'INVALID_DATE_RANGE');
  }
  if (id === null) {
    const name = String(input.name || '').trim();
    const rawCode = String(input.code || name).trim().toUpperCase().replace(/[^A-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    if (!name || !rawCode) throw new AccountingError(400, 'Price list name and code are required');
    const code = rawCode.slice(0, 40);
    if (input.isDefault) {
      await tx.query(`UPDATE price_lists SET is_default = FALSE WHERE company_id = $1`, [companyId]);
    }
    const active = input.isActive !== false;
    const r = await tx.query<any>(
      `INSERT INTO price_lists (
         company_id, code, name, description, segment_id, currency_code, priority,
         effective_from, effective_to, is_default, is_active, status,
         branch_id, warehouse_id, owner_user_id, updated_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)
       RETURNING *`,
      [
        companyId,
        code,
        name,
        input.description ? String(input.description).trim() : null,
        input.segmentId ? Number(input.segmentId) : null,
        String(input.currencyCode || 'MWK').trim().toUpperCase().slice(0, 8),
        Math.trunc(Number(input.priority) || 100),
        input.effectiveFrom || null,
        input.effectiveTo || null,
        Boolean(input.isDefault),
        active,
        active ? 'active' : 'inactive',
        input.branchId ? Number(input.branchId) : null,
        input.warehouseId ? Number(input.warehouseId) : null,
        actor.userId,
      ]
    );
    const row = r.rows[0];
    await writeAuditLog(tx as Transaction, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'PRICE_LIST_CREATED',
      tableName: 'price_lists',
      recordId: Number(row.id),
      newValues: { code, name, segmentId: row.segment_id },
    });
    const list = await listPriceLists(tx, companyId, { includeInactive: true, includeArchived: true });
    return list.find(pl => pl.id === Number(row.id))!;
  }

  const prevRes = await tx.query<any>(
    `SELECT * FROM price_lists WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, id]
  );
  if (prevRes.rows.length === 0) throw new AccountingError(404, 'Price list not found');
  const prev = prevRes.rows[0];
  if (prev.status === 'archived') {
    throw new AccountingError(409, 'Archived price lists are read-only; duplicate to create an editable version', 'PRICE_LIST_ARCHIVED');
  }
  if (input.isDefault === true) {
    await tx.query(`UPDATE price_lists SET is_default = FALSE WHERE company_id = $1 AND id <> $2`, [companyId, id]);
  }
  const nextActive = input.isActive !== undefined ? Boolean(input.isActive) : Boolean(prev.is_active);
  await tx.query(
    `UPDATE price_lists
        SET name = $3, description = $4, segment_id = $5, currency_code = $6,
            priority = $7, effective_from = $8, effective_to = $9,
            is_default = $10, is_active = $11, status = $12,
            branch_id = $13, warehouse_id = $14, updated_by = $15
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      id,
      input.name !== undefined ? String(input.name).trim() || prev.name : prev.name,
      input.description !== undefined ? (input.description ? String(input.description).trim() : null) : prev.description,
      input.segmentId !== undefined ? (input.segmentId ? Number(input.segmentId) : null) : prev.segment_id,
      input.currencyCode !== undefined ? String(input.currencyCode).trim().toUpperCase().slice(0, 8) || prev.currency_code : prev.currency_code,
      input.priority !== undefined ? Math.trunc(Number(input.priority) || 100) : Number(prev.priority ?? 100),
      input.effectiveFrom !== undefined ? input.effectiveFrom || null : prev.effective_from,
      input.effectiveTo !== undefined ? input.effectiveTo || null : prev.effective_to,
      input.isDefault !== undefined ? Boolean(input.isDefault) : Boolean(prev.is_default),
      nextActive,
      nextActive ? 'active' : 'inactive',
      input.branchId !== undefined ? (input.branchId ? Number(input.branchId) : null) : prev.branch_id,
      input.warehouseId !== undefined ? (input.warehouseId ? Number(input.warehouseId) : null) : prev.warehouse_id,
      actor.userId,
    ]
  );
  await writeAuditLog(tx as Transaction, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PRICE_LIST_UPDATED',
    tableName: 'price_lists',
    recordId: id,
    oldValues: { name: prev.name, isActive: prev.is_active, isDefault: prev.is_default },
    newValues: { name: input.name ?? prev.name, isActive: nextActive, isDefault: input.isDefault ?? prev.is_default },
  });
  const list = await listPriceLists(tx, companyId, { includeInactive: true, includeArchived: true });
  return list.find(pl => pl.id === id)!;
}

export function computeAdjustmentDelta4(
  rule: any,
  basePrice4: bigint,
  roundingMode: RoundingMode = 'HALF_UP'
): bigint {
  const mode = String(rule.price_mode || '');
  const val4 = parseDecimal4(rule.rule_value ?? 0);
  if (val4 <= 0n) return 0n;
  if (mode === 'fixed_increase') return val4;
  if (mode === 'fixed_decrease') return -val4;
  if (mode === 'percent_increase') return pctOf4(basePrice4, val4, roundingMode);
  if (mode === 'percent_decrease') {
    const pct4 = val4 > 1000000n ? 1000000n : val4;
    return -pctOf4(basePrice4, pct4, roundingMode);
  }
  return 0n;
}

export function computeRulePrice4(
  rule: any,
  basePrice4: bigint,
  unitCost4: bigint,
  roundingMode: RoundingMode = 'HALF_UP'
): bigint {
  const mode = String(rule.price_mode || 'percent_discount');
  const val4 = parseDecimal4(rule.rule_value ?? 0);
  if (mode === 'fixed_price') {
    return val4 >= 0n ? val4 : 0n;
  }
  if (mode === 'percent_discount') {
    const pct4 = val4 > 1000000n ? 1000000n : val4 < 0n ? 0n : val4;
    const disc4 = pctOf4(basePrice4, pct4, roundingMode);
    return basePrice4 > disc4 ? basePrice4 - disc4 : 0n;
  }
  if (mode === 'fixed_discount') {
    const disc4 = val4 > 0n ? val4 : 0n;
    return basePrice4 > disc4 ? basePrice4 - disc4 : 0n;
  }
  if (mode === 'markup_override') {
    if (unitCost4 <= 0n) return basePrice4;
    const markup4 = pctOf4(unitCost4, val4, roundingMode);
    return unitCost4 + markup4;
  }
  if (isPriceAdjustmentMode(mode)) {
    const next = basePrice4 + computeAdjustmentDelta4(rule, basePrice4, roundingMode);
    return next > 0n ? next : 0n;
  }
  return basePrice4;
}

function computeFloor4(
  unitCost4: bigint,
  ruleMinSelling4: bigint | null,
  enforceMinSelling: boolean,
  minMarginPct: number,
  blockBelowCost: boolean
): bigint | null {
  let floor: bigint | null = null;
  if (enforceMinSelling && ruleMinSelling4 !== null && ruleMinSelling4 > 0n) {
    floor = ruleMinSelling4;
  }
  if (enforceMinSelling && unitCost4 > 0n && minMarginPct > 0 && minMarginPct < 100) {
    const marginFloor = computeGrossMarginFloor4(unitCost4, minMarginPct);
    if (marginFloor !== null && (floor === null || marginFloor > floor)) {
      floor = marginFloor;
    }
  }
  if (blockBelowCost && unitCost4 > 0n) {
    if (floor === null || unitCost4 > floor) floor = unitCost4;
  }
  return floor;
}

function ruleMatchesSource(
  rule: any,
  ctx: {
    customerId: number | null;
    branchId: number | null;
    warehouseId: number | null;
    contractId: number | null;
    segmentCode: string | null;
    priceListId: number | null;
    itemId: number;
    itemType: string;
    categoryName: string | null;
    allowBranchOverride: boolean;
  }
): { matches: boolean; bucket: AppliedPriceSource; level: number; specificity: number } {
  const rItemId = rule.item_id != null ? Number(rule.item_id) : null;
  const rItemType = rule.item_type ? String(rule.item_type).toLowerCase() : null;
  const rCat = rule.category_name ? String(rule.category_name).trim().toLowerCase() : null;
  if (rItemId !== null && rItemId !== ctx.itemId) return { matches: false, bucket: 'base_list', level: 7, specificity: 0 };
  if (rItemId === null && rItemType && rItemType !== ctx.itemType.toLowerCase()) {
    return { matches: false, bucket: 'base_list', level: 7, specificity: 0 };
  }
  if (rCat && (!ctx.categoryName || rCat !== ctx.categoryName.toLowerCase())) {
    return { matches: false, bucket: 'base_list', level: 7, specificity: 0 };
  }

  const rCustId = rule.customer_id != null ? Number(rule.customer_id) : null;
  const rPriceListId = rule.price_list_id != null ? Number(rule.price_list_id) : null;
  const rTier = rule.customer_tier ? normalizeSegmentCode(rule.customer_tier) : null;
  const normSeg = ctx.segmentCode ? normalizeSegmentCode(ctx.segmentCode) : null;
  const rBranchId = rule.branch_id != null ? Number(rule.branch_id) : null;
  const rWarehouseId = rule.warehouse_id != null ? Number(rule.warehouse_id) : null;
  const rContractId = rule.contract_id != null ? Number(rule.contract_id) : null;

  if (rCustId !== null && rCustId !== ctx.customerId) return { matches: false, bucket: 'base_list', level: 7, specificity: 0 };
  if (rPriceListId !== null && rPriceListId !== ctx.priceListId) return { matches: false, bucket: 'base_list', level: 7, specificity: 0 };
  if (rTier && (!normSeg || rTier !== normSeg)) return { matches: false, bucket: 'base_list', level: 7, specificity: 0 };
  if (rBranchId !== null && rBranchId !== ctx.branchId) return { matches: false, bucket: 'base_list', level: 7, specificity: 0 };
  if (rWarehouseId !== null) {
    if (!ctx.allowBranchOverride || rWarehouseId !== ctx.warehouseId) {
      return { matches: false, bucket: 'base_list', level: 7, specificity: 0 };
    }
  }
  if (rContractId !== null && ctx.contractId !== null && rContractId !== ctx.contractId) {
    return { matches: false, bucket: 'base_list', level: 7, specificity: 0 };
  }

  const itemSpec = rItemId !== null ? 40 : rCat ? 25 : rItemType ? 15 : 0;
  const scopeSpec =
    (rContractId !== null ? 50 : 0) +
    (rCustId !== null ? 40 : 0) +
    (rBranchId !== null ? 20 : 0) +
    (rWarehouseId !== null ? 15 : 0) +
    (rPriceListId !== null ? 25 : 0) +
    (rTier !== null ? 20 : 0);
  const minQtySpec = Math.min(20, Math.floor(Number(rule.min_qty ?? 0)));

  const rType = String(rule.rule_type || '');
  const isPromo = Boolean(rule.is_promotional) || rType === 'promotional' || rType === 'customer_promotional';

  // Exact 7-level deterministic classification:
  // 1. Valid contract-specific agreed price
  if (rType === 'contract_specific' || (rContractId !== null && rCustId !== null)) {
    return { matches: true, bucket: 'contract_specific', level: 1, specificity: 140 + itemSpec + scopeSpec + minQtySpec };
  }
  // 2. Active approved customer-product negotiated price
  if (rType === 'customer_specific' && rCustId !== null) {
    return { matches: true, bucket: 'negotiated', level: 2, specificity: 120 + itemSpec + scopeSpec + minQtySpec };
  }
  // 3. Applicable customer-specific promotional price
  if (rType === 'customer_promotional' || (isPromo && rCustId !== null)) {
    return { matches: true, bucket: 'customer_promotional', level: 3, specificity: 100 + itemSpec + scopeSpec + minQtySpec };
  }
  // 4. Assigned customer price list (or volume tier bound to the price list)
  if (rPriceListId !== null) {
    return {
      matches: true,
      bucket: rType === 'volume_discount' ? 'volume_discount' : 'price_list',
      level: 4,
      specificity: 80 + itemSpec + scopeSpec + minQtySpec,
    };
  }
  // 5. Applicable standard promotional price
  if (isPromo) {
    return { matches: true, bucket: 'promotional', level: 5, specificity: 60 + itemSpec + scopeSpec + minQtySpec };
  }
  // 6. Customer segment / tier pricing or global volume discount
  if (rType === 'customer_tier' || rTier !== null || rType === 'volume_discount' || Number(rule.min_qty ?? 1) > 1) {
    return {
      matches: true,
      bucket: rType === 'volume_discount' || Number(rule.min_qty ?? 1) > 1 ? 'volume_discount' : 'segment_default',
      level: 6,
      specificity: 40 + itemSpec + scopeSpec + minQtySpec,
    };
  }
  // 7. Standard product/service rule fallback
  return { matches: true, bucket: 'product_rule', level: 7, specificity: 20 + itemSpec + minQtySpec };
}

function getPrecedenceRank(precedence: string, bucket: AppliedPriceSource, defaultLevel: number): number {
  if (precedence === 'deterministic_7_tier') return defaultLevel;
  const orders: Record<string, AppliedPriceSource[]> = {
    customer_specific: ['contract_specific', 'negotiated', 'customer_promotional', 'price_list', 'promotional', 'volume_discount', 'product_rule', 'segment_default', 'markup_default', 'base_list'],
    tier_volume: ['contract_specific', 'customer_promotional', 'promotional', 'volume_discount', 'price_list', 'negotiated', 'product_rule', 'segment_default', 'markup_default', 'base_list'],
    product_rule: ['product_rule', 'contract_specific', 'negotiated', 'customer_promotional', 'promotional', 'volume_discount', 'price_list', 'segment_default', 'markup_default', 'base_list'],
    markup_default: ['markup_default', 'contract_specific', 'negotiated', 'customer_promotional', 'promotional', 'volume_discount', 'price_list', 'product_rule', 'segment_default', 'base_list'],
  };
  const order = orders[precedence];
  if (!order) return defaultLevel;
  const idx = order.indexOf(bucket);
  return idx >= 0 ? idx + 1 : order.length + 1;
}

export async function resolveItemPrice(
  tx: Queryable,
  companyId: number,
  input: ResolveItemPriceInput
): Promise<ResolvedPriceResult> {
  const qty = Math.max(0.0001, Number(input.quantity ?? 1) || 1);
  const asOfDate = input.asOfDate ? String(input.asOfDate).slice(0, 10) : todayIsoDate();
  const { roundingMode } = await getCompanyAccountingPrefs(tx as Transaction, companyId);

  const itemRes = await tx.query<any>(
    `SELECT id, name, item_type, sales_price::text, avg_cost::text, unit_cost::text
       FROM inventory_items
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, Number(input.itemId)]
  );
  if (itemRes.rows.length === 0) {
    throw new AccountingError(404, `Item #${input.itemId} not found`, 'ITEM_NOT_FOUND');
  }
  const item = itemRes.rows[0];
  let basePrice4 = parseDecimal4(item.sales_price ?? 0);
  let unitCost4 = parseDecimal4(Number(item.avg_cost ?? 0) > 0 ? item.avg_cost : item.unit_cost ?? 0);
  let costMethod = 'inventory_avg_cost';

  const variantId = input.variantId ? Number(input.variantId) : null;
  if (variantId) {
    const vRes = await tx.query<any>(
      `SELECT id, sales_price::text, unit_cost::text
         FROM item_variants
        WHERE company_id = $1 AND id = $2 AND item_id = $3
        LIMIT 1`,
      [companyId, variantId, Number(input.itemId)]
    );
    if (vRes.rows.length > 0) {
      const vPrice4 = parseDecimal4(vRes.rows[0].sales_price ?? 0);
      const vCost4 = parseDecimal4(vRes.rows[0].unit_cost ?? 0);
      if (vPrice4 > 0n) basePrice4 = vPrice4;
      if (vCost4 > 0n) unitCost4 = vCost4;
    }
  }

  // Pull authoritative cost from FIFO/BOM costing service (stays strictly separate from selling-price adjustments)
  try {
    const authCost = await resolveAuthoritativeItemCost(
      tx as Transaction,
      companyId,
      Number(input.itemId),
      roundingMode,
      variantId
    );
    const authCost4 = parseDecimal4(authCost.effectiveUnitCost ?? '0');
    if (authCost4 > 0n) {
      unitCost4 = authCost4;
      costMethod = authCost.costingMethod;
    }
  } catch {
    // Fallback to item/variant avg_cost if costing helper encounters an unconfigured schema edge case
  }

  await ensureDefaultSegmentsAndPriceLists(tx, companyId);
  let customerId: number | null = input.customerId ? Number(input.customerId) : null;
  const branchId: number | null = input.branchId ? Number(input.branchId) : null;
  const warehouseId: number | null = input.warehouseId ? Number(input.warehouseId) : null;
  const contractId: number | null = input.contractId ? Number(input.contractId) : null;
  let segmentId: number | null = null;
  let segmentCode: string | null = input.segmentCode ? normalizeSegmentCode(input.segmentCode) : null;
  let segmentName: string | null = null;
  let segmentDefaultDiscountPct = 0;
  let priceListId: number | null = input.priceListId ? Number(input.priceListId) : null;
  let priceListName: string | null = null;

  if (customerId) {
    const cRes = await tx.query<any>(
      `SELECT c.id, c.customer_type, c.customer_segment_id, c.price_list_id,
              cs.id AS seg_id, cs.code AS seg_code, cs.name AS seg_name,
              cs.default_discount_pct::text AS seg_disc, cs.is_active AS seg_active,
              cs.effective_from::text AS seg_from, cs.effective_to::text AS seg_to,
              pl.id AS pl_id, pl.name AS pl_name, pl.is_active AS pl_active, pl.status AS pl_status,
              pl.effective_from::text AS pl_from, pl.effective_to::text AS pl_to
         FROM customers c
         LEFT JOIN customer_segments cs ON cs.company_id = c.company_id AND cs.id = c.customer_segment_id
         LEFT JOIN price_lists pl ON pl.company_id = c.company_id AND pl.id = c.price_list_id
        WHERE c.company_id = $1 AND c.id = $2
        LIMIT 1`,
      [companyId, customerId]
    );
    if (cRes.rows.length > 0) {
      const c = cRes.rows[0];
      const segActive =
        c.seg_active !== false &&
        (!c.seg_from || String(c.seg_from).slice(0, 10) <= asOfDate) &&
        (!c.seg_to || String(c.seg_to).slice(0, 10) >= asOfDate);
      segmentId = c.seg_id != null && segActive ? Number(c.seg_id) : null;
      segmentCode = c.seg_code || normalizeSegmentCode(c.customer_type);
      segmentName = c.seg_name || null;
      segmentDefaultDiscountPct = segActive ? Number(c.seg_disc ?? 0) : 0;

      const plValid =
        c.pl_id != null &&
        c.pl_active !== false &&
        c.pl_status !== 'archived' &&
        (!c.pl_from || String(c.pl_from).slice(0, 10) <= asOfDate) &&
        (!c.pl_to || String(c.pl_to).slice(0, 10) >= asOfDate);
      if (!priceListId && plValid) {
        priceListId = Number(c.pl_id);
        priceListName = c.pl_name || null;
      }
    } else {
      customerId = null;
    }
  }

  if (!segmentId && segmentCode) {
    const sRes = await tx.query<any>(
      `SELECT id, code, name, default_discount_pct::text AS seg_disc
         FROM customer_segments
        WHERE company_id = $1 AND LOWER(code) = LOWER($2) AND is_active = TRUE
          AND (effective_from IS NULL OR effective_from <= $3::DATE)
          AND (effective_to IS NULL OR effective_to >= $3::DATE)
        LIMIT 1`,
      [companyId, segmentCode, asOfDate]
    );
    if (sRes.rows.length > 0) {
      segmentId = Number(sRes.rows[0].id);
      segmentCode = sRes.rows[0].code;
      segmentName = sRes.rows[0].name;
      segmentDefaultDiscountPct = Number(sRes.rows[0].seg_disc ?? 0);
    }
  }

  if (!priceListId && segmentId) {
    const plRes = await tx.query<any>(
      `SELECT id, name FROM price_lists
        WHERE company_id = $1 AND segment_id = $2 AND is_active = TRUE AND status = 'active'
          AND (effective_from IS NULL OR effective_from <= $3::DATE)
          AND (effective_to IS NULL OR effective_to >= $3::DATE)
        ORDER BY priority ASC, id ASC LIMIT 1`,
      [companyId, segmentId, asOfDate]
    );
    if (plRes.rows.length > 0) {
      priceListId = Number(plRes.rows[0].id);
      priceListName = plRes.rows[0].name;
    }
  }

  if (!priceListId) {
    const defPlRes = await tx.query<any>(
      `SELECT id, name FROM price_lists
        WHERE company_id = $1 AND is_active = TRUE AND status = 'active'
          AND (effective_from IS NULL OR effective_from <= $2::DATE)
          AND (effective_to IS NULL OR effective_to >= $2::DATE)
        ORDER BY is_default DESC, priority ASC, id ASC LIMIT 1`,
      [companyId, asOfDate]
    );
    if (defPlRes.rows.length > 0) {
      priceListId = Number(defPlRes.rows[0].id);
      priceListName = defPlRes.rows[0].name;
    }
  } else if (!priceListName) {
    const plNameRes = await tx.query<any>(
      `SELECT name FROM price_lists WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, priceListId]
    );
    if (plNameRes.rows.length > 0) priceListName = plNameRes.rows[0].name;
  }

  const { settings } = await readMasterSettingsBundle(tx, companyId);
  const pricingCfg: PricingRulesSettings = {
    ...settings.pricingRules,
    ...(input.policyOverride ?? {}),
  };
  const markupCfg = settings.profitMarkups;
  const precedence = pricingCfg.pricingPrecedence || 'deterministic_7_tier';
  const stackingPolicy = pricingCfg.discountStackingPolicy || 'highest_precedence';
  const promoCompatibility = pricingCfg.promotionCompatibility || 'exclusive';
  const qtyPolicy = pricingCfg.quantityDiscountPolicy || 'apply_best_tier';
  const allowBranchOverride = pricingCfg.branchPolicyInheritance === 'allow_branch_override';
  const policiesActive = pricingCfg.pricingPoliciesActive !== false;

  // Fetch only active, approved, non-expired, non-future-dated rules
  const rulesRes = await tx.query<any>(
    `SELECT pr.id, pr.name, pr.rule_type, pr.rule_class, pr.customer_id, pr.customer_tier,
            pr.price_list_id, pr.item_id, pr.item_type, pr.category_name,
            pr.branch_id, pr.warehouse_id, pr.contract_id, pr.contract_ref,
            pr.min_qty::text, pr.max_qty::text, pr.price_mode, pr.rule_value::text,
            pr.min_selling_price::text, pr.priority, pr.is_promotional,
            pr.stacking_mode, pr.status, pr.approval_status,
            pr.effective_from::text, pr.effective_to::text
       FROM pricing_rules pr
      WHERE pr.company_id = $1
        AND pr.is_active = TRUE
        AND pr.status IN ('active', 'scheduled')
        AND pr.approval_status = 'approved'
        AND (pr.effective_from IS NULL OR pr.effective_from <= $2::DATE)
        AND (pr.effective_to IS NULL OR pr.effective_to >= $2::DATE)
      ORDER BY pr.priority ASC, pr.min_qty DESC, pr.id ASC`,
    [companyId, asOfDate]
  );

  // Inject read-only simulation proposals if supplied
  const candidateRows: any[] = [...rulesRes.rows];
  if (input.proposedRule) {
    candidateRows.unshift({
      id: -1,
      name: input.proposedRule.name || 'Simulated Negotiated Rule',
      rule_type: input.proposedRule.ruleType || 'customer_specific',
      customer_id: customerId,
      customer_tier: null,
      price_list_id: null,
      item_id: Number(item.id),
      item_type: null,
      category_name: null,
      branch_id: null,
      warehouse_id: null,
      contract_id: null,
      min_qty: String(input.proposedRule.minQty ?? 1),
      max_qty: input.proposedRule.maxQty != null ? String(input.proposedRule.maxQty) : null,
      price_mode: input.proposedRule.priceMode,
      rule_value: String(input.proposedRule.ruleValue),
      min_selling_price: null,
      priority: 1,
      is_promotional: Boolean(input.proposedRule.isPromotional),
      stacking_mode: input.proposedRule.stackingMode || 'exclusive',
      status: 'active',
      approval_status: 'approved',
    });
  }
  if (input.proposedPromo) {
    candidateRows.unshift({
      id: -2,
      name: input.proposedPromo.name || 'Simulated Promotion',
      rule_type: customerId ? 'customer_promotional' : 'promotional',
      customer_id: customerId,
      customer_tier: null,
      price_list_id: null,
      item_id: Number(item.id),
      item_type: null,
      category_name: null,
      branch_id: null,
      warehouse_id: null,
      contract_id: null,
      min_qty: String(input.proposedPromo.minQty ?? 1),
      max_qty: input.proposedPromo.maxQty != null ? String(input.proposedPromo.maxQty) : null,
      price_mode: input.proposedPromo.priceMode,
      rule_value: String(input.proposedPromo.ruleValue),
      min_selling_price: null,
      priority: 2,
      is_promotional: true,
      stacking_mode: input.proposedPromo.stackingMode || 'stackable',
      status: 'active',
      approval_status: 'approved',
    });
  }
  if (input.proposedAdjustment) {
    candidateRows.unshift({
      id: -3,
      name: input.proposedAdjustment.name || 'Simulated Selling-Price Adjustment',
      rule_type: input.proposedAdjustment.ruleType || (customerId ? 'customer_specific' : 'product_pricing'),
      rule_class: 'price_adjustment',
      customer_id: customerId,
      customer_tier: null,
      price_list_id: null,
      item_id: Number(item.id),
      item_type: null,
      category_name: null,
      branch_id: null,
      warehouse_id: null,
      contract_id: null,
      min_qty: String(input.proposedAdjustment.minQty ?? 1),
      max_qty: input.proposedAdjustment.maxQty != null ? String(input.proposedAdjustment.maxQty) : null,
      price_mode: input.proposedAdjustment.priceMode,
      rule_value: String(input.proposedAdjustment.ruleValue),
      min_selling_price: null,
      priority: 1,
      is_promotional: false,
      stacking_mode: input.proposedAdjustment.stackingMode || 'stackable',
      status: 'active',
      approval_status: 'approved',
    });
  }

  // If policies are suspended, only standard selling price applies
  type MatchEntry = {
    rule: any;
    bucket: AppliedPriceSource;
    level: number;
    specificity: number;
    minQty: number;
    maxQty: number | null;
    computedPrice4: bigint;
    rank: number;
  };

  const scopeMatches: MatchEntry[] = [];
  if (policiesActive) {
    for (const r of candidateRows) {
      const m = ruleMatchesSource(r, {
        customerId,
        branchId,
        warehouseId,
        contractId,
        segmentCode,
        priceListId,
        itemId: Number(item.id),
        itemType: String(item.item_type),
        categoryName: item.item_type ? String(item.item_type) : null,
        allowBranchOverride,
      });
      if (!m.matches) continue;
      if (qtyPolicy === 'disabled' && r.rule_type === 'volume_discount') continue;
      const minQty = Number(r.min_qty ?? 1);
      const maxQty = r.max_qty != null ? Number(r.max_qty) : null;
      const computedPrice4 = computeRulePrice4(r, basePrice4, unitCost4, roundingMode);
      scopeMatches.push({
        rule: r,
        bucket: m.bucket,
        level: m.level,
        specificity: m.specificity,
        minQty,
        maxQty,
        computedPrice4,
        rank: getPrecedenceRank(precedence, m.bucket, m.level),
      });
    }
  }

  const qtyMatches = scopeMatches.filter(
    c => qty >= c.minQty && (c.maxQty === null || qty <= c.maxQty)
  );

  // Detect live conflicts among matching rules (e.g. two competing promos or overlapping volume brackets)
  const conflicts: PricingConflictNotice[] = [];
  const promoMatches = qtyMatches.filter(m => m.bucket === 'promotional' || m.bucket === 'customer_promotional');
  if (promoMatches.length > 1) {
    conflicts.push({
      code: 'MULTIPLE_PROMOTIONS',
      severity: 'warning',
      message: `${promoMatches.length} active promotions match this item/quantity; resolved by ${precedence} and ${promoCompatibility}.`,
      ruleIds: promoMatches.map(m => Number(m.rule.id)),
    });
  }
  const volumeTiers = scopeMatches.filter(m => m.minQty > 1).sort((a, b) => a.minQty - b.minQty);
  for (let i = 0; i < volumeTiers.length - 1; i++) {
    const a = volumeTiers[i];
    const b = volumeTiers[i + 1];
    const aEnd = a.maxQty ?? Infinity;
    if (a.rule.id !== b.rule.id && aEnd >= b.minQty && a.rule.price_list_id === b.rule.price_list_id && a.rule.customer_id === b.rule.customer_id) {
      conflicts.push({
        code: 'OVERLAPPING_QTY_TIER',
        severity: 'warning',
        message: `Quantity tiers "${a.rule.name}" (${a.minQty}-${a.maxQty ?? '∞'}) and "${b.rule.name}" (${b.minQty}-${b.maxQty ?? '∞'}) overlap.`,
        ruleIds: [Number(a.rule.id), Number(b.rule.id)],
      });
    }
  }

  const adjOrder = pricingCfg.adjustmentApplicationOrder || 'before_discount';
  const adjQtyMatches = qtyMatches.filter(
    m => inferRuleClass(m.rule.price_mode, m.rule.rule_type, m.rule.rule_class) === 'price_adjustment'
  );
  const nonAdjQtyMatches = qtyMatches.filter(
    m => inferRuleClass(m.rule.price_mode, m.rule.rule_type, m.rule.rule_class) !== 'price_adjustment'
  );

  // Compute total selling-price adjustment delta separately from discounts
  let adjustmentDeltaBefore4 = 0n;
  let adjustmentDeltaAfter4 = 0n;
  const appliedAdjNames: string[] = [];
  if (adjQtyMatches.length > 0) {
    // Sort adjustments by rank/specificity/priority
    const sortedAdj = [...adjQtyMatches].sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (a.specificity !== b.specificity) return b.specificity - a.specificity;
      return Number(a.rule.priority) - Number(b.rule.priority);
    });
    // If highest-priority adjustment is exclusive, apply only that one; otherwise combine stackable adjustments
    const activeAdjs = sortedAdj[0].rule.stacking_mode === 'exclusive'
      ? [sortedAdj[0]]
      : sortedAdj.filter((a, idx) => idx === 0 || a.rule.stacking_mode !== 'exclusive');
    for (const a of activeAdjs) {
      const d4 = computeAdjustmentDelta4(a.rule, basePrice4, roundingMode);
      if (adjOrder === 'before_discount') {
        adjustmentDeltaBefore4 += d4;
      } else {
        adjustmentDeltaAfter4 += d4;
      }
      appliedAdjNames.push(`${a.rule.name} (${d4 >= 0n ? '+' : ''}${toMoneyNumber(d4)})`);
    }
  }

  // Recompute base price for discount evaluation when adjustment precedes discounts
  const adjustedBase4 =
    basePrice4 + adjustmentDeltaBefore4 > 0n ? basePrice4 + adjustmentDeltaBefore4 : 0n;

  let chosenPrice4 = adjustedBase4;
  let appliedSource: AppliedPriceSource = adjQtyMatches.length > 0 && nonAdjQtyMatches.length === 0 ? adjQtyMatches[0].bucket : 'base_list';
  let appliedRuleClass: PricingRuleClass = adjQtyMatches.length > 0 && nonAdjQtyMatches.length === 0 ? 'price_adjustment' : 'base_rate';
  let appliedLevel = adjQtyMatches.length > 0 && nonAdjQtyMatches.length === 0 ? adjQtyMatches[0].level : 7;
  let appliedRuleId: number | null = adjQtyMatches.length > 0 && nonAdjQtyMatches.length === 0 ? Number(adjQtyMatches[0].rule.id) : null;
  let appliedRuleName: string | null = adjQtyMatches.length > 0 && nonAdjQtyMatches.length === 0 ? String(adjQtyMatches[0].rule.name) : null;
  let appliedRuleMinSelling4: bigint | null = null;
  let winningReason =
    adjQtyMatches.length > 0 && nonAdjQtyMatches.length === 0
      ? `Selling-price adjustment applied (${appliedAdjNames.join(', ')}).`
      : 'No matching rule; standard selling price applied.';
  const stackingSteps: string[] = [];
  const candidateExplanations: CandidateRuleExplanation[] = [];

  if (adjOrder === 'before_discount' && adjustmentDeltaBefore4 !== 0n) {
    stackingSteps.push(
      `Adjustment (before discount): ${appliedAdjNames.join(', ')} → ${toMoneyNumber(basePrice4)} → ${toMoneyNumber(adjustedBase4)}`
    );
  }

  if (nonAdjQtyMatches.length > 0) {
    // Recompute non-adjustment candidates against adjustedBase4 when adjustment precedes discount
    const evalMatches = adjOrder === 'before_discount' && adjustmentDeltaBefore4 !== 0n
      ? nonAdjQtyMatches.map(m => ({
          ...m,
          computedPrice4: computeRulePrice4(m.rule, adjustedBase4, unitCost4, roundingMode),
        }))
      : [...nonAdjQtyMatches];

    if (precedence === 'lowest_price' || stackingPolicy === 'best_for_customer') {
      evalMatches.sort((a, b) =>
        a.computedPrice4 < b.computedPrice4
          ? -1
          : a.computedPrice4 > b.computedPrice4
          ? 1
          : a.rank - b.rank
      );
    } else if (qtyPolicy === 'apply_best_tier') {
      evalMatches.sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        if (a.specificity !== b.specificity) return b.specificity - a.specificity;
        if (a.computedPrice4 !== b.computedPrice4) return a.computedPrice4 < b.computedPrice4 ? -1 : 1;
        return Number(a.rule.priority) - Number(b.rule.priority);
      });
    } else {
      evalMatches.sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        if (a.specificity !== b.specificity) return b.specificity - a.specificity;
        if (a.minQty !== b.minQty) return b.minQty - a.minQty;
        return Number(a.rule.priority) - Number(b.rule.priority);
      });
    }

    const win = evalMatches[0];
    chosenPrice4 = win.computedPrice4;
    appliedSource = win.bucket;
    appliedRuleClass = inferRuleClass(win.rule.price_mode, win.rule.rule_type, win.rule.rule_class);
    appliedLevel = win.level;
    appliedRuleId = Number(win.rule.id);
    appliedRuleName = String(win.rule.name);
    appliedRuleMinSelling4 = win.rule.min_selling_price != null ? parseDecimal4(win.rule.min_selling_price) : null;
    winningReason = `Level ${win.level} (${DETERMINISTIC_7_TIER_LABELS[win.level] || win.bucket}): "${win.rule.name}".`;
    stackingSteps.push(`Primary: ${win.rule.name} → ${toMoneyNumber(chosenPrice4)}`);

    // Optional stacking for compatible percent discounts (NEVER bypasses financial floor below)
    const allowStack =
      stackingPolicy === 'stack_compatible' ||
      (promoCompatibility !== 'exclusive' && (win.bucket === 'promotional' || win.bucket === 'customer_promotional'));

    if (allowStack && win.rule.stacking_mode !== 'exclusive' && adjustedBase4 > 0n) {
      const capPct4 = parseDecimal4(Math.min(100, Math.max(0, pricingCfg.maxStackedDiscountPct ?? 35)));
      const floorByCap4 = adjustedBase4 - pctOf4(adjustedBase4, capPct4, roundingMode);
      for (let i = 1; i < evalMatches.length; i++) {
        const extra = evalMatches[i];
        if (extra.rule.price_mode !== 'percent_discount' && extra.rule.price_mode !== 'fixed_discount') continue;
        if (extra.rule.stacking_mode === 'exclusive') continue;
        const promoAllowed =
          promoCompatibility === 'stack_all_capped' ||
          (promoCompatibility === 'stack_with_segment' && extra.bucket === 'segment_default') ||
          (promoCompatibility === 'stack_with_volume' && extra.bucket === 'volume_discount') ||
          stackingPolicy === 'stack_compatible';
        if (!promoAllowed) continue;
        const nextPrice4 = computeRulePrice4(extra.rule, chosenPrice4, unitCost4, roundingMode);
        const clamped4 = nextPrice4 < floorByCap4 ? floorByCap4 : nextPrice4;
        if (clamped4 < chosenPrice4) {
          chosenPrice4 = clamped4;
          const label = extra.rule.price_mode === 'fixed_discount'
            ? `-${Number(extra.rule.rule_value)}`
            : `-${Number(extra.rule.rule_value)}%`;
          stackingSteps.push(`Stacked: ${extra.rule.name} (${label}) → ${toMoneyNumber(chosenPrice4)}`);
        }
      }
    }

    for (let i = 0; i < evalMatches.length; i++) {
      const m = evalMatches[i];
      candidateExplanations.push({
        ruleId: Number(m.rule.id),
        name: String(m.rule.name),
        ruleType: String(m.rule.rule_type),
        bucket: m.bucket,
        precedenceLevel: m.level,
        computedPrice: toMoneyNumber(m.computedPrice4),
        minQty: m.minQty,
        maxQty: m.maxQty,
        stackingMode: String(m.rule.stacking_mode || 'exclusive'),
        selected: i === 0,
        outcome: i === 0 ? 'Selected winner' : `Outranked by "${win.rule.name}" (level ${win.level})`,
      });
    }
  } else if (policiesActive && segmentDefaultDiscountPct > 0 && adjustedBase4 > 0n) {
    const pct4 = parseDecimal4(Math.min(100, segmentDefaultDiscountPct));
    const disc4 = pctOf4(adjustedBase4, pct4, roundingMode);
    chosenPrice4 = adjustedBase4 > disc4 ? adjustedBase4 - disc4 : 0n;
    appliedSource = 'segment_default';
    appliedRuleClass = 'discount';
    appliedLevel = 6;
    appliedRuleName = segmentName ? `${segmentName} default discount` : 'Segment default discount';
    winningReason = `Level 6 (Customer segment default): ${segmentDefaultDiscountPct}% off ${adjOrder === 'before_discount' && adjustmentDeltaBefore4 !== 0n ? 'adjusted ' : ''}price.`;
    stackingSteps.push(`${appliedRuleName} → ${toMoneyNumber(chosenPrice4)}`);
  } else if (
    (precedence === 'markup_default' || pricingCfg.defaultPricingBehavior === 'cost_plus_markup') &&
    basePrice4 === 0n &&
    unitCost4 > 0n &&
    markupCfg.defaultGlobalMarkupPct > 0
  ) {
    const pct = markupCfg.defaultGlobalMarkupPct;
    if (markupCfg.defaultCalculationMethod === 'gross_margin' && pct < 99) {
      const mFloor = computeGrossMarginFloor4(unitCost4, pct);
      chosenPrice4 = mFloor ?? unitCost4;
    } else {
      chosenPrice4 = unitCost4 + pctOf4(unitCost4, parseDecimal4(pct), roundingMode);
    }
    appliedSource = 'markup_default';
    appliedRuleClass = 'base_rate';
    appliedLevel = 7;
    appliedRuleName = `Global ${pct}% markup`;
    winningReason = `Fallback cost-plus markup (${pct}%) applied.`;
  }

  // Record adjustment candidates in explanation trace too
  for (const adj of adjQtyMatches) {
    candidateExplanations.push({
      ruleId: Number(adj.rule.id),
      name: String(adj.rule.name),
      ruleType: String(adj.rule.rule_type),
      bucket: adj.bucket,
      precedenceLevel: adj.level,
      computedPrice: toMoneyNumber(adj.computedPrice4),
      minQty: adj.minQty,
      maxQty: adj.maxQty,
      stackingMode: String(adj.rule.stacking_mode || 'stackable'),
      selected: true,
      outcome: `Selling-price adjustment (${adjOrder === 'before_discount' ? 'applied before discount' : 'applied after discount'})`,
    });
  }

  // Capture discount strictly relative to the price before discounts (adjustedBase4 when before_discount, else basePrice4)
  const priceBeforeDiscount4 = adjOrder === 'before_discount' ? adjustedBase4 : basePrice4;
  const disc4 = priceBeforeDiscount4 > chosenPrice4 ? priceBeforeDiscount4 - chosenPrice4 : 0n;
  const discountPct4 =
    priceBeforeDiscount4 > 0n ? divRoundBigInt(disc4 * 1000000n, priceBeforeDiscount4, 'HALF_EVEN') : 0n;

  // Apply post-discount selling-price adjustments when policy dictates after_discount
  if (adjOrder === 'after_discount' && adjustmentDeltaAfter4 !== 0n) {
    const preAdj4 = chosenPrice4;
    chosenPrice4 = chosenPrice4 + adjustmentDeltaAfter4 > 0n ? chosenPrice4 + adjustmentDeltaAfter4 : 0n;
    stackingSteps.push(
      `Adjustment (after discount): ${appliedAdjNames.join(', ')} → ${toMoneyNumber(preAdj4)} → ${toMoneyNumber(chosenPrice4)}`
    );
  }

  const totalAdjustmentDelta4 = adjustmentDeltaBefore4 + adjustmentDeltaAfter4;
  const adjustmentPct4 =
    basePrice4 > 0n ? divRoundBigInt(totalAdjustmentDelta4 * 1000000n, basePrice4, 'HALF_EVEN') : 0n;

  // Higher precedence rules AND adjustments NEVER bypass financial floor controls
  const rawPriceBeforeFloor4 = chosenPrice4;
  const floor4 = policiesActive
    ? computeFloor4(
        unitCost4,
        appliedRuleMinSelling4,
        Boolean(pricingCfg.enforceMinimumSellingPrice),
        Number(pricingCfg.defaultMinimumMarginPct ?? 0),
        Boolean(pricingCfg.blockBelowCostSales)
      )
    : null;
  let floorApplied = false;
  if (floor4 !== null && chosenPrice4 < floor4) {
    chosenPrice4 = floor4;
    floorApplied = true;
    stackingSteps.push(`Financial floor guard raised ${toMoneyNumber(rawPriceBeforeFloor4)} → ${toMoneyNumber(floor4)}`);
  }

  const profit = computeProfitMetrics4(chosenPrice4, unitCost4);
  const lineTotal4 = divRoundBigInt(chosenPrice4 * parseDecimal4(qty), 10000n, roundingMode);

  const belowCost = unitCost4 > 0n && chosenPrice4 < unitCost4;
  const minMarginThreshold = Number(pricingCfg.defaultMinimumMarginPct ?? 0);
  const belowMinMargin = unitCost4 > 0n && chosenPrice4 > 0n && profit.grossMarginPct < minMarginThreshold;

  const approvalReasons: string[] = [];
  if (belowCost) {
    approvalReasons.push('Below-cost selling price');
  }
  if (
    pricingCfg.approvalThresholdDiscountPct > 0 &&
    toMoneyNumber(discountPct4) >= pricingCfg.approvalThresholdDiscountPct
  ) {
    approvalReasons.push(
      `Discount ${toMoneyNumber(discountPct4).toFixed(2)}% meets/exceeds approval threshold (${pricingCfg.approvalThresholdDiscountPct}%)`
    );
  }
  const reductionPct = totalAdjustmentDelta4 < 0n ? Math.abs(toMoneyNumber(adjustmentPct4)) : 0;
  if (
    (pricingCfg.approvalThresholdPriceReductionPct ?? 15) > 0 &&
    reductionPct >= (pricingCfg.approvalThresholdPriceReductionPct ?? 15)
  ) {
    approvalReasons.push(
      `Selling-price reduction ${reductionPct.toFixed(2)}% meets/exceeds approval threshold (${pricingCfg.approvalThresholdPriceReductionPct}%)`
    );
  }
  if (
    unitCost4 > 0n &&
    pricingCfg.approvalThresholdBelowMarginPct > 0 &&
    profit.grossMarginPct < pricingCfg.approvalThresholdBelowMarginPct
  ) {
    approvalReasons.push(
      `Gross margin ${profit.grossMarginPct.toFixed(2)}% is below approval threshold (${pricingCfg.approvalThresholdBelowMarginPct}%)`
    );
  }

  // Quantity break tiers for UI hints
  const tierCandidates = scopeMatches
    .filter(c => c.minQty > 1 && inferRuleClass(c.rule.price_mode, c.rule.rule_type, c.rule.rule_class) !== 'price_adjustment')
    .sort((a, b) => a.minQty - b.minQty)
    .map(c => {
      const tp4 = floor4 !== null && c.computedPrice4 < floor4 ? floor4 : c.computedPrice4;
      const td4 = basePrice4 > tp4 ? basePrice4 - tp4 : 0n;
      const tPct4 = basePrice4 > 0n ? divRoundBigInt(td4 * 1000000n, basePrice4, 'HALF_EVEN') : 0n;
      return {
        ruleId: Number(c.rule.id),
        name: String(c.rule.name),
        minQty: c.minQty,
        maxQty: c.maxQty,
        unitPrice: toMoneyNumber(tp4),
        discountPct: toMoneyNumber(tPct4),
      };
    });

  const resolvedPrice = toMoneyNumber(chosenPrice4, roundingMode);
  const nextBetter = tierCandidates.find(t => t.minQty > qty && t.unitPrice < resolvedPrice) || null;

  return {
    itemId: Number(item.id),
    variantId,
    itemName: String(item.name),
    itemType: String(item.item_type),
    quantity: qty,
    customerId,
    branchId,
    warehouseId,
    segmentId,
    segmentCode,
    segmentName,
    priceListId,
    priceListName,
    listPrice: toMoneyNumber(basePrice4, roundingMode),
    adjustedBasePrice: toMoneyNumber(adjustedBase4, roundingMode),
    adjustmentAmount: toMoneyNumber(totalAdjustmentDelta4, roundingMode),
    adjustmentPct: toMoneyNumber(adjustmentPct4),
    unitCost: toMoneyNumber(unitCost4, roundingMode),
    costMethod,
    resolvedPrice,
    grossProfit: toMoneyNumber(profit.grossProfit4, roundingMode),
    grossMarginPct: profit.grossMarginPct,
    markupPct: profit.markupPct,
    discountAmount: toMoneyNumber(disc4, roundingMode),
    discountPct: toMoneyNumber(discountPct4),
    lineTotal: toMoneyNumber(lineTotal4, roundingMode),
    appliedSource,
    ruleClass: appliedRuleClass,
    precedenceLevel: appliedLevel,
    appliedRuleId,
    appliedRuleName,
    floorApplied,
    minAllowedPrice: floor4 !== null ? toMoneyNumber(floor4) : null,
    belowCost,
    belowMinMargin,
    approvalRequired: approvalReasons.length > 0,
    approvalReasons,
    stackingSteps,
    conflicts,
    explanation: {
      policyMode: precedence,
      stackingPolicy,
      promotionCompatibility: promoCompatibility,
      quantityDiscountPolicy: qtyPolicy,
      asOfDate,
      winningReason,
      candidates: candidateExplanations,
    },
    availableTiers: tierCandidates,
    nextTierBreak: nextBetter
      ? {
          minQty: nextBetter.minQty,
          unitPrice: nextBetter.unitPrice,
          discountPct: nextBetter.discountPct,
          ruleName: nextBetter.name,
        }
      : null,
  };
}

export async function previewReorderPriceChanges(
  tx: Queryable,
  companyId: number,
  invoiceId: number
): Promise<{
  invoiceId: number;
  invoiceNumber: string;
  customerId: number;
  customerName: string;
  changedCount: number;
  previousSubtotal: number;
  currentSubtotal: number;
  netDelta: number;
  lines: ReorderPriceChangeLine[];
}> {
  const invRes = await tx.query<any>(
    `SELECT i.id, i.invoice_number, i.customer_id, c.company_name
       FROM invoices i
       JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
      WHERE i.company_id = $1 AND i.id = $2
      LIMIT 1`,
    [companyId, invoiceId]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, 'Invoice not found', 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];
  const linesRes = await tx.query<any>(
    `SELECT line_order, item_id, variant_id, variant_name, description,
            quantity::text, rate::text, taxable
       FROM invoice_lines
      WHERE company_id = $1 AND invoice_id = $2
      ORDER BY line_order ASC, id ASC`,
    [companyId, invoiceId]
  );

  const out: ReorderPriceChangeLine[] = [];
  let changedCount = 0;
  let previousSubtotal4 = 0n;
  let currentSubtotal4 = 0n;

  for (const l of linesRes.rows) {
    const qty = Number(l.quantity ?? 1);
    const qty4 = parseDecimal4(qty);
    const prevRate4 = parseDecimal4(l.rate ?? 0);
    const prevRate = toMoneyNumber(prevRate4);
    const itemId = l.item_id != null ? Number(l.item_id) : null;
    const variantId = l.variant_id != null ? Number(l.variant_id) : null;

    if (itemId) {
      const resolved = await resolveItemPrice(tx, companyId, {
        customerId: Number(inv.customer_id),
        itemId,
        variantId,
        quantity: qty,
      });
      const curRate4 = parseDecimal4(resolved.resolvedPrice);
      const delta4 = curRate4 - prevRate4;
      const changed = delta4 !== 0n;
      if (changed) changedCount += 1;
      const deltaPct4 = prevRate4 > 0n ? divRoundBigInt(delta4 * 1000000n, prevRate4, 'HALF_EVEN') : 0n;
      previousSubtotal4 += divRoundBigInt(prevRate4 * qty4, 10000n, 'HALF_EVEN');
      currentSubtotal4 += divRoundBigInt(curRate4 * qty4, 10000n, 'HALF_EVEN');
      out.push({
        lineOrder: Number(l.line_order),
        itemId,
        variantId,
        variantName: l.variant_name || null,
        description: l.description,
        quantity: qty,
        taxable: Boolean(l.taxable),
        previousRate: prevRate,
        currentRate: resolved.resolvedPrice,
        listPrice: resolved.listPrice,
        deltaAmount: toMoneyNumber(delta4),
        deltaPct: toMoneyNumber(deltaPct4),
        changed,
        appliedSource: resolved.appliedSource,
        appliedRuleId: resolved.appliedRuleId,
        appliedRuleName: resolved.appliedRuleName,
        appliedPriceListId: resolved.priceListId,
        appliedDiscountPct: resolved.discountPct,
      });
    } else {
      const line4 = divRoundBigInt(prevRate4 * qty4, 10000n, 'HALF_EVEN');
      previousSubtotal4 += line4;
      currentSubtotal4 += line4;
      out.push({
        lineOrder: Number(l.line_order),
        itemId: null,
        variantId: null,
        variantName: l.variant_name || null,
        description: l.description,
        quantity: qty,
        taxable: Boolean(l.taxable),
        previousRate: prevRate,
        currentRate: prevRate,
        listPrice: prevRate,
        deltaAmount: 0,
        deltaPct: 0,
        changed: false,
        appliedSource: 'manual_item',
        appliedRuleId: null,
        appliedRuleName: null,
        appliedPriceListId: null,
        appliedDiscountPct: 0,
      });
    }
  }

  return {
    invoiceId: Number(inv.id),
    invoiceNumber: inv.invoice_number,
    customerId: Number(inv.customer_id),
    customerName: inv.company_name,
    changedCount,
    previousSubtotal: toMoneyNumber(previousSubtotal4),
    currentSubtotal: toMoneyNumber(currentSubtotal4),
    netDelta: toMoneyNumber(currentSubtotal4 - previousSubtotal4),
    lines: out,
  };
}

/**
 * Shared server-side document discount & margin policy enforcement.
 * Prevents bypassing pricing policies via header/manual/promo discounts on
 * POS checkouts, quotations, or invoices.
 */
export async function enforceDocumentPricingPolicy(
  tx: Queryable,
  companyId: number,
  input: {
    channel: 'pos' | 'invoice' | 'quote' | 'sales_order';
    grossSubtotal4: bigint;
    discount4: bigint;
    totalEstimatedCost4?: bigint;
    isManualDiscount?: boolean;
    hasApprovedException?: boolean;
  }
): Promise<{ effectiveDiscountPct: number; warnings: string[] }> {
  const { settings } = await readMasterSettingsBundle(tx, companyId);
  const policy = settings.pricingRules;
  if (policy.pricingPoliciesActive === false || input.discount4 <= 0n || input.grossSubtotal4 <= 0n) {
    return { effectiveDiscountPct: 0, warnings: [] };
  }

  const pct4 = divRoundBigInt(input.discount4 * 1000000n, input.grossSubtotal4, 'HALF_EVEN');
  const pct = toMoneyNumber(pct4);
  const warnings: string[] = [];

  if (input.isManualDiscount && policy.allowManualDiscounts === false && !input.hasApprovedException) {
    throw new AccountingError(
      403,
      `Manual discounts are disabled by global pricing policy on ${input.channel}.`,
      'MANUAL_DISCOUNT_DISABLED'
    );
  }

  const maxManual = Number(policy.maxManualDiscountPct ?? 100);
  if (input.isManualDiscount && maxManual < 100 && pct > maxManual + 0.0001 && !input.hasApprovedException) {
    throw new AccountingError(
      422,
      `Manual discount (${pct.toFixed(2)}%) exceeds the maximum allowed manual discount (${maxManual}%).`,
      'MANUAL_DISCOUNT_EXCEEDED'
    );
  }

  const maxStacked = Number(policy.maxStackedDiscountPct ?? 100);
  if (maxStacked < 100 && pct > maxStacked + 0.0001 && !input.hasApprovedException) {
    throw new AccountingError(
      422,
      `Total discount (${pct.toFixed(2)}%) exceeds the maximum cumulative discount cap (${maxStacked}%).`,
      'MAX_DISCOUNT_CAP_EXCEEDED'
    );
  }

  const netSubtotal4 = input.grossSubtotal4 - input.discount4;
  const cost4 = input.totalEstimatedCost4 ?? 0n;
  if (cost4 > 0n) {
    if (policy.blockBelowCostSales && netSubtotal4 < cost4 && !input.hasApprovedException) {
      throw new AccountingError(
        422,
        `Discounted total is below authoritative cost on ${input.channel} and blocked by global pricing policy.`,
        'BELOW_COST_BLOCKED'
      );
    }
    const metrics = computeProfitMetrics4(netSubtotal4, cost4);
    if (
      policy.enforceMinimumSellingPrice &&
      policy.defaultMinimumMarginPct > 0 &&
      metrics.grossMarginPct < policy.defaultMinimumMarginPct - 0.0001 &&
      !input.hasApprovedException
    ) {
      warnings.push(
        `Net margin ${metrics.grossMarginPct.toFixed(2)}% falls below default minimum gross margin (${policy.defaultMinimumMarginPct}%).`
      );
    }
  }

  return { effectiveDiscountPct: pct, warnings };
}

export { formatDecimal4 };
