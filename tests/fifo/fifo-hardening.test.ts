/**
 * FIFO hardening evidence: receipt/bill separation, customer returns and
 * parallel allocation safety.
 *
 * Run with: node --import tsx tests/fifo/fifo-hardening.test.ts
 */
import assert from 'node:assert/strict';
import { createCookieClient, startTestServer } from '../helpers/testServer.ts';
import {
  allocateFifoForIssue,
  applyLandedCostAdjustment,
  createLotOnReceipt,
  getFifoSubledgerValuation,
  getItemFifoLotsAndLedger,
} from '../../src/server/services/fifoLotService.ts';
import { createPosRefund } from '../../src/server/services/posService.ts';
import { createCreditMemo, createInvoiceOrSalesReceipt, voidCreditMemo } from '../../src/server/services/salesService.ts';
import { formatDecimal6, parseDecimal6 } from '../../src/server/services/commercialHelpers.ts';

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

async function main() {
  const srv = await startTestServer({ seedDemo: true });
  const { db } = srv;
  const client = createCookieClient(srv.baseUrl);
  const login = await client.request('POST', '/api/auth/login', {
    body: { identifier: 'admin', password: 'PrintingAdmin#2026' },
  });
  assert.equal(login.status, 200, login.text);

  const companyId = await db.withSystemDb(async (tx: any) =>
    Number((await tx.query(`SELECT id FROM companies ORDER BY id ASC LIMIT 1`)).rows[0].id)
  );
  const adminId = await db.withSystemDb(async (tx: any) =>
    Number((await tx.query(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`)).rows[0].id)
  );
  const actor = { userId: adminId, username: 'admin', role: 'Administrator' as const };
  const suffix = Date.now().toString().slice(-6);
  let seq = 0;

  async function createItem(name: string): Promise<number> {
    seq += 1;
    const res = await client.request('POST', '/api/inventory', {
      body: {
        sku: `FIFO-H-${suffix}-${seq}`,
        name,
        itemType: 'raw_material',
        unitCost: 0,
        avgCost: 0,
        onHand: 0,
        purchaseUnit: 'Unit',
        usageUnit: 'Unit',
        conversionFactor: 1,
      },
    });
    assert.equal(res.status, 201, res.text);
    return Number(res.json.item.id);
  }

  try {

    await test('Receipt lifecycle: PO and supplier bill never create lots; only goods receipt does', async () => {
      const itemId = await createItem('Lifecycle Material');
      const vRes = await client.request('POST', '/api/vendors', {
        body: { name: `Lifecycle Vendor ${suffix}`, companyName: `Lifecycle Vendor ${suffix}`, terms: 'Net 30' },
      });
      assert.equal(vRes.status, 201, vRes.text);
      const vendorId = Number(vRes.json.vendor.id);

      const poRes = await client.request('POST', '/api/purchase-orders', {
        body: {
          vendorId,
          poDate: '2026-12-01',
          lines: [{ itemId, description: 'Lifecycle stock', quantity: 10, rate: 100 }],
        },
      });
      assert.equal(poRes.status, 201, poRes.text);
      const poId = Number(poRes.json.purchaseOrder.id);
      const poLineId = Number(poRes.json.purchaseOrder.lines[0].id);

      let lots = await client.request('GET', `/api/inventory/${itemId}/lots`);
      assert.equal(lots.status, 200, lots.text);
      assert.equal(lots.json.lots.length, 0, 'PO approval/creation must not create inventory lots');

      // Pre-billed PO: a supplier bill without physical receipt must not create stock.
      const bill = await client.request('POST', `/api/purchase-orders/${poId}/bill`, {
        headers: { 'Idempotency-Key': `bill-${suffix}` },
        body: { billNumber: `BILL-LC-${suffix}`, billDate: '2026-12-02' },
      });
      assert.equal(bill.status, 201, bill.text);
      assert.equal(bill.json.bill.awaitingReceipt, true);
      lots = await client.request('GET', `/api/inventory/${itemId}/lots`);
      assert.equal(lots.json.lots.length, 0, 'unreceived supplier bill must not create inventory');

      // Partial receipt of only the physically received quantity.
      const gr1 = await client.request('POST', '/api/goods-receipts', {
        headers: { 'Idempotency-Key': `gr-partial-${suffix}` },
        body: {
          purchaseOrderId: poId,
          receiptDate: '2026-12-03',
          lines: [{ poLineId, receiveQty: 4, unitCost: 100 }],
        },
      });
      assert.equal(gr1.status, 201, gr1.text);
      lots = await client.request('GET', `/api/inventory/${itemId}/lots`);
      assert.equal(lots.json.lots.length, 1);
      assert.equal(Number(lots.json.lots[0].receivedQtyBase), 4, 'only the 4 received units form a lot');
      assert.equal(Number(lots.json.valuationTotal), 400);

      const movCount = await db.withCompanyDb(companyId, async (tx: any) => {
        const r = await tx.query(
          `SELECT COUNT(*)::int AS n FROM inventory_movements WHERE company_id = $1 AND item_id = $2 AND movement_type = 'purchase'`,
          [companyId, itemId]
        );
        return Number(r.rows[0].n);
      });
      assert.equal(movCount, 1, 'exactly one purchase movement for one receipt');

      // Idempotent GR replay must not duplicate lots or movements.
      const replay = await client.request('POST', '/api/goods-receipts', {
        headers: { 'Idempotency-Key': `gr-partial-${suffix}` },
        body: {
          purchaseOrderId: poId,
          receiptDate: '2026-12-03',
          lines: [{ poLineId, receiveQty: 4, unitCost: 100 }],
        },
      });
      assert.equal(replay.status, 200, replay.text);
      assert.equal(replay.json.idempotentReplay, true);
      lots = await client.request('GET', `/api/inventory/${itemId}/lots`);
      assert.equal(lots.json.lots.length, 1, 'replayed GR must not create a duplicate lot');
      const movCount2 = await db.withCompanyDb(companyId, async (tx: any) => {
        const r = await tx.query(
          `SELECT COUNT(*)::int AS n FROM inventory_movements WHERE company_id = $1 AND item_id = $2 AND movement_type = 'purchase'`,
          [companyId, itemId]
        );
        return Number(r.rows[0].n);
      });
      assert.equal(movCount2, 1, 'replayed GR must not post a duplicate movement');

      // Second partial receipt at a different actual price keeps its own layer.
      const gr2 = await client.request('POST', '/api/goods-receipts', {
        body: {
          purchaseOrderId: poId,
          receiptDate: '2026-12-04',
          lines: [{ poLineId, receiveQty: 6, unitCost: 120 }],
        },
      });
      assert.equal(gr2.status, 201, gr2.text);
      lots = await client.request('GET', `/api/inventory/${itemId}/lots`);
      assert.equal(lots.json.lots.length, 2, 'each partial receipt is its own cost layer');
      assert.equal(Number(lots.json.valuationTotal), 1120, '4*100 + 6*120');
      assert.deepEqual(
        lots.json.lots.map((l: any) => Number(l.effectiveUnitCostBase)).sort((a: number, b: number) => a - b),
        [100, 120],
        'actual receipt prices are preserved per layer'
      );

      // Replaying the supplier bill does not add inventory or duplicate postings.
      const billReplay = await client.request('POST', `/api/purchase-orders/${poId}/bill`, {
        headers: { 'Idempotency-Key': `bill-${suffix}` },
        body: { billNumber: `BILL-LC-${suffix}`, billDate: '2026-12-02' },
      });
      assert.equal(billReplay.status, 200, billReplay.text);
      assert.equal(billReplay.json.idempotentReplay, true);
      lots = await client.request('GET', `/api/inventory/${itemId}/lots`);
      assert.equal(lots.json.lots.length, 2, 'bill replay must not create lots');
    });

    await test('Return workflows: credit memo restocks original lot cost; scrap never restocks; POS partial refund is lot-aware', async () => {
      const customerId = await db.withCompanyDb(companyId, async (tx: any) =>
        Number((await tx.query(`SELECT id FROM customers WHERE company_id = $1 ORDER BY id LIMIT 1`, [companyId])).rows[0].id)
      );
      const itemId = await createItem('Returnable Material');

      // Two original cost layers: 2 @ 100 then 2 @ 120.
      const lotIds = await db.withCompanyDb(companyId, async (tx: any) => {
        const a = await createLotOnReceipt(tx, companyId, actor, {
          itemId, quantityBase: '2', unitCostBase: '100',
          sourceType: 'test_receipt', sourceId: itemId, receiptAt: '2026-12-01T08:00:00Z',
        });
        const b = await createLotOnReceipt(tx, companyId, actor, {
          itemId, quantityBase: '2', unitCostBase: '120',
          sourceType: 'test_receipt', sourceId: itemId, receiptAt: '2026-12-02T08:00:00Z',
        });
        await tx.query(`UPDATE inventory_items SET on_hand = 4 WHERE company_id = $1 AND id = $2`, [companyId, itemId]);
        return [Number(a!.id), Number(b!.id)];
      });

      // Original sale: issue 3 units FIFO (2 @ 100 + 1 @ 120 = 320 COGS).
      const invoiceId = await db.withCompanyDb(companyId, async (tx: any) => {
        const inv = await tx.query(
          `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, subtotal, total, total_cost, balance_due)
           VALUES ($1, $2, $3, '2026-12-03', '2026-12-31', 600, 600, 320, 600) RETURNING id`,
          [companyId, `FIFO-INV-${suffix}`, customerId]
        );
        const id = Number(inv.rows[0].id);
        const issue = await allocateFifoForIssue(tx, companyId, actor, {
          itemId, quantityBase: '3', sourceType: 'invoice', sourceId: id,
        });
        assert.equal(Number(issue.totalCost), 320, 'original sale COGS is FIFO-based');
        await tx.query(
          `INSERT INTO inventory_movements (company_id, item_id, movement_type, quantity_delta, unit_cost, balance_qty, balance_avg_cost, source_type, source_id)
           VALUES ($1, $2, 'sale', -3, 106.666667, 1, 120, 'invoice', $3)`,
          [companyId, itemId, id]
        );
        await tx.query(`UPDATE inventory_items SET on_hand = 1 WHERE company_id = $1 AND id = $2`, [companyId, itemId]);
        return id;
      });

      // Credit memo: restock 1 unit to the original first lot, at original cost 100.
      const cm = await db.withCompanyDb(companyId, (tx: any) =>
        createCreditMemo(tx, companyId, actor, {
          customerId,
          creditDate: '2026-12-04',
          lines: [{ itemId, description: 'Returned material credit', quantity: 1, rate: 150 }],
          returns: [{ itemId, quantity: 1, originalInvoiceId: invoiceId, disposition: 'restock', conditionNotes: 'Sealed, saleable' }],
        })
      );
      assert.ok(cm.creditMemo.id);

      const afterRestock = await db.withCompanyDb(companyId, async (tx: any) => {
        const lots = await tx.query(
          `SELECT id, remaining_qty_base::text, received_qty_base::text FROM inventory_lots WHERE company_id = $1 AND id = ANY($2::bigint[]) ORDER BY id`,
          [companyId, lotIds]
        );
        const item = await tx.query(`SELECT on_hand::text FROM inventory_items WHERE company_id = $1 AND id = $2`, [companyId, itemId]);
        const disp = await tx.query(
          `SELECT disposition, lot_id, unit_cost_base::text, total_value::text FROM customer_return_dispositions WHERE company_id = $1 AND source_type = 'credit_memo' AND source_id = $2`,
          [companyId, cm.creditMemo.id]
        );
        const je = await tx.query(
          `SELECT COALESCE(SUM(debit - credit), 0)::text AS bal FROM journal_lines WHERE company_id = $1 AND transaction_id = (SELECT journal_txn_id FROM credit_memos WHERE company_id = $1 AND id = $2)`,
          [companyId, cm.creditMemo.id]
        );
        return { lots: lots.rows, onHand: Number(item.rows[0].on_hand), disp: disp.rows, jeBal: Number(je.rows[0].bal) };
      });
      assert.equal(afterRestock.onHand, 2, 'restocked quantity returns to inventory exactly once');
      assert.equal(afterRestock.disp.length, 1);
      assert.equal(afterRestock.disp[0].disposition, 'restock');
      // The most recent original allocation is reversed first (LIFO reversal of
      // FIFO issues), so the return lands on the lot that supplied the last unit.
      assert.equal(Number(afterRestock.disp[0].lot_id), lotIds[1], 'returned to an originating FIFO lot');
      assert.equal(Number(afterRestock.disp[0].unit_cost_base), 120, 'original lot cost, not today replacement cost');
      assert.equal(Number(afterRestock.disp[0].total_value), 120);
      assert.equal(afterRestock.jeBal, 0, 'credit memo journal balances including inventory/COGS return');
      const returnedLot = afterRestock.lots.find((l: any) => Number(l.id) === lotIds[1]);
      assert.equal(Number(returnedLot.remaining_qty_base), 2, 'the originating lot is restored to its received quantity');

      // Scrap disposition: recorded, but never restocked.
      const cmScrap = await db.withCompanyDb(companyId, (tx: any) =>
        createCreditMemo(tx, companyId, actor, {
          customerId,
          creditDate: '2026-12-04',
          lines: [{ itemId, description: 'Damaged return credit', quantity: 1, rate: 150 }],
          returns: [{ itemId, quantity: 1, originalInvoiceId: invoiceId, disposition: 'scrap', conditionNotes: 'Water damaged' }],
        })
      );
      const afterScrap = await db.withCompanyDb(companyId, async (tx: any) => {
        const item = await tx.query(`SELECT on_hand::text FROM inventory_items WHERE company_id = $1 AND id = $2`, [companyId, itemId]);
        const disp = await tx.query(
          `SELECT disposition FROM customer_return_dispositions WHERE company_id = $1 AND source_type = 'credit_memo' AND source_id = $2`,
          [companyId, cmScrap.creditMemo.id]
        );
        return { onHand: Number(item.rows[0].on_hand), disp: disp.rows };
      });
      assert.equal(afterScrap.onHand, 2, 'scrap must not add stock');
      assert.equal(afterScrap.disp.length, 1);
      assert.equal(afterScrap.disp[0].disposition, 'scrap');

      // POS partial refund: restock exactly one of two sold units, at original cost.
      const posInvoiceId = await db.withCompanyDb(companyId, async (tx: any) => {
        const inv = await tx.query(
          `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, subtotal, total, total_cost, balance_due)
           VALUES ($1, $2, $3, '2026-12-05', '2026-12-31', 300, 300, 220, 300) RETURNING id`,
          [companyId, `FIFO-POS-${suffix}`, customerId]
        );
        const id = Number(inv.rows[0].id);
        const issue = await allocateFifoForIssue(tx, companyId, actor, {
          itemId, quantityBase: '2', sourceType: 'invoice', sourceId: id,
        });
        assert.equal(Number(issue.totalCost), 240, 'POS original cost is FIFO-based');
        await tx.query(
          `INSERT INTO inventory_movements (company_id, item_id, movement_type, quantity_delta, unit_cost, balance_qty, balance_avg_cost, source_type, source_id)
           VALUES ($1, $2, 'sale', -2, 120, 0, 120, 'invoice', $3)`,
          [companyId, itemId, id]
        );
        await tx.query(`UPDATE inventory_items SET on_hand = 0 WHERE company_id = $1 AND id = $2`, [companyId, itemId]);
        const po = await tx.query(
          `INSERT INTO pos_orders (company_id, receipt_number, invoice_id, customer_id, order_date, gross_subtotal, net_subtotal, total, amount_tendered)
           VALUES ($1, $2, $3, $4, '2026-12-05', 300, 300, 300, 300) RETURNING id`,
          [companyId, `POS-${suffix}`, id, customerId]
        );
        return { invoiceId: id, posOrderId: Number(po.rows[0].id) };
      });

      const refund = await db.withCompanyDb(companyId, (tx: any) =>
        createPosRefund(tx, companyId, actor, {
          posOrderId: posInvoiceId.posOrderId,
          amount: 150,
          reason: 'One unit returned',
          restock: true,
          restockLines: [{ itemId, quantity: 1, conditionNotes: 'Unopened' }],
        })
      );
      assert.equal(refund.restocked, true);
      const afterPos = await db.withCompanyDb(companyId, async (tx: any) => {
        const item = await tx.query(`SELECT on_hand::text FROM inventory_items WHERE company_id = $1 AND id = $2`, [companyId, itemId]);
        const disp = await tx.query(
          `SELECT disposition, unit_cost_base::text, lot_id FROM customer_return_dispositions WHERE company_id = $1 AND source_type = 'pos_refund_restock' AND source_id = $2`,
          [companyId, refund.id]
        );
        return { onHand: Number(item.rows[0].on_hand), disp: disp.rows };
      });
      assert.equal(afterPos.onHand, 1, 'partial POS refund restocked exactly one unit');
      assert.equal(afterPos.disp.length, 1);
      assert.equal(afterPos.disp[0].disposition, 'restock');
      assert.equal(Number(afterPos.disp[0].unit_cost_base), 120, 'used the original issue cost');

      // Over-return is blocked: one of the two sold units remains unreturned, so
      // a second restock of 1 is allowed but 2 is not.
      await assert.rejects(
        db.withCompanyDb(companyId, (tx: any) =>
          createPosRefund(tx, companyId, actor, {
            posOrderId: posInvoiceId.posOrderId,
            amount: 150,
            reason: 'Over-return attempt',
            restock: true,
            restockLines: [{ itemId, quantity: 2 }],
          })
        ),
        /net sold|exceeds/i
      );

      const refund2 = await db.withCompanyDb(companyId, (tx: any) =>
        createPosRefund(tx, companyId, actor, {
          posOrderId: posInvoiceId.posOrderId,
          amount: 150,
          reason: 'Second unit returned',
          restock: true,
          restockLines: [{ itemId, quantity: 1 }],
        })
      );
      assert.equal(refund2.restocked, true);
      const finalOnHand = await db.withCompanyDb(companyId, async (tx: any) =>
        Number((await tx.query(`SELECT on_hand::text FROM inventory_items WHERE company_id = $1 AND id = $2`, [companyId, itemId])).rows[0].on_hand)
      );
      assert.equal(finalOnHand, 2, 'both sold units are restored exactly once');
    });

    await test('Parallel transactions: no lot over-consumption, no partial allocations, no duplicate movements', async () => {
      const itemId = await createItem('Parallel Material');
      await db.withCompanyDb(companyId, async (tx: any) => {
        await createLotOnReceipt(tx, companyId, actor, {
          itemId, quantityBase: '5', unitCostBase: '50',
          sourceType: 'test_receipt', sourceId: itemId,
        });
        await tx.query(`UPDATE inventory_items SET on_hand = 5 WHERE company_id = $1 AND id = $2`, [companyId, itemId]);
      });

      const attempt = (sourceId: number) =>
        db.withCompanyDb(companyId, async (tx: any) => {
          const result = await allocateFifoForIssue(tx, companyId, actor, {
            itemId, quantityBase: '4', sourceType: 'parallel_issue', sourceId,
          });
          const item = await tx.query(`SELECT on_hand::text FROM inventory_items WHERE company_id = $1 AND id = $2 FOR UPDATE`, [companyId, itemId]);
          const next = parseDecimal6(item.rows[0].on_hand) - 4_000_000n;
          if (next < 0n) throw new Error('NEGATIVE_STOCK_GUARD');
          await tx.query(`UPDATE inventory_items SET on_hand = $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`, [companyId, itemId, formatDecimal6(next)]);
          await tx.query(
            `INSERT INTO inventory_movements (company_id, item_id, movement_type, quantity_delta, unit_cost, balance_qty, balance_avg_cost, source_type, source_id)
             VALUES ($1, $2, 'adjustment', -4, 50, $3, 50, 'parallel_issue', $4)`,
            [companyId, itemId, formatDecimal6(next), sourceId]
          );
          return result;
        });

      const results = await Promise.allSettled([attempt(9001), attempt(9002)]);
      const ok = results.filter(r => r.status === 'fulfilled');
      const rejected = results.filter(r => r.status === 'rejected');
      assert.equal(ok.length, 1, 'exactly one of two 4-unit issues against 5 units may succeed');
      assert.equal(rejected.length, 1);

      const state = await db.withCompanyDb(companyId, async (tx: any) => {
        const lots = await tx.query(`SELECT remaining_qty_base::text FROM inventory_lots WHERE company_id = $1 AND item_id = $2 AND remaining_qty_base > 0`, [companyId, itemId]);
        const allocs = await tx.query(`SELECT qty_base::text FROM inventory_lot_allocations WHERE company_id = $1 AND item_id = $2 AND source_type = 'parallel_issue'`, [companyId, itemId]);
        const movs = await tx.query(`SELECT id FROM inventory_movements WHERE company_id = $1 AND item_id = $2 AND source_type = 'parallel_issue'`, [companyId, itemId]);
        const item = await tx.query(`SELECT on_hand::text FROM inventory_items WHERE company_id = $1 AND id = $2`, [companyId, itemId]);
        return {
          remaining: lots.rows.reduce((s: bigint, r: any) => s + parseDecimal6(r.remaining_qty_base), 0n),
          allocs: allocs.rows.map((r: any) => parseDecimal6(r.qty_base)),
          movCount: movs.rows.length,
          onHand: parseDecimal6(item.rows[0].on_hand),
        };
      });
      assert.equal(state.remaining, 1_000_000n, 'failed transaction rolled back: exactly 1 unit remains');
      assert.equal(state.onHand, 1_000_000n);
      assert.equal(state.allocs.length, 1, 'only one allocation row persisted');
      assert.equal(state.allocs[0], -4_000_000n);
      assert.equal(state.movCount, 1, 'only one movement posted');

      // A failed oversized issue must leave no partial allocation behind.
      const before = state.allocs.length;
      await assert.rejects(
        db.withCompanyDb(companyId, (tx: any) =>
          allocateFifoForIssue(tx, companyId, actor, {
            itemId, quantityBase: '2', sourceType: 'parallel_issue', sourceId: 9003,
          })
        ),
        /insufficient/i
      );
      const after = await db.withCompanyDb(companyId, async (tx: any) =>
        Number((await tx.query(`SELECT COUNT(*)::int AS n FROM inventory_lot_allocations WHERE company_id = $1 AND item_id = $2 AND source_type = 'parallel_issue'`, [companyId, itemId])).rows[0].n)
      );
      assert.equal(after, before, 'failed allocation left no partial row');

      // The independent successful issue can consume the correct remaining layer.
      const last = await db.withCompanyDb(companyId, (tx: any) =>
        allocateFifoForIssue(tx, companyId, actor, {
          itemId, quantityBase: '1', sourceType: 'parallel_issue', sourceId: 9004,
        })
      );
      assert.equal(Number(last.totalCost), 50);
    });

    await test('Unreceived direct supplier bill cannot create inventory; PO price variance & landed cost split GL cleanly', async () => {
      const itemId = await createItem('Direct Bill Blocked Material');
      const vRes = await client.request('POST', '/api/vendors', {
        body: { name: `Variance Vendor ${suffix}`, companyName: `Variance Vendor ${suffix}`, terms: 'Net 30' },
      });
      assert.equal(vRes.status, 201, vRes.text);
      const vendorId = Number(vRes.json.vendor.id);

      // Direct supplier bill for stock-managed item without a Goods Receipt is blocked.
      const directBill = await client.request('POST', '/api/bills', {
        body: {
          vendorId,
          billNumber: `BILL-UNREC-${suffix}`,
          billDate: '2026-12-01',
          lines: [{ itemId, description: 'Silent stock attempt', quantity: 5, unitCost: 100 }],
        },
      });
      assert.equal(directBill.status, 409, directBill.text);
      assert.equal(directBill.json.code, 'GOODS_RECEIPT_REQUIRED');

      const lotsCheck = await client.request('GET', `/api/inventory/${itemId}/lots`);
      assert.equal(lotsCheck.json.lots.length, 0, 'unreceived bill created zero lots');

      // PO (10 @ 100) -> GR (10 @ 100) -> Bill at different price (10 @ 115)
      const poRes = await client.request('POST', '/api/purchase-orders', {
        body: {
          vendorId,
          poDate: '2026-12-01',
          lines: [{ itemId, description: 'Price variance stock', quantity: 10, rate: 100 }],
        },
      });
      assert.equal(poRes.status, 201, poRes.text);
      const poId = Number(poRes.json.purchaseOrder.id);

      const grRes = await client.request('POST', '/api/goods-receipts', {
        body: { purchaseOrderId: poId, receiptDate: '2026-12-02' },
      });
      assert.equal(grRes.status, 201, grRes.text);
      const lotsAfterGr = await client.request('GET', `/api/inventory/${itemId}/lots`);
      assert.equal(lotsAfterGr.json.lots.length, 1);
      assert.ok(lotsAfterGr.json.lots[0].goodsReceiptId, 'lot references authorized goodsReceiptId');
      const lotId = Number(lotsAfterGr.json.lots[0].id);

      const billDiff = await client.request('POST', `/api/purchase-orders/${poId}/bill`, {
        body: {
          billNumber: `BILL-VAR-${suffix}`,
          billDate: '2026-12-03',
          billLines: [{ poLineId: Number(poRes.json.purchaseOrder.lines[0].id), billQty: 10, unitCost: 115 }],
        },
      });
      assert.equal(billDiff.status, 201, billDiff.text);
      // Lot was NOT duplicated by billing.
      const lotsAfterBill = await client.request('GET', `/api/inventory/${itemId}/lots`);
      assert.equal(lotsAfterBill.json.lots.length, 1);
      assert.equal(Number(lotsAfterBill.json.valuationTotal), 1000, 'bill posting does not silently rewrite receipt lot');

      // Verify GRNI 2055 cleared to 0 and price variance routed to 5120 + bill held.
      const billCheck = await db.withCompanyDb(companyId, async (tx: any) => {
        const b = await tx.query(`SELECT match_status, payment_hold FROM bills WHERE company_id = $1 AND id = $2`, [companyId, billDiff.json.bill.id]);
        const ppv = await tx.query(
          `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::text AS bal
             FROM journal_lines jl
             JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
            WHERE jl.company_id = $1 AND jl.transaction_id = $2 AND a.code = '5120'`,
          [companyId, billDiff.json.bill.journalTxnId]
        );
        const grni = await tx.query(
          `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::text AS bal
             FROM journal_lines jl
             JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
            WHERE jl.company_id = $1 AND jl.transaction_id = $2 AND a.code = '2055'`,
          [companyId, billDiff.json.bill.journalTxnId]
        );
        return { bill: b.rows[0], ppv: Number(ppv.rows[0].bal), grni: Number(grni.rows[0].bal) };
      });
      assert.equal(billCheck.bill.match_status, 'variance_held');
      assert.equal(billCheck.bill.payment_hold, true);
      assert.equal(billCheck.ppv, 150, 'price difference routed to 5120 Purchase Price Variance');
      assert.equal(billCheck.grni, 1000, 'GRNI 2055 cleared by exact GRN accrued amount');

      // Consume 4 of the 10 units, then apply controlled landed-cost adjustment of +100:
      // 60 goes to remaining inventory (1200) and 40 goes to COGS (5000).
      await db.withCompanyDb(companyId, async (tx: any) => {
        await allocateFifoForIssue(tx, companyId, actor, {
          itemId, quantityBase: '4', sourceType: 'test_consume', sourceId: itemId,
        });
        await tx.query(`UPDATE inventory_items SET on_hand = 6 WHERE company_id = $1 AND id = $2`, [companyId, itemId]);
        const accts = await tx.query(`SELECT id, code FROM accounts WHERE company_id = $1 AND code IN ('1200','5000','2000')`, [companyId]);
        const byCode = new Map<string, number>(accts.rows.map((r: any) => [String(r.code), Number(r.id)]));
        const adj: any = await applyLandedCostAdjustment(tx, companyId, actor, {
          lotId,
          adjustmentType: 'freight',
          totalAdjustmentAmount: '100',
          reason: 'Late freight bill',
          offsetAccountId: byCode.get('2000')!,
        });
        assert.equal(Number(adj.remainingQtyPortion), 60);
        assert.equal(Number(adj.consumedQtyPortion), 40);
        const jl = await tx.query(
          `SELECT a.code, jl.debit::text, jl.credit::text
             FROM journal_lines jl
             JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
            WHERE jl.company_id = $1 AND jl.transaction_id = $2`,
          [companyId, adj.journalTxnId]
        );
        const invDebit = jl.rows.find((r: any) => r.code === '1200');
        const cogsDebit = jl.rows.find((r: any) => r.code === '5000');
        assert.equal(Number(invDebit.debit), 60, 'only remaining stock portion debits GL 1200');
        assert.equal(Number(cogsDebit.debit), 40, 'consumed portion debits COGS 5000');
      });
    });

    await test('Customer returns: POS partial refund GL, non-restockable scrap, controlled return lot at historical cost, and CM void', async () => {
      const customerId = await db.withCompanyDb(companyId, async (tx: any) =>
        Number((await tx.query(`SELECT id FROM customers WHERE company_id = $1 ORDER BY id LIMIT 1`, [companyId])).rows[0].id)
      );
      const stRes = await client.request('POST', '/api/inventory', {
        body: {
          sku: `FIFO-RET-${suffix}`,
          name: 'POS Returnable Stationery',
          itemType: 'stationery',
          unitCost: 40,
          avgCost: 40,
          salesPrice: 100,
          onHand: 0,
          purchaseUnit: 'Unit',
          usageUnit: 'Unit',
          conversionFactor: 1,
        },
      });
      assert.equal(stRes.status, 201, stRes.text);
      const itemId = Number(stRes.json.item.id);

      // Receive 3 units @ 40 via PO -> GR so GL 1200 matches.
      const vRes = await client.request('POST', '/api/vendors', {
        body: { name: `POS Ret Vendor ${suffix}`, companyName: `POS Ret Vendor ${suffix}`, terms: 'Net 30' },
      });
      const poRes = await client.request('POST', '/api/purchase-orders', {
        body: {
          vendorId: Number(vRes.json.vendor.id),
          poDate: '2026-12-01',
          lines: [{ itemId, description: 'Stationery batch', quantity: 3, rate: 40 }],
        },
      });
      await client.request('POST', '/api/goods-receipts', {
        body: { purchaseOrderId: Number(poRes.json.purchaseOrder.id), receiptDate: '2026-12-01' },
      });

      // POS checkout of 3 units @ 100 (total 300, FIFO COGS 120).
      const posRes = await client.request('POST', '/api/pos/checkout', {
        body: {
          customerId,
          orderDate: '2026-12-02',
          tenderMode: 'cash',
          amountTendered: 300,
          lines: [{ itemId, description: 'Stationery sale', quantity: 3, rate: 100, taxable: false }],
        },
      });
      assert.equal(posRes.status, 201, posRes.text);
      const posOrderId = Number(posRes.json.order.id);
      const posInvoiceId = Number(posRes.json.order.invoiceId);

      // Raise replacement cost on item master to 999 to prove returns never use today's price!
      await db.withCompanyDb(companyId, (tx: any) =>
        tx.query(`UPDATE inventory_items SET purchase_unit_cost = 999, unit_cost = 999 WHERE company_id = $1 AND id = $2`, [companyId, itemId])
      );

      // Partial POS refund #1: 1 unit restocked (refund 100, inventory +40, GL 1200 +40 / 5000 -40).
      const ref1 = await client.request('POST', `/api/pos/orders/${posOrderId}/refund`, {
        body: {
          amount: 100,
          reason: 'Unit 1 unopened',
          restock: true,
          restockLines: [{ itemId, quantity: 1, disposition: 'restock', conditionNotes: 'Sealed' }],
        },
      });
      assert.equal(ref1.status, 201, ref1.text);
      assert.equal(ref1.json.refund.restocked, true);
      assert.equal(Number(ref1.json.refund.restockedCost), 40, 'restocked at original FIFO cost 40, not 999');
      assert.ok(ref1.json.refund.journalTxnId, 'partial POS refund posts balanced GL journal');

      // Partial POS refund #2: 1 unit scrapped (non-restockable: refund 100, stock stays 1, NO 1200/5000 GL entry).
      const ref2 = await client.request('POST', `/api/pos/orders/${posOrderId}/refund`, {
        body: {
          amount: 100,
          reason: 'Unit 2 damaged',
          restockLines: [{ itemId, quantity: 1, disposition: 'scrap', conditionNotes: 'Crushed box' }],
        },
      });
      assert.equal(ref2.status, 201, ref2.text);
      assert.equal(ref2.json.refund.restocked, false);
      assert.equal(Number(ref2.json.refund.restockedCost), 0);

      // Cross-channel duplicate protection: only 1 of 3 units remains unreturned, so CM for 2 must fail!
      await assert.rejects(
        db.withCompanyDb(companyId, (tx: any) =>
          createCreditMemo(tx, companyId, actor, {
            customerId,
            creditDate: '2026-12-03',
            lines: [{ itemId, description: 'Duplicate return', quantity: 2, rate: 100 }],
            returns: [{ itemId, quantity: 2, originalInvoiceId: posInvoiceId, disposition: 'restock' }],
          })
        ),
        /exceeds|unreturned/i
      );

      // Controlled return lot: simulate legacy invoice with no lot allocations (only invoice_lines.unit_cost = 40)
      // when item's current unit_cost is 999 -> must create RET lot at 40, NOT 999!
      const legacyInvId = await db.withCompanyDb(companyId, async (tx: any) => {
        const inv = await tx.query(
          `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, subtotal, total, total_cost, balance_due)
           VALUES ($1, $2, $3, '2026-11-01', '2026-12-01', 100, 100, 40, 100) RETURNING id`,
          [companyId, `LEG-INV-${suffix}`, customerId]
        );
        const iid = Number(inv.rows[0].id);
        await tx.query(
          `INSERT INTO invoice_lines (company_id, invoice_id, line_order, item_id, description, quantity, rate, amount, unit_cost, total_cost)
           VALUES ($1, $2, 1, $3, 'Legacy sale', 1, 100, 100, 40, 40)`,
          [companyId, iid, itemId]
        );
        return iid;
      });
      const cmControlled = await db.withCompanyDb(companyId, (tx: any) =>
        createCreditMemo(tx, companyId, actor, {
          customerId,
          creditDate: '2026-12-04',
          lines: [{ itemId, description: 'Legacy return', quantity: 1, rate: 100 }],
          returns: [{ itemId, quantity: 1, originalInvoiceId: legacyInvId, disposition: 'restock' }],
        })
      );
      const ledgerAfterRet = await db.withCompanyDb(companyId, (tx: any) =>
        getItemFifoLotsAndLedger(tx, companyId, itemId)
      );
      const retLot = ledgerAfterRet.lots.find(l => l.sourceType === 'credit_memo' && l.sourceId === cmControlled.creditMemo.id);
      assert.ok(retLot, 'controlled return lot created when originating lot is unavailable');
      assert.equal(Number(retLot!.effectiveUnitCostBase), 40, 'controlled return lot uses historical cost 40, not 999');

      // Voiding the credit memo cleanly reverses the controlled return lot and on_hand.
      await db.withCompanyDb(companyId, (tx: any) =>
        voidCreditMemo(tx, companyId, actor, cmControlled.creditMemo.id, 'Cancel return')
      );
      const afterVoidLedger = await db.withCompanyDb(companyId, (tx: any) =>
        getItemFifoLotsAndLedger(tx, companyId, itemId)
      );
      const voidedRetLot = afterVoidLedger.lots.find(l => l.id === retLot!.id);
      assert.equal(voidedRetLot!.status, 'voided');
    });

    await test('Stock-managed printed_product: finished-goods output lot and FIFO COGS on sale', async () => {
      const customerId = await db.withCompanyDb(companyId, async (tx: any) =>
        Number((await tx.query(`SELECT id FROM customers WHERE company_id = $1 ORDER BY id LIMIT 1`, [companyId])).rows[0].id)
      );
      const fgRes = await client.request('POST', '/api/inventory', {
        body: {
          sku: `FIFO-FG-${suffix}`,
          name: 'Stocked Exercise Book Batch',
          itemType: 'printed_product',
          isStockManaged: true,
          unitCost: 0,
          avgCost: 0,
          salesPrice: 80,
          onHand: 0,
          purchaseUnit: 'Book',
          usageUnit: 'Book',
          conversionFactor: 1,
        },
      });
      assert.equal(fgRes.status, 201, fgRes.text);
      const fgId = Number(fgRes.json.item.id);

      // Produce two finished-goods batches at different costs: 5 @ 30, then 5 @ 50.
      await db.withCompanyDb(companyId, async (tx: any) => {
        await createLotOnReceipt(tx, companyId, actor, {
          itemId: fgId, quantityBase: '5', unitCostBase: '30',
          sourceType: 'production_completion', sourceId: 8001,
        });
        await createLotOnReceipt(tx, companyId, actor, {
          itemId: fgId, quantityBase: '5', unitCostBase: '50',
          sourceType: 'production_completion', sourceId: 8002,
        });
        await tx.query(`UPDATE inventory_items SET on_hand = 10 WHERE company_id = $1 AND id = $2`, [companyId, fgId]);
      });

      // Sell 7 books -> FIFO COGS must be 5*30 + 2*50 = 250!
      const invRes = await db.withCompanyDb(companyId, (tx: any) =>
        createInvoiceOrSalesReceipt(tx, companyId, actor, {
          customerId,
          invoiceDate: '2026-12-05',
          lines: [{ itemId: fgId, description: 'Stocked books', quantity: 7, rate: 80 }],
        })
      );
      assert.equal(invRes.invoice.totalCostNum, 250, 'stock-managed printed_product consumes finished-goods FIFO lots');
    });

    await test('Reconciliation classifies two-step transfer timing difference without auto-posting', async () => {
      const itemId = await createItem('Timing Transfer Material');
      const vRes = await client.request('POST', '/api/vendors', {
        body: { name: `Timing Vendor ${suffix}`, companyName: `Timing Vendor ${suffix}`, terms: 'Net 30' },
      });
      const poRes = await client.request('POST', '/api/purchase-orders', {
        body: {
          vendorId: Number(vRes.json.vendor.id),
          poDate: '2026-12-01',
          lines: [{ itemId, description: 'Transfer stock', quantity: 4, rate: 100 }],
        },
      });
      await client.request('POST', '/api/goods-receipts', {
        body: { purchaseOrderId: Number(poRes.json.purchaseOrder.id), receiptDate: '2026-12-01' },
      });

      const trRes = await client.request('POST', '/api/inventory/transfer', {
        body: {
          fromLocation: 'Main',
          toLocation: 'Warehouse B',
          transferMode: 'two_step',
          lines: [{ itemId, quantity: '2' }],
        },
      });
      assert.equal(trRes.status, 201, trRes.text);

      const val = await db.withCompanyDb(companyId, (tx: any) =>
        getFifoSubledgerValuation(tx, companyId, { itemId })
      );
      const timing = val.reconciliation.classifications.find(c => c.code === 'legitimate_timing_differences');
      assert.ok(timing);
      assert.equal(Number(timing!.amount), 200, 'in-transit two-step transfer classified as legitimate timing difference');
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('FIFO hardening test failure:', err);
  process.exitCode = 1;
});
