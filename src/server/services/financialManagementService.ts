import { Transaction } from '@electric-sql/pglite';
import { AccountingError, ActorContext } from './accountingEngine.ts';
import { writeAuditLog } from '../audit.ts';
import { formatDecimal4, parseDecimal4, toMoneyNumber } from '../lib/decimal.ts';
import {
  getBalanceSheet,
  getCashFlowStatement,
  getProfitAndLoss,
  getTrialBalance,
} from './financialReports.ts';
import { getArAgingReport } from './salesService.ts';
import { getApAgingReport } from './purchasingService.ts';
import {
  assertIsoDate,
  formatDecimal6,
  parseDecimal6,
  todayIsoDate,
} from './commercialHelpers.ts';

// ============================================================================
// BUDGETS & BUDGET VS ACTUAL
// ============================================================================

export async function getBudgetMatrix(tx: Transaction, companyId: number, fiscalYear: number) {
  if (!Number.isInteger(fiscalYear) || fiscalYear < 1990 || fiscalYear > 2150) {
    throw new AccountingError(400, 'Invalid fiscalYear');
  }

  const accts = await tx.query<{
    id: number;
    code: string | null;
    name: string;
    account_type: string;
  }>(
    `SELECT id, code, name, account_type
       FROM accounts
      WHERE company_id = $1 AND is_active = TRUE
        AND account_type IN ('Income', 'OtherIncome', 'CostOfGoodsSold', 'Expense', 'OtherExpense')
      ORDER BY code ASC NULLS LAST, name ASC`,
    [companyId]
  );

  const bRes = await tx.query<{
    account_id: number;
    fiscal_month: number;
    amount: string;
  }>(
    `SELECT account_id, fiscal_month, amount::text
       FROM budgets
      WHERE company_id = $1 AND fiscal_year = $2 AND class_id IS NULL`,
    [companyId, fiscalYear]
  );

  const byAcctMonth = new Map<string, bigint>();
  for (const r of bRes.rows) {
    byAcctMonth.set(`${r.account_id}-${r.fiscal_month}`, parseDecimal4(r.amount));
  }

  const rows = accts.rows.map(a => {
    const months: number[] = [];
    let annualTotal4 = 0n;
    for (let m = 1; m <= 12; m++) {
      const val4 = byAcctMonth.get(`${a.id}-${m}`) ?? 0n;
      annualTotal4 += val4;
      months.push(toMoneyNumber(val4));
    }
    return {
      accountId: Number(a.id),
      code: a.code || '',
      name: a.name,
      accountType: a.account_type,
      months,
      annualTotal: toMoneyNumber(annualTotal4),
    };
  });

  return { fiscalYear, rows };
}

export async function upsertBudgetEntries(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  fiscalYear: number,
  entries: Array<{ accountId: number; fiscalMonth: number; amount: string | number }>
) {
  if (!Number.isInteger(fiscalYear) || fiscalYear < 1990 || fiscalYear > 2150) {
    throw new AccountingError(400, 'Invalid fiscalYear');
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new AccountingError(400, 'At least one budget entry is required');
  }

  for (const e of entries) {
    const month = Number(e.fiscalMonth);
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new AccountingError(400, `Invalid fiscalMonth: ${e.fiscalMonth}`);
    }
    const amt4 = parseDecimal4(e.amount);
    await tx.query(
      `INSERT INTO budgets (company_id, account_id, fiscal_year, fiscal_month, amount, class_id)
       VALUES ($1, $2, $3, $4, $5::NUMERIC(19,4), NULL)
       ON CONFLICT (company_id, account_id, fiscal_year, fiscal_month, COALESCE(class_id, 0))
       DO UPDATE SET amount = EXCLUDED.amount, updated_at = NOW()`,
      [companyId, Number(e.accountId), fiscalYear, month, formatDecimal4(amt4)]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'BUDGET_UPDATED',
    tableName: 'budgets',
    recordId: fiscalYear,
    newValues: { fiscalYear, entriesUpdated: entries.length },
  });

  return getBudgetMatrix(tx, companyId, fiscalYear);
}

export async function getBudgetVsActualReport(
  tx: Transaction,
  companyId: number,
  fiscalYear: number,
  startMonth = 1,
  endMonth = 12
) {
  const sMonth = Math.max(1, Math.min(12, Number(startMonth)));
  const eMonth = Math.max(sMonth, Math.min(12, Number(endMonth)));
  const startDate = `${fiscalYear}-${String(sMonth).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(fiscalYear, eMonth, 0)).getUTCDate();
  const endDate = `${fiscalYear}-${String(eMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

  const [bRes, aRes] = await Promise.all([
    tx.query<{
      account_id: number;
      code: string | null;
      name: string;
      account_type: string;
      budget_total: string;
    }>(
      `SELECT a.id AS account_id, a.code, a.name, a.account_type,
              COALESCE(SUM(b.amount), 0)::NUMERIC(19,4)::text AS budget_total
         FROM accounts a
         LEFT JOIN budgets b
           ON b.company_id = a.company_id
          AND b.account_id = a.id
          AND b.fiscal_year = $2
          AND b.fiscal_month BETWEEN $3 AND $4
          AND b.class_id IS NULL
        WHERE a.company_id = $1 AND a.is_active = TRUE
          AND a.account_type IN ('Income', 'OtherIncome', 'CostOfGoodsSold', 'Expense', 'OtherExpense')
        GROUP BY a.id, a.code, a.name, a.account_type
        ORDER BY a.code ASC NULLS LAST, a.name ASC`,
      [companyId, fiscalYear, sMonth, eMonth]
    ),
    tx.query<{
      account_id: number;
      debit_sum: string;
      credit_sum: string;
    }>(
      `SELECT l.account_id,
              COALESCE(SUM(l.debit), 0)::NUMERIC(19,4)::text AS debit_sum,
              COALESCE(SUM(l.credit), 0)::NUMERIC(19,4)::text AS credit_sum
         FROM journal_lines l
         JOIN journal_transactions t
           ON t.company_id = l.company_id AND t.id = l.transaction_id
        WHERE l.company_id = $1
          AND t.is_posted = TRUE
          AND l.basis IN ('both', 'accrual')
          AND t.txn_date BETWEEN $2::DATE AND $3::DATE
        GROUP BY l.account_id`,
      [companyId, startDate, endDate]
    ),
  ]);

  const actualMap = new Map<number, { d4: bigint; c4: bigint }>();
  for (const r of aRes.rows) {
    actualMap.set(Number(r.account_id), {
      d4: parseDecimal4(r.debit_sum),
      c4: parseDecimal4(r.credit_sum),
    });
  }

  let totalBudgetIncome4 = 0n;
  let totalActualIncome4 = 0n;
  let totalBudgetExpense4 = 0n;
  let totalActualExpense4 = 0n;

  const lines = bRes.rows.map(r => {
    const aid = Number(r.account_id);
    const budget4 = parseDecimal4(r.budget_total);
    const sums = actualMap.get(aid) ?? { d4: 0n, c4: 0n };
    const isIncome = r.account_type === 'Income' || r.account_type === 'OtherIncome';
    const actual4 = isIncome ? sums.c4 - sums.d4 : sums.d4 - sums.c4;
    const variance4 = actual4 - budget4;

    if (isIncome) {
      totalBudgetIncome4 += budget4;
      totalActualIncome4 += actual4;
    } else {
      totalBudgetExpense4 += budget4;
      totalActualExpense4 += actual4;
    }

    return {
      accountId: aid,
      code: r.code || '',
      name: r.name,
      accountType: r.account_type,
      budget: toMoneyNumber(budget4),
      actual: toMoneyNumber(actual4),
      variance: toMoneyNumber(variance4),
      favorable: isIncome ? variance4 >= 0n : variance4 <= 0n,
    };
  });

  return {
    fiscalYear,
    startMonth: sMonth,
    endMonth: eMonth,
    startDate,
    endDate,
    lines,
    summary: {
      budgetedRevenue: toMoneyNumber(totalBudgetIncome4),
      actualRevenue: toMoneyNumber(totalActualIncome4),
      budgetedExpenses: toMoneyNumber(totalBudgetExpense4),
      actualExpenses: toMoneyNumber(totalActualExpense4),
      budgetedNetIncome: toMoneyNumber(totalBudgetIncome4 - totalBudgetExpense4),
      actualNetIncome: toMoneyNumber(totalActualIncome4 - totalActualExpense4),
    },
  };
}

// ============================================================================
// TAX REPORTING & CATEGORY MAPPINGS
// ============================================================================

export async function listTaxMappings(tx: Transaction, companyId: number) {
  const res = await tx.query<any>(
    `SELECT m.id, m.account_id, a.code AS account_code, a.name AS account_name,
            a.account_type, m.tax_line
       FROM tax_category_mappings m
       JOIN accounts a ON a.company_id = m.company_id AND a.id = m.account_id
      WHERE m.company_id = $1
      ORDER BY a.code ASC NULLS LAST, m.id ASC`,
    [companyId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    accountId: Number(r.account_id),
    accountCode: r.account_code || '',
    accountName: r.account_name,
    accountType: r.account_type,
    taxLine: r.tax_line,
  }));
}

export async function upsertTaxMapping(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { accountId: number; taxLine: string }
) {
  const accountId = Number(input.accountId);
  const taxLine = String(input.taxLine || '').trim();
  if (!taxLine) throw new AccountingError(400, 'taxLine is required');

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO tax_category_mappings (company_id, account_id, tax_line)
     VALUES ($1, $2, $3)
     ON CONFLICT (company_id, account_id)
     DO UPDATE SET tax_line = EXCLUDED.tax_line
     RETURNING id`,
    [companyId, accountId, taxLine]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'TAX_MAPPING_UPSERTED',
    tableName: 'tax_category_mappings',
    recordId: Number(ins.rows[0].id),
    newValues: { accountId, taxLine },
  });

  const all = await listTaxMappings(tx, companyId);
  return all.find(m => m.accountId === accountId)!;
}

export async function getTaxSummaryReport(
  tx: Transaction,
  companyId: number,
  startDate?: string,
  endDate?: string
) {
  const end = endDate ? assertIsoDate(endDate, 'endDate') : todayIsoDate();
  const start = startDate ? assertIsoDate(startDate, 'startDate') : `${end.slice(0, 4)}-01-01`;

  const [invAgg, cmAgg, billTaxAgg, taxLiabilityGl, mappings] = await Promise.all([
    tx.query<{
      gross_sales: string;
      taxable_sales: string;
      output_tax: string;
      invoice_count: string;
    }>(
      `SELECT COALESCE(SUM(i.subtotal), 0)::NUMERIC(19,4)::text AS gross_sales,
              COALESCE((
                SELECT SUM(il.amount)
                  FROM invoice_lines il
                  JOIN invoices i2 ON i2.company_id = il.company_id AND i2.id = il.invoice_id
                 WHERE il.company_id = $1 AND il.taxable = TRUE
                   AND i2.status <> 'voided' AND i2.invoice_date BETWEEN $2::DATE AND $3::DATE
              ), 0)::NUMERIC(19,4)::text AS taxable_sales,
              COALESCE(SUM(i.tax_amount), 0)::NUMERIC(19,4)::text AS output_tax,
              COUNT(*)::text AS invoice_count
         FROM invoices i
        WHERE i.company_id = $1 AND i.status <> 'voided' AND i.invoice_date BETWEEN $2::DATE AND $3::DATE`,
      [companyId, start, end]
    ),
    tx.query<{ credit_tax: string }>(
      `SELECT COALESCE(SUM(tax_amount), 0)::NUMERIC(19,4)::text AS credit_tax
         FROM credit_memos
        WHERE company_id = $1 AND credit_date BETWEEN $2::DATE AND $3::DATE`,
      [companyId, start, end]
    ),
    tx.query<{ use_tax_accrued: string }>(
      `SELECT COALESCE(SUM(bl.amount * bl.use_tax_rate / 100.0), 0)::NUMERIC(19,4)::text AS use_tax_accrued
         FROM bill_lines bl
         JOIN bills b ON b.company_id = bl.company_id AND b.id = bl.bill_id
        WHERE bl.company_id = $1 AND b.status <> 'voided' AND b.bill_date BETWEEN $2::DATE AND $3::DATE`,
      [companyId, start, end]
    ),
    tx.query<{ balance: string }>(
      `SELECT COALESCE(SUM(a.balance), 0)::NUMERIC(19,4)::text AS balance
         FROM accounts a
        WHERE a.company_id = $1 AND (a.code = '2200' OR LOWER(a.name) LIKE '%tax%')`,
      [companyId]
    ),
    listTaxMappings(tx, companyId),
  ]);

  const gross4 = parseDecimal4(invAgg.rows[0].gross_sales);
  const taxable4 = parseDecimal4(invAgg.rows[0].taxable_sales);
  const exempt4 = gross4 >= taxable4 ? gross4 - taxable4 : 0n;
  const outputTax4 = parseDecimal4(invAgg.rows[0].output_tax);
  const creditTax4 = parseDecimal4(cmAgg.rows[0].credit_tax);
  const useTax4 = parseDecimal4(billTaxAgg.rows[0].use_tax_accrued);
  const netTaxRemittance4 = outputTax4 - creditTax4 + useTax4;
  const glTaxLiability4 = parseDecimal4(taxLiabilityGl.rows[0].balance);

  return {
    startDate: start,
    endDate: end,
    invoiceCount: Number(invAgg.rows[0].invoice_count),
    grossSales: toMoneyNumber(gross4),
    taxableSales: toMoneyNumber(taxable4),
    exemptSales: toMoneyNumber(exempt4),
    outputVatCollected: toMoneyNumber(outputTax4),
    creditMemoVatReversed: toMoneyNumber(creditTax4),
    purchaseUseTaxAccrued: toMoneyNumber(useTax4),
    netTaxPayableForPeriod: toMoneyNumber(netTaxRemittance4),
    glTaxLiabilityBalance: toMoneyNumber(glTaxLiability4),
    mappings,
  };
}

// ============================================================================
// FOREIGN EXCHANGE RATES
// ============================================================================

export async function listExchangeRates(tx: Transaction, companyId: number) {
  const res = await tx.query<any>(
    `SELECT id, from_currency, to_currency, rate_date::text, rate::text, source, created_at::text
       FROM exchange_rates
      WHERE company_id = $1
      ORDER BY rate_date DESC, from_currency ASC, id DESC`,
    [companyId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    fromCurrency: r.from_currency,
    toCurrency: r.to_currency,
    rateDate: r.rate_date,
    rate: Number(r.rate),
    rateStr: r.rate,
    source: r.source,
    createdAt: r.created_at,
  }));
}

export async function upsertExchangeRate(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    fromCurrency: string;
    toCurrency?: string;
    rateDate?: string;
    rate: string | number;
    source?: string;
  }
) {
  const compRes = await tx.query<{ base_currency: string }>(`SELECT base_currency FROM companies WHERE id = $1`, [
    companyId,
  ]);
  const baseCurrency = compRes.rows[0]?.base_currency || 'MWK';
  const fromCur = String(input.fromCurrency || '').trim().toUpperCase().slice(0, 3);
  const toCur = String(input.toCurrency || baseCurrency).trim().toUpperCase().slice(0, 3);
  if (fromCur.length !== 3 || toCur.length !== 3 || fromCur === toCur) {
    throw new AccountingError(400, 'fromCurrency and toCurrency must be distinct 3-letter ISO currency codes');
  }
  const rateDate = input.rateDate ? assertIsoDate(input.rateDate, 'rateDate') : todayIsoDate();
  const rate6 = parseDecimal6(input.rate);
  if (rate6 <= 0n) throw new AccountingError(400, 'Exchange rate must be greater than zero');

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO exchange_rates (company_id, from_currency, to_currency, rate_date, rate, source, created_by)
     VALUES ($1, $2, $3, $4::DATE, $5::NUMERIC(19,6), $6, $7)
     ON CONFLICT (company_id, from_currency, to_currency, rate_date)
     DO UPDATE SET rate = EXCLUDED.rate, source = EXCLUDED.source
     RETURNING id`,
    [companyId, fromCur, toCur, rateDate, formatDecimal6(rate6), input.source?.trim() || 'manual', actor.userId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'EXCHANGE_RATE_UPSERTED',
    tableName: 'exchange_rates',
    recordId: Number(ins.rows[0].id),
    newValues: { fromCurrency: fromCur, toCurrency: toCur, rateDate, rate: formatDecimal6(rate6) },
  });

  const all = await listExchangeRates(tx, companyId);
  return all.find(r => r.id === Number(ins.rows[0].id))!;
}

// ============================================================================
// SAVED REPORTS
// ============================================================================

export async function listSavedReports(tx: Transaction, companyId: number) {
  const res = await tx.query<any>(
    `SELECT id, name, report_type, parameters, created_at::text, last_run_at::text
       FROM saved_reports
      WHERE company_id = $1
      ORDER BY created_at DESC, id DESC`,
    [companyId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    name: r.name,
    reportType: r.report_type,
    parameters: r.parameters || {},
    createdAt: r.created_at,
    lastRunAt: r.last_run_at,
  }));
}

export async function createSavedReport(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { name: string; reportType: string; parameters?: Record<string, any> }
) {
  const name = String(input.name || '').trim();
  const reportType = String(input.reportType || '').trim();
  const allowed = [
    'trial_balance',
    'profit_and_loss',
    'balance_sheet',
    'cash_flow',
    'ar_aging',
    'ap_aging',
    'budget_vs_actual',
    'tax_summary',
  ];
  if (!name) throw new AccountingError(400, 'Saved report name is required');
  if (!allowed.includes(reportType)) {
    throw new AccountingError(400, `Unsupported reportType "${reportType}"`);
  }

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO saved_reports (company_id, name, report_type, parameters, created_by)
     VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id`,
    [companyId, name, reportType, JSON.stringify(input.parameters || {}), actor.userId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SAVED_REPORT_CREATED',
    tableName: 'saved_reports',
    recordId: Number(ins.rows[0].id),
    newValues: { name, reportType },
  });

  const all = await listSavedReports(tx, companyId);
  return all.find(r => r.id === Number(ins.rows[0].id))!;
}

export async function deleteSavedReport(tx: Transaction, companyId: number, reportId: number) {
  const del = await tx.query(`DELETE FROM saved_reports WHERE company_id = $1 AND id = $2 RETURNING id`, [
    companyId,
    reportId,
  ]);
  if (del.rows.length === 0) throw new AccountingError(404, 'Saved report not found');
  return { deletedId: reportId };
}

export async function runSavedReport(tx: Transaction, companyId: number, reportId: number) {
  const rRes = await tx.query<{ id: number; name: string; report_type: string; parameters: any }>(
    `SELECT id, name, report_type, parameters FROM saved_reports WHERE company_id = $1 AND id = $2`,
    [companyId, reportId]
  );
  if (rRes.rows.length === 0) throw new AccountingError(404, 'Saved report not found');
  const rep = rRes.rows[0];
  const p = rep.parameters || {};
  const today = todayIsoDate();
  const yearStart = `${today.slice(0, 4)}-01-01`;

  let output: any;
  switch (rep.report_type) {
    case 'trial_balance':
      output = await getTrialBalance(tx, companyId, { asOfDate: p.asOfDate || today });
      break;
    case 'profit_and_loss':
      output = await getProfitAndLoss(tx, companyId, { startDate: p.startDate || yearStart, endDate: p.endDate || today });
      break;
    case 'balance_sheet':
      output = await getBalanceSheet(tx, companyId, { asOfDate: p.asOfDate || today });
      break;
    case 'cash_flow':
      output = await getCashFlowStatement(tx, companyId, { startDate: p.startDate || yearStart, endDate: p.endDate || today });
      break;
    case 'ar_aging':
      output = await getArAgingReport(tx, companyId, p.asOfDate || today);
      break;
    case 'ap_aging':
      output = await getApAgingReport(tx, companyId, p.asOfDate || today);
      break;
    case 'budget_vs_actual':
      output = await getBudgetVsActualReport(
        tx,
        companyId,
        Number(p.fiscalYear || today.slice(0, 4)),
        Number(p.startMonth || 1),
        Number(p.endMonth || 12)
      );
      break;
    case 'tax_summary':
      output = await getTaxSummaryReport(tx, companyId, p.startDate || yearStart, p.endDate || today);
      break;
    default:
      throw new AccountingError(400, `Unsupported reportType ${rep.report_type}`);
  }

  await tx.query(`UPDATE saved_reports SET last_run_at = NOW(), updated_at = NOW() WHERE company_id = $1 AND id = $2`, [
    companyId,
    reportId,
  ]);

  return {
    report: {
      id: Number(rep.id),
      name: rep.name,
      reportType: rep.report_type,
      parameters: p,
    },
    output,
  };
}

// ============================================================================
// FINANCIAL ANALYTICS & CASH REPORTING DASHBOARD
// ============================================================================

export async function getFinancialAnalyticsDashboard(
  tx: Transaction,
  companyId: number,
  range: { startDate?: string; endDate?: string } = {}
) {
  const today = todayIsoDate();
  const isoRe = /^\d{4}-\d{2}-\d{2}$/;
  const yearStart = range.startDate && isoRe.test(range.startDate) ? range.startDate : `${today.slice(0, 4)}-01-01`;
  const rangeEnd = range.endDate && isoRe.test(range.endDate) ? range.endDate : today;
  const agingAsOf = rangeEnd < today ? rangeEnd : today;

  const [
    pnl,
    arAging,
    apAging,
    cashAccounts,
    monthlyTrend,
    topCustomers,
    topVendors,
    ledgerCheckRes,
    pipelineRes,
    unpaidInvoicesRes,
    latestUnpaidInvoiceRes,
    topProductsRes,
    recentInvoicesRes,
    recentSalesOrdersRes,
    recentQuotesRes,
  ] = await Promise.all([
    getProfitAndLoss(tx, companyId, { startDate: yearStart, endDate: rangeEnd }),
    getArAgingReport(tx, companyId, agingAsOf),
    getApAgingReport(tx, companyId, agingAsOf),
    tx.query<{ id: number; code: string | null; name: string; account_type: string; detail_type: string; bank_kind: string | null; balance: string }>(
      `SELECT a.id, a.code, a.name, a.account_type, a.detail_type, a.bank_kind, COALESCE(a.balance, 0)::NUMERIC(19,4)::text AS balance
         FROM accounts a
        WHERE a.company_id = $1 AND a.is_active = TRUE AND a.account_type IN ('Bank', 'CreditCard')
        ORDER BY a.code ASC NULLS LAST`,
      [companyId]
    ),
    tx.query<{
      ym: string;
      revenue: string;
      expenses: string;
    }>(
      `SELECT TO_CHAR(t.txn_date, 'YYYY-MM') AS ym,
              COALESCE(SUM(CASE WHEN a.account_type IN ('Income', 'OtherIncome') THEN (l.credit - l.debit) ELSE 0 END), 0)::NUMERIC(19,4)::text AS revenue,
              COALESCE(SUM(CASE WHEN a.account_type IN ('CostOfGoodsSold', 'Expense', 'OtherExpense') THEN (l.debit - l.credit) ELSE 0 END), 0)::NUMERIC(19,4)::text AS expenses
         FROM journal_lines l
         JOIN journal_transactions t ON t.company_id = l.company_id AND t.id = l.transaction_id
         JOIN accounts a ON a.company_id = l.company_id AND a.id = l.account_id
        WHERE l.company_id = $1 AND t.is_posted = TRUE AND t.txn_date >= $2::DATE AND t.txn_date <= $3::DATE
        GROUP BY TO_CHAR(t.txn_date, 'YYYY-MM')
        ORDER BY ym ASC`,
      [companyId, yearStart, rangeEnd]
    ),
    tx.query<{ id: number; company_name: string; balance: string }>(
      `SELECT id, company_name, balance::text FROM customers WHERE company_id = $1 AND balance > 0 ORDER BY balance DESC LIMIT 5`,
      [companyId]
    ),
    tx.query<{ id: number; company_name: string; balance: string }>(
      `SELECT id, company_name, balance::text FROM vendors WHERE company_id = $1 AND balance > 0 ORDER BY balance DESC LIMIT 5`,
      [companyId]
    ),
    tx.query<{ total_debit: string; total_credit: string }>(
      `SELECT COALESCE(SUM(l.debit), 0)::NUMERIC(19,4)::text AS total_debit,
              COALESCE(SUM(l.credit), 0)::NUMERIC(19,4)::text AS total_credit
         FROM journal_lines l
         JOIN journal_transactions t ON t.company_id = l.company_id AND t.id = l.transaction_id
        WHERE l.company_id = $1
          AND t.is_posted = TRUE
          AND l.basis IN ('both', 'accrual')`,
      [companyId]
    ).catch(() => ({ rows: [{ total_debit: '0', total_credit: '0' }] })),
    tx.query<{ quoted: number; in_production: number; delivered: number }>(
      `SELECT
         (SELECT COUNT(*)::int FROM quotes
           WHERE company_id = $1 AND status IN ('draft', 'sent', 'accepted')) AS quoted,
         ((SELECT COUNT(*)::int FROM work_orders
            WHERE company_id = $1 AND status IN ('pending', 'scheduled', 'in_production', 'qc', 'ready', 'partially_delivered'))
          + (SELECT COUNT(*)::int FROM printing_jobs
              WHERE company_id = $1 AND status IN ('queued', 'in_production', 'finishing', 'qc_pending'))) AS in_production,
         (SELECT COUNT(*)::int FROM delivery_notes
           WHERE company_id = $1 AND status = 'delivered'
             AND COALESCE(delivered_at::DATE, dispatch_date) >= $2::DATE
             AND COALESCE(delivered_at::DATE, dispatch_date) <= $3::DATE) AS delivered`,
      [companyId, yearStart, rangeEnd]
    ).catch(() => ({ rows: [{ quoted: 0, in_production: 0, delivered: 0 }] })),
    tx.query<{
      unpaid_count: number;
      overdue_count: number;
      unpaid_total: string;
      overdue_total: string;
    }>(
      `SELECT
         COUNT(*)::int AS unpaid_count,
         COUNT(*) FILTER (WHERE status = 'overdue' OR due_date < $2::DATE)::int AS overdue_count,
         COALESCE(SUM(balance_due), 0)::NUMERIC(19,4)::text AS unpaid_total,
         COALESCE(SUM(balance_due) FILTER (WHERE status = 'overdue' OR due_date < $2::DATE), 0)::NUMERIC(19,4)::text AS overdue_total
       FROM invoices
       WHERE company_id = $1
         AND is_sales_receipt = FALSE
         AND status NOT IN ('paid', 'voided', 'cancelled', 'written_off')
         AND balance_due > 0`,
      [companyId, today]
    ),
    tx.query<{
      invoice_number: string;
      customer_name: string;
      balance_due: string;
      invoice_date: string;
      due_date: string;
      status: string;
    }>(
      `SELECT i.invoice_number, c.company_name AS customer_name,
              i.balance_due::text AS balance_due,
              i.invoice_date::text AS invoice_date,
              i.due_date::text AS due_date, i.status
         FROM invoices i
         JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
        WHERE i.company_id = $1
          AND i.is_sales_receipt = FALSE
          AND i.status NOT IN ('paid', 'voided', 'cancelled', 'written_off')
          AND i.balance_due > 0
        ORDER BY i.invoice_date DESC, i.id DESC
        LIMIT 1`,
      [companyId]
    ),
    tx.query<{
      product_key: string;
      name: string;
      sku: string | null;
      total_qty: string;
      total_amount: string;
    }>(
      `WITH line_activity AS (
         SELECT
           COALESCE('item:' || il.item_id::text, 'desc:' || LOWER(BTRIM(COALESCE(il.description, '')))) AS product_key,
           COALESCE(NULLIF(BTRIM(ii.name), ''), NULLIF(BTRIM(il.description), ''), 'Item') AS name,
           NULLIF(BTRIM(ii.sku), '') AS sku,
           COALESCE(il.quantity, 0)::NUMERIC(19,6) AS qty,
           COALESCE(il.amount, 0)::NUMERIC(19,4) AS amt
         FROM invoice_lines il
         JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
         LEFT JOIN inventory_items ii ON ii.company_id = il.company_id AND ii.id = il.item_id
         WHERE il.company_id = $1
           AND i.status NOT IN ('voided', 'cancelled', 'written_off')
           AND i.invoice_date >= $2::DATE
           AND i.invoice_date <= $3::DATE
           AND COALESCE(il.quantity, 0) > 0
         UNION ALL
         SELECT
           COALESCE('item:' || sol.item_id::text, 'desc:' || LOWER(BTRIM(COALESCE(sol.description, '')))) AS product_key,
           COALESCE(NULLIF(BTRIM(ii.name), ''), NULLIF(BTRIM(sol.description), ''), 'Item') AS name,
           NULLIF(BTRIM(ii.sku), '') AS sku,
           GREATEST(0, (COALESCE(sol.quantity, 0) - COALESCE(sol.qty_cancelled, 0)) - COALESCE(sol.qty_invoiced, 0))::NUMERIC(19,6) AS qty,
           (GREATEST(0, (COALESCE(sol.quantity, 0) - COALESCE(sol.qty_cancelled, 0)) - COALESCE(sol.qty_invoiced, 0)) * COALESCE(sol.rate, 0))::NUMERIC(19,4) AS amt
         FROM sales_order_lines sol
         JOIN sales_orders so ON so.company_id = sol.company_id AND so.id = sol.sales_order_id
         LEFT JOIN inventory_items ii ON ii.company_id = sol.company_id AND ii.id = sol.item_id
         WHERE sol.company_id = $1
           AND so.status NOT IN ('cancelled', 'draft')
           AND so.order_date >= $2::DATE
           AND so.order_date <= $3::DATE
           AND GREATEST(0, (COALESCE(sol.quantity, 0) - COALESCE(sol.qty_cancelled, 0)) - COALESCE(sol.qty_invoiced, 0)) > 0
       )
       SELECT
         product_key,
         MAX(name) AS name,
         MAX(sku) AS sku,
         SUM(qty)::NUMERIC(19,6)::text AS total_qty,
         SUM(amt)::NUMERIC(19,4)::text AS total_amount
       FROM line_activity
       GROUP BY product_key
       ORDER BY SUM(qty) DESC, SUM(amt) DESC
       LIMIT 8`,
      [companyId, yearStart, rangeEnd]
    ).catch(() => ({ rows: [] })),
    tx.query<{
      id: number;
      invoice_number: string;
      customer_name: string;
      invoice_date: string;
      due_date: string | null;
      status: string;
      total: string;
      balance_due: string;
    }>(
      `SELECT i.id, i.invoice_number, c.company_name AS customer_name,
              i.invoice_date::text AS invoice_date,
              i.due_date::text AS due_date,
              i.status,
              COALESCE(i.total, 0)::NUMERIC(19,4)::text AS total,
              COALESCE(i.balance_due, 0)::NUMERIC(19,4)::text AS balance_due
         FROM invoices i
         JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
        WHERE i.company_id = $1
          AND i.is_sales_receipt = FALSE
        ORDER BY i.invoice_date DESC, i.id DESC
        LIMIT 6`,
      [companyId]
    ).catch(() => ({ rows: [] })),
    tx.query<{
      id: number;
      sales_order_number: string;
      customer_name: string;
      order_date: string;
      status: string;
      total: string;
    }>(
      `SELECT so.id, so.sales_order_number,
              COALESCE(c.company_name, 'Customer') AS customer_name,
              so.order_date::text AS order_date,
              so.status,
              COALESCE(so.total, 0)::NUMERIC(19,4)::text AS total
         FROM sales_orders so
         LEFT JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
        WHERE so.company_id = $1
        ORDER BY so.order_date DESC, so.id DESC
        LIMIT 6`,
      [companyId]
    ).catch(() => ({ rows: [] })),
    tx.query<{
      id: number;
      quote_number: string;
      customer_name: string;
      title: string | null;
      valid_until: string | null;
      status: string;
      total: string;
      created_at: string;
    }>(
      `SELECT q.id, q.quote_number,
              COALESCE(c.company_name, 'Customer') AS customer_name,
              q.title,
              q.valid_until::text AS valid_until,
              q.status,
              COALESCE(q.total, 0)::NUMERIC(19,4)::text AS total,
              q.created_at::text AS created_at
         FROM quotes q
         LEFT JOIN customers c ON c.company_id = q.company_id AND c.id = q.customer_id
        WHERE q.company_id = $1
        ORDER BY q.created_at DESC, q.id DESC
        LIMIT 6`,
      [companyId]
    ).catch(() => ({ rows: [] })),
  ]);

  let bankCash4 = 0n;
  let totalCash4 = 0n;
  let totalBank4 = 0n;
  let totalMobileMoney4 = 0n;
  let ccLiability4 = 0n;
  const cashAccountList = cashAccounts.rows.map(c => {
    const b4 = parseDecimal4(c.balance);
    const category =
      c.account_type === 'CreditCard'
        ? 'credit_card'
        : c.bank_kind === 'cash' || c.detail_type === 'cash'
          ? 'cash'
          : c.bank_kind === 'mobile_money' || c.detail_type === 'mobile_money'
            ? 'mobile_money'
            : 'bank';
    if (c.account_type === 'Bank') {
      bankCash4 += b4;
      if (category === 'cash') totalCash4 += b4;
      else if (category === 'mobile_money') totalMobileMoney4 += b4;
      else totalBank4 += b4;
    } else {
      ccLiability4 += b4;
    }
    return {
      accountId: Number(c.id),
      code: c.code || '',
      name: c.name,
      accountType: c.account_type,
      detailType: c.detail_type,
      bankKind: c.bank_kind,
      accountCategory: category,
      balance: toMoneyNumber(b4),
    };
  });

  const rev4 = parseDecimal4(pnl.totals.totalIncome);
  const net4 = parseDecimal4(pnl.totals.netIncome);
  const netMarginPct = rev4 > 0n ? Number(((Number(net4) / Number(rev4)) * 100).toFixed(2)) : 0;

  const glRow = ledgerCheckRes.rows[0];
  const glDr4 = parseDecimal4(glRow?.total_debit ?? '0');
  const glCr4 = parseDecimal4(glRow?.total_credit ?? '0');
  const glDiff4 = glDr4 - glCr4;
  const ledgerBalanced = glDiff4 === 0n;

  const pipeRow = pipelineRes.rows[0] ?? { quoted: 0, in_production: 0, delivered: 0 };
  const unpaidInvRow = unpaidInvoicesRes.rows[0] ?? {
    unpaid_count: 0,
    overdue_count: 0,
    unpaid_total: '0',
    overdue_total: '0',
  };

  return {
    asOfDate: agingAsOf,
    period: { startDate: yearStart, endDate: rangeEnd },
    ledgerBalanced,
    ledgerVariance: toMoneyNumber(glDiff4),
    pipeline: {
      quoted: Number(pipeRow.quoted || 0),
      inProduction: Number(pipeRow.in_production || 0),
      delivered: Number(pipeRow.delivered || 0),
    },
    kpis: {
      ytdRevenue: toMoneyNumber(rev4),
      ytdCogs: toMoneyNumber(parseDecimal4(pnl.totals.totalCogs)),
      ytdExpenses: toMoneyNumber(parseDecimal4(pnl.totals.totalExpenses)),
      ytdNetIncome: toMoneyNumber(net4),
      netProfitMarginPct: netMarginPct,
      totalCash: toMoneyNumber(totalCash4),
      totalBank: toMoneyNumber(totalBank4),
      totalMobileMoney: toMoneyNumber(totalMobileMoney4),
      totalBusinessFunds: toMoneyNumber(bankCash4),
      totalBankCash: toMoneyNumber(bankCash4),
      creditCardDebt: toMoneyNumber(ccLiability4),
      netLiquidCash: toMoneyNumber(bankCash4 - ccLiability4),
      totalArOutstanding: arAging.totals.total,
      totalApOutstanding: apAging.totals.total,
      unpaidInvoicesTotal: toMoneyNumber(parseDecimal4(unpaidInvRow.unpaid_total)),
      unpaidInvoicesCount: Number(unpaidInvRow.unpaid_count || 0),
      overdueInvoicesCount: Number(unpaidInvRow.overdue_count || 0),
      overdueInvoicesTotal: toMoneyNumber(parseDecimal4(unpaidInvRow.overdue_total)),
    },
    cashAccounts: cashAccountList,
    arAgingTotals: arAging.totals,
    apAgingTotals: apAging.totals,
    monthlyTrend: monthlyTrend.rows.map(m => ({
      month: m.ym,
      revenue: toMoneyNumber(parseDecimal4(m.revenue)),
      expenses: toMoneyNumber(parseDecimal4(m.expenses)),
    })),
    topDebtors: topCustomers.rows.map(c => ({
      customerId: Number(c.id),
      name: c.company_name,
      balance: toMoneyNumber(parseDecimal4(c.balance)),
    })),
    topCreditors: topVendors.rows.map(v => ({
      vendorId: Number(v.id),
      name: v.company_name,
      balance: toMoneyNumber(parseDecimal4(v.balance)),
    })),
    latestUnpaidInvoice: (() => {
      const r = latestUnpaidInvoiceRes.rows[0];
      if (!r) return null;
      return {
        invoiceNumber: r.invoice_number,
        customerName: r.customer_name,
        balanceDue: toMoneyNumber(parseDecimal4(r.balance_due)),
        invoiceDate: r.invoice_date,
        dueDate: r.due_date,
        status: r.status,
      };
    })(),
    topProducts: topProductsRes.rows.map(p => ({
      key: p.product_key,
      name: p.name,
      sku: p.sku || null,
      quantity: Number(p.total_qty || 0),
      amount: toMoneyNumber(parseDecimal4(p.total_amount)),
    })),
    recentDocuments: {
      invoices: recentInvoicesRes.rows.map(r => ({
        id: Number(r.id),
        number: r.invoice_number,
        customerName: r.customer_name,
        date: r.invoice_date,
        dueDate: r.due_date,
        status: r.status,
        total: toMoneyNumber(parseDecimal4(r.total)),
        balanceDue: toMoneyNumber(parseDecimal4(r.balance_due)),
      })),
      salesOrders: recentSalesOrdersRes.rows.map(r => ({
        id: Number(r.id),
        number: r.sales_order_number,
        customerName: r.customer_name,
        date: r.order_date,
        status: r.status,
        total: toMoneyNumber(parseDecimal4(r.total)),
      })),
      quotes: recentQuotesRes.rows.map(r => ({
        id: Number(r.id),
        number: r.quote_number,
        customerName: r.customer_name,
        title: r.title,
        date: r.created_at ? r.created_at.slice(0, 10) : '',
        validUntil: r.valid_until,
        status: r.status,
        total: toMoneyNumber(parseDecimal4(r.total)),
      })),
    },
  };
}
