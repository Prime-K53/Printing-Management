import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

class CookieHttpClient {
  public cookie = '';
  constructor(private baseUrl: string) {}

  async request(
    method: string,
    pathname: string,
    options: { body?: unknown; headers?: Record<string, string> } = {}
  ): Promise<{ status: number; text: string; json: any }> {
    const headers: Record<string, string> = {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(this.cookie ? { Cookie: this.cookie } : {}),
      ...(options.headers || {}),
    };
    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers,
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
  console.log('=== Automated Procurement & Replenishment Workflow E2E Test ===\n');

  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-auto-proc-'));
  const baseCfg = loadServerConfig();
  const db: ServerDatabase = await createServerDatabase(
    { ...baseCfg, nodeEnv: 'test', isProduction: false, attachmentsDir: tmpAttachDir },
    { inMemory: true, seedDemo: true }
  );
  const app = createApiExpressApp(db);

  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  let passed = 0;
  let failed = 0;
  async function test(name: string, fn: () => Promise<void>) {
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err: any) {
      failed++;
      console.error(`  [FAIL] ${name} — ${err?.message || err}`);
    }
  }

  try {
    const admin = new CookieHttpClient(baseUrl);
    const secondAdmin = new CookieHttpClient(baseUrl);
    const viewer = new CookieHttpClient(baseUrl);

    const loginAdmin = await admin.request('POST', '/api/auth/login', {
      body: { identifier: 'admin', password: 'PrintingAdmin#2026' },
    });
    assert.equal(loginAdmin.status, 200);
    const companyId = Number(loginAdmin.json.activeCompany.id);

    // The second approver must hold bills:write (replenishment approve/reject
    // routes require it); Accountant is read-only for bills, Bookkeeper is not.
    const loginApprover = await secondAdmin.request('POST', '/api/auth/login', {
      body: { identifier: 'bookkeeper', password: 'PrintingAdmin#2026' },
    });
    assert.equal(loginApprover.status, 200);

    const loginViewer = await viewer.request('POST', '/api/auth/login', {
      body: { identifier: 'production', password: 'PrintingAdmin#2026' },
    });
    assert.equal(loginViewer.status, 200);

    // Setup accounts & suppliers
    const accountsRes = await admin.request('GET', '/api/accounts');
    const expAcct = accountsRes.json.accounts.find((a: any) => a.code === '5000' || a.account_type === 'CostOfGoodsSold');
    const assetAcct = accountsRes.json.accounts.find((a: any) => a.code === '1200' || a.account_type === 'Inventory');
    assert.ok(expAcct && assetAcct);

    // Create 2 suppliers: Preferred Best-Price Tier vs Non-Preferred On-Hold
    const vGoodRes = await admin.request('POST', '/api/vendors', {
      body: {
        companyName: 'Apex Paper Mill',
        vendorCategory: 'goods',
        isPreferred: true,
        status: 'active',
        defaultExpenseAccountId: expAcct.id,
      },
    });
    assert.equal(vGoodRes.status, 201);
    const vGoodId = Number(vGoodRes.json.vendor.id);

    const vHoldRes = await admin.request('POST', '/api/vendors', {
      body: {
        companyName: 'Delayed Hold Imports',
        vendorCategory: 'goods',
        isPreferred: false,
        status: 'on_hold',
        defaultExpenseAccountId: expAcct.id,
      },
    });
    assert.equal(vHoldRes.status, 201);
    const vHoldId = Number(vHoldRes.json.vendor.id);

    // Create a raw material item: 1 Ream = 500 Sheets, low stock (250 sheets), ROP 1000 sheets
    const itemRes = await admin.request('POST', '/api/inventory', {
      body: {
        name: '80gsm Bond Paper A4',
        sku: `PPR-A4-${Date.now()}`,
        itemType: 'raw_material',
        isStockManaged: true,
        purchaseUnit: 'Ream',
        usageUnit: 'Sheet',
        conversionFactor: 500,
        purchaseUnitCost: '15000',
        costBasis: 'purchase',
        onHand: 0.5, // 250 sheets
        quantityUnit: 'purchase',
        reorderPoint: 2, // 1000 sheets
        reorderPointUnit: 'purchase',
        assetAccountId: assetAcct.id,
        cogsAccountId: expAcct.id,
      },
    });
    assert.equal(itemRes.status, 201);
    const paperItemId = Number(itemRes.json.item.id);

    // Create second item: Gloss Toner Bottle, low stock (1 unit)
    const tonerRes = await admin.request('POST', '/api/inventory', {
      body: {
        name: 'CMYK Magenta Toner',
        sku: `TNR-M-${Date.now()}`,
        itemType: 'raw_material',
        isStockManaged: true,
        purchaseUnit: 'Cartridge',
        usageUnit: 'Impression',
        conversionFactor: 2000,
        purchaseUnitCost: '45000',
        costBasis: 'purchase',
        onHand: 0.5, // 1000 impressions
        quantityUnit: 'purchase',
        reorderPoint: 1.5, // 3000 impressions
        reorderPointUnit: 'purchase',
        assetAccountId: assetAcct.id,
        cogsAccountId: expAcct.id,
      },
    });
    assert.equal(tonerRes.status, 201);
    const tonerItemId = Number(tonerRes.json.item.id);

    await test('Step 1-3: Policy update, shortage detection, unit conversion + MOQ, & supplier scoring', async () => {
      // Configure item policy: 4d lead time, MOQ 10 Reams, safety 5d, target 21d, preferred supplier = vGoodId
      const pol = await admin.request('PATCH', `/api/procurement/replenishment/items/${paperItemId}/policy`, {
        body: {
          leadTimeDays: 4,
          preferredVendorId: vGoodId,
          safetyStockDays: 5,
          targetCoverDays: 21,
          minOrderQty: 10,
        },
      });
      assert.equal(pol.status, 200);

      // Seed 30-day consumption history (6000 sheets / 30d = 200 sheets/day) via a printing job & jmr
      const jobId = await db.withCompanyDb(companyId, async tx => {
        const custRes = await tx.query<{ id: number; company_name: string }>(
          `SELECT id, company_name FROM customers WHERE company_id=$1 LIMIT 1`,
          [companyId]
        );
        const custId = Number(custRes.rows[0].id);
        const jRes = await tx.query<{ id: number }>(
          `INSERT INTO printing_jobs (
             company_id, job_number, job_type, customer_id, customer_name,
             raw_paper_item_id, raw_toner_item_id, title, pages, copies,
             sheets_used, impressions_used, job_date, status
           )
           VALUES ($1, $2, 'general_print', $3, $4, $5, $6, 'Booklet Run', 10, 150, 1500, 1500, CURRENT_DATE, 'in_production') RETURNING id`,
          [companyId, `JOB-AUTO-${Date.now()}`, custId, custRes.rows[0].company_name, paperItemId, tonerItemId]
        );
        const jid = Number(jRes.rows[0].id);
        // Consumption bounds require actual+waste+returned <= issued; the
        // unissued balance (planned - issued = 1500) is the committed demand.
        await tx.query(
          `INSERT INTO job_material_requirements
             (company_id, printing_job_id, raw_material_item_id, material_role, planned_usage_qty, issued_usage_qty, actual_good_usage_qty, waste_usage_qty, returned_usage_qty)
           VALUES ($1, $2, $3, 'paper', 7500, 6000, 6000, 0, 0)`,
          [companyId, jid, paperItemId]
        );
        return jid;
      });
      assert.ok(jobId > 0);

      const planRes = await admin.request('GET', '/api/procurement/replenishment/plan?horizonDays=21');
      assert.equal(planRes.status, 200);
      const paperRec = planRes.json.plan.recommendations.find((r: any) => r.itemId === paperItemId);
      assert.ok(paperRec, 'Expected paper item in shortage recommendations');
      assert.equal(paperRec.shortageDetected, true);
      assert.equal(paperRec.urgency, 'critical');
      assert.ok(paperRec.dailyBurnRateUsage >= 200, 'Expected daily burn rate >= 200 sheets/day');
      assert.equal(paperRec.committedJobDemandUsage, 1500);
      assert.ok(paperRec.recommendedPurchaseQty >= 10, 'Expected MOQ & cover qty >= 10 Reams');
      assert.equal(paperRec.selectedVendor.vendorId, vGoodId, 'Preferred active supplier should rank #1 over on_hold vendor');
      // No order history: 72 (default perf) x 0.45 + 25 (item-preferred) + 5 (goods) + 4 = 66.4.
      assert.ok(paperRec.selectedVendor.compositeScore > 60, `Expected preferred vendor score > 60, got ${paperRec.selectedVendor.compositeScore}`);
      const holdCandidate = paperRec.candidateVendors.find((c: any) => c.vendorId === vHoldId);
      assert.ok(holdCandidate.compositeScore < paperRec.selectedVendor.compositeScore);
    });

    let reqRunId = 0;
    let draftPoRunId = 0;
    let reqModePoId = 0;

    await test('Step 4a & RBAC: Execute requisition-mode replenishment & enforce RBAC', async () => {
      const denied = await viewer.request('POST', '/api/procurement/replenishment/execute', {
        body: { outputMode: 'requisition' },
      });
      assert.equal(denied.status, 403);

      const execRes = await admin.request('POST', '/api/procurement/replenishment/execute', {
        body: {
          outputMode: 'requisition',
          items: [{ itemId: paperItemId, vendorId: vGoodId, purchaseQty: 12 }],
        },
      });
      assert.equal(execRes.status, 201);
      assert.equal(execRes.json.executed, true);
      assert.equal(execRes.json.requisitions.length, 1);
      assert.equal(execRes.json.requisitions[0].demandSource, 'auto_replenishment');
      assert.ok(execRes.json.approvalRequest?.id, 'Expected central approval_requests record');
      reqRunId = Number(execRes.json.run.id);

      // Deduplication check: running again for same item without forceDuplicate skips it cleanly
      const dupRes = await admin.request('POST', '/api/procurement/replenishment/execute', {
        body: {
          outputMode: 'requisition',
          items: [{ itemId: paperItemId, vendorId: vGoodId, purchaseQty: 12 }],
        },
      });
      assert.equal(dupRes.status, 200);
      assert.equal(dupRes.json.executed, false);
    });

    await test('Step 5: Maker-checker approval policy & auto-conversion of requisition to open PO', async () => {
      // Enable strict maker-checker for procurement_replenishment
      await db.withCompanyDb(companyId, async tx => {
        await tx.query(
          `INSERT INTO approval_policies (company_id, action_type, is_enabled, threshold_amount)
           VALUES ($1, 'procurement_replenishment', TRUE, 0.0000)
           ON CONFLICT (company_id, action_type) DO UPDATE SET is_enabled = TRUE, threshold_amount = 0.0000`,
          [companyId]
        );
      });

      // Same admin cannot self-approve when maker-checker is enabled
      const selfApprove = await admin.request('POST', `/api/procurement/replenishment/runs/${reqRunId}/approve`, {
        body: { convertToPo: true },
      });
      assert.equal(selfApprove.status, 409);
      assert.equal(selfApprove.json.code, 'SELF_APPROVAL_FORBIDDEN');

      // Second approver approves & automatically issues PO
      const approveRes = await secondAdmin.request('POST', `/api/procurement/replenishment/runs/${reqRunId}/approve`, {
        body: { convertToPo: true, note: 'Approved by second procurement manager' },
      });
      assert.equal(approveRes.status, 200);
      assert.equal(approveRes.json.run.status, 'ordered');
      assert.equal(approveRes.json.releasedPurchaseOrders.length, 1);
      reqModePoId = Number(approveRes.json.releasedPurchaseOrders[0].id);
      assert.equal(approveRes.json.items[0].stage, 'po_ordered');
      assert.equal(approveRes.json.items[0].poNumber, approveRes.json.releasedPurchaseOrders[0].poNumber);
    });

    await test('Step 4b & 5b: Execute draft_po mode, block pre-approval receipt, and reject / release draft PO', async () => {
      const execDraft = await admin.request('POST', '/api/procurement/replenishment/execute', {
        body: {
          outputMode: 'draft_po',
          items: [{ itemId: tonerItemId, vendorId: vGoodId, purchaseQty: 4 }],
        },
      });
      assert.equal(execDraft.status, 201);
      assert.equal(execDraft.json.purchaseOrders.length, 1);
      const draftPo = execDraft.json.purchaseOrders[0];
      assert.equal(draftPo.status, 'draft');
      draftPoRunId = Number(execDraft.json.run.id);

      // Guard: Cannot record physical goods receipt on an unapproved 'draft' PO
      const blockedGr = await admin.request('POST', '/api/goods-receipts', {
        body: {
          purchaseOrderId: draftPo.id,
          lines: [{ poLineId: draftPo.lines[0].id, receiveQty: 2 }],
        },
      });
      assert.equal(blockedGr.status, 409);
      assert.equal(blockedGr.json.code, 'PO_DRAFT_REQUIRES_APPROVAL');

      // Reject run cancels draft PO and marks replenishment item rejected
      const rejRes = await secondAdmin.request('POST', `/api/procurement/replenishment/runs/${draftPoRunId}/reject`, {
        body: { reason: 'Toner stocked in alternate press room' },
      });
      assert.equal(rejRes.status, 200);
      assert.equal(rejRes.json.run.status, 'rejected');

      // Run a fresh draft_po and release it cleanly via second approver
      const execDraft2 = await admin.request('POST', '/api/procurement/replenishment/execute', {
        body: {
          outputMode: 'draft_po',
          items: [{ itemId: tonerItemId, vendorId: vGoodId, purchaseQty: 4 }],
        },
      });
      assert.equal(execDraft2.status, 201);
      const run2Id = Number(execDraft2.json.run.id);
      const relRes = await secondAdmin.request('POST', `/api/procurement/replenishment/runs/${run2Id}/approve`, {
        body: { note: 'Release draft PO to supplier' },
      });
      assert.equal(relRes.status, 200);
      assert.equal(relRes.json.run.status, 'ordered');
      assert.equal(relRes.json.items[0].stage, 'po_ordered');
      assert.equal(relRes.json.items[0].poStatus, 'open');
    });

    await test('Step 6: Delivery tracking (partial & full physical goods receipt) updates inventory and closes run', async () => {
      // Load tracking for reqRunId to grab PO line id
      const trRes = await admin.request('GET', `/api/procurement/replenishment/tracking?runId=${reqRunId}`);
      assert.equal(trRes.status, 200);
      const trackItem = trRes.json.trackingItems[0];
      assert.equal(trackItem.orderedPurchaseQty, 12);

      // Partial delivery: receive 5 of 12 Reams (2500 Sheets)
      const gr1 = await admin.request('POST', '/api/goods-receipts', {
        body: {
          purchaseOrderId: reqModePoId,
          lines: [{ poLineId: trackItem.purchaseOrderLineId, receiveQty: 5 }],
        },
      });
      assert.equal(gr1.status, 201);
      assert.equal(gr1.json.poStatus, 'partially_received');

      const midTrack = await admin.request('GET', `/api/procurement/replenishment/tracking?runId=${reqRunId}`);
      assert.equal(midTrack.json.trackingItems[0].stage, 'partially_delivered');
      assert.equal(midTrack.json.trackingItems[0].receivedPurchaseQty, 5);
      assert.equal(midTrack.json.trackingItems[0].remainingPurchaseQty, 7);
      assert.equal(midTrack.json.trackingItems[0].receiptProgressPct, 42);

      // Final delivery: receive remaining 7 Reams (3500 Sheets)
      const gr2 = await admin.request('POST', '/api/goods-receipts', {
        body: {
          purchaseOrderId: reqModePoId,
          lines: [{ poLineId: trackItem.purchaseOrderLineId, receiveQty: 7 }],
        },
      });
      assert.equal(gr2.status, 201);
      assert.equal(gr2.json.poStatus, 'closed');

      const finalTrack = await admin.request('GET', `/api/procurement/replenishment/tracking?runId=${reqRunId}`);
      assert.equal(finalTrack.json.runs[0].status, 'delivered');
      assert.equal(finalTrack.json.trackingItems[0].stage, 'delivered');
      assert.equal(finalTrack.json.trackingItems[0].deliveryHealth, 'received');
      assert.equal(finalTrack.json.trackingItems[0].receivedPurchaseQty, 12);
      assert.equal(finalTrack.json.trackingItems[0].receiptProgressPct, 100);

      // Verify on-hand stock incremented by 12 Reams * 500 = 6000 Sheets (initial 250 + 6000 = 6250)
      const invRes = await admin.request('GET', `/api/inventory/${paperItemId}`);
      assert.equal(invRes.status, 200);
      assert.equal(Number(invRes.json.item.on_hand), 6250);
    });

    console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close();
    fs.rmSync(tmpAttachDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error('FATAL', err);
  process.exit(1);
});
