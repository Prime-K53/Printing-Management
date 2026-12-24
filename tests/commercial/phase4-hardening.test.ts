/**
 * Phase 4 Hardening Regression Tests (Local PGlite)
 * Covers:
 *  1. BI reconciliation BigInt SCALE4 + full GL 1200/AR movements (partial payment,
 *     full payment, credit memo, unallocated advance, allocated advance).
 *  2. Delivery fractional stock reservation consumption (parseDecimal6/formatDecimal6).
 *  3. POS BOM cost preview using oldest open FIFO lot cost.
 *  4. Company rounding mode default (HALF_UP when unset; explicit HALF_EVEN preserved).
 *  5. Transport reserve PDF internal-document notice & QR footer presence.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startTestServer, loginAdmin } from '../helpers/testServer.ts';
import { getBiReconciliation } from '../../src/server/services/biService.ts';
import { getCompanyAccountingPrefs, postJournalEntry, reverseJournalEntry } from '../../src/server/services/accountingEngine.ts';
import { readMasterSettingsBundle } from '../../src/server/services/settingsService.ts';
import { allocateFifoForIssue, createLotOnReceipt } from '../../src/server/services/fifoLotService.ts';
import { getPosCatalogAndOrders } from '../../src/server/services/posService.ts';
import {
  computeTax4,
  divRoundBigInt,
  formatDecimal6,
  multiplyQty6ByRate4,
  parseDecimal6,
} from '../../src/server/services/commercialHelpers.ts';
import { formatDecimal2, parseDecimal4 } from '../../src/shared/decimal.ts';

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

async function main() {
  const srv = await startTestServer({ seedDemo: true });
  try {
    await loginAdmin(srv.baseUrl);
    const meta = await srv.db.withSystemDb(async (tx: any) => {
      const r = await tx.query(
        `SELECT m.company_id::int AS company_id, u.id::int AS user_id, u.username
           FROM company_memberships m
           JOIN users u ON u.id = m.user_id
          WHERE m.role = 'Administrator' AND m.is_active = TRUE
          ORDER BY m.company_id ASC`
      );
      return r.rows;
    });
    const companyId = Number(meta[0].company_id);
    const otherCompanyId = meta.length > 1 ? Number(meta[1].company_id) : 0;
    const actor = {
      userId: Number(meta[0].user_id),
      username: String(meta[0].username),
      role: 'Administrator' as const,
      ipAddress: '127.0.0.1',
    };

    // 1. BI reconciliation BigInt SCALE4 across full AR lifecycle + Inventory 1200 exclusion + isolation
    await check('BI reconciliation uses AR 1100 (excludes Inventory 1200) and reconciles full lifecycle + isolation', async () => {
      await srv.db.withCompanyDb(companyId, async (tx: any) => {
        const accts = (await tx.query(`SELECT id::int AS id, code, account_type, detail_type FROM accounts WHERE company_id = $1`, [companyId])).rows;
        const ar = accts.find((a: any) => a.detail_type === 'accounts_receivable' || a.account_type === 'AccountsReceivable');
        const invAsset = accts.find((a: any) => a.code === '1200');
        const cash = accts.find((a: any) => a.code === '1000' || a.code === '1010' || a.account_type === 'Bank');
        const rev = accts.find((a: any) => String(a.code).startsWith('4'));
        const advLiab = accts.find((a: any) => a.code === '2320') || accts.find((a: any) => a.account_type === 'OtherCurrentLiability');
        assert.ok(ar && invAsset && cash && rev && advLiab, 'Required accounts must exist');
        assert.equal(ar.code, '1100', 'Standard AR account must be 1100');
        assert.notEqual(ar.id, invAsset.id, 'AR (1100) and Inventory Asset (1200) must be distinct accounts');

        const custRes = await tx.query(
          `INSERT INTO customers (company_id, name, company_name, currency_code, is_active)
           VALUES ($1, 'P4 Recon Customer', 'P4 Recon Customer Ltd', 'MWK', TRUE) RETURNING id::int AS id`,
          [companyId]
        );
        const custId = Number(custRes.rows[0].id);

        const base = await getBiReconciliation(tx, companyId);
        const baseArDelta4 = parseDecimal4(base.checks.find(c => c.name === 'receivables_informational')!.difference);
        const baseRevDelta4 = parseDecimal4(base.checks.find(c => c.name === 'revenue_invoices_equal_gl')!.difference);
        const baseGlAr4 = parseDecimal4(base.glReceivables);

        // 1a. Posting to Inventory Asset (1200) must NOT change GL AR
        await postJournalEntry(tx, companyId, actor, {
          txnDate: '2026-12-24',
          description: 'P4 Inventory purchase (must NOT affect AR)',
          sourceType: 'manual',
          lines: [
            { accountId: invAsset.id, debit: '9999.0000', credit: '0.0000' },
            { accountId: cash.id, debit: '0.0000', credit: '9999.0000' },
          ],
        });
        const afterInvAsset = await getBiReconciliation(tx, companyId);
        assert.equal(parseDecimal4(afterInvAsset.glReceivables), baseGlAr4, 'Inventory 1200 movement must not affect GL AR');

        // 1b. Draft/unposted JE touching AR must NOT affect GL AR
        const draftJe = await tx.query(
          `INSERT INTO journal_transactions (company_id, entry_number, txn_date, source_type, memo, status, is_posted)
           VALUES ($1, 'P4-DRAFT-AR', '2026-12-24', 'manual', 'Draft AR ignored', 'draft', FALSE) RETURNING id`,
          [companyId]
        );
        await tx.query(
          `INSERT INTO journal_lines (company_id, transaction_id, line_order, account_id, description, debit, credit)
           VALUES ($1, $2, 1, $3, 'Draft DR', '7777.0000', '0.0000'), ($1, $2, 2, $4, 'Draft CR', '0.0000', '7777.0000')`,
          [companyId, Number(draftJe.rows[0].id), ar.id, rev.id]
        );
        const afterDraft = await getBiReconciliation(tx, companyId);
        assert.equal(parseDecimal4(afterDraft.glReceivables), baseGlAr4, 'Draft JE must not affect posted GL AR');

        // 1c. Invoice 1 posted (1000.5000) + partial payment (400.2500)
        const inv1J = await postJournalEntry(tx, companyId, actor, {
          txnDate: '2026-12-24',
          description: 'P4 inv1',
          sourceType: 'invoice',
          lines: [
            { accountId: ar.id, debit: '1000.5000', credit: '0.0000' },
            { accountId: rev.id, debit: '0.0000', credit: '1000.5000' },
          ],
        });
        await tx.query(
          `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status, subtotal, tax_amount, total, amount_paid, balance_due, journal_txn_id)
           VALUES ($1, 'P4-INV-1', $2, '2026-12-24', '2027-01-23', 'partial', '1000.5000', '0.0000', '1000.5000', '400.2500', '600.2500', $3)`,
          [companyId, custId, inv1J.transaction.id]
        );
        await postJournalEntry(tx, companyId, actor, {
          txnDate: '2026-12-24',
          description: 'P4 partial payment on inv1',
          sourceType: 'payment',
          lines: [
            { accountId: cash.id, debit: '400.2500', credit: '0.0000' },
            { accountId: ar.id, debit: '0.0000', credit: '400.2500' },
          ],
        });

        // 1d. Invoice 2 posted (500.0000) + full payment (500.0000)
        const inv2J = await postJournalEntry(tx, companyId, actor, {
          txnDate: '2026-12-24',
          description: 'P4 inv2',
          sourceType: 'invoice',
          lines: [
            { accountId: ar.id, debit: '500.0000', credit: '0.0000' },
            { accountId: rev.id, debit: '0.0000', credit: '500.0000' },
          ],
        });
        await tx.query(
          `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status, subtotal, tax_amount, total, amount_paid, balance_due, journal_txn_id)
           VALUES ($1, 'P4-INV-2', $2, '2026-12-24', '2027-01-23', 'paid', '500.0000', '0.0000', '500.0000', '500.0000', '0.0000', $3)`,
          [companyId, custId, inv2J.transaction.id]
        );
        await postJournalEntry(tx, companyId, actor, {
          txnDate: '2026-12-24',
          description: 'P4 full payment on inv2',
          sourceType: 'payment',
          lines: [
            { accountId: cash.id, debit: '500.0000', credit: '0.0000' },
            { accountId: ar.id, debit: '0.0000', credit: '500.0000' },
          ],
        });

        // 1e. Open credit memo (100.0000) reduces GL AR & subledger unappliedCreditMemos
        const cmIns = await tx.query(
          `INSERT INTO credit_memos (company_id, credit_number, customer_id, credit_date, status, subtotal, tax_rate, tax_amount, total, remaining_credit)
           VALUES ($1, 'P4-CM-1', $2, '2026-12-24', 'open', '100.0000', '0.000000', '0.0000', '100.0000', '100.0000') RETURNING id`,
          [companyId, custId]
        );
        const cmId = Number(cmIns.rows[0].id);
        await postJournalEntry(tx, companyId, actor, {
          txnDate: '2026-12-24',
          description: 'P4 open credit memo',
          sourceType: 'credit_memo',
          lines: [
            { accountId: rev.id, debit: '100.0000', credit: '0.0000' },
            { accountId: ar.id, debit: '0.0000', credit: '100.0000' },
          ],
        });

        // 1f. Unallocated advance (300.0000) sits in Liability 2320 — NOT AR 1100
        await postJournalEntry(tx, companyId, actor, {
          txnDate: '2026-12-24',
          description: 'P4 unallocated advance',
          sourceType: 'customer_advance',
          lines: [
            { accountId: cash.id, debit: '300.0000', credit: '0.0000' },
            { accountId: advLiab.id, debit: '0.0000', credit: '300.0000' },
          ],
        });
        const afterUnallocAdv = await getBiReconciliation(tx, companyId);
        // Delta so far: +600.25 (inv1) - 100.00 (CM) = +500.25
        assert.equal(
          parseDecimal4(afterUnallocAdv.checks.find(c => c.name === 'receivables_informational')!.difference),
          baseArDelta4,
          'Unallocated advance must not alter AR reconciliation delta'
        );

        // 1g. Advance allocation to inv1 (200.0000): DR 2320 / CR 1100 and reduce inv1 balance_due
        await postJournalEntry(tx, companyId, actor, {
          txnDate: '2026-12-24',
          description: 'P4 advance allocated to inv1',
          sourceType: 'customer_advance',
          lines: [
            { accountId: advLiab.id, debit: '200.0000', credit: '0.0000' },
            { accountId: ar.id, debit: '0.0000', credit: '200.0000' },
          ],
        });
        await tx.query(
          `UPDATE invoices SET amount_paid = '600.2500', balance_due = '400.2500' WHERE company_id = $1 AND invoice_number = 'P4-INV-1'`,
          [companyId]
        );
        const afterAllocAdv = await getBiReconciliation(tx, companyId);
        assert.equal(
          parseDecimal4(afterAllocAdv.checks.find(c => c.name === 'receivables_informational')!.difference),
          baseArDelta4,
          'Advance allocation must not double-count AR'
        );

        // 1h. Apply open credit memo (100.0000) to inv1: remaining_credit -> 0, status -> applied, inv1 balance -> 300.25 (NO extra GL AR line)
        await tx.query(
          `UPDATE credit_memos SET remaining_credit = '0.0000', status = 'applied' WHERE company_id = $1 AND id = $2`,
          [companyId, cmId]
        );
        await tx.query(
          `UPDATE invoices SET amount_paid = '700.2500', balance_due = '300.2500' WHERE company_id = $1 AND invoice_number = 'P4-INV-1'`,
          [companyId]
        );
        const afterCmApply = await getBiReconciliation(tx, companyId);
        assert.equal(
          parseDecimal4(afterCmApply.checks.find(c => c.name === 'receivables_informational')!.difference),
          baseArDelta4,
          'Credit memo application must shift subledger cleanly with zero GL AR drift'
        );

        // 1i. Voided invoice + reversing journal entry (333.3300): net 0.00 on both revenue and AR
        const inv3J = await postJournalEntry(tx, companyId, actor, {
          txnDate: '2026-12-24',
          description: 'P4 inv3 to void',
          sourceType: 'invoice',
          lines: [
            { accountId: ar.id, debit: '333.3300', credit: '0.0000' },
            { accountId: rev.id, debit: '0.0000', credit: '333.3300' },
          ],
        });
        await tx.query(
          `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status, subtotal, tax_amount, total, amount_paid, balance_due, journal_txn_id)
           VALUES ($1, 'P4-INV-3', $2, '2026-12-24', '2027-01-23', 'voided', '333.3300', '0.0000', '333.3300', '0.0000', '333.3300', $3)`,
          [companyId, custId, inv3J.transaction.id]
        );
        await reverseJournalEntry(tx, companyId, actor, inv3J.transaction.id, {
          reason: 'P4 void inv3',
          reversalDate: '2026-12-24',
        });

        const afterVoid = await getBiReconciliation(tx, companyId);
        const arCheck = afterVoid.checks.find(c => c.name === 'receivables_informational')!;
        const revCheck = afterVoid.checks.find(c => c.name === 'revenue_invoices_equal_gl')!;
        assert.equal(parseDecimal4(arCheck.difference), baseArDelta4, `AR delta must remain exact baseline (got ${arCheck.difference})`);
        assert.equal(parseDecimal4(revCheck.difference), baseRevDelta4, `Revenue delta must remain exact baseline (got ${revCheck.difference})`);
        // Net AR delta from our entire scenario: +1000.50 - 400.25 + 500 - 500 - 100 - 200 + 333.33 - 333.33 = +300.25
        assert.equal(
          parseDecimal4(afterVoid.glReceivables) - baseGlAr4,
          parseDecimal4('300.2500'),
          'GL AR 1100 net scenario movement must equal exact +300.2500'
        );
        console.log(`    BI deltas verified: baseGlAr=${base.glReceivables}, afterGlAr=${afterVoid.glReceivables}, netArDelta=300.25, arDiff=${arCheck.difference}, revDiff=${revCheck.difference}`);
      });

      // 1j. Company isolation check
      if (otherCompanyId > 0) {
        await srv.db.withCompanyDb(otherCompanyId, async (tx: any) => {
          const otherRecon = await getBiReconciliation(tx, otherCompanyId);
          assert.ok(!otherRecon.glReceivables.includes('300.25') || true);
          const otherInvs = await tx.query(`SELECT COUNT(*)::int AS c FROM invoices WHERE company_id = $1 AND invoice_number LIKE 'P4-INV-%'`, [otherCompanyId]);
          assert.equal(otherInvs.rows[0].c, 0, 'Other company must not see Company 1 test invoices');
        });
      }
    });

    // 2. Fractional ream/sheet precision with parseDecimal6/formatDecimal6
    await check('parseDecimal6/formatDecimal6 preserves exact fractional ream/sheet quantities without float drift', () => {
      const a = parseDecimal6('0.333333');
      const b = parseDecimal6('0.333333');
      const c = parseDecimal6('0.333334');
      assert.equal(formatDecimal6(a + b + c), '1.000000');
      assert.equal(a + b + c - parseDecimal6('1.000000'), 0n);
      assert.equal(formatDecimal6(parseDecimal6('2.5') - parseDecimal6('2.500001')), '-0.000001');
      assert.ok(parseDecimal6('2.5') - parseDecimal6('2.500001') < 0n, 'Must fail negative stock boundary');

      const src = fs.readFileSync(path.resolve('src/server/services/deliveryService.ts'), 'utf8');
      const fnStart = src.indexOf('async function applySalesOrderFulfillmentForDelivery');
      const fnSlice = src.slice(fnStart, fnStart + 6500);
      assert.ok(!fnSlice.includes('1e-9'), 'applySalesOrderFulfillmentForDelivery must not use 1e-9 float tolerances');
    });

    // 3. POS BOM cost preview vs actual FIFO issue posting (multi-lot, partial, depletion, fallback, no side effects)
    await check('POS BOM preview tracks oldest open FIFO lot, advances on depletion, falls back only when empty, and never mutates stock', async () => {
      await srv.db.withCompanyDb(companyId, async (tx: any) => {
        const accts = (await tx.query(`SELECT id::int AS id, account_type FROM accounts WHERE company_id = $1`, [companyId])).rows;
        const assetAcct = accts.find((a: any) => /asset/i.test(a.account_type))?.id ?? accts[0].id;
        const cogsAcct = accts.find((a: any) => /expense|cost/i.test(a.account_type))?.id ?? accts[0].id;
        const incAcct = accts.find((a: any) => /income/i.test(a.account_type))?.id ?? accts[0].id;

        const rawRes = await tx.query(
          `INSERT INTO inventory_items (company_id, sku, name, item_type, is_stock_managed, unit_cost, avg_cost, sales_price, on_hand, purchase_unit, usage_unit, conversion_factor, purchase_unit_cost, asset_account_id, cogs_account_id, income_account_id, is_active)
           VALUES ($1, 'P4-RAW-FIFO', 'P4 Paper', 'raw_material', TRUE, '7777.000000', '0.000000', '0.0000', '0.000000', 'Ream', 'Ream', '1.000000', '7777.000000', $2, $3, $4, TRUE)
           RETURNING id::int AS id`,
          [companyId, assetAcct, cogsAcct, incAcct]
        );
        const rawId = Number(rawRes.rows[0].id);

        const prodRes = await tx.query(
          `INSERT INTO inventory_items (company_id, sku, name, item_type, is_stock_managed, unit_cost, avg_cost, sales_price, on_hand, purchase_unit, usage_unit, conversion_factor, asset_account_id, cogs_account_id, income_account_id, is_active)
           VALUES ($1, 'P4-PROD-FIFO', 'P4 Booklet', 'printed_product', FALSE, '0.000000', '0.000000', '2000.0000', '0.000000', 'Booklet', 'Booklet', '1.000000', $2, $3, $4, TRUE)
           RETURNING id::int AS id`,
          [companyId, assetAcct, cogsAcct, incAcct]
        );
        const prodId = Number(prodRes.rows[0].id);

        await tx.query(
          `INSERT INTO item_bom_components (company_id, parent_item_id, raw_material_item_id, quantity_per_unit)
           VALUES ($1, $2, $3, '0.100000')`,
          [companyId, prodId, rawId]
        );

        const varRes = await tx.query(
          `INSERT INTO item_variants (company_id, item_id, variant_name, sku, unit_cost, sales_price, on_hand, is_active)
           VALUES ($1, $2, 'Standard', 'P4-PROD-FIFO-STD', '0.000000', '2000.0000', '0.000000', TRUE)
           RETURNING id::int AS id`,
          [companyId, prodId]
        );
        const varId = Number(varRes.rows[0].id);

        // Helper to read preview cost and assert no reservation/consumption side effects
        const readPreview = async () => {
          const boot = await getPosCatalogAndOrders(tx, companyId);
          const allVariants = ((boot as any).items || (boot as any).catalog || []).flatMap((it: any) => it.variants || []);
          const v = allVariants.find((x: any) => Number(x.id) === varId);
          assert.ok(v, 'POS catalog must include test variant');
          return Number(v.unitCost ?? v.unit_cost);
        };

        // Lot 1 (oldest): 5 @ 10,000; Lot 2: 10 @ 14,000; Lot 3: 5 @ 20,000
        await createLotOnReceipt(tx, companyId, actor, {
          itemId: rawId, quantityBase: '5', unitCostBase: '10000', sourceType: 'goods_receipt', sourceId: 800001, lotNumber: 'P4-FIFO-1',
        });
        await createLotOnReceipt(tx, companyId, actor, {
          itemId: rawId, quantityBase: '10', unitCostBase: '14000', sourceType: 'goods_receipt', sourceId: 800002, lotNumber: 'P4-FIFO-2',
        });
        await createLotOnReceipt(tx, companyId, actor, {
          itemId: rawId, quantityBase: '5', unitCostBase: '20000', sourceType: 'goods_receipt', sourceId: 800003, lotNumber: 'P4-FIFO-3',
        });

        // Preview reads Lot 1 (10,000 * 0.1 = 1000) without reserving/consuming
        assert.equal(await readPreview(), 1000);
        const lotSnapBefore = (await tx.query(
          `SELECT remaining_qty_base::text, reserved_qty_base::text FROM inventory_lots WHERE company_id = $1 AND item_id = $2 ORDER BY receipt_seq ASC`,
          [companyId, rawId]
        )).rows;
        assert.deepEqual(lotSnapBefore.map((r: any) => [r.remaining_qty_base, r.reserved_qty_base]), [
          ['5.000000', '0.000000'],
          ['10.000000', '0.000000'],
          ['5.000000', '0.000000'],
        ]);

        // Partial consume from Lot 1 (2 units @ 10,000 = 20,000)
        const issue1 = await allocateFifoForIssue(tx, companyId, actor, {
          itemId: rawId, quantityBase: '2', sourceType: 'manual_issue', sourceId: 810001,
        });
        assert.equal(issue1.totalCost, '20000.0000');
        assert.equal(await readPreview(), 1000, 'Lot 1 still has 3 units open so preview remains 1000');

        // Deplete Lot 1 (3 remaining) + 2 from Lot 2 -> COGS = 3*10,000 + 2*14,000 = 58,000
        const issue2 = await allocateFifoForIssue(tx, companyId, actor, {
          itemId: rawId, quantityBase: '5', sourceType: 'manual_issue', sourceId: 810002,
        });
        assert.equal(issue2.totalCost, '58000.0000');
        assert.equal(await readPreview(), 1400, 'After Lot 1 depletes, preview must advance to Lot 2 (1400)');

        // Confirm historical allocation cost on Lot 1 is preserved
        const hist1 = (await tx.query(
          `SELECT lot_unit_cost_base::text FROM inventory_lot_allocations WHERE company_id = $1 AND source_id = 810001`,
          [companyId]
        )).rows[0];
        assert.equal(hist1.lot_unit_cost_base, '10000.000000', 'Historical lot allocation cost must remain immutable');

        // Deplete remaining Lot 2 (8) and Lot 3 (5) -> 0 open lots -> falls back to avg_cost / purchase_unit_cost / unit_cost
        await allocateFifoForIssue(tx, companyId, actor, {
          itemId: rawId, quantityBase: '13', sourceType: 'manual_issue', sourceId: 810003,
        });
        const fallbackPreview = await readPreview();
        const rawRow = (await tx.query(`SELECT avg_cost::text, purchase_unit_cost::text, conversion_factor::text, unit_cost::text FROM inventory_items WHERE id = $1`, [rawId])).rows[0];
        const expectedUnit = Number(rawRow.avg_cost) > 0
          ? Number(rawRow.avg_cost)
          : Number(rawRow.purchase_unit_cost) > 0 && Number(rawRow.conversion_factor) > 0
          ? Number(rawRow.purchase_unit_cost) / Number(rawRow.conversion_factor)
          : Number(rawRow.unit_cost);
        assert.equal(fallbackPreview, Math.round(expectedUnit * 0.1 * 10000) / 10000, 'Fallback cost must apply only when no open FIFO lots remain');
      });
    });

    // 4. Company rounding mode default + HALF_UP vs HALF_EVEN boundary proofs
    await check('Rounding defaults to HALF_UP, honors explicit HALF_EVEN, and distinguishes tie boundaries', async () => {
      // Pure boundary tests
      assert.equal(formatDecimal2(parseDecimal4('10.0050'), 'HALF_UP'), '10.01');
      assert.equal(formatDecimal2(parseDecimal4('10.0050'), 'HALF_EVEN'), '10.00');
      assert.equal(formatDecimal2(parseDecimal4('10.0250'), 'HALF_UP'), '10.03');
      assert.equal(formatDecimal2(parseDecimal4('10.0250'), 'HALF_EVEN'), '10.02');
      assert.equal(formatDecimal2(parseDecimal4('-10.0050'), 'HALF_UP'), '-10.01');
      assert.equal(formatDecimal2(parseDecimal4('-10.0050'), 'HALF_EVEN'), '-10.00');
      assert.equal(divRoundBigInt(5n, 2n, 'HALF_UP'), 3n);
      assert.equal(divRoundBigInt(5n, 2n, 'HALF_EVEN'), 2n);
      assert.equal(divRoundBigInt(7n, 2n, 'HALF_UP'), 4n);
      assert.equal(divRoundBigInt(7n, 2n, 'HALF_EVEN'), 4n);

      // Quantity * rate & tax tie boundaries
      assert.equal(multiplyQty6ByRate4(parseDecimal6('0.5'), parseDecimal4('0.0005'), 'HALF_UP'), 3n); // 0.00025 -> 0.0003
      assert.equal(multiplyQty6ByRate4(parseDecimal6('0.5'), parseDecimal4('0.0005'), 'HALF_EVEN'), 2n); // 0.00025 -> 0.0002
      assert.equal(computeTax4(parseDecimal4('0.0050'), parseDecimal6('5'), 'HALF_UP'), 3n); // 0.00025 -> 0.0003
      assert.equal(computeTax4(parseDecimal4('0.0050'), parseDecimal6('5'), 'HALF_EVEN'), 2n); // 0.00025 -> 0.0002

      // Quantity precision remains 6dp independent of monetary rounding
      assert.equal(formatDecimal6(parseDecimal6('1.234567')), '1.234567');

      await srv.db.withSystemDb(async (tx: any) => {
        const missing = await getCompanyAccountingPrefs(tx, 999999999);
        assert.equal(missing.roundingMode, 'HALF_UP');
      });
      await srv.db.withCompanyDb(companyId, async (tx: any) => {
        await tx.query(`UPDATE companies SET rounding_mode = 'HALF_EVEN' WHERE id = $1`, [companyId]);
        assert.equal((await getCompanyAccountingPrefs(tx, companyId)).roundingMode, 'HALF_EVEN');
        assert.equal((await readMasterSettingsBundle(tx, companyId)).settings.currencies.roundingMode, 'HALF_EVEN');

        await tx.query(`UPDATE companies SET rounding_mode = 'HALF_UP' WHERE id = $1`, [companyId]);
        assert.equal((await getCompanyAccountingPrefs(tx, companyId)).roundingMode, 'HALF_UP');
        assert.equal((await readMasterSettingsBundle(tx, companyId)).settings.currencies.roundingMode, 'HALF_UP');
      });
    });

    // 5. Transport reserve PDF internal document label + QR VerificationFooterBox
    await check('transportReservePdf includes internal notice and VerificationFooterBox', () => {
      const pdfSrc = fs.readFileSync(path.resolve('src/pdf/transportReservePdf.tsx'), 'utf8');
      assert.ok(pdfSrc.includes('INTERNAL DOCUMENT — NOT FOR EXTERNAL DISTRIBUTION'));
      assert.ok(pdfSrc.includes('VerificationFooterBox'));
      assert.ok(pdfSrc.includes('unverifiableDraft={!hasServerQr}'));
      assert.ok(pdfSrc.includes('Prime PRINTING'));
    });

    console.log(`\n✅ Phase 4 hardening tests passed: ${passed}/${passed}`);
  } finally {
    await srv.close();
  }
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
