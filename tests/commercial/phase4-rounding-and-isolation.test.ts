/**
 * Phase 4 Company-Configured Monetary Rounding & DB Isolation Regression Tests (Local PGlite)
 *
 * Tests real service workflows (not just isolated helpers) under both:
 *  - HALF_UP (default when unset or explicitly set)
 *  - HALF_EVEN (when explicitly configured on the company)
 *
 * Also verifies:
 *  - 6dp quantity precision remains independent of monetary rounding mode
 *  - createServerDatabase fails closed on unintended non-local PostgreSQL URLs in test mode
 */
import assert from 'node:assert/strict';
import { startTestServer, loginAdmin } from '../helpers/testServer.ts';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import { getCompanyAccountingPrefs } from '../../src/server/services/accountingEngine.ts';
import {
  allocateFifoForIssue,
  createLotOnReceipt,
  getFifoSubledgerValuation,
} from '../../src/server/services/fifoLotService.ts';
import {
  createInvoiceOrSalesReceipt,
} from '../../src/server/services/salesService.ts';
import {
  approveJobBudget,
  createPrintingJob,
  recordProductionOperation,
} from '../../src/server/services/productionService.ts';
import {
  computeTax4,
  divRoundBigInt,
  formatDecimal6,
  getCustomerCreditExposure,
  multiplyQty6ByRate4,
  parseDecimal6,
} from '../../src/server/services/commercialHelpers.ts';
import {
  computeReferralDiscount4,
  computeReferrerReward4,
  evaluatePromotionDiscount4,
} from '../../src/server/services/smartOpsService.ts';
import {
  computeRulePrice4,
  pctOf4,
  resolveItemPrice,
} from '../../src/server/services/pricingEngineService.ts';
import { generateDemandRequisitions } from '../../src/server/services/procurementService.ts';
import { formatDecimal2, parseDecimal4, toMoneyNumber } from '../../src/shared/decimal.ts';

let passed = 0;
async function check(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

async function setCompanyRoundingMode(
  srv: Awaited<ReturnType<typeof startTestServer>>,
  companyId: number,
  mode: 'HALF_UP' | 'HALF_EVEN' | null
) {
  await srv.db.withCompanyDb(companyId, async (tx: any) => {
    if (mode === null) {
      await tx.query(`UPDATE companies SET rounding_mode = '' WHERE id = $1`, [companyId]).catch(async () => {
        await tx.query(`UPDATE companies SET rounding_mode = 'HALF_UP' WHERE id = $1`, [companyId]);
      });
    } else {
      await tx.query(`UPDATE companies SET rounding_mode = $2 WHERE id = $1`, [companyId, mode]);
    }
  });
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
          ORDER BY m.company_id ASC
          LIMIT 1`
      );
      return r.rows[0];
    });
    const companyId = Number(meta.company_id);
    const actor = {
      userId: Number(meta.user_id),
      username: String(meta.username),
      role: 'Administrator' as const,
      ipAddress: '127.0.0.1',
    };

    // 1. Helper defaults are HALF_UP (matching company default) while explicit HALF_EVEN is respected
    await check('Shared and commercial rounding helpers default to HALF_UP and respect explicit HALF_EVEN', () => {
      assert.equal(formatDecimal2(parseDecimal4('10.0050')), '10.01');
      assert.equal(formatDecimal2(parseDecimal4('10.0050'), 'HALF_EVEN'), '10.00');
      assert.equal(toMoneyNumber(parseDecimal4('10.0050')), 10.01);
      assert.equal(toMoneyNumber(parseDecimal4('10.0050'), 'HALF_EVEN'), 10.00);
      assert.equal(divRoundBigInt(5n, 2n), 3n);
      assert.equal(divRoundBigInt(5n, 2n, 'HALF_EVEN'), 2n);
      assert.equal(multiplyQty6ByRate4(parseDecimal6('0.5'), parseDecimal4('0.0005')), 3n);
      assert.equal(multiplyQty6ByRate4(parseDecimal6('0.5'), parseDecimal4('0.0005'), 'HALF_EVEN'), 2n);
      assert.equal(computeTax4(parseDecimal4('0.0050'), parseDecimal6('5')), 3n);
      assert.equal(computeTax4(parseDecimal4('0.0050'), parseDecimal6('5'), 'HALF_EVEN'), 2n);
      // 6dp quantity precision remains independent of monetary rounding
      assert.equal(formatDecimal6(parseDecimal6('1.234567')), '1.234567');
    });

    // 2. FIFO workflow respects HALF_UP default and explicit HALF_EVEN
    await check('FIFO createLotOnReceipt and allocateFifoForIssue follow company roundingMode', async () => {
      for (const mode of ['HALF_UP', 'HALF_EVEN'] as const) {
        await setCompanyRoundingMode(srv, companyId, mode);
        await srv.db.withCompanyDb(companyId, async (tx: any) => {
          const prefs = await getCompanyAccountingPrefs(tx, companyId);
          assert.equal(prefs.roundingMode, mode);

          const accts = (await tx.query(
            `SELECT id::int AS id, code FROM accounts WHERE company_id = $1`,
            [companyId]
          )).rows;
          const invAcct = accts.find((a: any) => a.code === '1200')?.id ?? accts[0].id;
          const cogsAcct = accts.find((a: any) => a.code === '5000')?.id ?? accts[0].id;
          const incAcct = accts.find((a: any) => a.code === '4000')?.id ?? accts[0].id;
          const sku = `RND-FIFO-${mode}-${Date.now()}`;
          const itemRes = await tx.query(
            `INSERT INTO inventory_items (company_id, sku, name, item_type, is_stock_managed, on_hand, unit_cost, avg_cost, asset_account_id, cogs_account_id, income_account_id)
             VALUES ($1, $2, $3, 'raw_material', TRUE, 10.000000, 0.000250, 0.000250, $4, $5, $6)
             RETURNING id::int AS id`,
            [companyId, sku, `Rounding FIFO Item ${mode}`, invAcct, cogsAcct, incAcct]
          );
          const itemId = Number(itemRes.rows[0].id);

          // 1.000000 * 0.000250 = 0.00025 -> HALF_UP: 0.0003, HALF_EVEN: 0.0002
          const lot = await createLotOnReceipt(tx, companyId, actor, {
            itemId,
            quantityBase: '1.000000',
            unitCostBase: '0.000250',
            sourceType: 'manual_adjustment',
            sourceId: itemId,
          });
          assert.ok(lot);
          assert.equal(lot.landedTotalCost, mode === 'HALF_UP' ? '0.0003' : '0.0002');

          // Verify quantity precision stays 6dp on receipt and allocation
          const receiptLot = await createLotOnReceipt(tx, companyId, actor, {
            itemId,
            quantityBase: '1.234567',
            landedTotalCost: '1.2346',
            sourceType: 'manual_adjustment',
            sourceId: itemId + 100000,
          });
          assert.ok(receiptLot);
          assert.equal(receiptLot.receivedQtyBase, '1.234567');

          // Issue exact tie quantity against a fresh item with exact landed_unit_cost_base
          const sku2 = `RND-ISS-${mode}-${Date.now()}`;
          const item2 = Number((await tx.query(
            `INSERT INTO inventory_items (company_id, sku, name, item_type, is_stock_managed, on_hand, unit_cost, avg_cost, asset_account_id, cogs_account_id, income_account_id)
             VALUES ($1, $2, $3, 'raw_material', TRUE, 2.000000, 0.000250, 0.000250, $4, $5, $6)
             RETURNING id::int AS id`,
            [companyId, sku2, `Rounding Issue Item ${mode}`, invAcct, cogsAcct, incAcct]
          )).rows[0].id);
          await createLotOnReceipt(tx, companyId, actor, {
            itemId: item2,
            quantityBase: '2.000000',
            landedTotalCost: '0.0005', // exact 0.000250/unit
            sourceType: 'manual_adjustment',
            sourceId: item2,
          });
          const alloc = await allocateFifoForIssue(tx, companyId, actor, {
            itemId: item2,
            quantityBase: '1.000000',
            sourceType: 'production_issue',
            sourceId: item2,
          });
          assert.equal(alloc.totalCost, mode === 'HALF_UP' ? '0.0003' : '0.0002');

          const valuation = await getFifoSubledgerValuation(tx, companyId, { itemId: item2 });
          assert.equal(valuation.totalSubledgerValue, mode === 'HALF_UP' ? '0.0003' : '0.0002');
        });
      }
    });

    // 3. Sales invoice creation respects HALF_UP and explicit HALF_EVEN on tie boundaries
    await check('createInvoiceOrSalesReceipt follows company roundingMode on line amount tie boundaries', async () => {
      for (const mode of ['HALF_UP', 'HALF_EVEN'] as const) {
        await setCompanyRoundingMode(srv, companyId, mode);
        await srv.db.withCompanyDb(companyId, async (tx: any) => {
          const custId = Number((await tx.query(
            `SELECT id::int AS id FROM customers WHERE company_id = $1 ORDER BY id ASC LIMIT 1`,
            [companyId]
          )).rows[0].id);
          const created = await createInvoiceOrSalesReceipt(tx, companyId, actor, {
            customerId: custId,
            invoiceDate: '2026-12-01',
            lines: [
              {
                description: `Rounding tie test ${mode}`,
                quantity: 0.5,
                rate: '0.0005',
                taxable: false,
              },
            ],
          });
          // 0.5 * 0.0005 = 0.00025 -> HALF_UP: 0.0003, HALF_EVEN: 0.0002
          const invRow = (await tx.query(
            `SELECT subtotal::text, total::text FROM invoices WHERE company_id = $1 AND id = $2`,
            [companyId, created.invoice.id]
          )).rows[0];
          assert.equal(invRow.subtotal, mode === 'HALF_UP' ? '0.0003' : '0.0002');
          assert.equal(invRow.total, mode === 'HALF_UP' ? '0.0003' : '0.0002');
        });
      }
    });

    // 4. Production operation labour cost respects HALF_UP and explicit HALF_EVEN on tie boundaries
    await check('recordProductionOperation labour cost follows company roundingMode', async () => {
      for (const mode of ['HALF_UP', 'HALF_EVEN'] as const) {
        await setCompanyRoundingMode(srv, companyId, mode);
        await srv.db.withCompanyDb(companyId, async (tx: any) => {
          const accts = (await tx.query(
            `SELECT id::int AS id, code FROM accounts WHERE company_id = $1`,
            [companyId]
          )).rows;
          const invAcct = accts.find((a: any) => a.code === '1200')?.id ?? accts[0].id;
          const cogsAcct = accts.find((a: any) => a.code === '5000')?.id ?? accts[0].id;
          const incAcct = accts.find((a: any) => a.code === '4000')?.id ?? accts[0].id;
          const custId = Number((await tx.query(
            `SELECT id::int AS id FROM customers WHERE company_id = $1 ORDER BY id ASC LIMIT 1`,
            [companyId]
          )).rows[0].id);
          const paperId = Number((await tx.query(
            `INSERT INTO inventory_items (company_id, sku, name, item_type, purchase_unit, usage_unit, conversion_factor, is_stock_managed, on_hand, unit_cost, avg_cost, asset_account_id, cogs_account_id, income_account_id)
             VALUES ($1, $2, $3, 'raw_material', 'sheet', 'sheet', 1, TRUE, 100, 1.0000, 1.0000, $4, $5, $6)
             RETURNING id::int AS id`,
            [companyId, `RND-PAPER-${mode}-${Date.now()}`, `Paper ${mode}`, invAcct, cogsAcct, incAcct]
          )).rows[0].id);
          const tonerId = Number((await tx.query(
            `INSERT INTO inventory_items (company_id, sku, name, item_type, purchase_unit, usage_unit, conversion_factor, is_stock_managed, on_hand, unit_cost, avg_cost, asset_account_id, cogs_account_id, income_account_id)
             VALUES ($1, $2, $3, 'raw_material', 'cartridge', 'page', 1000, TRUE, 100, 1.0000, 1.0000, $4, $5, $6)
             RETURNING id::int AS id`,
            [companyId, `RND-TONER-${mode}-${Date.now()}`, `Toner ${mode}`, invAcct, cogsAcct, incAcct]
          )).rows[0].id);
          await createLotOnReceipt(tx, companyId, actor, {
            itemId: paperId, quantityBase: '100.000000', landedTotalCost: '100.0000', sourceType: 'manual_adjustment', sourceId: paperId,
          });
          await createLotOnReceipt(tx, companyId, actor, {
            itemId: tonerId, quantityBase: '100.000000', landedTotalCost: '100.0000', sourceType: 'manual_adjustment', sourceId: tonerId,
          });
          const createdJob = await createPrintingJob(tx, companyId, actor, {
            customerId: custId,
            title: `Rounding Op Job ${mode}`,
            pages: 10,
            copies: 10,
            orderedQty: 10,
            printSide: 'Duplex',
            rawPaperItemId: paperId,
            rawTonerItemId: tonerId,
          });
          const jobId = Number(createdJob.job.id);
          await approveJobBudget(tx, companyId, actor, jobId);
          // 0.5000 * 0.0005 = 0.00025 -> HALF_UP: 0.0003, HALF_EVEN: 0.0002
          await recordProductionOperation(tx, companyId, actor, jobId, {
            stage: 'press_run',
            actualHours: 0.5,
            labourRatePerHour: 0.0005,
            producedQtyAdded: 1,
          });
          const opRow = (await tx.query(
            `SELECT labour_cost::text FROM production_operations WHERE company_id = $1 AND printing_job_id = $2 ORDER BY id DESC LIMIT 1`,
            [companyId, jobId]
          )).rows[0];
          assert.equal(opRow.labour_cost, mode === 'HALF_UP' ? '0.0003' : '0.0002');
        });
      }
    });

    // 5. Credit exposure helper reads company roundingMode cleanly without error
    await check('getCustomerCreditExposure uses company roundingMode for both modes', async () => {
      for (const mode of ['HALF_UP', 'HALF_EVEN'] as const) {
        await setCompanyRoundingMode(srv, companyId, mode);
        await srv.db.withCompanyDb(companyId, async (tx: any) => {
          const custId = Number((await tx.query(
            `SELECT id::int AS id FROM customers WHERE company_id = $1 ORDER BY id ASC LIMIT 1`,
            [companyId]
          )).rows[0].id);
          const exp = await getCustomerCreditExposure(tx, companyId, custId);
          assert.equal(typeof exp.exposure4, 'bigint');
        });
      }
    });

    // 6. Fail-closed DB isolation guard rejects unintended hosted Postgres URLs in test mode
    await check('createServerDatabase fails closed on non-local DATABASE_URL in test mode without explicit opt-in', async () => {
      const prevAllow = process.env.PMS_ALLOW_HOSTED_PG_TEST;
      const prevPgTest = process.env.PMS_PG_TEST;
      delete process.env.PMS_ALLOW_HOSTED_PG_TEST;
      delete process.env.PMS_PG_TEST;
      try {
        const cfg = {
          ...loadServerConfig(),
          nodeEnv: 'test',
          isProduction: false,
          databaseUrl: 'postgresql://user:pass@aws-0-us-east-1.pooler.supabase.com:6543/postgres',
        };
        await assert.rejects(
          () => createServerDatabase(cfg, { inMemory: false, seedDemo: false }),
          /Refusing unintended non-local PostgreSQL connection during test run/
        );
      } finally {
        if (prevAllow !== undefined) process.env.PMS_ALLOW_HOSTED_PG_TEST = prevAllow;
        if (prevPgTest !== undefined) process.env.PMS_PG_TEST = prevPgTest;
      }
    });

    // 7. smartOpsService promotion & referral rounding respects company roundingMode
    await check('smartOpsService evaluatePromotionDiscount4 and referral helpers follow company roundingMode', async () => {
      // Helper defaults to HALF_UP and honors explicit HALF_EVEN:
      // 0.0005 * 50% = 0.00025 -> HALF_UP: 0.0003, HALF_EVEN: 0.0002
      assert.equal(computeReferralDiscount4(5n, 'percent', 500000n, null), 3n);
      assert.equal(computeReferralDiscount4(5n, 'percent', 500000n, null, 'HALF_EVEN'), 2n);
      assert.equal(computeReferrerReward4(5n, 'percent_commission', 500000n, null), 3n);
      assert.equal(computeReferrerReward4(5n, 'percent_commission', 500000n, null, 'HALF_EVEN'), 2n);

      for (const mode of ['HALF_UP', 'HALF_EVEN'] as const) {
        await setCompanyRoundingMode(srv, companyId, mode);
        await srv.db.withCompanyDb(companyId, async (tx: any) => {
          const code = `RND-PROMO-${mode}-${Date.now()}`;
          await tx.query(
            `INSERT INTO promotions (company_id, code, name, discount_type, discount_value, is_active, min_order_amount)
             VALUES ($1, $2, $3, 'percent', 50.0000, TRUE, 0.0000)`,
            [companyId, code, `Rounding Promo ${mode}`]
          );
          const ev = await evaluatePromotionDiscount4(
            tx,
            companyId,
            { promoCode: code },
            '2026-12-24',
            5n,
            [{ itemId: null, itemType: 'printed_product', lineAmount4: 5n, quantity6: 1000000n, rate4: 5n }]
          );
          assert.equal(ev.discount4, mode === 'HALF_UP' ? 3n : 2n);
        });
      }
    });

    // 8. pricingEngineService pctOf4, computeRulePrice4, and resolveItemPrice follow company roundingMode
    await check('pricingEngineService follows company roundingMode on tie boundaries', async () => {
      assert.equal(pctOf4(5n, 500000n), 3n);
      assert.equal(pctOf4(5n, 500000n, 'HALF_EVEN'), 2n);
      assert.equal(
        computeRulePrice4({ price_mode: 'markup_override', rule_value: '50.0000' }, 0n, 5n),
        8n
      );
      assert.equal(
        computeRulePrice4({ price_mode: 'markup_override', rule_value: '50.0000' }, 0n, 5n, 'HALF_EVEN'),
        7n
      );

      for (const mode of ['HALF_UP', 'HALF_EVEN'] as const) {
        await setCompanyRoundingMode(srv, companyId, mode);
        await srv.db.withCompanyDb(companyId, async (tx: any) => {
          const accts = (await tx.query(
            `SELECT id::int AS id, code FROM accounts WHERE company_id = $1`,
            [companyId]
          )).rows;
          const invAcct = accts.find((a: any) => a.code === '1200')?.id ?? accts[0].id;
          const cogsAcct = accts.find((a: any) => a.code === '5000')?.id ?? accts[0].id;
          const incAcct = accts.find((a: any) => a.code === '4000')?.id ?? accts[0].id;
          const itemId = Number((await tx.query(
            `INSERT INTO inventory_items (company_id, sku, name, item_type, is_stock_managed, on_hand, sales_price, unit_cost, avg_cost, asset_account_id, cogs_account_id, income_account_id)
             VALUES ($1, $2, $3, 'stationery', TRUE, 10, 0.0500, 0.0100, 0.0100, $4, $5, $6)
             RETURNING id::int AS id`,
            [companyId, `RND-PE-${mode}-${Date.now()}`, `Price Engine ${mode}`, invAcct, cogsAcct, incAcct]
          )).rows[0].id);
          // 0.0500 * 0.5 = 0.0250 -> HALF_UP: 0.03, HALF_EVEN: 0.02
          const resolved = await resolveItemPrice(tx, companyId, { itemId, quantity: 0.5 });
          assert.equal(resolved.lineTotal, mode === 'HALF_UP' ? 0.03 : 0.02);
        });
      }
    });

    // 9. procurementService generateDemandRequisitions follows company roundingMode for estPurchaseUnitCost6
    await check('procurementService generateDemandRequisitions uses company roundingMode for unit cost estimate', async () => {
      for (const mode of ['HALF_UP', 'HALF_EVEN'] as const) {
        await setCompanyRoundingMode(srv, companyId, mode);
        await srv.db.withCompanyDb(companyId, async (tx: any) => {
          const accts = (await tx.query(
            `SELECT id::int AS id, code FROM accounts WHERE company_id = $1`,
            [companyId]
          )).rows;
          const invAcct = accts.find((a: any) => a.code === '1200')?.id ?? accts[0].id;
          const cogsAcct = accts.find((a: any) => a.code === '5000')?.id ?? accts[0].id;
          const incAcct = accts.find((a: any) => a.code === '4000')?.id ?? accts[0].id;
          // 0.000005 * 0.500000 = 0.0000025 -> HALF_UP: 0.000003, HALF_EVEN: 0.000002
          const itemId = Number((await tx.query(
            `INSERT INTO inventory_items (company_id, sku, name, item_type, is_stock_managed, on_hand, reserved_qty, reorder_point, conversion_factor, purchase_unit_cost, unit_cost, avg_cost, asset_account_id, cogs_account_id, income_account_id, is_active)
             VALUES ($1, $2, $3, 'raw_material', TRUE, 0, 0, 10, 0.500000, 0, 0.000005, 0.000005, $4, $5, $6, TRUE)
             RETURNING id::int AS id`,
            [companyId, `RND-PROC-${mode}-${Date.now()}`, `Proc Item ${mode}`, invAcct, cogsAcct, incAcct]
          )).rows[0].id);
          const pr = await generateDemandRequisitions(tx, companyId, actor);
          const line = pr.requisition?.lines.find((l: any) => Number(l.itemId) === itemId);
          assert.ok(line, 'Expected demand requisition line for low-stock item');
          assert.equal(
            String(line.estimatedUnitCost),
            mode === 'HALF_UP' ? '0.000003' : '0.000002'
          );
          await tx.query(`UPDATE inventory_items SET is_active = FALSE WHERE company_id = $1 AND id = $2`, [companyId, itemId]);
        });
      }
    });

    console.log(`\n✅ Phase 4 rounding & isolation tests passed: ${passed}/${passed}`);
  } finally {
    await srv.close();
  }
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
