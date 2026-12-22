import { Transaction } from '@electric-sql/pglite';
import { AccountingError } from './accountingEngine.ts';
import { formatDecimal4, parseDecimal4 } from '../lib/decimal.ts';
import { parseDecimal6, todayIsoDate } from './commercialHelpers.ts';
import { getFifoSubledgerValuation } from './fifoLotService.ts';
import { isStockManagedItem } from '../../shared/itemCapabilities.ts';

function p4(value: unknown): bigint {
  return parseDecimal4(value as string | number | bigint | null | undefined);
}

function p6(value: unknown): bigint {
  return parseDecimal6(value as string | number | bigint | null | undefined);
}

interface DateRangeOptions {
  startDate?: string;
  endDate?: string;
}

function resolveRange(options: DateRangeOptions): { startDate: string; endDate: string } {
  const endDate = options.endDate && /^\d{4}-\d{2}-\d{2}$/.test(options.endDate)
    ? options.endDate
    : todayIsoDate();
  const startDate = options.startDate && /^\d{4}-\d{2}-\d{2}$/.test(options.startDate)
    ? options.startDate
    : `${endDate.slice(0, 4)}-01-01`;
  if (startDate > endDate) {
    throw new AccountingError(400, 'startDate cannot be after endDate', 'INVALID_DATE_RANGE');
  }
  return { startDate, endDate };
}

function marginPct4(profit4: bigint, revenue4: bigint): string {
  if (revenue4 <= 0n) return '0.00';
  const bps = (profit4 * 10000n) / revenue4;
  const sign = bps < 0n ? '-' : '';
  const abs = bps < 0n ? -bps : bps;
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

function roundDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) return 0n;
  const neg = (numerator < 0n) !== (denominator < 0n);
  const a = numerator < 0n ? -numerator : numerator;
  const b = denominator < 0n ? -denominator : denominator;
  const q = a / b;
  const r = a % b;
  let rounded = q;
  if (r * 2n > b || (r * 2n === b && q % 2n === 1n)) rounded += 1n;
  return neg ? -rounded : rounded;
}

function multiply6By6To4Exact(a6: bigint, b6: bigint): bigint {
  return roundDiv(a6 * b6, 100000000n);
}

export async function getPrintingJobProfitability(
  tx: Transaction,
  companyId: number,
  options: DateRangeOptions = {}
) {
  const { startDate, endDate } = resolveRange(options);
  const res = await tx.query<Record<string, unknown>>(
    `SELECT pj.id, pj.job_number, pj.title, pj.job_type, pj.status, pj.job_date::text AS job_date,
            CASE
              WHEN c.id IS NOT NULL AND pj.customer_name LIKE c.company_name || ' — %' THEN pj.customer_name
              ELSE COALESCE(c.company_name, pj.customer_name)
            END AS customer_name,
            pj.ordered_qty::text AS ordered_qty,
            pj.produced_good_qty::text AS produced_good_qty,
            pj.delivered_qty::text AS delivered_qty,
            pj.invoiced_qty::text AS invoiced_qty,
            pj.manual_selling_price::text AS quoted_price,
            pj.total_cost::text AS booked_cost,
            pj.actual_material_cost::text AS actual_material_cost,
            pj.actual_waste_cost::text AS actual_waste_cost,
            pj.actual_labour_cost::text AS actual_labour_cost,
            pj.actual_machine_cost::text AS actual_machine_cost,
            pj.approved_budget_total::text AS approved_budget_total,
            inv.invoice_number,
            inv.total::text AS invoiced_total,
            inv.status AS invoice_status
       FROM printing_jobs pj
       LEFT JOIN customers c ON c.company_id = pj.company_id AND c.id = pj.customer_id
       LEFT JOIN invoices inv
         ON inv.company_id = pj.company_id AND inv.id = pj.invoice_id
      WHERE pj.company_id = $1
        AND pj.job_date BETWEEN $2::DATE AND $3::DATE
      ORDER BY pj.job_date DESC, pj.id DESC`,
    [companyId, startDate, endDate]
  );

  const rows = res.rows.map(row => {
    const bookedCost4 = p4(row.booked_cost ?? 0);
    const actualComponents4 =
      p4(row.actual_material_cost ?? 0) +
      p4(row.actual_waste_cost ?? 0) +
      p4(row.actual_labour_cost ?? 0) +
      p4(row.actual_machine_cost ?? 0);
    const actualCost4 = actualComponents4 > 0n ? actualComponents4 : bookedCost4;
    const invoicedRevenue4 = row.invoiced_total ? p4(row.invoiced_total) : p4(row.quoted_price ?? 0);
    const realizedProfit4 = invoicedRevenue4 - actualCost4;
    const approvedBudget4 = p4(row.approved_budget_total ?? 0);
    return {
      jobId: Number(row.id),
      jobNumber: String(row.job_number),
      title: String(row.title),
      jobType: String(row.job_type),
      status: String(row.status),
      jobDate: String(row.job_date),
      customerName: String(row.customer_name),
      orderedQty: row.ordered_qty,
      producedGoodQty: row.produced_good_qty,
      deliveredQty: row.delivered_qty,
      invoicedQty: row.invoiced_qty,
      quotedPrice: formatDecimal4(p4(row.quoted_price ?? 0)),
      bookedCost: formatDecimal4(bookedCost4),
      actualMaterialCost: formatDecimal4(p4(row.actual_material_cost ?? 0)),
      actualWasteCost: formatDecimal4(p4(row.actual_waste_cost ?? 0)),
      actualLabourCost: formatDecimal4(p4(row.actual_labour_cost ?? 0)),
      actualMachineCost: formatDecimal4(p4(row.actual_machine_cost ?? 0)),
      actualCost: formatDecimal4(actualCost4),
      invoicedRevenue: formatDecimal4(invoicedRevenue4),
      realizedProfit: formatDecimal4(realizedProfit4),
      realizedMarginPct: marginPct4(realizedProfit4, invoicedRevenue4),
      approvedBudget: approvedBudget4 > 0n ? formatDecimal4(approvedBudget4) : null,
      budgetVariance: approvedBudget4 > 0n ? formatDecimal4(actualCost4 - approvedBudget4) : null,
      invoiceNumber: row.invoice_number ? String(row.invoice_number) : null,
      invoiceStatus: row.invoice_status ? String(row.invoice_status) : null,
      actualCost4,
      invoicedRevenue4,
      realizedProfit4,
    };
  });

  let totalActual4 = 0n;
  let totalRevenue4 = 0n;
  let totalProfit4 = 0n;
  for (const r of rows) {
    totalActual4 += r.actualCost4;
    totalRevenue4 += r.invoicedRevenue4;
    totalProfit4 += r.realizedProfit4;
  }

  return {
    companyId,
    startDate,
    endDate,
    rows: rows.map(({ actualCost4: _a, invoicedRevenue4: _r, realizedProfit4: _p, ...rest }) => rest),
    totals: {
      jobCount: rows.length,
      actualCost: formatDecimal4(totalActual4),
      invoicedRevenue: formatDecimal4(totalRevenue4),
      realizedProfit: formatDecimal4(totalProfit4),
      realizedMarginPct: marginPct4(totalProfit4, totalRevenue4),
    },
  };
}

export async function getWipAgingReport(tx: Transaction, companyId: number) {
  const res = await tx.query<Record<string, unknown>>(
    `SELECT pj.id, pj.job_number, pj.title, pj.job_type, pj.status, pj.job_date::text AS job_date,
            CASE
              WHEN c.id IS NOT NULL AND pj.customer_name LIKE c.company_name || ' — %' THEN pj.customer_name
              ELSE COALESCE(c.company_name, pj.customer_name)
            END AS customer_name,
            pj.wip_cost_accumulated::text AS wip_cost_accumulated,
            pj.wip_cost_relieved::text AS wip_cost_relieved,
            (pj.wip_cost_accumulated - pj.wip_cost_relieved)::NUMERIC(19,4)::text AS wip_balance,
            (CURRENT_DATE - pj.job_date)::text AS age_days
       FROM printing_jobs pj
       LEFT JOIN customers c ON c.company_id = pj.company_id AND c.id = pj.customer_id
      WHERE pj.company_id = $1
        AND pj.wip_cost_accumulated > pj.wip_cost_relieved
        AND pj.status NOT IN ('cancelled', 'completed')
      ORDER BY pj.job_date ASC`,
    [companyId]
  );

  const buckets = { '0-7': 0n, '8-30': 0n, '31-60': 0n, '60+': 0n };
  const rows = res.rows.map(row => {
    const ageDays = Number(row.age_days ?? 0);
    const balance4 = p4(row.wip_balance ?? 0);
    if (ageDays <= 7) buckets['0-7'] += balance4;
    else if (ageDays <= 30) buckets['8-30'] += balance4;
    else if (ageDays <= 60) buckets['31-60'] += balance4;
    else buckets['60+'] += balance4;
    return {
      jobId: Number(row.id),
      jobNumber: String(row.job_number),
      title: String(row.title),
      jobType: String(row.job_type),
      status: String(row.status),
      jobDate: String(row.job_date),
      customerName: String(row.customer_name),
      wipAccumulated: formatDecimal4(p4(row.wip_cost_accumulated ?? 0)),
      wipRelieved: formatDecimal4(p4(row.wip_cost_relieved ?? 0)),
      wipBalance: formatDecimal4(balance4),
      ageDays,
    };
  });

  return {
    companyId,
    asOfDate: todayIsoDate(),
    rows,
    buckets: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, formatDecimal4(v)])),
    totalWip: formatDecimal4(buckets['0-7'] + buckets['8-30'] + buckets['31-60'] + buckets['60+']),
  };
}

export async function getPrintingSpoilageReport(
  tx: Transaction,
  companyId: number,
  options: DateRangeOptions = {}
) {
  const { startDate, endDate } = resolveRange(options);
  const res = await tx.query<Record<string, unknown>>(
    `SELECT pj.id, pj.job_number, pj.title, pj.job_type, pj.status,
            pj.sheets_used::text AS sheets_used,
            pj.paper_cost::text AS paper_cost,
            COALESCE(po.spoilage_sheets, 0)::text AS spoilage_sheets,
            COALESCE(po.good_sheets, 0)::text AS good_sheets,
            COALESCE(pm.click_cost_per_imp, 0)::text AS click_cost_per_imp,
            COALESCE(req.waste_usage_qty, 0)::text AS waste_usage_qty,
            COALESCE(req.issued_avg_unit_cost, 0)::text AS issued_avg_unit_cost,
            COALESCE(req.planned_usage_qty, 0)::text AS planned_usage_qty,
            COALESCE(req.actual_good_usage_qty, 0)::text AS actual_good_usage_qty
       FROM printing_jobs pj
       LEFT JOIN (
         SELECT printing_job_id,
                SUM(spoilage_sheets) AS spoilage_sheets,
                SUM(good_sheets) AS good_sheets
           FROM production_operations
          WHERE company_id = $1
          GROUP BY printing_job_id
       ) po ON po.printing_job_id = pj.id
       LEFT JOIN printing_machines pm
         ON pm.company_id = pj.company_id AND pm.id = pj.machine_id
       LEFT JOIN (
         SELECT printing_job_id,
                SUM(waste_usage_qty) AS waste_usage_qty,
                SUM(issued_avg_unit_cost * issued_usage_qty) / NULLIF(SUM(issued_usage_qty), 0) AS issued_avg_unit_cost,
                SUM(planned_usage_qty) AS planned_usage_qty,
                SUM(actual_good_usage_qty) AS actual_good_usage_qty
           FROM job_material_requirements
          WHERE company_id = $1
          GROUP BY printing_job_id
       ) req ON req.printing_job_id = pj.id
      WHERE pj.company_id = $1
        AND pj.job_date BETWEEN $2::DATE AND $3::DATE
      ORDER BY pj.job_date DESC, pj.id DESC`,
    [companyId, startDate, endDate]
  );

  const rows = res.rows.map(row => {
    const spoilageSheets6 = p6(row.spoilage_sheets ?? 0);
    const goodSheets6 = p6(row.good_sheets ?? 0);
    const paperCost4 = p4(row.paper_cost ?? 0);
    const clickCost6 = p6(row.click_cost_per_imp ?? 0);
    const totalSheets6 = spoilageSheets6 + goodSheets6;
    const spoilageSheetCost4 =
      totalSheets6 > 0n ? roundDiv(paperCost4 * spoilageSheets6, totalSheets6) : 0n;
    const machineClickCost4 = multiply6By6To4Exact(clickCost6, spoilageSheets6);
    const wasteQty6 = p6(row.waste_usage_qty ?? 0);
    const wasteUnitCost6 = p6(row.issued_avg_unit_cost ?? 0);
    const wasteCost4 = multiply6By6To4Exact(wasteQty6, wasteUnitCost6);
    return {
      jobId: Number(row.id),
      jobNumber: String(row.job_number),
      title: String(row.title),
      jobType: String(row.job_type),
      status: String(row.status),
      sheetsUsed: row.sheets_used,
      paperCost: formatDecimal4(paperCost4),
      spoilageSheets: row.spoilage_sheets,
      goodSheets: row.good_sheets,
      spoilagePct:
        totalSheets6 > 0n
          ? `${Number((spoilageSheets6 * 10000n) / totalSheets6) / 100}`
          : '0.00',
      wasteUsageQty: row.waste_usage_qty,
      wasteCost: formatDecimal4(wasteCost4),
      spoilageMaterialCost: formatDecimal4(spoilageSheetCost4),
      machineClickCost: formatDecimal4(machineClickCost4),
      totalSpoilageCost: formatDecimal4(spoilageSheetCost4 + machineClickCost4 + wasteCost4),
    };
  });

  // GL 5100 Spoilage & Production Variance postings in period. Reported as a
  // memo total: it includes sales-order wastage already counted in wasteCost
  // above, plus cancelled-job WIP write-offs not captured per-job here.
  const gl5100Res = await tx.query<{ value: string }>(
    `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::NUMERIC(19,4)::text AS value
       FROM journal_lines jl
       JOIN journal_transactions jt
         ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
       JOIN accounts a
         ON a.company_id = jl.company_id AND a.id = jl.account_id
      WHERE jl.company_id = $1
        AND jt.is_posted = TRUE
        AND a.code = '5100'
        AND jt.txn_date BETWEEN $2::DATE AND $3::DATE`,
    [companyId, startDate, endDate]
  );
  const glSpoilageWriteOff4 = p4(gl5100Res.rows[0]?.value ?? 0);
  const operationalSpoilage4 = rows.reduce((s, r) => s + p4(r.totalSpoilageCost), 0n);

  return {
    companyId,
    startDate,
    endDate,
    rows,
    totals: {
      spoilageMaterialCost: formatDecimal4(
        rows.reduce((s, r) => s + p4(r.spoilageMaterialCost), 0n)
      ),
      machineClickCost: formatDecimal4(rows.reduce((s, r) => s + p4(r.machineClickCost), 0n)),
      wasteCost: formatDecimal4(rows.reduce((s, r) => s + p4(r.wasteCost), 0n)),
      totalSpoilageCost: formatDecimal4(operationalSpoilage4),
      glSpoilageWriteOff5100: formatDecimal4(glSpoilageWriteOff4),
      totalSpoilageCostIncludingWriteOff: formatDecimal4(operationalSpoilage4 + glSpoilageWriteOff4),
    },
  };
}

export async function getEstimateVsActualReport(
  tx: Transaction,
  companyId: number,
  options: DateRangeOptions = {}
) {
  const { startDate, endDate } = resolveRange(options);
  // Sales estimates are the live creation path: `estimates` rows link to jobs
  // via printing_jobs.sales_estimate_id. The legacy `printing_estimates`
  // table (no creation path remains) is unioned so historical rows still report.
  const res = await tx.query<Record<string, unknown>>(
    `SELECT * FROM (
       SELECT e.id, e.estimate_number, c.company_name AS title, e.estimate_date::text AS estimate_date,
              e.status AS estimate_status,
              e.total_cost::text AS estimated_cost,
              e.total::text AS quoted_price,
              pj.job_number, pj.job_date::text AS job_date, pj.status AS job_status,
              pj.total_cost::text AS actual_booked_cost,
              pj.actual_material_cost::text AS actual_material_cost,
              pj.actual_waste_cost::text AS actual_waste_cost,
              pj.actual_labour_cost::text AS actual_labour_cost,
              pj.actual_machine_cost::text AS actual_machine_cost,
              inv.invoice_number,
              inv.total::text AS invoiced_total
         FROM estimates e
         JOIN customers c
           ON c.company_id = e.company_id AND c.id = e.customer_id
         LEFT JOIN printing_jobs pj
           ON pj.company_id = e.company_id AND pj.sales_estimate_id = e.id
         LEFT JOIN invoices inv
           ON inv.company_id = pj.company_id AND inv.id = pj.invoice_id
        WHERE e.company_id = $1
       UNION ALL
       SELECT pe.id, pe.estimate_number, pe.title, pe.estimate_date::text AS estimate_date,
              pe.status AS estimate_status,
              pe.total_cost::text AS estimated_cost,
              pe.manual_selling_price::text AS quoted_price,
              pj.job_number, pj.job_date::text AS job_date, pj.status AS job_status,
              pj.total_cost::text AS actual_booked_cost,
              pj.actual_material_cost::text AS actual_material_cost,
              pj.actual_waste_cost::text AS actual_waste_cost,
              pj.actual_labour_cost::text AS actual_labour_cost,
              pj.actual_machine_cost::text AS actual_machine_cost,
              inv.invoice_number,
              inv.total::text AS invoiced_total
         FROM printing_estimates pe
         LEFT JOIN printing_jobs pj
           ON pj.company_id = pe.company_id AND pj.printing_estimate_id = pe.id
         LEFT JOIN invoices inv
           ON inv.company_id = pj.company_id AND inv.id = pj.invoice_id
        WHERE pe.company_id = $1
     ) unified
     WHERE unified.estimate_date::DATE BETWEEN $2::DATE AND $3::DATE
     ORDER BY unified.estimate_date DESC, unified.id DESC`,
    [companyId, startDate, endDate]
  );

  const rows = res.rows.map(row => {
    const estimatedCost4 = p4(row.estimated_cost ?? 0);
    const booked4 = p4(row.actual_booked_cost ?? 0);
    const actualComponents4 =
      p4(row.actual_material_cost ?? 0) +
      p4(row.actual_waste_cost ?? 0) +
      p4(row.actual_labour_cost ?? 0) +
      p4(row.actual_machine_cost ?? 0);
    const actualCost4 = actualComponents4 > 0n ? actualComponents4 : booked4;
    const quoted4 = p4(row.quoted_price ?? 0);
    const invoiced4 = row.invoiced_total ? p4(row.invoiced_total) : quoted4;
    return {
      estimateId: Number(row.id),
      estimateNumber: String(row.estimate_number),
      title: String(row.title),
      estimateDate: String(row.estimate_date),
      estimateStatus: String(row.estimate_status),
      jobNumber: row.job_number ? String(row.job_number) : null,
      jobDate: row.job_date ? String(row.job_date) : null,
      jobStatus: row.job_status ? String(row.job_status) : null,
      estimatedCost: formatDecimal4(estimatedCost4),
      actualCost: formatDecimal4(actualCost4),
      costVariance: formatDecimal4(actualCost4 - estimatedCost4),
      quotedPrice: formatDecimal4(quoted4),
      invoicedRevenue: formatDecimal4(invoiced4),
      estimatedProfit: formatDecimal4(quoted4 - estimatedCost4),
      actualProfit: formatDecimal4(invoiced4 - actualCost4),
      invoiceNumber: row.invoice_number ? String(row.invoice_number) : null,
      actualCost4,
      invoiced4,
      quoted4,
      estimatedCost4,
    };
  });

  const totals = rows.reduce(
    (acc, r) => {
      acc.estimatedCost4 += r.estimatedCost4;
      acc.actualCost4 += r.actualCost4;
      acc.quoted4 += r.quoted4;
      acc.invoiced4 += r.invoiced4;
      return acc;
    },
    { estimatedCost4: 0n, actualCost4: 0n, quoted4: 0n, invoiced4: 0n }
  );

  return {
    companyId,
    startDate,
    endDate,
    rows: rows.map(({ actualCost4: _a, invoiced4: _i, quoted4: _q, estimatedCost4: _e, ...rest }) => rest),
    totals: {
      estimateCount: rows.length,
      estimatedCost: formatDecimal4(totals.estimatedCost4),
      actualCost: formatDecimal4(totals.actualCost4),
      costVariance: formatDecimal4(totals.actualCost4 - totals.estimatedCost4),
      quotedPrice: formatDecimal4(totals.quoted4),
      invoicedRevenue: formatDecimal4(totals.invoiced4),
      estimatedProfit: formatDecimal4(totals.quoted4 - totals.estimatedCost4),
      actualProfit: formatDecimal4(totals.invoiced4 - totals.actualCost4),
    },
  };
}

export async function getInventoryValuationReport(tx: Transaction, companyId: number) {
  const fifoVal = await getFifoSubledgerValuation(tx, companyId);

  const metaRes = await tx.query<Record<string, unknown>>(
    `SELECT i.id, i.sku, i.name, i.item_type, COALESCE(i.is_stock_managed, FALSE) AS is_stock_managed,
            i.on_hand::text AS on_hand,
            i.reserved_qty::text AS reserved_qty,
            i.avg_cost::text AS avg_cost,
            a.code AS asset_account_code,
            a.name AS asset_account_name
       FROM inventory_items i
       JOIN accounts a
         ON a.company_id = i.company_id AND a.id = i.asset_account_id
      WHERE i.company_id = $1
        AND (i.item_type IN ('raw_material', 'stationery', 'printed_product') OR i.is_stock_managed = TRUE)
        AND (i.on_hand <> 0 OR i.reserved_qty <> 0)
      ORDER BY i.item_type ASC, i.sku ASC`,
    [companyId]
  );

  const fifoByItemId = new Map(fifoVal.items.map(it => [it.itemId, it]));

  const glRes = await tx.query<{ balance: string }>(
    `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::NUMERIC(19,4)::text AS balance
       FROM journal_lines jl
       JOIN journal_transactions jt
         ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
       JOIN accounts a
         ON a.company_id = jl.company_id AND a.id = jl.account_id
      WHERE jl.company_id = $1
        AND jt.is_posted = TRUE
        AND a.account_type = 'Inventory'`,
    [companyId]
  );

  let total4 = 0n;
  const byType: Record<string, bigint> = { raw_material: 0n, stationery: 0n, printed_product: 0n };
  const rows = metaRes.rows
    .filter(row => isStockManagedItem(row.item_type, Boolean(row.is_stock_managed)) || String(row.item_type) === 'printed_product')
    .map(row => {
      const itemId = Number(row.id);
      const fifoItem = fifoByItemId.get(itemId);
      const fifoValue4 = fifoItem ? p4(fifoItem.fifoTotalValue) : 0n;
      // Items stocked without FIFO lots (e.g. printed products received at
      // avg cost) fall back to avg_cost × on_hand so they are not valued at 0.
      const fallbackValue4 = fifoValue4 === 0n ? roundDiv(p6(row.on_hand ?? 0) * p6(row.avg_cost ?? 0), 100000000n) : 0n;
      const value4 = fifoValue4 !== 0n ? fifoValue4 : fallbackValue4;
      total4 += value4;
      const type = String(row.item_type);
      byType[type] = (byType[type] ?? 0n) + value4;
      return {
        itemId,
        sku: String(row.sku),
        name: String(row.name),
        itemType: type,
        onHand: row.on_hand,
        reservedQty: row.reserved_qty,
        avgCost: fifoItem && fifoValue4 !== 0n ? fifoItem.fifoWeightedAvgUnitCostBase : String(row.avg_cost),
        oldestOpenLotCost: fifoItem?.oldestOpenLotCostBase ?? null,
        openLotCount: fifoItem?.openLotCount ?? 0,
        value: formatDecimal4(value4),
        assetAccountCode: row.asset_account_code ? String(row.asset_account_code) : null,
        assetAccountName: row.asset_account_name ? String(row.asset_account_name) : null,
      };
    });

  const gl4 = p4(glRes.rows[0]?.balance ?? '0');
  return {
    companyId,
    asOfDate: todayIsoDate(),
    valuationMethod: 'fifo' as const,
    rows,
    totals: {
      inventoryValue: formatDecimal4(total4),
      rawMaterialValue: formatDecimal4(byType.raw_material ?? 0n),
      stationeryValue: formatDecimal4(byType.stationery ?? 0n),
      printedProductStockValue: formatDecimal4(byType.printed_product ?? 0n),
      generalLedgerInventory: formatDecimal4(gl4),
      difference: formatDecimal4(total4 - gl4),
      reconciled: (total4 - gl4 === 0n),
    },
  };
}

export async function getCogsReconciliationReport(
  tx: Transaction,
  companyId: number,
  options: DateRangeOptions = {}
) {
  const { startDate, endDate } = resolveRange(options);

  const glRes = await tx.query<Record<string, unknown>>(
    `SELECT a.id, a.code, a.name,
            COALESCE(SUM(jl.debit - jl.credit), 0)::NUMERIC(19,4)::text AS cogs
       FROM journal_lines jl
       JOIN journal_transactions jt
         ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
       JOIN accounts a
         ON a.company_id = jl.company_id AND a.id = jl.account_id
      WHERE jl.company_id = $1
        AND jt.is_posted = TRUE
        AND a.account_type = 'CostOfGoodsSold'
        AND jt.txn_date BETWEEN $2::DATE AND $3::DATE
      GROUP BY a.id, a.code, a.name
      ORDER BY a.code ASC NULLS LAST`,
    [companyId, startDate, endDate]
  );

  const movementRes = await tx.query<Record<string, unknown>>(
    `SELECT
        COALESCE(SUM(ABS(quantity_delta) * unit_cost) FILTER (WHERE movement_type IN ('sale', 'production_consume')), 0)::NUMERIC(19,4)::text AS subledger_cogs,
        COALESCE(SUM(ABS(quantity_delta) * unit_cost) FILTER (WHERE movement_type = 'sale'), 0)::NUMERIC(19,4)::text AS sale_cogs,
        COALESCE(SUM(ABS(quantity_delta) * unit_cost) FILTER (WHERE movement_type = 'production_consume'), 0)::NUMERIC(19,4)::text AS production_consume_cogs,
        COALESCE(SUM(ABS(quantity_delta) * unit_cost) FILTER (WHERE movement_type = 'damage'), 0)::NUMERIC(19,4)::text AS damage_cogs,
        COUNT(*) FILTER (WHERE movement_type IN ('sale', 'production_consume'))::text AS movement_count
       FROM inventory_movements
      WHERE company_id = $1
        AND movement_type IN ('sale', 'production_consume', 'damage')
        AND movement_at >= $2::TIMESTAMPTZ
        AND movement_at < ($3::DATE + INTERVAL '1 day')`,
    [companyId, `${startDate}T00:00:00Z`, endDate]
  );

  const adjustmentsRes = await tx.query<{ value: string }>(
    `SELECT COALESCE(SUM(ABS(quantity_delta) * unit_cost), 0)::NUMERIC(19,4)::text AS value
       FROM inventory_movements
      WHERE company_id = $1
        AND movement_type = 'adjustment'
        AND movement_at >= $2::TIMESTAMPTZ
        AND movement_at < ($3::DATE + INTERVAL '1 day')`,
    [companyId, `${startDate}T00:00:00Z`, endDate]
  );

  // 5100 Spoilage & Production Variance is CostOfGoodsSold-typed, so raw GL
  // COGS includes spoilage write-offs that the sale/production_consume
  // subledger does not. Split it out: the production/direct COGS comparison
  // excludes 5100, and wastage `damage` movements reconcile against 5100.
  let glTotal4 = 0n;
  let glSpoilage4 = 0n;
  const lines = glRes.rows.map(row => {
    const value4 = p4(row.cogs ?? 0);
    const isSpoilage5100 = String(row.code ?? '') === '5100';
    glTotal4 += value4;
    if (isSpoilage5100) glSpoilage4 += value4;
    return {
      accountId: Number(row.id),
      accountCode: row.code ? String(row.code) : null,
      accountName: String(row.name),
      cogs: formatDecimal4(value4),
      isSpoilage5100,
    };
  });

  const subledger4 = p4(movementRes.rows[0]?.subledger_cogs ?? '0');
  const saleCogs4 = p4(movementRes.rows[0]?.sale_cogs ?? '0');
  const productionConsume4 = p4(movementRes.rows[0]?.production_consume_cogs ?? '0');
  const damageCogs4 = p4(movementRes.rows[0]?.damage_cogs ?? '0');
  const adjustments4 = p4(adjustmentsRes.rows[0]?.value ?? '0');
  const glProductionCogs4 = glTotal4 - glSpoilage4;
  const difference4 = glProductionCogs4 - subledger4;
  const differenceIncludingSpoilage4 = glTotal4 - (subledger4 + damageCogs4);
  const tolerance4 = 100n;
  const within = (v: bigint) => (v < 0n ? -v : v) <= tolerance4;

  return {
    companyId,
    startDate,
    endDate,
    lines,
    totals: {
      glCogs: formatDecimal4(glProductionCogs4),
      glCogsIncludingSpoilage: formatDecimal4(glTotal4),
      glSpoilage5100: formatDecimal4(glSpoilage4),
      subledgerCogs: formatDecimal4(subledger4),
      subledgerSaleCogs: formatDecimal4(saleCogs4),
      subledgerProductionConsumeCogs: formatDecimal4(productionConsume4),
      subledgerDamageCogs: formatDecimal4(damageCogs4),
      inventoryAdjustments: formatDecimal4(adjustments4),
      movementCount: Number(movementRes.rows[0]?.movement_count ?? 0),
      difference: formatDecimal4(difference4),
      differenceIncludingSpoilage: formatDecimal4(differenceIncludingSpoilage4),
      tolerance: formatDecimal4(tolerance4),
      reconciled: within(difference4) || within(differenceIncludingSpoilage4),
      reconciledExcludingSpoilage: within(difference4),
      reconciledIncludingSpoilage: within(differenceIncludingSpoilage4),
    },
  };
}

export async function getOperationalControlSummary(
  tx: Transaction,
  companyId: number,
  options: DateRangeOptions & { location?: string } = {}
) {
  const { startDate, endDate } = resolveRange(options);
  const locationFilter = options.location ? String(options.location).trim() : null;

  const invVal = await getInventoryValuationReport(tx, companyId);

  const [
    invAlertsRes,
    transitRes,
    slowMovingRes,
    purchRes,
    grniRes,
    prodRes,
    wipRes,
    spoilageGlRes,
    wasteRes,
    reprintsRes,
    delivRes,
    disputeRes,
  ] = await Promise.all([
    tx.query<{ low_stock: string; out_of_stock: string }>(
      `SELECT COUNT(*) FILTER (WHERE on_hand > 0 AND reorder_point > 0 AND (on_hand - COALESCE(reserved_qty,0)) <= reorder_point)::text AS low_stock,
              COUNT(*) FILTER (WHERE on_hand <= 0 AND reorder_point > 0)::text AS out_of_stock
         FROM inventory_items
        WHERE company_id = $1
          AND is_active = TRUE
          AND (item_type IN ('raw_material', 'stationery') OR COALESCE(is_stock_managed, FALSE) = TRUE)
          ${locationFilter ? 'AND lower(COALESCE(location, \'Main\')) = lower($2)' : ''}`,
      locationFilter ? [companyId, locationFilter] : [companyId]
    ),
    tx.query<{ transfer_count: string; qty_in_transit: string }>(
      `SELECT COUNT(DISTINCT t.id)::text AS transfer_count,
              COALESCE(SUM(GREATEST(0, l.quantity - COALESCE(l.received_qty, 0))), 0)::NUMERIC(19,4)::text AS qty_in_transit
         FROM stock_transfers t
         LEFT JOIN stock_transfer_lines l ON l.company_id = t.company_id AND l.transfer_id = t.id
        WHERE t.company_id = $1 AND t.status IN ('in_transit', 'partially_received')`,
      [companyId]
    ),
    tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
         FROM inventory_items i
        WHERE i.company_id = $1
          AND i.is_active = TRUE
          AND i.on_hand > 0
          AND (i.item_type IN ('raw_material', 'stationery') OR COALESCE(i.is_stock_managed, FALSE) = TRUE)
          AND NOT EXISTS (
            SELECT 1 FROM inventory_movements m
             WHERE m.company_id = i.company_id
               AND m.item_id = i.id
               AND m.movement_at >= NOW() - INTERVAL '90 days'
          )`,
      [companyId]
    ),
    tx.query<{ open_reqs: string; open_pos: string; delayed_pos: string; partial_pos: string }>(
      `SELECT (SELECT COUNT(*)::text FROM purchase_requisitions WHERE company_id = $1 AND status IN ('draft', 'submitted', 'approved')) AS open_reqs,
              COUNT(*) FILTER (WHERE status IN ('open', 'sent', 'approved', 'partially_received'))::text AS open_pos,
              COUNT(*) FILTER (WHERE status IN ('open', 'sent', 'approved', 'partially_received') AND expected_date IS NOT NULL AND expected_date < CURRENT_DATE)::text AS delayed_pos,
              COUNT(*) FILTER (WHERE status = 'partially_received')::text AS partial_pos
         FROM purchase_orders
        WHERE company_id = $1`,
      [companyId]
    ),
    tx.query<{ balance: string }>(
      `SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::NUMERIC(19,4)::text AS balance
         FROM journal_lines jl
         JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
         JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
        WHERE jl.company_id = $1 AND jt.is_posted = TRUE AND a.code = '2055'`,
      [companyId]
    ),
    tx.query<{ active_jobs: string; pending_qc: string; completed_unapproved: string }>(
      `SELECT COUNT(*) FILTER (WHERE status IN ('draft', 'budget_approved', 'queued', 'in_production', 'finishing'))::text AS active_jobs,
              COUNT(*) FILTER (WHERE status = 'qc_pending')::text AS pending_qc,
              COUNT(*) FILTER (WHERE status NOT IN ('cancelled', 'completed') AND produced_good_qty > qc_approved_qty)::text AS completed_unapproved
         FROM printing_jobs
        WHERE company_id = $1`,
      [companyId]
    ),
    tx.query<{ balance: string }>(
      `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::NUMERIC(19,4)::text AS balance
         FROM journal_lines jl
         JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
         JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
        WHERE jl.company_id = $1 AND jt.is_posted = TRUE AND a.code = '1250'`,
      [companyId]
    ),
    tx.query<{ balance: string }>(
      `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::NUMERIC(19,4)::text AS balance
         FROM journal_lines jl
         JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
         JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
        WHERE jl.company_id = $1 AND jt.is_posted = TRUE AND a.code = '5100'
          AND jt.txn_date BETWEEN $2::DATE AND $3::DATE`,
      [companyId, startDate, endDate]
    ),
    tx.query<{ waste_qty: string }>(
      `SELECT COALESCE(SUM(jmr.waste_usage_qty), 0)::NUMERIC(19,4)::text AS waste_qty
         FROM job_material_requirements jmr
         JOIN printing_jobs pj ON pj.company_id = jmr.company_id AND pj.id = jmr.printing_job_id
        WHERE jmr.company_id = $1
          AND pj.job_date BETWEEN $2::DATE AND $3::DATE`,
      [companyId, startDate, endDate]
    ),
    tx.query<{ total: string; internal_err: string; customer_charged: string }>(
      `SELECT COUNT(*)::text AS total,
              COUNT(*) FILTER (WHERE COALESCE(reprint_charge_type, 'internal_error') = 'internal_error')::text AS internal_err,
              COUNT(*) FILTER (WHERE reprint_charge_type = 'customer_charged')::text AS customer_charged
         FROM printing_jobs
        WHERE company_id = $1
          AND reprint_of_job_id IS NOT NULL
          AND job_date BETWEEN $2::DATE AND $3::DATE`,
      [companyId, startDate, endDate]
    ),
    tx.query<{ awaiting_dispatch: string; in_transit: string; confirmed_delivered: string }>(
      `SELECT COUNT(*) FILTER (WHERE dn.status = 'prepared')::text AS awaiting_dispatch,
              COUNT(*) FILTER (WHERE dn.status = 'in_transit')::text AS in_transit,
              COUNT(*) FILTER (WHERE dn.status = 'delivered' AND EXISTS (
                SELECT 1 FROM delivery_proofs dp WHERE dp.company_id = dn.company_id AND dp.delivery_note_id = dn.id
              ))::text AS confirmed_delivered
         FROM delivery_notes dn
        WHERE dn.company_id = $1`,
      [companyId]
    ),
    tx.query<{ open_disputes: string; disputed_qty: string }>(
      `SELECT COUNT(*)::text AS open_disputes,
              COALESCE(SUM(affected_qty), 0)::NUMERIC(19,4)::text AS disputed_qty
         FROM delivery_disputes
        WHERE company_id = $1 AND status IN ('open', 'investigating')`,
      [companyId]
    ),
  ]);

  return {
    companyId,
    asOfDate: todayIsoDate(),
    startDate,
    endDate,
    location: locationFilter,
    inventory: {
      stockValueFifo: invVal.totals.inventoryValue,
      generalLedgerInventory: invVal.totals.generalLedgerInventory,
      difference: invVal.totals.difference,
      reconciled: invVal.totals.reconciled,
      lowStockCount: Number(invAlertsRes.rows[0]?.low_stock ?? 0),
      outOfStockCount: Number(invAlertsRes.rows[0]?.out_of_stock ?? 0),
      inTransitTransferCount: Number(transitRes.rows[0]?.transfer_count ?? 0),
      inTransitQty: String(transitRes.rows[0]?.qty_in_transit ?? '0.0000'),
      slowMovingItemCount: Number(slowMovingRes.rows[0]?.cnt ?? 0),
    },
    purchasing: {
      openRequisitionCount: Number(purchRes.rows[0]?.open_reqs ?? 0),
      openPoCount: Number(purchRes.rows[0]?.open_pos ?? 0),
      delayedPoCount: Number(purchRes.rows[0]?.delayed_pos ?? 0),
      partiallyReceivedPoCount: Number(purchRes.rows[0]?.partial_pos ?? 0),
      grniBalance: formatDecimal4(p4(grniRes.rows[0]?.balance ?? '0')),
    },
    production: {
      activeJobCount: Number(prodRes.rows[0]?.active_jobs ?? 0),
      pendingQcCount: Number(prodRes.rows[0]?.pending_qc ?? 0),
      completedUnapprovedCount: Number(prodRes.rows[0]?.completed_unapproved ?? 0),
      wipBalance: formatDecimal4(p4(wipRes.rows[0]?.balance ?? '0')),
      periodSpoilageCost: formatDecimal4(p4(spoilageGlRes.rows[0]?.balance ?? '0')),
      periodMaterialWasteQty: String(wasteRes.rows[0]?.waste_qty ?? '0.0000'),
      reprintCount: Number(reprintsRes.rows[0]?.total ?? 0),
      internalErrorReprintCount: Number(reprintsRes.rows[0]?.internal_err ?? 0),
      customerChargedReprintCount: Number(reprintsRes.rows[0]?.customer_charged ?? 0),
    },
    delivery: {
      awaitingDispatchCount: Number(delivRes.rows[0]?.awaiting_dispatch ?? 0),
      inTransitCount: Number(delivRes.rows[0]?.in_transit ?? 0),
      confirmedDeliveredCount: Number(delivRes.rows[0]?.confirmed_delivered ?? 0),
      openDisputeCount: Number(disputeRes.rows[0]?.open_disputes ?? 0),
      totalDisputedQty: String(disputeRes.rows[0]?.disputed_qty ?? '0.0000'),
    },
  };
}