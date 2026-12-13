/**
 * Universal FIFO lot costing engine — acceptance scenarios.
 *
 * These are service-level tests against an isolated in-memory company. They
 * exercise the authoritative primitives directly so each FIFO rule (ordering,
 * multi-lot consumption, immutability, returns, transfers, reversals, opening
 * migration and universal item coverage) is proven without HTTP noise.
 */
import assert from 'node:assert/strict';
import { createCookieClient, startTestServer } from '../helpers/testServer.ts';
import { formatDecimal4, parseDecimal4 } from '../../src/shared/decimal.ts';
import { formatDecimal6, parseDecimal6 } from '../../src/server/services/commercialHelpers.ts';
import {
  allocateFifoForIssue,
  applyLandedCostAdjustment,
  createLotOnReceipt,
  getFifoSubledgerValuation,
  getItemFifoLotsAndLedger,
  migrateOpeningStockToFifoLots,
  returnQtyToOriginatingLots,
  reverseLotAllocationsForSource,
  transferLotsFifo,
} from '../../src/server/services/fifoLotService.ts';
import { lookupPaperStockFromDb } from '../../src/shared/paperCalc.ts';
import { lookupTonerAndMachineFromDb } from '../../src/shared/tonerCalc.ts';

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

function d4(v: unknown): bigint {
  return parseDecimal4(v as string | number);
}

async function main() {
  const srv = await startTestServer({ seedDemo: true });
  const { db } = srv;
  try {
    const companyId = await db.withSystemDb(async (tx: any) => {
      const r = await tx.query(`SELECT id FROM companies ORDER BY id ASC LIMIT 1`);
      return Number(r.rows[0].id);
    });
    const adminId = await db.withSystemDb(async (tx: any) => {
      const r = await tx.query(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      return Number(r.rows[0].id);
    });
    const actor = { userId: adminId, username: 'admin', role: 'Administrator' as const };
    const suffix = Date.now().toString().slice(-6);
    let itemSeq = 0;

    async function createItem(opts: {
      itemType?: string;
      stockManaged?: boolean;
      onHand?: string;
      avgCost?: string;
      conversionFactor?: string;
      purchaseUnit?: string;
      usageUnit?: string;
    } = {}): Promise<number> {
      itemSeq += 1;
      return db.withCompanyDb(companyId, async (tx: any) => {
        const accts = await tx.query(
          `SELECT id, code FROM accounts WHERE company_id = $1 AND code IN ('1200','5000','4000')`,
          [companyId]
        );
        const byCode = new Map<string, number>(accts.rows.map((a: any) => [String(a.code), Number(a.id)]));
        const asset = byCode.get('1200')!;
        const cogs = byCode.get('5000')!;
        const income = byCode.get('4000')!;
        const ins = await tx.query(
          `INSERT INTO inventory_items (
             company_id, sku, name, item_type, description,
             purchase_unit_cost, unit_cost, avg_cost, sales_price, on_hand, reorder_point,
             purchase_unit, usage_unit, conversion_factor, is_stock_managed,
             asset_account_id, cogs_account_id, income_account_id
           ) VALUES ($1,$2,$3,$4,'FIFO test item',$5::NUMERIC(19,6),$5::NUMERIC(19,6),$5::NUMERIC(19,6),0,
                     $6::NUMERIC(19,6),0,$7,$8,$9::NUMERIC(19,6),$10,$11,$12,$13)
           RETURNING id`,
          [
            companyId,
            `FIFO-${suffix}-${itemSeq}`,
            `FIFO Item ${suffix}-${itemSeq}`,
            opts.itemType || 'raw_material',
            opts.avgCost || '0',
            opts.onHand || '0',
            opts.purchaseUnit || 'Ton',
            opts.usageUnit || 'Ton',
            opts.conversionFactor || '1',
            opts.stockManaged ?? ['raw_material', 'stationery'].includes(opts.itemType || 'raw_material'),
            asset,
            cogs,
            income,
          ]
        );
        return Number(ins.rows[0].id);
      });
    }

    async function receive(
      itemId: number,
      qty: string,
      unitCost: string,
      extra: Record<string, unknown> = {}
    ): Promise<{ lotId: number; lotNumber: string }> {
      return db.withCompanyDb(companyId, async (tx: any) => {
        const lot = await createLotOnReceipt(tx, companyId, actor, {
          itemId,
          quantityBase: qty,
          unitCostBase: unitCost,
          sourceType: 'test_receipt',
          sourceId: itemId,
          ...extra,
        });
        assert.ok(lot, 'a stock-managed receipt must create a lot');
        // Keep on_hand consistent with the received layer.
        await tx.query(
          `UPDATE inventory_items SET on_hand = on_hand + $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
          [companyId, itemId, qty]
        );
        return { lotId: lot!.id, lotNumber: lot!.lotNumber };
      });
    }

    async function issue(itemId: number, qty: string, sourceType: string, sourceId: number) {
      return db.withCompanyDb(companyId, async (tx: any) => {
        const result = await allocateFifoForIssue(tx, companyId, actor, {
          itemId,
          quantityBase: qty,
          sourceType,
          sourceId,
        });
        await tx.query(
          `UPDATE inventory_items SET on_hand = on_hand - $3::NUMERIC(19,6) WHERE company_id = $1 AND id = $2`,
          [companyId, itemId, qty]
        );
        return result;
      });
    }

    await test('A. Different purchase costs create separate lots with exact total value (K30,400)', async () => {
      const itemId = await createItem();
      await receive(itemId, '2', '5000', { receiptAt: '2026-11-01T08:00:00Z' });
      await receive(itemId, '1', '6000', { receiptAt: '2026-11-02T08:00:00Z' });
      await receive(itemId, '3', '4800', { receiptAt: '2026-11-03T08:00:00Z' });

      const ledger = await db.withCompanyDb(companyId, (tx: any) =>
        getItemFifoLotsAndLedger(tx, companyId, itemId)
      );
      assert.equal(ledger.lots.length, 3, 'three receipts must create three layers');
      assert.equal(d4(ledger.valuationTotal), d4('30400'), '2*5000 + 1*6000 + 3*4800 = 30400');
    });

    await test('B. FIFO consumes oldest lots first across multiple layers', async () => {
      const itemId = await createItem();
      await receive(itemId, '2', '5000', { receiptAt: '2026-11-01T08:00:00Z' });
      await receive(itemId, '1', '6000', { receiptAt: '2026-11-02T08:00:00Z' });
      await receive(itemId, '3', '4800', { receiptAt: '2026-11-03T08:00:00Z' });

      const consumed = await issue(itemId, '2.5', 'test_issue', itemId);
      assert.equal(d4(consumed.totalCost), d4('13000'), '2*5000 + 0.5*6000 = 13000');
      assert.equal(consumed.allocations.length, 2, '2.5 tons must span two lots');
      assert.equal(d4(consumed.allocations[0].qtyBase) * -1n, d4('2'));
      assert.equal(d4(consumed.allocations[1].qtyBase) * -1n, d4('0.5'));

      const ledger = await db.withCompanyDb(companyId, (tx: any) =>
        getItemFifoLotsAndLedger(tx, companyId, itemId)
      );
      const open = ledger.lots.filter((l: any) => parseDecimal6(l.remainingQtyBase) > 0n);
      assert.equal(open.length, 2, 'remaining stock must be two layers');
      assert.equal(d4(open[0].remainingQtyBase), d4('0.5'));
      assert.equal(d4(open[0].effectiveUnitCostBase), d4('6000'));
      assert.equal(d4(open[1].remainingQtyBase), d4('3'));
      assert.equal(d4(open[1].effectiveUnitCostBase), d4('4800'));
      assert.equal(d4(ledger.valuationTotal), d4('17400'), '0.5*6000 + 3*4800 = 17400');
    });

    await test('B2. FIFO ordering uses immutable receipt_seq, not backdatable receipt_at', async () => {
      const itemId = await createItem();
      // Posted first, but carries a later business date.
      const firstPosted = await receive(itemId, '1', '7000', { receiptAt: '2026-12-10T08:00:00Z' });
      // Posted second, but backdated before the first lot.
      await receive(itemId, '1', '4000', { receiptAt: '2026-01-01T08:00:00Z' });

      const ledger = await db.withCompanyDb(companyId, (tx: any) =>
        getItemFifoLotsAndLedger(tx, companyId, itemId)
      );
      assert.equal(ledger.lots.length, 2);
      assert.equal(ledger.lots[0].id, firstPosted.lotId, 'posting sequence, not backdated timestamp, is first');
      assert.ok(
        Number(ledger.lots[0].receiptSeq) < Number(ledger.lots[1].receiptSeq),
        'receipt_seq must increase in posting order'
      );

      const consumed = await issue(itemId, '1', 'test_issue', itemId);
      assert.equal(d4(consumed.totalCost), d4('7000'), 'backdated lot must NOT jump the FIFO queue');
      assert.equal(consumed.allocations[0].lotId, firstPosted.lotId);

      await assert.rejects(
        db.withCompanyDb(companyId, (tx: any) =>
          tx.query(
            `UPDATE inventory_lots SET receipt_seq = receipt_seq + 100 WHERE company_id = $1 AND id = $2`,
            [companyId, firstPosted.lotId]
          )
        ),
        /immutable|identity|generated|receipt_seq/i,
        'receipt_seq must be immutable after posting'
      );

      // Equal timestamps still allocate deterministically by receipt_seq, id.
      const eqItem = await createItem();
      const eqA = await receive(eqItem, '2', '3100', { receiptAt: '2026-11-15T10:00:00Z' });
      const eqB = await receive(eqItem, '2', '4200', { receiptAt: '2026-11-15T10:00:00Z' });
      const eqIssue = await issue(eqItem, '2', 'test_issue', eqItem);
      assert.equal(eqIssue.allocations[0].lotId, eqA.lotId, 'equal timestamps follow receipt_seq deterministically');
      assert.equal(d4(eqIssue.totalCost), d4('6200'));
      assert.ok(eqA.lotId !== eqB.lotId);
    });

    await test('C/D. Same item from the same/different supplier follows receipt order, not price', async () => {
      const itemId = await createItem();
      await receive(itemId, '1', '5000', {
        receiptAt: '2026-11-01T08:00:00Z',
        supplierId: 1,
        sourceType: 'bill',
      });
      await receive(itemId, '1', '5500', {
        receiptAt: '2026-11-02T08:00:00Z',
        supplierId: 1,
        sourceType: 'bill',
      });
      await receive(itemId, '1', '4800', {
        receiptAt: '2026-11-03T08:00:00Z',
        supplierId: 2,
        sourceType: 'bill',
      });

      const ledger = await db.withCompanyDb(companyId, (tx: any) =>
        getItemFifoLotsAndLedger(tx, companyId, itemId)
      );
      assert.equal(ledger.lots.length, 3, 'each receipt is its own lot even for one supplier');
      assert.equal(
        ledger.lots.map((l: any) => d4(l.effectiveUnitCostBase).toString()).join(','),
        [d4('5000'), d4('5500'), d4('4800')].map(String).join(','),
        'lots must retain their own price in receipt order'
      );
      const first = await issue(itemId, '1', 'test_issue', itemId);
      assert.equal(d4(first.totalCost), d4('5000'), 'FIFO must take the oldest priced lot');
    });

    await test('F. Purchase-unit receipt converts to base units at the correct per-base cost', async () => {
      const itemId = await createItem({
        purchaseUnit: 'Ream',
        usageUnit: 'Sheet',
        conversionFactor: '500',
      });
      await db.withCompanyDb(companyId, async (tx: any) => {
        await createLotOnReceipt(tx, companyId, actor, {
          itemId,
          quantityBase: '500',
          purchaseUnitPrice: '16500',
          conversionFactor: '500',
          sourceType: 'bill',
          sourceId: itemId,
          receiptAt: '2026-11-01T08:00:00Z',
        });
        await tx.query(
          `UPDATE inventory_items SET on_hand = on_hand + 500 WHERE company_id = $1 AND id = $2`,
          [companyId, itemId]
        );
      });
      const consumed = await issue(itemId, '100', 'test_issue', itemId);
      assert.equal(d4(consumed.totalCost), d4('3300'), '100 sheets at K33.00/Sheet');
    });

    await test('G. Material return restores the originating lot and original cost', async () => {
      const itemId = await createItem();
      await receive(itemId, '2', '5000', { receiptAt: '2026-11-01T08:00:00Z' });
      await receive(itemId, '1', '6000', { receiptAt: '2026-11-02T08:00:00Z' });
      await issue(itemId, '2.5', 'production_issue', 777);

      const restored = await db.withCompanyDb(companyId, (tx: any) =>
        returnQtyToOriginatingLots(tx, companyId, actor, {
          itemId,
          quantityBase: '0.5',
          sourceType: 'production_return',
          sourceId: 777,
          originalSourceType: 'production_issue',
          originalSourceId: 777,
        })
      );
      assert.equal(d4(restored.totalCost), d4('3000'), '0.5 restored at the K6,000 lot cost');

      const ledger = await db.withCompanyDb(companyId, (tx: any) =>
        getItemFifoLotsAndLedger(tx, companyId, itemId)
      );
      assert.equal(d4(ledger.valuationTotal), d4('6000'), 'the 0.5 ton return restores the K6,000 lot');
    });

    await test('K. Editing the item cost never rewrites posted lot costs', async () => {
      const itemId = await createItem();
      await receive(itemId, '2', '5000', { receiptAt: '2026-11-01T08:00:00Z' });
      await db.withCompanyDb(companyId, (tx: any) =>
        tx.query(
          `UPDATE inventory_items SET purchase_unit_cost = 9999, unit_cost = 9999, avg_cost = 9999
            WHERE company_id = $1 AND id = $2`,
          [companyId, itemId]
        )
      );
      const ledger = await db.withCompanyDb(companyId, (tx: any) =>
        getItemFifoLotsAndLedger(tx, companyId, itemId)
      );
      assert.equal(d4(ledger.lots[0].effectiveUnitCostBase), d4('5000'));
      assert.equal(d4(ledger.valuationTotal), d4('10000'));
    });

    await test('L. Transfer preserves lot identity and cost', async () => {
      const itemId = await createItem();
      await receive(itemId, '2', '5000', { receiptAt: '2026-11-01T08:00:00Z', location: 'Main' });
      await db.withCompanyDb(companyId, (tx: any) =>
        transferLotsFifo(tx, companyId, actor, {
          itemId,
          quantityBase: '1',
          fromLocation: 'Main',
          toLocation: 'Warehouse B',
          sourceId: 1,
        })
      );
      const ledger = await db.withCompanyDb(companyId, (tx: any) =>
        getItemFifoLotsAndLedger(tx, companyId, itemId)
      );
      const lots = ledger.lots.filter((l: any) => parseDecimal6(l.remainingQtyBase) > 0n);
      assert.equal(lots.length, 2, 'a partial transfer splits the layer');
      assert.ok(
        lots.every((l: any) => d4(l.effectiveUnitCostBase) === d4('5000')),
        'both halves keep the original unit cost'
      );
      assert.equal(d4(ledger.valuationTotal), d4('10000'), 'transfer is value-neutral');
    });

    await test('M. Concurrent/sequential issues cannot over-consume a lot', async () => {
      const itemId = await createItem();
      await receive(itemId, '3', '5000', { receiptAt: '2026-11-01T08:00:00Z' });
      await issue(itemId, '2', 'test_issue', 1);
      await assert.rejects(
        () => issue(itemId, '2', 'test_issue', 2),
        (err: any) => err?.code === 'INSUFFICIENT_LOT_STOCK',
        'over-consumption must be blocked with a shortage'
      );
    });

    await test('N. Reversal restores quantities and lot valuation', async () => {
      const itemId = await createItem();
      await receive(itemId, '2', '5000', { receiptAt: '2026-11-01T08:00:00Z' });
      await issue(itemId, '1', 'sales_receipt', 42);
      const reversal = await db.withCompanyDb(companyId, (tx: any) =>
        reverseLotAllocationsForSource(tx, companyId, actor, {
          sourceType: 'sales_receipt',
          sourceId: 42,
        })
      );
      assert.equal(d4(reversal.restoredCost), d4('5000'));
      // Original allocation record remains append-only; update/delete is blocked.
      const ledger = await db.withCompanyDb(companyId, (tx: any) =>
        getItemFifoLotsAndLedger(tx, companyId, itemId)
      );
      assert.equal(ledger.allocations.length, 2, 'original issue and reversal allocation are both preserved');
      const origAlloc = ledger.allocations.find(a => a.reversalOfAllocationId === null)!;
      const revAlloc = ledger.allocations.find(a => a.reversalOfAllocationId === origAlloc.id)!;
      assert.ok(revAlloc, 'reversal links back to original allocation');
      await assert.rejects(
        db.withCompanyDb(companyId, (tx: any) =>
          tx.query(`DELETE FROM inventory_lot_allocations WHERE company_id = $1 AND id = $2`, [companyId, origAlloc.id])
        ),
        /append-only/i
      );
      assert.equal(d4(ledger.valuationTotal), d4('10000'), 'stock value reconciles after reversal');
    });

    await test('O. Opening stock migration creates explicitly flagged opening lots', async () => {
      const itemId = await createItem({ onHand: '10', avgCost: '25' });
      const result: any = await db.withCompanyDb(companyId, (tx: any) =>
        migrateOpeningStockToFifoLots(tx, companyId, actor, { notes: 'test opening' })
      );
      const mine = result.migrated.find((m: any) => m.itemId === itemId);
      assert.ok(mine, 'the on-hand item must be migrated');
      assert.equal(d4(mine.value), d4('250'), '10 units at K25 carrying cost');
      const ledger = await db.withCompanyDb(companyId, (tx: any) =>
        getItemFifoLotsAndLedger(tx, companyId, itemId)
      );
      assert.equal(ledger.lots.length, 1);
      assert.equal(ledger.lots[0].isOpeningMigration, true, 'opening lots are explicitly flagged');
    });

    await test('P. Every stock-managed category is lot-tracked; services are not', async () => {
      const stockedProduct = await createItem({ itemType: 'printed_product', stockManaged: true });
      const service = await createItem({ itemType: 'printing_service', stockManaged: false });
      await receive(stockedProduct, '4', '100', { receiptAt: '2026-11-01T08:00:00Z' });
      const productLedger = await db.withCompanyDb(companyId, (tx: any) =>
        getItemFifoLotsAndLedger(tx, companyId, stockedProduct)
      );
      assert.equal(productLedger.lots.length, 1, 'stock-managed printed products get lots');
      const serviceLot = await db.withCompanyDb(companyId, (tx: any) =>
        createLotOnReceipt(tx, companyId, actor, {
          itemId: service,
          quantityBase: '1',
          unitCostBase: '10',
          sourceType: 'test_receipt',
          sourceId: service,
        })
      );
      assert.equal(serviceLot, null, 'a genuine service must never create an inventory lot');
    });

    await test('Landed-cost adjustment restates remaining value without rewriting original cost', async () => {
      const itemId = await createItem();
      const { lotId } = await receive(itemId, '2', '5000', { receiptAt: '2026-11-01T08:00:00Z' });
      await db.withCompanyDb(companyId, (tx: any) =>
        applyLandedCostAdjustment(tx, companyId, actor, {
          lotId,
          totalAdjustmentAmount: '1000',
          reason: 'Freight invoice',
        })
      );
      const ledger = await db.withCompanyDb(companyId, (tx: any) =>
        getItemFifoLotsAndLedger(tx, companyId, itemId)
      );
      assert.equal(d4(ledger.lots[0].landedUnitCostBase), d4('5000'), 'original unit cost immutable');
      assert.equal(d4(ledger.valuationTotal), d4('11000'), 'remaining value absorbs the full adjustment');
      const valuation = await db.withCompanyDb(companyId, (tx: any) =>
        getFifoSubledgerValuation(tx, companyId, { itemId })
      );
      assert.equal(valuation.valuationMethod, 'fifo');
      assert.equal(d4(valuation.totalSubledgerValue), d4('11000'));
      assert.ok(
        ['reconciled', 'opening_or_history_difference', 'timing_difference_only', 'unresolved_posting_difference'].includes(
          valuation.reconciliation.status
        )
      );
      assert.equal(valuation.reconciliation.classifications.length, 5);
      assert.equal(
        valuation.reconciliation.classifications.find(c => c.code === 'opening_migration_difference')!.amount,
        valuation.reconciliation.openingMigrationLotValue,
        'opening difference is reported, never auto-posted'
      );
      assert.ok(
        valuation.reconciliation.classifications.some(c => c.code === 'legitimate_timing_differences'),
        'legitimate timing differences classification is present'
      );
      assert.ok(Array.isArray(valuation.reconciliation.proposedCorrections));
    });

    await test('Paper and toner calculators read open FIFO lots including landed-cost adjustments', async () => {
      const paperId = await createItem({
        itemType: 'raw_material',
        purchaseUnit: 'Ream',
        usageUnit: 'Sheet',
        conversionFactor: '500',
      });
      const tonerId = await createItem({
        itemType: 'raw_material',
        purchaseUnit: 'Cartridge',
        usageUnit: 'Impression',
        conversionFactor: '10000',
      });
      await db.withCompanyDb(companyId, async (tx: any) => {
        const specRes = await tx.query(
          `INSERT INTO paper_specifications (company_id, spec_code, name, size_code, width_mm, height_mm, gsm, finish, grain_direction, sheets_per_ream)
           VALUES ($1, $2, 'A4 Bond 80gsm', 'A4', 210, 297, 80, 'uncoated', 'long', 500)
           RETURNING id`,
          [companyId, `SPEC-${suffix}`]
        );
        await tx.query(
          `UPDATE inventory_items SET paper_spec_id = $3 WHERE company_id = $1 AND id = $2`,
          [companyId, paperId, Number(specRes.rows[0].id)]
        );
        await tx.query(
          `INSERT INTO material_specifications (company_id, inventory_item_id, material_category, yield_per_purchase_unit, coverage_basis_pct, color_channel)
           VALUES ($1, $2, 'toner', 10000, 5, 'K')`,
          [companyId, tonerId]
        );
        const mRes = await tx.query(
          `INSERT INTO printing_machines (company_id, machine_code, name, machine_type, supports_duplex, status)
           VALUES ($1, $2, 'FIFO Test Press', 'digital_press', TRUE, 'active')
           RETURNING id`,
          [companyId, `MACH-${suffix}`]
        );
        const machineId = Number(mRes.rows[0].id);

        const pLot = await createLotOnReceipt(tx, companyId, actor, {
          itemId: paperId,
          quantityBase: '500',
          unitCostBase: '20',
          sourceType: 'test_receipt',
          sourceId: paperId,
        });
        await applyLandedCostAdjustment(tx, companyId, actor, {
          lotId: pLot!.id,
          totalAdjustmentAmount: '2500',
          reason: 'Freight on paper',
        });
        await createLotOnReceipt(tx, companyId, actor, {
          itemId: tonerId,
          quantityBase: '10000',
          unitCostBase: '2',
          sourceType: 'test_receipt',
          sourceId: tonerId,
        });
        await tx.query(`UPDATE inventory_items SET on_hand = 500 WHERE company_id = $1 AND id = $2`, [companyId, paperId]);
        await tx.query(`UPDATE inventory_items SET on_hand = 10000 WHERE company_id = $1 AND id = $2`, [companyId, tonerId]);

        const paperLookup = await lookupPaperStockFromDb(tx, companyId, paperId);
        assert.equal(paperLookup.purchaseUnitCost, '12500.000000', 'paper lookup reads open FIFO lot + landed adjustment (25/sheet * 500 = 12500/ream)');
        const tonerLookup = await lookupTonerAndMachineFromDb(tx, companyId, {
          machineId,
          tonerItemIds: { K: tonerId },
        });
        assert.equal(tonerLookup.channels.K!.cartridgeCost, 20000, 'toner lookup reads open FIFO lot (2/imp * 10000 = 20000/cartridge)');
      });
    });

    await test('HTTP. FIFO valuation, item lots, landing-cost and opening-migration endpoints', async () => {
      const client = createCookieClient(srv.baseUrl);
      const login = await client.request('POST', '/api/auth/login', {
        body: { identifier: 'admin', password: 'PrintingAdmin#2026' },
      });
      assert.equal(login.status, 200, login.text);

      const itemId = await createItem();
      await receive(itemId, '2', '5000', { receiptAt: '2026-11-01T08:00:00Z' });

      const valuation = await client.request(
        'GET',
        `/api/inventory/fifo-valuation?itemId=${itemId}`
      );
      assert.equal(valuation.status, 200, valuation.text);
      assert.equal(valuation.json.valuationMethod, 'fifo');
      const entry = valuation.json.items.find((i: any) => i.itemId === itemId);
      assert.ok(entry, 'item must appear in the FIFO subledger');
      assert.equal(d4(entry.fifoTotalValue), d4('10000'));

      const lots = await client.request('GET', `/api/inventory/${itemId}/lots`);
      assert.equal(lots.status, 200, lots.text);
      assert.equal(lots.json.lots.length, 1);
      assert.equal(d4(lots.json.valuationTotal), d4('10000'));
      const lotId = Number(lots.json.lots[0].id);

      const landed = await client.request('POST', `/api/inventory/lots/${lotId}/landed-cost`, {
        body: { totalAdjustmentAmount: '500', reason: 'HTTP freight test' },
      });
      assert.equal(landed.status, 201, landed.text);
      assert.equal(d4(landed.json.adjustment.remainingQtyPortion), d4('500'));

      const migration = await client.request('POST', '/api/inventory/migrate-opening-lots', {
        body: { notes: 'HTTP opening test' },
      });
      assert.equal(migration.status, 201, migration.text);
      assert.ok(Array.isArray(migration.json.migrated));
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('FIFO costing test failure:', err);
  process.exitCode = 1;
});
