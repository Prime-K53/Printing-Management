import type { Transaction } from '@electric-sql/pglite';
import { AccountingError, ActorContext, getCompanyAccountingPrefs } from './accountingEngine.ts';
import { formatDecimal4, parseDecimal4 } from '../lib/decimal.ts';
import { toMoneyNumber } from '../../shared/decimal.ts';
import {
  assertIsoDate,
  buildPaginationMeta,
  PaginationMeta,
  PaginationParams,
  parseDecimal6,
  resolveCommercialContext,
  resolveExchangeRate6,
  resolveUnifiedNumberingConfig,
  todayIsoDate,
} from './commercialHelpers.ts';
import { computeDocumentDiscountsAndTotals } from './discountMath.ts';
import { formatUnifiedDocumentNumber } from '../../shared/settingsSchema.ts';
import { writeAuditLog } from '../audit.ts';
import { convertEstimateToSalesOrder, createInvoiceOrSalesReceipt } from './salesService.ts';
import { completeAndInvoiceSalesOrder, type CompleteAndInvoiceSalesOrderInput } from './salesOrderService.ts';
import { resolveAuthoritativeItemCost } from './costingService.ts';
import { enforceDocumentPricingPolicy, resolveItemPrice, type ResolvedPriceResult } from './pricingEngineService.ts';
import { readMasterSettingsBundle } from './settingsService.ts';
import { extractBranchNameFromNotes, resolveCustomerBranchId } from './customerService.ts';
import {
  estimateTransportReserveContribution,
  type TransportReserveEstimateResult,
} from './transportReserveService.ts';
import { hasPermission } from '../permissions.ts';
import { checkCustomerContractCompliance } from './customerAgreementService.ts';

/**
 * Versioned quote documents for commercial work.
 *
 * A quote owns an ordered series of immutable versions; each version is a
 * snapshot of its lines and totals. Revising a quote adds a new version rather
 * than mutating history. Status transitions are explicit and validated against
 * a transition matrix. An accepted quote can be converted to a real invoice.
 */

export interface QuotePrintSpec {
  paper?: string | null;
  substrate?: string | null;
  dimensions?: string | null;
  sidesOrColors?: string | null;
  finishing?: string | null;
  artworkProofStatus?: string | null;
  notes?: string | null;
}

export interface QuoteLineInput {
  description: string;
  quantity: string | number;
  rate: string | number;
  /** Optional internal estimated unit cost (for margin analysis). */
  unitCost?: string | number | null;
  /** Whether line is subject to sales tax (defaults to true unless explicitly false). */
  taxable?: boolean | null;
  /** Catalog item being quoted. Must be a non-raw-material inventory item. */
  itemId?: number | string | null;
  /** Optional item variant id when quoting a specific variant (e.g. 20p/30p/50p). */
  variantId?: number | string | null;
  /** Optional variant label snapshot. */
  variantName?: string | null;
  /** Structured print spec for custom print lines. */
  printSpec?: QuotePrintSpec | null;
  /** Optional deposit/milestone percentage (0-100). */
  depositPercent?: string | number | null;
  /** Explicit pre-delivery invoice flag (deposit/milestone). */
  preDeliveryInvoiceAllowed?: boolean | null;
}

export interface CreateQuoteInput {
  customerId: number;
  branchId?: number | null;
  title: string;
  validUntil?: string | null;
  notes?: string | null;
  currencyCode?: string | null;
  exchangeRate?: string | number | null;
  taxRate?: string | number | null;
  discountType?: 'amount' | 'percent' | null;
  discountValue?: string | number | null;
  discountAmount?: string | number | null;
  otherCharges?: string | number | null;
  contractOverrideReason?: string | null;
  lines: QuoteLineInput[];
}

export interface AddVersionInput {
  lines: QuoteLineInput[];
  notes?: string | null;
  taxRate?: string | number | null;
  discountType?: 'amount' | 'percent' | null;
  discountValue?: string | number | null;
  discountAmount?: string | number | null;
  otherCharges?: string | number | null;
}

const QUOTE_STATUSES = ['draft', 'sent', 'accepted', 'declined', 'expired', 'converted', 'converted_to_sales_order'] as const;
type QuoteStatus = (typeof QUOTE_STATUSES)[number];

/**
 * Allowed status transitions. A quote must be sent before it can be accepted or
 * declined, and only an accepted quote can be converted. Terminal states
 * (declined, expired, converted, converted_to_sales_order) cannot transition further.
 */
const QUOTE_TRANSITIONS: Record<QuoteStatus, QuoteStatus[]> = {
  draft: ['sent'],
  sent: ['accepted', 'declined', 'expired'],
  accepted: ['converted', 'converted_to_sales_order', 'expired'],
  declined: [],
  expired: [],
  converted: [],
  converted_to_sales_order: [],
};

function assertQuoteTransition(from: string, to: QuoteStatus): void {
  const allowed = QUOTE_TRANSITIONS[from as QuoteStatus] || [];
  if (!allowed.includes(to)) {
    throw new AccountingError(
      409,
      `Cannot change quote status from '${from}' to '${to}'`,
      'INVALID_QUOTE_TRANSITION'
    );
  }
}

function toId(value: unknown, field: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new AccountingError(400, `${field} must be a positive integer`, 'INVALID_ID');
  }
  return n;
}

/**
 * Validate and normalize quote lines.
 *
 * A line may reference an inventory item so the quote carries the item through
 * to the invoice it converts into (inventory relief, income account and COGS
 * all depend on that link). `raw_material` is never sellable: the database
 * rejects it on invoice_lines, so accepting it on a quote would produce a
 * document that can never be converted. It is rejected here, authoritatively,
 * rather than relying on the client to filter the picker.
 */
function normalizePrintSpec(spec: QuotePrintSpec | null | undefined) {
  if (!spec || typeof spec !== 'object') return null;
  const clean = {
    paper: spec.paper?.toString().trim() || null,
    substrate: spec.substrate?.toString().trim() || null,
    dimensions: spec.dimensions?.toString().trim() || null,
    sidesOrColors: spec.sidesOrColors?.toString().trim() || null,
    finishing: spec.finishing?.toString().trim() || null,
    artworkProofStatus: spec.artworkProofStatus?.toString().trim() || null,
    notes: spec.notes?.toString().trim() || null,
  };
  return Object.values(clean).some(v => v) ? clean : null;
}

async function normalizeLines(
  tx: Transaction,
  companyId: number,
  lines: QuoteLineInput[],
  customerId?: number | null,
  branchId?: number | null
): Promise<Array<{ itemId: number | null; variantId: number | null; variantName: string | null; description: string; quantity: string; rate: string; unitCost: string; amount: string; taxable: boolean; fulfillmentType: 'stock' | 'custom_print'; bomComponentCount: number; printSpec: any; depositPercent: string; preDeliveryInvoiceAllowed: boolean }>> {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new AccountingError(400, 'At least one line is required', 'LINES_REQUIRED');
  }

  const requestedIds = new Set<number>();
  const requestedItemVariantKeys = new Set<string>();
  for (const l of lines) {
    if (l.itemId === null || l.itemId === undefined || String(l.itemId).trim() === '') continue;
    const n = Number(l.itemId);
    if (!Number.isInteger(n) || n <= 0) {
      throw new AccountingError(400, `Invalid inventory item '${l.itemId}'`, 'INVALID_ID');
    }
    requestedIds.add(n);
    if (l.variantId !== null && l.variantId !== undefined && String(l.variantId).trim() !== '') {
      const vid = Number(l.variantId);
      if (!Number.isInteger(vid) || vid <= 0) {
        throw new AccountingError(400, `Invalid variant '${l.variantId}'`, 'INVALID_ID');
      }
      requestedItemVariantKeys.add(`${n}:${vid}`);
    }
  }

  const items = new Map<number, { name: string; item_type: string; sales_price: string; bom_component_count: number; authoritative_unit_cost: string }>();
  for (const itemId of requestedIds) {
    const res = await tx.query<{ name: string; item_type: string; sales_price: string; bom_component_count: number }>(
      `SELECT i.name, i.item_type, COALESCE(i.sales_price, 0)::text AS sales_price,
              (SELECT COUNT(*)::int FROM item_bom_components b WHERE b.company_id = i.company_id AND b.parent_item_id = i.id AND b.parent_variant_id IS NULL) AS bom_component_count
         FROM inventory_items i
        WHERE i.company_id = $1 AND i.id = $2 AND i.is_active = TRUE`,
      [companyId, itemId]
    );
    if (res.rows.length === 0) {
      throw new AccountingError(404, `Inventory item ${itemId} not found or inactive`, 'ITEM_NOT_FOUND');
    }
    const authCost = await resolveAuthoritativeItemCost(tx, companyId, itemId);
    items.set(itemId, {
      ...res.rows[0],
      authoritative_unit_cost: authCost.effectiveUnitCost,
    });
  }

  const variantsByKey = new Map<string, { variant_name: string; sales_price: string; bom_component_count: number; authoritative_unit_cost: string }>();
  for (const key of requestedItemVariantKeys) {
    const [itemIdStr, vidStr] = key.split(':');
    const itemId = Number(itemIdStr);
    const vid = Number(vidStr);
    const vRes = await tx.query<{ variant_name: string; sales_price: string; bom_component_count: number }>(
      `SELECT v.variant_name, COALESCE(v.sales_price, 0)::text AS sales_price,
              (SELECT COUNT(*)::int FROM item_bom_components b WHERE b.company_id = v.company_id AND b.parent_item_id = v.item_id AND b.parent_variant_id = v.id) AS bom_component_count
         FROM item_variants v
        WHERE v.company_id = $1 AND v.item_id = $2 AND v.id = $3 AND v.is_active = TRUE`,
      [companyId, itemId, vid]
    );
    if (vRes.rows.length === 0) {
      throw new AccountingError(404, `Item variant ${vid} not found or inactive`, 'VARIANT_NOT_FOUND');
    }
    const { roundingMode: varRoundingMode } = await getCompanyAccountingPrefs(tx, companyId);
    const authVarCost = await resolveAuthoritativeItemCost(tx, companyId, itemId, varRoundingMode, vid);
    variantsByKey.set(key, {
      ...vRes.rows[0],
      authoritative_unit_cost: authVarCost.effectiveUnitCost,
    });
  }

  // Always resolve authoritative pricing & floor guards for ALL catalog lines (even with explicit rates)
  const { settings: quoteSettings } = await readMasterSettingsBundle(tx, companyId);
  const allowQuoteManualOverrides = quoteSettings.pricingRules?.allowManualPriceOverrides !== false;
  const resolvedPricesByIdx = new Map<number, ResolvedPriceResult>();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.itemId === null || l.itemId === undefined || String(l.itemId).trim() === '') continue;
    const itemIdNum = Number(l.itemId);
    const variantIdNum = l.variantId !== null && l.variantId !== undefined && String(l.variantId).trim() !== '' ? Number(l.variantId) : null;
    const qtyNum = Math.max(0.0001, Number(l.quantity ?? 1) || 1);
    const rp = await resolveItemPrice(tx, companyId, {
      customerId: customerId ?? null,
      branchId: branchId ?? null,
      itemId: itemIdNum,
      variantId: variantIdNum,
      quantity: qtyNum,
    });
    resolvedPricesByIdx.set(i, rp);
  }

  return lines.map((l, i) => {
    let itemId: number | null = null;
    let variantId: number | null = null;
    let variantName: string | null = l.variantName ? String(l.variantName).trim() || null : null;
    let fulfillmentType: 'stock' | 'custom_print' = 'custom_print';
    let catalogItem: { name: string; item_type: string; sales_price: string; bom_component_count: number; authoritative_unit_cost: string } | undefined;
    let catalogVariant: { variant_name: string; sales_price: string; bom_component_count: number; authoritative_unit_cost: string } | undefined;
    if (l.itemId !== null && l.itemId !== undefined && String(l.itemId).trim() !== '') {
      itemId = Number(l.itemId);
      catalogItem = items.get(itemId)!;
      if (catalogItem.item_type === 'raw_material') {
        throw new AccountingError(
          400,
          `Raw material "${catalogItem.name}" is for internal production only and cannot be quoted.`,
          'RAW_MATERIAL_NOT_QUOTEABLE'
        );
      }
      fulfillmentType = catalogItem.item_type === 'stationery' ? 'stock' : 'custom_print';
      if (l.variantId !== null && l.variantId !== undefined && String(l.variantId).trim() !== '') {
        variantId = Number(l.variantId);
        catalogVariant = variantsByKey.get(`${itemId}:${variantId}`);
        if (catalogVariant && !variantName) variantName = catalogVariant.variant_name;
      }
    }

    const qty4 = parseDecimal4(l.quantity ?? 0);
    const hasExplicitRate = l.rate !== undefined && l.rate !== null && String(l.rate).trim() !== '';
    const resolvedPrice = resolvedPricesByIdx.get(i);
    const defaultRate =
      resolvedPrice !== undefined
        ? String(resolvedPrice.resolvedPrice)
        : catalogVariant && Number(catalogVariant.sales_price) > 0
        ? catalogVariant.sales_price
        : catalogItem?.sales_price ?? 0;
    let rate4 = parseDecimal4(hasExplicitRate ? l.rate! : defaultRate);
    if (hasExplicitRate && resolvedPrice) {
      if (!allowQuoteManualOverrides) {
        rate4 = parseDecimal4(resolvedPrice.resolvedPrice);
      } else if (
        resolvedPrice.minAllowedPrice !== null &&
        Number(formatDecimal4(rate4)) < resolvedPrice.minAllowedPrice - 0.0001
      ) {
        throw new AccountingError(
          409,
          `Line ${i + 1} quote rate is below the configured minimum selling price (${resolvedPrice.minAllowedPrice.toFixed(2)}).`,
          'BELOW_MIN_SELLING_PRICE'
        );
      }
    }
    const hasPositiveExplicitCost =
      l.unitCost !== undefined && l.unitCost !== null && String(l.unitCost).trim() !== '' && Number(l.unitCost) > 0;
    const defaultCost =
      catalogVariant?.authoritative_unit_cost ?? catalogItem?.authoritative_unit_cost ?? l.unitCost ?? 0;
    const unitCost4 = parseDecimal4(hasPositiveExplicitCost ? l.unitCost! : defaultCost);
    if (qty4 <= 0n || rate4 < 0n || unitCost4 < 0n) {
      throw new AccountingError(400, `Line ${i + 1} has an invalid quantity, rate or unit cost`, 'INVALID_LINE');
    }

    const dep4 = parseDecimal4(l.depositPercent ?? 0);
    if (dep4 < 0n || dep4 > 1_000_000n) {
      throw new AccountingError(400, `Line ${i + 1} deposit percent must be between 0 and 100`, 'INVALID_DEPOSIT_PERCENT');
    }
    const depositPercent = formatDecimal4(dep4);
    const preDeliveryInvoiceAllowed = Boolean(l.preDeliveryInvoiceAllowed) || dep4 > 0n;
    const printSpec = normalizePrintSpec(l.printSpec);

    const bomComponentCount =
      itemId != null
        ? Number(
            (catalogVariant && catalogVariant.bom_component_count > 0
              ? catalogVariant.bom_component_count
              : catalogItem?.bom_component_count) || 0
          )
        : 0;
    return {
      itemId,
      variantId,
      variantName,
      description: String(l.description || '').trim() || catalogItem?.name || `Line ${i + 1}`,
      quantity: formatDecimal4(qty4),
      rate: formatDecimal4(rate4),
      unitCost: formatDecimal4(unitCost4),
      amount: formatDecimal4((qty4 * rate4) / 10000n),
      taxable: l.taxable === undefined || l.taxable === null ? true : Boolean(l.taxable),
      fulfillmentType,
      bomComponentCount,
      printSpec,
      depositPercent,
      preDeliveryInvoiceAllowed,
    };
  });
}

function sumCosts(lines: Array<{ quantity: string; unitCost: string }>): bigint {
  return lines.reduce((sum, l) => {
    const qty4 = parseDecimal4(l.quantity);
    const uc4 = parseDecimal4(l.unitCost);
    return sum + (qty4 * uc4) / 10000n;
  }, 0n);
}

async function loadQuote(tx: Transaction, companyId: number, id: number, forUpdate = false) {
  const res = await tx.query<{
    id: number;
    quote_number: string;
    customer_id: number;
    branch_id: number | null;
    branch_name: string | null;
    branch_code: string | null;
    title: string;
    status: string;
    current_version: number;
    gross_subtotal: string;
    discount_type: string | null;
    discount_value: string | null;
    discount_amount: string;
    other_charges: string;
    total: string;
    total_cost: string;
    tax_rate: string;
    currency_code?: string | null;
    exchange_rate?: string | null;
    valid_until: string | null;
    notes: string | null;
    decided_at: string | null;
    sales_order_id: number | null;
    invoice_id: number | null;
    invoice_number: string | null;
    payment_terms: string | null;
    delivery_terms: string | null;
    internal_notes: string | null;
    customer_name?: string;
    customer_contact_name?: string | null;
    customer_code?: string | null;
    account_role?: string | null;
    department_code?: string | null;
    parent_school_name?: string | null;
    customer_email?: string | null;
    customer_phone?: string | null;
    customer_billing_address?: string | null;
    customer_shipping_address?: string | null;
    customer_terms?: string | null;
    customer_credit_limit?: string | null;
    customer_balance?: string | null;
    customer_currency?: string | null;
    customer_is_tax_exempt?: boolean;
    created_at?: string;
    updated_at?: string;
  }>(
    `SELECT q.id, q.quote_number, q.customer_id, q.branch_id, cb.branch_name, cb.branch_code,
            q.title, q.status, q.current_version,
            COALESCE(q.gross_subtotal, q.total)::text AS gross_subtotal,
            q.discount_type,
            q.discount_value::text AS discount_value,
            COALESCE(q.discount_amount, 0)::text AS discount_amount,
            COALESCE(q.other_charges, 0)::text AS other_charges,
            q.total::text AS total, q.total_cost::text AS total_cost, q.tax_rate::text AS tax_rate,
            COALESCE(q.currency_code, c.currency_code) AS currency_code,
            COALESCE(q.exchange_rate, 1)::text AS exchange_rate,
            q.valid_until::text AS valid_until, q.notes, q.decided_at::text AS decided_at,
            q.sales_order_id, q.invoice_id, i.invoice_number AS invoice_number,
            q.payment_terms, q.delivery_terms, q.internal_notes,
            c.company_name AS customer_name, c.name AS customer_contact_name,
            c.customer_code, c.account_role, c.department_code, p.company_name AS parent_school_name,
            c.email AS customer_email, c.phone AS customer_phone,
            c.billing_address AS customer_billing_address, c.shipping_address AS customer_shipping_address,
            c.terms_label AS customer_terms, c.credit_limit::text AS customer_credit_limit,
            c.balance::text AS customer_balance, c.currency_code AS customer_currency,
            COALESCE(c.is_tax_exempt, FALSE) AS customer_is_tax_exempt,
            q.created_at::text AS created_at, q.updated_at::text AS updated_at
       FROM quotes q
       JOIN customers c ON c.company_id = q.company_id AND c.id = q.customer_id
       LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
       LEFT JOIN customer_branches cb ON cb.company_id = q.company_id AND cb.id = q.branch_id
       LEFT JOIN invoices i ON i.company_id = q.company_id AND i.id = q.invoice_id
      WHERE q.company_id = $1 AND q.id = $2
      ${forUpdate ? 'FOR UPDATE OF q' : ''}`,
    [companyId, id]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Quote not found', 'QUOTE_NOT_FOUND');
  }
  return res.rows[0];
}

/** Lazily mark overdue quotes (past valid_until) as expired so the status is accurate. */
async function expireOverdueQuotes(tx: Transaction, companyId: number): Promise<void> {
  await tx.query(
    `UPDATE quotes
        SET status = 'expired', updated_at = NOW()
      WHERE company_id = $1
        AND status IN ('draft', 'sent')
        AND valid_until IS NOT NULL
        AND valid_until < CURRENT_DATE`,
    [companyId]
  );
}

export async function listQuotes(
  tx: Transaction,
  companyId: number,
  includeCosts = true,
  options: { status?: string; customerId?: number; search?: string; limit?: number; offset?: number } = {}
) {
  await expireOverdueQuotes(tx, companyId);
  const conds = ['q.company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;
  if (options.status) {
    conds.push(`q.status = $${idx++}`);
    params.push(options.status);
  }
  if (options.customerId) {
    conds.push(`q.customer_id = $${idx++}`);
    params.push(options.customerId);
  }
  if (options.search) {
    conds.push(`(q.quote_number ILIKE $${idx} OR q.title ILIKE $${idx} OR c.company_name ILIKE $${idx})`);
    params.push(`%${options.search}%`);
    idx++;
  }
  let limitClause = '';
  if (options.limit !== undefined && options.limit > 0) {
    limitClause = ` LIMIT $${idx++} OFFSET $${idx++}`;
    params.push(options.limit, Math.max(0, options.offset ?? 0));
  }
  const res = await tx.query(
    `SELECT q.id, q.quote_number, q.customer_id, q.branch_id, cb.branch_name, cb.branch_code,
            c.company_name AS customer_name, c.department_code, p.company_name AS parent_school_name,
            q.title, q.status,
            q.current_version,
            COALESCE(q.gross_subtotal, q.total)::text AS gross_subtotal,
            q.discount_type,
            q.discount_value::text AS discount_value,
            COALESCE(q.discount_amount, 0)::text AS discount_amount,
            COALESCE(q.other_charges, 0)::text AS other_charges,
            COALESCE(q.currency_code, c.currency_code) AS currency_code,
            COALESCE(q.exchange_rate, 1)::text AS exchange_rate,
            q.total::text AS total, q.total_cost::text AS total_cost,
            q.tax_rate::text AS tax_rate, q.valid_until::text AS valid_until, q.created_at::text AS created_at,
            q.sales_order_id,
            COALESCE(v.has_stock, false) AS has_stock,
            COALESCE(v.has_custom_print, false) AS has_custom_print,
            COALESCE(v.has_deposit, false) AS has_deposit
       FROM quotes q
       JOIN customers c ON c.company_id = q.company_id AND c.id = q.customer_id
       LEFT JOIN customers p ON p.company_id = c.company_id AND p.id = COALESCE(c.school_parent_customer_id, c.parent_customer_id)
       LEFT JOIN customer_branches cb ON cb.company_id = q.company_id AND cb.id = q.branch_id
       LEFT JOIN LATERAL (
         SELECT
           bool_or(COALESCE((l->>'fulfillmentType') = 'stock', false)) AS has_stock,
           bool_or(COALESCE((l->>'fulfillmentType') = 'custom_print', false)) AS has_custom_print,
           bool_or(COALESCE((l->>'depositPercent')::numeric, 0) > 0 OR COALESCE((l->>'preDeliveryInvoiceAllowed')::boolean, false)) AS has_deposit
         FROM quote_versions qv, jsonb_array_elements(COALESCE(qv.lines, '[]'::jsonb)) l
         WHERE qv.company_id = q.company_id AND qv.quote_id = q.id AND qv.version_no = q.current_version
       ) v ON TRUE
      WHERE ${conds.join(' AND ')}
      ORDER BY q.created_at DESC, q.id DESC${limitClause}`,
    params
  );
  return res.rows.map(r => {
    if (includeCosts) return r;
    const { total_cost, ...rest } = r as any;
    return rest;
  });
}

export async function listQuotesPaginated(
  tx: Transaction,
  companyId: number,
  includeCosts: boolean,
  pagination: PaginationParams,
  filters: { status?: string; customerId?: number } = {}
): Promise<{ quotes: any[]; pagination: PaginationMeta }> {
  await expireOverdueQuotes(tx, companyId);
  const conds = ['q.company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;
  if (filters.status) {
    conds.push(`q.status = $${idx++}`);
    params.push(filters.status);
  }
  if (filters.customerId) {
    conds.push(`q.customer_id = $${idx++}`);
    params.push(filters.customerId);
  }
  if (pagination.search) {
    conds.push(`(q.quote_number ILIKE $${idx} OR q.title ILIKE $${idx} OR c.company_name ILIKE $${idx})`);
    params.push(`%${pagination.search}%`);
    idx++;
  }
  const cntRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM quotes q
       JOIN customers c ON c.company_id = q.company_id AND c.id = q.customer_id
      WHERE ${conds.join(' AND ')}`,
    params
  );
  const total = Number(cntRes.rows[0]?.cnt ?? 0);
  const quotes = await listQuotes(tx, companyId, includeCosts, {
    ...filters,
    search: pagination.search,
    limit: pagination.limit,
    offset: pagination.offset,
  });
  return { quotes, pagination: buildPaginationMeta(total, pagination.limit, pagination.offset) };
}


export async function getQuote(
  tx: Transaction,
  companyId: number,
  id: number,
  includeCosts = true,
  includeInternal = true,
  includeTransportReserve = false
) {
  const quote = await loadQuote(tx, companyId, toId(id, 'quote id'));
  const versions = await tx.query(
    `SELECT v.id, v.version_no, v.lines,
            COALESCE(v.gross_subtotal, v.subtotal)::text AS gross_subtotal,
            v.discount_type,
            v.discount_value::text AS discount_value,
            COALESCE(v.discount_amount, 0)::text AS discount_amount,
            COALESCE(v.other_charges, 0)::text AS other_charges,
            v.subtotal::text AS subtotal, v.tax_rate::text AS tax_rate,
            v.tax_amount::text AS tax_amount, v.total::text AS total, v.notes,
            v.created_at::text AS created_at, v.created_by, u.username AS created_by_username
       FROM quote_versions v
       LEFT JOIN users u ON u.id = v.created_by
      WHERE v.company_id = $1 AND v.quote_id = $2
      ORDER BY v.version_no ASC`,
    [companyId, Number(quote.id)]
  );
  let q: any = quote;
  let vs: any = versions.rows;
  if (!includeCosts) {
    const { total_cost, ...rest } = q;
    q = rest;
    vs = vs.map((v: any) => ({
      ...v,
      lines: Array.isArray(v.lines)
        ? v.lines.map((l: any) => {
            const { unitCost, ...lr } = l || {};
            return lr;
          })
        : v.lines,
    }));
  }
  if (!includeInternal) {
    // Internal commentary is commercial-sensitive: strip it server-side for
    // callers without estimates:write rather than trusting the client.
    delete q.internal_notes;
  }
  // Authoritative customer record (no duplicated contact data on quotes).
  q.customer = {
    id: Number(q.customer_id),
    name: q.customer_name || null,
    contactName: q.customer_contact_name || null,
    code: q.customer_code || null,
    email: q.customer_email || null,
    phone: q.customer_phone || null,
    billingAddress: q.customer_billing_address || null,
    shippingAddress: q.customer_shipping_address || null,
    terms: q.customer_terms || null,
    creditLimit: q.customer_credit_limit ?? null,
    balance: q.customer_balance ?? null,
    currency: q.customer_currency || null,
  };
  const v1 = vs.find((v: any) => Number(v.version_no) === 1) || vs[0] || null;
  q.created_by = v1?.created_by_username || null;

  const advRes = await tx.query<any>(
    `SELECT ca.id, ca.advance_number, ca.payment_date::text AS payment_date,
            ca.payment_method, ca.reference_number, ca.status,
            ca.amount::text AS amount, ca.allocated_amount::text AS allocated_amount,
            ca.refunded_amount::text AS refunded_amount,
            CASE
              WHEN ca.status = 'reversed' THEN 0::numeric(19,4)
              ELSE GREATEST(ca.amount - ca.allocated_amount - ca.refunded_amount, 0::numeric(19,4))
            END::text AS available_balance,
            ca.currency_code, ca.memo
       FROM customer_advances ca
      WHERE ca.company_id = $1 AND ca.source_type = 'quote' AND ca.source_id = $2
      ORDER BY ca.payment_date DESC, ca.id DESC`,
    [companyId, Number(quote.id)]
  );
  const customerAdvances = advRes.rows.map((r: any) => ({
    id: Number(r.id),
    advanceNumber: r.advance_number,
    paymentDate: String(r.payment_date || '').slice(0, 10),
    paymentMethod: r.payment_method,
    referenceNumber: r.reference_number || null,
    status: r.status,
    amount: Number(r.amount || 0),
    allocatedAmount: Number(r.allocated_amount || 0),
    refundedAmount: Number(r.refunded_amount || 0),
    availableBalance: Number(r.available_balance || 0),
    currencyCode: r.currency_code || q.currency_code || 'MWK',
    memo: r.memo || null,
  }));

  if (!includeTransportReserve) {
    return { quote: q, versions: vs, customerAdvances };
  }

  const versionEstimates: Record<number, TransportReserveEstimateResult> = {};
  for (const v of vs) {
    const vNo = Number(v.version_no);
    versionEstimates[vNo] = await estimateTransportReserveContribution(tx, companyId, {
      subtotalExclTax: v.subtotal ?? 0,
      exchangeRate: q.exchange_rate ?? 1,
    });
  }
  const currentVer =
    vs.find((v: any) => Number(v.version_no) === Number(q.current_version)) || vs[vs.length - 1] || null;
  const currentEstimate =
    (currentVer ? versionEstimates[Number(currentVer.version_no)] : null) ||
    (await estimateTransportReserveContribution(tx, companyId, {
      subtotalExclTax: 0,
      exchangeRate: q.exchange_rate ?? 1,
    }));

  return {
    quote: q,
    versions: vs,
    customerAdvances,
    transportReserveEstimate: {
      ...currentEstimate,
      versionEstimates,
    },
  };
}

async function nextQuoteNumber(tx: Transaction, companyId: number): Promise<string> {
  // Lock the company row so concurrent quote creates cannot draw the same
  // number (mirrors generateNextDocNumber for invoices/payments).
  await tx.query(`SELECT id FROM companies WHERE id = $1 FOR UPDATE`, [companyId]);
  const { unifiedDesign, zeroPadding, documentNumbering } = await resolveUnifiedNumberingConfig(tx, companyId);
  if (unifiedDesign) {
    const prefix = (documentNumbering.quotePrefix || 'EST').trim().toUpperCase() || 'EST';
    const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = `^${esc(prefix)}-${esc(unifiedDesign)}-([0-9]+)$`;
    const m = await tx.query<{ max_seq: string | null }>(
      `SELECT MAX(SUBSTRING(quote_number FROM $2)::BIGINT)::text AS max_seq
         FROM quotes WHERE company_id = $1 AND quote_number ~ $2`,
      [companyId, pattern]
    );
    const seq = Number(m.rows[0]?.max_seq ?? 0) + 1;
    return formatUnifiedDocumentNumber(prefix, unifiedDesign, seq, zeroPadding);
  }
  // Monotonic MAX(id) so deleting rows can never reuse a quote number.
  const res = await tx.query<{ next: string | null }>(
    `SELECT (COALESCE(MAX(id), 0) + 1)::text AS next FROM quotes WHERE company_id = $1`,
    [companyId]
  );
  const seq = Number(res.rows[0]?.next || 1);
  return `QT-${new Date().getFullYear()}-${String(seq).padStart(5, '0')}`;
}

export async function createQuote(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: CreateQuoteInput
) {
  const customerId = toId(input.customerId, 'customerId');
  const title = String(input.title || '').trim();
  if (!title) throw new AccountingError(400, 'Quote title is required', 'TITLE_REQUIRED');

  const customerRes = await tx.query<{ id: number; currency_code: string | null; is_tax_exempt: boolean }>(
    `SELECT id, currency_code, COALESCE(is_tax_exempt, FALSE) AS is_tax_exempt
       FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, customerId]
  );
  if (customerRes.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }
  const customerRow = customerRes.rows[0];
  let resolvedBranchId = await resolveCustomerBranchId(tx, companyId, customerId, input.branchId);
  if (resolvedBranchId == null) {
    const noteBranch = extractBranchNameFromNotes(input.notes);
    if (noteBranch) {
      const bRes = await tx.query<{ id: number }>(
        `SELECT id FROM customer_branches WHERE company_id = $1 AND customer_id = $2 AND LOWER(branch_name) = LOWER($3) LIMIT 1`,
        [companyId, customerId, noteBranch]
      );
      if (bRes.rows.length > 0) resolvedBranchId = Number(bRes.rows[0].id);
    }
  }

  const ctx = await resolveCommercialContext(tx, companyId, actor);
  const contractCheck = await checkCustomerContractCompliance(tx, companyId, customerId, {
    actionType: 'quote',
    branchId: resolvedBranchId,
    overrideReason: input.contractOverrideReason || null,
    actor,
    canOverride: hasPermission(actor.role, 'contracts:override_supply'),
  });
  if (!contractCheck.allowed) {
    throw new AccountingError(
      409,
      contractCheck.reason || 'An executed customer Payment Agreement Contract is required before creating this quote.',
      'CONTRACT_REQUIRED'
    );
  }
  const fx = await resolveExchangeRate6(
    tx,
    companyId,
    input.currencyCode || customerRow.currency_code || ctx.baseCurrency,
    ctx.baseCurrency,
    todayIsoDate(),
    input.exchangeRate
  );
  const validUntil = input.validUntil ? assertIsoDate(input.validUntil, 'validUntil') : null;
  const taxRate = customerRow.is_tax_exempt ? 0 : (input.taxRate ?? 0);
  const lines = await normalizeLines(tx, companyId, input.lines, customerId, resolvedBranchId);
  const { roundingMode: createQuoteRoundingMode } = await getCompanyAccountingPrefs(tx, companyId);
  const calc = computeDocumentDiscountsAndTotals({
    lines: lines.map(l => ({ foreignAmount4: parseDecimal4(l.amount), taxable: l.taxable })),
    discountType: input.discountType,
    discountValue: input.discountValue,
    discountAmount: input.discountAmount,
    otherCharges: input.otherCharges,
    isTaxExempt: Boolean(customerRow.is_tax_exempt),
    taxRatePct6: parseDecimal6(taxRate),
    roundingMode: createQuoteRoundingMode,
  });
  const totalCost4 = sumCosts(lines);
  if (calc.discount4 > 0n) {
    const hasManualDisc =
      (input.discountValue !== undefined && input.discountValue !== null && String(input.discountValue).trim() !== '') ||
      (input.discountAmount !== undefined && input.discountAmount !== null && String(input.discountAmount).trim() !== '');
    await enforceDocumentPricingPolicy(tx, companyId, {
      channel: 'quote',
      grossSubtotal4: calc.grossSubtotal4,
      discount4: calc.discount4,
      totalEstimatedCost4: totalCost4,
      isManualDiscount: hasManualDisc,
    });
  }
  const quoteNumber = await nextQuoteNumber(tx, companyId);

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO quotes (
       company_id, quote_number, customer_id, branch_id, title, status, current_version,
       gross_subtotal, discount_type, discount_value, discount_amount, other_charges,
       total, tax_rate, currency_code, exchange_rate, valid_until, notes, total_cost
     )
     VALUES ($1, $2, $3, $4, $5, 'draft', 1,
             $6::NUMERIC(19,4), $7, $8::NUMERIC(19,4), $9::NUMERIC(19,4), $10::NUMERIC(19,4),
             $11::NUMERIC(19,4), $12::NUMERIC(9,6), $13, $14::NUMERIC(19,6), $15::DATE, $16, $17::NUMERIC(19,4))
     RETURNING id`,
    [
      companyId,
      quoteNumber,
      customerId,
      resolvedBranchId,
      title,
      formatDecimal4(calc.grossSubtotal4),
      calc.discountType,
      calc.discountValue4 !== null ? formatDecimal4(calc.discountValue4) : null,
      formatDecimal4(calc.discount4),
      formatDecimal4(calc.otherCharges4),
      formatDecimal4(calc.total4),
      taxRate,
      fx.currencyCode,
      fx.rateStr,
      validUntil,
      input.notes?.trim() || null,
      formatDecimal4(totalCost4),
    ]
  );
  const id = Number(ins.rows[0].id);

  await tx.query(
    `INSERT INTO quote_versions (
       company_id, quote_id, version_no, lines,
       gross_subtotal, discount_type, discount_value, discount_amount, other_charges,
       subtotal, tax_rate, tax_amount, total, notes, created_by
     )
     VALUES ($1, $2, 1, $3::JSONB,
             $4::NUMERIC(19,4), $5, $6::NUMERIC(19,4), $7::NUMERIC(19,4), $8::NUMERIC(19,4),
             $9::NUMERIC(19,4), $10::NUMERIC(9,6), $11::NUMERIC(19,4), $12::NUMERIC(19,4), $13, $14)`,
    [
      companyId,
      id,
      JSON.stringify(lines),
      formatDecimal4(calc.grossSubtotal4),
      calc.discountType,
      calc.discountValue4 !== null ? formatDecimal4(calc.discountValue4) : null,
      formatDecimal4(calc.discount4),
      formatDecimal4(calc.otherCharges4),
      formatDecimal4(calc.netSubtotal4),
      taxRate,
      formatDecimal4(calc.tax4),
      formatDecimal4(calc.total4),
      input.notes?.trim() || null,
      actor.userId,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'quote.create',
    tableName: 'quotes',
    recordId: id,
    newValues: { quoteNumber, title, total: formatDecimal4(calc.total4), discountAmount: formatDecimal4(calc.discount4), currencyCode: fx.currencyCode },
  });

  return getQuote(tx, companyId, id);
}

export async function addQuoteVersion(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  id: number,
  input: AddVersionInput
) {
  const quoteId = toId(id, 'quote id');
  const quote = await loadQuote(tx, companyId, quoteId, true);
  if (quote.status === 'converted' || quote.status === 'converted_to_sales_order') {
    throw new AccountingError(409, 'Converted quotes cannot be revised', 'QUOTE_CONVERTED');
  }
  if (quote.status === 'declined' || quote.status === 'expired') {
    throw new AccountingError(409, `Cannot revise a ${quote.status} quote`, 'QUOTE_NOT_REVISABLE');
  }

  const lines = await normalizeLines(
    tx,
    companyId,
    input.lines,
    Number(quote.customer_id),
    quote.branch_id !== null ? Number(quote.branch_id) : null
  );
  const totalCost4 = sumCosts(lines);
  const isExempt = Boolean(quote.customer_is_tax_exempt);
  const taxRate = isExempt ? 0 : (input.taxRate !== undefined ? input.taxRate : quote.tax_rate);
  const hasExplicitDiscount =
    input.discountType !== undefined ||
    input.discountValue !== undefined ||
    input.discountAmount !== undefined;
  const { roundingMode: reviseQuoteRoundingMode } = await getCompanyAccountingPrefs(tx, companyId);
  const calc = computeDocumentDiscountsAndTotals({
    lines: lines.map(l => ({ foreignAmount4: parseDecimal4(l.amount), taxable: l.taxable })),
    discountType: hasExplicitDiscount ? input.discountType : quote.discount_type,
    discountValue: hasExplicitDiscount ? input.discountValue : quote.discount_value,
    discountAmount: hasExplicitDiscount ? input.discountAmount : quote.discount_amount,
    otherCharges: input.otherCharges !== undefined ? input.otherCharges : quote.other_charges,
    isTaxExempt: isExempt,
    taxRatePct6: parseDecimal6(taxRate ?? 0),
    roundingMode: reviseQuoteRoundingMode,
  });
  if (calc.discount4 > 0n) {
    await enforceDocumentPricingPolicy(tx, companyId, {
      channel: 'quote',
      grossSubtotal4: calc.grossSubtotal4,
      discount4: calc.discount4,
      totalEstimatedCost4: totalCost4,
      isManualDiscount: hasExplicitDiscount,
    });
  }
  const nextVersion = Number(quote.current_version) + 1;

  await tx.query(
    `INSERT INTO quote_versions (
       company_id, quote_id, version_no, lines,
       gross_subtotal, discount_type, discount_value, discount_amount, other_charges,
       subtotal, tax_rate, tax_amount, total, notes, created_by
     )
     VALUES ($1, $2, $3, $4::JSONB,
             $5::NUMERIC(19,4), $6, $7::NUMERIC(19,4), $8::NUMERIC(19,4), $9::NUMERIC(19,4),
             $10::NUMERIC(19,4), $11::NUMERIC(9,6), $12::NUMERIC(19,4), $13::NUMERIC(19,4), $14, $15)`,
    [
      companyId,
      quoteId,
      nextVersion,
      JSON.stringify(lines),
      formatDecimal4(calc.grossSubtotal4),
      calc.discountType,
      calc.discountValue4 !== null ? formatDecimal4(calc.discountValue4) : null,
      formatDecimal4(calc.discount4),
      formatDecimal4(calc.otherCharges4),
      formatDecimal4(calc.netSubtotal4),
      taxRate,
      formatDecimal4(calc.tax4),
      formatDecimal4(calc.total4),
      input.notes?.trim() || null,
      actor.userId,
    ]
  );

  // A revised sent quote must be re-sent (back to draft); an accepted quote keeps
  // its accepted status (the customer already approved the engagement).
  const nextStatus = quote.status === 'sent' ? 'draft' : quote.status;

  await tx.query(
    `UPDATE quotes
        SET current_version = $2,
            gross_subtotal = $3::NUMERIC(19,4),
            discount_type = $4,
            discount_value = $5::NUMERIC(19,4),
            discount_amount = $6::NUMERIC(19,4),
            other_charges = $7::NUMERIC(19,4),
            total = $8::NUMERIC(19,4),
            tax_rate = $9::NUMERIC(9,6),
            status = $10,
            total_cost = $11::NUMERIC(19,4),
            updated_at = NOW()
      WHERE company_id = $1 AND id = $12`,
    [
      companyId,
      nextVersion,
      formatDecimal4(calc.grossSubtotal4),
      calc.discountType,
      calc.discountValue4 !== null ? formatDecimal4(calc.discountValue4) : null,
      formatDecimal4(calc.discount4),
      formatDecimal4(calc.otherCharges4),
      formatDecimal4(calc.total4),
      taxRate,
      nextStatus,
      formatDecimal4(totalCost4),
      quoteId,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'quote.add_version',
    tableName: 'quotes',
    recordId: quoteId,
    newValues: { version: nextVersion, total: formatDecimal4(calc.total4), status: nextStatus },
  });

  return getQuote(tx, companyId, quoteId);
}

/**
 * Revision-deduplicated quotation pipeline metrics.
 * Counts distinct `quotes.id` rows (NEVER `quote_versions` rows) so revising a
 * quotation does not inflate pipeline value or distort conversion rates.
 */
export async function getQuotePipelineSummary(
  tx: Transaction,
  companyId: number,
  options: { startDate?: string; endDate?: string; expiringSoonDays?: number } = {}
) {
  await expireOverdueQuotes(tx, companyId);
  const expiringSoonDays = Math.max(1, Math.min(60, Number(options.expiringSoonDays || 7)));
  const conds = ['company_id = $1'];
  const params: unknown[] = [companyId];
  if (options.startDate) {
    params.push(assertIsoDate(options.startDate, 'startDate'));
    conds.push(`created_at::date >= $${params.length}::date`);
  }
  if (options.endDate) {
    params.push(assertIsoDate(options.endDate, 'endDate'));
    conds.push(`created_at::date <= $${params.length}::date`);
  }

  const byStatusRes = await tx.query<{ status: string; cnt: string; total_value: string }>(
    `SELECT status,
            COUNT(*)::text AS cnt,
            COALESCE(SUM(total), 0)::text AS total_value
       FROM quotes
      WHERE ${conds.join(' AND ')}
      GROUP BY status`,
    params
  );

  const expiringRes = await tx.query<{
    id: number;
    quote_number: string;
    title: string;
    customer_id: number;
    customer_name: string;
    valid_until: string;
    total: string;
    currency_code: string;
    current_version: number;
  }>(
    `SELECT q.id, q.quote_number, q.title, q.customer_id, c.company_name AS customer_name,
            q.valid_until::text AS valid_until, q.total::text AS total,
            COALESCE(q.currency_code, c.currency_code) AS currency_code,
            q.current_version
       FROM quotes q
       JOIN customers c ON c.company_id = q.company_id AND c.id = q.customer_id
      WHERE q.company_id = $1
        AND q.status IN ('draft', 'sent')
        AND q.valid_until IS NOT NULL
        AND q.valid_until <= CURRENT_DATE + ($2::int)
      ORDER BY q.valid_until ASC, q.id ASC
      LIMIT 25`,
    [companyId, expiringSoonDays]
  );

  const revisionRes = await tx.query<{ total_versions: string; total_quotes: string }>(
    `SELECT COUNT(qv.id)::text AS total_versions,
            COUNT(DISTINCT q.id)::text AS total_quotes
       FROM quotes q
       LEFT JOIN quote_versions qv ON qv.company_id = q.company_id AND qv.quote_id = q.id
      WHERE q.company_id = $1`,
    [companyId]
  );

  const stageCounts: Record<string, { count: number; value4: bigint }> = {
    draft: { count: 0, value4: 0n },
    sent: { count: 0, value4: 0n },
    accepted: { count: 0, value4: 0n },
    declined: { count: 0, value4: 0n },
    expired: { count: 0, value4: 0n },
    converted_to_sales_order: { count: 0, value4: 0n },
    converted: { count: 0, value4: 0n },
  };
  let totalQuotes = 0;
  let totalValue4 = 0n;
  for (const r of byStatusRes.rows) {
    const cnt = Number(r.cnt || 0);
    const v4 = parseDecimal4(r.total_value || 0);
    stageCounts[r.status] = { count: cnt, value4: v4 };
    totalQuotes += cnt;
    totalValue4 += v4;
  }

  const decidedCount =
    stageCounts.accepted.count +
    stageCounts.converted_to_sales_order.count +
    stageCounts.converted.count +
    stageCounts.declined.count +
    stageCounts.expired.count;
  const wonCount =
    stageCounts.accepted.count +
    stageCounts.converted_to_sales_order.count +
    stageCounts.converted.count;
  const convertedCount =
    stageCounts.converted_to_sales_order.count + stageCounts.converted.count;

  const pct = (num: number, den: number): string | null => {
    if (den <= 0) return null;
    const scaled = (BigInt(num) * 10000n + BigInt(den) / 2n) / BigInt(den);
    return `${scaled / 100n}.${String(scaled % 100n).padStart(2, '0')}`;
  };

  const openValue4 = stageCounts.draft.value4 + stageCounts.sent.value4;
  const wonValue4 =
    stageCounts.accepted.value4 +
    stageCounts.converted_to_sales_order.value4 +
    stageCounts.converted.value4;

  // Include upstream enquiry funnel (distinct intake rows, never inflated by revisions)
  const enqRes = await tx.query<{ status: string; cnt: string }>(
    `SELECT status, COUNT(*)::text AS cnt
       FROM public_enquiries
      WHERE company_id = $1
      GROUP BY status`,
    [companyId]
  ).catch(() => ({ rows: [] as Array<{ status: string; cnt: string }> }));
  const enqCounts: Record<string, number> = {
    new: 0,
    reviewing: 0,
    quoted: 0,
    converted: 0,
    closed: 0,
    rejected: 0,
  };
  for (const r of enqRes.rows) {
    enqCounts[r.status] = Number(r.cnt || 0);
  }

  // Time-based comparison: equal-length current vs immediately preceding window (default 30 days)
  const endIso = options.endDate ? assertIsoDate(options.endDate, 'endDate') : todayIsoDate();
  const startIso = options.startDate
    ? assertIsoDate(options.startDate, 'startDate')
    : new Date(new Date(`${endIso}T00:00:00Z`).getTime() - 29 * 86_400_000).toISOString().slice(0, 10);
  const windowDays = Math.max(
    1,
    Math.floor((new Date(`${endIso}T00:00:00Z`).getTime() - new Date(`${startIso}T00:00:00Z`).getTime()) / 86_400_000) + 1
  );
  const prevEndIso = new Date(new Date(`${startIso}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
  const prevStartIso = new Date(new Date(`${prevEndIso}T00:00:00Z`).getTime() - (windowDays - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const compRes = await tx.query<{
    bucket: string;
    total_quotes: string;
    won_quotes: string;
    decided_quotes: string;
    won_value: string;
  }>(
    `SELECT CASE
              WHEN created_at::date >= $2::date AND created_at::date <= $3::date THEN 'current'
              ELSE 'previous'
            END AS bucket,
            COUNT(*)::text AS total_quotes,
            COUNT(*) FILTER (WHERE status IN ('accepted','converted_to_sales_order','converted'))::text AS won_quotes,
            COUNT(*) FILTER (WHERE status IN ('accepted','converted_to_sales_order','converted','declined','expired'))::text AS decided_quotes,
            COALESCE(SUM(total) FILTER (WHERE status IN ('accepted','converted_to_sales_order','converted')), 0)::text AS won_value
       FROM quotes
      WHERE company_id = $1
        AND created_at::date >= $4::date
        AND created_at::date <= $3::date
      GROUP BY bucket`,
    [companyId, startIso, endIso, prevStartIso]
  );
  const bucketMap: Record<string, { total: number; won: number; decided: number; wonValue4: bigint }> = {
    current: { total: 0, won: 0, decided: 0, wonValue4: 0n },
    previous: { total: 0, won: 0, decided: 0, wonValue4: 0n },
  };
  for (const r of compRes.rows) {
    bucketMap[r.bucket] = {
      total: Number(r.total_quotes || 0),
      won: Number(r.won_quotes || 0),
      decided: Number(r.decided_quotes || 0),
      wonValue4: parseDecimal4(r.won_value || 0),
    };
  }

  return {
    deduplicatedBy: 'quote_id',
    totalQuotes,
    totalVersionsRecorded: Number(revisionRes.rows[0]?.total_versions || 0),
    openPipelineCount: stageCounts.draft.count + stageCounts.sent.count,
    openPipelineValue: toMoneyNumber(openValue4, 'HALF_UP'),
    wonCount,
    wonValue: toMoneyNumber(wonValue4, 'HALF_UP'),
    convertedCount,
    declinedCount: stageCounts.declined.count,
    expiredCount: stageCounts.expired.count,
    totalValue: toMoneyNumber(totalValue4, 'HALF_UP'),
    winRatePct: pct(wonCount, decidedCount),
    overallConversionRatePct: pct(convertedCount, totalQuotes),
    enquiries: {
      newCount: enqCounts.new,
      reviewingCount: enqCounts.reviewing,
      quotedCount: enqCounts.quoted,
      convertedCount: enqCounts.converted,
      lostCount: enqCounts.rejected + enqCounts.closed,
    },
    periodComparison: {
      windowDays,
      currentPeriod: {
        startDate: startIso,
        endDate: endIso,
        totalQuotes: bucketMap.current.total,
        wonCount: bucketMap.current.won,
        winRatePct: pct(bucketMap.current.won, bucketMap.current.decided),
        wonValue: toMoneyNumber(bucketMap.current.wonValue4, 'HALF_UP'),
      },
      previousPeriod: {
        startDate: prevStartIso,
        endDate: prevEndIso,
        totalQuotes: bucketMap.previous.total,
        wonCount: bucketMap.previous.won,
        winRatePct: pct(bucketMap.previous.won, bucketMap.previous.decided),
        wonValue: toMoneyNumber(bucketMap.previous.wonValue4, 'HALF_UP'),
      },
    },
    stages: Object.entries(stageCounts).map(([status, v]) => ({
      status,
      count: v.count,
      value: toMoneyNumber(v.value4, 'HALF_UP'),
      valueFormatted: formatDecimal4(v.value4),
    })),
    expiringSoonDays,
    expiringSoon: expiringRes.rows.map(r => ({
      id: Number(r.id),
      quoteNumber: r.quote_number,
      title: r.title,
      customerId: Number(r.customer_id),
      customerName: r.customer_name,
      validUntil: String(r.valid_until).slice(0, 10),
      total: toMoneyNumber(parseDecimal4(r.total || 0), 'HALF_UP'),
      currencyCode: r.currency_code || 'MWK',
      currentVersion: Number(r.current_version || 1),
    })),
    governanceNote:
      'Conversion rates are deduplicated and count distinct quotations (never revision rows). Link clicks or WhatsApp delivery do NOT count as quotation acceptance.',
  };
}


export async function setQuoteStatus(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  id: number,
  status: string
) {
  const quoteId = toId(id, 'quote id');
  const next = String(status || '').toLowerCase() as QuoteStatus;
  if (!QUOTE_STATUSES.includes(next)) {
    throw new AccountingError(400, `Invalid quote status '${status}'`, 'INVALID_QUOTE_STATUS');
  }
  const quote = await loadQuote(tx, companyId, quoteId, true);
  if (quote.status === next) {
    return getQuote(tx, companyId, quoteId);
  }
  assertQuoteTransition(quote.status, next);

  await tx.query(
    `UPDATE quotes SET status = $2, updated_at = NOW() WHERE company_id = $1 AND id = $3`,
    [companyId, next, quoteId]
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'quote.status_change',
    tableName: 'quotes',
    recordId: quoteId,
    oldValues: { status: quote.status },
    newValues: { status: next },
  });
  return getQuote(tx, companyId, quoteId);
}

export async function approveQuote(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  id: number,
  note?: string,
  options: { acceptanceSource?: 'staff_recorded' | 'customer_portal' | 'signed_document'; requireSentStatus?: boolean } = {}
) {
  const quoteId = toId(id, 'quote id');
  const quote = await loadQuote(tx, companyId, quoteId, true);
  if (quote.status === 'accepted' || quote.status === 'converted' || quote.status === 'converted_to_sales_order') {
    return getQuote(tx, companyId, quoteId);
  }
  const allowedStatuses = options.requireSentStatus ? ['sent'] : ['draft', 'sent'];
  if (!allowedStatuses.includes(quote.status)) {
    throw new AccountingError(
      409,
      `Quote ${quote.quote_number} in status "${quote.status}" cannot be accepted${options.requireSentStatus ? ' (must be sent first)' : ''}`,
      'INVALID_QUOTE_TRANSITION'
    );
  }
  const acceptanceSource = options.acceptanceSource || 'staff_recorded';
  await tx.query(
    `UPDATE quotes SET status = 'accepted', decided_at = NOW(), updated_at = NOW() WHERE company_id = $1 AND id = $2`,
    [companyId, quoteId]
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId && actor.userId > 0 ? actor.userId : null,
    actorUsername: actor.username,
    action: 'quote.approve',
    tableName: 'quotes',
    recordId: quoteId,
    source: acceptanceSource,
    oldValues: { status: quote.status },
    newValues: {
      status: 'accepted',
      acceptanceSource,
      acceptedVersionNo: Number(quote.current_version),
      acceptedTotal: quote.total,
      note: note || null,
    },
  });
  return getQuote(tx, companyId, quoteId);
}

export async function rejectQuote(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  id: number,
  reason?: string
) {
  const quoteId = toId(id, 'quote id');
  const quote = await loadQuote(tx, companyId, quoteId, true);
  if (quote.status === 'declined') return getQuote(tx, companyId, quoteId);
  if (quote.status !== 'draft' && quote.status !== 'sent') {
    throw new AccountingError(409, `Quote ${quote.quote_number} in status "${quote.status}" cannot be rejected`, 'INVALID_QUOTE_TRANSITION');
  }
  await tx.query(
    `UPDATE quotes SET status = 'declined', decided_at = NOW(), updated_at = NOW() WHERE company_id = $1 AND id = $2`,
    [companyId, quoteId]
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'quote.reject',
    tableName: 'quotes',
    recordId: quoteId,
    oldValues: { status: quote.status },
    newValues: { status: 'declined', reason: reason || null },
  });
  return getQuote(tx, companyId, quoteId);
}

/**
 * Convert an accepted quote into a real invoice using the current version's
 * lines. The quote is flipped to `converted` (and linked to the invoice) only
 * after the invoice is created.
 *
 * Idempotent: the quote row is locked FOR UPDATE, so concurrent conversions
 * serialise. If the quote is already converted and linked, the existing invoice
 * is returned as a replay — a repeated or racing click can never produce a
 * second invoice for the same quotation.
 */
export async function convertQuoteToInvoice(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  id: number
) {
  const quoteId = toId(id, 'quote id');
  const quote = await loadQuote(tx, companyId, quoteId, true);
  if (quote.status === 'converted') {
    if (quote.invoice_id != null) {
      const linked = await tx.query<any>(
        `SELECT id, invoice_number, customer_id, invoice_date::text AS invoice_date,
                due_date::text AS due_date, status, subtotal::text AS subtotal,
                tax_rate::text AS tax_rate, tax_amount::text AS tax_amount,
                total::text AS total, amount_paid::text AS amount_paid,
                balance_due::text AS balance_due, notes
           FROM invoices
          WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, quote.invoice_id]
      );
      if (linked.rows.length > 0) {
        const inv = linked.rows[0];
        return {
          quote: await getQuote(tx, companyId, quoteId),
          invoice: {
            id: Number(inv.id),
            invoiceNumber: inv.invoice_number,
            customerId: Number(inv.customer_id),
            invoiceDate: inv.invoice_date,
            dueDate: inv.due_date,
            status: inv.status,
            subtotal: inv.subtotal,
            taxRate: inv.tax_rate,
            taxAmount: inv.tax_amount,
            total: inv.total,
            amountPaid: inv.amount_paid,
            balanceDue: inv.balance_due,
            notes: inv.notes,
          },
          idempotentReplay: true,
        };
      }
    }
    throw new AccountingError(409, `Quote ${quote.quote_number} has already been converted`, 'QUOTE_CONVERTED');
  }
  if (quote.status !== 'accepted') {
    throw new AccountingError(409, 'Only an accepted quote can be converted', 'QUOTE_NOT_ACCEPTED');
  }

  const verRes = await tx.query<{
    lines: unknown;
    discount_type: string | null;
    discount_value: string | null;
    discount_amount: string;
    other_charges: string;
  }>(
    `SELECT lines, discount_type, discount_value::text AS discount_value,
            COALESCE(discount_amount, 0)::text AS discount_amount,
            COALESCE(other_charges, 0)::text AS other_charges
       FROM quote_versions
      WHERE company_id = $1 AND quote_id = $2 AND version_no = $3 LIMIT 1`,
    [companyId, quoteId, Number(quote.current_version)]
  );
  const ver = verRes.rows[0];
  const rawLines = Array.isArray(ver?.lines) ? (ver.lines as any[]) : [];
  // Keep the inventory item link: the invoice derives its income account,
  // inventory relief and COGS from the item. No unit cost is carried over —
  // cost is resolved from inventory at posting time, not frozen at quote time.
  const lines = rawLines.map(l => ({
    itemId: l.itemId !== null && l.itemId !== undefined ? Number(l.itemId) : null,
    variantId: l.variantId !== null && l.variantId !== undefined ? Number(l.variantId) : null,
    variantName: l.variantName ? String(l.variantName) : null,
    description: String(l.description || ''),
    quantity: String(l.quantity ?? 1),
    rate: String(l.rate ?? 0),
    taxable: l.taxable === undefined || l.taxable === null ? true : Boolean(l.taxable),
  }));
  if (lines.length === 0) {
    throw new AccountingError(409, 'Quote has no lines to convert', 'QUOTE_NO_LINES');
  }

  // The invoice preserves the approved commercial details of the quotation.
  const commercial: string[] = [];
  if (quote.payment_terms) commercial.push(`Payment terms: ${quote.payment_terms}`);
  if (quote.delivery_terms) commercial.push(`Delivery terms: ${quote.delivery_terms}`);
  const result = await createInvoiceOrSalesReceipt(tx, companyId, actor, {
    customerId: Number(quote.customer_id),
    branchId: quote.branch_id !== null ? Number(quote.branch_id) : null,
    currencyCode: quote.currency_code || quote.customer_currency || undefined,
    taxRate: quote.tax_rate,
    discountType: (ver?.discount_type as 'amount' | 'percent' | null) ?? null,
    discountValue: ver?.discount_value ?? null,
    discountAmount: ver?.discount_amount ?? 0,
    otherCharges: ver?.other_charges ?? 0,
    notes: [`Converted from Quote ${quote.quote_number}`, ...commercial].join(' · '),
    systemPreserveAcceptedQuotePrices: true,
    lines,
  });
  const invoice = (result as any)?.invoice ?? result;
  const invoiceId = invoice?.id != null ? Number(invoice.id) : null;

  await tx.query(
    `UPDATE quotes SET status = 'converted', invoice_id = $3, updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, quoteId, invoiceId]
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'quote.convert',
    tableName: 'quotes',
    recordId: quoteId,
    newValues: { status: 'converted', invoiceId },
  });

  return { quote: await getQuote(tx, companyId, quoteId), invoice };
}

/**
 * Atomically convert a quotation (mixed printed_product + stationery, or single-type)
 * into a confirmed Sales Order, Prepared Delivery Note (ready for dispatch/POD),
 * completed Printing Jobs, and final Invoice in one step — eliminating module switching.
 */
export async function convertAndCompleteQuote(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  id: number,
  input: Omit<CompleteAndInvoiceSalesOrderInput, 'completeDelivery'> = {}
) {
  const quoteId = toId(id, 'quote id');
  let quote = await loadQuote(tx, companyId, quoteId, true);

  if (quote.status === 'converted') {
    throw new AccountingError(
      409,
      `Quote ${quote.quote_number} has already been converted to an invoice`,
      'QUOTE_CONVERTED'
    );
  }
  if (!['sent', 'accepted', 'converted_to_sales_order'].includes(quote.status)) {
    throw new AccountingError(
      409,
      `Only a sent or accepted quotation can be converted and completed (current: '${quote.status}')`,
      'QUOTE_NOT_ACCEPTED'
    );
  }

  if (quote.status === 'sent') {
    await tx.query(
      `UPDATE quotes
          SET status = 'accepted',
              decided_at = COALESCE(decided_at, NOW()),
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, quoteId]
    );
    await writeAuditLog(tx, {
      companyId,
      actorUserId: actor.userId,
      actorUsername: actor.username,
      action: 'quote.approve',
      tableName: 'quotes',
      recordId: quoteId,
      oldValues: { status: 'sent' },
      newValues: { status: 'accepted', note: 'Auto-accepted on Convert & Complete Sale' },
    });
    quote = await loadQuote(tx, companyId, quoteId, true);
  }

  let salesOrderId: number;
  if (quote.status === 'converted_to_sales_order' && quote.sales_order_id != null) {
    salesOrderId = Number(quote.sales_order_id);
  } else {
    const soRes = await convertEstimateToSalesOrder(tx, companyId, actor, quoteId, {
      idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:so` : null,
    });
    salesOrderId = Number((soRes as any)?.salesOrder?.id);
    if (!Number.isInteger(salesOrderId) || salesOrderId <= 0) {
      throw new AccountingError(500, 'Failed to create sales order from quotation', 'SO_CREATE_FAILED');
    }
  }

  const completion = await completeAndInvoiceSalesOrder(tx, companyId, actor, salesOrderId, {
    ...input,
    completeDelivery: false,
    idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:complete` : undefined,
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'quote.convert_and_complete',
    tableName: 'quotes',
    recordId: quoteId,
    newValues: {
      salesOrderId,
      salesOrderNumber: completion.salesOrder?.salesOrderNumber ?? null,
      invoiceId: completion.invoice?.id ?? null,
      deliveryNoteId: completion.deliveryNote?.id ?? null,
    },
  });

  return {
    quote: await getQuote(tx, companyId, quoteId),
    salesOrder: completion.salesOrder,
    deliveryNote: completion.deliveryNote,
    invoice: completion.invoice,
    wastage: completion.wastage,
    printingJobIds: completion.printingJobIds,
  };
}

export async function deleteQuote(tx: Transaction, companyId: number, actor: ActorContext, id: number) {
  const quoteId = toId(id, 'quote id');
  const quote = await loadQuote(tx, companyId, quoteId, true);
  if (['accepted', 'converted', 'converted_to_sales_order'].includes(quote.status)) {
    throw new AccountingError(409, `Cannot delete a ${quote.status} quote`, 'QUOTE_DELETE_BLOCKED');
  }
  await writeAuditLog(tx, { companyId, actorUserId: actor.userId, actorUsername: actor.username, action: 'QUOTE_DELETED', tableName: 'quotes', recordId: quoteId, oldValues: { quoteNumber: quote.quote_number, status: quote.status } });
  await tx.query(`DELETE FROM quotes WHERE company_id = $1 AND id = $2`, [companyId, quoteId]);
  return { deleted: true, id: quoteId };
}

/** Re-send a quote that is already in `sent` state; records an audit event. */
export async function resendQuote(tx: Transaction, companyId: number, actor: ActorContext, id: number) {
  const quoteId = toId(id, 'quote id');
  const quote = await loadQuote(tx, companyId, quoteId, true);
  if (quote.status !== 'sent') {
    throw new AccountingError(
      409,
      `Only a sent quote can be resent (current status: '${quote.status}')`,
      'QUOTE_NOT_SENT'
    );
  }
  await tx.query(`UPDATE quotes SET updated_at = NOW() WHERE company_id = $1 AND id = $2`, [companyId, quoteId]);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'quote.resend',
    tableName: 'quotes',
    recordId: quoteId,
    newValues: { status: 'sent', quoteNumber: quote.quote_number },
  });
  return getQuote(tx, companyId, quoteId);
}

/**
 * Renew an expired quote: back to `draft` with a fresh validity window so the
 * lazy auto-expiry sweep does not immediately re-close it. An explicit future
 * `validUntil` is honoured; otherwise validity extends at least 30 days.
 */
export async function renewQuote(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  id: number,
  validUntil?: string | null
) {
  const quoteId = toId(id, 'quote id');
  const quote = await loadQuote(tx, companyId, quoteId, true);
  if (quote.status !== 'expired') {
    throw new AccountingError(
      409,
      `Only an expired quote can be renewed (current status: '${quote.status}')`,
      'QUOTE_NOT_EXPIRED'
    );
  }
  const today = new Date().toISOString().slice(0, 10);
  let provided: string | null = null;
  if (validUntil) {
    provided = assertIsoDate(validUntil, 'validUntil');
    if (provided <= today) {
      throw new AccountingError(400, 'validUntil must be a future date', 'INVALID_VALID_UNTIL');
    }
  }
  await tx.query(
    `UPDATE quotes
        SET status = 'draft',
            valid_until = CASE WHEN $3::DATE IS NOT NULL THEN $3::DATE
                               ELSE GREATEST(valid_until, CURRENT_DATE + 30) END,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, quoteId, provided]
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'quote.renew',
    tableName: 'quotes',
    recordId: quoteId,
    oldValues: { status: 'expired', validUntil: quote.valid_until },
    newValues: { status: 'draft', validUntil: provided },
  });
  return getQuote(tx, companyId, quoteId);
}

/**
 * Duplicate any quotation into a fresh draft, copying the current version's
 * immutable snapshot (lines, totals, terms) and the customer link. The source
 * quote is untouched; the copy gets its own number from the same sequence.
 */
export async function duplicateQuote(tx: Transaction, companyId: number, actor: ActorContext, id: number) {
  const quoteId = toId(id, 'quote id');
  const quote = await loadQuote(tx, companyId, quoteId, true);
  const verRes = await tx.query<{
    lines: unknown;
    gross_subtotal: string;
    discount_type: string | null;
    discount_value: string | null;
    discount_amount: string;
    other_charges: string;
    subtotal: string;
    tax_rate: string;
    tax_amount: string;
    total: string;
    notes: string | null;
  }>(
    `SELECT lines,
            COALESCE(gross_subtotal, subtotal)::text AS gross_subtotal,
            discount_type, discount_value::text AS discount_value,
            COALESCE(discount_amount, 0)::text AS discount_amount,
            COALESCE(other_charges, 0)::text AS other_charges,
            subtotal::text AS subtotal, tax_rate::text AS tax_rate,
            tax_amount::text AS tax_amount, total::text AS total, notes
       FROM quote_versions
      WHERE company_id = $1 AND quote_id = $2 AND version_no = $3 LIMIT 1`,
    [companyId, quoteId, Number(quote.current_version)]
  );
  const v = verRes.rows[0];
  if (!v || !Array.isArray(v.lines) || v.lines.length === 0) {
    throw new AccountingError(409, 'Quote has no lines to duplicate', 'QUOTE_NO_LINES');
  }

  const quoteNumber = await nextQuoteNumber(tx, companyId);
  const today = new Date().toISOString().slice(0, 10);
  // Copy a still-valid expiry; otherwise leave open-ended (NULL never auto-expires).
  const validUntil = quote.valid_until && quote.valid_until > today ? quote.valid_until : null;

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO quotes (
       company_id, quote_number, customer_id, title, status, current_version,
       gross_subtotal, discount_type, discount_value, discount_amount, other_charges,
       total, tax_rate, valid_until, notes, total_cost,
       payment_terms, delivery_terms, internal_notes
     ) VALUES ($1, $2, $3, $4, 'draft', 1,
               $5::NUMERIC(19,4), $6, $7::NUMERIC(19,4), $8::NUMERIC(19,4), $9::NUMERIC(19,4),
               $10::NUMERIC(19,4), $11::NUMERIC(9,6), $12::DATE, $13,
               $14::NUMERIC(19,4), $15, $16, $17)
     RETURNING id`,
    [
      companyId,
      quoteNumber,
      quote.customer_id,
      `${quote.title} (Copy)`,
      v.gross_subtotal,
      v.discount_type,
      v.discount_value,
      v.discount_amount,
      v.other_charges,
      v.total,
      v.tax_rate,
      validUntil,
      v.notes,
      quote.total_cost,
      quote.payment_terms,
      quote.delivery_terms,
      quote.internal_notes,
    ]
  );
  const newId = Number(ins.rows[0].id);

  await tx.query(
    `INSERT INTO quote_versions (
       company_id, quote_id, version_no, lines,
       gross_subtotal, discount_type, discount_value, discount_amount, other_charges,
       subtotal, tax_rate, tax_amount, total, notes, created_by
     )
     VALUES ($1, $2, 1, $3::JSONB,
             $4::NUMERIC(19,4), $5, $6::NUMERIC(19,4), $7::NUMERIC(19,4), $8::NUMERIC(19,4),
             $9::NUMERIC(19,4), $10::NUMERIC(9,6), $11::NUMERIC(19,4), $12::NUMERIC(19,4), $13, $14)`,
    [
      companyId,
      newId,
      JSON.stringify(v.lines),
      v.gross_subtotal,
      v.discount_type,
      v.discount_value,
      v.discount_amount,
      v.other_charges,
      v.subtotal,
      v.tax_rate,
      v.tax_amount,
      v.total,
      v.notes,
      actor.userId,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'quote.duplicate',
    tableName: 'quotes',
    recordId: newId,
    newValues: { quoteNumber, sourceQuoteId: quoteId, sourceQuoteNumber: quote.quote_number },
  });

  return getQuote(tx, companyId, newId);
}

/**
 * Update the commercial-information block of a quotation (payment terms,
 * delivery terms, internal notes). Converted quotations are frozen: their
 * commercial details are already carried by the linked invoice/SO.
 */
export async function updateQuoteCommercial(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  id: number,
  patch: { paymentTerms?: string | null; deliveryTerms?: string | null; internalNotes?: string | null }
) {
  const quoteId = toId(id, 'quote id');
  const quote = await loadQuote(tx, companyId, quoteId, true);
  if (['converted', 'converted_to_sales_order'].includes(quote.status)) {
    throw new AccountingError(409, 'Converted quotations cannot be edited', 'QUOTE_EDIT_BLOCKED');
  }

  const trim = (v: string | null | undefined): string | null => {
    const s = String(v ?? '').trim();
    return s.length > 0 ? s : null;
  };
  const updates: string[] = [];
  const params: unknown[] = [companyId, quoteId];
  const oldValues: Record<string, unknown> = {};
  const newValues: Record<string, unknown> = {};

  const apply = (column: string, key: 'paymentTerms' | 'deliveryTerms' | 'internalNotes', next: string | null) => {
    const prev = (quote as any)[column] ?? null;
    if (next === prev) return;
    params.push(next);
    updates.push(`${column} = $${params.length}`);
    oldValues[key] = prev;
    newValues[key] = next;
  };

  if (patch.paymentTerms !== undefined) apply('payment_terms', 'paymentTerms', trim(patch.paymentTerms));
  if (patch.deliveryTerms !== undefined) apply('delivery_terms', 'deliveryTerms', trim(patch.deliveryTerms));
  if (patch.internalNotes !== undefined) apply('internal_notes', 'internalNotes', trim(patch.internalNotes));

  if (updates.length === 0) {
    return getQuote(tx, companyId, quoteId);
  }

  await tx.query(
    `UPDATE quotes SET ${updates.join(', ')}, updated_at = NOW() WHERE company_id = $1 AND id = $2`,
    params
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'quote.update_commercial',
    tableName: 'quotes',
    recordId: quoteId,
    oldValues,
    newValues,
  });
  return getQuote(tx, companyId, quoteId);
}
