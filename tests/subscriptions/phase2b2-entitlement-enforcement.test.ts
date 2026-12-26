/**
 * Prime ERP — Phase 2B-2 Server-Side Entitlement Enforcement Security & Regression Suite
 *
 * Verifies authoritative server-side subscription entitlement enforcement across
 * Silver, Gold, Diamond, add-ons, alternate endpoints, public/portal routes,
 * universal platform integrity routes, lifecycle states, fail-closed errors,
 * forged companyId resistance, Company Admin non-bypass, Platform Super Admin
 * separation, test_demo exemption, and background scheduler gating.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { createServerDatabase, createCompanyInTx } from '../../src/server/db.ts';
import { loadServerConfig } from '../../src/server/config.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import { hashPassword } from '../../src/server/supabaseAuth.ts';
import { hashOpaqueToken } from '../../src/server/services/customerAgreementService.ts';
import {
  bootstrapPlatformSuperAdmin,
  createSubscriptionInvoice,
  getCompanySubscription,
  getPlanBySlug,
  scheduleDowngrade,
  submitManualPayment,
  switchTrialPreviewPlan,
  syncSubscriptionLifecycleStatus,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import {
  createEntitlementMiddleware,
  hasEntitlement,
  resolveCompanyEntitlements,
} from '../../src/server/services/entitlements.ts';
import { runTenantTick } from '../../src/server/scheduler.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

async function reqJson(
  baseUrl: string,
  method: string,
  path: string,
  opts: {
    token?: string;
    csrf?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {}
) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(opts.headers || {}),
  };
  if (opts.token) headers['authorization'] = `Bearer ${opts.token}`;
  if (opts.csrf) headers['x-csrf-token'] = opts.csrf;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

function assertEntitlementDenied(
  res: { status: number; json: any },
  expectedFeature: string,
  label: string
) {
  assert.equal(
    res.status,
    403,
    `${label}: expected 403, got ${res.status} (${JSON.stringify(res.json)})`
  );
  assert.equal(
    res.json?.code,
    'ENTITLEMENT_REQUIRED',
    `${label}: expected ENTITLEMENT_REQUIRED, got ${JSON.stringify(res.json)}`
  );
  assert.equal(
    res.json?.feature,
    expectedFeature,
    `${label}: expected feature=${expectedFeature}, got ${JSON.stringify(res.json)}`
  );
}

function assertNotEntitlementDenied(
  res: { status: number; json: any },
  label: string
) {
  assert.notEqual(
    res.json?.code,
    'ENTITLEMENT_REQUIRED',
    `${label}: unexpectedly blocked by ENTITLEMENT_REQUIRED (${res.status} ${JSON.stringify(res.json)})`
  );
  assert.notEqual(
    res.status,
    404,
    `${label}: route not found (404) — verify test route path`
  );
}

async function createProductionTenant(
  db: Awaited<ReturnType<typeof createServerDatabase>>,
  baseUrl: string,
  slug: string,
  email: string,
  planSlug: 'silver' | 'gold' | 'diamond',
  opts: { activatePaid?: boolean; status?: string; trialEndsAt?: Date } = {}
) {
  const password = 'StrongPassword!234';
  const username = `admin_${slug.replace(/[^a-z0-9]/gi, '_')}`;
  const reg = await reqJson(baseUrl, 'POST', '/api/auth/register', {
    body: {
      username,
      email,
      displayName: `Admin ${slug}`,
      password,
      companyName: `PrintFlow Tenant ${slug} Ltd`,
    },
  });
  assert.equal(reg.status, 201, `Register failed for ${slug}: ${JSON.stringify(reg.json)}`);
  const companyId = Number(reg.json.activeCompany.id);
  const userId = Number(reg.json.user.id);
  const token = String(reg.json.sessionToken);

  await db.withSystemDb(async tx => {
    const plan = await getPlanBySlug(tx, planSlug);
    assert.ok(plan, `Plan ${planSlug} must exist`);
    await tx.query(
      `UPDATE subscriptions
          SET plan_id = $2,
              status = $3,
              current_period_start = NOW() - INTERVAL '1 day',
              current_period_end = NOW() + INTERVAL '29 days',
              trial_ends_at = $4
        WHERE company_id = $1`,
      [
        companyId,
        plan.id,
        opts.status ?? (opts.activatePaid ? 'active' : 'trial'),
        (opts.trialEndsAt ?? new Date(Date.now() + 14 * 86400_000)).toISOString(),
      ]
    );
  });

  return { companyId, userId, username, email, token, csrf: '' };
}

async function main() {
  console.log('Running Prime ERP Phase 2B-2 Entitlement Enforcement Suite...');

  process.env.NODE_ENV = 'test';
  process.env.PMS_CSRF = '0';
  const config = loadServerConfig();
  const db = await createServerDatabase(config, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const silver = await createProductionTenant(db, baseUrl, 'p2b2-silver', 'silver@p2b2.test', 'silver', { activatePaid: true });
    const gold = await createProductionTenant(db, baseUrl, 'p2b2-gold', 'gold@p2b2.test', 'gold', { activatePaid: true });
    const diamond = await createProductionTenant(db, baseUrl, 'p2b2-diamond', 'diamond@p2b2.test', 'diamond', { activatePaid: true });

    // Demo company login (companyId 1 is seeded with test_demo)
    const demoAdmin = await db.withSystemDb(async tx => {
      const pwHash = hashPassword('DemoPass!234');
      const uRes = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('demo_p2b2', 'demo@p2b2.test', 'Demo Admin', $1, TRUE)
         RETURNING id`,
        [pwHash]
      );
      const userId = Number(uRes.rows[0].id);
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active)
         VALUES (1, $1, 'Administrator', TRUE, TRUE)`,
        [userId]
      );
      return { userId, email: 'demo@p2b2.test' };
    });
    const demoLogin = await reqJson(baseUrl, 'POST', '/api/auth/login', {
      body: { username: 'demo_p2b2', password: 'DemoPass!234', companyId: 1 },
    });
    assert.equal(demoLogin.status, 200, `Demo login failed: ${JSON.stringify(demoLogin.json)}`);
    const demoToken = String(demoLogin.json.sessionToken || demoLogin.json.token);

    // ─── 1. Silver blocked on Gold-only APIs ────────────────────────────────
    await test('Silver subscriber (even Company Administrator) is denied Gold-only APIs', async () => {
      const goldCases: Array<[string, string, string]> = [
        ['GET', '/api/payroll/runs', 'payroll.malawi'],
        ['GET', '/api/leave/types', 'payroll.malawi'],
        ['GET', '/api/fixed-assets', 'finance.expense_claims'],
        ['GET', '/api/expenses/claims', 'finance.expense_claims'],
        ['GET', '/api/wallets', 'customer_advances.core'],
        ['GET', '/api/customers/crm', 'sales.crm'],
        ['GET', '/api/quotes/pipeline', 'sales.crm'],
        ['GET', '/api/customer-advances/reports/customer_balances', 'customer_advances.core'],
        ['GET', '/api/customer-advances/reports/ageing', 'customer_advances.core'],
        ['POST', '/api/customer-advances/1/allocate-contract', 'customer_advances.core'],
        ['POST', '/api/customer-advances/1/reverse', 'customer_advances.core'],
        ['GET', '/api/requisitions', 'purchasing.extended'],
        ['GET', '/api/goods-receipts', 'purchasing.extended'],
        ['GET', '/api/vendor-credits', 'purchasing.extended'],
        ['GET', '/api/stock-counts', 'inventory.advanced'],
        ['GET', '/api/inventory/transfers', 'inventory.advanced'],
        ['GET', '/api/inventory/fifo-valuation', 'inventory.advanced'],
        ['GET', '/api/inventory/lots', 'inventory.advanced'],
        ['GET', '/api/banking/rules', 'banking.rules'],
        ['POST', '/api/banking/imports', 'banking.rules'],
        ['GET', '/api/tax/filing-periods', 'tax.compliance'],
        ['GET', '/api/tax/account-mappings', 'tax.compliance'],
        ['GET', '/api/tax/mappings', 'tax.compliance'],
        ['GET', '/api/reports/vendor-1099-summary', 'tax.compliance'],
        ['GET', '/api/printing/contracts', 'printing.contracts'],
        ['GET', '/api/production/machines/1/downtime', 'printing.shifts'],
        ['PUT', '/api/production/machines/1/shifts', 'printing.shifts'],
        ['GET', '/api/budgets', 'finance.budgets'],
        ['GET', '/api/approvals', 'finance.budgets'],
        ['GET', '/api/bi/sales-trends', 'bi.core'],
        ['GET', '/api/sales-orders', 'sales.orders_pod'],
        ['GET', '/api/work-orders', 'sales.orders_pod'],
        ['GET', '/api/delivery/notes', 'sales.orders_pod'],
        ['GET', '/api/recurring-invoices', 'sales.recurring_invoices'],
        ['GET', '/api/whatsapp/deliveries', 'communications.messaging'],
        ['GET', '/api/smart-ops/promotions', 'sales.catalogue'],
        ['GET', '/api/smart-ops/marketing', 'communications.messaging'],
        ['GET', '/api/price-lists', 'sales.catalogue'],
        ['GET', '/api/enquiries', 'sales.catalogue'],
        ['GET', '/api/settings/customer-segments', 'sales.crm'],
        ['GET', '/api/settings/price-lists', 'sales.catalogue'],
        ['GET', '/api/inventory/valuation', 'printing.profitability'],
        ['GET', '/api/printing/jobs/1/profitability', 'printing.profitability'],
        ['POST', '/api/documents/invoice/1/qr', 'documents.qr'],
        ['GET', '/api/sync/snapshot', 'sales.orders_pod'],
      ];
      for (const [method, path, feature] of goldCases) {
        const res = await reqJson(baseUrl, method, path, { token: silver.token, body: method === 'POST' ? {} : undefined });
        assertEntitlementDenied(res, feature, `Silver ${method} ${path}`);
      }
    });

    // ─── 2. Silver and Gold blocked on Diamond-only APIs ────────────────────
    await test('Silver and Gold subscribers are denied Diamond-only APIs', async () => {
      const diamondCases: Array<[string, string, string, string?]> = [
        ['POST', '/api/ai/chat', 'ai.intelligence'],
        ['GET', '/api/ai/specialists', 'ai.intelligence'],
        ['POST', '/api/ai/config', 'ai.intelligence'],
        ['GET', '/api/ai/automations', 'ai.automations'],
        ['GET', '/api/ai/forecasts/summary', 'ai.automations'],
        ['GET', '/api/enterprise-intelligence/overview', 'ai.intelligence'],
        ['GET', '/api/customer-intelligence/dashboard', 'ai.intelligence'],
        ['GET', '/api/ai/ocr/capabilities', 'ai.ocr_redesign'],
        ['GET', '/api/redesigns', 'ai.ocr_redesign'],
        ['POST', '/api/uploads/1/transcribe', 'ai.ocr_redesign'],
        ['GET', '/api/production/planning', 'printing.scheduling'],
        ['GET', '/api/printing/contracts/1/amendments', 'printing.contracts.enterprise'],
        ['POST', '/api/printing/contracts/1/assessment-changes', 'printing.contracts.enterprise'],
        ['GET', '/api/printing/exam-batches', 'printing.exams.basic'],
        ['GET', '/api/printing/exam-reconciliation', 'printing.exams'],
        ['GET', '/api/bills/1/match', 'purchasing.three_way_match'],
        ['GET', '/api/procurement/replenishment', 'inventory.auto_replenish'],
        ['POST', '/api/inventory/lots', 'inventory.landed_cost'],
        ['PUT', '/api/inventory/lots/1', 'inventory.landed_cost'],
        ['DELETE', '/api/inventory/lots/1', 'inventory.landed_cost'],
        ['POST', '/api/inventory/lots/1/landed-cost', 'inventory.landed_cost'],
        ['GET', '/api/sales-exchanges', 'sales.exchanges'],
        ['GET', '/api/pricing/rules', 'pricing.advanced'],
        ['POST', '/api/settings/pricing-rules', 'pricing.advanced'],
        ['GET', '/api/smart-ops/referrals', 'growth.referrals'],
        ['GET', '/api/transport-reserve', 'finance.transport_reserve'],
        ['GET', '/api/fx-revaluation/preview', 'finance.fx_revalue'],
        ['GET', '/api/accounting/control-events', 'finance.journal_approvals'],
        ['GET', '/api/approvals/policies', 'finance.journal_approvals'],
        ['GET', '/api/reseller-permits', 'customers.reseller_permits'],
        ['GET', '/api/bi/sales-forecast', 'bi.forecasting', 'bi.core'],
        ['GET', '/api/report-schedules', 'bi.forecasting'],
        ['GET', '/api/reports/export-snapshots', 'bi.forecasting'],
        ['GET', '/api/customers/1/departments', 'customers.departments'],
        ['GET', '/api/delivery/notes/1/gps', 'delivery.gps', 'sales.orders_pod'],
        ['POST', '/api/sync/batch', 'delivery.gps'],
        ['GET', '/api/customer-advances/transfers', 'customer_advances.enterprise'],
        ['GET', '/api/customer-advances/refunds', 'customer_advances.enterprise'],
        ['GET', '/api/customer-advances/reports/liability_summary', 'customer_advances.reports'],
        ['GET', '/api/portal/admin/users', 'sales.portal_esign'],
        ['GET', '/api/customer-contracts', 'sales.portal_esign'],
        ['GET', '/api/customer-contracts/sig', 'printing.contracts.enterprise'],
        ['GET', '/api/school-locations/districts', 'printing.contracts.enterprise'],
        ['GET', '/api/documents/invoice/1/versions', 'documents.control'],
        ['GET', '/api/notifications/rules', 'notifications.rules'],
        ['POST', '/api/notifications/reconcile', 'notifications.rules'],
        ['POST', '/api/admin/integrations/1/rotate-secret', 'admin.enterprise_ops'],
        ['GET', '/api/migrations/slowbooks', 'admin.enterprise_ops'],
      ];
      for (const [method, path, feature, silverFeature] of diamondCases) {
        const body = method === 'POST' || method === 'PUT' ? {} : undefined;
        const sRes = await reqJson(baseUrl, method, path, { token: silver.token, body });
        assertEntitlementDenied(sRes, silverFeature ?? feature, `Silver ${method} ${path}`);
        const gRes = await reqJson(baseUrl, method, path, { token: gold.token, body });
        assertEntitlementDenied(gRes, feature, `Gold ${method} ${path}`);
      }
    });

    // ─── 3. Gold allowed on Gold APIs; Diamond allowed on Gold & Diamond ────
    await test('Gold is allowed on Gold APIs and Diamond is allowed on Gold & Diamond APIs', async () => {
      const goldAllowed = [
        ['GET', '/api/payroll/runs'],
        ['GET', '/api/fixed-assets'],
        ['GET', '/api/expenses/claims'],
        ['GET', '/api/customer-advances'],
        ['GET', '/api/sales-orders'],
        ['GET', '/api/banking/rules'],
        ['GET', '/api/budgets'],
        ['GET', '/api/bi/sales-trends'],
        ['GET', '/api/price-lists'],
        ['GET', '/api/recurring-invoices'],
        ['GET', '/api/smart-ops/promotions'],
        ['GET', '/api/stock-counts'],
        ['GET', '/api/settings/customer-segments'],
      ];
      for (const [method, path] of goldAllowed) {
        const res = await reqJson(baseUrl, method, path, { token: gold.token });
        assertNotEntitlementDenied(res, `Gold ${method} ${path}`);
      }

      const diamondAllowed = [
        ['GET', '/api/ai/specialists'],
        ['GET', '/api/ai/automations'],
        ['GET', '/api/printing/contracts'],
        ['GET', '/api/printing/exam-batches'],
        ['GET', '/api/pricing/rules'],
        ['GET', '/api/smart-ops/referrals'],
        ['GET', '/api/report-schedules'],
        ['GET', '/api/portal/admin/users'],
        ['GET', '/api/customer-contracts'],
        ['GET', '/api/notifications/rules'],
        ['GET', '/api/customer-advances/reports/liability_summary'],
        ['GET', '/api/sales-exchanges'],
      ];
      for (const [method, path] of diamondAllowed) {
        const res = await reqJson(baseUrl, method, path, { token: diamond.token });
        assertNotEntitlementDenied(res, `Diamond ${method} ${path}`);
      }
    });

    // ─── 4. Public & portal routes enforce owning company's entitlement ─────
    await test('Public catalogue, portal login, and public contract signing enforce tenant entitlement', async () => {
      const silverCat = await reqJson(baseUrl, 'GET', `/api/public/companies/${silver.companyId}/catalogue`);
      assertEntitlementDenied(silverCat, 'sales.catalogue', 'Silver public catalogue');

      const goldCat = await reqJson(baseUrl, 'GET', `/api/public/companies/${gold.companyId}/catalogue`);
      assert.equal(goldCat.status, 200, `Gold public catalogue failed: ${JSON.stringify(goldCat.json)}`);

      const silverEnq = await reqJson(baseUrl, 'POST', '/api/public/enquiries', {
        body: { companyId: silver.companyId, contactName: 'Test', message: 'Quote pls' },
      });
      assertEntitlementDenied(silverEnq, 'sales.catalogue', 'Silver public enquiry');

      const goldPortalLogin = await reqJson(baseUrl, 'POST', '/api/portal/auth/login', {
        body: { companyId: gold.companyId, email: 'user@example.com', password: 'wrong' },
      });
      assertEntitlementDenied(goldPortalLogin, 'sales.portal_esign', 'Gold portal login');

      const goldSignToken = `tok_${crypto.randomBytes(16).toString('hex')}`;
      await db.withCompanyDb(gold.companyId, async tx => {
        const cRes = await tx.query<{ id: number }>(
          `INSERT INTO customers (company_id, name, company_name) VALUES ($1, 'School X', 'School X') RETURNING id`,
          [gold.companyId]
        );
        const tplRes = await tx.query<{ id: number }>(
          `INSERT INTO customer_agreement_templates (company_id, code, name) VALUES ($1, 'TPL1', 'Template 1') RETURNING id`,
          [gold.companyId]
        );
        const tplVerRes = await tx.query<{ id: number }>(
          `INSERT INTO customer_agreement_template_versions (company_id, template_id, version_number, title, sections_json)
           VALUES ($1, $2, 1, 'V1', '[]'::jsonb) RETURNING id`,
          [gold.companyId, tplRes.rows[0].id]
        );
        const agRes = await tx.query<{ id: number }>(
          `INSERT INTO customer_agreements (company_id, customer_id, template_id, template_version_id, contract_reference, title, status)
           VALUES ($1, $2, $3, $4, 'CTR-TEST-1', 'Test Agreement', 'pending_signature') RETURNING id`,
          [gold.companyId, cRes.rows[0].id, tplRes.rows[0].id, tplVerRes.rows[0].id]
        );
        const agVerRes = await tx.query<{ id: number }>(
          `INSERT INTO customer_agreement_versions (company_id, agreement_id, version_number, version_label, rendered_title, rendered_preamble, rendered_sections, populated_fields, content_sha256)
           VALUES ($1, $2, 1, 'v1.0', 'Test Agreement', 'Preamble', '[]'::jsonb, '{}'::jsonb, 'abc123') RETURNING id`,
          [gold.companyId, agRes.rows[0].id]
        );
        await tx.query(
          `INSERT INTO customer_agreement_signing_links (company_id, agreement_id, version_id, session_id, token_hash, expires_at)
           VALUES ($1, $2, $3, 'sess-p2b2', $4, NOW() + INTERVAL '7 days')`,
          [gold.companyId, agRes.rows[0].id, agVerRes.rows[0].id, hashOpaqueToken(goldSignToken)]
        );
      });
      const signRes = await reqJson(baseUrl, 'GET', `/api/public/contracts/sign/${goldSignToken}`);
      assertEntitlementDenied(signRes, 'sales.portal_esign', 'Gold public contract sign link');

      // Universal public verification stays accessible
      const pubVerify = await reqJson(baseUrl, 'GET', '/api/public/contracts/verify?ref=NONE&tok=NONE');
      assert.notEqual(pubVerify.json?.code, 'ENTITLEMENT_REQUIRED');
      const qrVerify = await reqJson(baseUrl, 'GET', '/api/qr-verify/nonexistent-token');
      assert.notEqual(qrVerify.json?.code, 'ENTITLEMENT_REQUIRED');
    });

    // ─── 5. Universal platform integrity services remain open on Silver ─────
    await test('Universal integrity services remain accessible on Silver', async () => {
      const universal = [
        ['GET', '/api/accounts'],
        ['GET', '/api/journals'],
        ['GET', '/api/reports/trial-balance'],
        ['GET', '/api/reports/inventory-valuation'],
        ['GET', '/api/customer-advances/reconciliation'],
        ['GET', '/api/communications/consents'],
        ['GET', '/api/communications/suppressions'],
        ['GET', '/api/ai/config'],
        ['GET', '/api/ai/audit'],
        ['GET', '/api/ai/budget'],
        ['GET', '/api/admin/health'],
        ['GET', '/api/admin/audit/verify'],
        ['GET', '/api/backups'],
        ['GET', '/api/sync/ping'],
        ['GET', '/api/auth/2fa/status'],
        ['GET', '/api/subscriptions/current'],
        ['GET', '/api/invoices'],
        ['GET', '/api/customers'],
      ];
      for (const [method, path] of universal) {
        const res = await reqJson(baseUrl, method, path, { token: silver.token });
        assertNotEntitlementDenied(res, `Universal Silver ${method} ${path}`);
      }
    });

    // ─── 6. Add-ons grant ONLY their specifically defined capability ────────
    await test('Premium add-on grants only its defined entitlement', async () => {
      await db.withSystemDb(async tx => {
        const subRes = await tx.query<{ id: number }>(
          `SELECT id FROM subscriptions WHERE company_id = $1 LIMIT 1`,
          [silver.companyId]
        );
        await tx.query(
          `INSERT INTO subscription_addons (slug, display_name, addon_type, monthly_price, annual_price, granted_entitlements, is_active)
           VALUES ('addon-gps-test', 'GPS Fleet Add-on', 'module', 15000, 150000, $1::jsonb, TRUE)
           ON CONFLICT (slug) DO NOTHING`,
          [JSON.stringify(['delivery.gps'])]
        );
        await tx.query(
          `INSERT INTO company_subscription_addons (company_id, subscription_id, addon_id, quantity, status)
           SELECT $1, $2, id, 1, 'active' FROM subscription_addons WHERE slug = 'addon-gps-test'`,
          [silver.companyId, subRes.rows[0].id]
        );
      });
      const gpsRes = await reqJson(baseUrl, 'POST', '/api/sync/batch', {
        token: silver.token,
        body: { operations: [] },
      });
      assertNotEntitlementDenied(gpsRes, 'Silver with GPS add-on on /api/sync/batch');

      const aiRes = await reqJson(baseUrl, 'GET', '/api/ai/specialists', { token: silver.token });
      assertEntitlementDenied(aiRes, 'ai.intelligence', 'Silver with GPS add-on still denied AI');
      const payrollRes = await reqJson(baseUrl, 'GET', '/api/payroll/runs', { token: silver.token });
      assertEntitlementDenied(payrollRes, 'payroll.malawi', 'Silver with GPS add-on still denied Payroll');
    });

    // ─── 7. Forged companyId & Platform Super Admin separation ──────────────
    await test('Forged companyId cannot bypass entitlement and Super Admin authority is separated', async () => {
      const forged = await reqJson(
        baseUrl,
        'GET',
        `/api/ai/specialists?companyId=${diamond.companyId}`,
        {
          token: silver.token,
          headers: { 'x-company-id': String(diamond.companyId) },
        }
      );
      assert.equal(forged.status, 403);
      assert.notEqual(forged.status, 200);

      // Ordinary Company Admin on Diamond cannot call platform admin endpoints
      const platAttempt = await reqJson(baseUrl, 'GET', '/api/platform/companies', {
        token: diamond.token,
      });
      assert.equal(platAttempt.status, 403);
      assert.equal(platAttempt.json?.code, 'PLATFORM_ADMIN_REQUIRED');

      // Bootstrap Silver admin as Platform Super Admin; must NOT bypass Silver's own company entitlement
      await db.withSystemDb(tx => bootstrapPlatformSuperAdmin(tx, silver.email));
      const silverAsPlatAdminOnAi = await reqJson(baseUrl, 'GET', '/api/ai/specialists', {
        token: silver.token,
      });
      assertEntitlementDenied(
        silverAsPlatAdminOnAi,
        'ai.intelligence',
        'Platform Super Admin cannot bypass Silver company entitlement'
      );
      const platAllowed = await reqJson(baseUrl, 'GET', '/api/platform/companies', {
        token: silver.token,
      });
      assert.equal(platAllowed.status, 200);
    });

    // ─── 8. test_demo exemption works only via DB classification ────────────
    await test('test_demo company retains full entitlements; production never inherits exemption', async () => {
      const demoAi = await reqJson(baseUrl, 'GET', '/api/ai/specialists', { token: demoToken });
      assertNotEntitlementDenied(demoAi, 'test_demo AI specialists');
      const demoExams = await reqJson(baseUrl, 'GET', '/api/printing/exam-batches', { token: demoToken });
      assertNotEntitlementDenied(demoExams, 'test_demo exam batches');
    });

    // ─── 9. Lifecycle: trial switch, grace, expired read-only, cancel, downgrade ─
    await test('Lifecycle rules preserve trial clock, grace, read-only, cancel, and scheduled downgrade', async () => {
      const life = await createProductionTenant(db, baseUrl, 'p2b2-life', 'life@p2b2.test', 'diamond', {
        activatePaid: false,
        status: 'trial',
        trialEndsAt: new Date(Date.now() + 10 * 86400_000),
      });
      const beforeSub = await db.withSystemDb(tx => getCompanySubscription(tx, life.companyId));
      await db.withSystemDb(tx =>
        switchTrialPreviewPlan(
          tx,
          life.companyId,
          { userId: life.userId, username: life.username, scope: 'owner' },
          'silver'
        )
      );
      const afterSub = await db.withSystemDb(tx => getCompanySubscription(tx, life.companyId));
      assert.equal(
        new Date(afterSub!.trialEndsAt!).getTime(),
        new Date(beforeSub!.trialEndsAt!).getTime(),
        'Trial switching must not reset trial clock'
      );
      const trialSilverAi = await reqJson(baseUrl, 'GET', '/api/ai/specialists', { token: life.token });
      assertEntitlementDenied(trialSilverAi, 'ai.intelligence', 'Trial switched to Silver loses AI');

      // Upgrade via invoice + verified payment takes effect immediately
      const diamondPlan = await db.withSystemDb(tx => getPlanBySlug(tx, 'diamond'));
      const upgradeAmount = Number(diamondPlan!.monthlyPrice) > 0 ? diamondPlan!.monthlyPrice : '150000.00';
      const inv = await db.withSystemDb(tx =>
        createSubscriptionInvoice(tx, {
          companyId: life.companyId,
          subscriptionId: afterSub!.id,
          invoiceType: 'upgrade_proration',
          planId: diamondPlan!.id,
          billingCycle: 'monthly',
          subtotal: upgradeAmount,
          createdBy: life.userId,
        })
      );
      const pay = await db.withSystemDb(tx =>
        submitManualPayment(tx, {
          companyId: life.companyId,
          invoiceId: Number(inv.id),
          amountPaid: upgradeAmount,
          paymentMethod: 'bank_transfer',
          paymentReference: `REF-P2B2-${Date.now()}`,
          actor: { userId: life.userId, username: life.username, scope: 'owner' },
        })
      );
      await db.withSystemDb(tx =>
        verifyManualPayment(tx, {
          submissionId: Number(pay.id),
          decision: 'approve',
          actor: { userId: silver.userId, username: silver.username },
        })
      );
      const afterUpgradeAi = await reqJson(baseUrl, 'GET', '/api/ai/specialists', { token: life.token });
      assertNotEntitlementDenied(afterUpgradeAi, 'Upgraded Diamond immediately gets AI');

      // Grace period remains writable & entitled
      await db.withSystemDb(async tx => {
        await tx.query(
          `UPDATE subscriptions
              SET status = 'active',
                  current_period_end = NOW() - INTERVAL '2 days'
            WHERE company_id = $1`,
          [life.companyId]
        );
        await syncSubscriptionLifecycleStatus(tx, life.companyId);
      });
      const graceEnt = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, life.companyId));
      assert.equal(graceEnt.status, 'grace');
      assert.equal(graceEnt.isWritable, true);
      assert.equal(hasEntitlement(graceEnt, 'ai.intelligence'), true);

      // Post-grace expired becomes read-only (GET allowed, mutations blocked)
      await db.withSystemDb(async tx => {
        await tx.query(
          `UPDATE subscriptions
              SET current_period_end = NOW() - INTERVAL '10 days',
                  grace_ends_at = NOW() - INTERVAL '3 days'
            WHERE company_id = $1`,
          [life.companyId]
        );
        await syncSubscriptionLifecycleStatus(tx, life.companyId);
      });
      const expGet = await reqJson(baseUrl, 'GET', '/api/invoices', { token: life.token });
      assert.equal(expGet.status, 200);
      const expPost = await reqJson(baseUrl, 'POST', '/api/customers', {
        token: life.token,
        body: { name: 'Blocked Customer' },
      });
      assert.equal(expPost.status, 403);
      assert.equal(expPost.json?.code, 'SUBSCRIPTION_READ_ONLY');

      // Scheduled downgrade takes effect at renewal (both immediate read & persisted sync)
      await db.withSystemDb(async tx => {
        await tx.query(
          `UPDATE subscriptions
              SET status = 'active',
                  current_period_start = NOW() - INTERVAL '29 days',
                  current_period_end = NOW() + INTERVAL '5 days',
                  grace_ends_at = NULL
            WHERE company_id = $1`,
          [life.companyId]
        );
        await scheduleDowngrade(tx, {
          companyId: life.companyId,
          targetPlanSlug: 'silver',
          billingCycle: 'monthly',
          actor: { userId: life.userId, username: life.username, scope: 'owner' },
        });
      });
      const preRenewal = await reqJson(baseUrl, 'GET', '/api/ai/specialists', { token: life.token });
      assertNotEntitlementDenied(preRenewal, 'Diamond keeps AI until renewal');

      await db.withSystemDb(async tx => {
        await tx.query(
          `UPDATE subscriptions
              SET pending_change_effective_at = NOW() - INTERVAL '1 minute'
            WHERE company_id = $1`,
          [life.companyId]
        );
      });
      // Immediate read reflects due downgrade even before scheduler runs
      const postRenewalAi = await reqJson(baseUrl, 'GET', '/api/ai/specialists', { token: life.token });
      assertEntitlementDenied(postRenewalAi, 'ai.intelligence', 'Due downgrade revokes AI immediately');

      // Persisted sync writes plan_id and SUBSCRIPTION_DOWNGRADE_APPLIED audit event
      await db.withSystemDb(tx => syncSubscriptionLifecycleStatus(tx, life.companyId));
      const synced = await db.withSystemDb(async tx => {
        const sub = await getCompanySubscription(tx, life.companyId);
        const ev = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = 'SUBSCRIPTION_DOWNGRADE_APPLIED'`,
          [life.companyId]
        );
        return { sub, auditCount: Number(ev.rows[0].cnt) };
      });
      assert.equal(synced.sub?.planSlug, 'silver');
      assert.equal(synced.sub?.pendingPlanId, null);
      assert.ok(synced.auditCount >= 1, 'Expected SUBSCRIPTION_DOWNGRADE_APPLIED audit event');
    });

    // ─── 10. Fail-closed on missing row, malformed status, and DB errors ────
    await test('Missing subscription row, malformed status, and DB failures fail closed', async () => {
      const broken = await createProductionTenant(db, baseUrl, 'p2b2-broken', 'broken@p2b2.test', 'diamond', {
        activatePaid: true,
      });

      // Malformed status is blocked at DB layer by CHECK constraint
      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            tx.query(`UPDATE subscriptions SET status = 'corrupted_value' WHERE company_id = $1`, [broken.companyId])
          ),
        /chk_subscriptions_status/i
      );

      // App-layer defense in depth: even if a malformed status row reached entitlements.ts, it fails closed
      const malformedTx = {
        query: async (sql: string) => {
          if (sql.includes('FROM companies')) {
            return { rows: [{ account_classification: 'production' }] };
          }
          return {
            rows: [
              {
                subscription_id: 99,
                status: 'corrupted_value',
                billing_cycle: 'monthly',
                trial_ends_at: null,
                current_period_end: null,
                grace_ends_at: null,
                cancel_at_period_end: false,
                pending_plan_id: null,
                pending_billing_cycle: null,
                pending_change_effective_at: null,
                plan_id: 3,
                plan_slug: 'diamond',
                plan_name: 'Diamond',
                plan_features: { 'ai.intelligence': true, 'payroll.malawi': true },
              },
            ],
          };
        },
      } as any;
      const malEnt = await resolveCompanyEntitlements(malformedTx, broken.companyId);
      assert.equal(malEnt.isWritable, false);
      assert.equal(hasEntitlement(malEnt, 'ai.intelligence'), false);
      assert.equal(hasEntitlement(malEnt, 'payroll.malawi'), false);
      assert.equal(hasEntitlement(malEnt, 'core.gl_integrity'), true);

      // Missing subscription row
      await db.withSystemDb(tx =>
        tx.query(`DELETE FROM subscriptions WHERE company_id = $1`, [broken.companyId])
      );
      const missRes = await reqJson(baseUrl, 'GET', '/api/payroll/runs', { token: broken.token });
      assertEntitlementDenied(missRes, 'payroll.malawi', 'Missing subscription row denies paid access');

      // Simulated DB error in middleware fails closed (500 ENTITLEMENT_CHECK_FAILED, never calls next)
      const failingDb = {
        withSystemDb: async () => {
          throw new Error('simulated DB outage');
        },
      } as any;
      const mw = createEntitlementMiddleware(failingDb).requireEntitlement('ai.intelligence');
      let nextCalled = false;
      let statusCode = 0;
      let payload: any = null;
      const fakeReq: any = { auth: { companyId: 999, userId: 1, role: 'Administrator' } };
      const fakeRes: any = {
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(body: any) {
          payload = body;
          return this;
        },
      };
      await mw(fakeReq, fakeRes, () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, false, 'Middleware must never call next() on DB failure');
      assert.equal(statusCode, 500);
      assert.equal(payload?.code, 'ENTITLEMENT_CHECK_FAILED');
    });

    // ─── 11. Scheduler skips paid background jobs for Silver tenants ────────
    await test('Background scheduler skips paid jobs for Silver while running universal overdue sync', async () => {
      const tick = await runTenantTick(db, silver.companyId);
      assert.equal(tick.leased, true);
      assert.equal(tick.error, null);
      assert.deepEqual(tick.reportRuns, []);
      assert.equal(tick.recurring, null);
      assert.equal(tick.notifications, null);
      assert.equal(typeof tick.overdueSynced, 'number');
    });

    console.log(`\nPhase 2B-2 suite passed: ${passed} tests.`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close();
  }
}

main().catch(err => {
  console.error('Phase 2B-2 suite FAILED:', err);
  process.exit(1);
});
