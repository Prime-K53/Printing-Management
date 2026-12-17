import type { Transaction } from '@electric-sql/pglite';
import { checkCustomerBalanceReconciliation } from './commercialHelpers.ts';

/**
 * Operational health checks for the commercial module (item 14 observability).
 * Each check is read-only and returns a count plus a bounded sample so an
 * operator can drill into the offending rows without a full-table scan.
 */

export interface CommercialHealthCheck {
  name: string;
  ok: boolean;
  count: number;
  samples: Array<Record<string, unknown>>;
}

export interface CommercialHealthReport {
  companyId: number;
  generatedAt: string;
  ok: boolean;
  checks: CommercialHealthCheck[];
}

const SAMPLE_LIMIT = 20;

async function stockBalanceDriftCheck(tx: Transaction, companyId: number): Promise<CommercialHealthCheck> {
  const res = await tx.query<any>(
    `SELECT ii.id AS item_id, ii.sku, ii.on_hand::text AS on_hand,
            COALESCE(SUM(sb.qty), 0)::text AS balance_sum
       FROM inventory_items ii
       LEFT JOIN stock_balances sb
         ON sb.company_id = ii.company_id AND sb.item_id = ii.id
      WHERE ii.company_id = $1
      GROUP BY ii.id, ii.sku, ii.on_hand
     HAVING ABS(ii.on_hand - COALESCE(SUM(sb.qty), 0)) > 0.00005
      ORDER BY ii.id ASC
      LIMIT $2`,
    [companyId, SAMPLE_LIMIT]
  );
  const countRes = await tx.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM (
       SELECT ii.id
         FROM inventory_items ii
         LEFT JOIN stock_balances sb
           ON sb.company_id = ii.company_id AND sb.item_id = ii.id
        WHERE ii.company_id = $1
        GROUP BY ii.id, ii.on_hand
       HAVING ABS(ii.on_hand - COALESCE(SUM(sb.qty), 0)) > 0.00005
     ) drift`,
    [companyId]
  );
  const count = Number(countRes.rows[0]?.n ?? res.rows.length);
  return {
    name: 'stockBalanceDrift',
    ok: count === 0,
    count,
    samples: res.rows.map((r: any) => ({
      itemId: Number(r.item_id),
      sku: r.sku || null,
      onHand: r.on_hand,
      balanceSum: r.balance_sum,
    })),
  };
}

async function customerBalanceVarianceCheck(tx: Transaction, companyId: number): Promise<CommercialHealthCheck> {
  const mismatches = await checkCustomerBalanceReconciliation(tx, companyId);
  return {
    name: 'customerBalanceVariance',
    ok: mismatches.length === 0,
    count: mismatches.length,
    samples: mismatches.slice(0, SAMPLE_LIMIT).map(m => ({ ...m })),
  };
}

async function partiallyAppliedCreditMemosCheck(tx: Transaction, companyId: number): Promise<CommercialHealthCheck> {
  const res = await tx.query<any>(
    `SELECT id, credit_number, customer_id, total::text AS total,
            remaining_credit::text AS remaining_credit, status
       FROM credit_memos
      WHERE company_id = $1
        AND status <> 'voided'
        AND remaining_credit > 0
        AND total > remaining_credit
      ORDER BY id ASC
      LIMIT $2`,
    [companyId, SAMPLE_LIMIT]
  );
  const countRes = await tx.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM credit_memos
      WHERE company_id = $1 AND status <> 'voided'
        AND remaining_credit > 0 AND total > remaining_credit`,
    [companyId]
  );
  const count = Number(countRes.rows[0]?.n ?? res.rows.length);
  return {
    name: 'partiallyAppliedCreditMemos',
    ok: count === 0,
    count,
    samples: res.rows.map((r: any) => ({
      creditMemoId: Number(r.id),
      creditNumber: r.credit_number,
      customerId: Number(r.customer_id),
      total: r.total,
      remainingCredit: r.remaining_credit,
      status: r.status,
    })),
  };
}

async function cancelledSosWithInvoicesCheck(tx: Transaction, companyId: number): Promise<CommercialHealthCheck> {
  const res = await tx.query<any>(
    `SELECT DISTINCT so.id AS sales_order_id, so.sales_order_number, so.status
       FROM sales_orders so
       JOIN sales_order_lines sol
         ON sol.company_id = so.company_id AND sol.sales_order_id = so.id
       JOIN invoice_lines il
         ON il.company_id = sol.company_id AND il.sales_order_line_id = sol.id
       JOIN invoices i
         ON i.company_id = il.company_id AND i.id = il.invoice_id AND i.status <> 'voided'
      WHERE so.company_id = $1 AND so.status = 'cancelled'
      ORDER BY so.id ASC
      LIMIT $2`,
    [companyId, SAMPLE_LIMIT]
  );
  const countRes = await tx.query<{ n: string }>(
    `SELECT COUNT(DISTINCT so.id)::text AS n
       FROM sales_orders so
       JOIN sales_order_lines sol
         ON sol.company_id = so.company_id AND sol.sales_order_id = so.id
       JOIN invoice_lines il
         ON il.company_id = sol.company_id AND il.sales_order_line_id = sol.id
       JOIN invoices i
         ON i.company_id = il.company_id AND i.id = il.invoice_id AND i.status <> 'voided'
      WHERE so.company_id = $1 AND so.status = 'cancelled'`,
    [companyId]
  );
  const count = Number(countRes.rows[0]?.n ?? res.rows.length);
  return {
    name: 'cancelledSalesOrdersWithActiveInvoices',
    ok: count === 0,
    count,
    samples: res.rows.map((r: any) => ({
      salesOrderId: Number(r.sales_order_id),
      salesOrderNumber: r.sales_order_number,
      status: r.status,
    })),
  };
}

async function overdueSentInvoicesCheck(tx: Transaction, companyId: number): Promise<CommercialHealthCheck> {
  const res = await tx.query<any>(
    `SELECT id, invoice_number, customer_id, due_date::text AS due_date,
            balance_due::text AS balance_due, status
       FROM invoices
      WHERE company_id = $1
        AND is_sales_receipt = FALSE
        AND status = 'sent'
        AND balance_due > 0
        AND due_date < CURRENT_DATE
      ORDER BY due_date ASC, id ASC
      LIMIT $2`,
    [companyId, SAMPLE_LIMIT]
  );
  const countRes = await tx.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM invoices
      WHERE company_id = $1 AND is_sales_receipt = FALSE AND status = 'sent'
        AND balance_due > 0 AND due_date < CURRENT_DATE`,
    [companyId]
  );
  const count = Number(countRes.rows[0]?.n ?? res.rows.length);
  return {
    name: 'overdueSentInvoices',
    ok: count === 0,
    count,
    samples: res.rows.map((r: any) => ({
      invoiceId: Number(r.id),
      invoiceNumber: r.invoice_number,
      customerId: Number(r.customer_id),
      dueDate: r.due_date,
      balanceDue: r.balance_due,
      status: r.status,
    })),
  };
}

async function recurringRunFailuresCheck(tx: Transaction, companyId: number): Promise<CommercialHealthCheck> {
  const res = await tx.query<any>(
    `SELECT rir.id, rir.recurring_invoice_id, rir.run_date::text AS run_date,
            rir.status, rir.error_code, rir.skip_reason
       FROM recurring_invoice_runs rir
      WHERE rir.company_id = $1
        AND rir.status IN ('failed', 'skipped')
        AND rir.run_date >= CURRENT_DATE - INTERVAL '30 days'
      ORDER BY rir.created_at DESC, rir.id DESC
      LIMIT $2`,
    [companyId, SAMPLE_LIMIT]
  ).catch(() => ({ rows: [] as any[] }));
  const countRes = await tx.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM recurring_invoice_runs
      WHERE company_id = $1 AND status IN ('failed', 'skipped')
        AND run_date >= CURRENT_DATE - INTERVAL '30 days'`,
    [companyId]
  ).catch(() => ({ rows: [{ n: '0' }] as Array<{ n: string }> }));
  const count = Number(countRes.rows[0]?.n ?? res.rows.length);
  return {
    name: 'recurringRunFailuresSkips30d',
    ok: count === 0,
    count,
    samples: res.rows.map((r: any) => ({
      runId: Number(r.id),
      recurringInvoiceId: Number(r.recurring_invoice_id),
      runDate: r.run_date,
      status: r.status,
      errorCode: r.error_code || null,
      skipReason: r.skip_reason || null,
    })),
  };
}

async function duplicateCustomersCheck(tx: Transaction, companyId: number): Promise<CommercialHealthCheck> {
  const groups: Array<Record<string, unknown>> = [];
  const dupQueries: Array<{ key: string; sql: string }> = [
    {
      key: 'companyName',
      sql: `SELECT LOWER(company_name) AS dup_key, COUNT(*)::int AS n
              FROM customers
             WHERE company_id = $1 AND company_name IS NOT NULL AND TRIM(company_name) <> ''
             GROUP BY LOWER(company_name) HAVING COUNT(*) > 1 ORDER BY n DESC LIMIT 5`,
    },
    {
      key: 'email',
      sql: `SELECT LOWER(email) AS dup_key, COUNT(*)::int AS n
              FROM customers
             WHERE company_id = $1 AND email IS NOT NULL AND TRIM(email) <> ''
             GROUP BY LOWER(email) HAVING COUNT(*) > 1 ORDER BY n DESC LIMIT 5`,
    },
    {
      key: 'phone',
      sql: `SELECT phone AS dup_key, COUNT(*)::int AS n
              FROM customers
             WHERE company_id = $1 AND phone IS NOT NULL AND TRIM(phone) <> ''
             GROUP BY phone HAVING COUNT(*) > 1 ORDER BY n DESC LIMIT 5`,
    },
    {
      key: 'taxRegistrationNumber',
      sql: `SELECT tax_registration_number AS dup_key, COUNT(*)::int AS n
              FROM customers
             WHERE company_id = $1 AND tax_registration_number IS NOT NULL AND TRIM(tax_registration_number) <> ''
             GROUP BY tax_registration_number HAVING COUNT(*) > 1 ORDER BY n DESC LIMIT 5`,
    },
  ];
  let count = 0;
  for (const q of dupQueries) {
    const res = await tx.query<any>(q.sql, [companyId]).catch(() => ({ rows: [] as any[] }));
    for (const r of res.rows) {
      count += Number(r.n);
      groups.push({ key: q.key, value: r.dup_key, occurrences: Number(r.n) });
    }
  }
  return {
    name: 'duplicateCustomerBusinessKeys',
    ok: count === 0,
    count,
    samples: groups.slice(0, SAMPLE_LIMIT),
  };
}

export async function getCommercialHealth(
  tx: Transaction,
  companyId: number
): Promise<CommercialHealthReport> {
  const checks: CommercialHealthCheck[] = [];
  const runners: Array<() => Promise<CommercialHealthCheck>> = [
    () => stockBalanceDriftCheck(tx, companyId),
    () => customerBalanceVarianceCheck(tx, companyId),
    () => partiallyAppliedCreditMemosCheck(tx, companyId),
    () => cancelledSosWithInvoicesCheck(tx, companyId),
    () => overdueSentInvoicesCheck(tx, companyId),
    () => recurringRunFailuresCheck(tx, companyId),
    () => duplicateCustomersCheck(tx, companyId),
  ];
  for (const run of runners) {
    try {
      checks.push(await run());
    } catch (err: any) {
      checks.push({
        name: 'unknownCheck',
        ok: false,
        count: 1,
        samples: [{ error: err?.message || String(err) }],
      });
    }
  }
  return {
    companyId,
    generatedAt: new Date().toISOString(),
    ok: checks.every(c => c.ok),
    checks,
  };
}
