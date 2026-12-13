/**
 * True multi-process parallel concurrency test for FIFO lot costing.
 *
 * Spawns real separate OS Node processes that authenticate independently,
 * synchronize at an IPC barrier, and simultaneously issue stock against the
 * same eligible FIFO lots whose combined demand exceeds available inventory.
 *
 * Run with: node --import tsx tests/fifo/fifo-parallel-processes.test.ts
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createCookieClient, startTestServer } from '../helpers/testServer.ts';
import { parseDecimal4 } from '../../src/shared/decimal.ts';
import { parseDecimal6 } from '../../src/server/services/commercialHelpers.ts';

const THIS_FILE = fileURLToPath(import.meta.url);

async function runWorker() {
  const baseUrl = process.env.FIFO_TEST_BASE_URL!;
  const mode = process.env.FIFO_WORKER_MODE!;
  const workerId = process.env.FIFO_WORKER_ID!;
  const itemId = Number(process.env.FIFO_ITEM_ID);
  const customerId = Number(process.env.FIFO_CUSTOMER_ID);
  const qty = Number(process.env.FIFO_QTY);
  const poId = process.env.FIFO_PO_ID ? Number(process.env.FIFO_PO_ID) : 0;

  const client = createCookieClient(baseUrl);
  const login = await client.request('POST', '/api/auth/login', {
    body: { identifier: 'admin', password: 'PrintingAdmin#2026' },
  });
  if (login.status !== 200) {
    throw new Error(`Worker ${workerId} login failed: ${login.status} ${login.text}`);
  }

  await new Promise<void>(resolve => {
    process.once('message', msg => {
      if (msg === 'go') resolve();
    });
    process.send?.({ type: 'ready', workerId });
  });

  if (mode === 'pos_issue') {
    const res = await client.request('POST', '/api/pos/checkout', {
      body: {
        customerId,
        orderDate: '2026-12-06',
        tenderMode: 'cash',
        amountTendered: qty * 250,
        idempotencyKey: `parallel-pos-${workerId}-${Date.now()}`,
        lines: [
          {
            itemId,
            description: `Parallel issue ${workerId}`,
            quantity: qty,
            rate: 250,
            taxable: false,
          },
        ],
      },
    });
    process.send?.({ type: 'result', workerId, status: res.status, json: res.json, text: res.text });
  } else if (mode === 'goods_receipt') {
    const res = await client.request('POST', '/api/goods-receipts', {
      body: {
        purchaseOrderId: poId,
        receiptDate: '2026-12-06',
        idempotencyKey: `parallel-gr-${workerId}-${poId}`,
      },
    });
    process.send?.({ type: 'result', workerId, status: res.status, json: res.json, text: res.text });
  }
}

function spawnBarrierWorkers(
  specs: Array<Record<string, string | number>>
): Promise<Array<{ workerId: string; status: number; json: any; text: string }>> {
  return new Promise((resolve, reject) => {
    const children: ChildProcess[] = [];
    const results: Array<{ workerId: string; status: number; json: any; text: string }> = [];
    let readyCount = 0;

    for (const spec of specs) {
      const child = spawn(process.execPath, ['--import', 'tsx', THIS_FILE, '--worker'], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          ...Object.fromEntries(Object.entries(spec).map(([k, v]) => [k, String(v)])),
        },
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      children.push(child);

      let stderr = '';
      child.stderr?.on('data', d => {
        stderr += d.toString();
      });
      child.on('message', (msg: any) => {
        if (msg?.type === 'ready') {
          readyCount += 1;
          if (readyCount === specs.length) {
            for (const c of children) c.send('go');
          }
        } else if (msg?.type === 'result') {
          results.push(msg);
          if (results.length === specs.length) {
            resolve(results);
          }
        }
      });
      child.on('exit', code => {
        if (code !== 0 && results.length < specs.length) {
          reject(new Error(`Worker ${spec.FIFO_WORKER_ID} exited with ${code}: ${stderr}`));
        }
      });
    }
  });
}

async function main() {
  if (process.argv.includes('--worker')) {
    await runWorker();
    return;
  }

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

  const srv = await startTestServer({ seedDemo: true });
  const { db } = srv;
  const admin = createCookieClient(srv.baseUrl);
  const login = await admin.request('POST', '/api/auth/login', {
    body: { identifier: 'admin', password: 'PrintingAdmin#2026' },
  });
  assert.equal(login.status, 200, login.text);
  const companyId = Number(login.json.activeCompany.id);

  try {
    const suffix = Date.now().toString().slice(-6);
    const custId = await db.withCompanyDb(companyId, async (tx: any) =>
      Number((await tx.query(`SELECT id FROM customers WHERE company_id = $1 ORDER BY id LIMIT 1`, [companyId])).rows[0].id)
    );
    const vendRes = await admin.request('POST', '/api/vendors', {
      body: { name: `Parallel Vendor ${suffix}`, companyName: `Parallel Vendor ${suffix}`, terms: 'Net 30' },
    });
    assert.equal(vendRes.status, 201, vendRes.text);
    const vendorId = Number(vendRes.json.vendor.id);

    async function createStationeryItem(name: string) {
      const res = await admin.request('POST', '/api/inventory', {
        body: {
          sku: `PAR-${suffix}-${Math.floor(Math.random() * 100000)}`,
          name,
          itemType: 'stationery',
          unitCost: 0,
          avgCost: 0,
          salesPrice: 250,
          onHand: 0,
          purchaseUnit: 'Unit',
          usageUnit: 'Unit',
          conversionFactor: 1,
        },
      });
      assert.equal(res.status, 201, res.text);
      return Number(res.json.item.id);
    }

    async function receiveLayer(itemId: number, qty: number, rate: number) {
      const po = await admin.request('POST', '/api/purchase-orders', {
        body: {
          vendorId,
          poDate: '2026-12-01',
          lines: [{ itemId, description: `Layer ${qty}@${rate}`, quantity: qty, rate }],
        },
      });
      assert.equal(po.status, 201, po.text);
      const gr = await admin.request('POST', '/api/goods-receipts', {
        body: { purchaseOrderId: po.json.purchaseOrder.id, receiptDate: '2026-12-01' },
      });
      assert.equal(gr.status, 201, gr.text);
    }

    await test('Parallel OS processes: 6 simultaneous 3-unit issues against 10 units (4@100 + 6@200)', async () => {
      const itemId = await createStationeryItem('Parallel Contention Item');
      await receiveLayer(itemId, 4, 100);
      await receiveLayer(itemId, 6, 200);

      const glBefore = await db.withCompanyDb(companyId, async (tx: any) => {
        const r = await tx.query(
          `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::text AS bal
             FROM journal_lines jl
             JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
            WHERE jl.company_id = $1 AND a.code = '1200'`,
          [companyId]
        );
        return parseDecimal4(r.rows[0].bal);
      });

      const results = await spawnBarrierWorkers(
        Array.from({ length: 6 }, (_, i) => ({
          FIFO_TEST_BASE_URL: srv.baseUrl,
          FIFO_WORKER_MODE: 'pos_issue',
          FIFO_WORKER_ID: `W${i + 1}`,
          FIFO_ITEM_ID: itemId,
          FIFO_CUSTOMER_ID: custId,
          FIFO_QTY: 3,
        }))
      );

      const succeeded = results.filter(r => r.status === 201);
      const rejected = results.filter(r => r.status === 409);
      assert.equal(succeeded.length, 3, `expected exactly 3/6 to succeed, got ${JSON.stringify(results.map(r => r.status))}`);
      assert.equal(rejected.length, 3, 'excess simultaneous requests must fail cleanly with 409');

      const audit = await db.withCompanyDb(companyId, async (tx: any) => {
        const item = await tx.query(`SELECT on_hand::text FROM inventory_items WHERE company_id = $1 AND id = $2`, [companyId, itemId]);
        const lots = await tx.query(
          `SELECT id, lot_status, received_qty_base::text, remaining_qty_base::text, landed_unit_cost_base::text
             FROM inventory_lots WHERE company_id = $1 AND item_id = $2 ORDER BY receipt_seq ASC, id ASC`,
          [companyId, itemId]
        );
        const allocs = await tx.query(
          `SELECT id, lot_id, qty_base::text, extended_cost::text, source_id
             FROM inventory_lot_allocations WHERE company_id = $1 AND item_id = $2 ORDER BY id ASC`,
          [companyId, itemId]
        );
        const movs = await tx.query(
          `SELECT id, quantity_delta::text, source_id
             FROM inventory_movements WHERE company_id = $1 AND item_id = $2 AND movement_type = 'sale' ORDER BY id ASC`,
          [companyId, itemId]
        );
        const glAfter = await tx.query(
          `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::text AS bal
             FROM journal_lines jl
             JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
            WHERE jl.company_id = $1 AND a.code = '1200'`,
          [companyId]
        );
        const unbalanced = await tx.query(
          `SELECT transaction_id FROM journal_lines WHERE company_id = $1
            GROUP BY transaction_id HAVING SUM(debit - credit) <> 0`,
          [companyId]
        );
        return {
          onHand: parseDecimal6(item.rows[0].on_hand),
          lots: lots.rows,
          allocs: allocs.rows,
          movs: movs.rows,
          glAfter: parseDecimal4(glAfter.rows[0].bal),
          unbalancedCount: unbalanced.rows.length,
        };
      });

      assert.equal(audit.onHand, 1_000000n, 'remaining on_hand must be exactly 1 unit');
      assert.equal(audit.lots.length, 2);
      assert.equal(audit.lots[0].lot_status, 'closed', 'oldest lot fully consumed');
      assert.equal(parseDecimal6(audit.lots[0].remaining_qty_base), 0n);
      assert.equal(audit.lots[1].lot_status, 'open');
      assert.equal(parseDecimal6(audit.lots[1].remaining_qty_base), 1_000000n, 'second lot has 1 unit left');

      const totalAllocQty = audit.allocs.reduce((s: bigint, a: any) => s + parseDecimal6(a.qty_base), 0n);
      const totalAllocCost = audit.allocs.reduce((s: bigint, a: any) => s + parseDecimal4(a.extended_cost), 0n);
      assert.equal(totalAllocQty, -9_000000n, 'no duplicate or partial allocations persisted');
      assert.equal(totalAllocCost, -1400_0000n, 'FIFO COGS = 4*100 + 5*200 = 1400');

      const distinctSaleSources = new Set(audit.movs.map((m: any) => Number(m.source_id)));
      assert.equal(audit.movs.length, 3, 'no duplicate inventory movements');
      assert.equal(distinctSaleSources.size, 3);
      assert.equal(glBefore - audit.glAfter, 1400_0000n, 'GL 1200 decreased by exact FIFO cost 1400');
      assert.equal(audit.unbalancedCount, 0, 'all journals remain balanced');

      // Independent subsequent OS process consumes the exact remaining 1 unit @ 200.
      const finalIssue = await spawnBarrierWorkers([
        {
          FIFO_TEST_BASE_URL: srv.baseUrl,
          FIFO_WORKER_MODE: 'pos_issue',
          FIFO_WORKER_ID: 'W-FINAL',
          FIFO_ITEM_ID: itemId,
          FIFO_CUSTOMER_ID: custId,
          FIFO_QTY: 1,
        },
      ]);
      assert.equal(finalIssue[0].status, 201, finalIssue[0].text);
      const finalState = await db.withCompanyDb(companyId, async (tx: any) => {
        const inv = await tx.query(`SELECT on_hand::text FROM inventory_items WHERE company_id = $1 AND id = $2`, [companyId, itemId]);
        const lots = await tx.query(`SELECT remaining_qty_base::text, lot_status FROM inventory_lots WHERE company_id = $1 AND item_id = $2`, [companyId, itemId]);
        return { onHand: parseDecimal6(inv.rows[0].on_hand), lots: lots.rows };
      });
      assert.equal(finalState.onHand, 0n);
      assert.ok(finalState.lots.every((l: any) => parseDecimal6(l.remaining_qty_base) === 0n && l.lot_status === 'closed'));
    });

    await test('Parallel OS processes: failed oversized multi-lot issues roll back all partial allocations', async () => {
      const itemId = await createStationeryItem('Multi-Lot Rollback Item');
      await receiveLayer(itemId, 2, 50);
      await receiveLayer(itemId, 2, 75);

      const results = await spawnBarrierWorkers([
        {
          FIFO_TEST_BASE_URL: srv.baseUrl,
          FIFO_WORKER_MODE: 'pos_issue',
          FIFO_WORKER_ID: 'FAIL-1',
          FIFO_ITEM_ID: itemId,
          FIFO_CUSTOMER_ID: custId,
          FIFO_QTY: 5,
        },
        {
          FIFO_TEST_BASE_URL: srv.baseUrl,
          FIFO_WORKER_MODE: 'pos_issue',
          FIFO_WORKER_ID: 'FAIL-2',
          FIFO_ITEM_ID: itemId,
          FIFO_CUSTOMER_ID: custId,
          FIFO_QTY: 5,
        },
      ]);
      assert.ok(results.every(r => r.status === 409), 'both oversized requests must fail');

      const state = await db.withCompanyDb(companyId, async (tx: any) => {
        const lots = await tx.query(
          `SELECT remaining_qty_base::text FROM inventory_lots WHERE company_id = $1 AND item_id = $2 ORDER BY id`,
          [companyId, itemId]
        );
        const allocs = await tx.query(
          `SELECT id FROM inventory_lot_allocations WHERE company_id = $1 AND item_id = $2`,
          [companyId, itemId]
        );
        const movs = await tx.query(
          `SELECT id FROM inventory_movements WHERE company_id = $1 AND item_id = $2 AND movement_type = 'sale'`,
          [companyId, itemId]
        );
        return {
          remaining: lots.rows.map((r: any) => Number(r.remaining_qty_base)),
          allocCount: allocs.rows.length,
          movCount: movs.rows.length,
        };
      });
      assert.deepEqual(state.remaining, [2, 2], 'neither lot was partially mutated');
      assert.equal(state.allocCount, 0, 'failed multi-lot transaction persisted zero partial allocations');
      assert.equal(state.movCount, 0);
    });

    await test('Parallel OS processes: concurrent goods receipts receive unique monotonic receipt_seq values', async () => {
      const itemId = await createStationeryItem('Parallel Receipt Seq Item');
      const poIds: number[] = [];
      for (let i = 0; i < 4; i++) {
        const po = await admin.request('POST', '/api/purchase-orders', {
          body: {
            vendorId,
            poDate: '2026-12-06',
            lines: [{ itemId, description: `Batch ${i}`, quantity: 2, rate: 100 + i * 10 }],
          },
        });
        assert.equal(po.status, 201);
        poIds.push(Number(po.json.purchaseOrder.id));
      }

      const grResults = await spawnBarrierWorkers(
        poIds.map((poId, idx) => ({
          FIFO_TEST_BASE_URL: srv.baseUrl,
          FIFO_WORKER_MODE: 'goods_receipt',
          FIFO_WORKER_ID: `GR-${idx + 1}`,
          FIFO_ITEM_ID: itemId,
          FIFO_CUSTOMER_ID: custId,
          FIFO_QTY: 2,
          FIFO_PO_ID: poId,
        }))
      );
      assert.ok(grResults.every(r => r.status === 201), 'all 4 parallel receipts succeeded');

      const seqs = await db.withCompanyDb(companyId, async (tx: any) => {
        const r = await tx.query(
          `SELECT receipt_seq::text FROM inventory_lots WHERE company_id = $1 AND item_id = $2 ORDER BY receipt_seq ASC`,
          [companyId, itemId]
        );
        return r.rows.map((x: any) => Number(x.receipt_seq));
      });
      assert.equal(seqs.length, 4);
      assert.equal(new Set(seqs).size, 4, 'every concurrent receipt has a unique receipt_seq');
      for (let i = 1; i < seqs.length; i++) {
        assert.ok(seqs[i] > seqs[i - 1], 'receipt_seq strictly increases');
      }
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('Parallel FIFO test failure:', err);
  process.exitCode = 1;
});
