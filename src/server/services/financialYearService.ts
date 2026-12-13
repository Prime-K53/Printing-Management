import { Transaction } from '@electric-sql/pglite';
import { SqlExecutor } from '../../../db/migrator.ts';
import { writeAuditLog } from '../audit.ts';
import { parseDecimal4, toMoneyNumber } from '../lib/decimal.ts';
import { AccountingError, ActorContext } from './accountingEngine.ts';
import { assertIsoDate } from './commercialHelpers.ts';

export type FinancialYearStatus = 'open' | 'soft_closed' | 'closed';

export interface FinancialYearStats {
  invoiceCount: number;
  billCount: number;
  journalCount: number;
  revenueTotal: number;
  expenseTotal: number;
  netIncome: number;
}

export interface FinancialYearRow {
  id: number;
  companyId: number;
  code: string;
  label: string;
  yearNumber: number;
  startDate: string;
  endDate: string;
  status: FinancialYearStatus;
  isCurrent: boolean;
  notes: string | null;
  closingTxnId: number | null;
  closedBy: number | null;
  closedAt: string | null;
  reopenedBy: number | null;
  reopenedAt: string | null;
  createdAt: string;
  updatedAt: string;
  stats: FinancialYearStats;
}

function normalizeStatus(value: unknown, fallback: FinancialYearStatus = 'open'): FinancialYearStatus {
  if (value === undefined || value === null || value === '') return fallback;
  if (value === 'open' || value === 'soft_closed' || value === 'closed') return value;
  throw new AccountingError(400, `Invalid financial year status "${String(value)}"`);
}

function formatSqlDateOnly(raw: string): string {
  return String(raw || '').slice(0, 10);
}

function addMonthsIso(startIso: string, monthsToAdd: number): Date {
  const [y, m, d] = startIso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + monthsToAdd, d));
}

function computeDefaultYearBounds(fiscalYearStartMonth = 1): Array<{
  yearNumber: number;
  code: string;
  label: string;
  startDate: string;
  endDate: string;
  isCurrent: boolean;
  notes: string;
}> {
  const startMonth = Math.max(1, Math.min(12, Math.trunc(fiscalYearStartMonth || 1)));
  const now = new Date();
  const curYear = now.getUTCFullYear();
  const curMonth = now.getUTCMonth() + 1;
  const y2StartYear = curMonth < startMonth ? curYear - 1 : curYear;

  const y2Start = new Date(Date.UTC(y2StartYear, startMonth - 1, 1));
  const y2End = new Date(Date.UTC(y2StartYear + 1, startMonth - 1, 0));
  const y1Start = new Date(Date.UTC(y2StartYear - 1, startMonth - 1, 1));
  const y1End = new Date(Date.UTC(y2StartYear, startMonth - 1, 0));

  const fmt = (dt: Date) => dt.toISOString().slice(0, 10);
  const y1Code =
    startMonth === 1 ? `FY-${y2StartYear - 1}` : `FY-${y2StartYear - 1}-${String(y2StartYear).slice(-2)}`;
  const y2Code =
    startMonth === 1 ? `FY-${y2StartYear}` : `FY-${y2StartYear}-${String(y2StartYear + 1).slice(-2)}`;
  const y1Label =
    startMonth === 1
      ? `Year 1 — FY ${y2StartYear - 1}`
      : `Year 1 — FY ${y2StartYear - 1}/${String(y2StartYear).slice(-2)}`;
  const y2Label =
    startMonth === 1
      ? `Year 2 — FY ${y2StartYear}`
      : `Year 2 — FY ${y2StartYear}/${String(y2StartYear + 1).slice(-2)}`;

  return [
    {
      yearNumber: 1,
      code: y1Code,
      label: y1Label,
      startDate: fmt(y1Start),
      endDate: fmt(y1End),
      isCurrent: false,
      notes: 'Prior comparative financial year',
    },
    {
      yearNumber: 2,
      code: y2Code,
      label: y2Label,
      startDate: fmt(y2Start),
      endDate: fmt(y2End),
      isCurrent: true,
      notes: 'Current active financial year',
    },
  ];
}

export async function seedDefaultFinancialYearsInTx(
  tx: SqlExecutor,
  companyId: number,
  fiscalYearStartMonth = 1
): Promise<void> {
  const existing = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM financial_years WHERE company_id = $1`,
    [companyId]
  );
  if (Number(existing.rows[0]?.cnt ?? 0) > 0) return;

  const years = computeDefaultYearBounds(fiscalYearStartMonth);
  for (const fy of years) {
    await tx.query(
      `INSERT INTO financial_years (
         company_id, code, label, year_number, start_date, end_date, status, is_current, notes
       ) VALUES ($1, $2, $3, $4, $5::DATE, $6::DATE, 'open', $7, $8)`,
      [companyId, fy.code, fy.label, fy.yearNumber, fy.startDate, fy.endDate, fy.isCurrent, fy.notes]
    );
  }
}

async function computeStatsForYears(
  tx: Transaction,
  companyId: number,
  rows: Array<{ id: number; start_date: string; end_date: string }>
): Promise<Map<number, FinancialYearStats>> {
  const map = new Map<number, FinancialYearStats>();
  if (rows.length === 0) return map;

  const [invStats, billStats, jeStats, glStats] = await Promise.all([
    tx.query<{ fy_id: number; cnt: string }>(
      `SELECT fy.id AS fy_id, COUNT(i.id)::text AS cnt
         FROM financial_years fy
         LEFT JOIN invoices i
           ON i.company_id = fy.company_id
          AND i.status <> 'voided'
          AND i.invoice_date BETWEEN fy.start_date AND fy.end_date
        WHERE fy.company_id = $1
        GROUP BY fy.id`,
      [companyId]
    ),
    tx.query<{ fy_id: number; cnt: string }>(
      `SELECT fy.id AS fy_id, COUNT(b.id)::text AS cnt
         FROM financial_years fy
         LEFT JOIN bills b
           ON b.company_id = fy.company_id
          AND b.status <> 'voided'
          AND b.bill_date BETWEEN fy.start_date AND fy.end_date
        WHERE fy.company_id = $1
        GROUP BY fy.id`,
      [companyId]
    ),
    tx.query<{ fy_id: number; cnt: string }>(
      `SELECT fy.id AS fy_id, COUNT(t.id)::text AS cnt
         FROM financial_years fy
         LEFT JOIN journal_transactions t
           ON t.company_id = fy.company_id
          AND t.is_posted = TRUE
          AND t.txn_date BETWEEN fy.start_date AND fy.end_date
        WHERE fy.company_id = $1
        GROUP BY fy.id`,
      [companyId]
    ),
    tx.query<{ fy_id: number; revenue: string; expenses: string }>(
      `SELECT fy.id AS fy_id,
              COALESCE(SUM(CASE WHEN a.account_type IN ('Income', 'OtherIncome') THEN (l.credit - l.debit) ELSE 0 END), 0)::NUMERIC(19,4)::text AS revenue,
              COALESCE(SUM(CASE WHEN a.account_type IN ('CostOfGoodsSold', 'Expense', 'OtherExpense') THEN (l.debit - l.credit) ELSE 0 END), 0)::NUMERIC(19,4)::text AS expenses
         FROM financial_years fy
         LEFT JOIN journal_transactions t
           ON t.company_id = fy.company_id
          AND t.is_posted = TRUE
          AND t.txn_date BETWEEN fy.start_date AND fy.end_date
         LEFT JOIN journal_lines l
           ON l.company_id = t.company_id
          AND l.transaction_id = t.id
         LEFT JOIN accounts a
           ON a.company_id = l.company_id
          AND a.id = l.account_id
        WHERE fy.company_id = $1
        GROUP BY fy.id`,
      [companyId]
    ),
  ]);

  for (const r of rows) {
    map.set(Number(r.id), {
      invoiceCount: 0,
      billCount: 0,
      journalCount: 0,
      revenueTotal: 0,
      expenseTotal: 0,
      netIncome: 0,
    });
  }
  for (const r of invStats.rows) {
    const s = map.get(Number(r.fy_id));
    if (s) s.invoiceCount = Number(r.cnt ?? 0);
  }
  for (const r of billStats.rows) {
    const s = map.get(Number(r.fy_id));
    if (s) s.billCount = Number(r.cnt ?? 0);
  }
  for (const r of jeStats.rows) {
    const s = map.get(Number(r.fy_id));
    if (s) s.journalCount = Number(r.cnt ?? 0);
  }
  for (const r of glStats.rows) {
    const s = map.get(Number(r.fy_id));
    if (s) {
      const rev4 = parseDecimal4(r.revenue);
      const exp4 = parseDecimal4(r.expenses);
      s.revenueTotal = toMoneyNumber(rev4);
      s.expenseTotal = toMoneyNumber(exp4);
      s.netIncome = toMoneyNumber(rev4 - exp4);
    }
  }
  return map;
}

function mapRow(r: any, stats?: FinancialYearStats): FinancialYearRow {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    code: String(r.code),
    label: String(r.label),
    yearNumber: Number(r.year_number),
    startDate: formatSqlDateOnly(r.start_date),
    endDate: formatSqlDateOnly(r.end_date),
    status: normalizeStatus(r.status),
    isCurrent: Boolean(r.is_current),
    notes: r.notes ?? null,
    closingTxnId: r.closing_txn_id !== null && r.closing_txn_id !== undefined ? Number(r.closing_txn_id) : null,
    closedBy: r.closed_by !== null && r.closed_by !== undefined ? Number(r.closed_by) : null,
    closedAt: r.closed_at ? String(r.closed_at) : null,
    reopenedBy: r.reopened_by !== null && r.reopened_by !== undefined ? Number(r.reopened_by) : null,
    reopenedAt: r.reopened_at ? String(r.reopened_at) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    stats: stats ?? {
      invoiceCount: 0,
      billCount: 0,
      journalCount: 0,
      revenueTotal: 0,
      expenseTotal: 0,
      netIncome: 0,
    },
  };
}

export async function listFinancialYears(tx: Transaction, companyId: number): Promise<FinancialYearRow[]> {
  const res = await tx.query<any>(
    `SELECT id, company_id, code, label, year_number, start_date::text, end_date::text,
            status, is_current, notes, closing_txn_id, closed_by, closed_at::text,
            reopened_by, reopened_at::text, created_at::text, updated_at::text
       FROM financial_years
      WHERE company_id = $1
      ORDER BY year_number DESC, start_date DESC, id DESC`,
    [companyId]
  );
  const statsMap = await computeStatsForYears(tx, companyId, res.rows);
  return res.rows.map(r => mapRow(r, statsMap.get(Number(r.id))));
}

export async function getFinancialYearById(
  tx: Transaction,
  companyId: number,
  financialYearId: number
): Promise<FinancialYearRow> {
  const res = await tx.query<any>(
    `SELECT id, company_id, code, label, year_number, start_date::text, end_date::text,
            status, is_current, notes, closing_txn_id, closed_by, closed_at::text,
            reopened_by, reopened_at::text, created_at::text, updated_at::text
       FROM financial_years
      WHERE company_id = $1 AND id = $2`,
    [companyId, financialYearId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, `Financial year #${financialYearId} not found`, 'FY_NOT_FOUND');
  }
  const statsMap = await computeStatsForYears(tx, companyId, res.rows);
  return mapRow(res.rows[0], statsMap.get(Number(res.rows[0].id)));
}

async function assertNoOverlap(
  tx: Transaction,
  companyId: number,
  startDate: string,
  endDate: string,
  excludeId?: number
): Promise<void> {
  const overlap = await tx.query<{ id: number; label: string; start_date: string; end_date: string }>(
    `SELECT id, label, start_date::text, end_date::text
       FROM financial_years
      WHERE company_id = $1
        AND ($4::BIGINT IS NULL OR id <> $4)
        AND NOT (end_date < $2::DATE OR start_date > $3::DATE)
      LIMIT 1`,
    [companyId, startDate, endDate, excludeId ?? null]
  );
  if (overlap.rows.length > 0) {
    const r = overlap.rows[0];
    throw new AccountingError(
      409,
      `Date range overlaps existing financial year "${r.label}" (${formatSqlDateOnly(r.start_date)} to ${formatSqlDateOnly(r.end_date)})`,
      'FY_OVERLAP'
    );
  }
}

export async function createFinancialYear(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    code: string;
    label: string;
    yearNumber?: number;
    startDate: string;
    endDate: string;
    status?: FinancialYearStatus;
    isCurrent?: boolean;
    notes?: string | null;
    autoCreatePeriods?: boolean;
  }
): Promise<FinancialYearRow> {
  const code = String(input.code || '').trim();
  const label = String(input.label || '').trim();
  const startDate = assertIsoDate(input.startDate, 'startDate');
  const endDate = assertIsoDate(input.endDate, 'endDate');
  const status = normalizeStatus(input.status, 'open');

  if (!code || code.length > 32) {
    throw new AccountingError(400, 'code is required (max 32 characters)');
  }
  if (!label || label.length > 120) {
    throw new AccountingError(400, 'label is required (max 120 characters)');
  }
  if (endDate < startDate) {
    throw new AccountingError(400, 'endDate must be on or after startDate');
  }

  let yearNumber = input.yearNumber !== undefined ? Number(input.yearNumber) : NaN;
  if (!Number.isInteger(yearNumber) || yearNumber < 1) {
    const maxRes = await tx.query<{ max_num: string | null }>(
      `SELECT COALESCE(MAX(year_number), 0)::text AS max_num FROM financial_years WHERE company_id = $1`,
      [companyId]
    );
    yearNumber = Number(maxRes.rows[0]?.max_num ?? 0) + 1;
  }

  await assertNoOverlap(tx, companyId, startDate, endDate);

  const countRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM financial_years WHERE company_id = $1`,
    [companyId]
  );
  const isFirst = Number(countRes.rows[0]?.cnt ?? 0) === 0;
  const isCurrent = input.isCurrent !== undefined ? Boolean(input.isCurrent) : isFirst;

  if (isCurrent) {
    await tx.query(`UPDATE financial_years SET is_current = FALSE WHERE company_id = $1 AND is_current = TRUE`, [
      companyId,
    ]);
  }

  const closedBy = status === 'closed' ? actor.userId : null;
  const closedAtClause = status === 'closed' ? 'NOW()' : 'NULL';

  const ins = await tx.query<any>(
    `INSERT INTO financial_years (
       company_id, code, label, year_number, start_date, end_date, status, is_current, notes, closed_by, closed_at
     ) VALUES ($1, $2, $3, $4, $5::DATE, $6::DATE, $7, $8, $9, $10, ${closedAtClause})
     RETURNING id`,
    [companyId, code, label, yearNumber, startDate, endDate, status, isCurrent, input.notes?.trim() || null, closedBy]
  );
  const createdId = Number(ins.rows[0].id);

  // Optionally generate 12 monthly accounting periods inside the new financial year
  if (input.autoCreatePeriods) {
    const monthFormatter = new Intl.DateTimeFormat('en', { month: 'short', year: 'numeric', timeZone: 'UTC' });
    let cursor = new Date(`${startDate}T00:00:00Z`);
    const endDt = new Date(`${endDate}T00:00:00Z`);
    for (let i = 0; i < 12 && cursor <= endDt; i++) {
      const mStart = cursor.toISOString().slice(0, 10);
      const nextStart = addMonthsIso(startDate, i + 1);
      const rawEnd = new Date(nextStart.getTime() - 86400000);
      const mEndDt = rawEnd > endDt ? endDt : rawEnd;
      const mEnd = mEndDt.toISOString().slice(0, 10);
      const overlap = await tx.query<{ id: number }>(
        `SELECT id FROM fiscal_periods
          WHERE company_id = $1 AND NOT (end_date < $2::DATE OR start_date > $3::DATE) LIMIT 1`,
        [companyId, mStart, mEnd]
      );
      if (overlap.rows.length === 0) {
        const periodName = `${monthFormatter.format(cursor)} (${code})`;
        await tx.query(
          `INSERT INTO fiscal_periods (company_id, period_name, start_date, end_date, status, notes)
           VALUES ($1, $2, $3::DATE, $4::DATE, 'open', $5)`,
          [companyId, periodName, mStart, mEnd, `Auto-generated for ${label}`]
        );
      }
      cursor = nextStart;
    }
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'FY_CREATED',
    tableName: 'financial_years',
    recordId: createdId,
    newValues: { code, label, yearNumber, startDate, endDate, status, isCurrent },
  });

  return getFinancialYearById(tx, companyId, createdId);
}

export async function updateFinancialYear(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  financialYearId: number,
  input: {
    code?: string;
    label?: string;
    yearNumber?: number;
    startDate?: string;
    endDate?: string;
    status?: FinancialYearStatus;
    isCurrent?: boolean;
    notes?: string | null;
  }
): Promise<FinancialYearRow> {
  const currentRes = await tx.query<any>(
    `SELECT id, company_id, code, label, year_number, start_date::text, end_date::text,
            status, is_current, notes, closing_txn_id, closed_by, closed_at::text
       FROM financial_years
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, financialYearId]
  );
  if (currentRes.rows.length === 0) {
    throw new AccountingError(404, `Financial year #${financialYearId} not found`, 'FY_NOT_FOUND');
  }
  const existing = currentRes.rows[0];

  const nextCode = input.code !== undefined ? String(input.code).trim() : String(existing.code);
  const nextLabel = input.label !== undefined ? String(input.label).trim() : String(existing.label);
  const nextYearNumber =
    input.yearNumber !== undefined ? Number(input.yearNumber) : Number(existing.year_number);
  const nextStartDate =
    input.startDate !== undefined
      ? assertIsoDate(input.startDate, 'startDate')
      : formatSqlDateOnly(existing.start_date);
  const nextEndDate =
    input.endDate !== undefined
      ? assertIsoDate(input.endDate, 'endDate')
      : formatSqlDateOnly(existing.end_date);
  const nextStatus =
    input.status !== undefined
      ? normalizeStatus(input.status)
      : normalizeStatus(existing.status);
  const nextNotes =
    input.notes !== undefined ? (input.notes === null ? null : String(input.notes).trim() || null) : existing.notes;
  const nextIsCurrent =
    input.isCurrent !== undefined ? Boolean(input.isCurrent) : Boolean(existing.is_current);

  if (!nextCode || nextCode.length > 32) {
    throw new AccountingError(400, 'code is required (max 32 characters)');
  }
  if (!nextLabel || nextLabel.length > 120) {
    throw new AccountingError(400, 'label is required (max 120 characters)');
  }
  if (!Number.isInteger(nextYearNumber) || nextYearNumber < 1) {
    throw new AccountingError(400, 'yearNumber must be a positive integer');
  }
  if (nextEndDate < nextStartDate) {
    throw new AccountingError(400, 'endDate must be on or after startDate');
  }

  await assertNoOverlap(tx, companyId, nextStartDate, nextEndDate, financialYearId);

  if (nextIsCurrent && !existing.is_current) {
    await tx.query(
      `UPDATE financial_years SET is_current = FALSE WHERE company_id = $1 AND id <> $2 AND is_current = TRUE`,
      [companyId, financialYearId]
    );
  }

  const closingUpdate =
    nextStatus === 'closed' && existing.status !== 'closed'
      ? `, closed_by = ${Number(actor.userId)}, closed_at = NOW()`
      : nextStatus === 'open' && existing.status !== 'open'
        ? `, reopened_by = ${Number(actor.userId)}, reopened_at = NOW()`
        : '';

  await tx.query(
    `UPDATE financial_years
        SET code = $1,
            label = $2,
            year_number = $3,
            start_date = $4::DATE,
            end_date = $5::DATE,
            status = $6,
            is_current = $7,
            notes = $8
            ${closingUpdate}
      WHERE company_id = $9 AND id = $10`,
    [
      nextCode,
      nextLabel,
      nextYearNumber,
      nextStartDate,
      nextEndDate,
      nextStatus,
      nextIsCurrent,
      nextNotes,
      companyId,
      financialYearId,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'FY_UPDATED',
    tableName: 'financial_years',
    recordId: financialYearId,
    oldValues: {
      code: existing.code,
      label: existing.label,
      yearNumber: Number(existing.year_number),
      startDate: formatSqlDateOnly(existing.start_date),
      endDate: formatSqlDateOnly(existing.end_date),
      status: existing.status,
      isCurrent: Boolean(existing.is_current),
    },
    newValues: {
      code: nextCode,
      label: nextLabel,
      yearNumber: nextYearNumber,
      startDate: nextStartDate,
      endDate: nextEndDate,
      status: nextStatus,
      isCurrent: nextIsCurrent,
    },
  });

  return getFinancialYearById(tx, companyId, financialYearId);
}

export async function setCurrentFinancialYear(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  financialYearId: number
): Promise<FinancialYearRow> {
  const exists = await tx.query<{ id: number; code: string; label: string }>(
    `SELECT id, code, label FROM financial_years WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, financialYearId]
  );
  if (exists.rows.length === 0) {
    throw new AccountingError(404, `Financial year #${financialYearId} not found`, 'FY_NOT_FOUND');
  }

  await tx.query(
    `UPDATE financial_years SET is_current = FALSE WHERE company_id = $1 AND id <> $2 AND is_current = TRUE`,
    [companyId, financialYearId]
  );
  await tx.query(
    `UPDATE financial_years SET is_current = TRUE WHERE company_id = $1 AND id = $2`,
    [companyId, financialYearId]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'FY_SET_CURRENT',
    tableName: 'financial_years',
    recordId: financialYearId,
    newValues: { code: exists.rows[0].code, label: exists.rows[0].label, isCurrent: true },
  });

  return getFinancialYearById(tx, companyId, financialYearId);
}

export async function deleteFinancialYear(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  financialYearId: number
): Promise<{ deletedId: number; promotedCurrentId: number | null }> {
  const targetRes = await tx.query<any>(
    `SELECT id, code, label, year_number, start_date::text, end_date::text, status, is_current
       FROM financial_years
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, financialYearId]
  );
  if (targetRes.rows.length === 0) {
    throw new AccountingError(404, `Financial year #${financialYearId} not found`, 'FY_NOT_FOUND');
  }
  const target = targetRes.rows[0];
  if (target.status === 'closed') {
    throw new AccountingError(
      409,
      `Financial year "${target.label}" is closed and locked. Reopen it before deleting.`,
      'FY_CLOSED_DELETE'
    );
  }

  await tx.query(`DELETE FROM financial_years WHERE company_id = $1 AND id = $2`, [companyId, financialYearId]);

  let promotedCurrentId: number | null = null;
  if (target.is_current) {
    const nextRes = await tx.query<{ id: number }>(
      `SELECT id FROM financial_years
        WHERE company_id = $1
        ORDER BY year_number DESC, start_date DESC, id DESC
        LIMIT 1`,
      [companyId]
    );
    if (nextRes.rows.length > 0) {
      promotedCurrentId = Number(nextRes.rows[0].id);
      await tx.query(`UPDATE financial_years SET is_current = TRUE WHERE company_id = $1 AND id = $2`, [
        companyId,
        promotedCurrentId,
      ]);
    }
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'FY_DELETED',
    tableName: 'financial_years',
    recordId: financialYearId,
    oldValues: {
      code: target.code,
      label: target.label,
      yearNumber: Number(target.year_number),
      startDate: formatSqlDateOnly(target.start_date),
      endDate: formatSqlDateOnly(target.end_date),
    },
  });

  return { deletedId: financialYearId, promotedCurrentId };
}
