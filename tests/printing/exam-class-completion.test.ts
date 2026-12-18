import test from 'node:test';
import assert from 'node:assert/strict';
import { createServerDatabase } from '../../src/server/db.ts';
import { ActorContext } from '../../src/server/services/accountingEngine.ts';
import {
  createExamBatch,
  completeExamClassProduction,
  getExaminationReconciliation,
  updateExamPaperStatus,
} from '../../src/server/services/printingRecordsService.ts';
import { generateInvoiceFromWorkflow } from '../../src/server/services/documentsService.ts';
import { parseDecimal4 } from '../../src/server/lib/decimal.ts';

const cfg = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  supabaseServiceRoleKey: '',
  jwtSecret: 'test-secret',
  isProduction: false,
  nodeEnv: 'test',
};

async function setup() {
  const db = await createServerDatabase(cfg as any, { inMemory: true, seedDemo: true });
  const users = await db.withSystemDb(async (tx: any) => {
    const r = await tx.query(
      `SELECT u.id, u.username, m.company_id
         FROM users u
         JOIN company_memberships m ON m.user_id = u.id
        WHERE u.is_active = TRUE
        ORDER BY u.id ASC`
    );
    return r.rows;
  });
  const admin = users.find((u: any) => String(u.username).toLowerCase() === 'admin') || users[0];
  const companyId = Number(admin.company_id);
  const actor: ActorContext = {
    userId: Number(admin.id),
    username: String(admin.username),
    role: 'Administrator',
  };

  const ctx = await db.withCompanyDb(companyId, async (tx: any) => {
    const cust = await tx.query(
      `SELECT id, company_name FROM customers WHERE company_id = $1 ORDER BY id LIMIT 1`,
      [companyId]
    );
    const paper = await tx.query(
      `SELECT id, on_hand::text AS on_hand FROM inventory_items WHERE company_id = $1 AND item_type = 'raw_material'
        ORDER BY id ASC LIMIT 1`,
      [companyId]
    );
    const toner = await tx.query(
      `SELECT id, on_hand::text AS on_hand FROM inventory_items WHERE company_id = $1 AND item_type = 'raw_material'
        ORDER BY id DESC LIMIT 1`,
      [companyId]
    );
    return {
      customerId: Number(cust.rows[0].id),
      customerName: String(cust.rows[0].company_name),
      paperItemId: Number(paper.rows[0].id),
      tonerItemId: Number(toner.rows[0].id),
      initialPaperOnHand: parseDecimal4(paper.rows[0].on_hand),
      initialTonerOnHand: parseDecimal4(toner.rows[0].on_hand),
    };
  });

  return { db, companyId, actor, ...ctx };
}

test('class completion deducts exact sheets + printed pages + wastage and converts completed batch to sales invoice cleanly', async () => {
  const ctx = await setup();
  try {
    // 1. Create 2-class batch (Form 1: 20 learners, Form 2: 30 learners; teacherCopies defaults to 2)
    const created: any = await ctx.db.withCompanyDb(ctx.companyId, (tx: any) =>
      createExamBatch(tx, ctx.companyId, ctx.actor, {
        schoolCustomerId: ctx.customerId,
        assessmentName: 'Term 3 Complete Production Exam',
        classes: [
          {
            className: 'Form 1',
            learnersCount: 20,
            pricePerLearner: '100.0000',
            papers: [
              {
                subjectName: 'All Subjects (Class Pack)',
                pages: 10,
                sheetsPerLearner: 5,
                copies: 20,
                rawPaperItemId: ctx.paperItemId,
                rawTonerItemId: ctx.tonerItemId,
                printSide: 'Duplex',
                bindingType: 'Stapled',
                paperSize: 'A4',
                productionDate: '2026-11-24',
              },
            ],
          },
          {
            className: 'Form 2',
            learnersCount: 30,
            pricePerLearner: '120.0000',
            papers: [
              {
                subjectName: 'All Subjects (Class Pack)',
                pages: 12,
                sheetsPerLearner: 6,
                copies: 30,
                rawPaperItemId: ctx.paperItemId,
                rawTonerItemId: ctx.tonerItemId,
                printSide: 'Duplex',
                bindingType: 'Stapled',
                paperSize: 'A4',
                productionDate: '2026-11-24',
              },
            ],
          },
        ],
        idempotencyKey: 'class-complete-e2e-1',
      })
    );

    assert.equal(created.batches.length, 2);
    const form1BatchId = Number(created.batches[0].batchId);
    const form2BatchId = Number(created.batches[1].batchId);

    // 2. Complete production for Form 1 (20 + 2 = 22 copies):
    //    actualPagesPerLearner = 11 -> 242 good pages + 14 waste pages = 256 toner pages
    //    actualSheetsPerLearner = 6 -> 132 good sheets + 10 waste sheets = 142 paper sheets
    const c1 = await ctx.db.withCompanyDb(ctx.companyId, (tx: any) =>
      completeExamClassProduction(tx, ctx.companyId, ctx.actor, form1BatchId, {
        actualPagesPerLearner: 11,
        actualSheetsPerLearner: 6,
        wastageSheets: 10,
        wastagePrintedPages: 14,
        notes: 'Form 1 verified sheets and waste',
        idempotencyKey: 'complete-form1-1',
      })
    );
    assert.equal(c1.totalGoodSheets, 132);
    assert.equal(c1.wastageSheets, 10);
    assert.equal(c1.totalDeductedSheets, 142);
    assert.equal(c1.totalGoodPrintedPages, 242);
    assert.equal(c1.wastagePrintedPages, 14);
    assert.equal(c1.totalDeductedPrintedPages, 256);

    // 3. Complete production for Form 2 (30 + 2 = 32 copies):
    //    actualPagesPerLearner = 14 -> 448 good pages + 20 waste pages = 468 toner pages
    //    actualSheetsPerLearner = 7 -> 224 good sheets + 8 waste sheets = 232 paper sheets
    const c2 = await ctx.db.withCompanyDb(ctx.companyId, (tx: any) =>
      completeExamClassProduction(tx, ctx.companyId, ctx.actor, form2BatchId, {
        actualPagesPerLearner: 14,
        actualSheetsPerLearner: 7,
        wastageSheets: 8,
        wastagePrintedPages: 20,
        idempotencyKey: 'complete-form2-1',
      })
    );
    assert.equal(c2.totalDeductedSheets, 232);
    assert.equal(c2.totalDeductedPrintedPages, 468);

    // 4. Verify exact inventory deduction from inventory_items (142 + 232 = 374 sheets, 256 + 468 = 724 toner pages)
    //    and job_material_requirements invariants (good + waste = issued)
    const afterCompletion = await ctx.db.withCompanyDb(ctx.companyId, async (tx: any) => {
      const pRes = await tx.query(
        `SELECT on_hand::text AS on_hand FROM inventory_items WHERE company_id = $1 AND id = $2`,
        [ctx.companyId, ctx.paperItemId]
      );
      const tRes = await tx.query(
        `SELECT on_hand::text AS on_hand FROM inventory_items WHERE company_id = $1 AND id = $2`,
        [ctx.companyId, ctx.tonerItemId]
      );
      const paperAfter = parseDecimal4(pRes.rows[0].on_hand);
      const tonerAfter = parseDecimal4(tRes.rows[0].on_hand);

      const epRes = await tx.query(
        `SELECT id, status, qc_status, actual_pages_per_learner, actual_sheets_per_learner, waste_sheets, waste_pages, sheets_used, impressions_used
           FROM exam_papers
          WHERE company_id = $1 AND batch_id IN ($2, $3)
          ORDER BY batch_id ASC`,
        [ctx.companyId, form1BatchId, form2BatchId]
      );
      const reqs = await tx.query(
        `SELECT jmr.issued_usage_qty::text, jmr.actual_good_usage_qty::text, jmr.waste_usage_qty::text, jmr.raw_material_item_id
           FROM job_material_requirements jmr
           JOIN printing_jobs pj ON pj.id = jmr.printing_job_id AND pj.company_id = jmr.company_id
          WHERE jmr.company_id = $1 AND pj.exam_paper_id = ANY($2::int[])`,
        [ctx.companyId, epRes.rows.map((r: any) => Number(r.id))]
      );
      return { paperAfter, tonerAfter, papers: epRes.rows, reqs: reqs.rows };
    });

    assert.equal(ctx.initialPaperOnHand - afterCompletion.paperAfter, parseDecimal4(374), 'paper inventory must drop by exact good + waste sheets');
    assert.equal(ctx.initialTonerOnHand - afterCompletion.tonerAfter, parseDecimal4(724), 'toner inventory must drop by exact good + waste printed pages');

    assert.equal(afterCompletion.papers[0].status, 'completed');
    assert.equal(afterCompletion.papers[0].qc_status, 'passed');
    assert.equal(Number(afterCompletion.papers[0].actual_pages_per_learner), 11);
    assert.equal(Number(afterCompletion.papers[0].actual_sheets_per_learner), 6);
    assert.equal(Number(afterCompletion.papers[0].waste_sheets), 10);
    assert.equal(Number(afterCompletion.papers[0].waste_pages), 14);

    for (const r of afterCompletion.reqs) {
      const issued = parseDecimal4(r.issued_usage_qty);
      const good = parseDecimal4(r.actual_good_usage_qty);
      const waste = parseDecimal4(r.waste_usage_qty);
      assert.equal(issued, good + waste, `issued (${issued}) must equal good (${good}) + waste (${waste})`);
    }

    // 5. Convert completed batch directly to Sales Invoice via autoDeliverCompleted: true
    const paperIds = afterCompletion.papers.map((r: any) => Number(r.id));
    const generated = await ctx.db.withCompanyDb(ctx.companyId, (tx: any) =>
      generateInvoiceFromWorkflow(tx, ctx.companyId, ctx.actor, {
        sourceKind: 'exam_batch',
        sourceRef: String(created.papers[0].jobNumber),
        customerId: ctx.customerId,
        customerName: ctx.customerName,
        customerType: 'school',
        invoiceDate: '2026-11-25',
        dueDate: '2026-12-25',
        terms: 'Net 30',
        taxRate: 0,
        idempotencyKey: 'class-complete-inv-1',
        postgresExamPaperIds: paperIds,
        autoDeliverCompleted: true,
        lines: [
          { description: 'Form 1', quantity: 20, rate: 100, unitCost: 0, taxable: false },
          { description: 'Form 2', quantity: 30, rate: 120, unitCost: 0, taxable: false },
        ],
      })
    );

    assert.ok(generated.invoice.invoiceNumber.startsWith('INV-'));
    assert.doesNotMatch(generated.invoice.invoiceNumber, /\(\+\d+\)/, 'invoice number must not contain bracketed class counts');
    assert.equal(Number(generated.invoice.total), 20 * 100 + 30 * 120);

    // 6. Verify reconciliation passes with 0 critical issues
    const recon = await ctx.db.withCompanyDb(ctx.companyId, (tx: any) =>
      getExaminationReconciliation(tx, ctx.companyId)
    );
    assert.equal(recon.criticalCount, 0, `expected 0 critical reconciliation issues, got: ${JSON.stringify(recon.checks)}`);
  } finally {
    await ctx.db.close();
  }
});

test('exam completion from queued with LOWER papers and toner updates inventory deduction, total cost, and profit margin', async () => {
  const ctx = await setup();
  try {
    // 20 learners + 2 teacher copies = 22 copies; planned 12 pages & 6 sheets/learner => 132 sheets, 264 pages
    const created: any = await ctx.db.withCompanyDb(ctx.companyId, (tx: any) =>
      createExamBatch(tx, ctx.companyId, ctx.actor, {
        schoolCustomerId: ctx.customerId,
        assessmentName: 'Lower Usage Queued Exam',
        classes: [
          {
            className: 'Form 3',
            learnersCount: 20,
            pricePerLearner: '100.0000',
            papers: [
              {
                subjectName: 'All Subjects (Class Pack)',
                pages: 12,
                sheetsPerLearner: 6,
                copies: 20,
                rawPaperItemId: ctx.paperItemId,
                rawTonerItemId: ctx.tonerItemId,
                printSide: 'Duplex',
                bindingType: 'Stapled',
                paperSize: 'A4',
                productionDate: '2026-11-24',
              },
            ],
          },
        ],
        idempotencyKey: 'lower-exam-queued-1',
      })
    );

    const batchId = Number(created.batches[0].batchId);
    const createdPaper = created.papers[0];
    const initialCost = Number(createdPaper.materialCost);
    const revenue = 20 * 100;
    const initialProfit = revenue - initialCost;
    const initialMarginPct = (initialProfit / revenue) * 100;
    assert.ok(initialCost > 0, 'creation must calculate positive initial planned materialCost');

    // Complete with LOWER usage: 6 pages/learner, 3 sheets/learner, 2 waste sheets, 4 waste pages
    // Total deducted = (3 * 22 + 2) = 68 sheets, (6 * 22 + 4) = 136 toner pages
    const done = await ctx.db.withCompanyDb(ctx.companyId, (tx: any) =>
      completeExamClassProduction(tx, ctx.companyId, ctx.actor, batchId, {
        actualPagesPerLearner: 6,
        actualSheetsPerLearner: 3,
        wastageSheets: 2,
        wastagePrintedPages: 4,
        idempotencyKey: 'lower-exam-queued-complete-1',
      })
    );

    assert.equal(done.totalDeductedSheets, 68);
    assert.equal(done.totalDeductedPrintedPages, 136);
    assert.ok(done.totalMaterialCost > 0 && done.totalMaterialCost < initialCost, 'actual materialCost must drop when fewer sheets/pages used');

    const dbState = await ctx.db.withCompanyDb(ctx.companyId, async (tx: any) => {
      const pRes = await tx.query(
        `SELECT on_hand::text AS on_hand FROM inventory_items WHERE company_id = $1 AND id = $2`,
        [ctx.companyId, ctx.paperItemId]
      );
      const tRes = await tx.query(
        `SELECT on_hand::text AS on_hand FROM inventory_items WHERE company_id = $1 AND id = $2`,
        [ctx.companyId, ctx.tonerItemId]
      );
      const ep = await tx.query(
        `SELECT id, paper_cost::text, toner_cost::text, material_cost::text, sheets_used::text, impressions_used::text
           FROM exam_papers WHERE company_id = $1 AND batch_id = $2`,
        [ctx.companyId, batchId]
      );
      const batchRow = await tx.query(
        `SELECT total_paper_cost::text, total_toner_cost::text FROM exam_assessment_batches WHERE company_id = $1 AND id = $2`,
        [ctx.companyId, batchId]
      );
      return {
        paperAfter: parseDecimal4(pRes.rows[0].on_hand),
        tonerAfter: parseDecimal4(tRes.rows[0].on_hand),
        paper: ep.rows[0],
        batch: batchRow.rows[0],
      };
    });

    assert.equal(ctx.initialPaperOnHand - dbState.paperAfter, parseDecimal4(68));
    assert.equal(ctx.initialTonerOnHand - dbState.tonerAfter, parseDecimal4(136));
    assert.equal(Number(dbState.paper.sheets_used), 68);
    assert.equal(Number(dbState.paper.impressions_used), 136);
    assert.equal(Number(dbState.batch.total_paper_cost), Number(dbState.paper.paper_cost));
    assert.equal(Number(dbState.batch.total_toner_cost), Number(dbState.paper.toner_cost));

    const actualCost = Number(dbState.paper.material_cost);
    const actualProfit = revenue - actualCost;
    const actualMarginPct = (actualProfit / revenue) * 100;
    assert.ok(actualCost < initialCost, `expected lower cost (${actualCost}) < initial (${initialCost})`);
    assert.ok(actualProfit > initialProfit, `expected higher profit (${actualProfit}) > initial (${initialProfit})`);
    assert.ok(actualMarginPct > initialMarginPct, `expected higher margin (${actualMarginPct.toFixed(2)}%) > initial (${initialMarginPct.toFixed(2)}%)`);

    const inv = await ctx.db.withCompanyDb(ctx.companyId, (tx: any) =>
      generateInvoiceFromWorkflow(tx, ctx.companyId, ctx.actor, {
        sourceKind: 'exam_batch',
        sourceRef: String(createdPaper.jobNumber),
        customerId: ctx.customerId,
        customerName: ctx.customerName,
        customerType: 'school',
        invoiceDate: '2026-11-25',
        dueDate: '2026-12-25',
        terms: 'Net 30',
        taxRate: 0,
        idempotencyKey: 'lower-exam-queued-inv-1',
        postgresExamPaperIds: [Number(dbState.paper.id)],
        autoDeliverCompleted: true,
        lines: [{ description: 'Form 3', quantity: 20, rate: 100, unitCost: 0, taxable: false }],
      })
    );
    assert.equal(Number(inv.examLink?.wipRelieved), actualCost, 'invoice WIP relief must match exact lower actual cost');

    const recon = await ctx.db.withCompanyDb(ctx.companyId, (tx: any) =>
      getExaminationReconciliation(tx, ctx.companyId)
    );
    assert.equal(recon.criticalCount, 0, `expected 0 critical reconciliation issues, got: ${JSON.stringify(recon.checks)}`);
  } finally {
    await ctx.db.close();
  }
});

test('exam completion after printing started with LOWER papers and toner returns excess stock and updates paper/toner cost split and margin', async () => {
  const ctx = await setup();
  try {
    // 20 learners + 2 = 22 copies; planned 12 pages & 6 sheets => 132 sheets & 264 pages issued on start
    const created: any = await ctx.db.withCompanyDb(ctx.companyId, (tx: any) =>
      createExamBatch(tx, ctx.companyId, ctx.actor, {
        schoolCustomerId: ctx.customerId,
        assessmentName: 'Lower Usage Started Exam',
        classes: [
          {
            className: 'Form 4',
            learnersCount: 20,
            pricePerLearner: '100.0000',
            papers: [
              {
                subjectName: 'All Subjects (Class Pack)',
                pages: 12,
                sheetsPerLearner: 6,
                copies: 20,
                rawPaperItemId: ctx.paperItemId,
                rawTonerItemId: ctx.tonerItemId,
                printSide: 'Duplex',
                bindingType: 'Stapled',
                paperSize: 'A4',
                productionDate: '2026-11-24',
              },
            ],
          },
        ],
        idempotencyKey: 'lower-exam-printing-1',
      })
    );

    const batchId = Number(created.batches[0].batchId);
    const createdPaper = created.papers[0];
    const plannedPaperCost = Number(createdPaper.paperCost);
    const plannedTonerCost = Number(createdPaper.tonerCost);
    const plannedTotalCost = Number(createdPaper.materialCost);

    // Move queued -> printing (issues full planned 132 sheets & 264 pages to WIP)
    await ctx.db.withCompanyDb(ctx.companyId, (tx: any) =>
      updateExamPaperStatus(tx, ctx.companyId, ctx.actor, Number(createdPaper.backendId), 'printing')
    );

    // Complete with HALF the planned pages & sheets (6 pages/learner, 3 sheets/learner => 66 sheets, 132 pages)
    const done = await ctx.db.withCompanyDb(ctx.companyId, (tx: any) =>
      completeExamClassProduction(tx, ctx.companyId, ctx.actor, batchId, {
        actualPagesPerLearner: 6,
        actualSheetsPerLearner: 3,
        wastageSheets: 0,
        wastagePrintedPages: 0,
        idempotencyKey: 'lower-exam-printing-complete-1',
      })
    );

    assert.equal(done.totalDeductedSheets, 66);
    assert.equal(done.totalDeductedPrintedPages, 132);

    const after = await ctx.db.withCompanyDb(ctx.companyId, async (tx: any) => {
      const pRes = await tx.query(
        `SELECT on_hand::text AS on_hand, COALESCE(reserved_qty, 0)::text AS reserved_qty
           FROM inventory_items WHERE company_id = $1 AND id = $2`,
        [ctx.companyId, ctx.paperItemId]
      );
      const tRes = await tx.query(
        `SELECT on_hand::text AS on_hand, COALESCE(reserved_qty, 0)::text AS reserved_qty
           FROM inventory_items WHERE company_id = $1 AND id = $2`,
        [ctx.companyId, ctx.tonerItemId]
      );
      const ep = await tx.query(
        `SELECT id, paper_cost::text, toner_cost::text, material_cost::text, sheets_used::text, impressions_used::text
           FROM exam_papers WHERE company_id = $1 AND batch_id = $2`,
        [ctx.companyId, batchId]
      );
      const pj = await tx.query(
        `SELECT actual_material_cost::text, paper_cost::text, toner_cost::text
           FROM printing_jobs WHERE company_id = $1 AND exam_paper_id = $2`,
        [ctx.companyId, Number(createdPaper.backendId)]
      );
      return {
        paperOnHand: parseDecimal4(pRes.rows[0].on_hand),
        paperReserved: parseDecimal4(pRes.rows[0].reserved_qty),
        tonerOnHand: parseDecimal4(tRes.rows[0].on_hand),
        tonerReserved: parseDecimal4(tRes.rows[0].reserved_qty),
        ep: ep.rows[0],
        pj: pj.rows[0],
      };
    });

    // Excess 66 sheets & 132 pages returned -> net deduction must equal 66 sheets & 132 pages
    assert.equal(ctx.initialPaperOnHand - after.paperOnHand, parseDecimal4(66));
    assert.equal(ctx.initialTonerOnHand - after.tonerOnHand, parseDecimal4(132));
    assert.equal(after.paperReserved, 0n);
    assert.equal(after.tonerReserved, 0n);

    // Paper & toner split must both reflect the halved net quantities (regression check for gross issued_usage_qty bug)
    const actualPaperCost = Number(after.ep.paper_cost);
    const actualTonerCost = Number(after.ep.toner_cost);
    const actualMaterialCost = Number(after.ep.material_cost);
    assert.ok(actualPaperCost < plannedPaperCost, `paper_cost (${actualPaperCost}) must be < planned (${plannedPaperCost}) after return`);
    assert.ok(actualTonerCost <= plannedTonerCost, `toner_cost (${actualTonerCost}) must be <= planned (${plannedTonerCost})`);
    assert.ok(actualMaterialCost < plannedTotalCost, `material_cost (${actualMaterialCost}) must be < planned (${plannedTotalCost})`);
    assert.equal(Number(after.pj.actual_material_cost), actualMaterialCost);
    assert.equal(Number(after.pj.paper_cost), actualPaperCost);
    assert.equal(Number(after.pj.toner_cost), actualTonerCost);

    const revenue = 20 * 100;
    assert.ok(revenue - actualMaterialCost > revenue - plannedTotalCost, 'profit must increase after material return');
    assert.ok(((revenue - actualMaterialCost) / revenue) * 100 > ((revenue - plannedTotalCost) / revenue) * 100, 'margin must increase');

    const recon = await ctx.db.withCompanyDb(ctx.companyId, (tx: any) =>
      getExaminationReconciliation(tx, ctx.companyId)
    );
    assert.equal(recon.criticalCount, 0, `expected 0 critical reconciliation issues, got: ${JSON.stringify(recon.checks)}`);
  } finally {
    await ctx.db.close();
  }
});
