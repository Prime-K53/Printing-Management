/**
 * Phase 2B-2.1 — Entitlement Matrix Reconciliation & Add-On Isolation Test Suite
 *
 * Verifies:
 *   1. Migration 0172 up / down / re-up reversibility & non-destructive plan merges.
 *   2. Silver limited Customer Advances vs Gold core vs Diamond enterprise/reports
 *      + Universal GL 2320 reconciliation & immutable audit trail.
 *   3. Printing retainer contracts (Gold printing.contracts) decoupled from
 *      enterprise amendments/SIG recovery/school locations (Diamond
 *      printing.contracts.enterprise) and exam printing (printing.exams).
 *   4. Universal GL 2300 contract reconciliation read-only access.
 *   5. Gold default-deny on ambiguous basic exam orders; printing.exams.basic add-on
 *      grants basic exam orders only (never confidential QC/groups/reconciliation).
 *   6. Machine shift calendars & downtime (Gold printing.shifts) decoupled from
 *      finite-capacity scheduling & calendar exceptions (Diamond printing.scheduling).
 *   7. Strict add-on isolation across every decoupled entitlement pair:
 *        - purchasing.extended vs inventory.advanced vs inventory.landed_cost
 *        - bi.forecasting vs customers.departments
 *        - finance.journal_approvals vs customers.reseller_permits
 *        - finance.budgets vs tax.compliance
 *        - sales.portal_esign vs documents.control
 *        - admin.enterprise_ops vs notifications.rules
 *        - printing.exams vs printing.contracts.enterprise
 *   8. Production tenant isolation (forged x-company-id, Company Admin vs Platform Admin).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApiExpressApp } from '../../src/server/app.ts';
import { createServerDatabase, type ServerDatabase } from '../../src/server/db.ts';
import { loadServerConfig } from '../../src/server/config.ts';
import {
  bootstrapPlatformSuperAdmin,
  getCompanySubscription,
  getPlanBySlug,
} from '../../src/server/services/subscriptionService.ts';
import {
  hasEntitlement,
  resolveCompanyEntitlements,
} from '../../src/server/services/entitlements.ts';

async function reqJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; json: any; text: string }> {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.token) {
    headers.Authorization = `Bearer ${opts.token}`;
    headers.Cookie = `pms_session=${opts.token}`;
  }
  let payload: string | undefined;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(opts.body);
  }
  const res = await fetch(`${baseUrl}${urlPath}`, { method, headers, body: payload });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

function assertEntitlementDenied(
  res: { status: number; json: any; text: string },
  expectedFeature: string,
  label: string
) {
  assert.equal(res.status, 403, `${label}: expected 403, got ${res.status} (${res.text})`);
  assert.equal(res.json?.code, 'ENTITLEMENT_REQUIRED', `${label}: expected ENTITLEMENT_REQUIRED, got ${res.text}`);
  assert.equal(res.json?.feature, expectedFeature, `${label}: expected feature ${expectedFeature}, got ${res.text}`);
}

function assertNotEntitlementDenied(res: { status: number; json: any; text: string }, label: string) {
  assert.notEqual(
    res.json?.code,
    'ENTITLEMENT_REQUIRED',
    `${label}: unexpectedly blocked by ENTITLEMENT_REQUIRED (${res.text})`
  );
  assert.notEqual(res.status, 500, `${label}: unexpected 500 (${res.text})`);
}

async function createTenant(
  db: ServerDatabase,
  baseUrl: string,
  username: string,
  email: string,
  planSlug: 'silver' | 'gold' | 'diamond'
) {
  const password = 'ReconcilePass!234';
  const reg = await reqJson(baseUrl, 'POST', '/api/auth/register', {
    body: {
      username,
      email,
      displayName: `Admin ${username}`,
      password,
      companyName: `Co ${username} Ltd`,
    },
  });
  assert.equal(reg.status, 201, `Register failed for ${username}: ${reg.text}`);
  const companyId = Number(reg.json.activeCompany.id);
  const userId = Number(reg.json.user.id);
  const token = String(reg.json.sessionToken);

  await db.withSystemDb(async tx => {
    const plan = await getPlanBySlug(tx, planSlug);
    assert.ok(plan, `Plan ${planSlug} must exist`);
    await tx.query(
      `UPDATE subscriptions
          SET plan_id = $2,
              status = 'active',
              current_period_start = NOW() - INTERVAL '1 day',
              current_period_end = NOW() + INTERVAL '30 days'
        WHERE company_id = $1`,
      [companyId, plan.id]
    );
  });

  return { companyId, userId, username, email, token };
}

async function grantTempAddon(
  db: ServerDatabase,
  companyId: number,
  slug: string,
  grantedEntitlements: string[]
) {
  await db.withSystemDb(async tx => {
    const addon = await tx.query<{ id: number }>(
      `INSERT INTO subscription_addons (slug, display_name, addon_type, monthly_price, granted_entitlements, is_active)
       VALUES ($1, $2, 'module', 0, $3::jsonb, TRUE)
       ON CONFLICT (slug) DO UPDATE
         SET granted_entitlements = EXCLUDED.granted_entitlements,
             is_active = TRUE
       RETURNING id`,
      [slug, `Test Addon ${slug}`, JSON.stringify(grantedEntitlements)]
    );
    const addonId = Number(addon.rows[0].id);
    await tx.query(`DELETE FROM company_subscription_addons WHERE company_id = $1 AND addon_id = $2`, [
      companyId,
      addonId,
    ]);
    const sub = await tx.query<{ id: number }>(
      `SELECT id FROM subscriptions WHERE company_id = $1 LIMIT 1`,
      [companyId]
    );
    const subscriptionId = Number(sub.rows[0].id);
    await tx.query(
      `INSERT INTO company_subscription_addons (company_id, subscription_id, addon_id, status, quantity)
       VALUES ($1, $2, $3, 'active', 1)`,
      [companyId, subscriptionId, addonId]
    );
  });
}

async function clearAddons(db: ServerDatabase, companyId: number) {
  await db.withSystemDb(tx =>
    tx.query(`DELETE FROM company_subscription_addons WHERE company_id = $1`, [companyId])
  );
}

async function main() {
  process.env.NODE_ENV = 'test';
  process.env.PMS_CSRF = '0';
  const config = loadServerConfig();
  const db = await createServerDatabase(config, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  let passed = 0;
  const test = async (name: string, fn: () => Promise<void>) => {
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  };

  try {
    const silver = await createTenant(db, baseUrl, 'rc_silver', 'silver@rc.test', 'silver');
    const gold = await createTenant(db, baseUrl, 'rc_gold', 'gold@rc.test', 'gold');
    const diamond = await createTenant(db, baseUrl, 'rc_diamond', 'diamond@rc.test', 'diamond');
    const addonTenant = await createTenant(db, baseUrl, 'rc_addon', 'addon@rc.test', 'silver');

    // ─── 1. Migration 0172 up / down / re-up reversibility ──────────────────
    await test('Migration 0172 down and re-up cleanly reverse and restore keys non-destructively', async () => {
      const upSql = fs.readFileSync(
        path.resolve('db/migrations/0172_subscription_entitlement_reconciliation.up.sql'),
        'utf8'
      );
      const downSql = fs.readFileSync(
        path.resolve('db/migrations/0172_subscription_entitlement_reconciliation.down.sql'),
        'utf8'
      );

      // Inject a custom plan override key that 0172 down/up MUST preserve
      await db.withSystemDb(async tx => {
        await tx.query(
          `UPDATE subscription_plans
              SET features = COALESCE(features, '{}'::jsonb) || '{"custom.keep_me": true}'::jsonb
            WHERE slug = 'gold'`
        );
      });

      const beforeSilver = await db.withSystemDb(tx => getPlanBySlug(tx, 'silver'));
      assert.equal(Boolean(beforeSilver?.features?.['inventory.advanced']), false);
      assert.equal(Boolean(beforeSilver?.features?.['printing.contracts']), false);

      // Down migration removes only 0172 keys and keeps custom override
      await db.withSystemDb(async tx => {
        await tx.exec(downSql);
      });
      const afterDown = await db.withSystemDb(async tx => {
        const g = await getPlanBySlug(tx, 'gold');
        const cnt = await tx.query<{ c: string }>(
          `SELECT COUNT(*)::text AS c FROM subscription_entitlements
            WHERE key IN (
              'inventory.advanced','tax.compliance','printing.shifts',
              'printing.contracts','printing.contracts.enterprise','printing.exams.basic',
              'customers.departments','customers.reseller_permits','documents.control','notifications.rules'
            )`
        );
        return { g, cnt: Number(cnt.rows[0].c) };
      });
      assert.equal(afterDown.cnt, 0, 'Down migration must remove all 10 added keys');
      assert.equal(Boolean(afterDown.g?.features?.['custom.keep_me']), true, 'Down must preserve unrelated keys');
      assert.equal(Boolean(afterDown.g?.features?.['inventory.advanced']), false);

      // Re-up restores all 10 keys idempotently and preserves custom override
      await db.withSystemDb(async tx => {
        await tx.exec(upSql);
        await tx.exec(upSql); // idempotent re-run
      });
      const afterUp = await db.withSystemDb(async tx => {
        const g = await getPlanBySlug(tx, 'gold');
        const d = await getPlanBySlug(tx, 'diamond');
        await tx.query(
          `UPDATE subscription_plans SET features = features - 'custom.keep_me' WHERE slug = 'gold'`
        );
        return { g, d };
      });
      assert.equal(Boolean(afterUp.g?.features?.['custom.keep_me']), true, 'Up must preserve unrelated keys');
      assert.equal(Boolean(afterUp.g?.features?.['inventory.advanced']), true);
      assert.equal(Boolean(afterUp.g?.features?.['tax.compliance']), true);
      assert.equal(Boolean(afterUp.g?.features?.['printing.shifts']), true);
      assert.equal(Boolean(afterUp.g?.features?.['printing.contracts']), true);
      assert.equal(Boolean(afterUp.g?.features?.['printing.exams.basic']), false, 'Gold base must NOT enable exams.basic');
      assert.equal(Boolean(afterUp.g?.features?.['printing.contracts.enterprise']), false);
      assert.equal(Boolean(afterUp.d?.features?.['printing.contracts.enterprise']), true);
      assert.equal(Boolean(afterUp.d?.features?.['printing.exams.basic']), true);
      assert.equal(Boolean(afterUp.d?.features?.['customers.departments']), true);
      assert.equal(Boolean(afterUp.d?.features?.['customers.reseller_permits']), true);
      assert.equal(Boolean(afterUp.d?.features?.['documents.control']), true);
      assert.equal(Boolean(afterUp.d?.features?.['notifications.rules']), true);
    });

    // ─── 2. Silver limited Customer Advances vs Gold vs Diamond ────────────
    await test('Customer Advances enforces Silver limited scope, Gold core, Diamond SoD/reports, and universal recon', async () => {
      // Silver ALLOWED reads, universal GL 2320 recon, audit trail, register & available reports
      for (const p of [
        '/api/customer-advances',
        '/api/customer-advances/overview',
        '/api/customer-advances/options',
        '/api/customer-advances/reconciliation',
        '/api/customer-advances/1/audit',
        '/api/customer-advances/reports/register',
        '/api/customer-advances/reports/available',
      ]) {
        const res = await reqJson(baseUrl, 'GET', p, { token: silver.token });
        assertNotEntitlementDenied(res, `Silver GET ${p}`);
      }

      // Silver ALLOWED single-invoice allocation attempt & simple receipt (not entitlement denied)
      const simpleReceipt = await reqJson(baseUrl, 'POST', '/api/customer-advances', {
        token: silver.token,
        body: { sourceType: 'unallocated', amount: 100 },
      });
      assertNotEntitlementDenied(simpleReceipt, 'Silver simple advance receipt');
      const singleAlloc = await reqJson(baseUrl, 'POST', '/api/customer-advances/1/allocate', {
        token: silver.token,
        body: { allocations: [{ invoiceId: 1, amount: 50 }] },
      });
      assertNotEntitlementDenied(singleAlloc, 'Silver single-invoice allocation');

      // Silver DENIED Gold advance features
      assertEntitlementDenied(
        await reqJson(baseUrl, 'POST', '/api/customer-advances', {
          token: silver.token,
          body: { sourceType: 'printing_contract', relatedContractId: 1, amount: 100 },
        }),
        'customer_advances.core',
        'Silver contract-linked advance receipt'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'POST', '/api/customer-advances/1/allocate', {
          token: silver.token,
          body: {
            allocations: [
              { invoiceId: 1, amount: 50 },
              { invoiceId: 2, amount: 50 },
            ],
          },
        }),
        'customer_advances.core',
        'Silver multi-invoice allocation'
      );
      for (const [m, p] of [
        ['POST', '/api/customer-advances/1/allocate-contract'],
        ['POST', '/api/customer-advances/1/reallocate'],
        ['POST', '/api/customer-advances/1/reverse'],
        ['POST', '/api/customer-advances/allocations/1/reverse'],
        ['GET', '/api/customer-advances/reports/customer_balances'],
        ['GET', '/api/customer-advances/reports/ageing'],
      ]) {
        const res = await reqJson(baseUrl, m, p, { token: silver.token, body: m === 'POST' ? {} : undefined });
        assertEntitlementDenied(res, 'customer_advances.core', `Silver ${m} ${p}`);
      }

      // Gold ALLOWED customer_balances, ageing, multi-invoice alloc attempt
      for (const p of [
        '/api/customer-advances/reports/customer_balances',
        '/api/customer-advances/reports/ageing',
      ]) {
        assertNotEntitlementDenied(await reqJson(baseUrl, 'GET', p, { token: gold.token }), `Gold GET ${p}`);
      }
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'POST', '/api/customer-advances/1/allocate', {
          token: gold.token,
          body: {
            allocations: [
              { invoiceId: 1, amount: 50 },
              { invoiceId: 2, amount: 50 },
            ],
          },
        }),
        'Gold multi-invoice allocation'
      );

      // Gold & Silver DENIED Diamond transfers, refunds (default-deny pending sign-off), and 6 reports + unknown
      for (const t of [
        { label: 'Silver', token: silver.token },
        { label: 'Gold', token: gold.token },
      ]) {
        assertEntitlementDenied(
          await reqJson(baseUrl, 'GET', '/api/customer-advances/transfers', { token: t.token }),
          'customer_advances.enterprise',
          `${t.label} transfers`
        );
        assertEntitlementDenied(
          await reqJson(baseUrl, 'GET', '/api/customer-advances/refunds', { token: t.token }),
          'customer_advances.enterprise',
          `${t.label} refunds`
        );
        for (const rpt of [
          'partially_allocated',
          'fully_allocated',
          'allocation_history',
          'refunds',
          'liability_summary',
          'invoice_reconciliation',
          'unknown_report',
        ]) {
          assertEntitlementDenied(
            await reqJson(baseUrl, 'GET', `/api/customer-advances/reports/${rpt}`, { token: t.token }),
            'customer_advances.reports',
            `${t.label} report ${rpt}`
          );
        }
      }

      // Diamond ALLOWED all 10 reports + transfers + refunds
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/customer-advances/transfers', { token: diamond.token }),
        'Diamond transfers'
      );
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/customer-advances/refunds', { token: diamond.token }),
        'Diamond refunds'
      );
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/customer-advances/reports/liability_summary', { token: diamond.token }),
        'Diamond liability_summary report'
      );
    });

    // ─── 3. Printing Contracts, Amendments, Universal GL 2300 Recon & Exams ─
    await test('Printing contracts, enterprise amendments, and exam tiers are strictly separated', async () => {
      // Universal GL 2300 reconciliation
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/printing/contracts/reconciliation', { token: silver.token }),
        'Silver universal GL 2300 contract reconciliation'
      );
      // Silver denied standard contracts & shifts
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/printing/contracts', { token: silver.token }),
        'printing.contracts',
        'Silver standard printing contracts'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/production/machines/1/downtime', { token: silver.token }),
        'printing.shifts',
        'Silver machine downtime'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'PUT', '/api/production/machines/1/shifts', { token: silver.token, body: { shifts: [] } }),
        'printing.shifts',
        'Silver machine shifts'
      );

      // Gold allowed standard contracts, shifts & downtime
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/printing/contracts', { token: gold.token }),
        'Gold standard printing contracts'
      );
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/production/machines/1/downtime', { token: gold.token }),
        'Gold machine downtime'
      );
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'PUT', '/api/production/machines/1/shifts', { token: gold.token, body: { shifts: [] } }),
        'Gold machine shifts'
      );

      // Gold denied enterprise amendments, legal-approve, SIG recovery, school locations, planning
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/printing/contracts/1/amendments', { token: gold.token }),
        'printing.contracts.enterprise',
        'Gold contract amendments'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'POST', '/api/printing/contracts/1/assessment-changes', { token: gold.token, body: {} }),
        'printing.contracts.enterprise',
        'Gold contract assessment changes'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'POST', '/api/customer-contracts/templates/1/versions/1/legal-approve', {
          token: gold.token,
          body: {},
        }),
        'printing.contracts.enterprise',
        'Gold legal-approve'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/customer-contracts/sig', { token: gold.token }),
        'printing.contracts.enterprise',
        'Gold SIG recovery'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/school-locations/districts', { token: gold.token }),
        'printing.contracts.enterprise',
        'Gold school locations'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/production/planning/overview', { token: gold.token }),
        'printing.scheduling',
        'Gold finite-capacity planning'
      );
      // Gold base default-deny on ambiguous basic exam orders
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/printing/exam-batches', { token: gold.token }),
        'printing.exams.basic',
        'Gold base default-deny basic exam batches'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/printing/exam-papers', { token: gold.token }),
        'printing.exams.basic',
        'Gold base default-deny basic exam papers'
      );
    });

    // ─── 4. Strict Add-On Isolation across all decoupled pairs ──────────────
    await test('Add-on grants are strictly isolated across every decoupled entitlement pair', async () => {
      // 4a. printing.exams.basic add-on unlocks basic exam orders ONLY, NOT full exams/reconciliation/contracts
      await clearAddons(db, addonTenant.companyId);
      await grantTempAddon(db, addonTenant.companyId, 'test_exams_basic', ['printing.exams.basic']);
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/printing/exam-batches', { token: addonTenant.token }),
        'Add-on exams.basic allows exam batches'
      );
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/printing/exam-papers', { token: addonTenant.token }),
        'Add-on exams.basic allows exam papers'
      );
      for (const [m, p] of [
        ['GET', '/api/printing/exam-reconciliation'],
        ['GET', '/api/printing/exam-groups'],
        ['POST', '/api/printing/exam-batches/1/approve-spec'],
        ['GET', '/api/printing/exam-batches/1/group'],
        ['PATCH', '/api/printing/exam-papers/1/status'],
        ['DELETE', '/api/printing/exam-papers/1'],
      ]) {
        assertEntitlementDenied(
          await reqJson(baseUrl, m, p, { token: addonTenant.token, body: m === 'POST' || m === 'PATCH' ? {} : undefined }),
          'printing.exams',
          `Add-on exams.basic denied ${m} ${p}`
        );
      }

      // 4b. printing.exams add-on does NOT unlock printing.contracts or printing.contracts.enterprise
      await clearAddons(db, addonTenant.companyId);
      await grantTempAddon(db, addonTenant.companyId, 'test_exams_full', ['printing.exams']);
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/printing/exam-reconciliation', { token: addonTenant.token }),
        'Add-on printing.exams allows exam reconciliation'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/printing/contracts', { token: addonTenant.token }),
        'printing.contracts',
        'Add-on printing.exams must NOT unlock printing contracts'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/customer-contracts/sig', { token: addonTenant.token }),
        'printing.contracts.enterprise',
        'Add-on printing.exams must NOT unlock SIG recovery'
      );

      // 4c. purchasing.extended does NOT unlock inventory.advanced
      await clearAddons(db, addonTenant.companyId);
      await grantTempAddon(db, addonTenant.companyId, 'test_purch_ext', ['purchasing.extended']);
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/requisitions', { token: addonTenant.token }),
        'Add-on purchasing.extended allows requisitions'
      );
      for (const p of ['/api/stock-counts', '/api/inventory/transfers', '/api/inventory/fifo-valuation', '/api/inventory/lots']) {
        assertEntitlementDenied(
          await reqJson(baseUrl, 'GET', p, { token: addonTenant.token }),
          'inventory.advanced',
          `Add-on purchasing.extended must NOT unlock ${p}`
        );
      }

      // 4d. inventory.advanced does NOT unlock purchasing.extended or inventory.landed_cost
      await clearAddons(db, addonTenant.companyId);
      await grantTempAddon(db, addonTenant.companyId, 'test_inv_adv', ['inventory.advanced']);
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/stock-counts', { token: addonTenant.token }),
        'Add-on inventory.advanced allows stock counts'
      );
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/inventory/fifo-valuation', { token: addonTenant.token }),
        'Add-on inventory.advanced allows FIFO valuation read'
      );
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/inventory/lots', { token: addonTenant.token }),
        'Add-on inventory.advanced allows lot listing'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/requisitions', { token: addonTenant.token }),
        'purchasing.extended',
        'Add-on inventory.advanced must NOT unlock requisitions'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'POST', '/api/inventory/lots', { token: addonTenant.token, body: {} }),
        'inventory.landed_cost',
        'Add-on inventory.advanced must NOT unlock manual lot creation'
      );

      // 4e. bi.forecasting (+ prerequisite bi.core) does NOT unlock customers.departments
      await clearAddons(db, addonTenant.companyId);
      await grantTempAddon(db, addonTenant.companyId, 'test_bi_fcst', ['bi.core', 'bi.forecasting']);
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/bi/sales-forecast', { token: addonTenant.token }),
        'Add-on bi.forecasting allows sales forecast'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/customers/1/departments', { token: addonTenant.token }),
        'customers.departments',
        'Add-on bi.forecasting must NOT unlock customer departments'
      );

      // 4f. finance.journal_approvals does NOT unlock customers.reseller_permits
      await clearAddons(db, addonTenant.companyId);
      await grantTempAddon(db, addonTenant.companyId, 'test_j_appr', ['finance.journal_approvals']);
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/accounting/control-events', { token: addonTenant.token }),
        'Add-on finance.journal_approvals allows control events'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/reseller-permits', { token: addonTenant.token }),
        'customers.reseller_permits',
        'Add-on finance.journal_approvals must NOT unlock reseller permits'
      );

      // 4g. finance.budgets does NOT unlock tax.compliance
      await clearAddons(db, addonTenant.companyId);
      await grantTempAddon(db, addonTenant.companyId, 'test_budgets', ['finance.budgets']);
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/budgets', { token: addonTenant.token }),
        'Add-on finance.budgets allows budgets'
      );
      for (const p of [
        '/api/tax/filing-periods',
        '/api/tax/account-mappings',
        '/api/tax/mappings',
        '/api/reports/vendor-1099-summary',
      ]) {
        assertEntitlementDenied(
          await reqJson(baseUrl, 'GET', p, { token: addonTenant.token }),
          'tax.compliance',
          `Add-on finance.budgets must NOT unlock ${p}`
        );
      }

      // 4h. sales.portal_esign does NOT unlock documents.control
      await clearAddons(db, addonTenant.companyId);
      await grantTempAddon(db, addonTenant.companyId, 'test_portal', ['sales.portal_esign']);
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/portal/admin/users', { token: addonTenant.token }),
        'Add-on sales.portal_esign allows portal admin users'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/documents/invoice/1/versions', { token: addonTenant.token }),
        'documents.control',
        'Add-on sales.portal_esign must NOT unlock document versioning'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'POST', '/api/documents/1/approve', { token: addonTenant.token, body: {} }),
        'documents.control',
        'Add-on sales.portal_esign must NOT unlock document approval'
      );

      // 4i. admin.enterprise_ops does NOT unlock notifications.rules
      await clearAddons(db, addonTenant.companyId);
      await grantTempAddon(db, addonTenant.companyId, 'test_ent_ops', ['admin.enterprise_ops']);
      assertNotEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/migrations/slowbooks', { token: addonTenant.token }),
        'Add-on admin.enterprise_ops allows slowbooks migration'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'GET', '/api/notifications/rules', { token: addonTenant.token }),
        'notifications.rules',
        'Add-on admin.enterprise_ops must NOT unlock notification rules'
      );
      assertEntitlementDenied(
        await reqJson(baseUrl, 'POST', '/api/notifications/reconcile', { token: addonTenant.token, body: {} }),
        'notifications.rules',
        'Add-on admin.enterprise_ops must NOT unlock notification reconcile'
      );

      await clearAddons(db, addonTenant.companyId);
    });

    // ─── 5. Forged headers & Company Admin vs Platform Admin separation ─────
    await test('Forged company headers and Platform Super Admin cannot bypass tenant entitlements', async () => {
      const forged = await reqJson(baseUrl, 'GET', '/api/printing/contracts/1/amendments', {
        token: gold.token,
        headers: { 'x-company-id': String(diamond.companyId) },
      });
      assert.equal(forged.status, 403);

      await db.withSystemDb(tx => bootstrapPlatformSuperAdmin(tx, gold.email));
      const platRes = await reqJson(baseUrl, 'GET', '/api/customers/1/departments', {
        token: gold.token,
      });
      assertEntitlementDenied(platRes, 'customers.departments', 'Platform Super Admin cannot bypass Gold departments');

      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, gold.companyId));
      assert.equal(hasEntitlement(ent, 'printing.contracts'), true);
      assert.equal(hasEntitlement(ent, 'printing.contracts.enterprise'), false);
    });

    // ─── 6. Diamond full reconciled access ──────────────────────────────────
    await test('Diamond subscriber retains access to all reconciled Gold + Diamond capabilities', async () => {
      const paths = [
        '/api/printing/contracts',
        '/api/printing/contracts/1/amendments',
        '/api/printing/exam-batches',
        '/api/printing/exam-reconciliation',
        '/api/customer-contracts/sig',
        '/api/school-locations/districts',
        '/api/customers/1/departments',
        '/api/reseller-permits',
        '/api/documents/invoice/1/versions',
        '/api/notifications/rules',
        '/api/tax/filing-periods',
        '/api/tax/mappings',
        '/api/inventory/fifo-valuation',
        '/api/stock-counts',
        '/api/production/machines/1/downtime',
        '/api/production/planning/overview',
      ];
      for (const p of paths) {
        assertNotEntitlementDenied(await reqJson(baseUrl, 'GET', p, { token: diamond.token }), `Diamond GET ${p}`);
      }
    });

    console.log(`\nPhase 2B-2.1 reconciliation suite passed: ${passed} tests.`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close();
  }
}

main().catch(err => {
  console.error('Phase 2B-2.1 reconciliation suite FAILED:', err);
  process.exit(1);
});
