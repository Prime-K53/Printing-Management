/**
 * Phase 4 — Prime Intelligence: Enterprise-Wide Business Operations,
 * Proactive Intelligence & Controlled Decision Automation Validation Suite.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Transaction } from '@electric-sql/pglite';
import { startTestServer, loginAdmin, createCookieClient, type CookieClient } from '../helpers/testServer.ts';
import { hashPassword } from '../../src/server/supabaseAuth.ts';
import { runCoordinatedInvestigation, clearToolCache } from '../../src/server/services/aiToolRegistry.ts';
import { WORKFLOW_DEFINITIONS } from '../../src/server/services/aiWorkflowEngine.ts';
import { AUTOMATION_CATALOG } from '../../src/server/services/aiAutomationService.ts';

function isoOffsetDays(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

function wrapClient(client: CookieClient, csrfToken: string | null = null) {
  let token = csrfToken;
  const req = async (method: string, pathname: string, body?: unknown, extraHeaders: Record<string, string> = {}) => {
    const headers: Record<string, string> = { ...extraHeaders };
    if (token && method !== 'GET') headers['X-CSRF-Token'] = token;
    const r = await client.request(method, pathname, { body, headers });
    if (pathname === '/api/auth/login' && r.status === 200) {
      const csrfRes = await client.request('GET', '/api/auth/csrf-token');
      token = csrfRes.json?.csrfToken ?? null;
    }
    return { status: r.status, text: r.text, data: r.json };
  };
  return {
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
    put: (p: string, b?: unknown, h?: Record<string, string>) => req('PUT', p, b, h),
    patch: (p: string, b?: unknown, h?: Record<string, string>) => req('PATCH', p, b, h),
  };
}

async function createUserWithRole(
  db: any,
  companyId: number,
  username: string,
  role: 'Accountant' | 'Read-Only' | 'Administrator' | 'ProductionManager'
): Promise<{ userId: number; password: string }> {
  const password = `P4Test!${username}123`;
  const hash = hashPassword(password);
  const email = `${username}@phase4.test`;
  const userId = await db.withSystemDb(async (tx: Transaction) => {
    const u = await tx.query<{ id: number }>(
      `INSERT INTO users (username, email, display_name, password_hash, is_active, must_change_password)
       VALUES ($1, $2, $3, $4, TRUE, FALSE)
       RETURNING id`,
      [username, email, `Phase4 ${username}`, hash]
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

    let passed = 0;
    const check = (name: string) => {
      passed++;
      console.log(`  PASS [${passed}] ${name}`);
    };

    // ── 1. Migration 0166, FORCE RLS, Rollback/Re-apply idempotency ────────
    await db.withSystemDb(async (tx: Transaction) => {
      const mig = await tx.query<any>(`SELECT * FROM schema_migrations ORDER BY 1 DESC LIMIT 20`);
      assert.ok(mig.rows.some((r: any) => JSON.stringify(r).includes('0166')), '0166 must be in schema_migrations');

      for (const tbl of ['ai_finding_history', 'ai_monitoring_config']) {
        const rls = await tx.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
          `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`,
          [tbl]
        );
        assert.ok(rls.rows[0]?.relrowsecurity, `RLS enabled on ${tbl}`);
        assert.ok(rls.rows[0]?.relforcerowsecurity, `FORCE RLS enabled on ${tbl}`);
      }

      const downSql = fs.readFileSync(path.resolve('db/migrations/0166_enterprise_intelligence_phase4.down.sql'), 'utf8');
      const upSql = fs.readFileSync(path.resolve('db/migrations/0166_enterprise_intelligence_phase4.up.sql'), 'utf8');
      await tx.exec(downSql);
      await tx.exec(upSql);
      await tx.exec(upSql); // verify idempotent re-up
    });
    check('Migration 0166 applied, FORCE RLS enforced, rollback + idempotent re-up verified');

    // ── 2. Unauthenticated access rejected ─────────────────────────────────
    const anon = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await anon.get('/api/enterprise-intelligence/dashboard')).status, 401);
    assert.equal((await anon.get('/api/enterprise-intelligence/action-centre')).status, 401);
    assert.equal((await anon.post('/api/enterprise-intelligence/monitoring/run', {})).status, 401);
    check('Unauthenticated requests return 401');

    // ── 3. Workflow & Automation catalogs extended ─────────────────────────
    const wfIds = Object.keys(WORKFLOW_DEFINITIONS);
    assert.ok(wfIds.includes('prepare_material_replenishment'), 'Missing prepare_material_replenishment workflow');
    assert.ok(wfIds.includes('review_production_cost_overruns'), 'Missing review_production_cost_overruns workflow');
    const autoIds = AUTOMATION_CATALOG.map((a) => a.type);
    assert.ok(autoIds.includes('enterprise_monitoring_sweep'), 'Missing enterprise_monitoring_sweep automation');
    check('Phase 4 workflow & automation catalog extensions registered');

    // ── 4. Authority Policy matrix ─────────────────────────────────────────
    const polRes = await c.get('/api/enterprise-intelligence/authority-policy');
    assert.equal(polRes.status, 200);
    assert.deepEqual(polRes.data.levels.map((l: any) => l.level), ['observe', 'recommend', 'prepare', 'execute']);
    assert.ok(polRes.data.highImpactHumanOnly.includes('payment_execution'));
    assert.ok(polRes.data.highImpactHumanOnly.includes('create_purchase_order'));
    assert.ok(polRes.data.highImpactHumanOnly.includes('stock_adjustment'));
    assert.ok(polRes.data.highImpactHumanOnly.includes('employee_compliance_action'));
    check('4-level authority policy & high-impact human-only list verified');

    // ── 5. Seed realistic cross-module ERP records ─────────────────────────
    const seeded = await db.withCompanyDb(companyId, async (tx: Transaction) => {
      const custRes = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, email, credit_limit, customer_status, is_active)
         VALUES ($1, 'Atlas Packaging', 'Atlas Packaging Ltd', 'atlas@example.test', 50000, 'active', TRUE)
         RETURNING id`,
        [companyId]
      );
      const customerId = Number(custRes.rows[0].id);

      const vendorRes = await tx.query<{ id: number }>(
        `INSERT INTO vendors (company_id, name, company_name)
         VALUES ($1, 'Apex Paper Mills', 'Apex Paper Mills Ltd')
         RETURNING id`,
        [companyId]
      );
      const vendorId = Number(vendorRes.rows[0].id);

      const accRows = await tx.query<{ id: number; account_type: string }>(
        `SELECT id, account_type FROM accounts WHERE company_id = $1 ORDER BY id ASC`,
        [companyId]
      );
      const assetAcc = accRows.rows.find((r) => r.account_type.toLowerCase().includes('asset'))?.id ?? accRows.rows[0]?.id;
      const cogsAcc = accRows.rows.find((r) => r.account_type.toLowerCase().includes('cost') || r.account_type.toLowerCase().includes('expense'))?.id ?? accRows.rows[0]?.id;
      const incomeAcc = accRows.rows.find((r) => r.account_type.toLowerCase().includes('income'))?.id ?? accRows.rows[0]?.id;

      // Raw material with low stock
      const itemRes = await tx.query<{ id: number }>(
        `INSERT INTO inventory_items (company_id, sku, name, item_type, on_hand, reorder_point, unit_cost, avg_cost, asset_account_id, cogs_account_id, income_account_id, is_active)
         VALUES ($1, 'RM-P4-300', 'Art Card 300gsm P4', 'raw_material', 100, 500, 2.50, 2.50, $2, $3, $4, TRUE)
         RETURNING id`,
        [companyId, assetAcc, cogsAcc, incomeAcc]
      );
      const itemId = Number(itemRes.rows[0].id);

      // Historical movement (consumption)
      await tx.query(
        `INSERT INTO inventory_movements
           (company_id, item_id, movement_at, movement_type, quantity_delta, unit_cost, balance_qty, balance_avg_cost, source_type, source_id)
         VALUES ($1, $2, NOW() - INTERVAL '10 days', 'production_consume', -600, 2.50, 100, 2.50, 'printing_job', 1)`,
        [companyId, itemId]
      );

      // Late production job requiring more sheets than on_hand
      const jobRes = await tx.query<{ id: number }>(
        `INSERT INTO printing_jobs (company_id, job_number, job_type, customer_id, customer_name, title, status, job_date, due_date, raw_paper_item_id, raw_toner_item_id, pages, copies, sheets_used, impressions_used)
         VALUES ($1, 'JOB-P4-001', 'exam_paper', $2, 'Atlas Packaging Ltd', 'Catalogue Run', 'in_production', $3::date, $4::date, $5, $5, 4, 300, 1200, 1200)
         RETURNING id`,
        [companyId, customerId, isoOffsetDays(-12), isoOffsetDays(-2), itemId]
      );
      const jobId = Number(jobRes.rows[0].id);

      await tx.query(
        `INSERT INTO job_material_requirements
           (company_id, printing_job_id, raw_material_item_id, material_role, planned_usage_qty, issued_usage_qty, actual_good_usage_qty, waste_usage_qty)
         VALUES ($1, $2, $3, 'paper', 1200, 900, 700, 200)`,
        [companyId, jobId, itemId]
      );

      // Overdue PO & price increase signal
      const oldPoRes = await tx.query<{ id: number }>(
        `INSERT INTO purchase_orders (company_id, vendor_id, po_number, po_date, expected_date, status, total)
         VALUES ($1, $2, 'PO-P4-OLD', $3::date, $4::date, 'closed', 2500)
         RETURNING id`,
        [companyId, vendorId, isoOffsetDays(-45), isoOffsetDays(-35)]
      );
      await tx.query(
        `INSERT INTO purchase_order_lines (company_id, purchase_order_id, line_order, item_id, description, quantity, received_qty, rate, amount)
         VALUES ($1, $2, 1, $3, 'Art Card 300gsm P4', 1000, 1000, 2.50, 2500)`,
        [companyId, Number(oldPoRes.rows[0].id), itemId]
      );

      const newPoRes = await tx.query<{ id: number }>(
        `INSERT INTO purchase_orders (company_id, vendor_id, po_number, po_date, expected_date, status, total)
         VALUES ($1, $2, 'PO-P4-NEW', $3::date, $4::date, 'open', 1650)
         RETURNING id`,
        [companyId, vendorId, isoOffsetDays(-15), isoOffsetDays(-3)]
      );
      await tx.query(
        `INSERT INTO purchase_order_lines (company_id, purchase_order_id, line_order, item_id, description, quantity, received_qty, rate, amount)
         VALUES ($1, $2, 1, $3, 'Art Card 300gsm P4', 500, 0, 3.30, 1650)`,
        [companyId, Number(newPoRes.rows[0].id), itemId]
      );

      // Overdue invoice
      await tx.query(
        `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status, subtotal, tax_amount, total, amount_paid, balance_due)
         VALUES ($1, 'INV-P4-001', $2, $3::date, $4::date, 'overdue', 15000, 0, 15000, 0, 15000)`,
        [companyId, customerId, isoOffsetDays(-45), isoOffsetDays(-15)]
      );

      return { customerId, vendorId, itemId, jobId };
    });
    const companyBId = await db.withSystemDb(async (tx: Transaction) => {
      await tx.query(`SELECT set_config('app.platform_admin_op', 'on', TRUE)`);
      const c2 = await tx.query<{ id: number }>(
        `INSERT INTO companies (slug, name, legal_name, base_currency, currency_symbol, account_classification)
         VALUES ('p4-tenant-b', 'Phase4 Tenant B', 'Phase4 Tenant B Ltd', 'MWK', 'K', 'test_demo')
         RETURNING id`
      );
      return Number(c2.rows[0].id);
    });
    check('Realistic cross-module ERP dataset seeded');

    // ── 6. Cash flow outlook separates posted vs forecast ──────────────────
    const cfRes = await c.get('/api/enterprise-intelligence/cash-flow-outlook?horizonDays=90');
    assert.equal(cfRes.status, 200);
    assert.ok(cfRes.data.postedBalances, 'Must include postedBalances');
    assert.ok(cfRes.data.confirmedFutureTransactions, 'Must include confirmedFutureTransactions');
    assert.ok(cfRes.data.expectedReceiptsWeighted, 'Must include expectedReceiptsWeighted');
    assert.ok(cfRes.data.forecasts, 'Must include forecasts');
    assert.ok(Array.isArray(cfRes.data.assumptions), 'Must include assumptions');
    assert.ok(Array.isArray(cfRes.data.limitations), 'Must include limitations');
    check('Cash-flow outlook strictly separates posted actuals vs weighted forecasts');

    // ── 7. Inventory demand forecast ───────────────────────────────────────
    const invRes = await c.get('/api/enterprise-intelligence/inventory-forecast?horizonDays=30');
    assert.equal(invRes.status, 200);
    const cardItem = invRes.data.items.find((i: any) => i.itemId === seeded.itemId);
    assert.ok(cardItem, 'Seeded raw material must appear in inventory forecast');
    assert.ok(cardItem.riskLevel !== 'ok', `Expected shortage/warning risk, got ${cardItem.riskLevel}`);
    assert.ok(cardItem.recommendedReplenishmentQty > 0, 'Expected positive replenishment quantity');
    check('Inventory demand forecast flags real job-driven shortage & replenishment qty');

    // ── 8. Production & Supplier intelligence ──────────────────────────────
    const prodRes = await c.get('/api/enterprise-intelligence/production-intelligence');
    assert.equal(prodRes.status, 200);
    assert.ok(prodRes.data.deadlineRisks.lateCount >= 1 || prodRes.data.deadlineRisks.atRiskCount >= 1, 'Expected late/at-risk job');

    const supRes = await c.get('/api/enterprise-intelligence/supplier-intelligence');
    assert.equal(supRes.status, 200);
    assert.ok(supRes.data.commitments.overduePoCount >= 1, 'Expected overdue PO count >= 1');
    assert.ok(supRes.data.priceIncreases.length >= 1, 'Expected supplier price increase detection');
    check('Production deadline risks & supplier overdue PO / price movement detected');

    // ── 9. Proactive monitoring sweep + deduplication + kill switch ────────
    const sweepStart = Date.now();
    const sweep1 = await c.post('/api/enterprise-intelligence/monitoring/run', {});
    const sweepMs = Date.now() - sweepStart;
    assert.equal(sweep1.status, 200);
    assert.equal(sweep1.data.ran, true);
    assert.ok(sweep1.data.created > 0, `Expected findings created on first sweep, got ${JSON.stringify(sweep1.data)}`);

    const sweep2 = await c.post('/api/enterprise-intelligence/monitoring/run', {});
    assert.equal(sweep2.status, 200);
    assert.equal(sweep2.data.created, 0, 'Second immediate sweep must deduplicate (0 newly created)');
    assert.ok(sweep2.data.recurred > 0, 'Second sweep must track recurrences');

    // Kill switch OFF
    const offRes = await c.put('/api/enterprise-intelligence/monitoring/config', { enabled: false });
    assert.equal(offRes.status, 200);
    assert.equal(offRes.data.config.enabled, false);
    const skipped = await c.post('/api/enterprise-intelligence/monitoring/run', {});
    assert.equal(skipped.data.ran, false);
    assert.equal(skipped.data.skippedReason, 'monitoring_disabled_by_kill_switch');

    // Kill switch ON + force
    await c.put('/api/enterprise-intelligence/monitoring/config', { enabled: true, defaultAuthorityMode: 'prepare' });
    check(`Monitoring sweep (${sweepMs}ms), deduplication, and kill switch verified`);

    // ── 10. Dashboard performance & structure ──────────────────────────────
    const dashStart = Date.now();
    const dashRes = await c.get('/api/enterprise-intelligence/dashboard');
    const dashMs = Date.now() - dashStart;
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.data.accessScope.financialsVisible, true);
    assert.equal(dashRes.data.accessScope.costsAndMarginsVisible, true);
    assert.equal(dashRes.data.businessPerformance.cashAndBank.isPostedActual, true);
    assert.equal(dashRes.data.predictiveIntelligence.cashFlowOutlook.isForecast, true);
    assert.ok(dashRes.data.operationalHealth.totalActiveFindings > 0);
    assert.ok(dashRes.data.definitions.length >= 4);
    check(`Unified Enterprise Dashboard verified (${dashMs}ms)`);

    // ── 11. Action Centre filtering & finding lifecycle + history ──────────
    const acStart = Date.now();
    const acRes = await c.get('/api/enterprise-intelligence/action-centre?status=active');
    const acMs = Date.now() - acStart;
    assert.equal(acRes.status, 200);
    assert.ok(acRes.data.findings.length > 0, 'Action centre must list active findings');
    const findingId = acRes.data.findings[0].id;

    // Assign active admin user
    const assigneesRes = await c.get('/api/enterprise-intelligence/assignees');
    assert.equal(assigneesRes.status, 200);
    const adminUserId = assigneesRes.data.assignees[0].id;

    assert.equal((await c.patch(`/api/enterprise-intelligence/findings/${findingId}`, { status: 'acknowledged', assignedToUserId: adminUserId })).status, 200);
    assert.equal((await c.patch(`/api/enterprise-intelligence/findings/${findingId}`, { status: 'investigating', note: 'Checking stock count' })).status, 200);

    // Dismiss without reason must fail 400
    assert.equal((await c.patch(`/api/enterprise-intelligence/findings/${findingId}`, { status: 'dismissed' })).status, 400);

    // Invalid assignee must fail 400
    assert.equal((await c.patch(`/api/enterprise-intelligence/findings/${findingId}`, { assignedToUserId: 999999 })).status, 400);

    // Resolve succeeds
    assert.equal((await c.patch(`/api/enterprise-intelligence/findings/${findingId}`, { status: 'resolved', resolutionNote: 'Verified' })).status, 200);

    const detailRes = await c.get(`/api/enterprise-intelligence/findings/${findingId}`);
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.data.finding.status, 'resolved');
    assert.ok(detailRes.data.history.length >= 4, `Expected full lifecycle history trail, got ${detailRes.data.history.length}`);
    check(`Action Centre (${acMs}ms), filters, lifecycle, mandatory dismissal reason & history verified`);

    // ── 12. Observe-only mode blocks prepare-action ────────────────────────
    await c.put('/api/enterprise-intelligence/monitoring/config', { defaultAuthorityMode: 'observe' });
    const blockedPrep = await c.post(`/api/enterprise-intelligence/findings/${findingId}/prepare-action`, {
      actionType: 'create_customer_reminder',
      description: 'Should be blocked in observe mode',
    });
    assert.equal(blockedPrep.status, 403);
    await c.put('/api/enterprise-intelligence/monitoring/config', { defaultAuthorityMode: 'prepare' });
    check('Observe-only authority mode strictly blocks action preparation (403)');

    // ── 13. Draft Preparation Idempotency + Approval + Safe Execution ──────
    const idemKey = `p4-pr-idem-${Date.now()}`;
    const prep1 = await c.post(`/api/enterprise-intelligence/findings/${findingId}/prepare-action`, {
      actionType: 'create_purchase_requisition_draft',
      description: 'Draft PR for Art Card shortage',
      idempotencyKey: idemKey,
      parameters: {
        demandSource: 'job_shortfall',
        items: [{ itemId: seeded.itemId, description: 'Art Card 300gsm P4', quantity: 1100, unitCost: 2.5 }],
      },
    });
    assert.equal(prep1.status, 201);
    assert.equal(prep1.data.idempotentReplay, false);
    const prActionId = Number(prep1.data.action.id);

    const prep2 = await c.post(`/api/enterprise-intelligence/findings/${findingId}/prepare-action`, {
      actionType: 'create_purchase_requisition_draft',
      idempotencyKey: idemKey,
    });
    assert.equal(prep2.status, 200);
    assert.equal(prep2.data.idempotentReplay, true);
    assert.equal(Number(prep2.data.action.id), prActionId);

    // Must not execute before approval
    assert.ok((await c.post(`/api/ai/actions/${prActionId}/execute`, {})).status >= 400);

    // Creator cannot self-approve (maker-checker enforced by DB constraint)
    const selfApprove = await c.patch(`/api/ai/actions/${prActionId}`, { status: 'approved' });
    assert.ok(selfApprove.status >= 400, 'Maker must not self-approve proposed action');

    // Second Administrator (checker) approves & executes draft PR
    const checker = await createUserWithRole(db, companyId, 'p4_checker', 'Administrator');
    const checkerClient = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await checkerClient.post('/api/auth/login', { username: 'p4_checker', password: checker.password })).status, 200);

    assert.equal((await checkerClient.patch(`/api/ai/actions/${prActionId}`, { status: 'approved' })).status, 200);
    const execPr = await checkerClient.post(`/api/ai/actions/${prActionId}/execute`, {});
    assert.equal(execPr.status, 200);
    assert.equal(execPr.data.action.status, 'executed');

    // Verify ONLY draft PR created (no new PO)
    await db.withCompanyDb(companyId, async (tx: Transaction) => {
      const prs = await tx.query<{ status: string }>(`SELECT status FROM purchase_requisitions WHERE company_id = $1`, [companyId]);
      assert.equal(prs.rows.length, 1);
      assert.equal(prs.rows[0].status, 'draft');
    });

    // Re-execute is idempotent: returns already-executed action and creates NO duplicate PR
    const reExec = await checkerClient.post(`/api/ai/actions/${prActionId}/execute`, {});
    assert.ok(reExec.status === 200 || reExec.status === 409, `Expected 200 idempotent replay or 409, got ${reExec.status}`);
    await db.withCompanyDb(companyId, async (tx: Transaction) => {
      const prs = await tx.query<{ status: string }>(`SELECT status FROM purchase_requisitions WHERE company_id = $1`, [companyId]);
      assert.equal(prs.rows.length, 1, 'Re-execution must NOT create a duplicate purchase requisition!');
    });

    // Customer reminder draft execution
    const remPrep = await c.post(`/api/enterprise-intelligence/findings/${findingId}/prepare-action`, {
      actionType: 'create_customer_reminder',
      description: 'Follow up Atlas Packaging overdue invoice',
      parameters: { customerId: seeded.customerId, category: 'invoice', title: 'Overdue INV-P4-001 follow-up' },
    });
    assert.equal(remPrep.status, 201);
    const remActionId = Number(remPrep.data.action.id);
    assert.equal((await checkerClient.patch(`/api/ai/actions/${remActionId}`, { status: 'approved' })).status, 200);
    assert.equal((await checkerClient.post(`/api/ai/actions/${remActionId}/execute`, {})).status, 200);
    check('Draft PR & customer reminder idempotency, maker-checker approval, and safe execution verified');

    // ── 14. High-impact human-only actions explicitly blocked (403) ────────
    const blockedType = 'payment_execution';
    const hiActionId = await db.withCompanyDb(companyId, async (tx: Transaction) => {
      const r = await tx.query<{ id: number }>(
        `INSERT INTO ai_proposed_actions (company_id, action_type, description, parameters, status, created_by_ai, created_by, approved_by, approved_at)
         VALUES ($1, $2, 'Should never auto-execute', '{}'::jsonb, 'approved', TRUE, $3, $4, NOW())
         RETURNING id`,
        [companyId, blockedType, adminUserId, checker.userId]
      );
      return Number(r.rows[0].id);
    });
    const hiExec = await checkerClient.post(`/api/ai/actions/${hiActionId}/execute`, {});
    assert.equal(hiExec.status, 403);
    assert.equal(hiExec.data.code, 'AI_ACTION_REQUIRES_MANUAL_ERP_WORKFLOW');
    check('High-impact action (payment_execution) blocked with 403 manual workflow guard');

    // ── 15. RBAC redaction + monitoring config admin-only + tool cache ─────
    const prodUser = await createUserWithRole(db, companyId, 'p4_prod_mgr', 'ProductionManager');
    const pmClient = wrapClient(createCookieClient(srv.baseUrl));
    const pmLogin = await pmClient.post('/api/auth/login', { username: 'p4_prod_mgr', password: prodUser.password });
    assert.equal(pmLogin.status, 200);

    // Non-admin cannot change monitoring config
    assert.equal((await pmClient.put('/api/enterprise-intelligence/monitoring/config', { enabled: false })).status, 403);

    // ProductionManager dashboard (if permitted) or Read-Only check
    const roUser = await createUserWithRole(db, companyId, 'p4_readonly', 'Read-Only');
    const roClient = wrapClient(createCookieClient(srv.baseUrl));
    const roLogin = await roClient.post('/api/auth/login', { username: 'p4_readonly', password: roUser.password });
    assert.equal(roLogin.status, 200);
    assert.equal((await roClient.put('/api/enterprise-intelligence/monitoring/config', { enabled: false })).status, 403);

    // Coordinated investigation honors role & isolates tool cache by role
    // (Read-Only has reports:read & bi:read, NOT estimates:read_costs)
    clearToolCache(companyId);
    const invAdmin = await db.withCompanyDb(companyId, (tx: Transaction) =>
      runCoordinatedInvestigation(tx, companyId, 'Administrator', 'What are my biggest operational risks today?', {
        toolIds: ['enterprise_operational_overview'],
      })
    );
    const invRo = await db.withCompanyDb(companyId, (tx: Transaction) =>
      runCoordinatedInvestigation(tx, companyId, 'Read-Only', 'What are my biggest operational risks today?', {
        toolIds: ['enterprise_operational_overview'],
      })
    );
    const adminToolData = invAdmin.toolResults[0]?.data as any;
    const roToolData = invRo.toolResults[0]?.data as any;
    assert.equal(adminToolData?.accessScope?.financialsVisible, true);
    assert.equal(adminToolData?.accessScope?.costsAndMarginsVisible, true);
    assert.equal(roToolData?.accessScope?.costsAndMarginsVisible, false, 'Read-Only must NOT receive cached Admin cost/margin data!');
    assert.equal(roToolData?.businessPerformance?.inventoryValue, null, 'Read-Only must have inventoryValue redacted!');
    check('RBAC admin guards & role-scoped AI tool cache isolation verified');

    // ── 16. Cross-company isolation ────────────────────────────────────────
    await createUserWithRole(db, companyBId, 'p4_tenantb_admin', 'Administrator');
    const tbClient = wrapClient(createCookieClient(srv.baseUrl));
    const tbLogin = await tbClient.post('/api/auth/login', { username: 'p4_tenantb_admin', password: `P4Test!p4_tenantb_admin123` });
    assert.equal(tbLogin.status, 200);
    assert.equal((await tbClient.get(`/api/enterprise-intelligence/findings/${findingId}`)).status, 404);
    const tbAc = await tbClient.get('/api/enterprise-intelligence/action-centre');
    assert.equal(tbAc.status, 200);
    assert.equal(tbAc.data.findings.length, 0, 'Tenant B must see 0 findings from Tenant A');
    check('Cross-company tenant isolation verified (0 cross-tenant leaks)');

    console.log(`\nALL ${passed}/${passed} PHASE 4 ENTERPRISE INTELLIGENCE TESTS PASSED.`);
    console.log(`Timings: sweep=${sweepMs}ms, dashboard=${dashMs}ms, actionCentre=${acMs}ms`);
  } finally {
    await srv.close();
  }
}

main().catch((err) => {
  console.error('PHASE 4 TEST FAILED:', err);
  process.exit(1);
});
