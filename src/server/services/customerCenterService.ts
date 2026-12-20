import { AccountingError, ActorContext } from './accountingEngine.ts';
import { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { getCustomerCreditExposure } from './commercialHelpers.ts';
import { getCustomerAgingBuckets, generateCustomerStatement } from './salesService.ts';
import { formatDecimal4, parseDecimal4 } from '../../shared/decimal.ts';

/**
 * Stage 3 — departmental customer accounts.
 *
 * A department is an independent customer financial account (a `customers` row
 * with account_role='department' and school_parent_customer_id set). All money
 * stays in the existing authoritative subledger; this service only composes
 * read-only consolidations and creates department customer rows.
 */

export interface DepartmentSummary {
  id: number;
  name: string;
  companyName: string;
  departmentCode: string;
  currencyCode: string;
  creditLimit: string | null;
  customerStatus: string;
  balanceDue: string;
  exposure: string;
  notes: string;
}

export async function listDepartments(
  tx: Transaction,
  companyId: number,
  parentCustomerId: number
): Promise<DepartmentSummary[]> {
  const res = await tx.query<{
    id: number;
    name: string;
    company_name: string;
    department_code: string;
    currency_code: string;
    credit_limit: string | null;
    customer_status: string;
    balance: string;
    notes: string | null;
  }>(
    `SELECT id, name, company_name, department_code, currency_code,
            credit_limit::text AS credit_limit, customer_status, balance::text AS balance, notes
       FROM customers
      WHERE company_id = $1 AND account_role = 'department'
        AND school_parent_customer_id = $2
      ORDER BY department_code ASC, id ASC`,
    [companyId, parentCustomerId]
  );

  const out: DepartmentSummary[] = [];
  for (const r of res.rows) {
    const exp = await getCustomerCreditExposure(tx, companyId, Number(r.id));
    out.push({
      id: Number(r.id),
      name: r.name,
      companyName: r.company_name,
      departmentCode: r.department_code,
      currencyCode: r.currency_code,
      creditLimit: r.credit_limit,
      customerStatus: r.customer_status,
      balanceDue: formatDecimal4(parseDecimal4(r.balance)),
      exposure: formatDecimal4(exp.exposure4),
      notes: r.notes || '',
    });
  }
  return out;
}

export interface CreateDepartmentInput {
  name: string;
  departmentCode: string;
  email?: string;
  phone?: string;
  creditLimit?: string | number | null;
  currencyCode?: string;
}

export async function createDepartment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  parentCustomerId: number,
  input: CreateDepartmentInput
): Promise<DepartmentSummary> {
  const parent = await tx.query<{ id: number; account_role: string }>(
    `SELECT id, account_role FROM customers WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, parentCustomerId]
  );
  if (parent.rows.length === 0) throw new AccountingError(404, 'Parent school not found', 'CUSTOMER_NOT_FOUND');
  if (parent.rows[0].account_role !== 'parent_school') {
    throw new AccountingError(400, 'Departments can only be created under a parent school', 'INVALID_PARENT');
  }

  const name = String(input.name || '').trim();
  if (!name) throw new AccountingError(400, 'Department name is required', 'INVALID_NAME');
  const code = String(input.departmentCode || '').trim().toUpperCase();
  if (!code) throw new AccountingError(400, 'Department code is required', 'INVALID_DEPARTMENT_CODE');
  const currency = String(input.currencyCode || 'MWK').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new AccountingError(400, 'currencyCode must be a 3-letter ISO code', 'INVALID_CURRENCY');
  }
  const creditLimit =
    input.creditLimit === undefined || input.creditLimit === null || input.creditLimit === ''
      ? null
      : formatDecimal4(parseDecimal4(input.creditLimit));

  const parentLoc = await tx.query<{ district_id: number | null; zone_id: number | null; location_verified_at: string | null }>(
    `SELECT district_id, zone_id, location_verified_at FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, parentCustomerId]
  );
  const pLoc = parentLoc.rows[0];
  if (!pLoc?.district_id || !pLoc?.zone_id) {
    throw new AccountingError(
      400,
      'Assign and verify the parent school District and Zone before adding department accounts.',
      'SCHOOL_LOCATION_REQUIRED'
    );
  }

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO customers (
       company_id, customer_type, name, company_name, account_role,
       school_parent_customer_id, department_code, email, phone,
       credit_limit, currency_code, customer_status, is_active,
       district_id, zone_id, location_verified_at, location_verified_by
     ) VALUES (
       $1, 'school', $2, $3, 'department', $4, $5, $6, $7,
       $8::NUMERIC(19,4), $9, 'active', TRUE,
       $10, $11, $12, $13
     ) RETURNING id`,
    [
      companyId,
      name,
      name,
      parentCustomerId,
      code,
      input.email?.trim() || null,
      input.phone?.trim() || null,
      creditLimit,
      currency,
      Number(pLoc.district_id),
      Number(pLoc.zone_id),
      pLoc.location_verified_at || new Date().toISOString(),
      actor.userId ?? null,
    ]
  );
  const newId = Number(ins.rows[0].id);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_DEPARTMENT_CREATED',
    tableName: 'customers',
    recordId: newId,
    newValues: { parentCustomerId, name, departmentCode: code, currencyCode: currency },
  });

  return {
    id: newId,
    name,
    companyName: name,
    departmentCode: code,
    currencyCode: currency,
    creditLimit,
    customerStatus: 'active',
    balanceDue: '0.0000',
    exposure: '0.0000',
    notes: '',
  };
}

export interface ConsolidatedCurrency {
  currencyCode: string;
  invoiceBalanceForeign: string;
}

export interface ConsolidatedAccount {
  id: number;
  name: string;
  departmentCode: string | null;
  currencyCode: string;
  balanceDue: string;
  exposure: string;
  aging: Record<string, string>;
}

export interface SchoolConsolidated {
  parentCustomerId: number;
  parentName: string;
  baseCurrency: string;
  departments: ConsolidatedAccount[];
  parent: ConsolidatedAccount;
  byCurrency: ConsolidatedCurrency[];
  totalsBase: { balanceDue: string; exposure: string };
}

function emptyAging(): Record<string, bigint> {
  return { current: 0n, d1_30: 0n, d31_60: 0n, d61_90: 0n, d90plus: 0n };
}

export async function getSchoolConsolidated(
  tx: Transaction,
  companyId: number,
  parentCustomerId: number,
  asOfDate: string
): Promise<SchoolConsolidated> {
  const parentRes = await tx.query<{ id: number; name: string; company_name: string; currency_code: string }>(
    `SELECT id, name, company_name, currency_code FROM customers WHERE company_id = $1 AND id = $2`,
    [companyId, parentCustomerId]
  );
  if (parentRes.rows.length === 0) throw new AccountingError(404, 'Parent school not found', 'CUSTOMER_NOT_FOUND');
  const p = parentRes.rows[0];
  const baseCurrency = p.currency_code || 'MWK';

  const deptRows = await listDepartments(tx, companyId, parentCustomerId);
  const accountIds = [Number(p.id), ...deptRows.map(d => d.id)];

  const byCurrencyMap = new Map<string, bigint>();
  const totalsAging = emptyAging();
  let totalBalance = 0n;
  let totalExposure = 0n;

  const buildAccount = async (id: number, name: string, code: string | null, ccy: string): Promise<ConsolidatedAccount> => {
    const exp = await getCustomerCreditExposure(tx, companyId, id);
    const aging = await getCustomerAgingBuckets(tx, companyId, id, asOfDate);
    totalBalance += aging.total4;
    totalExposure += exp.exposure4;
    totalsAging.current += aging.buckets.current4;
    totalsAging.d1_30 += aging.buckets.d1_30_4;
    totalsAging.d31_60 += aging.buckets.d31_60_4;
    totalsAging.d61_90 += aging.buckets.d61_90_4;
    totalsAging.d90plus += aging.buckets.d90plus4;
    return {
      id,
      name,
      departmentCode: code,
      currencyCode: ccy,
      balanceDue: formatDecimal4(aging.total4),
      exposure: formatDecimal4(exp.exposure4),
      aging: {
        current: formatDecimal4(aging.buckets.current4),
        d1_30: formatDecimal4(aging.buckets.d1_30_4),
        d31_60: formatDecimal4(aging.buckets.d31_60_4),
        d61_90: formatDecimal4(aging.buckets.d61_90_4),
        d90plus: formatDecimal4(aging.buckets.d90plus4),
      },
    };
  };

  const parentAcct = await buildAccount(Number(p.id), p.company_name || p.name, null, baseCurrency);
  const deptAccts: ConsolidatedAccount[] = [];
  for (const d of deptRows) {
    deptAccts.push(await buildAccount(d.id, d.companyName || d.name, d.departmentCode, d.currencyCode));
  }

  // Per-currency open invoice balances (original currency) — never summed across currencies.
  const fx = await tx.query<{ currency_code: string; total: string }>(
    `SELECT currency_code, COALESCE(SUM(foreign_balance_due), 0)::NUMERIC(19,4)::text AS total
       FROM invoices
      WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
        AND is_sales_receipt = FALSE AND status <> 'voided' AND balance_due > 0
      GROUP BY currency_code ORDER BY currency_code ASC`,
    [companyId, accountIds]
  );
  const byCurrency: ConsolidatedCurrency[] = fx.rows.map(r => ({
    currencyCode: r.currency_code,
    invoiceBalanceForeign: formatDecimal4(parseDecimal4(r.total)),
  }));
  for (const r of fx.rows) {
    byCurrencyMap.set(r.currency_code, parseDecimal4(r.total));
  }

  return {
    parentCustomerId: Number(p.id),
    parentName: p.company_name || p.name,
    baseCurrency,
    departments: deptAccts,
    parent: parentAcct,
    byCurrency,
    totalsBase: {
      balanceDue: formatDecimal4(totalBalance),
      exposure: formatDecimal4(totalExposure),
    },
  };
}
export interface ConsolidatedStatementLine {
  ownerCustomerId: number;
  ownerName: string;
  departmentCode: string | null;
  currencyCode: string;
  date: string;
  type: string;
  reference: string;
  description: string;
  debit: number;
  credit: number;
  balance: number;
}

export interface ConsolidatedStatementAccount {
  customerId: number;
  customerName: string;
  departmentCode: string | null;
  currencyCode: string;
  openingBalance: number;
  closingBalance: number;
  totalInvoiced: number;
  totalPaid: number;
  totalCredits: number;
}

export async function getSchoolConsolidatedStatement(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  parentCustomerId: number,
  periodStart: string,
  periodEnd: string,
  saveSnapshot = false
) {
  const parentRes = await tx.query<{ id: number; company_name: string; currency_code: string }>(
    `SELECT id, company_name, currency_code FROM customers WHERE company_id = $1 AND id = $2`,
    [companyId, parentCustomerId]
  );
  if (parentRes.rows.length === 0) throw new AccountingError(404, 'Parent school not found', 'CUSTOMER_NOT_FOUND');
  const deptRows = await listDepartments(tx, companyId, parentCustomerId);
  const ids = [Number(parentRes.rows[0].id), ...deptRows.map(d => d.id)];

  const accounts: ConsolidatedStatementAccount[] = [];
  const lines: ConsolidatedStatementLine[] = [];
  const byCurrency = new Map<string, { opening: number; closing: number; invoiced: number; paid: number; credits: number }>();

  for (const id of ids) {
    const stmt: any = await generateCustomerStatement(tx, companyId, actor, {
      customerId: id,
      periodStart,
      periodEnd,
      saveSnapshot: false,
    });
    const code = stmt.currencyCode || 'MWK';
    accounts.push({
      customerId: id,
      customerName: stmt.customerName,
      departmentCode: id === Number(parentRes.rows[0].id) ? null : (deptRows.find(d => d.id === id)?.departmentCode ?? null),
      currencyCode: code,
      openingBalance: stmt.openingBalance,
      closingBalance: stmt.closingBalance,
      totalInvoiced: stmt.totalInvoiced,
      totalPaid: stmt.totalPaid,
      totalCredits: stmt.totalCredits,
    });
    for (const l of stmt.lines || []) {
      lines.push({
        ownerCustomerId: id,
        ownerName: stmt.customerName,
        departmentCode: accounts[accounts.length - 1].departmentCode,
        currencyCode: code,
        date: l.date,
        type: l.type,
        reference: l.reference,
        description: l.description,
        debit: l.debit,
        credit: l.credit,
        balance: l.balance,
      });
    }
    const agg = byCurrency.get(code) || { opening: 0, closing: 0, invoiced: 0, paid: 0, credits: 0 };
    agg.opening += stmt.openingBalance;
    agg.closing += stmt.closingBalance;
    agg.invoiced += stmt.totalInvoiced;
    agg.paid += stmt.totalPaid;
    agg.credits += stmt.totalCredits;
    byCurrency.set(code, agg);
  }

  lines.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.ownerCustomerId - b.ownerCustomerId));

  const result = {
    parentCustomerId: Number(parentRes.rows[0].id),
    parentName: parentRes.rows[0].company_name,
    periodStart,
    periodEnd,
    accounts,
    lines,
    byCurrency: Array.from(byCurrency.entries()).map(([currencyCode, v]) => ({ currencyCode, ...v })),
  };
  if (saveSnapshot) {
    await maybeSaveConsolidatedSnapshot(tx, companyId, actor, Number(parentRes.rows[0].id), periodStart, periodEnd, result);
  }
  return result;
}

/**
 * Server-side customer/department access check (Stage 3 authorization).
 * A parent-school grant does NOT implicitly grant department financial access.
 */
export async function checkCustomerAccess(
  tx: Transaction,
  companyId: number,
  customerId: number,
  level: 'overview' | 'financial' | 'consolidated',
  actor: ActorContext
): Promise<void> {
  const r = await tx.query<{ account_role: string }>(
    `SELECT account_role FROM customers WHERE company_id = $1 AND id = $2`,
    [companyId, customerId]
  );
  if (r.rows.length === 0) throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  const role = r.rows[0].account_role;
  const mgmt = hasPermission(actor.role, 'customers:consolidated');
  if (role === 'standalone' || role === 'legacy_sub') return; // covered by customers:read
  if (level === 'overview') return;
  if (mgmt) return;
  const grant = await tx.query<{ id: number }>(
    `SELECT id FROM customer_access
      WHERE company_id = $1 AND customer_id = $2 AND subject_type = 'user'
        AND subject_id = $3 AND access_level = $4 AND revoked_at IS NULL`,
    [companyId, customerId, actor.userId, level]
  );
  if (grant.rows.length === 0) {
    throw new AccountingError(403, 'No access to this department account', 'FORBIDDEN');
  }
}
import { hasPermission } from '../permissions.ts';

export async function classifyCustomer(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  customerId: number,
  input: { accountRole: string; schoolParentCustomerId?: number | null; departmentCode?: string | null }
): Promise<void> {
  if (!['standalone', 'parent_school', 'department', 'legacy_sub'].includes(input.accountRole)) {
    throw new AccountingError(400, 'Invalid account role', 'INVALID_ACCOUNT_ROLE');
  }
  await tx.query(
    `SELECT classify_customer_server($1, $2, $3, $4, $5)`,
    [actor.userId, customerId, input.accountRole, input.schoolParentCustomerId ?? null, input.departmentCode ?? null]
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CUSTOMER_CLASSIFIED',
    tableName: 'customers',
    recordId: customerId,
    newValues: input,
  });
}

async function maybeSaveConsolidatedSnapshot(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  parentCustomerId: number,
  periodStart: string,
  periodEnd: string,
  snapshot: any
) {
  const ins = await tx.query<{ id: number }>(
    `INSERT INTO customer_statements (
       company_id, customer_id, statement_date, period_start, period_end,
       opening_balance, closing_balance, snapshot_json
     ) VALUES ($1,$2,CURRENT_DATE,$3::DATE,$4::DATE,
       (SELECT COALESCE(SUM((s->>'openingBalance')::NUMERIC),0) FROM jsonb_array_elements($5::jsonb->'accounts') s),
       (SELECT COALESCE(SUM((s->>'closingBalance')::NUMERIC),0) FROM jsonb_array_elements($5::jsonb->'accounts') s),
       $5::jsonb) RETURNING id`,
    [companyId, parentCustomerId, periodStart, periodEnd, JSON.stringify(snapshot)]
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CONSOLIDATED_STATEMENT_GENERATED',
    tableName: 'customer_statements',
    recordId: Number(ins.rows[0].id),
    newValues: { parentCustomerId, periodStart, periodEnd },
  });
}
