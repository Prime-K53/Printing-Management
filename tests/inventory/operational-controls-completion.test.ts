import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import { hashPassword } from '../../src/server/supabaseAuth.ts';

interface TestRecord {
  name: string;
  passed: boolean;
  details: string;
}

const results: TestRecord[] = [];

async function runTest(name: string, fn: () => Promise<string | void>) {
  const start = Date.now();
  try {
    const details = (await fn()) || 'OK';
    results.push({ name, passed: true, details });
    console.log(`  [PASS] (${Date.now() - start}ms) ${name} — ${details}`);
  } catch (err: any) {
    const msg = err?.message || String(err);
    results.push({ name, passed: false, details: msg });
    console.error(`  [FAIL] (${Date.now() - start}ms) ${name} — ${msg}`);
  }
}

class CookieHttpClient {
  public cookie = '';
  constructor(private baseUrl: string) {}
  async request(
    method: string,
    pathname: string,
    options: { body?: unknown; headers?: Record<string, string> } = {}
  ): Promise<{ status: number; text: string; json: any }> {
    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers: {
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
        ...(options.headers || {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const pair = setCookie.split(';')[0];
      this.cookie = pair.endsWith('=') ? '' : pair;
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, text, json };
  }
}

async function main() {
  console.log('=== Operational Control Completion Verification Suite ===\n');
  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-opcomp-'));
  const testCfg = {
    ...loadServerConfig(),
    nodeEnv: 'test',
    isProduction: false,
    attachmentsDir: tmpAttachDir,
  };
  const db: ServerDatabase = await createServerDatabase(testCfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const admin = new CookieHttpClient(baseUrl);
  const adminB = new CookieHttpClient(baseUrl);
  const accountant = new CookieHttpClient(baseUrl);
  const bookkeeper = new CookieHttpClient(baseUrl);
  const production = new CookieHttpClient(baseUrl);
  const readOnly = new CookieHttpClient(baseUrl);

  let companyA = 0;
  let companyB = 0;
  let prodUserId = 0;
  let adminUserId = 0;
  let accountantUserId = 0;

  try {
    const loginA = await admin.request('POST', '/api/auth/login', {
      body: { identifier: 'admin', password: 'PrintingAdmin#2026' },
    });
    assert.equal(loginA.status, 200, loginA.text);
    companyA = Number(loginA.json.activeCompany.id);
    adminUserId = Number(loginA.json.user.id);
    const compList = (loginA.json.companies || []) as Array<{ id: number; name: string }>;
    const secondComp = compList.find(c => Number(c.id) !== companyA);
    assert.ok(secondComp, 'Expected seeded Company B');
    companyB = Number(secondComp.id);

    const loginB = await adminB.request('POST', '/api/auth/login', {
      body: { identifier: 'admin', password: 'PrintingAdmin#2026' },
    });
    assert.equal(loginB.status, 200);
    const swB = await adminB.request('POST', '/api/auth/switch-company', { body: { companyId: companyB } });
    assert.equal(swB.status, 200, swB.text);

    const loginAcc = await accountant.request('POST', '/api/auth/login', {
      body: { identifier: 'accountant', password: 'PrintingAdmin#2026' },
    });
    assert.equal(loginAcc.status, 200);
    accountantUserId = Number(loginAcc.json.user.id);

    const loginBk = await bookkeeper.request('POST', '/api/auth/login', {
      body: { identifier: 'bookkeeper', password: 'PrintingAdmin#2026' },
    });
    assert.equal(loginBk.status, 200);

    const loginProd = await production.request('POST', '/api/auth/login', {
      body: { identifier: 'production', password: 'PrintingAdmin#2026' },
    });
    assert.equal(loginProd.status, 200);
    prodUserId = Number(loginProd.json.user.id);

    // Seed a Read-Only member in Company A for RBAC verification
    await db.withCompanyDb(companyA, async tx => {
      const ro = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('viewer_ro', 'ro@primepress.zm', 'Read Only Viewer', $1, TRUE)
         RETURNING id`,
        [hashPassword('PrintingAdmin#2026')]
      );
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active, invited_by)
         VALUES ($1, $2, 'Read-Only', TRUE, TRUE, $3)`,
        [companyA, ro.rows[0].id, adminUserId]
      );
    });
    assert.equal(
      (await readOnly.request('POST', '/api/auth/login', { body: { identifier: 'viewer_ro', password: 'PrintingAdmin#2026' } })).status,
      200
    );

    // 1. Opening inventory reconciliation regression (OB-2026 agrees with stocked inventory items)
    await runTest('1. OB-2026 opening inventory reconciles exactly to stocked inventory items', async () => {
      const recon = await db.withCompanyDb(companyA, async tx => {
        const ob = await tx.query<{ gl_1200: string; gl_3000: string }>(
          `SELECT
             COALESCE(SUM(jl.debit - jl.credit) FILTER (WHERE a.code = '1200'), 0)::NUMERIC(19,4)::text AS gl_1200,
             COALESCE(SUM(jl.credit - jl.debit) FILTER (WHERE a.code = '3000'), 0)::NUMERIC(19,4)::text AS gl_3000
           FROM journal_lines jl
           JOIN journal_transactions jt ON jt.company_id = jl.company_id AND jt.id = jl.transaction_id
           JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
          WHERE jl.company_id = $1 AND jt.reference = 'OB-2026'`,
          [companyA]
        );
        const items = await tx.query<{ total_val: string }>(
          `SELECT COALESCE(SUM(on_hand * avg_cost), 0)::NUMERIC(19,4)::text AS total_val
             FROM inventory_items
            WHERE company_id = $1
              AND is_active = TRUE
              AND (item_type IN ('raw_material', 'stationery') OR COALESCE(is_stock_managed, FALSE) = TRUE)`,
          [companyA]
        );
        return {
          obGl1200: ob.rows[0].gl_1200,
          obGl3000: ob.rows[0].gl_3000,
          itemsTotal: items.rows[0].total_val,
        };
      });
      const summary = await admin.request('GET', '/api/reports/operational-control-summary?startDate=2026-01-01&endDate=2026-12-31');
      assert.equal(summary.status, 200, summary.text);
      const report = summary.json.report;
      assert.equal(recon.obGl1200, '31064.0000', `Expected OB-2026 GL 1200 = 31064.0000, got ${recon.obGl1200}`);
      assert.equal(recon.itemsTotal, '31064.0000', `Expected opening items value = 31064.0000, got ${recon.itemsTotal}`);
      assert.equal(recon.obGl3000, '187064.0000', `Expected OB-2026 GL 3000 = 187064.0000, got ${recon.obGl3000}`);
      assert.equal(report.inventory.reconciled, false);
      assert.equal(report.inventory.difference, '2150.0000', `Expected only INV-PEP-1001 2150.0000 gap, got ${report.inventory.difference}`);
      return `OB-2026 GL 1200=${recon.obGl1200} === Items=${recon.itemsTotal} (diff 0.0000); post-seed diff=${report.inventory.difference} (INV-PEP-1001 only)`;
    });

    // Seed a dedicated stocked item with FIFO lot for blind-count & SoD tests
    const invAcct = (await admin.request('GET', '/api/accounts')).json.accounts.find((a: any) => a.code === '1200');
    const cogsAcct = (await admin.request('GET', '/api/accounts')).json.accounts.find((a: any) => a.code === '5000');
    const revAcct = (await admin.request('GET', '/api/accounts')).json.accounts.find((a: any) => a.code === '4000');
    const itemRes = await admin.request('POST', '/api/inventory', {
      body: {
        sku: 'RM-SOD-TEST',
        name: 'SoD Test Art Paper',
        type: 'raw_material',
        unitCost: 10,
        purchaseUnitCost: 10,
        salesPrice: 20,
        onHand: 0,
        usageUnit: 'Sheets',
        purchaseUnit: 'Sheets',
        conversionFactor: 1,
        location: 'Warehouse-B',
        assetAccountId: invAcct.id,
        expenseAccountId: cogsAcct.id,
        incomeAccountId: revAcct.id,
      },
    });
    assert.equal(itemRes.status, 201, itemRes.text);
    const sodItemId = Number(itemRes.json.item.id);
    // Receive 100 units @ 10.0000 = 1,000.0000 and transfer to Warehouse-B so FIFO, GL, and multi-location balances agree
    const adjRes = await admin.request('POST', `/api/inventory/${sodItemId}/adjust`, {
      body: { adjustmentQty: 100, unitCost: 10, reason: 'Seed test stock', location: 'Main' },
    });
    assert.ok(adjRes.status >= 200 && adjRes.status < 300, adjRes.text);
    const xferRes = await admin.request('POST', '/api/inventory/transfer', {
      body: { fromLocation: 'Main', toLocation: 'Warehouse-B', lines: [{ itemId: sodItemId, quantity: 100 }] },
    });
    assert.ok(xferRes.status >= 200 && xferRes.status < 300, xferRes.text);
    // Receive transfer if created in_transit
    if (xferRes.json?.transfer?.transferId && xferRes.json?.transfer?.status === 'in_transit') {
      const rcvRes = await admin.request('POST', `/api/inventory/transfers/${xferRes.json.transfer.transferId}/receive`, {
        body: { lines: [{ itemId: sodItemId, receivedQty: 100 }] },
      });
      assert.ok(rcvRes.status >= 200 && rcvRes.status < 300, rcvRes.text);
    }

    // 2. Blind count catalog & strict response redaction + tamper resistance
    let blindCountId = 0;
    await runTest('2. Blind-count catalog omits qtys/costs and server redacts blind counts', async () => {
      const locs = await production.request('GET', '/api/stock-counts/locations');
      assert.equal(locs.status, 200, locs.text);
      assert.ok(locs.json.locations.includes('Warehouse-B'), `Missing Warehouse-B in ${JSON.stringify(locs.json.locations)}`);

      const cat = await production.request('GET', '/api/stock-counts/catalog?location=Warehouse-B');
      assert.equal(cat.status, 200, cat.text);
      const entry = cat.json.items.find((i: any) => Number(i.id) === sodItemId);
      assert.ok(entry, 'Expected RM-SOD-TEST in Warehouse-B catalog');
      for (const forbidden of ['onHand', 'on_hand', 'reservedQty', 'reserved_qty', 'unitCost', 'unit_cost', 'avgCost', 'avg_cost', 'valuation']) {
        assert.equal(entry[forbidden], undefined, `Blind catalog leaked ${forbidden}`);
      }

      // Attempt to tamper with unitCost: 0 on a blind count
      const createRes = await production.request('POST', '/api/stock-counts', {
        body: {
          countDate: '2026-06-15',
          location: 'Warehouse-B',
          blindCount: true,
          notes: 'Initial blind count',
          lines: [{ itemId: sodItemId, countedQty: 80, unitCost: 0 }], // -20 variance -> loss = 200.0000
        },
      });
      assert.equal(createRes.status, 201, createRes.text);
      const sc = createRes.json.stockCount;
      blindCountId = Number(sc.countId);
      assert.equal(sc.blindRedacted, true);
      assert.equal(sc.lines[0].systemQty, null);
      assert.equal(sc.lines[0].unitCost, null);
      assert.equal(sc.lines[0].varianceQty, null);
      assert.equal(sc.lines[0].varianceValue, null);

      // Even Administrator must see redacted values while blind count is in draft
      const adminDraft = await admin.request('GET', `/api/stock-counts/${blindCountId}`);
      assert.equal(adminDraft.status, 200);
      assert.equal(adminDraft.json.stockCount.blindRedacted, true);
      assert.equal(adminDraft.json.stockCount.netVariance, null);
      assert.equal(adminDraft.json.stockCount.lines[0].systemQty, null);

      // Counter updates draft qty (still redacted, cannot tamper unitCost)
      const patchRes = await production.request('PATCH', `/api/stock-counts/${blindCountId}`, {
        body: {
          notes: 'Updated blind qty',
          lines: [{ itemId: sodItemId, countedQty: 75, unitCost: 0, systemQty: 75 }], // -25 variance -> 250.0000 loss
        },
      });
      assert.equal(patchRes.status, 200, patchRes.text);
      assert.equal(patchRes.json.stockCount.blindRedacted, true);
      assert.equal(patchRes.json.stockCount.lines[0].systemQty, null);
      assert.equal(patchRes.json.stockCount.lines[0].countedQty, '75.0000');

      // Counter submits for review; counter still redacted, reviewer (admin) can see variances
      const submitRes = await production.request('POST', `/api/stock-counts/${blindCountId}/submit`, {
        body: { notes: 'Ready for review' },
      });
      assert.equal(submitRes.status, 200, submitRes.text);
      assert.equal(submitRes.json.stockCount.status, 'submitted');
      assert.equal(submitRes.json.stockCount.blindRedacted, true);
      assert.equal(submitRes.json.stockCount.lines[0].varianceValue, null);

      const adminView = await admin.request('GET', `/api/stock-counts/${blindCountId}`);
      assert.equal(adminView.status, 200);
      assert.equal(adminView.json.stockCount.blindRedacted, false);
      assert.equal(adminView.json.stockCount.lines[0].systemQty, '100.0000');
      assert.equal(adminView.json.stockCount.lines[0].unitCost, '10.0000', 'Tampered unitCost=0 must be ignored');
      assert.equal(adminView.json.stockCount.lines[0].varianceQty, '-25.0000');
      assert.equal(adminView.json.stockCount.lines[0].varianceValue, '-250.0000');

      // Recount resets to draft & re-redacts even for admin
      const recountRes = await admin.request('POST', `/api/stock-counts/${blindCountId}/recount`, {
        body: { reason: 'Verify aisle 2 pallet' },
      });
      assert.equal(recountRes.status, 200, recountRes.text);
      const afterRecount = await admin.request('GET', `/api/stock-counts/${blindCountId}`);
      assert.equal(afterRecount.json.stockCount.status, 'draft');
      assert.equal(afterRecount.json.stockCount.recountRequested, true);
      assert.equal(afterRecount.json.stockCount.blindRedacted, true);
      assert.equal(afterRecount.json.stockCount.lines[0].systemQty, null);

      // Re-submit & record reviewer sign-off
      assert.equal((await production.request('POST', `/api/stock-counts/${blindCountId}/submit`, { body: {} })).status, 200);
      const revRes = await accountant.request('POST', `/api/stock-counts/${blindCountId}/review`, {
        body: { reviewNote: 'Verified physical variance against receiving log' },
      });
      assert.equal(revRes.status, 200, revRes.text);
      assert.equal(revRes.json.stockCount.reviewedBy, accountantUserId);

      // ProductionManager cannot call /review
      assert.equal((await production.request('POST', `/api/stock-counts/${blindCountId}/review`, { body: {} })).status, 403);

      return 'Catalog, tamper resistance, redaction lifecycle, recount re-redaction, and review verified';
    });

    // 3. Stock-count Segregation of Duties (approval policy enabled)
    await runTest('3. Stock-count SoD blocks self-approval by requester, counter, and submitter; allows independent approver', async () => {
      // Enable inventory_writeoff approval policy with threshold 100.0000
      const polRes = await admin.request('PUT', '/api/approvals/policies', {
        body: { actionType: 'inventory_writeoff', thresholdAmount: '100.0000', isEnabled: true },
      });
      assert.equal(polRes.status, 200, polRes.text);

      // Unauthorized roles cannot post
      assert.equal((await readOnly.request('POST', `/api/stock-counts/${blindCountId}/post`, { body: {} })).status, 403);
      assert.equal((await bookkeeper.request('POST', `/api/stock-counts/${blindCountId}/post`, { body: {} })).status, 403);
      assert.equal((await accountant.request('POST', `/api/stock-counts/${blindCountId}/post`, { body: {} })).status, 403);

      // Blind counter triggers post -> 202 approvalRequired with amount REDACTED
      const blindPost = await production.request('POST', `/api/stock-counts/${blindCountId}/post`, {
        body: { idempotencyKey: 'sod-blind-post-1' },
      });
      assert.equal(blindPost.status, 202, blindPost.text);
      assert.equal(blindPost.json.approvalRequired, true);
      assert.equal(blindPost.json.approvalRequest.amount, null, 'Blind counter 202 must redact approval amount');
      const reqId = Number(blindPost.json.approvalRequest.id);

      // ProductionManager cannot approve
      assert.equal((await production.request('POST', `/api/approvals/${reqId}/approve`, { body: { note: 'Self' } })).status, 403);

      // Now Admin triggers a separate approval request on a count created & submitted by admin, and tries to self-approve
      const selfCount = await admin.request('POST', '/api/stock-counts', {
        body: { countDate: '2026-06-15', location: 'Warehouse-B', blindCount: false, lines: [{ itemId: sodItemId, countedQty: 80 }] },
      });
      assert.equal(selfCount.status, 201, selfCount.text);
      const selfCountId = Number(selfCount.json.stockCount.countId);
      const selfPost = await admin.request('POST', `/api/stock-counts/${selfCountId}/post`, {
        body: { idempotencyKey: 'sod-admin-self-1' },
      });
      assert.equal(selfPost.status, 202, selfPost.text);
      const selfReqId = Number(selfPost.json.approvalRequest.id);
      const selfApprove = await admin.request('POST', `/api/approvals/${selfReqId}/approve`, { body: { note: 'Self approve' } });
      assert.equal(selfApprove.status, 409, selfApprove.text);

      // Independent approver (Accountant) approves the blind count's write-off request
      const okApprove = await accountant.request('POST', `/api/approvals/${reqId}/approve`, {
        body: { note: 'Independent CPA sign-off' },
      });
      assert.equal(okApprove.status, 200, okApprove.text);

      // Admin posts the approved adjustment -> 201 posted with full attribution
      const postApproved = await admin.request('POST', `/api/stock-counts/${blindCountId}/post`, {
        body: { approvalRequestId: reqId, idempotencyKey: 'sod-approved-post-1' },
      });
      assert.equal(postApproved.status, 201, postApproved.text);
      const posted = postApproved.json.stockCount;
      assert.equal(posted.status, 'posted');
      assert.equal(posted.journalTransactionId > 0, true);

      // Verify attribution persisted
      const detail = await admin.request('GET', `/api/stock-counts/${blindCountId}`);
      assert.equal(detail.json.stockCount.createdBy, prodUserId);
      assert.equal(detail.json.stockCount.submittedBy, prodUserId);
      assert.equal(detail.json.stockCount.approvedBy, accountantUserId);
      assert.equal(detail.json.stockCount.postedBy, adminUserId);

      // Duplicate posting rejected
      const dupPost = await admin.request('POST', `/api/stock-counts/${blindCountId}/post`, {
        body: { approvalRequestId: reqId, idempotencyKey: 'sod-dup-post-1' },
      });
      assert.equal(dupPost.status, 409, dupPost.text);

      // Cross-company access blocked
      const crossGet = await adminB.request('GET', `/api/stock-counts/${blindCountId}`);
      assert.equal(crossGet.status, 404, crossGet.text);
      const crossPost = await adminB.request('POST', `/api/stock-counts/${blindCountId}/post`, { body: {} });
      assert.equal(crossPost.status, 404, crossPost.text);

      // Policy disabled small-business workflow still posts directly with attribution
      assert.equal((await admin.request('PUT', '/api/approvals/policies', {
        body: { actionType: 'inventory_writeoff', thresholdAmount: '100.0000', isEnabled: false },
      })).status, 200);
      const smallCount = await admin.request('POST', '/api/stock-counts', {
        body: { countDate: '2026-06-15', location: 'Warehouse-B', blindCount: false, lines: [{ itemId: sodItemId, countedQty: 74 }] },
      });
      assert.equal(smallCount.status, 201);
      const smallPost = await admin.request('POST', `/api/stock-counts/${smallCount.json.stockCount.countId}/post`, {
        body: { idempotencyKey: 'small-biz-direct-1' },
      });
      assert.equal(smallPost.status, 201, smallPost.text);
      assert.equal(smallPost.json.stockCount.status, 'posted');

      return 'All SoD, self-approval block, unauthorized post, duplicate post, cross-company, and small-biz tests passed';
    });

    // 4. Delivery disputes lifecycle, evidence, filters, audit history & RBAC
    await runTest('4. Delivery disputes support evidence, filters, valid transitions, history, and isolation', async () => {
      const custRes = await admin.request('POST', '/api/customers', {
        body: { name: 'Dispute Test School', companyName: 'Dispute Test School' },
      });
      assert.equal(custRes.status, 201, custRes.text);
      const custId = Number(custRes.json.customer.id);

      const dnRes = await admin.request('POST', '/api/delivery/notes', {
        body: {
          customerId: custId,
          dispatchDate: '2026-06-15',
          notes: 'Test dispatch',
          lines: [{ description: 'Exercise Books A4', quantityDispatched: 50 }],
        },
      });
      assert.equal(dnRes.status, 201, dnRes.text);
      const dnId = Number(dnRes.json.deliveryNote.id);

      // Read-Only blocked from creating dispute
      assert.equal(
        (await readOnly.request('POST', `/api/delivery/notes/${dnId}/disputes`, {
          body: { disputeType: 'short_delivery', affectedQty: 5, reason: 'Unauthorized attempt' },
        })).status,
        403
      );

      // Cross-company cannot create dispute against Company A delivery note
      assert.equal(
        (await adminB.request('POST', `/api/delivery/notes/${dnId}/disputes`, {
          body: { disputeType: 'short_delivery', affectedQty: 5, reason: 'Cross-company attempt' },
        })).status,
        404
      );

      // Valid dispute creation with evidenceNote
      const createDsp = await production.request('POST', `/api/delivery/notes/${dnId}/disputes`, {
        body: {
          disputeType: 'short_delivery',
          affectedQty: 5,
          reason: 'Customer received 45 instead of 50 cartons',
          evidenceNote: 'Signed waybill exception #WB-881',
        },
      });
      assert.equal(createDsp.status, 201, createDsp.text);
      const dspId = Number(createDsp.json.dispute.id);
      assert.equal(createDsp.json.dispute.evidenceNote, 'Signed waybill exception #WB-881');

      // Filtering works by status, customerId, and date
      const filtered = await admin.request(
        'GET',
        `/api/delivery/disputes?status=open&customerId=${custId}&startDate=2026-01-01&endDate=2026-12-31`
      );
      assert.equal(filtered.status, 200, filtered.text);
      assert.ok(filtered.json.disputes.some((d: any) => Number(d.id) === dspId));

      // Cannot close without resolutionNote
      assert.equal(
        (await admin.request('PATCH', `/api/delivery/disputes/${dspId}`, {
          body: { status: 'resolved' },
        })).status,
        400
      );

      // Transition open -> investigating -> resolved
      const inv = await admin.request('PATCH', `/api/delivery/disputes/${dspId}`, {
        body: { status: 'investigating', evidenceNote: 'Waybill + driver log attached' },
      });
      assert.equal(inv.status, 200, inv.text);
      assert.equal(inv.json.dispute.status, 'investigating');

      const resv = await admin.request('PATCH', `/api/delivery/disputes/${dspId}`, {
        body: { status: 'resolved', resolutionNote: 'Replacement 5 cartons scheduled on next run' },
      });
      assert.equal(resv.status, 200, resv.text);
      assert.equal(resv.json.dispute.status, 'resolved');

      // Invalid transition from terminal resolved -> open rejected
      assert.equal(
        (await admin.request('PATCH', `/api/delivery/disputes/${dspId}`, {
          body: { status: 'open' },
        })).status,
        409
      );

      // History audit trail contains create + investigating + resolved
      const hist = await admin.request('GET', `/api/delivery/disputes/${dspId}/history`);
      assert.equal(hist.status, 200, hist.text);
      assert.ok(hist.json.history.length >= 3, `Expected >=3 audit events, got ${hist.json.history.length}`);

      // Cross-company cannot see dispute history (404 isolation)
      assert.equal((await adminB.request('GET', `/api/delivery/disputes/${dspId}/history`)).status, 404);

      // Operational control summary shows 0 open disputes after resolution
      const summary = await admin.request('GET', '/api/reports/operational-control-summary?location=Warehouse-B');
      assert.equal(summary.status, 200, summary.text);
      assert.equal(summary.json.report.delivery.openDisputeCount, 0);
      assert.equal(summary.json.report.inventory.difference, '2150.0000');

      return `Dispute #${dspId} lifecycle, evidence, filters, ${hist.json.history.length} audit events, and RBAC verified`;
    });

    const failed = results.filter(r => !r.passed);
    console.log(`\nSummary: ${results.length - failed.length} passed, ${failed.length} failed`);
    if (failed.length > 0) process.exitCode = 1;
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(tmpAttachDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
