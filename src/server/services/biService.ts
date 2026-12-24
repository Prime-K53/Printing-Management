import { Transaction } from '@electric-sql/pglite';
import { absBigInt, formatDecimal2, formatDecimal4, parseDecimal4, type RoundingMode } from '../../shared/decimal.ts';
import { parseDecimal6 } from './commercialHelpers.ts';
import { getFifoSubledgerValuation } from './fifoLotService.ts';

export interface SalesTrend {
  period: string;
  invoiceCount: number;
  revenue: string;
  cost: string;
  margin: string;
}

export interface KpiScorecard {
  totalInvoices: number;
  totalRevenue: string;
  totalCost: string;
  grossProfit: string;
  grossMargin: string;
  revenueTarget: string | null;
  revenueVariance: string | null;
  totalCustomers: number;
  totalInventoryItems: number;
  outstandingReceivables: string;
}

export interface InventoryTurnoverItem {
  name: string;
  sku: string;
  onHand: string;
  totalMovement: string;
}

export interface CashierPerformance {
  cashier: string;
  orderCount: number;
  totalSales: string;
}

function buildDateRangeFilter(
  col: string,
  startIdx: number,
  range?: { startDate?: string; endDate?: string }
): { clause: string; params: unknown[] } {
  const isoRe = /^\d{4}-\d{2}-\d{2}$/;
  const clauses: string[] = [];
  const params: unknown[] = [];
  let idx = startIdx;
  if (range?.startDate && isoRe.test(range.startDate)) {
    clauses.push(`${col} >= $${idx++}::DATE`);
    params.push(range.startDate);
  }
  if (range?.endDate && isoRe.test(range.endDate)) {
    clauses.push(`${col} <= $${idx++}::DATE`);
    params.push(range.endDate);
  }
  return { clause: clauses.length > 0 ? ` AND ${clauses.join(' AND ')}` : '', params };
}

export async function getSalesTrends(
  tx: Transaction,
  companyId: number,
  period: string,
  range?: { startDate?: string; endDate?: string }
): Promise<SalesTrend[]> {
  const truncMap: Record<string, string> = {
    daily: 'day', weekly: 'week', monthly: 'month', quarterly: 'quarter', yearly: 'year',
  };
  const trunc = truncMap[period] || 'month';
  const df = buildDateRangeFilter('invoice_date', 3, range);
  const res = await tx.query<any>(
    `SELECT DATE_TRUNC($2, invoice_date)::date AS period,
            COUNT(*)::text AS invoice_count,
            COALESCE(SUM(total), 0)::text AS revenue,
            COALESCE(SUM(total_cost), 0)::text AS cost,
            COALESCE(SUM(total - total_cost), 0)::text AS margin
     FROM invoices WHERE company_id = $1 AND status NOT IN ('voided', 'draft')${df.clause}
     GROUP BY 1 ORDER BY 1`,
    [companyId, trunc, ...df.params]
  );
  return res.rows.map((r: any) => ({ period: r.period, invoiceCount: Number(r.invoice_count), revenue: r.revenue, cost: r.cost, margin: r.margin }));
}

export async function getKpiScorecard(
  tx: Transaction,
  companyId: number,
  range?: { startDate?: string; endDate?: string }
): Promise<KpiScorecard> {
  const df = buildDateRangeFilter('invoice_date', 2, range);
  const [inv, cust, items, receivables, target] = await Promise.all([
    tx.query<any>(`SELECT COUNT(*)::text AS cnt, COALESCE(SUM(total), 0)::text AS total, COALESCE(SUM(total_cost), 0)::text AS cost FROM invoices WHERE company_id = $1 AND status NOT IN ('voided', 'draft')${df.clause}`, [companyId, ...df.params]),
    tx.query<any>(`SELECT COUNT(*)::text AS cnt FROM customers WHERE company_id = $1 AND is_active = TRUE`, [companyId]),
    tx.query<any>(`SELECT COUNT(*)::text AS cnt FROM inventory_items WHERE company_id = $1 AND is_active = TRUE`, [companyId]),
    tx.query<any>(`SELECT COALESCE(SUM(balance_due), 0)::text AS total FROM invoices WHERE company_id = $1 AND balance_due > 0 AND status NOT IN ('voided', 'draft', 'cancelled', 'written_off')${df.clause}`, [companyId, ...df.params]),
    tx.query<any>(`SELECT target_value::text AS target FROM bi_kpi_targets WHERE company_id = $1 AND kpi_key = 'revenue' ORDER BY effective_from DESC LIMIT 1`, [companyId]),
  ]);
  const revenue = Number(inv.rows[0].total);
  const cost = Number(inv.rows[0].cost);
  const grossProfit = revenue - cost;
  const grossMargin = revenue > 0 ? (grossProfit / revenue) * 100 : 0;
  return {
    totalInvoices: Number(inv.rows[0].cnt),
    totalRevenue: inv.rows[0].total,
    totalCost: inv.rows[0].cost,
    grossProfit: grossProfit.toFixed(2),
    grossMargin: grossMargin.toFixed(2),
    revenueTarget: target.rows[0]?.target ?? null,
    revenueVariance:
      target.rows[0]?.target != null
        ? (revenue - Number(target.rows[0].target)).toFixed(2)
        : null,
    totalCustomers: Number(cust.rows[0].cnt),
    totalInventoryItems: Number(items.rows[0].cnt),
    outstandingReceivables: receivables.rows[0].total,
  };
}

export async function getInventoryTurnover(tx: Transaction, companyId: number): Promise<InventoryTurnoverItem[]> {
  const res = await tx.query<any>(
    `SELECT ii.name, ii.sku, ii.on_hand::text,
            COALESCE(SUM(im.quantity_delta), 0)::text AS total_movement
     FROM inventory_items ii
     LEFT JOIN inventory_movements im ON im.company_id = ii.company_id AND im.item_id = ii.id
     WHERE ii.company_id = $1 AND ii.is_active = TRUE
     GROUP BY ii.id, ii.name, ii.sku, ii.on_hand ORDER BY ii.name`,
    [companyId]
  );
  return res.rows.map((r: any) => ({ name: r.name, sku: r.sku, onHand: r.on_hand, totalMovement: r.total_movement }));
}

export async function getPosCashierPerformance(tx: Transaction, companyId: number): Promise<CashierPerformance[]> {
  const res = await tx.query<any>(
    `SELECT u.username, COUNT(po.id)::text AS order_count, COALESCE(SUM(po.total), 0)::text AS total_sales
     FROM pos_orders po JOIN users u ON u.id = po.created_by
     WHERE po.company_id = $1 AND po.status = 'completed'
     GROUP BY u.username ORDER BY total_sales DESC`,
    [companyId]
  );
  return res.rows.map((r: any) => ({ cashier: r.username, orderCount: Number(r.order_count), totalSales: r.total_sales }));
}
// ─── GL reconciliation ─────────────────────────────────────────────────

export interface BiReconciliationCheck {
  name: string;
  ok: boolean;
  gated: boolean;
  invoice: string;
  gl: string;
  difference: string;
}

export interface BiReconciliation {
  balanced: boolean;
  invoiceRevenue: string;
  glRevenue: string;
  invoiceReceivables: string;
  glReceivables: string;
  unappliedCreditMemos?: string;
  netReceivablesSubledger?: string;
  checks: BiReconciliationCheck[];
}

/**
 * Reconcile BI totals against authoritative GL balances using exact BigInt SCALE4.
 *
 * - Revenue check compares posted non-void/non-draft invoices against posted
 *   invoice-sourced GL 4xxx movements (including reversals).
 * - Receivables check compares open invoice balances minus unapplied open credit
 *   memos against ALL posted GL AR control account movements
 *   (detail_type 'accounts_receivable' or account_type 'AccountsReceivable',
 *   standard code '1100' — NEVER Inventory Asset code '1200'), capturing
 *   invoices, payments, credit memos, customer advance allocations, and
 *   reversals without double-counting.
 */
export async function getBiReconciliation(
  tx: Transaction,
  companyId: number
): Promise<BiReconciliation> {
  const [companyRes, inv, rev, cm, ar] = await Promise.all([
    tx.query<{ rounding_mode: string }>(
      `SELECT rounding_mode FROM companies WHERE id = $1 LIMIT 1`,
      [companyId]
    ),
    tx.query<{ revenue: string; ar: string }>(
      `SELECT COALESCE(SUM(total), 0)::text AS revenue,
              COALESCE(SUM(CASE WHEN status NOT IN ('cancelled', 'written_off') THEN balance_due ELSE 0 END), 0)::text AS ar
         FROM invoices
        WHERE company_id = $1 AND status NOT IN ('voided', 'draft')`,
      [companyId]
    ),
    tx.query<{ total: string }>(
      `SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::text AS total
         FROM journal_lines jl
         JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
         JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
        WHERE jl.company_id = $1
          AND jt.is_posted = TRUE
          AND jt.status IN ('posted', 'voided')
          AND a.code LIKE '4%'
          AND (
            jt.source_type = 'invoice'
            OR (jt.source_type = 'reversal' AND EXISTS (
              SELECT 1 FROM journal_transactions orig
               WHERE orig.company_id = jt.company_id
                 AND orig.id = jt.reverses_transaction_id
                 AND orig.source_type = 'invoice'
            ))
          )`,
      [companyId]
    ),
    tx.query<{ total: string }>(
      `SELECT COALESCE(SUM(remaining_credit), 0)::text AS total
         FROM credit_memos
        WHERE company_id = $1 AND status = 'open'`,
      [companyId]
    ),
    tx.query<{ total: string }>(
      `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::text AS total
         FROM journal_lines jl
         JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
         JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
        WHERE jl.company_id = $1
          AND jt.is_posted = TRUE
          AND jt.status IN ('posted', 'voided')
          AND (a.detail_type = 'accounts_receivable' OR a.account_type = 'AccountsReceivable')`,
      [companyId]
    ),
  ]);

  const roundingMode: RoundingMode =
    companyRes.rows[0]?.rounding_mode === 'HALF_EVEN' ? 'HALF_EVEN' : 'HALF_UP';

  const invoiceRevenue4 = parseDecimal4(inv.rows[0]?.revenue ?? '0');
  const glRevenue4 = parseDecimal4(rev.rows[0]?.total ?? '0');
  const revenueDiff4 = invoiceRevenue4 - glRevenue4;

  const invoiceReceivables4 = parseDecimal4(inv.rows[0]?.ar ?? '0');
  const unappliedCredits4 = parseDecimal4(cm.rows[0]?.total ?? '0');
  const netSubledgerAr4 = invoiceReceivables4 - unappliedCredits4;
  const glReceivables4 = parseDecimal4(ar.rows[0]?.total ?? '0');
  const arDiff4 = netSubledgerAr4 - glReceivables4;

  const fmt = (v: bigint) => formatDecimal2(v, roundingMode);

  const checks: BiReconciliationCheck[] = [
    {
      name: 'revenue_invoices_equal_gl',
      ok: absBigInt(revenueDiff4) === 0n,
      gated: true,
      invoice: fmt(invoiceRevenue4),
      gl: fmt(glRevenue4),
      difference: fmt(revenueDiff4),
    },
    {
      name: 'receivables_informational',
      ok: absBigInt(arDiff4) === 0n,
      gated: false,
      invoice: fmt(netSubledgerAr4),
      gl: fmt(glReceivables4),
      difference: fmt(arDiff4),
    },
  ];

  return {
    balanced: checks.filter(c => c.gated).every(c => c.ok),
    invoiceRevenue: fmt(invoiceRevenue4),
    glRevenue: fmt(glRevenue4),
    invoiceReceivables: fmt(invoiceReceivables4),
    glReceivables: fmt(glReceivables4),
    unappliedCreditMemos: fmt(unappliedCredits4),
    netReceivablesSubledger: fmt(netSubledgerAr4),
    checks,
  };
}

// ─── AR ageing ──────────────────────────────────────────────────────────

export interface ArAgeingBucket {
  bucket: 'current' | '1-30' | '31-60' | '61-90' | '90+';
  count: number;
  amount: string;
}

export async function getArAgeing(
  tx: Transaction,
  companyId: number,
  options?: { allowedBranchIds?: number[] | null; branchId?: number | null }
): Promise<ArAgeingBucket[]> {
  const params: unknown[] = [companyId];
  let branchClause = '';
  const allowed = options?.allowedBranchIds;
  if (options?.branchId && Number.isInteger(options.branchId) && options.branchId > 0) {
    params.push(options.branchId);
    branchClause = ` AND branch_id = $${params.length}`;
  } else if (Array.isArray(allowed)) {
    if (allowed.length === 0) {
      return (['current', '1-30', '31-60', '61-90', '90+'] as const).map(bucket => ({
        bucket,
        count: 0,
        amount: '0',
      }));
    }
    params.push(allowed);
    branchClause = ` AND branch_id = ANY($${params.length}::bigint[])`;
  }

  const res = await tx.query<{ bucket: string; count: string; amount: string }>(
    `SELECT
       CASE
         WHEN COALESCE(due_date, invoice_date) >= CURRENT_DATE THEN 'current'
         WHEN COALESCE(due_date, invoice_date) >= CURRENT_DATE - 30 THEN '1-30'
         WHEN COALESCE(due_date, invoice_date) >= CURRENT_DATE - 60 THEN '31-60'
         WHEN COALESCE(due_date, invoice_date) >= CURRENT_DATE - 90 THEN '61-90'
         ELSE '90+'
       END AS bucket,
       COUNT(*)::text AS count,
       COALESCE(SUM(balance_due), 0)::text AS amount
     FROM invoices
    WHERE company_id = $1
      AND balance_due > 0
      AND status NOT IN ('voided', 'draft', 'cancelled', 'written_off')${branchClause}
    GROUP BY 1`,
    params
  );
  const order: ArAgeingBucket['bucket'][] = ['current', '1-30', '31-60', '61-90', '90+'];
  const byBucket = new Map(res.rows.map(r => [r.bucket, r]));
  return order.map(bucket => {
    const row = byBucket.get(bucket);
    return {
      bucket,
      count: Number(row?.count ?? 0),
      amount: row?.amount ?? '0',
    };
  });
}

// ─── KPI targets & drill-down ───────────────────────────────────────────

export interface KpiTarget {
  id: number;
  kpiKey: string;
  targetValue: string;
  period: string;
  effectiveFrom: string;
}

export async function listKpiTargets(tx: Transaction, companyId: number): Promise<KpiTarget[]> {
  const res = await tx.query<any>(
    `SELECT id, kpi_key, target_value::text AS target_value, period, effective_from::text AS effective_from
       FROM bi_kpi_targets WHERE company_id = $1 ORDER BY kpi_key, effective_from DESC`,
    [companyId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    kpiKey: r.kpi_key,
    targetValue: r.target_value,
    period: r.period,
    effectiveFrom: String(r.effective_from).slice(0, 10),
  }));
}

export async function upsertKpiTarget(
  tx: Transaction,
  companyId: number,
  input: { kpiKey: string; targetValue: number; period?: string; effectiveFrom?: string }
): Promise<KpiTarget> {
  const period = input.period || 'monthly';
  const effectiveFrom = input.effectiveFrom || new Date().toISOString().slice(0, 10);
  const res = await tx.query<any>(
    `INSERT INTO bi_kpi_targets (company_id, kpi_key, target_value, period, effective_from)
     VALUES ($1, $2, $3, $4, $5::date)
     ON CONFLICT (company_id, kpi_key, period, effective_from)
     DO UPDATE SET target_value = EXCLUDED.target_value
     RETURNING id, kpi_key, target_value::text AS target_value, period, effective_from::text AS effective_from`,
    [companyId, input.kpiKey, input.targetValue, period, effectiveFrom]
  );
  const r = res.rows[0];
  return {
    id: Number(r.id),
    kpiKey: r.kpi_key,
    targetValue: r.target_value,
    period: r.period,
    effectiveFrom: String(r.effective_from).slice(0, 10),
  };
}

export async function getRevenueDrilldown(
  tx: Transaction,
  companyId: number,
  limit = 50,
  range?: { startDate?: string; endDate?: string }
): Promise<Array<{ id: number; number: string; customer: string; date: string; total: string; status: string }>> {
  const df = buildDateRangeFilter('i.invoice_date', 3, range);
  const res = await tx.query<any>(
    `SELECT i.id, i.invoice_number, COALESCE(c.company_name, c.name, '') AS customer_name,
            i.invoice_date::text AS invoice_date, i.total::text, i.status
       FROM invoices i
       LEFT JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
      WHERE i.company_id = $1 AND i.status NOT IN ('voided', 'draft')${df.clause}
      ORDER BY i.invoice_date DESC, i.id DESC
      LIMIT $2`,
    [companyId, limit, ...df.params]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    number: r.invoice_number,
    customer: r.customer_name,
    date: String(r.invoice_date).slice(0, 10),
    total: r.total,
    status: r.status,
  }));
}

// ─── Sales split (settled vs outstanding) ──────────────────────────────

export interface SalesSplit {
  settled: string;
  outstanding: string;
  total: string;
}

export async function getSalesSplit(
  tx: Transaction,
  companyId: number,
  range?: { startDate?: string; endDate?: string }
): Promise<SalesSplit> {
  const df = buildDateRangeFilter('invoice_date', 2, range);
  const res = await tx.query<{ settled: string; outstanding: string; total: string }>(
    `SELECT COALESCE(SUM(total) FILTER (WHERE balance_due = 0), 0)::text AS settled,
            COALESCE(SUM(balance_due), 0)::text AS outstanding,
            COALESCE(SUM(total), 0)::text AS total
       FROM invoices
      WHERE company_id = $1 AND status NOT IN ('voided', 'draft')${df.clause}`,
    [companyId, ...df.params]
  );
  const r = res.rows[0];
  return { settled: r.settled, outstanding: r.outstanding, total: r.total };
}

// ─── Grouped sales trends (by product / category / customer) ──────────────

export interface GroupedSalesTrend {
  groupKey: string;
  groupLabel: string;
  invoiceCount: number;
  revenue: string;
  cost: string;
  margin: string;
}

export async function getSalesTrendsGrouped(
  tx: Transaction,
  companyId: number,
  groupBy: 'product' | 'category' | 'customer',
  period = 'monthly'
): Promise<GroupedSalesTrend[]> {
  const truncMap: Record<string, string> = {
    daily: 'day', weekly: 'week', monthly: 'month', quarterly: 'quarter', yearly: 'year',
  };
  const trunc = truncMap[period] || 'month';

  let sql: string;
  let params: any[];
  if (groupBy === 'product') {
    sql = `SELECT
             ii.id AS group_key,
             COALESCE(ii.name, ii.sku, 'Unknown') AS group_label,
             COUNT(DISTINCT i.id)::text AS invoice_count,
             COALESCE(SUM(il.amount), 0)::text AS revenue,
             COALESCE(SUM(COALESCE(il.total_cost, il.quantity * COALESCE(NULLIF(il.unit_cost, 0), NULLIF(ii.avg_cost, 0), ii.unit_cost, 0))), 0)::text AS cost,
             COALESCE(SUM(il.amount - COALESCE(il.total_cost, il.quantity * COALESCE(NULLIF(il.unit_cost, 0), NULLIF(ii.avg_cost, 0), ii.unit_cost, 0))), 0)::text AS margin
           FROM invoice_lines il
           JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
           JOIN inventory_items ii ON ii.company_id = il.company_id AND ii.id = il.item_id
           WHERE il.company_id = $1 AND i.status NOT IN ('voided','draft')
             AND i.invoice_date >= DATE_TRUNC($2, CURRENT_DATE - INTERVAL '12 months')
           GROUP BY ii.id, ii.name, ii.sku
           ORDER BY revenue DESC`;
    params = [companyId, trunc];
  } else if (groupBy === 'category') {
    sql = `SELECT
             COALESCE(c.id::text, 'uncategorised') AS group_key,
             COALESCE(c.name, 'Uncategorised') AS group_label,
             COUNT(DISTINCT i.id)::text AS invoice_count,
             COALESCE(SUM(il.amount), 0)::text AS revenue,
             COALESCE(SUM(COALESCE(il.total_cost, il.quantity * COALESCE(NULLIF(il.unit_cost, 0), NULLIF(ii.avg_cost, 0), ii.unit_cost, 0))), 0)::text AS cost,
             COALESCE(SUM(il.amount - COALESCE(il.total_cost, il.quantity * COALESCE(NULLIF(il.unit_cost, 0), NULLIF(ii.avg_cost, 0), ii.unit_cost, 0))), 0)::text AS margin
           FROM invoice_lines il
           JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
           JOIN inventory_items ii ON ii.company_id = il.company_id AND ii.id = il.item_id
           LEFT JOIN categories c ON c.company_id = ii.company_id AND c.id = ii.category_id
           WHERE il.company_id = $1 AND i.status NOT IN ('voided','draft')
             AND i.invoice_date >= DATE_TRUNC($2, CURRENT_DATE - INTERVAL '12 months')
           GROUP BY c.id, c.name
           ORDER BY revenue DESC`;
    params = [companyId, trunc];
  } else {
    sql = `SELECT
             c.id::text AS group_key,
             c.company_name AS group_label,
             COUNT(DISTINCT i.id)::text AS invoice_count,
             COALESCE(SUM(i.total), 0)::text AS revenue,
             COALESCE(SUM(i.total_cost), 0)::text AS cost,
             COALESCE(SUM(i.total - i.total_cost), 0)::text AS margin
           FROM invoices i
           JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
           WHERE i.company_id = $1 AND i.status NOT IN ('voided','draft')
             AND i.invoice_date >= DATE_TRUNC($2, CURRENT_DATE - INTERVAL '12 months')
           GROUP BY c.id, c.company_name
           ORDER BY revenue DESC`;
    params = [companyId, trunc];
  }

  const res = await tx.query<any>(sql, params);
  return res.rows.map((r: any) => ({
    groupKey: String(r.group_key),
    groupLabel: String(r.group_label),
    invoiceCount: Number(r.invoice_count),
    revenue: r.revenue,
    cost: r.cost,
    margin: r.margin,
  }));
}

// ─── Stock valuation ──────────────────────────────────────────────────────

export interface StockValuationItem {
  itemId: number;
  sku: string;
  name: string;
  itemType: string;
  onHand: string;
  unitCost: string;
  totalValue: string;
}

export async function getStockValuation(tx: Transaction, companyId: number): Promise<StockValuationItem[]> {
  const res = await tx.query<any>(
    `SELECT ii.id, ii.sku, ii.name, ii.item_type,
            ii.on_hand::text AS on_hand,
            COALESCE(
              (SELECT SUM(
                 b.quantity_per_unit *
                 CASE
                   WHEN NULLIF(rm.avg_cost, 0) IS NOT NULL THEN rm.avg_cost
                   WHEN NULLIF(rm.purchase_unit_cost, 0) IS NOT NULL AND COALESCE(rm.conversion_factor, 1) > 0
                     THEN rm.purchase_unit_cost / COALESCE(rm.conversion_factor, 1)
                   ELSE COALESCE(rm.unit_cost, 0)
                 END
               )
               FROM item_bom_components b
               JOIN inventory_items rm ON rm.company_id = b.company_id AND rm.id = b.raw_material_item_id
               WHERE b.company_id = ii.company_id AND b.parent_item_id = ii.id AND b.parent_variant_id IS NULL),
              NULLIF(ii.avg_cost, 0),
              CASE
                WHEN ii.item_type IN ('raw_material', 'stationery') AND NULLIF(ii.purchase_unit_cost, 0) IS NOT NULL AND COALESCE(ii.conversion_factor, 1) > 0
                  THEN ii.purchase_unit_cost / COALESCE(ii.conversion_factor, 1)
                ELSE COALESCE(ii.unit_cost, 0)
              END
            )::NUMERIC(19,4)::text AS unit_cost,
            CASE
              WHEN ii.item_type IN ('raw_material', 'stationery')
                THEN (ii.on_hand * COALESCE(
                  NULLIF(ii.avg_cost, 0),
                  CASE
                    WHEN ii.item_type IN ('raw_material', 'stationery') AND NULLIF(ii.purchase_unit_cost, 0) IS NOT NULL AND COALESCE(ii.conversion_factor, 1) > 0
                      THEN ii.purchase_unit_cost / COALESCE(ii.conversion_factor, 1)
                    ELSE COALESCE(ii.unit_cost, 0)
                  END
                ))::NUMERIC(19,4)::text
              ELSE '0.0000'
            END AS total_value
       FROM inventory_items ii
      WHERE ii.company_id = $1 AND ii.is_active = TRUE
      ORDER BY ii.name`,
    [companyId]
  );
  // Canonical valuation is FIFO (same subledger as /reports/inventory-valuation);
  // the SQL avg/BOM cost above is only the fallback for items without lots.
  const fifo = await getFifoSubledgerValuation(tx, companyId);
  const fifoByItem = new Map(fifo.items.map(it => [it.itemId, it]));
  return res.rows.map((r: any) => {
    const itemId = Number(r.id);
    const fifoItem = fifoByItem.get(itemId);
    const fifoValue4 = fifoItem ? parseDecimal4(fifoItem.fifoTotalValue) : 0n;
    if (fifoItem && fifoValue4 !== 0n) {
      return {
        itemId,
        sku: r.sku,
        name: r.name,
        itemType: r.item_type,
        onHand: r.on_hand,
        unitCost: fifoItem.fifoWeightedAvgUnitCostBase,
        totalValue: fifoItem.fifoTotalValue,
      };
    }
    // Printed products previously valued at 0: value at the SQL-derived
    // unit cost (BOM roll-up / avg cost) when no FIFO lots exist.
    const totalValue =
      r.item_type === 'printed_product'
        ? formatDecimal4((parseDecimal6(r.on_hand) * parseDecimal6(r.unit_cost) + 50000000n) / 100000000n)
        : r.total_value;
    return {
      itemId,
      sku: r.sku,
      name: r.name,
      itemType: r.item_type,
      onHand: r.on_hand,
      unitCost: r.unit_cost,
      totalValue,
    };
  });
}

// ─── Printing job efficiency ──────────────────────────────────────────────

export interface PrintingJobEfficiency {
  jobId: number;
  jobNumber: string;
  status: string;
  totalCost: string;
  totalRevenue: string;
  margin: string;
  marginPct: string;
}

export async function getPrintingJobEfficiency(
  tx: Transaction,
  companyId: number
): Promise<PrintingJobEfficiency[]> {
  // Same basis as the Printing Job Profitability report: invoiced revenue
  // (fallback quoted price) less actual material/waste/labour/machine cost
  // (fallback booked total_cost).
  const res = await tx.query<any>(
    `WITH base AS (
       SELECT pj.id, pj.job_number, pj.status,
              COALESCE(inv.total, pj.manual_selling_price, 0) AS total_revenue,
              CASE WHEN (COALESCE(pj.actual_material_cost, 0) + COALESCE(pj.actual_waste_cost, 0)
                         + COALESCE(pj.actual_labour_cost, 0) + COALESCE(pj.actual_machine_cost, 0)) > 0
                   THEN (COALESCE(pj.actual_material_cost, 0) + COALESCE(pj.actual_waste_cost, 0)
                         + COALESCE(pj.actual_labour_cost, 0) + COALESCE(pj.actual_machine_cost, 0))
                   ELSE COALESCE(pj.total_cost, 0) END AS total_cost
         FROM printing_jobs pj
         LEFT JOIN invoices inv
           ON inv.company_id = pj.company_id AND inv.id = pj.invoice_id
        WHERE pj.company_id = $1
     )
     SELECT id, job_number, status,
            total_cost::NUMERIC(19,4)::text AS total_cost,
            total_revenue::NUMERIC(19,4)::text AS total_revenue,
            (total_revenue - total_cost)::NUMERIC(19,4)::text AS margin,
            CASE WHEN total_revenue > 0
                 THEN ((total_revenue - total_cost) / total_revenue * 100)::text
                 ELSE '0' END AS margin_pct
       FROM base
      ORDER BY id DESC
      LIMIT 200`,
    [companyId]
  );
  return res.rows.map((r: any) => ({
    jobId: Number(r.id),
    jobNumber: r.job_number,
    status: r.status,
    totalCost: r.total_cost,
    totalRevenue: r.total_revenue,
    margin: r.margin,
    marginPct: r.margin_pct,
  }));
}

// ─── Payroll cost analysis ────────────────────────────────────────────────

export interface PayrollCostSummary {
  totalGross: string;
  totalPAYE: string;
  totalPensionEmployee: string;
  totalPensionEmployer: string;
  totalOtherDeductions: string;
  totalNet: string;
  headcount: number;
}

export async function getPayrollCostAnalysis(
  tx: Transaction,
  companyId: number
): Promise<PayrollCostSummary> {
  const res = await tx.query<any>(
    `SELECT
       COALESCE(SUM(gross_pay), 0)::text AS total_gross,
       COALESCE(SUM(paye), 0)::text AS total_paye,
       COALESCE(SUM(pension_employee), 0)::text AS total_pension_emp,
       COALESCE(SUM(pension_employer), 0)::text AS total_pension_er,
       COALESCE(SUM(other_deductions), 0)::text AS total_other_ded,
       COALESCE(SUM(net_pay), 0)::text AS total_net,
       COUNT(DISTINCT employee_id)::int AS headcount
     FROM pay_stubs WHERE company_id = $1`,
    [companyId]
  );
  const r = res.rows[0];
  return {
    totalGross: r.total_gross,
    totalPAYE: r.total_paye,
    totalPensionEmployee: r.total_pension_emp,
    totalPensionEmployer: r.total_pension_er,
    totalOtherDeductions: r.total_other_ded,
    totalNet: r.total_net,
    headcount: Number(r.headcount),
  };
}

export * from './biForecastingService.ts';
export * from './biManagementService.ts';


