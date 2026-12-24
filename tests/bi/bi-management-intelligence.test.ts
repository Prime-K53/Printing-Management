/**
 * Phase M — Comprehensive integration tests for Prime Printing Management
 * Intelligence & Decision-Making (Phases B–K).
 *
 * Uses an isolated ephemeral PGlite database via `startTestServer()` so the
 * default local workspace database is never modified.
 */
import assert from 'node:assert/strict';
import { startTestServer, loginAdmin, createCookieClient } from '../helpers/testServer.ts';

async function main() {
  const srv = await startTestServer();
  try {
    const admin = await loginAdmin(srv.baseUrl);
    const c = admin.client;
    const csrfHeaders: Record<string, string> = admin.csrfToken ? { 'X-CSRF-Token': admin.csrfToken } : {};
    const meRes = await c.request('GET', '/api/auth/me');
    const companyId = Number(meRes.json?.activeCompany?.id ?? meRes.json?.companyId ?? 1);

    // Seed two distinct branches + invoices (including old invoice_date with future due_date)
    const fixtures = await srv.db.withSystemDb(async (tx: any) => {
      const custRes = await tx.query(
        `SELECT id FROM customers WHERE company_id = $1 ORDER BY id ASC LIMIT 1`,
        [companyId]
      );
      let customerId: number;
      if (custRes.rows.length > 0) {
        customerId = Number(custRes.rows[0].id);
      } else {
        const insC = await tx.query(
          `INSERT INTO customers (company_id, customer_type, name, company_name)
           VALUES ($1, 'school', 'Test School', 'Test School Ltd')
           RETURNING id`,
          [companyId]
        );
        customerId = Number(insC.rows[0].id);
      }

      const bA = await tx.query(
        `INSERT INTO customer_branches (company_id, customer_id, branch_name, branch_code)
         VALUES ($1, $2, 'Lilongwe Branch', 'LLW') RETURNING id`,
        [companyId, customerId]
      );
      const bB = await tx.query(
        `INSERT INTO customer_branches (company_id, customer_id, branch_name, branch_code)
         VALUES ($1, $2, 'Blantyre Branch', 'BLZ') RETURNING id`,
        [companyId, customerId]
      );
      const branchAId = Number(bA.rows[0].id);
      const branchBId = Number(bB.rows[0].id);

      // Invoice in Branch A: invoice_date 45 days ago, due_date 15 days IN THE FUTURE -> must age as 'current'
      await tx.query(
        `INSERT INTO invoices (
           company_id, invoice_number, customer_id, branch_id,
           invoice_date, due_date, status, subtotal, tax_amount, total, total_cost, amount_paid, balance_due
         ) VALUES (
           $1, 'MI-INV-CURR-A', $2, $3,
           CURRENT_DATE - 45, CURRENT_DATE + 15, 'sent', 1000.0000, 0.0000, 1000.0000, 400.0000, 0.0000, 1000.0000
         )`,
        [companyId, customerId, branchAId]
      );

      // Invoice in Branch B: overdue by 45 days -> must age as '31-60'
      await tx.query(
        `INSERT INTO invoices (
           company_id, invoice_number, customer_id, branch_id,
           invoice_date, due_date, status, subtotal, tax_amount, total, total_cost, amount_paid, balance_due
         ) VALUES (
           $1, 'MI-INV-OVD-B', $2, $3,
           CURRENT_DATE - 75, CURRENT_DATE - 45, 'overdue', 2000.0000, 0.0000, 2000.0000, 900.0000, 0.0000, 2000.0000
         )`,
        [companyId, customerId, branchBId]
      );

      // Voided & draft invoices must be excluded from AR aging and executive KPIs
      await tx.query(
        `INSERT INTO invoices (
           company_id, invoice_number, customer_id, branch_id,
           invoice_date, due_date, status, subtotal, tax_amount, total, total_cost, amount_paid, balance_due
         ) VALUES
           ($1, 'MI-INV-VOID', $2, $3, CURRENT_DATE - 10, CURRENT_DATE - 5, 'voided', 5000.0000, 0, 5000.0000, 0, 0, 5000.0000),
           ($1, 'MI-INV-DRAFT', $2, $3, CURRENT_DATE - 10, CURRENT_DATE - 5, 'draft', 3000.0000, 0, 3000.0000, 0, 0, 3000.0000)`,
        [companyId, customerId, branchAId]
      );

      const jrBefore = await tx.query(`SELECT COUNT(*)::int AS cnt FROM journal_transactions WHERE company_id = $1`, [companyId]);
      const payBefore = await tx.query(`SELECT COUNT(*)::int AS cnt FROM payments WHERE company_id = $1`, [companyId]);

      return {
        customerId,
        branchAId,
        branchBId,
        jrBefore: Number(jrBefore.rows[0].cnt),
        payBefore: Number(payBefore.rows[0].cnt),
      };
    });

    // 1. AR Ageing must strictly age by due_date and exclude voided/draft
    const ageingRes = await c.request('GET', '/api/bi/ar-ageing');
    assert.equal(ageingRes.status, 200, ageingRes.text);
    const bucketMap = new Map<string, number>(
      ageingRes.json.buckets.map((b: any) => [b.bucket, Number(b.amount)])
    );
    assert.ok((bucketMap.get('current') ?? 0) >= 1000, 'Future due_date invoice must land in current bucket');
    assert.ok((bucketMap.get('31-60') ?? 0) >= 2000, '45d past due_date invoice must land in 31-60 bucket');

    // Verify branch A filter on AR ageing only sees branch A invoice
    const ageingA = await c.request('GET', `/api/bi/ar-ageing?branchId=${fixtures.branchAId}`);
    assert.equal(ageingA.status, 200, ageingA.text);
    const totalA = ageingA.json.buckets.reduce((s: number, b: any) => s + Number(b.amount), 0);
    assert.equal(totalA, 1000, `Expected Branch A AR to be exactly 1000 (excluding voided/draft), got ${totalA}`);

    // 2. Executive summary returns GL-backed financial + operational KPIs & liquid split
    const execRes = await c.request('GET', '/api/bi/executive-summary?preset=fy');
    assert.equal(execRes.status, 200, execRes.text);
    assert.equal(execRes.json.period.isEqualLength, true, 'Prior comparison period must be equal length');
    assert.equal(execRes.json.scope.companyWideGlVisible, true);
    assert.ok(execRes.json.financialKpis.length >= 10, 'Expected full executive financial KPI suite');
    assert.ok(execRes.json.operationalKpis.length >= 10, 'Expected full executive operational KPI suite');
    assert.ok('cash' in execRes.json.liquidBalances && 'bank' in execRes.json.liquidBalances && 'mobileMoney' in execRes.json.liquidBalances);
    assert.ok('customerAdvancesLiability' in execRes.json.financialBasisDistinction);

    // 3. Branch comparison separates HQ, branches, and consolidated without double counting
    const bcRes = await c.request('GET', '/api/bi/branch-comparison?preset=custom&startDate=2020-01-01&endDate=2030-12-31');
    assert.equal(bcRes.status, 200, bcRes.text);
    assert.ok(bcRes.json.headOffice, 'Unrestricted admin must see Head Office statement');
    assert.ok(bcRes.json.consolidated, 'Unrestricted admin must see Consolidated statement');
    const sumSegmentRev =
      Number(bcRes.json.headOffice.revenue) +
      bcRes.json.branches.reduce((s: number, b: any) => s + Number(b.revenue), 0);
    assert.ok(
      Math.abs(sumSegmentRev - Number(bcRes.json.consolidated.revenue)) < 0.01,
      `Consolidated revenue (${bcRes.json.consolidated.revenue}) must equal HQ + branches (${sumSegmentRev})`
    );
    assert.ok(bcRes.json.unallocatedCosts !== null, 'Unallocated company overhead must be disclosed');

    // 4. Product profitability endpoint works
    const prodRes = await c.request('GET', '/api/bi/product-profitability?preset=fy');
    assert.equal(prodRes.status, 200, prodRes.text);
    assert.ok('summary' in prodRes.json && 'insights' in prodRes.json && Array.isArray(prodRes.json.items));

    // 5. Customer intelligence endpoint returns due-date aging + policyNote (no auto-blocking)
    const custRes = await c.request('GET', '/api/bi/customer-intelligence?preset=custom&startDate=2020-01-01&endDate=2030-12-31');
    assert.equal(custRes.status, 200, custRes.text);
    assert.ok(custRes.json.customers.length > 0);
    assert.match(custRes.json.policyNote, /never automatically blocked/i);

    // 6. Sales forecast separates actual vs forecast
    const sfRes = await c.request('GET', '/api/bi/sales-forecast?horizonMonths=3');
    assert.equal(sfRes.status, 200, sfRes.text);
    assert.ok(sfRes.json.forecast.series.some((p: any) => p.kind === 'forecast'), 'Forecast points must be clearly tagged');
    assert.ok(typeof sfRes.json.forecast.methodologySummary === 'string');

    // 7. Enhanced Cash-Flow Forecast supports collectionRatePct with ZERO posting side effects
    const cf100 = await c.request('GET', '/api/bi/cash-flow-forecast?horizonDays=90&collectionRatePct=100');
    const cf50 = await c.request('GET', '/api/bi/cash-flow-forecast?horizonDays=90&collectionRatePct=50');
    assert.equal(cf100.status, 200, cf100.text);
    assert.equal(cf50.status, 200, cf50.text);
    assert.equal(cf50.json.postingSideEffects, 'none');
    assert.ok(cf50.json.customerAdvancesLiabilityDisclosure, 'Must disclose Customer Advances liability');
    const in100 = Number(cf100.json.adjustedExpectedInflows);
    const in50 = Number(cf50.json.adjustedExpectedInflows);
    assert.ok(Math.abs(in50 - in100 * 0.5) < 0.05, `Expected 50% assumption (${in50}) to equal half of 100% (${in100})`);

    const afterPostingCheck = await srv.db.withSystemDb(async (tx: any) => {
      const jrAfter = await tx.query(`SELECT COUNT(*)::int AS cnt FROM journal_transactions WHERE company_id = $1`, [companyId]);
      const payAfter = await tx.query(`SELECT COUNT(*)::int AS cnt FROM payments WHERE company_id = $1`, [companyId]);
      return { jrAfter: Number(jrAfter.rows[0].cnt), payAfter: Number(payAfter.rows[0].cnt) };
    });
    assert.equal(afterPostingCheck.jrAfter, fixtures.jrBefore, 'Forecasting must NEVER create journals');
    assert.equal(afterPostingCheck.payAfter, fixtures.payBefore, 'Forecasting must NEVER create payments');

    // 8. Stock intelligence, production wastage, budget vs actual, exceptions
    const stockRes = await c.request('GET', '/api/bi/stock-intelligence');
    assert.equal(stockRes.status, 200, stockRes.text);
    assert.ok('rawMaterialValue' in stockRes.json.totals && 'reservedValueEstimate' in stockRes.json.totals);

    const pwRes = await c.request('GET', '/api/bi/production-wastage?preset=fy');
    assert.equal(pwRes.status, 200, pwRes.text);
    assert.match(pwRes.json.unitIntegrityNote, /never added together/i);

    const bvaRes = await c.request('GET', '/api/bi/budget-vs-actual');
    assert.equal(bvaRes.status, 200, bvaRes.text);
    assert.ok('branchBudgetScopeNote' in bvaRes.json);

    const exRes = await c.request('GET', '/api/bi/exceptions?status=open');
    assert.equal(exRes.status, 200, exRes.text);
    assert.ok(Array.isArray(exRes.json.exceptions));
    assert.ok(exRes.json.exceptions.some((e: any) => e.id === 'live-overdue-ar'), 'Seeded 45d overdue invoice should raise overdue AR exception');

    // 9. Cross-company parameter tampering must be rejected with 403
    const crossCompany = await c.request('GET', '/api/bi/executive-summary?companyId=999999');
    assert.equal(crossCompany.status, 403, `Expected 403 on cross-company tamper, got ${crossCompany.status}`);

    // 10. Branch restriction & RBAC enforcement:
    // Create a ProductionManager user restricted ONLY to branchAId
    await srv.db.withSystemDb(async (tx: any) => {
      const { hashPassword } = await import('../../src/server/supabaseAuth.ts');
      const pwHash = hashPassword('StrongPassword!123');
      const uRes = await tx.query(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('bi_pm_branch_a', 'bi_pm_branch_a@example.com', 'Branch A PM', $1, TRUE)
         RETURNING id::text`,
        [pwHash]
      );
      const uId = Number(uRes.rows[0].id);
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_active, allowed_branch_ids)
         VALUES ($1, $2, 'ProductionManager', TRUE, $3::bigint[])`,
        [companyId, uId, [fixtures.branchAId]]
      );
    });

    const pmClient = createCookieClient(srv.baseUrl);
    const pmLoginRes = await pmClient.request('POST', '/api/auth/login', {
      body: { identifier: 'bi_pm_branch_a', password: 'StrongPassword!123' },
    });
    assert.equal(pmLoginRes.status, 200, `Restricted PM login failed: ${pmLoginRes.text}`);
    const pmCsrfRes = await pmClient.request('GET', '/api/auth/csrf-token');
    const pmCsrfHeaders: Record<string, string> = pmCsrfRes.json?.csrfToken
      ? { 'X-CSRF-Token': pmCsrfRes.json.csrfToken }
      : {};

    // Restricted PM cannot view branch B
    const denyB = await pmClient.request('GET', `/api/bi/executive-summary?branchId=${fixtures.branchBId}`);
    assert.equal(denyB.status, 403, `Expected 403 when branch-A user requests branch B, got ${denyB.status}`);

    // Restricted PM cannot view Head Office
    const denyHq = await pmClient.request('GET', '/api/bi/executive-summary?branchId=head_office');
    assert.equal(denyHq.status, 403, `Expected 403 when branch-A user requests HQ, got ${denyHq.status}`);

    // Restricted PM cannot see consolidated company totals in branch comparison
    const pmBc = await pmClient.request('GET', '/api/bi/branch-comparison?preset=custom&startDate=2020-01-01&endDate=2030-12-31');
    assert.equal(pmBc.status, 200, pmBc.text);
    assert.equal(pmBc.json.isRestricted, true);
    assert.equal(pmBc.json.headOffice, null);
    assert.equal(pmBc.json.consolidated, null);
    assert.equal(pmBc.json.branches.length, 1);
    assert.equal(pmBc.json.branches[0].branchId, fixtures.branchAId);

    // ProductionManager lacks budgets:read -> must get 403 on /api/bi/budget-vs-actual
    const denyBudget = await pmClient.request('GET', '/api/bi/budget-vs-actual');
    assert.equal(denyBudget.status, 403, `Expected 403 for ProductionManager on budget-vs-actual, got ${denyBudget.status}`);

    // ProductionManager lacks bi:write -> must get 403 on exception refresh
    const denyRefresh = await pmClient.request('POST', '/api/bi/exceptions/refresh', { headers: pmCsrfHeaders });
    assert.equal(denyRefresh.status, 403, `Expected 403 for ProductionManager on exception refresh, got ${denyRefresh.status}`);

    console.log('✅ All Phase B–K management intelligence integration & security tests passed');
  } finally {
    await srv.close();
  }
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
