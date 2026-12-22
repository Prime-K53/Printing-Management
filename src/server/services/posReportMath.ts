/**
 * Pure calculation helpers for POS X (Current Shift), Z (End of Day), and Y (Periodic) reports.
 * Kept free of database/IO dependencies so financial reconciliation math can be unit-tested directly.
 */

export interface PosReportOrderInput {
  grossSubtotal: number;
  promoDiscount: number;
  referralDiscount: number;
  totalDiscount: number;
  netSubtotal: number;
  taxAmount: number;
  total: number;
  refundedAmount: number;
  status: string;
}

export interface PosReportRefundInput {
  amount: number;
  status: string;
}

export interface PosReportTenderInput {
  tenderMethod: string;
  amount: number;
}

export interface PosReportMovementInput {
  movementType: string;
  amount: number;
}

export interface PosReportSalesSummary {
  completedCount: number;
  voidedCount: number;
  refundedCount: number;
  grossSales: number;
  promoDiscounts: number;
  referralDiscounts: number;
  totalDiscounts: number;
  netSales: number;
  taxCollected: number;
  totalSales: number;
  voidedTotal: number;
  refundedTotal: number;
  netRevenue: number;
  averageBasketSize: number;
}

export interface PosReportCashDrawer {
  openingFloat: number;
  cashSales: number;
  cashIn: number;
  cashRefunds: number;
  cashOut: number;
  cashDeposits: number;
  expectedCash: number;
  actualCash: number | null;
  variance: number | null;
  varianceStatus: 'balanced' | 'over' | 'short' | 'open';
}

export interface PosReportTenderRow {
  method: string;
  amount: number;
  count: number;
  sharePct: number;
}

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function isIsoDate(value: string | undefined | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function buildReportNumber(type: 'X' | 'Z' | 'Y', ref: string): string {
  const clean = String(ref || '').replace(/[^A-Za-z0-9-]/g, '').toUpperCase();
  return `${type}-${clean || 'REPORT'}`;
}

export function classifyMovementTotals(movements: PosReportMovementInput[]): {
  cashIn: number;
  cashOut: number;
  cashDeposits: number;
} {
  let cashIn = 0;
  let cashOut = 0;
  let cashDeposits = 0;
  for (const m of movements) {
    const amt = Number(m.amount) || 0;
    if (amt <= 0) continue;
    const t = String(m.movementType || '').toLowerCase();
    if (t === 'cash_in' || t === 'paid_in') {
      cashIn += amt;
    } else if (t === 'cash_out' || t === 'paid_out') {
      cashOut += amt;
    } else if (t === 'deposit') {
      cashDeposits += amt;
    }
  }
  return {
    cashIn: round2(cashIn),
    cashOut: round2(cashOut),
    cashDeposits: round2(cashDeposits),
  };
}

/**
 * Matches posService expected cash formula:
 * ExpectedCash = OpeningFloat + CashSales + CashIn - CashRefunds - CashOut - CashDeposits
 */
export function computeCashDrawerReconciliation(input: {
  openingFloat: number;
  cashSales: number;
  cashIn: number;
  cashRefunds: number;
  cashOut: number;
  cashDeposits: number;
  actualCash: number | null;
}): PosReportCashDrawer {
  const openingFloat = round2(Number(input.openingFloat) || 0);
  const cashSales = round2(Number(input.cashSales) || 0);
  const cashIn = round2(Number(input.cashIn) || 0);
  const cashRefunds = round2(Number(input.cashRefunds) || 0);
  const cashOut = round2(Number(input.cashOut) || 0);
  const cashDeposits = round2(Number(input.cashDeposits) || 0);
  const expectedCash = round2(openingFloat + cashSales + cashIn - cashRefunds - cashOut - cashDeposits);

  if (input.actualCash === null || input.actualCash === undefined || !Number.isFinite(Number(input.actualCash))) {
    return {
      openingFloat,
      cashSales,
      cashIn,
      cashRefunds,
      cashOut,
      cashDeposits,
      expectedCash,
      actualCash: null,
      variance: null,
      varianceStatus: 'open',
    };
  }

  const actualCash = round2(Number(input.actualCash));
  const variance = round2(actualCash - expectedCash);
  let varianceStatus: 'balanced' | 'over' | 'short' = 'balanced';
  if (variance > 0.01) varianceStatus = 'over';
  else if (variance < -0.01) varianceStatus = 'short';

  return {
    openingFloat,
    cashSales,
    cashIn,
    cashRefunds,
    cashOut,
    cashDeposits,
    expectedCash,
    actualCash,
    variance,
    varianceStatus,
  };
}

export function aggregateSalesTotals(
  orders: PosReportOrderInput[],
  refunds: PosReportRefundInput[]
): PosReportSalesSummary {
  let completedCount = 0;
  let voidedCount = 0;
  let grossSales = 0;
  let promoDiscounts = 0;
  let referralDiscounts = 0;
  let totalDiscounts = 0;
  let netSales = 0;
  let taxCollected = 0;
  let totalSales = 0;
  let voidedTotal = 0;

  for (const o of orders) {
    const status = String(o.status || '').toLowerCase();
    const total = Number(o.total) || 0;
    if (status === 'voided') {
      voidedCount += 1;
      voidedTotal += total;
      continue;
    }
    completedCount += 1;
    grossSales += Number(o.grossSubtotal) || 0;
    promoDiscounts += Number(o.promoDiscount) || 0;
    referralDiscounts += Number(o.referralDiscount) || 0;
    totalDiscounts += Number(o.totalDiscount) || 0;
    netSales += Number(o.netSubtotal) || 0;
    taxCollected += Number(o.taxAmount) || 0;
    totalSales += total;
  }

  let refundedCount = 0;
  let refundedTotal = 0;
  for (const r of refunds) {
    if (String(r.status || '').toLowerCase() !== 'completed') continue;
    refundedCount += 1;
    refundedTotal += Number(r.amount) || 0;
  }

  const netRevenue = round2(totalSales - refundedTotal);
  const averageBasketSize = completedCount > 0 ? round2(totalSales / completedCount) : 0;

  return {
    completedCount,
    voidedCount,
    refundedCount,
    grossSales: round2(grossSales),
    promoDiscounts: round2(promoDiscounts),
    referralDiscounts: round2(referralDiscounts),
    totalDiscounts: round2(totalDiscounts),
    netSales: round2(netSales),
    taxCollected: round2(taxCollected),
    totalSales: round2(totalSales),
    voidedTotal: round2(voidedTotal),
    refundedTotal: round2(refundedTotal),
    netRevenue,
    averageBasketSize,
  };
}

export function aggregateTenders(tenders: PosReportTenderInput[]): PosReportTenderRow[] {
  const byMethod = new Map<string, { amount: number; count: number }>();
  let total = 0;

  for (const t of tenders) {
    const method = String(t.tenderMethod || 'Other').trim() || 'Other';
    const amt = Number(t.amount) || 0;
    if (amt <= 0) continue;
    const prev = byMethod.get(method) ?? { amount: 0, count: 0 };
    byMethod.set(method, { amount: prev.amount + amt, count: prev.count + 1 });
    total += amt;
  }

  return Array.from(byMethod.entries())
    .map(([method, data]) => ({
      method,
      amount: round2(data.amount),
      count: data.count,
      sharePct: total > 0 ? round2((data.amount / total) * 100) : 0,
    }))
    .sort((a, b) => b.amount - a.amount || a.method.localeCompare(b.method));
}

export function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  // Guard against spreadsheet formula injection
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}
