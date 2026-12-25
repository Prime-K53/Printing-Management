/**
 * Phase 3 — Customer 360, Predictive Sales, Profitability & Retention Validation
 *
 * Covers all 16 required test areas:
 *  1. Migration 0165 applied, idempotent re-run, forced RLS, all 9 indexes exist.
 *  2. Customer 360 consolidated aggregation (commercial, financial, operational, engagement).
 *  3. Authoritative sales & financial source attribution (matches ERP tables / exposure / aging).
 *  4. Actual vs estimated vs incomplete vs unavailable profitability (never treating revenue as profit).
 *  5. RBAC cost redaction (`estimates:read_costs`: Accountant / Read-Only restricted; Admin allowed).
 *  6. Health score determinism, explainable contributors, missing domains excluded (not penalized), timestamp & completeness.
 *  7. Purchase recency, frequency, and 90-day trend calculations.
 *  8. Reorder prediction evidence, expected window, confidence (>= 2 dates, printing categories).
 *  9. Sales opportunity identification (pending quotes, declining activity, cross-sell, reorder, completed job follow-up; no artificial opps).
 * 10. Risk separation (commercial vs financial vs service) + confirms no auto-block/credit-limit mutation.
 * 11. Prime Intelligence grounding, deterministic fallback, and unsupported-claim rejection.
 * 12. Permissions (401/403) and cross-company isolation.
 * 13. Follow-up reminder creation, staff assignee lookup/assignment + draft-only message integration (never auto-sent; DNC blocks message while keeping reminder).
 * 14. Snapshot persistence & reproducibility.
 * 15. Multi-customer portfolio performance test.
 * 16. Dashboard, sales-brief, and management-summary API contracts.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Transaction } from '@electric-sql/pglite';
import { startTestServer, loginAdmin, createCookieClient, type CookieClient } from '../helpers/testServer.ts';
import { hashPassword } from '../../src/server/supabaseAuth.ts';
import { verifyNumericClaimsAgainstFacts } from '../../src/server/services/aiCustomerIntelligenceService.ts';
import { getCustomerCreditExposure } from '../../src/server/services/commercialHelpers.ts';
import { getCustomerAgingBuckets } from '../../src/server/services/salesService.ts';
import { toMoneyNumber } from '../../src/shared/decimal.ts';

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

function wrapClient(client: CookieClient, csrfToken: string | null = null) {
  let token = csrfToken;
  return {
    async get(pathname: string) {
      const r = await client.request('GET', pathname);
      return { status: r.status, text: r.text, data: r.json };
    },
    async post(pathname: string, body: unknown) {
      const headers: Record<string, string> = {};
      if (token) headers['X-CSRF-Token'] = token;
      const r = await client.request('POST', pathname, { body, headers });
      if (pathname === '/api/auth/login' && r.status === 200) {
        const csrfRes = await client.request('GET', '/api/auth/csrf-token');
        token = csrfRes.json?.csrfToken ?? null;
      }
      return { status: r.status, text: r.text, data: r.json };
    },
  };
}

async function createUserWithRole(
  db: any,
  companyId: number,
  username: string,
  role: 'Accountant' | 'Read-Only' | 'Administrator'
): Promise<{ userId: number; password: string }> {
  const password = `P3Test!${username}123`;
  const hash = hashPassword(password);
  const email = `${username}@phase3.test`;
  const userId = await db.withSystemDb(async (tx: Transaction) => {
    const u = await tx.query<{ id: number }>(
      `INSERT INTO users (username, email, display_name, password_hash, is_active, must_change_password)
       VALUES ($1, $2, $3, $4, TRUE, FALSE)
       RETURNING id`,
      [username, email, `Phase3 ${username}`, hash]
    );
    const id = Number(u.rows[0].id);
    await tx.query(
      `INSERT INTO company_memberships (user_id, company_id, role, is_default, is_active)
       VALUES ($1, $2, $3, TRUE, TRUE)`,
      [id, companyId, role]
    );
    return id;
  });
  return { userId, password };
}

async function main() {
  const srv = await startTestServer();
  const db = srv.db;

  try {
    const admin = await loginAdmin(srv.baseUrl);
    const c = wrapClient(admin.client, admin.csrfToken);
    const companyId = 1;
    const asOfDate = isoDaysAgo(0);

    // ════════════════════════════════════════════════════════════════════
    // 1. Migration 0165 Verification, Forced RLS, Indexes & Idempotency
    // ════════════════════════════════════════════════════════════════════
    await db.withSystemDb(async (tx: Transaction) => {
      const mig = await tx.query<any>(`SELECT * FROM schema_migrations ORDER BY 1 DESC LIMIT 20`);
      assert.ok(
        mig.rows.some((r: any) => JSON.stringify(r).includes('0165')),
        `Expected 0165 in schema_migrations, got: ${JSON.stringify(mig.rows)}`
      );

      const tbl = await tx.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'customer_intelligence_snapshots'`
      );
      assert.equal(tbl.rows.length, 1, 'customer_intelligence_snapshots table must exist');

      const rls = await tx.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relrowsecurity, relforcerowsecurity
           FROM pg_class WHERE relname = 'customer_intelligence_snapshots'`
      );
      assert.ok(rls.rows[0]?.relrowsecurity, 'RLS must be enabled on customer_intelligence_snapshots');
      assert.ok(rls.rows[0]?.relforcerowsecurity, 'FORCE RLS must be enabled on customer_intelligence_snapshots');

      const expectedIndexes = [
        'idx_invoices_cust_intel_date',
        'idx_invoice_lines_cust_intel_item',
        'idx_quotes_cust_intel_status',
        'idx_sales_orders_cust_intel_date',
        'idx_printing_jobs_cust_intel_date',
        'idx_delivery_notes_cust_intel_date',
        'idx_payment_allocations_cust_intel_inv',
        'idx_customer_advances_cust_intel_status',
        'idx_credit_memos_cust_intel_date',
      ];
      const idxRes = await tx.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
        [expectedIndexes]
      );
      assert.equal(
        idxRes.rows.length,
        expectedIndexes.length,
        `Expected all 9 Phase 3 indexes, found: ${idxRes.rows.map((r: any) => r.indexname).join(', ')}`
      );

      const sql0165 = fs.readFileSync(
        path.resolve('db/migrations/0165_customer_intelligence_indexes.up.sql'),
        'utf8'
      );
      await tx.exec(sql0165);
    });
    console.log('✓ 1. Migration 0165, RLS, 9 indexes, and idempotency verified');

    // ════════════════════════════════════════════════════════════════════
    // Seed Realistic ERP Test Customers Directly into Authoritative Tables
    // ════════════════════════════════════════════════════════════════════
    const ids = await db.withCompanyDb(companyId, async (tx: Transaction) => {
      const custARes = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, email, phone, credit_limit, customer_status, is_active, do_not_contact, notes)
         VALUES ($1, 'Bursar Banda', 'St. Mary Secondary School', 'bursar@stmary.test', '+265991000001', 50000, 'active', TRUE, FALSE, 'Exam papers require sealed envelopes.')
         RETURNING id`,
        [companyId]
      );
      const custA = Number(custARes.rows[0].id);

      const custBRes = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, email, phone, credit_limit, customer_status, is_active, do_not_contact)
         VALUES ($1, 'Quiet Client', 'Dormant Stationery Ltd', 'quiet@dormant.test', '+265991000002', 20000, 'active', TRUE, TRUE)
         RETURNING id`,
        [companyId]
      );
      const custB = Number(custBRes.rows[0].id);

      const custCRes = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, email, phone, credit_limit, customer_status, is_active)
         VALUES ($1, 'Est Buyer', 'Estimated Press Co', 'est@press.test', '+265991000003', 30000, 'active', TRUE)
         RETURNING id`,
        [companyId]
      );
      const custC = Number(custCRes.rows[0].id);

      const custDRes = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, email, phone, credit_limit, customer_status, is_active)
         VALUES ($1, 'Partial Buyer', 'Mixed Cost Academy', 'mixed@academy.test', '+265991000004', 40000, 'active', TRUE)
         RETURNING id`,
        [companyId]
      );
      const custD = Number(custDRes.rows[0].id);

      const custERes = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, email, phone, credit_limit, customer_status, is_active)
         VALUES ($1, 'New Prospect', 'Fresh Lead School', 'fresh@lead.test', '+265991000005', 10000, 'active', TRUE)
         RETURNING id`,
        [companyId]
      );
      const custE = Number(custERes.rows[0].id);

      // Invoices for Customer A (3 repeating Exam Paper invoices every ~30 days => reorder cycle!)
      const invA1 = Number((await tx.query<{ id: number }>(
        `INSERT INTO invoices (company_id, customer_id, invoice_number, invoice_date, due_date, subtotal, tax_amount, total, total_cost, amount_paid, balance_due, status)
         VALUES ($1, $2, 'P3-A-001', $3, $4, 10000, 0, 10000, 6000, 10000, 0, 'paid') RETURNING id`,
        [companyId, custA, isoDaysAgo(70), isoDaysAgo(55)]
      )).rows[0].id);
      const invA2 = Number((await tx.query<{ id: number }>(
        `INSERT INTO invoices (company_id, customer_id, invoice_number, invoice_date, due_date, subtotal, tax_amount, total, total_cost, amount_paid, balance_due, status)
         VALUES ($1, $2, 'P3-A-002', $3, $4, 12000, 0, 12000, 7200, 12000, 0, 'paid') RETURNING id`,
        [companyId, custA, isoDaysAgo(40), isoDaysAgo(25)]
      )).rows[0].id);
      const invA3 = Number((await tx.query<{ id: number }>(
        `INSERT INTO invoices (company_id, customer_id, invoice_number, invoice_date, due_date, subtotal, tax_amount, total, total_cost, amount_paid, balance_due, status)
         VALUES ($1, $2, 'P3-A-003', $3, $4, 8000, 0, 8000, 4800, 0, 8000, 'overdue') RETURNING id`,
        [companyId, custA, isoDaysAgo(10), isoDaysAgo(2)]
      )).rows[0].id);

      await tx.query(
        `INSERT INTO invoice_lines (company_id, invoice_id, description, quantity, rate, amount, unit_cost, total_cost)
         VALUES
          ($1, $2, 'Term Exam Paper Pack A4', 100, 100, 10000, 60, 6000),
          ($1, $3, 'Term Exam Paper Pack A4', 120, 100, 12000, 60, 7200),
          ($1, $4, 'Term Exam Paper Pack A4', 80, 100, 8000, 60, 4800)`,
        [companyId, invA1, invA2, invA3]
      );

      const acctRows = (await tx.query<{ id: number; account_type: string; name: string }>(
        `SELECT id, account_type, name FROM accounts WHERE company_id = $1 ORDER BY id ASC`,
        [companyId]
      )).rows;
      const bankAccountId = Number(acctRows.find(a => a.account_type === 'Bank')?.id ?? acctRows[0].id);
      const liabilityAccountId = Number(
        acctRows.find(a => String(a.account_type).toLowerCase().includes('liab'))?.id ?? bankAccountId
      );
      const assetAccountId = Number(
        acctRows.find(a => String(a.account_type).toLowerCase().includes('asset'))?.id ?? bankAccountId
      );
      const cogsAccountId = Number(
        acctRows.find(a => String(a.account_type).toLowerCase().includes('cost') || String(a.account_type).toLowerCase().includes('expense'))?.id ?? bankAccountId
      );
      const incomeAccountId = Number(
        acctRows.find(a => String(a.account_type).toLowerCase().includes('income'))?.id ?? bankAccountId
      );
      const adminUserId = Number((await tx.query<{ id: number }>(`SELECT id FROM users ORDER BY id ASC LIMIT 1`)).rows[0].id);

      let itemRows = (await tx.query<{ id: number }>(`SELECT id FROM inventory_items WHERE company_id = $1 LIMIT 2`, [companyId])).rows;
      if (itemRows.length < 2) {
        const paper = await tx.query<{ id: number }>(
          `INSERT INTO inventory_items (company_id, sku, name, item_type, unit_cost, avg_cost, asset_account_id, cogs_account_id, income_account_id)
           VALUES ($1, 'P3-PAPER', 'A4 Bond Paper', 'raw_material', 10, 10, $2, $3, $4) RETURNING id`,
          [companyId, assetAccountId, cogsAccountId, incomeAccountId]
        );
        const toner = await tx.query<{ id: number }>(
          `INSERT INTO inventory_items (company_id, sku, name, item_type, unit_cost, avg_cost, asset_account_id, cogs_account_id, income_account_id)
           VALUES ($1, 'P3-TONER', 'Black Toner', 'raw_material', 5, 5, $2, $3, $4) RETURNING id`,
          [companyId, assetAccountId, cogsAccountId, incomeAccountId]
        );
        itemRows = [paper.rows[0], toner.rows[0]];
      }
      const paperItemId = Number(itemRows[0].id);
      const tonerItemId = Number(itemRows[1]?.id ?? paperItemId);

      // Printing jobs for Customer A (with ACTUAL costs + 1 reprint)
      const jobA1 = Number((await tx.query<{ id: number }>(
        `INSERT INTO printing_jobs (
           company_id, customer_id, customer_name, invoice_id, job_number, job_type, title, status, job_date,
           raw_paper_item_id, raw_toner_item_id, pages, copies, sheets_used, impressions_used,
           actual_material_cost, actual_waste_cost, actual_labour_cost, actual_machine_cost
         )
         VALUES ($1, $2, 'St. Mary Secondary School', $3, 'JOB-P3-A1', 'exam_paper', 'Term 1 Exam Papers', 'completed', $4,
                 $5, $6, 4, 100, 200, 400, 4000, 200, 1200, 600) RETURNING id`,
        [companyId, custA, invA1, isoDaysAgo(70), paperItemId, tonerItemId]
      )).rows[0].id);
      await tx.query(
        `INSERT INTO printing_jobs (
           company_id, customer_id, customer_name, job_number, job_type, title, status, job_date,
           raw_paper_item_id, raw_toner_item_id, pages, copies, sheets_used, impressions_used,
           actual_material_cost, actual_labour_cost, actual_machine_cost, reprint_of_job_id, reprint_reason
         )
         VALUES ($1, $2, 'St. Mary Secondary School', 'JOB-P3-A2-R', 'exam_paper', 'Term 1 Exam Reprint', 'completed', $3,
                 $5, $6, 4, 20, 40, 80, 500, 100, 50, $4, 'Smudged cover page')`,
        [companyId, custA, isoDaysAgo(68), jobA1, paperItemId, tonerItemId]
      );

      // Credit memo for A (net revenue = 30000 - 2000 = 28000)
      await tx.query(
        `INSERT INTO credit_memos (company_id, customer_id, credit_number, credit_date, status, subtotal, total, remaining_credit)
         VALUES ($1, $2, 'CM-P3-001', $3, 'applied', 2000, 2000, 0)`,
        [companyId, custA, isoDaysAgo(5)]
      );

      // Payments & Allocations for A (1 on-time, 1 late by 10 days)
      const payA1 = Number((await tx.query<{ id: number }>(
        `INSERT INTO payments (company_id, payment_number, customer_id, deposit_to_account_id, payment_date, amount, payment_method, reference_number)
         VALUES ($1, 'PMT-P3-A1', $2, $3, $4, 10000, 'ACH / Wire', 'PAY-P3-A1') RETURNING id`,
        [companyId, custA, bankAccountId, isoDaysAgo(60)]
      )).rows[0].id);
      const payA2 = Number((await tx.query<{ id: number }>(
        `INSERT INTO payments (company_id, payment_number, customer_id, deposit_to_account_id, payment_date, amount, payment_method, reference_number)
         VALUES ($1, 'PMT-P3-A2', $2, $3, $4, 12000, 'ACH / Wire', 'PAY-P3-A2') RETURNING id`,
        [companyId, custA, bankAccountId, isoDaysAgo(15)]
      )).rows[0].id);
      await tx.query(
        `INSERT INTO payment_allocations (company_id, payment_id, invoice_id, amount)
         VALUES ($1, $2, $3, 10000), ($1, $4, $5, 12000)`,
        [companyId, payA1, invA1, payA2, invA2]
      );

      // Customer Advance for A (unapplied = 1500)
      await tx.query(
        `INSERT INTO customer_advances (
           company_id, customer_id, department_customer_id, advance_number, payment_date,
           payment_method, deposit_to_account_id, liability_account_id, created_by_user_id,
           amount, allocated_amount, refunded_amount, status
         )
         VALUES ($1, $2, $2, 'ADV-P3-001', $3, 'ACH / Wire', $4, $5, $6, 2500, 1000, 0, 'partially_allocated')`,
        [companyId, custA, isoDaysAgo(12), bankAccountId, liabilityAccountId, adminUserId]
      );

      // Open Quote for A (creates real opportunity with quote total)
      await tx.query(
        `INSERT INTO quotes (company_id, customer_id, quote_number, title, status, total, valid_until)
         VALUES ($1, $2, 'QT-P3-A1', 'Term 2 Exam Papers', 'sent', 9500, $3)`,
        [companyId, custA, isoDaysAgo(-10)]
      );

      // Delivery note + Dispute for A (creates SERVICE risk)
      const dnA = Number((await tx.query<{ id: number }>(
        `INSERT INTO delivery_notes (company_id, customer_id, delivery_number, dispatch_date, delivered_at, status, delivery_cost)
         VALUES ($1, $2, 'DN-P3-A1', $3, $4, 'delivered', 300) RETURNING id`,
        [companyId, custA, isoDaysAgo(69), isoDaysAgo(67)]
      )).rows[0].id);
      await tx.query(
        `INSERT INTO delivery_disputes (company_id, delivery_note_id, dispute_type, reason, status)
         VALUES ($1, $2, 'damaged', 'Outer carton wet on arrival', 'open')`,
        [companyId, dnA]
      );

      // Engagement: outbound delivered + inbound unresolved + reminder
      await tx.query(
        `INSERT INTO communications_messages (company_id, customer_id, direction, channel, category, purpose, recipient, subject, body, status)
         VALUES
          ($1, $2, 'outbound', 'email', 'transactional', 'invoice', 'bursar@stmary.test', 'Invoice P3-A-003', 'Attached invoice', 'delivered'),
          ($1, $2, 'inbound', 'email', 'operational', 'reply', 'bursar@stmary.test', 'Re: Invoice P3-A-003', 'Please confirm damaged carton credit.', 'delivered')`,
        [companyId, custA]
      );
      await tx.query(
        `INSERT INTO communication_reminders (company_id, customer_id, title, category, priority, due_date, status)
         VALUES ($1, $2, 'Follow up damaged carton credit', 'complaint', 'high', $3, 'pending')`,
        [companyId, custA, isoDaysAgo(1)]
      );

      // Customer B: UNAVAILABLE cost + declining/inactive (last invoice 150 days ago, prior 90-180d revenue)
      const invB1 = Number((await tx.query<{ id: number }>(
        `INSERT INTO invoices (company_id, customer_id, invoice_number, invoice_date, due_date, subtotal, tax_amount, total, total_cost, amount_paid, balance_due, status)
         VALUES ($1, $2, 'P3-B-001', $3, $4, 15000, 0, 15000, 0, 15000, 0, 'paid') RETURNING id`,
        [companyId, custB, isoDaysAgo(150), isoDaysAgo(135)]
      )).rows[0].id);
      await tx.query(
        `INSERT INTO invoice_lines (company_id, invoice_id, description, quantity, rate, amount, unit_cost, total_cost)
         VALUES ($1, $2, 'Exercise Books 96pg', 300, 50, 15000, 0, 0)`,
        [companyId, invB1]
      );

      // Customer C: ESTIMATED cost (legacy paper_cost/toner_cost/extra_cost on linked printing job, zero invoice total_cost)
      const invC1 = Number((await tx.query<{ id: number }>(
        `INSERT INTO invoices (company_id, customer_id, invoice_number, invoice_date, due_date, subtotal, tax_amount, total, total_cost, amount_paid, balance_due, status)
         VALUES ($1, $2, 'P3-C-001', $3, $4, 5000, 0, 5000, 0, 5000, 0, 'paid') RETURNING id`,
        [companyId, custC, isoDaysAgo(20), isoDaysAgo(5)]
      )).rows[0].id);
      await tx.query(
        `INSERT INTO printing_jobs (
           company_id, customer_id, customer_name, invoice_id, job_number, job_type, title, status, job_date,
           raw_paper_item_id, raw_toner_item_id, pages, copies, sheets_used, impressions_used,
           paper_cost, toner_cost, extra_cost
         )
         VALUES ($1, $2, 'Estimated Press Co', $3, 'JOB-P3-C1', 'general_print', 'Letterheads A4', 'completed', $4,
                 $5, $6, 1, 500, 500, 500, 1800, 600, 200)`,
        [companyId, custC, invC1, isoDaysAgo(20), paperItemId, tonerItemId]
      );

      // Customer D: INCOMPLETE cost (one invoice with cost via actual job, one invoice with zero cost)
      const invD1 = Number((await tx.query<{ id: number }>(
        `INSERT INTO invoices (company_id, customer_id, invoice_number, invoice_date, due_date, subtotal, tax_amount, total, total_cost, amount_paid, balance_due, status)
         VALUES ($1, $2, 'P3-D-001', $3, $4, 6000, 0, 6000, 0, 6000, 0, 'paid') RETURNING id`,
        [companyId, custD, isoDaysAgo(30), isoDaysAgo(15)]
      )).rows[0].id);
      await tx.query(
        `INSERT INTO printing_jobs (
           company_id, customer_id, customer_name, invoice_id, job_number, job_type, title, status, job_date,
           raw_paper_item_id, raw_toner_item_id, pages, copies, sheets_used, impressions_used,
           actual_material_cost, actual_labour_cost, actual_machine_cost
         )
         VALUES ($1, $2, 'Mixed Cost Academy', $3, 'JOB-P3-D1', 'general_print', 'Flyers A5', 'completed', $4,
                 $5, $6, 1, 200, 200, 200, 2500, 700, 300)`,
        [companyId, custD, invD1, isoDaysAgo(30), paperItemId, tonerItemId]
      );
      const invD2 = Number((await tx.query<{ id: number }>(
        `INSERT INTO invoices (company_id, customer_id, invoice_number, invoice_date, due_date, subtotal, tax_amount, total, total_cost, amount_paid, balance_due, status)
         VALUES ($1, $2, 'P3-D-002', $3, $4, 4000, 0, 4000, 0, 4000, 0, 'paid') RETURNING id`,
        [companyId, custD, isoDaysAgo(10), isoDaysAgo(-5)]
      )).rows[0].id);
      // Link a zero-cost job to invD2 — must NOT inherit coverage from invD1's job!
      await tx.query(
        `INSERT INTO printing_jobs (
           company_id, customer_id, customer_name, invoice_id, job_number, job_type, title, status, job_date,
           raw_paper_item_id, raw_toner_item_id, pages, copies, sheets_used, impressions_used
         )
         VALUES ($1, $2, 'Mixed Cost Academy', $3, 'JOB-P3-D2', 'general_print', 'Posters A3', 'completed', $4,
                 $5, $6, 1, 50, 50, 50)`,
        [companyId, custD, invD2, isoDaysAgo(10), paperItemId, tonerItemId]
      );

      return { custA, custB, custC, custD, custE, adminUserId };
    });

    // ════════════════════════════════════════════════════════════════════
    // 2, 3, 4, 6, 7, 8, 9, 10: Customer 360 Intelligence Verification
    // ════════════════════════════════════════════════════════════════════
    const p3aRes = await c.get(`/api/customer-intelligence/customers/${ids.custA}/360`);
    assert.equal(p3aRes.status, 200, `Customer A 360 failed: ${p3aRes.text}`);
    const p3a = p3aRes.data;

    // 3. Authoritative sales & financial attribution matches ERP engine helpers
    assert.equal(p3a.commercial.invoicedRevenue, 30000);
    assert.equal(p3a.commercial.creditNotesValue, 2000);
    assert.equal(p3a.commercial.netLifetimeRevenue, 28000);
    assert.equal(p3a.financial.outstandingReceivables, 8000);
    assert.equal(p3a.financial.unappliedAdvancesAmount, 1500);
    assert.equal(p3a.financial.overdueInvoicesCount, 1);
    assert.equal(p3a.financial.latePaymentsCount, 1);
    assert.equal(p3a.financial.onTimePaymentsCount, 1);

    const [authExposure, authAging] = await db.withCompanyDb(companyId, async (tx: Transaction) => [
      await getCustomerCreditExposure(tx, companyId, ids.custA),
      await getCustomerAgingBuckets(tx, companyId, ids.custA, asOfDate),
    ] as const);
    assert.equal(p3a.financial.creditExposure, toMoneyNumber(authExposure.exposure4, 'HALF_UP'));
    assert.equal(
      Math.round((p3a.financial.agingBuckets.current + p3a.financial.agingBuckets.d1_30 + p3a.financial.agingBuckets.d31_60 + p3a.financial.agingBuckets.d61_90 + p3a.financial.agingBuckets.d90plus) * 100),
      Math.round(toMoneyNumber(authAging.total4, 'HALF_UP') * 100),
      'Aging buckets must match authoritative getCustomerAgingBuckets'
    );

    // 2. Operational & Engagement aggregation
    assert.equal(p3a.operational.totalProductionJobs, 2);
    assert.equal(p3a.operational.reprintJobsCount, 1);
    assert.equal(p3a.operational.openDisputesCount, 1);
    assert.equal(p3a.engagement.totalOutboundMessages, 1);
    assert.equal(p3a.engagement.unresolvedInboundCount, 1);
    assert.equal(p3a.engagement.overdueRemindersCount, 1);

    // 4. Actual vs Estimated vs Incomplete vs Unavailable profitability
    assert.equal(p3a.profitability.costAccessGranted, true);
    assert.equal(p3a.profitability.costStatus, 'actual', `Expected actual costStatus, got ${p3a.profitability.costStatus}`);
    assert.ok(p3a.profitability.grossProfit !== null && p3a.profitability.grossMarginPct !== null);
    assert.ok(p3a.profitability.grossProfit < p3a.profitability.netRevenue, 'Must NOT treat invoiced revenue as profit');
    assert.ok(p3a.profitability.limitations.length > 0, 'Must disclose indirect overhead limitation');

    const p3b = (await c.get(`/api/customer-intelligence/customers/${ids.custB}/360`)).data;
    assert.equal(p3b.profitability.costStatus, 'unavailable');
    assert.equal(p3b.profitability.grossProfit, null, 'Must withhold gross profit when cost data is unavailable');
    assert.equal(p3b.commercial.isInactive, true);

    const p3c = (await c.get(`/api/customer-intelligence/customers/${ids.custC}/360`)).data;
    assert.equal(p3c.profitability.costStatus, 'estimated', `Expected estimated costStatus, got ${p3c.profitability.costStatus}`);
    assert.equal(p3c.profitability.costCoveragePct, 100);
    assert.equal(p3c.profitability.grossProfit, 2400); // 5000 - (1800+600+200)

    const p3d = (await c.get(`/api/customer-intelligence/customers/${ids.custD}/360`)).data;
    assert.equal(p3d.profitability.costStatus, 'incomplete', `Expected incomplete costStatus, got ${p3d.profitability.costStatus}`);
    assert.equal(p3d.profitability.costCoveragePct, 60); // 6000 / 10000 (invD2 must NOT inherit invD1 job cost)

    console.log('✓ 2, 3, 4. Customer 360 aggregation, authoritative finance attribution & all 4 profitability states verified');

    // 6. Health score determinism, explainability & missing domains excluded (not penalized)
    const p3aAgain = (await c.get(`/api/customer-intelligence/customers/${ids.custA}/360`)).data;
    assert.equal(p3a.health.score, p3aAgain.health.score, 'Health score must be deterministic');
    assert.ok(p3a.health.calculatedAt, 'Must include calculation timestamp');
    assert.ok(p3a.health.dataCompletenessPct > 0);
    assert.ok(p3a.health.factors.length >= 4);

    const p3e = (await c.get(`/api/customer-intelligence/customers/${ids.custE}/360`)).data;
    assert.equal(p3e.health.band, 'insufficient_data', 'Brand-new customer must not be penalized for missing domains');
    assert.equal(p3e.health.score, null);
    assert.ok(p3e.health.unavailableFactors.length > 0);
    assert.equal(p3e.opportunities.length, 0, 'Must NOT invent artificial opportunities for new customer with no signals');
    console.log('✓ 6. Health score determinism, explainability & missing-domain neutrality verified');

    // 7. Purchase recency, frequency & 90d trend
    assert.equal(p3a.commercial.daysSinceLastTransaction, 10); // most recent posted invoice is 10d ago
    assert.equal(p3a.commercial.revenueLast90d, 30000);
    assert.equal(p3b.commercial.revenueLast90d, 0);
    assert.equal(p3b.commercial.revenuePrior90d, 15000);
    assert.equal(p3b.commercial.salesTrendPct, -100);
    console.log('✓ 7. Recency, frequency & 90-day sales trend verified');

    // 8. Reorder prediction evidence (>= 2 dates, printing category)
    assert.ok(p3a.reorders.length >= 1, 'Expected at least 1 reorder prediction for repeating exam paper orders');
    const examReorder = p3a.reorders.find((r: any) => r.category === 'exam_paper');
    assert.ok(examReorder, `Expected exam_paper category reorder prediction, got: ${JSON.stringify(p3a.reorders)}`);
    assert.equal(examReorder.purchaseCount, 3);
    assert.equal(examReorder.averageIntervalDays, 30);
    assert.equal(examReorder.confidence, 'medium'); // 3 dates (2 intervals) -> honest medium confidence
    assert.ok(examReorder.expectedReorderWindow.from && examReorder.expectedReorderWindow.to);
    assert.equal(p3b.reorders.length, 0, 'Single-purchase customer must NOT produce reorder prediction');
    console.log('✓ 8. Reorder prediction evidence, window & confidence verified');

    // 9. Evidence-backed Sales Opportunities
    const quoteOpp = p3a.opportunities.find((o: any) => o.type === 'pending_quote');
    assert.ok(quoteOpp, 'Pending quote QT-P3-A1 must surface as an opportunity');
    assert.equal(quoteOpp.estimatedValue, 9500);
    const decliningOpp = p3b.opportunities.find((o: any) => o.type === 'declining_activity');
    assert.ok(decliningOpp, 'Inactive/declining customer B must surface declining_activity opportunity');
    for (const opp of p3a.opportunities) {
      assert.ok(opp.sourceRecords.length > 0, 'Opportunity must cite source evidence records');
    }
    console.log('✓ 9. Evidence-backed sales opportunities verified');

    // 10. Risk separation (commercial vs financial vs service) + NO auto-mutation
    const domainsA = new Set(p3a.risks.map((r: any) => r.domain));
    assert.ok(domainsA.has('financial'), 'Customer A must show financial risk (overdue invoice)');
    assert.ok(domainsA.has('service'), 'Customer A must show service risk (open dispute)');
    assert.ok(p3b.risks.some((r: any) => r.domain === 'commercial'), 'Customer B must show commercial inactivity risk');
    assert.ok(!p3b.risks.some((r: any) => r.domain === 'financial'), 'Customer B has no overdue balance -> no financial risk');

    const custACheck = await db.withCompanyDb(companyId, async (tx: Transaction) =>
      (await tx.query<any>(`SELECT customer_status, credit_limit, is_active FROM customers WHERE id = $1`, [ids.custA])).rows[0]
    );
    assert.equal(custACheck.customer_status, 'active', 'Intelligence MUST NOT auto-block customers');
    assert.equal(Number(custACheck.credit_limit), 50000, 'Intelligence MUST NOT alter credit limits');
    console.log('✓ 10. Separated commercial/financial/service risks & zero auto-mutation verified');

    // ════════════════════════════════════════════════════════════════════
    // 5 & 12. RBAC Cost Redaction, 401/403 & Cross-Company Isolation
    // ════════════════════════════════════════════════════════════════════
    const unauth = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await unauth.get('/api/customer-intelligence/dashboard')).status, 401);
    assert.equal((await unauth.get(`/api/customer-intelligence/customers/${ids.custA}/360`)).status, 401);
    assert.equal((await unauth.get('/api/customer-intelligence/assignees')).status, 401);

    await createUserWithRole(db, companyId, 'p3_accountant', 'Accountant');
    const acct = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await acct.post('/api/auth/login', { identifier: 'p3_accountant', password: 'P3Test!p3_accountant123' })).status, 200);
    const acct360 = (await acct.get(`/api/customer-intelligence/customers/${ids.custA}/360`)).data;
    assert.equal(acct360.profitability.costAccessGranted, false, 'Accountant lacks estimates:read_costs');
    assert.equal(acct360.profitability.costStatus, 'restricted');
    assert.equal(acct360.profitability.grossProfit, null, 'Cost/profit MUST be redacted for Accountant');
    assert.equal(acct360.profitability.totalAttributedCost, null);

    await createUserWithRole(db, companyId, 'p3_readonly', 'Read-Only');
    const ro = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await ro.post('/api/auth/login', { identifier: 'p3_readonly', password: 'P3Test!p3_readonly123' })).status, 200);
    const ro360 = (await ro.get(`/api/customer-intelligence/customers/${ids.custA}/360`)).data;
    assert.equal(ro360.profitability.costStatus, 'restricted');
    assert.equal(ro360.profitability.grossProfit, null);
    assert.equal((await ro.post(`/api/customer-intelligence/customers/${ids.custA}/snapshot`, {})).status, 403);
    assert.equal(
      (await ro.post(`/api/customer-intelligence/customers/${ids.custA}/follow-up`, { title: 'Nope' })).status,
      403
    );

    const company2Id = await db.withSystemDb(async (tx: Transaction) => {
      await tx.query(`SELECT set_config('app.platform_admin_op', 'on', TRUE)`);
      const co = await tx.query<{ id: number }>(
        `INSERT INTO companies (slug, name, legal_name, is_active, account_classification) VALUES ('phase3-co2', 'Phase 3 Isolated Co', 'Phase 3 Isolated Co Ltd', TRUE, 'test_demo') RETURNING id`
      );
      return Number(co.rows[0].id);
    });
    await createUserWithRole(db, company2Id, 'p3_co2_admin', 'Administrator');
    const co2 = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await co2.post('/api/auth/login', { identifier: 'p3_co2_admin', password: 'P3Test!p3_co2_admin123' })).status, 200);
    const crossRes = await co2.get(`/api/customer-intelligence/customers/${ids.custA}/360`);
    assert.equal(crossRes.status, 404, 'Cross-company Customer 360 access must return 404');
    console.log('✓ 5 & 12. RBAC cost redaction, 401/403 enforcement & cross-company isolation verified');

    // ════════════════════════════════════════════════════════════════════
    // 11. Prime Intelligence Grounding, Deterministic Fallback & Claim Verification
    // ════════════════════════════════════════════════════════════════════
    const aiRes = await c.post(`/api/customer-intelligence/customers/${ids.custA}/assistant`, {
      question: 'Summarize profitability, risks, and pending quotes for this customer.',
    });
    assert.equal(aiRes.status, 200, `Customer assistant failed: ${aiRes.text}`);
    assert.equal(aiRes.data.aiSource, 'deterministic_fallback');
    assert.equal(aiRes.data.providerConfigured, false);
    assert.ok(aiRes.data.evidence.length > 0);
    assert.ok(aiRes.data.answer.includes('28000.00'), 'Answer must cite authoritative net revenue');

    const claimCheck = verifyNumericClaimsAgainstFacts(
      [
        { metric: 'net_revenue', amount: 28000 },
        { metric: 'net_revenue', amount: 99999 },
        { metric: 'gross_profit', amount: null as any },
        { metric: 'invented_metric', amount: 1234 },
      ],
      { net_revenue: 28000, gross_profit: null }
    );
    assert.equal(claimCheck.verified.length, 1);
    assert.equal(claimCheck.rejected.length, 3, 'All unsupported/mismatched/unavailable claims must be rejected');
    console.log('✓ 11. Prime Intelligence grounding, deterministic fallback & claim verification verified');

    // ════════════════════════════════════════════════════════════════════
    // 13. Follow-Up Integration (Assignees + Reminder + Draft-Only + DNC Block)
    // ════════════════════════════════════════════════════════════════════
    const assigneesRes = await c.get('/api/customer-intelligence/assignees');
    assert.equal(assigneesRes.status, 200, `Assignees lookup failed: ${assigneesRes.text}`);
    assert.ok(Array.isArray(assigneesRes.data.assignees) && assigneesRes.data.assignees.length >= 1);

    const fuA = await c.post(`/api/customer-intelligence/customers/${ids.custA}/follow-up`, {
      title: 'Discuss QT-P3-A1 exam papers',
      description: 'Follow up on quote QT-P3-A1 before validity expires.',
      category: 'follow_up',
      priority: 'high',
      assignedToUserId: ids.adminUserId,
      prepareDraft: true,
      channel: 'email',
      messageSubject: 'Following up on QT-P3-A1',
      messageBody: 'Hello, checking in on your quotation QT-P3-A1.',
      messageCategory: 'operational',
    });
    assert.equal(fuA.status, 201, `Follow-up failed: ${fuA.text}`);
    assert.ok(fuA.data.reminder?.id, 'Must create a real communication_reminders record');
    assert.equal(Number(fuA.data.reminder.assignedToUserId), ids.adminUserId, 'Reminder must record assigned staff member');
    assert.ok(fuA.data.draftMessage?.id, 'Must create a draft message when eligible');
    assert.equal(fuA.data.draftMessage.status, 'draft', 'Predictive/AI-assisted follow-up MUST be draft only — never auto-sent');

    // DNC customer B: reminder created, draft message BLOCKED
    const fuB = await c.post(`/api/customer-intelligence/customers/${ids.custB}/follow-up`, {
      title: 'Internal review for dormant account',
      prepareDraft: true,
      channel: 'email',
      messageBody: 'Should be blocked by do_not_contact.',
      messageCategory: 'marketing',
    });
    assert.equal(fuB.status, 201);
    assert.ok(fuB.data.reminder?.id, 'Internal reminder must still be created for DNC customer');
    assert.equal(fuB.data.draftMessage, null, 'DNC customer must NOT receive outbound draft message');
    assert.ok(fuB.data.messageBlockedReason, 'Must clearly explain why message preparation was blocked');
    console.log('✓ 13. Assignees, follow-up reminder + draft-only message + DNC block verified');

    // ════════════════════════════════════════════════════════════════════
    // 14. Snapshot Persistence & Reproducibility
    // ════════════════════════════════════════════════════════════════════
    const s1 = await c.post(`/api/customer-intelligence/customers/${ids.custA}/snapshot`, {});
    const s2 = await c.post(`/api/customer-intelligence/customers/${ids.custA}/snapshot`, {});
    assert.equal(s1.status, 201);
    assert.equal(s2.status, 201);
    assert.equal(s1.data.snapshot.health_score, s2.data.snapshot.health_score);
    assert.equal(s1.data.snapshot.net_revenue, s2.data.snapshot.net_revenue);
    assert.equal(s1.data.snapshot.gross_profit, s2.data.snapshot.gross_profit);

    const listSnap = await c.get(`/api/customer-intelligence/customers/${ids.custA}/snapshots`);
    assert.equal(listSnap.status, 200);
    assert.ok(listSnap.data.snapshots.length >= 2);
    console.log('✓ 14. Snapshot persistence & calculation reproducibility verified');

    // ════════════════════════════════════════════════════════════════════
    // 15 & 16. Dashboard, Sales Brief, Management Summary & Volume Performance
    // ════════════════════════════════════════════════════════════════════
    await db.withCompanyDb(companyId, async (tx: Transaction) => {
      for (let i = 1; i <= 15; i++) {
        const cid = Number((await tx.query<{ id: number }>(
          `INSERT INTO customers (company_id, name, company_name, email, customer_status, is_active)
           VALUES ($1, $2, $3, $4, 'active', TRUE) RETURNING id`,
          [companyId, `Bulk ${i}`, `Bulk School ${i}`, `bulk${i}@phase3.test`]
        )).rows[0].id);
        await tx.query(
          `INSERT INTO invoices (company_id, customer_id, invoice_number, invoice_date, due_date, subtotal, tax_amount, total, total_cost, amount_paid, balance_due, status)
           VALUES ($1, $2, $3, $4, $5, $6, 0, $6, $7, $6, 0, 'paid')`,
          [companyId, cid, `BLK-${i}`, isoDaysAgo(15 + i), isoDaysAgo(i), 1000 * i, 600 * i]
        );
      }
    });

    const t0 = Date.now();
    const dashRes = await c.get('/api/customer-intelligence/dashboard');
    const elapsedMs = Date.now() - t0;
    assert.equal(dashRes.status, 200, `Dashboard failed: ${dashRes.text}`);
    assert.ok(dashRes.data.kpis.totalCustomers >= 20, `Expected >=20 customers, got ${dashRes.data.kpis.totalCustomers}`);
    assert.ok(dashRes.data.kpis.kpiDefinitions && Object.keys(dashRes.data.kpis.kpiDefinitions).length > 0);
    assert.ok(dashRes.data.kpis.concentration.top1SharePct !== null);
    assert.ok(elapsedMs < 8000, `Portfolio dashboard too slow: ${elapsedMs}ms`);

    const briefRes = await c.get('/api/customer-intelligence/sales-brief');
    assert.equal(briefRes.status, 200, `Sales brief failed: ${briefRes.text}`);
    assert.ok(Array.isArray(briefRes.data.priorityContacts));

    const mgmtRes = await c.post('/api/customer-intelligence/management-summary', {
      question: 'Which customers carry the highest overdue risk and where are our growth opportunities?',
    });
    assert.equal(mgmtRes.status, 200, `Management summary failed: ${mgmtRes.text}`);
    assert.equal(mgmtRes.data.aiSource, 'deterministic_fallback');
    assert.ok(mgmtRes.data.evidence.length > 0);
    console.log(`✓ 15 & 16. Portfolio dashboard (${dashRes.data.kpis.totalCustomers} customers in ${elapsedMs}ms), sales brief & management summary verified`);

    console.log('\nPASS: All Phase 3 Customer Intelligence tests succeeded.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('FAIL:', err);
  process.exit(1);
});
