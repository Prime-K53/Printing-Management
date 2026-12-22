import type { Transaction } from '@electric-sql/pglite';
import { AccountingError } from './accountingEngine.ts';
import {
  aggregateSalesTotals,
  aggregateTenders,
  buildReportNumber,
  classifyMovementTotals,
  computeCashDrawerReconciliation,
  isIsoDate,
  round2,
  type PosReportCashDrawer,
  type PosReportSalesSummary,
  type PosReportTenderRow,
} from './posReportMath.ts';

export interface PosReportShiftRow {
  id: number;
  cashierId: number;
  cashierName: string;
  status: 'open' | 'closed';
  openedAt: string;
  closedAt: string | null;
  openingFloat: number;
  cashSales: number;
  cashIn: number;
  cashOut: number;
  cashRefunds: number;
  cashDeposits: number;
  expectedCash: number;
  actualCash: number | null;
  variance: number | null;
  varianceStatus: 'balanced' | 'over' | 'short' | 'open';
  transactionCount: number;
  totalSales: number;
}

export interface PosReportCashierRow {
  cashierId: number | null;
  cashierName: string;
  transactionCount: number;
  voidedCount: number;
  totalSales: number;
  totalDiscounts: number;
  netSales: number;
  averageBasketSize: number;
}

export interface PosReportTopItemRow {
  description: string;
  quantity: number;
  revenue: number;
}

export interface PosReportDailyRow {
  date: string;
  completedCount: number;
  voidedCount: number;
  grossSales: number;
  totalDiscounts: number;
  netSales: number;
  taxCollected: number;
  totalSales: number;
  refundedTotal: number;
  netRevenue: number;
}

export interface PosReportMovementRow {
  id: number;
  movementType: string;
  amount: number;
  reason: string | null;
  createdAt: string;
}

export interface PosXReport {
  reportType: 'X';
  reportNumber: string;
  generatedAt: string;
  companyName: string;
  currencyCode: string;
  shift: PosReportShiftRow | null;
  availableShifts: Array<{
    id: number;
    cashierName: string;
    status: 'open' | 'closed';
    openedAt: string;
    closedAt: string | null;
  }>;
  suspendedCount: number;
  summary: PosReportSalesSummary;
  tenders: PosReportTenderRow[];
  cashDrawer: PosReportCashDrawer;
  movements: PosReportMovementRow[];
  topItems: PosReportTopItemRow[];
}

export interface PosZReport {
  reportType: 'Z';
  reportNumber: string;
  generatedAt: string;
  companyName: string;
  currencyCode: string;
  reportDate: string;
  shiftId: number | null;
  isFullyClosed: boolean;
  openShiftCount: number;
  closedShiftCount: number;
  suspendedCount: number;
  summary: PosReportSalesSummary;
  tenders: PosReportTenderRow[];
  cashDrawer: PosReportCashDrawer;
  shifts: PosReportShiftRow[];
  cashiers: PosReportCashierRow[];
  topItems: PosReportTopItemRow[];
}

export interface PosYReport {
  reportType: 'Y';
  reportNumber: string;
  generatedAt: string;
  companyName: string;
  currencyCode: string;
  startDate: string;
  endDate: string;
  daysInRange: number;
  shiftCount: number;
  openShiftCount: number;
  summary: PosReportSalesSummary;
  tenders: PosReportTenderRow[];
  cashDrawer: PosReportCashDrawer;
  dailyBreakdown: PosReportDailyRow[];
  cashiers: PosReportCashierRow[];
  shifts: PosReportShiftRow[];
  topItems: PosReportTopItemRow[];
}

async function getCompanyMeta(tx: Transaction, companyId: number) {
  const res = await tx.query<{ name: string; base_currency: string }>(
    `SELECT name, COALESCE(base_currency, 'MWK') AS base_currency FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  return {
    companyName: res.rows[0]?.name || 'Company',
    currencyCode: res.rows[0]?.base_currency || 'MWK',
  };
}

function mapOrderRow(r: any) {
  return {
    id: Number(r.id),
    invoiceId: r.invoice_id != null ? Number(r.invoice_id) : null,
    shiftId: r.shift_id != null ? Number(r.shift_id) : null,
    orderDate: String(r.order_date || '').slice(0, 10),
    createdBy: r.created_by != null ? Number(r.created_by) : null,
    cashierName: r.cashier_name || 'System',
    grossSubtotal: Number(r.gross_subtotal || 0),
    promoDiscount: Number(r.promo_discount || 0),
    referralDiscount: Number(r.referral_discount || 0),
    totalDiscount: Number(r.total_discount || 0),
    netSubtotal: Number(r.net_subtotal || 0),
    taxAmount: Number(r.tax_amount || 0),
    total: Number(r.total || 0),
    refundedAmount: Number(r.refunded_amount || 0),
    status: String(r.status || 'completed'),
  };
}

async function loadTopItemsForInvoices(
  tx: Transaction,
  companyId: number,
  invoiceIds: number[]
): Promise<PosReportTopItemRow[]> {
  if (invoiceIds.length === 0) return [];
  const res = await tx.query<{ description: string; qty: string; revenue: string }>(
    `SELECT COALESCE(NULLIF(BTRIM(il.description), ''), 'Item') AS description,
            COALESCE(SUM(il.quantity), 0)::text AS qty,
            COALESCE(SUM(il.amount), 0)::text AS revenue
       FROM invoice_lines il
      WHERE il.company_id = $1 AND il.invoice_id = ANY($2::bigint[])
      GROUP BY COALESCE(NULLIF(BTRIM(il.description), ''), 'Item')
      ORDER BY SUM(il.amount) DESC, SUM(il.quantity) DESC
      LIMIT 15`,
    [companyId, invoiceIds]
  );
  return res.rows.map((r) => ({
    description: r.description,
    quantity: round2(Number(r.qty || 0)),
    revenue: round2(Number(r.revenue || 0)),
  }));
}

async function computeShiftRowDetails(
  tx: Transaction,
  companyId: number,
  shiftRaw: any
): Promise<PosReportShiftRow> {
  const shiftId = Number(shiftRaw.id);
  const [ordRes, cashRes, refRes, movRes] = await Promise.all([
    tx.query<{ cnt: string; total_sales: string }>(
      `SELECT COUNT(*) FILTER (WHERE status <> 'voided')::text AS cnt,
              COALESCE(SUM(total) FILTER (WHERE status <> 'voided'), 0)::text AS total_sales
         FROM pos_orders
        WHERE company_id = $1 AND shift_id = $2`,
      [companyId, shiftId]
    ),
    tx.query<{ amount: string }>(
      `SELECT COALESCE(SUM(t.amount), 0)::text AS amount
         FROM pos_order_tenders t
         JOIN pos_orders o ON o.company_id = t.company_id AND o.id = t.pos_order_id
        WHERE o.company_id = $1 AND o.shift_id = $2
          AND o.status <> 'voided'
          AND LOWER(t.tender_method) = 'cash'`,
      [companyId, shiftId]
    ),
    tx.query<{ amount: string }>(
      `SELECT COALESCE(SUM(amount), 0)::text AS amount
         FROM pos_refunds
        WHERE company_id = $1 AND shift_id = $2 AND status = 'completed'`,
      [companyId, shiftId]
    ),
    tx.query<{ movement_type: string; amount: string }>(
      `SELECT movement_type, amount::text AS amount
         FROM pos_cash_movements
        WHERE company_id = $1 AND shift_id = $2`,
      [companyId, shiftId]
    ),
  ]);

  const movTotals = classifyMovementTotals(
    movRes.rows.map((m) => ({ movementType: m.movement_type, amount: Number(m.amount || 0) }))
  );
  const openingFloat = Number(shiftRaw.opening_float || 0);
  const cashSales = Number(cashRes.rows[0]?.amount || 0);
  const cashRefunds = Number(refRes.rows[0]?.amount || 0);
  const actualCash =
    shiftRaw.status === 'closed' && shiftRaw.actual_cash != null ? Number(shiftRaw.actual_cash) : null;

  const drawer = computeCashDrawerReconciliation({
    openingFloat,
    cashSales,
    cashIn: movTotals.cashIn,
    cashRefunds,
    cashOut: movTotals.cashOut,
    cashDeposits: movTotals.cashDeposits,
    actualCash,
  });

  return {
    id: shiftId,
    cashierId: Number(shiftRaw.cashier_id),
    cashierName: shiftRaw.cashier_name || 'Cashier',
    status: shiftRaw.status === 'closed' ? 'closed' : 'open',
    openedAt: new Date(shiftRaw.opened_at).toISOString(),
    closedAt: shiftRaw.closed_at ? new Date(shiftRaw.closed_at).toISOString() : null,
    openingFloat: drawer.openingFloat,
    cashSales: drawer.cashSales,
    cashIn: drawer.cashIn,
    cashOut: drawer.cashOut,
    cashRefunds: drawer.cashRefunds,
    cashDeposits: drawer.cashDeposits,
    expectedCash: drawer.expectedCash,
    actualCash: drawer.actualCash,
    variance: drawer.variance,
    varianceStatus: drawer.varianceStatus,
    transactionCount: Number(ordRes.rows[0]?.cnt || 0),
    totalSales: round2(Number(ordRes.rows[0]?.total_sales || 0)),
  };
}

function aggregateCashiers(orders: ReturnType<typeof mapOrderRow>[]): PosReportCashierRow[] {
  const map = new Map<
    string,
    {
      cashierId: number | null;
      cashierName: string;
      transactionCount: number;
      voidedCount: number;
      totalSales: number;
      totalDiscounts: number;
      netSales: number;
    }
  >();
  for (const o of orders) {
    const key = `${o.createdBy ?? 'none'}:${o.cashierName}`;
    const prev = map.get(key) ?? {
      cashierId: o.createdBy,
      cashierName: o.cashierName,
      transactionCount: 0,
      voidedCount: 0,
      totalSales: 0,
      totalDiscounts: 0,
      netSales: 0,
    };
    if (o.status === 'voided') {
      prev.voidedCount += 1;
    } else {
      prev.transactionCount += 1;
      prev.totalSales += o.total;
      prev.totalDiscounts += o.totalDiscount;
      prev.netSales += o.netSubtotal;
    }
    map.set(key, prev);
  }
  return Array.from(map.values())
    .map((c) => ({
      ...c,
      totalSales: round2(c.totalSales),
      totalDiscounts: round2(c.totalDiscounts),
      netSales: round2(c.netSales),
      averageBasketSize: c.transactionCount > 0 ? round2(c.totalSales / c.transactionCount) : 0,
    }))
    .sort((a, b) => b.totalSales - a.totalSales || a.cashierName.localeCompare(b.cashierName));
}

function combineShiftDrawers(shifts: PosReportShiftRow[], fallbackCashSales: number, fallbackCashRefunds: number): PosReportCashDrawer {
  if (shifts.length === 0) {
    return computeCashDrawerReconciliation({
      openingFloat: 0,
      cashSales: fallbackCashSales,
      cashIn: 0,
      cashRefunds: fallbackCashRefunds,
      cashOut: 0,
      cashDeposits: 0,
      actualCash: null,
    });
  }
  const openingFloat = shifts.reduce((s, x) => s + x.openingFloat, 0);
  const cashSales = shifts.reduce((s, x) => s + x.cashSales, 0);
  const cashIn = shifts.reduce((s, x) => s + x.cashIn, 0);
  const cashRefunds = shifts.reduce((s, x) => s + x.cashRefunds, 0);
  const cashOut = shifts.reduce((s, x) => s + x.cashOut, 0);
  const cashDeposits = shifts.reduce((s, x) => s + x.cashDeposits, 0);
  const closedShifts = shifts.filter((x) => x.status === 'closed' && x.actualCash !== null);
  const allClosed = closedShifts.length === shifts.length;
  const actualCash = allClosed
    ? closedShifts.reduce((s, x) => s + (x.actualCash ?? 0), 0)
    : null;

  return computeCashDrawerReconciliation({
    openingFloat,
    cashSales,
    cashIn,
    cashRefunds,
    cashOut,
    cashDeposits,
    actualCash,
  });
}

async function resolveDefaultDates(tx: Transaction): Promise<{ today: string; thirtyDaysAgo: string }> {
  const res = await tx.query<{ today: string; d30: string }>(
    `SELECT CURRENT_DATE::text AS today, (CURRENT_DATE - INTERVAL '29 days')::date::text AS d30`
  );
  return {
    today: res.rows[0]?.today || new Date().toISOString().slice(0, 10),
    thirtyDaysAgo: res.rows[0]?.d30 || new Date(Date.now() - 29 * 86400_000).toISOString().slice(0, 10),
  };
}

/**
 * X Report — Live, read-only mid-shift reading (does NOT close the shift).
 */
export async function getPosXReport(
  tx: Transaction,
  companyId: number,
  opts: { userId: number; shiftId?: number }
): Promise<PosXReport> {
  const { companyName, currencyCode } = await getCompanyMeta(tx, companyId);

  const availRes = await tx.query<any>(
    `SELECT s.id, s.status, s.opened_at, s.closed_at,
            COALESCE(u.display_name, u.username, 'Cashier') AS cashier_name
       FROM pos_shifts s
       LEFT JOIN users u ON u.id = s.cashier_id
      WHERE s.company_id = $1
      ORDER BY CASE WHEN s.status = 'open' THEN 0 ELSE 1 END, s.opened_at DESC, s.id DESC
      LIMIT 30`,
    [companyId]
  );
  const availableShifts = availRes.rows.map((r: any) => ({
    id: Number(r.id),
    cashierName: r.cashier_name,
    status: (r.status === 'closed' ? 'closed' : 'open') as 'open' | 'closed',
    openedAt: new Date(r.opened_at).toISOString(),
    closedAt: r.closed_at ? new Date(r.closed_at).toISOString() : null,
  }));

  let targetShiftRaw: any = null;
  if (opts.shiftId && Number.isInteger(opts.shiftId) && opts.shiftId > 0) {
    const res = await tx.query<any>(
      `SELECT s.*, COALESCE(u.display_name, u.username, 'Cashier') AS cashier_name
         FROM pos_shifts s
         LEFT JOIN users u ON u.id = s.cashier_id
        WHERE s.company_id = $1 AND s.id = $2
        LIMIT 1`,
      [companyId, opts.shiftId]
    );
    if (res.rows.length === 0) {
      throw new AccountingError(404, 'POS shift not found', 'POS_SHIFT_NOT_FOUND');
    }
    targetShiftRaw = res.rows[0];
  } else {
    const openUserRes = await tx.query<any>(
      `SELECT s.*, COALESCE(u.display_name, u.username, 'Cashier') AS cashier_name
         FROM pos_shifts s
         LEFT JOIN users u ON u.id = s.cashier_id
        WHERE s.company_id = $1 AND s.status = 'open'
        ORDER BY CASE WHEN s.cashier_id = $2 THEN 0 ELSE 1 END, s.opened_at DESC, s.id DESC
        LIMIT 1`,
      [companyId, opts.userId]
    );
    targetShiftRaw = openUserRes.rows[0] ?? null;
  }

  if (!targetShiftRaw) {
    return {
      reportType: 'X',
      reportNumber: buildReportNumber('X', 'NO-SHIFT'),
      generatedAt: new Date().toISOString(),
      companyName,
      currencyCode,
      shift: null,
      availableShifts,
      suspendedCount: 0,
      summary: aggregateSalesTotals([], []),
      tenders: [],
      cashDrawer: computeCashDrawerReconciliation({
        openingFloat: 0,
        cashSales: 0,
        cashIn: 0,
        cashRefunds: 0,
        cashOut: 0,
        cashDeposits: 0,
        actualCash: null,
      }),
      movements: [],
      topItems: [],
    };
  }

  const shiftId = Number(targetShiftRaw.id);
  const [shiftRow, ordersRes, tendersRes, refundsRes, movementsRes, suspendedRes] = await Promise.all([
    computeShiftRowDetails(tx, companyId, targetShiftRaw),
    tx.query<any>(
      `SELECT o.id, o.invoice_id, o.shift_id, o.order_date::text AS order_date,
              o.created_by, COALESCE(u.display_name, u.username, 'System') AS cashier_name,
              o.gross_subtotal::text, o.promo_discount::text, o.referral_discount::text,
              o.total_discount::text, o.net_subtotal::text, o.tax_amount::text,
              o.total::text, COALESCE(o.refunded_amount, 0)::text AS refunded_amount, o.status
         FROM pos_orders o
         LEFT JOIN users u ON u.id = o.created_by
        WHERE o.company_id = $1 AND o.shift_id = $2
        ORDER BY o.id ASC`,
      [companyId, shiftId]
    ),
    tx.query<{ tender_method: string; amount: string }>(
      `SELECT t.tender_method, t.amount::text AS amount
         FROM pos_order_tenders t
         JOIN pos_orders o ON o.company_id = t.company_id AND o.id = t.pos_order_id
        WHERE o.company_id = $1 AND o.shift_id = $2 AND o.status <> 'voided'`,
      [companyId, shiftId]
    ),
    tx.query<{ amount: string; status: string }>(
      `SELECT amount::text AS amount, status
         FROM pos_refunds
        WHERE company_id = $1 AND shift_id = $2`,
      [companyId, shiftId]
    ),
    tx.query<any>(
      `SELECT id, movement_type, amount::text AS amount, reason, created_at
         FROM pos_cash_movements
        WHERE company_id = $1 AND shift_id = $2
        ORDER BY created_at DESC, id DESC`,
      [companyId, shiftId]
    ),
    tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
         FROM pos_suspended_sales
        WHERE company_id = $1 AND shift_id = $2 AND status = 'suspended'`,
      [companyId, shiftId]
    ),
  ]);

  const orders = ordersRes.rows.map(mapOrderRow);
  const activeInvoiceIds = orders
    .filter((o) => o.status !== 'voided' && o.invoiceId != null)
    .map((o) => o.invoiceId as number);
  const topItems = await loadTopItemsForInvoices(tx, companyId, activeInvoiceIds);

  return {
    reportType: 'X',
    reportNumber: buildReportNumber('X', `SH${shiftId}`),
    generatedAt: new Date().toISOString(),
    companyName,
    currencyCode,
    shift: shiftRow,
    availableShifts,
    suspendedCount: Number(suspendedRes.rows[0]?.cnt || 0),
    summary: aggregateSalesTotals(orders, refundsRes.rows.map((r) => ({ amount: Number(r.amount || 0), status: r.status }))),
    tenders: aggregateTenders(tendersRes.rows.map((t) => ({ tenderMethod: t.tender_method, amount: Number(t.amount || 0) }))),
    cashDrawer: {
      openingFloat: shiftRow.openingFloat,
      cashSales: shiftRow.cashSales,
      cashIn: shiftRow.cashIn,
      cashRefunds: shiftRow.cashRefunds,
      cashOut: shiftRow.cashOut,
      cashDeposits: shiftRow.cashDeposits,
      expectedCash: shiftRow.expectedCash,
      actualCash: shiftRow.actualCash,
      variance: shiftRow.variance,
      varianceStatus: shiftRow.varianceStatus,
    },
    movements: movementsRes.rows.map((m: any) => ({
      id: Number(m.id),
      movementType: m.movement_type,
      amount: round2(Number(m.amount || 0)),
      reason: m.reason || null,
      createdAt: new Date(m.created_at).toISOString(),
    })),
    topItems,
  };
}

/**
 * Z Report — End of Day summary (single business date, or specific shift).
 */
export async function getPosZReport(
  tx: Transaction,
  companyId: number,
  opts: { date?: string; shiftId?: number } = {}
): Promise<PosZReport> {
  const { companyName, currencyCode } = await getCompanyMeta(tx, companyId);
  const { today } = await resolveDefaultDates(tx);
  const reportDate = opts.date ? String(opts.date).trim() : today;
  if (!isIsoDate(reportDate)) {
    throw new AccountingError(400, 'Invalid report date; expected YYYY-MM-DD', 'INVALID_DATE');
  }

  const filterShiftId =
    opts.shiftId && Number.isInteger(opts.shiftId) && opts.shiftId > 0 ? opts.shiftId : null;

  let shiftRowsRaw: any[];
  let ordersRes: { rows: any[] };
  let tendersRes: { rows: any[] };
  let refundsRes: { rows: any[] };
  let suspendedRes: { rows: any[] };

  if (filterShiftId !== null) {
    const sRes = await tx.query<any>(
      `SELECT s.*, COALESCE(u.display_name, u.username, 'Cashier') AS cashier_name
         FROM pos_shifts s
         LEFT JOIN users u ON u.id = s.cashier_id
        WHERE s.company_id = $1 AND s.id = $2`,
      [companyId, filterShiftId]
    );
    if (sRes.rows.length === 0) {
      throw new AccountingError(404, 'POS shift not found', 'POS_SHIFT_NOT_FOUND');
    }
    shiftRowsRaw = sRes.rows;
    [ordersRes, tendersRes, refundsRes, suspendedRes] = await Promise.all([
      tx.query<any>(
        `SELECT o.id, o.invoice_id, o.shift_id, o.order_date::text AS order_date,
                o.created_by, COALESCE(u.display_name, u.username, 'System') AS cashier_name,
                o.gross_subtotal::text, o.promo_discount::text, o.referral_discount::text,
                o.total_discount::text, o.net_subtotal::text, o.tax_amount::text,
                o.total::text, COALESCE(o.refunded_amount, 0)::text AS refunded_amount, o.status
           FROM pos_orders o
           LEFT JOIN users u ON u.id = o.created_by
          WHERE o.company_id = $1 AND o.shift_id = $2
          ORDER BY o.id ASC`,
        [companyId, filterShiftId]
      ),
      tx.query<any>(
        `SELECT t.tender_method, t.amount::text AS amount
           FROM pos_order_tenders t
           JOIN pos_orders o ON o.company_id = t.company_id AND o.id = t.pos_order_id
          WHERE o.company_id = $1 AND o.shift_id = $2 AND o.status <> 'voided'`,
        [companyId, filterShiftId]
      ),
      tx.query<any>(
        `SELECT amount::text AS amount, status
           FROM pos_refunds
          WHERE company_id = $1 AND shift_id = $2`,
        [companyId, filterShiftId]
      ),
      tx.query<any>(
        `SELECT COUNT(*)::text AS cnt
           FROM pos_suspended_sales
          WHERE company_id = $1 AND shift_id = $2 AND status = 'suspended'`,
        [companyId, filterShiftId]
      ),
    ]);
  } else {
    const sRes = await tx.query<any>(
      `SELECT s.*, COALESCE(u.display_name, u.username, 'Cashier') AS cashier_name
         FROM pos_shifts s
         LEFT JOIN users u ON u.id = s.cashier_id
        WHERE s.company_id = $1
          AND (
            s.opened_at::date = $2::date
            OR (s.closed_at IS NOT NULL AND s.closed_at::date = $2::date)
          )
        ORDER BY s.opened_at ASC, s.id ASC`,
      [companyId, reportDate]
    );
    shiftRowsRaw = sRes.rows;
    [ordersRes, tendersRes, refundsRes, suspendedRes] = await Promise.all([
      tx.query<any>(
        `SELECT o.id, o.invoice_id, o.shift_id, o.order_date::text AS order_date,
                o.created_by, COALESCE(u.display_name, u.username, 'System') AS cashier_name,
                o.gross_subtotal::text, o.promo_discount::text, o.referral_discount::text,
                o.total_discount::text, o.net_subtotal::text, o.tax_amount::text,
                o.total::text, COALESCE(o.refunded_amount, 0)::text AS refunded_amount, o.status
           FROM pos_orders o
           LEFT JOIN users u ON u.id = o.created_by
          WHERE o.company_id = $1 AND o.order_date = $2::date
          ORDER BY o.id ASC`,
        [companyId, reportDate]
      ),
      tx.query<any>(
        `SELECT t.tender_method, t.amount::text AS amount
           FROM pos_order_tenders t
           JOIN pos_orders o ON o.company_id = t.company_id AND o.id = t.pos_order_id
          WHERE o.company_id = $1 AND o.order_date = $2::date AND o.status <> 'voided'`,
        [companyId, reportDate]
      ),
      tx.query<any>(
        `SELECT amount::text AS amount, status
           FROM pos_refunds
          WHERE company_id = $1 AND created_at::date = $2::date`,
        [companyId, reportDate]
      ),
      tx.query<any>(
        `SELECT COUNT(*)::text AS cnt
           FROM pos_suspended_sales
          WHERE company_id = $1 AND suspended_at::date = $2::date AND status = 'suspended'`,
        [companyId, reportDate]
      ),
    ]);
  }

  const shifts = await Promise.all(
    shiftRowsRaw.map((s) => computeShiftRowDetails(tx, companyId, s))
  );
  const orders = ordersRes.rows.map(mapOrderRow);
  const tenders = aggregateTenders(
    tendersRes.rows.map((t: any) => ({ tenderMethod: t.tender_method, amount: Number(t.amount || 0) }))
  );
  const refunds = refundsRes.rows.map((r: any) => ({ amount: Number(r.amount || 0), status: r.status }));
  const cashTenderTotal = tenders
    .filter((t) => t.method.toLowerCase() === 'cash')
    .reduce((s, t) => s + t.amount, 0);
  const completedRefundTotal = refunds
    .filter((r) => String(r.status).toLowerCase() === 'completed')
    .reduce((s, r) => s + r.amount, 0);
  const cashDrawer = combineShiftDrawers(shifts, cashTenderTotal, completedRefundTotal);
  const activeInvoiceIds = orders
    .filter((o) => o.status !== 'voided' && o.invoiceId != null)
    .map((o) => o.invoiceId as number);
  const topItems = await loadTopItemsForInvoices(tx, companyId, activeInvoiceIds);

  const openShiftCount = shifts.filter((s) => s.status === 'open').length;
  const closedShiftCount = shifts.filter((s) => s.status === 'closed').length;
  const dateCompact = reportDate.replace(/-/g, '');
  const effectiveReportDate = filterShiftId !== null && shiftRowsRaw[0]?.opened_at
    ? new Date(shiftRowsRaw[0].opened_at).toISOString().slice(0, 10)
    : reportDate;

  return {
    reportType: 'Z',
    reportNumber: buildReportNumber('Z', filterShiftId !== null ? `${dateCompact}-SH${filterShiftId}` : dateCompact),
    generatedAt: new Date().toISOString(),
    companyName,
    currencyCode,
    reportDate: effectiveReportDate,
    shiftId: filterShiftId,
    isFullyClosed: openShiftCount === 0,
    openShiftCount,
    closedShiftCount,
    suspendedCount: Number(suspendedRes.rows[0]?.cnt || 0),
    summary: aggregateSalesTotals(orders, refunds),
    tenders,
    cashDrawer,
    shifts,
    cashiers: aggregateCashiers(orders),
    topItems,
  };
}

/**
 * Y Report — Periodic POS report across a custom date range.
 */
export async function getPosYReport(
  tx: Transaction,
  companyId: number,
  opts: { startDate?: string; endDate?: string } = {}
): Promise<PosYReport> {
  const { companyName, currencyCode } = await getCompanyMeta(tx, companyId);
  const { today, thirtyDaysAgo } = await resolveDefaultDates(tx);
  const startDate = opts.startDate ? String(opts.startDate).trim() : thirtyDaysAgo;
  const endDate = opts.endDate ? String(opts.endDate).trim() : today;

  if (!isIsoDate(startDate) || !isIsoDate(endDate)) {
    throw new AccountingError(400, 'Invalid date range; expected YYYY-MM-DD', 'INVALID_DATE_RANGE');
  }
  if (startDate > endDate) {
    throw new AccountingError(400, 'startDate must be on or before endDate', 'INVALID_DATE_RANGE');
  }

  const diffMs = Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`);
  const daysInRange = Math.max(1, Math.round(diffMs / 86400_000) + 1);

  const [shiftRes, ordersRes, tendersRes, refundsRes] = await Promise.all([
    tx.query<any>(
      `SELECT s.*, COALESCE(u.display_name, u.username, 'Cashier') AS cashier_name
         FROM pos_shifts s
         LEFT JOIN users u ON u.id = s.cashier_id
        WHERE s.company_id = $1
          AND s.opened_at::date >= $2::date
          AND s.opened_at::date <= $3::date
        ORDER BY s.opened_at DESC, s.id DESC`,
      [companyId, startDate, endDate]
    ),
    tx.query<any>(
      `SELECT o.id, o.invoice_id, o.shift_id, o.order_date::text AS order_date,
              o.created_by, COALESCE(u.display_name, u.username, 'System') AS cashier_name,
              o.gross_subtotal::text, o.promo_discount::text, o.referral_discount::text,
              o.total_discount::text, o.net_subtotal::text, o.tax_amount::text,
              o.total::text, COALESCE(o.refunded_amount, 0)::text AS refunded_amount, o.status
         FROM pos_orders o
         LEFT JOIN users u ON u.id = o.created_by
        WHERE o.company_id = $1
          AND o.order_date >= $2::date
          AND o.order_date <= $3::date
        ORDER BY o.order_date ASC, o.id ASC`,
      [companyId, startDate, endDate]
    ),
    tx.query<any>(
      `SELECT t.tender_method, t.amount::text AS amount
         FROM pos_order_tenders t
         JOIN pos_orders o ON o.company_id = t.company_id AND o.id = t.pos_order_id
        WHERE o.company_id = $1
          AND o.order_date >= $2::date
          AND o.order_date <= $3::date
          AND o.status <> 'voided'`,
      [companyId, startDate, endDate]
    ),
    tx.query<any>(
      `SELECT amount::text AS amount, status, created_at::date::text AS refund_date
         FROM pos_refunds
        WHERE company_id = $1
          AND created_at::date >= $2::date
          AND created_at::date <= $3::date`,
      [companyId, startDate, endDate]
    ),
  ]);

  const shifts = await Promise.all(
    shiftRes.rows.map((s: any) => computeShiftRowDetails(tx, companyId, s))
  );
  const orders = ordersRes.rows.map(mapOrderRow);
  const refunds = refundsRes.rows.map((r: any) => ({
    amount: Number(r.amount || 0),
    status: String(r.status || 'completed'),
    date: String(r.refund_date || '').slice(0, 10),
  }));
  const tenders = aggregateTenders(
    tendersRes.rows.map((t: any) => ({ tenderMethod: t.tender_method, amount: Number(t.amount || 0) }))
  );
  const cashTenderTotal = tenders
    .filter((t) => t.method.toLowerCase() === 'cash')
    .reduce((s, t) => s + t.amount, 0);
  const completedRefundTotal = refunds
    .filter((r) => r.status.toLowerCase() === 'completed')
    .reduce((s, r) => s + r.amount, 0);
  const cashDrawer = combineShiftDrawers(shifts, cashTenderTotal, completedRefundTotal);

  // Build daily trend rows from orders & refunds
  const ordersByDay = new Map<string, ReturnType<typeof mapOrderRow>[]>();
  const refundsByDay = new Map<string, Array<{ amount: number; status: string }>>();
  const daySet = new Set<string>();
  for (const o of orders) {
    daySet.add(o.orderDate);
    const list = ordersByDay.get(o.orderDate) ?? [];
    list.push(o);
    ordersByDay.set(o.orderDate, list);
  }
  for (const r of refunds) {
    if (!r.date) continue;
    daySet.add(r.date);
    const list = refundsByDay.get(r.date) ?? [];
    list.push({ amount: r.amount, status: r.status });
    refundsByDay.set(r.date, list);
  }

  const dailyBreakdown: PosReportDailyRow[] = Array.from(daySet)
    .sort()
    .map((date) => {
      const s = aggregateSalesTotals(ordersByDay.get(date) ?? [], refundsByDay.get(date) ?? []);
      return {
        date,
        completedCount: s.completedCount,
        voidedCount: s.voidedCount,
        grossSales: s.grossSales,
        totalDiscounts: s.totalDiscounts,
        netSales: s.netSales,
        taxCollected: s.taxCollected,
        totalSales: s.totalSales,
        refundedTotal: s.refundedTotal,
        netRevenue: s.netRevenue,
      };
    });

  const activeInvoiceIds = orders
    .filter((o) => o.status !== 'voided' && o.invoiceId != null)
    .map((o) => o.invoiceId as number);
  const topItems = await loadTopItemsForInvoices(tx, companyId, activeInvoiceIds);

  return {
    reportType: 'Y',
    reportNumber: buildReportNumber('Y', `${startDate.replace(/-/g, '')}-${endDate.replace(/-/g, '')}`),
    generatedAt: new Date().toISOString(),
    companyName,
    currencyCode,
    startDate,
    endDate,
    daysInRange,
    shiftCount: shifts.length,
    openShiftCount: shifts.filter((s) => s.status === 'open').length,
    summary: aggregateSalesTotals(orders, refunds),
    tenders,
    cashDrawer,
    dailyBreakdown,
    cashiers: aggregateCashiers(orders),
    shifts,
    topItems,
  };
}
