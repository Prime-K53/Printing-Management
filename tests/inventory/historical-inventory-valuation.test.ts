import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import {
  type ActorContext,
  createFiscalPeriod,
  postJournalEntry,
} from '../../src/server/services/accountingEngine.ts';
import {
  allocateFifoForIssue,
  applyLandedCostAdjustment,
  createLotOnReceipt,
  getHistoricalFifoSubledgerValuation,
  reverseReceiptLotsForSource,
  transferLotsFifo,
} from '../../src/server/services/fifoLotService.ts';
import { getPeriodChecklist } from '../../src/server/services/periodCloseService.ts';

interface TestResult {
  name: string;
  passed: boolean;
  ms: number;
  details: string;
}

const results: TestResult[] = [];
async function run(name: string, fn: () => Promise<string | void>) {
  const start = Date.now();
  try {
    const details = (await fn()) || 'OK';
    results.push({ name, passed: true, ms: Date.now() - start, details });
    console.log(`  [PASS] (${Date.now() - start}ms) ${name} — ${details}`);
  } catch (err: any) {
    const details = err?.message || String(err);
    results.push({ name, passed: false, ms: Date.now() - start, details });
    console.error(`  [FAIL] (${Date.now() - start}ms) ${name} — ${details}`);
  }
}

async function main() {
  console.log('=== Historical FIFO Inventory Valuation & Period-Close Integrity Suite ===\n');
  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-hist-inv-'));
  const baseCfg = loadServerConfig();
  // Clean unseeded company so GL 1200 and FIFO lots start at exact 0.0000.
  const db: ServerDatabase = await createServerDatabase(
    { ...baseCfg, nodeEnv: 'test', isProduction: false, attachmentsDir: tmpAttachDir },
    { inMemory: true, seedDemo: false }
  );

  try {
    let companyId = 0;
    const actor: ActorContext = { userId: 1, username: 'admin', role: 'Administrator' };
    let inv1200Id = 0;
    let cogs5000Id = 0;
    let equity3900Id = 0;
    let ap2000Id = 0;
    let itemId = 0;
    let lot1Id = 0;
    let lot2Id = 0;
    let p1Id = 0;
    let p2Id = 0;
    let p3Id = 0;

    await run('Setup clean company, GL accounts, stock item, and 3 fiscal periods', async () => {
      await db.withSystemDb(async tx => {
        const uRes = await tx.query<{ id: number }>(
          `INSERT INTO public.users (username, display_name, email, password_hash, is_active)
           VALUES ('hist_admin', 'Hist Admin', 'hist@test.local', 'hash', TRUE)
           RETURNING id`
        );
        actor.userId = Number(uRes.rows[0].id);
      });
      const created = await db.createCompanyWithDefaults({
        name: 'Historical Inv Test Co',
        baseCurrency: 'MWK',
        ownerUserId: actor.userId,
        ownerUsername: actor.username,
        makeDefault: true,
      });
      companyId = created.companyId;

      await db.withCompanyDb(companyId, async tx => {
        const accts = await tx.query<{ id: number; code: string }>(
          `SELECT id, code FROM accounts WHERE company_id = $1 AND code IN ('1200', '2000', '3900', '5000')`,
          [companyId]
        );
        const byCode = (c: string) => Number(accts.rows.find(a => a.code === c)!.id);
        inv1200Id = byCode('1200');
        ap2000Id = byCode('2000');
        equity3900Id = byCode('3900');
        cogs5000Id = byCode('5000');
        const rev4000 = await tx.query<{ id: number }>(
          `SELECT id FROM accounts WHERE company_id = $1 AND code = '4000' LIMIT 1`,
          [companyId]
        );
        const itRes = await tx.query<{ id: number }>(
          `INSERT INTO inventory_items (
             company_id, sku, name, item_type, is_stock_managed,
             unit_cost, avg_cost, sales_price, on_hand,
             asset_account_id, cogs_account_id, income_account_id
           ) VALUES ($1, 'HIST-PAPER', 'Historical Test Bond Paper', 'raw_material', TRUE, 10, 10, 0, 0, $2, $3, $4)
           RETURNING id`,
          [companyId, inv1200Id, cogs5000Id, Number(rev4000.rows[0].id)]
        );
        itemId = Number(itRes.rows[0].id);

        const p1 = await createFiscalPeriod(tx, companyId, actor, {
          periodName: 'HIST-2030-01',
          startDate: '2030-01-01',
          endDate: '2030-01-31',
        });
        const p2 = await createFiscalPeriod(tx, companyId, actor, {
          periodName: 'HIST-2030-02',
          startDate: '2030-02-01',
          endDate: '2030-02-28',
        });
        const p3 = await createFiscalPeriod(tx, companyId, actor, {
          periodName: 'HIST-2030-03',
          startDate: '2030-03-01',
          endDate: '2030-03-31',
        });
        p1Id = p1.id;
        p2Id = p2.id;
        p3Id = p3.id;
      });
      return `company=${companyId} item=${itemId} periods=${p1Id},${p2Id},${p3Id}`;
    });

    await run('1. Period 1 opening lot (100 @ 10 = 1000) ties to GL 1200', async () => {
      await db.withCompanyDb(companyId, async tx => {
        const lot = await createLotOnReceipt(tx, companyId, actor, {
          itemId,
          quantityBase: '100.000000',
          unitCostBase: '10.000000',
          sourceType: 'opening_balance',
          sourceId: 1,
          receiptAt: '2030-01-01T08:00:00Z',
          location: 'Main',
        });
        assert.ok(lot, 'Expected opening lot to be created');
        lot1Id = lot.id;
        await postJournalEntry(tx, companyId, actor, {
          txnDate: '2030-01-01',
          description: 'Opening inventory lot 1',
          lines: [
            { accountId: inv1200Id, debit: '1000.0000' },
            { accountId: equity3900Id, credit: '1000.0000' },
          ],
        });
        const v1 = await getHistoricalFifoSubledgerValuation(tx, companyId, '2030-01-31');
        assert.equal(v1.valuationScope, 'historical_reconstructed');
        assert.equal(v1.hasBlockingGaps, false);
        assert.equal(v1.totalSubledgerValue, '1000.0000');
        assert.equal(v1.glInventoryBalance, '1000.0000');
        assert.equal(v1.varianceAmount, '0.0000');
        assert.equal(v1.isReconciled, true);
      });
      return 'P1=1000.0000 reconciled';
    });

    await run('2. Period 2 issue/wastage (-30), receipt (+50 @ 14), and transfer split do not alter Period 1', async () => {
      await db.withCompanyDb(companyId, async tx => {
        // Record a stock damage/production consumption on 2030-02-15 so doc date is in Feb.
        const dmgRes = await tx.query<{ id: number }>(
          `INSERT INTO stock_damages (company_id, item_id, damage_date, quantity, unit_cost, reason)
           VALUES ($1, $2, '2030-02-15', 30, 10, 'Historical spoilage test')
           RETURNING id`,
          [companyId, itemId]
        );
        const dmgId = Number(dmgRes.rows[0].id);
        const alloc = await allocateFifoForIssue(tx, companyId, actor, {
          itemId,
          quantityBase: '30.000000',
          sourceType: 'stock_damage',
          sourceId: dmgId,
        });
        assert.equal(alloc.totalCost, '300.0000');
        await postJournalEntry(tx, companyId, actor, {
          txnDate: '2030-02-15',
          description: 'Feb spoilage consumption',
          lines: [
            { accountId: cogs5000Id, debit: '300.0000' },
            { accountId: inv1200Id, credit: '300.0000' },
          ],
        });

        // Second receipt on 2030-02-20: 50 @ 14 = 700
        const lot2 = await createLotOnReceipt(tx, companyId, actor, {
          itemId,
          quantityBase: '50.000000',
          unitCostBase: '14.000000',
          sourceType: 'goods_receipt',
          sourceId: 2,
          receiptAt: '2030-02-20T09:00:00Z',
          location: 'Main',
        });
        assert.ok(lot2, 'Expected receipt lot2 to be created');
        lot2Id = lot2.id;
        await postJournalEntry(tx, companyId, actor, {
          txnDate: '2030-02-20',
          description: 'Feb receipt lot 2',
          lines: [
            { accountId: inv1200Id, debit: '700.0000' },
            { accountId: ap2000Id, credit: '700.0000' },
          ],
        });

        // Transfer split 20 units from lot1 to Annex (must NOT double count!)
        const xfer = await transferLotsFifo(tx, companyId, actor, {
          itemId,
          quantityBase: '20.000000',
          fromLocation: 'Main',
          toLocation: 'Annex',
          sourceId: 10,
        });
        assert.equal(xfer.childLotIds.length, 1);

        // Re-check Period 1 cutoff: MUST still be 1000.0000!
        const v1 = await getHistoricalFifoSubledgerValuation(tx, companyId, '2030-01-31');
        assert.equal(v1.totalSubledgerValue, '1000.0000', 'Future receipts/issues/transfers must not change P1 valuation');
        assert.equal(v1.glInventoryBalance, '1000.0000');
        assert.equal(v1.varianceAmount, '0.0000');
        assert.equal(v1.excludedFutureLotsCount, 1);
        assert.equal(v1.excludedFutureAllocationsCount, 1);

        // Check Period 2 cutoff: 70 * 10 + 50 * 14 = 1400.0000 (no double-count on transfer split!)
        const v2 = await getHistoricalFifoSubledgerValuation(tx, companyId, '2030-02-28');
        assert.equal(v2.totalSubledgerValue, '1400.0000');
        assert.equal(v2.glInventoryBalance, '1400.0000');
        assert.equal(v2.varianceAmount, '0.0000');
        assert.equal(v2.isReconciled, true);
      });
      return 'P1 stayed 1000.0000; P2=1400.0000 (split safe)';
    });

    await run('3. Period 3 landed-cost adjustment (+100 on lot2) does not alter P1 or P2, ties P3=1500', async () => {
      await db.withCompanyDb(companyId, async tx => {
        await applyLandedCostAdjustment(tx, companyId, actor, {
          lotId: lot2Id,
          adjustmentType: 'freight',
          totalAdjustmentAmount: '100.0000',
          reason: 'Late freight invoice',
          offsetAccountId: ap2000Id,
          txnDate: '2030-03-10',
        });

        const v1 = await getHistoricalFifoSubledgerValuation(tx, companyId, '2030-01-31');
        assert.equal(v1.totalSubledgerValue, '1000.0000');
        assert.equal(v1.excludedFutureAdjustmentsCount, 1);

        const v2 = await getHistoricalFifoSubledgerValuation(tx, companyId, '2030-02-28');
        assert.equal(v2.totalSubledgerValue, '1400.0000');
        assert.equal(v2.excludedFutureAdjustmentsCount, 1);

        const v3 = await getHistoricalFifoSubledgerValuation(tx, companyId, '2030-03-31');
        assert.equal(v3.totalSubledgerValue, '1500.0000');
        assert.equal(v3.glInventoryBalance, '1500.0000');
        assert.equal(v3.varianceAmount, '0.0000');
        assert.equal(v3.isReconciled, true);

        // Verify periodCloseService records historical_reconstructed evidence and marks complete
        const c1 = await getPeriodChecklist(tx, companyId, p1Id, actor);
        const c2 = await getPeriodChecklist(tx, companyId, p2Id, actor);
        const c3 = await getPeriodChecklist(tx, companyId, p3Id, actor);
        for (const [label, cl, expected] of [
          ['P1', c1, '1000.0000'],
          ['P2', c2, '1400.0000'],
          ['P3', c3, '1500.0000'],
        ] as const) {
          const task = cl.tasks.find(t => t.task_key === 'inventory_subledger_ties')!;
          assert.equal(task.status, 'complete', `${label} inventory_subledger_ties should be complete`);
          assert.equal((task.evidence_json as any).valuationScope, 'historical_reconstructed');
          assert.equal((task.evidence_json as any).subledger, expected);
          assert.equal((task.evidence_json as any).generalLedger, expected);
          assert.equal((task.evidence_json as any).difference, '0.0000');
        }
      });
      return 'P1=1000, P2=1400, P3=1500 all reconciled & complete in period close';
    });

    await run('4. Missing evidence (voided lot without voided_at, uncovered movements, negative balance) flagged as blocking', async () => {
      await db.withCompanyDb(companyId, async tx => {
        // Case A: voided lot with receipt_date <= cutoff
        await createLotOnReceipt(tx, companyId, actor, {
          itemId,
          quantityBase: '10.000000',
          unitCostBase: '15.000000',
          sourceType: 'goods_receipt',
          sourceId: 999,
          receiptAt: '2030-03-20T09:00:00Z',
          location: 'Main',
        });
        await reverseReceiptLotsForSource(tx, companyId, actor, {
          sourceType: 'goods_receipt',
          sourceId: 999,
        });

        const vVoid = await getHistoricalFifoSubledgerValuation(tx, companyId, '2030-03-31');
        assert.equal(vVoid.hasBlockingGaps, true);
        assert.equal(vVoid.valuationScope, 'historical_reconstructed_incomplete');
        assert.ok(
          vVoid.missingEvidence.some(m => m.code === 'voided_lot_missing_void_date' && m.severity === 'blocking'),
          'Expected blocking voided_lot_missing_void_date evidence'
        );

        const c3 = await getPeriodChecklist(tx, companyId, p3Id, actor);
        const task = c3.tasks.find(t => t.task_key === 'inventory_subledger_ties')!;
        assert.equal(task.status, 'pending', 'Blocking missing evidence must keep close task pending');
        assert.equal((task.evidence_json as any).valuationScope, 'historical_reconstructed_incomplete');

        // Case B: stock-managed item with historical movements and no covering lot
        const rev4000 = await tx.query<{ id: number }>(
          `SELECT id FROM accounts WHERE company_id = $1 AND code = '4000' LIMIT 1`,
          [companyId]
        );
        const uncovIt = await tx.query<{ id: number }>(
          `INSERT INTO inventory_items (
             company_id, sku, name, item_type, is_stock_managed,
             unit_cost, avg_cost, sales_price, on_hand,
             asset_account_id, cogs_account_id, income_account_id
           ) VALUES ($1, 'HIST-UNCOV', 'Uncovered Item', 'raw_material', TRUE, 5, 5, 0, 20, $2, $3, $4)
           RETURNING id`,
          [companyId, inv1200Id, cogs5000Id, Number(rev4000.rows[0].id)]
        );
        const uncovId = Number(uncovIt.rows[0].id);
        await tx.query(
          `INSERT INTO inventory_movements (
             company_id, item_id, movement_at, movement_type, quantity_delta,
             unit_cost, balance_qty, balance_avg_cost, source_type, source_id
           ) VALUES ($1, $2, '2030-03-15T10:00:00Z', 'purchase', 20, 5, 20, 5, 'manual', 1)`,
          [companyId, uncovId]
        );
        const vUncov = await getHistoricalFifoSubledgerValuation(tx, companyId, '2030-03-31', { itemId: uncovId });
        assert.equal(vUncov.hasBlockingGaps, true);
        assert.equal(vUncov.totalSubledgerValue, '0.0000', 'Uncovered movements must not be silently estimated');
        assert.ok(
          vUncov.missingEvidence.some(m => m.code === 'stock_item_without_lot_layers' && m.severity === 'blocking')
        );

        // Case C: lot balance reconstructed below zero (backdated allocation before later receipt)
        assert.ok(lot1Id > 0);
        const negIt = await tx.query<{ id: number }>(
          `INSERT INTO inventory_items (
             company_id, sku, name, item_type, is_stock_managed,
             unit_cost, avg_cost, sales_price, on_hand,
             asset_account_id, cogs_account_id, income_account_id
           ) VALUES ($1, 'HIST-NEG', 'Negative Recon Item', 'raw_material', TRUE, 10, 10, 0, 10, $2, $3, $4)
           RETURNING id`,
          [companyId, inv1200Id, cogs5000Id, Number(rev4000.rows[0].id)]
        );
        const negId = Number(negIt.rows[0].id);
        const negLot = await createLotOnReceipt(tx, companyId, actor, {
          itemId: negId,
          quantityBase: '10.000000',
          unitCostBase: '10.000000',
          sourceType: 'opening_balance',
          sourceId: 50,
          receiptAt: '2030-03-10T08:00:00Z',
          location: 'Main',
        });
        assert.ok(negLot, 'Expected negative-test lot to be created');
        await tx.query(
          `INSERT INTO inventory_lot_allocations (
             company_id, lot_id, item_id, qty_base, lot_unit_cost_base, extended_cost,
             source_type, source_id, allocated_at
           ) VALUES ($1, $2, $3, -15.000000, 10.000000, -150.0000, 'manual_test', 1, '2030-03-12T08:00:00Z')`,
          [companyId, negLot.id, negId]
        );
        const vNeg = await getHistoricalFifoSubledgerValuation(tx, companyId, '2030-03-31', { itemId: negId });
        assert.equal(vNeg.hasBlockingGaps, true);
        assert.ok(
          vNeg.missingEvidence.some(m => m.code === 'negative_reconstructed_lot_balance' && m.severity === 'blocking')
        );
      });
      return 'voided lot, uncovered movements, and negative reconstructed balance all surfaced as blocking';
    });
  } finally {
    await db.close();
    fs.rmSync(tmpAttachDir, { recursive: true, force: true });
  }

  const passed = results.filter(r => r.passed).length;
  const failed = results.length - passed;
  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
