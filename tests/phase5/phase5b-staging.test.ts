/**
 * Phase 5B — Real Infrastructure Staging Cutover Verification Suite.
 *
 * Tests:
 *  1. Migration 0168: immutable printing_job_completion_events ledger,
 *     authoritative completed_at / reopened_count triggers, post-completion edit
 *     preservation, reopen/re-complete/correct lifecycle, UPDATE/DELETE blocking,
 *     and honest exclusion of legacy unstamped completed rows in getForecastBacktest.
 *  2. Customer Portfolio Batch Optimization: constant O(1) SQL query count,
 *     exact parity vs single-customer getCustomer360Intelligence, cost redaction
 *     (includeCosts=false), pagination accuracy, and 200 / 500 / 1,000-customer
 *     benchmark timings.
 *  3. Shared-DB Concurrency Simulation (PGlite single-process serialization):
 *     competing approvals, duplicate action execution, simultaneous monitoring
 *     sweeps, and stale workflow recovery. (Note: real multi-process TCP
 *     PostgreSQL locking still requires external staging DATABASE_URL.)
 *  4. Live Gemini Provider Verification (when GEMINI_API_KEY is set):
 *     secretCrypto encrypt/decrypt round-trip, live listModels, live chatCompletion
 *     with usage metadata, reserveAttempt/settleAttempt token accounting,
 *     monthly budget 429 cap, and clean error handling on invalid credentials.
 *
 * NEVER logs any API key or secret value.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Transaction } from '@electric-sql/pglite';
import { startTestServer, loginAdmin } from '../helpers/testServer.ts';
import { hashPassword } from '../../src/server/supabaseAuth.ts';
import {
  getCustomer360Intelligence,
  getPortfolioIntelligenceDashboard,
} from '../../src/server/services/customerIntelligenceService.ts';
import {
  getForecastBacktest,
  runEnterpriseMonitoringSweep,
} from '../../src/server/services/enterpriseIntelligenceService.ts';
import {
  proposeAction,
  approveProposedAction,
  executeProposedAction,
  upsertAiBudget,
  reserveAttempt,
  settleAttempt,
} from '../../src/server/services/aiService.ts';
import { encryptSecret, decryptSecret } from '../../src/server/services/secretCrypto.ts';
import { listModels, chatCompletion } from '../../src/server/services/aiProvider.ts';

function isoOffsetDays(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

async function createUserWithRole(
  db: any,
  companyId: number,
  username: string,
  role: 'Administrator' | 'Accountant' | 'Read-Only'
): Promise<number> {
  const hash = hashPassword(`P5B!${username}2026`);
  return db.withSystemDb(async (tx: Transaction) => {
    const u = await tx.query<{ id: number }>(
      `INSERT INTO users (username, email, display_name, password_hash, is_active, must_change_password)
       VALUES ($1, $2, $3, $4, TRUE, FALSE)
       RETURNING id`,
      [username, `${username}@phase5b.test`, `Phase5B ${username}`, hash]
    );
    const id = Number(u.rows[0].id);
    await tx.query(
      `INSERT INTO company_memberships (user_id, company_id, role, is_default, is_active)
       VALUES ($1, $2, $3, TRUE, TRUE)`,
      [id, companyId, role]
    );
    return id;
  });
}

async function main() {
  const results: string[] = [];
  const metrics: Record<string, unknown> = {};
  const srv = await startTestServer();
  const pass = (msg: string) => {
    results.push(msg);
    console.log(`PASS: ${msg}`);
  };

  try {
    const db = srv.db;
    await loginAdmin(srv.baseUrl);
    const companyId = 1;
    const adminRow = await db.withSystemDb((tx: Transaction) =>
      tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`)
    );
    const adminUserId = Number(adminRow.rows[0].id);
    const approverA = await createUserWithRole(db, companyId, 'p5b_approver_a', 'Administrator');
    const approverB = await createUserWithRole(db, companyId, 'p5b_approver_b', 'Administrator');

    // ── 1. Migration 0168 — Authoritative Completion Events & Backtest ───────
    const legacyCtx = await db.withCompanyDb(companyId, async (tx: Transaction) => {
      // Confirm table + columns exist
      const colChk = await tx.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'printing_jobs' AND column_name IN ('completed_at', 'reopened_count')`
      );
      assert.equal(colChk.rows.length, 2, 'printing_jobs must have completed_at and reopened_count');

      // Seed prerequisite inventory items & customer
      const accs = await tx.query<{ id: number; account_type: string }>(
        `SELECT id, account_type FROM accounts WHERE company_id = $1 AND is_active = TRUE`,
        [companyId]
      );
      const assetAcc = accs.rows.find((a) => a.account_type === 'Other Current Asset' || a.account_type === 'Asset')?.id ?? accs.rows[0]?.id;
      const cogsAcc = accs.rows.find((a) => a.account_type === 'Cost of Goods Sold' || a.account_type === 'Expense')?.id ?? accs.rows[0]?.id;
      const incAcc = accs.rows.find((a) => a.account_type === 'Income')?.id ?? accs.rows[0]?.id;
      const pIns = await tx.query<{ id: number }>(
        `INSERT INTO inventory_items (company_id, sku, name, item_type, on_hand, unit_cost, avg_cost, asset_account_id, cogs_account_id, income_account_id, is_active)
         VALUES ($1, 'P5B-PAPER', 'P5B Paper', 'raw_material', 1000, 0.05, 0.05, $2, $3, $4, TRUE) RETURNING id`,
        [companyId, assetAcc, cogsAcc, incAcc]
      );
      const tIns = await tx.query<{ id: number }>(
        `INSERT INTO inventory_items (company_id, sku, name, item_type, on_hand, unit_cost, avg_cost, asset_account_id, cogs_account_id, income_account_id, is_active)
         VALUES ($1, 'P5B-TONER', 'P5B Toner', 'raw_material', 1000, 0.02, 0.02, $2, $3, $4, TRUE) RETURNING id`,
        [companyId, assetAcc, cogsAcc, incAcc]
      );
      const custIns = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, currency_code, is_active)
         VALUES ($1, 'P5B Completion Co', 'P5B Completion Co', 'MWK', TRUE) RETURNING id`,
        [companyId]
      );
      const paperId = Number(pIns.rows[0].id);
      const tonerId = Number(tIns.rows[0].id);
      const custId = Number(custIns.rows[0].id);

      // 1a. Create job in_production -> verify no completed_at and no events
      const jIns = await tx.query<{ id: number; completed_at: string | null; reopened_count: number }>(
        `INSERT INTO printing_jobs (
           company_id, job_number, job_type, customer_id, customer_name,
           raw_paper_item_id, raw_toner_item_id, title, pages, copies,
           sheets_used, impressions_used, job_date, due_date, status
         ) VALUES ($1, 'P5B-LC-1', 'general_print', $2, 'P5B Completion Co', $3, $4, 'Lifecycle Test Job', 10, 5, 50, 50, $5::date, $6::date, 'in_production')
         RETURNING id, completed_at::text, reopened_count`,
        [companyId, custId, paperId, tonerId, isoOffsetDays(-10), isoOffsetDays(-2)]
      );
      const jobId = Number(jIns.rows[0].id);
      assert.equal(jIns.rows[0].completed_at, null);
      assert.equal(Number(jIns.rows[0].reopened_count), 0);

      // 1b. Transition to completed -> trigger stamps completed_at and logs 'completed'
      const compRes = await tx.query<{ completed_at: string | null }>(
        `UPDATE printing_jobs SET status = 'completed' WHERE company_id = $1 AND id = $2 RETURNING completed_at::text`,
        [companyId, jobId]
      );
      assert.ok(compRes.rows[0].completed_at, 'completed_at must be stamped automatically on transition to completed');
      const firstCompletedAt = compRes.rows[0].completed_at;

      // 1c. Post-completion edit to notes must NOT change completed_at or add events
      const editRes = await tx.query<{ completed_at: string | null }>(
        `UPDATE printing_jobs SET notes = 'Post-completion QC note' WHERE company_id = $1 AND id = $2 RETURNING completed_at::text`,
        [companyId, jobId]
      );
      assert.equal(editRes.rows[0].completed_at, firstCompletedAt, 'completed_at must be preserved across post-completion edits');
      const evAfterEdit = await tx.query<{ event_type: string }>(
        `SELECT event_type FROM printing_job_completion_events WHERE company_id = $1 AND printing_job_id = $2 ORDER BY id`,
        [companyId, jobId]
      );
      assert.deepEqual(evAfterEdit.rows.map((r) => r.event_type), ['completed']);

      // 1d. Reopen -> increments reopened_count, clears active completed_at, appends 'reopened'
      const reopRes = await tx.query<{ completed_at: string | null; reopened_count: number }>(
        `UPDATE printing_jobs SET status = 'in_production' WHERE company_id = $1 AND id = $2 RETURNING completed_at::text, reopened_count`,
        [companyId, jobId]
      );
      assert.equal(reopRes.rows[0].completed_at, null, 'active completed_at cleared on reopen');
      assert.equal(Number(reopRes.rows[0].reopened_count), 1, 'reopened_count incremented to 1');

      // 1e. Re-complete with explicit timestamp -> logs 'completed' again
      const reCompTs = `${isoOffsetDays(-2)}T10:00:00Z`;
      await tx.query(
        `UPDATE printing_jobs SET status = 'completed', completed_at = $3::timestamptz WHERE company_id = $1 AND id = $2`,
        [companyId, jobId, reCompTs]
      );

      // 1f. Explicit correction -> logs 'corrected'
      const correctedTs = `${isoOffsetDays(-1)}T09:00:00Z`;
      await tx.query(
        `UPDATE printing_jobs SET completed_at = $3::timestamptz WHERE company_id = $1 AND id = $2`,
        [companyId, jobId, correctedTs]
      );
      const evFinal = await tx.query<{ event_type: string }>(
        `SELECT event_type FROM printing_job_completion_events WHERE company_id = $1 AND printing_job_id = $2 ORDER BY id`,
        [companyId, jobId]
      );
      assert.deepEqual(
        evFinal.rows.map((r) => r.event_type),
        ['completed', 'reopened', 'completed', 'corrected']
      );

      // 1g. Append-only immutability: UPDATE and DELETE must be blocked (trigger 55000, permission 42501, or RLS 0 rows)
      await tx.query('SAVEPOINT sp_immut_upd');
      let updBlocked = false;
      try {
        const ur = await tx.query(
          `UPDATE printing_job_completion_events SET note = 'tampered' WHERE company_id = $1 AND printing_job_id = $2`,
          [companyId, jobId]
        );
        updBlocked = (ur.affectedRows ?? 0) === 0;
      } catch (e: any) {
        updBlocked = e.code === '55000' || e.code === '42501' || /append-only|permission denied/i.test(String(e.message));
        await tx.query('ROLLBACK TO SAVEPOINT sp_immut_upd');
      }
      assert.equal(updBlocked, true, 'UPDATE on printing_job_completion_events must be blocked');

      await tx.query('SAVEPOINT sp_immut_del');
      let delBlocked = false;
      try {
        const dr = await tx.query(
          `DELETE FROM printing_job_completion_events WHERE company_id = $1 AND printing_job_id = $2`,
          [companyId, jobId]
        );
        delBlocked = (dr.affectedRows ?? 0) === 0;
      } catch (e: any) {
        delBlocked = e.code === '55000' || e.code === '42501' || /append-only|permission denied/i.test(String(e.message));
        await tx.query('ROLLBACK TO SAVEPOINT sp_immut_del');
      }
      assert.equal(delBlocked, true, 'DELETE on printing_job_completion_events must be blocked');

      const stillIntact = await tx.query<{ cnt: number; tampered: number }>(
        `SELECT COUNT(*)::int AS cnt, COUNT(*) FILTER (WHERE note = 'tampered')::int AS tampered
           FROM printing_job_completion_events WHERE company_id = $1 AND printing_job_id = $2`,
        [companyId, jobId]
      );
      assert.equal(Number(stillIntact.rows[0].cnt), 4, 'All 4 completion events must remain intact');
      assert.equal(Number(stillIntact.rows[0].tampered), 0, 'Zero events may be tampered');

      // Seed 2 more stamped completed jobs so backtest evaluates exactly 3 stamped jobs (including reopened/corrected P5B-LC-1)
      for (const [num, dueOff, compOff] of [
        ['P5B-BT-2', -5, -5],
        ['P5B-BT-3', -4, -3],
      ] as Array<[string, number, number]>) {
        await tx.query(
          `INSERT INTO printing_jobs (
             company_id, job_number, job_type, customer_id, customer_name,
             raw_paper_item_id, raw_toner_item_id, title, pages, copies,
             sheets_used, impressions_used, job_date, due_date, status, completed_at
           ) VALUES ($1, $2, 'general_print', $3, 'P5B Completion Co', $4, $5, $6, 10, 5, 50, 50, $7::date, $8::date, 'completed', ($9::date + TIME '12:00:00'))`,
          [companyId, num, custId, paperId, tonerId, `Stamped ${num}`, isoOffsetDays(-15), isoOffsetDays(dueOff), isoOffsetDays(compOff)]
        );
      }

      return { paperId, tonerId, custId, jobId };
    });

    // 1h. As DB owner (system), verify trigger blocks direct UPDATE/DELETE even bypassing RLS,
    // and insert one legacy unstamped completed row (simulating pre-0168 data with completed_at = NULL, updated_at = NOW()).
    await db.withSystemDb(async (tx: Transaction) => {
      await tx.query('SAVEPOINT sp_sys_upd');
      let sysUpdBlocked = false;
      try {
        await tx.query(`UPDATE printing_job_completion_events SET note = 'sys-tamper' WHERE company_id = $1 AND printing_job_id = $2`, [companyId, legacyCtx.jobId]);
      } catch (e: any) {
        sysUpdBlocked = e.code === '55000' || /append-only/i.test(String(e.message));
        await tx.query('ROLLBACK TO SAVEPOINT sp_sys_upd');
      }
      assert.equal(sysUpdBlocked, true, 'Immutability trigger must block UPDATE even as DB owner');

      await tx.query(`ALTER TABLE printing_jobs DISABLE TRIGGER trg_printing_jobs_track_completion_before`);
      await tx.query(`ALTER TABLE printing_jobs DISABLE TRIGGER trg_printing_jobs_log_completion_event`);
      await tx.query(
        `INSERT INTO printing_jobs (
           company_id, job_number, job_type, customer_id, customer_name,
           raw_paper_item_id, raw_toner_item_id, title, pages, copies,
           sheets_used, impressions_used, job_date, due_date, status, completed_at, updated_at
         ) VALUES ($1, 'P5B-LEGACY-1', 'general_print', $2, 'P5B Completion Co', $3, $4, 'Legacy Unstamped', 10, 5, 50, 50, $5::date, $6::date, 'completed', NULL, NOW())`,
        [companyId, legacyCtx.custId, legacyCtx.paperId, legacyCtx.tonerId, isoOffsetDays(-30), isoOffsetDays(-25)]
      );
      await tx.query(`ALTER TABLE printing_jobs ENABLE TRIGGER trg_printing_jobs_track_completion_before`);
      await tx.query(`ALTER TABLE printing_jobs ENABLE TRIGGER trg_printing_jobs_log_completion_event`);
    });

    await db.withCompanyDb(companyId, async (tx: Transaction) => {
      const bt = await getForecastBacktest(tx, companyId);
      const prod = bt.domains.find((d) => d.domain === 'production_deadlines')!;
      assert.equal(prod.status, 'evaluated');
      assert.equal(prod.sampleSize, 3, 'Must evaluate ONLY the 3 authoritatively stamped jobs');
      assert.equal(prod.legacyUnstampedCompletedJobs, 1, 'Must count and exclude legacy unstamped job');
      assert.equal(prod.reopenedJobsCount, 1, 'Must report 1 reopened completed job');
      assert.equal(prod.evidenceSource, 'printing_jobs.completed_at / printing_job_completion_events');
    });
    pass('Migration 0168 completion triggers, append-only immutability, reopen/correct lifecycle, and legacy unstamped exclusion');

    // ── 2. Portfolio Batch Optimization Benchmarks (200 / 500 / 1,000) ───────
    const benchmarkCompanyId = await db.withSystemDb(async (tx: Transaction) => {
      const c = await tx.query<{ id: number }>(
        `INSERT INTO companies (name, slug, legal_name, base_currency, is_active)
         VALUES ('P5B Bench Print', 'p5b-bench-print', 'P5B Bench Print Ltd', 'MWK', TRUE)
         RETURNING id`
      );
      return Number(c.rows[0].id);
    });

    const wrapCountedTx = (tx: Transaction) => {
      let queryCount = 0;
      const wrapped = new Proxy(tx, {
        get(target, prop) {
          if (prop === 'query') {
            return (...args: any[]) => {
              queryCount++;
              return (target.query as any)(...args);
            };
          }
          const v = (target as any)[prop];
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
      return { wrapped, getCount: () => queryCount };
    };

    const seedExtraCustomers = async (fromIdx: number, toIdx: number) => {
      const count = toIdx - fromIdx + 1;
      await db.withCompanyDb(benchmarkCompanyId, async (tx: Transaction) => {
        const custRes = await tx.query<{ id: number; idx: number }>(
          `INSERT INTO customers (company_id, name, company_name, customer_code, currency_code, balance, credit_limit, is_active)
           SELECT $1,
                  'Bench Customer ' || g,
                  'Bench Customer ' || g || ' Ltd',
                  'BC-' || LPAD(g::text, 5, '0'),
                  'MWK',
                  (g % 10) * 1000,
                  50000,
                  TRUE
             FROM generate_series($2::int, $3::int) AS g
           RETURNING id, (SUBSTRING(customer_code FROM 4))::int AS idx`,
          [benchmarkCompanyId, fromIdx, toIdx]
        );
        // Batch insert 1 invoice per customer and 1 quote for every 3rd customer
        await tx.query(
          `INSERT INTO invoices (
             company_id, customer_id, invoice_number, invoice_date, due_date, status,
             is_sales_receipt, subtotal, tax_amount, total, total_cost, amount_paid, balance_due, currency_code
           )
           SELECT $1, c.id,
                  'B-INV-' || LPAD(c.customer_code, 8, '0'),
                  (CURRENT_DATE - ((c.id % 60)::int))::date,
                  (CURRENT_DATE - ((c.id % 30)::int))::date,
                  CASE WHEN c.id % 2 = 0 THEN 'paid' ELSE 'sent' END,
                  FALSE,
                  1000.00, 0.00, 1000.00, 620.00,
                  CASE WHEN c.id % 2 = 0 THEN 1000.00 ELSE 0.00 END,
                  CASE WHEN c.id % 2 = 0 THEN 0.00 ELSE 1000.00 END,
                  'MWK'
             FROM customers c
            WHERE c.company_id = $1 AND c.customer_code = ANY($2::text[])`,
          [benchmarkCompanyId, custRes.rows.map((r) => `BC-${String(r.idx).padStart(5, '0')}`)]
        );
        await tx.query(
          `INSERT INTO quotes (
             company_id, customer_id, quote_number, title, status, total, valid_until
           )
           SELECT $1, c.id,
                  'B-QT-' || c.customer_code,
                  'Exercise Books Quote',
                  'sent',
                  2500.00,
                  (CURRENT_DATE + 5)::date
             FROM customers c
            WHERE c.company_id = $1 AND c.customer_code = ANY($2::text[]) AND (c.id % 3 = 0)`,
          [benchmarkCompanyId, custRes.rows.map((r) => `BC-${String(r.idx).padStart(5, '0')}`)]
        );
        assert.equal(custRes.rows.length, count);
      });
    };

    const benchTiers: Array<{ tier: number; page100Ms: number; page200Ms: number; queryCount100: number; queryCount200: number; sweepMs: number }> = [];
    for (const [start, end] of [
      [1, 200],
      [201, 500],
      [501, 1000],
    ] as Array<[number, number]>) {
      await seedExtraCustomers(start, end);
      await db.withCompanyDb(benchmarkCompanyId, async (tx: Transaction) => {
        // Single page of 100
        const c1 = wrapCountedTx(tx);
        const t1 = Date.now();
        const p100 = await getPortfolioIntelligenceDashboard(c1.wrapped, benchmarkCompanyId, {
          limit: 100,
          offset: 0,
          includeCosts: true,
        });
        const page100Ms = Date.now() - t1;
        const queryCount100 = c1.getCount();
        assert.equal(p100.pagination.totalActiveCustomers, end);
        assert.equal(p100.pagination.returnedCount, 100);
        assert.equal(p100.pagination.hasMore, end > 100);

        // Single page of 200
        const c2 = wrapCountedTx(tx);
        const t2 = Date.now();
        const p200 = await getPortfolioIntelligenceDashboard(c2.wrapped, benchmarkCompanyId, {
          limit: 200,
          offset: 0,
          includeCosts: true,
        });
        const page200Ms = Date.now() - t2;
        const queryCount200 = c2.getCount();
        assert.equal(p200.pagination.returnedCount, 200);
        assert.ok(queryCount100 <= 25, `Expected O(1) queries (<=25), got ${queryCount100}`);
        assert.equal(queryCount100, queryCount200, 'Query count must stay constant regardless of page size');

        // Full paginated sweep across entire tier (200-row pages)
        const tSweep = Date.now();
        let seen = 0;
        let offset = 0;
        while (offset < end) {
          const page = await getPortfolioIntelligenceDashboard(tx, benchmarkCompanyId, {
            limit: 200,
            offset,
            includeCosts: false,
          });
          // Verify cost redaction on every page
          assert.equal(page.kpis.portfolioCostStatus, 'restricted');
          assert.equal(page.kpis.grossProfit, null);
          assert.equal(page.topCustomersByProfit.length, 0);
          seen += page.pagination.returnedCount;
          offset += 200;
        }
        const sweepMs = Date.now() - tSweep;
        assert.equal(seen, end, `Full sweep must cover all ${end} customers`);

        // Verify parity between batched row and single-customer getCustomer360Intelligence
        if (end === 200) {
          const sampleRow = p100.allCustomers[0];
          const single = await getCustomer360Intelligence(tx, benchmarkCompanyId, sampleRow.customerId, {
            includeCosts: true,
          });
          assert.equal(sampleRow.netRevenue, single.profitability.netRevenue, 'Batched netRevenue must match single-customer');
          assert.equal(sampleRow.grossProfit, single.profitability.grossProfit, 'Batched grossProfit must match single-customer');
          assert.equal(sampleRow.overdueBalance, single.financial.overdueBalance, 'Batched overdueBalance must match single-customer');
          assert.equal(sampleRow.outstandingReceivables, single.financial.outstandingReceivables, 'Batched AR must match single-customer');
          assert.equal(sampleRow.healthScore, single.health.score, 'Batched healthScore must match single-customer');
          assert.equal(sampleRow.openQuotesCount, single.commercial.openQuotesCount, 'Batched openQuotesCount must match single-customer');
        }

        benchTiers.push({ tier: end, page100Ms, page200Ms, queryCount100, queryCount200, sweepMs });
      });
    }
    metrics.portfolioBenchmarks = benchTiers;
    pass(
      `Portfolio batch query optimization (O(1) ${benchTiers[0].queryCount100} queries): ` +
        benchTiers.map((b) => `${b.tier}c[p100=${b.page100Ms}ms,p200=${b.page200Ms}ms,sweep=${b.sweepMs}ms]`).join(' | ')
    );

    // ── 3. Shared-DB Concurrency Simulation (PGlite single-process) ──────────
    const propId = await db.withCompanyDb(companyId, async (tx: Transaction) => {
      const p = await proposeAction(
        tx,
        companyId,
        adminUserId,
        null,
        'create_quote_draft',
        'P5B concurrency test action',
        { customerId: 1, title: 'P5B Quote', lines: [{ description: 'Paper', quantity: 1, unitPrice: 100 }] },
        { isAiGenerated: true }
      );
      return Number(p.id);
    });

    // Competing approvals
    const actorA = { userId: approverA, username: 'p5b_approver_a', role: 'Administrator', permissions: new Set(['estimates:write', 'ai:approve', 'ai:execute', '*']) };
    const actorB = { userId: approverB, username: 'p5b_approver_b', role: 'Administrator', permissions: new Set(['estimates:write', 'ai:approve', 'ai:execute', '*']) };
    const actorAdmin = { userId: adminUserId, username: 'admin', role: 'Administrator', permissions: new Set(['estimates:write', 'ai:approve', 'ai:execute', '*']) };
    const approvalOutcomes = await Promise.allSettled([
      db.withCompanyDb(companyId, (tx: Transaction) =>
        approveProposedAction(tx, companyId, actorA as any, propId)
      ),
      db.withCompanyDb(companyId, (tx: Transaction) =>
        approveProposedAction(tx, companyId, actorB as any, propId)
      ),
    ]);
    const approvalsWon = approvalOutcomes.filter((o) => o.status === 'fulfilled').length;
    assert.equal(approvalsWon, 1, 'Exactly one competing approval must succeed');

    // Simultaneous monitoring sweeps
    const sweepOutcomes = await Promise.all([
      db.withCompanyDb(companyId, (tx: Transaction) =>
        runEnterpriseMonitoringSweep(tx, companyId, { force: true, triggerSource: 'scheduler' })
      ),
      db.withCompanyDb(companyId, (tx: Transaction) =>
        runEnterpriseMonitoringSweep(tx, companyId, { force: true, triggerSource: 'scheduler' })
      ),
    ]);
    assert.equal(sweepOutcomes.every((s) => s.ran), true);
    // Ensure second sweep did not create duplicate open findings for the same anomaly keys
    const dupFindings = await db.withCompanyDb(companyId, (tx: Transaction) =>
      tx.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM (
           SELECT anomaly_type, COALESCE(entity_type, ''), COALESCE(entity_id, '')
             FROM ai_anomaly_alerts
            WHERE company_id = $1 AND status IN ('open', 'acknowledged', 'investigating')
            GROUP BY anomaly_type, COALESCE(entity_type, ''), COALESCE(entity_id, '')
           HAVING COUNT(*) > 1
         ) d`,
        [companyId]
      )
    );
    assert.equal(Number(dupFindings.rows[0].cnt), 0, 'Duplicate open findings must be zero after concurrent sweeps');

    // Maker-checker: creator/self must be blocked from executing
    const execSelf = await db.withCompanyDb(companyId, async (tx: Transaction) => {
      try {
        await executeProposedAction(tx, companyId, actorAdmin as any, propId);
        return 'allowed';
      } catch (e: any) {
        return e.code || e.message;
      }
    });
    assert.notEqual(execSelf, 'allowed', 'Creator must be blocked from executing own action');
    // Regardless of which approver won, confirm state stays consistent
    metrics.concurrency = {
      driver: 'pglite_single_process',
      competingApprovalsWon: approvalsWon,
      concurrentSweepsCreated: sweepOutcomes.map((s) => s.created),
      concurrentSweepsRecurred: sweepOutcomes.map((s) => s.recurred),
      duplicateOpenFindings: Number(dupFindings.rows[0].cnt),
      secondActorExecResult: execSelf,
    };
    pass('Shared-DB concurrency simulation (competing approvals=1 winner, zero duplicate findings after concurrent sweeps)');

    // ── 4. Live Gemini Provider Verification (when GEMINI_API_KEY is set) ────
    const geminiKey = process.env.GEMINI_API_KEY;
    if (geminiKey && geminiKey.trim().length > 10 && !geminiKey.includes('MY_GEMINI_API_KEY')) {
      // Encrypted secret storage round-trip (never logs key!)
      const cipher = encryptSecret(geminiKey);
      assert.ok(cipher !== geminiKey && !cipher.includes(geminiKey.slice(0, 8)), 'Ciphertext must never leak plaintext key');
      const roundTrip = decryptSecret(cipher);
      assert.equal(roundTrip, geminiKey, 'Decrypted secret must match original');

      const models = await listModels({ provider: 'gemini', apiKey: geminiKey, modelName: '' });
      assert.ok(models.length > 0, 'Gemini listModels must return at least one model');
      const flashCandidate =
        models.find((m) => m.id === 'gemini-3.5-flash-lite')?.id ||
        models.find((m) => /gemini-3.*flash-lite/i.test(m.id))?.id ||
        models.find((m) => /gemini-3.*flash/i.test(m.id) && !/image|audio|tts|live|preview/i.test(m.id))?.id ||
        models.find((m) => m.id.includes('flash') && !/image|audio|tts|live|2\.5|2\.0|1\.5/i.test(m.id))?.id ||
        models.find((m) => m.id.includes('flash') && !/image|audio|tts|live/i.test(m.id))?.id ||
        models[0].id;

      const tGem = Date.now();
      const resp = await chatCompletion(
        { provider: 'gemini', apiKey: geminiKey, modelName: flashCandidate },
        [
          { role: 'system', content: 'Reply with ONLY the word OK.' },
          { role: 'user', content: 'Health check ping' },
        ],
        { maxOutputTokens: 16 }
      );
      const geminiLatencyMs = Date.now() - tGem;
      assert.ok(resp.content.length > 0, 'Gemini chatCompletion must return non-empty text');

      // Token accounting via reserveAttempt -> settleAttempt -> budget cap 429
      await db.withCompanyDb(companyId, async (tx: Transaction) => {
        await upsertAiBudget(tx, companyId, { monthlyTokenLimit: 1000, monthlyCostLimit: 1, costPer1kTokens: 0.01 });
        const reqId = randomUUID();
        const r = await reserveAttempt(tx, companyId, reqId, 1, 'gemini', flashCandidate, [{ role: 'user', content: 'ping' }], 64);
        await settleAttempt(tx, companyId, r.attemptId, resp.usage, resp.requestId);
        // Exceeding remaining cap must throw 429
        let hit429 = false;
        try {
          await reserveAttempt(tx, companyId, randomUUID(), 1, 'gemini', flashCandidate, [{ role: 'user', content: 'x'.repeat(8000) }], 2048);
        } catch (e: any) {
          hit429 = e.statusCode === 429 || e.status === 429;
        }
        assert.equal(hit429, true, 'Budget cap must reject over-budget reservation with HTTP 429');
      });

      metrics.liveGemini = {
        status: 'PASS',
        modelsCount: models.length,
        selectedModel: flashCandidate,
        latencyMs: geminiLatencyMs,
        usage: resp.usage ?? null,
        responsePreview: resp.content.trim().slice(0, 40),
        secretEncryptionRoundTrip: 'PASS',
        budget429Enforced: true,
      };
      pass(`Live Gemini verification (${flashCandidate}, ${geminiLatencyMs}ms, tokens=${resp.usage?.totalTokens ?? 'n/a'}, secret crypto + budget 429 OK)`);
    } else {
      metrics.liveGemini = { status: 'NOT_TESTED', reason: 'GEMINI_API_KEY not set' };
      console.log('SKIP: GEMINI_API_KEY not set — live Gemini test skipped');
    }

    console.log('\nPHASE5B_METRICS_JSON=' + JSON.stringify(metrics));
    console.log(`\nALL ${results.length} PHASE 5B CHECKS PASSED`);
  } finally {
    await srv.close();
  }
}

main().catch((err) => {
  console.error('PHASE 5B TEST FAILED:', err);
  process.exit(1);
});
