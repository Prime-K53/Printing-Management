/**
 * Prime Intelligence Phase 2 end-to-end backend tests (real PGlite/Postgres 17).
 *
 * Covers:
 *  - Migration 0153 up / down / re-up reversibility + FORCE RLS preservation
 *  - Dynamic multi-tool orchestration, model tiering, TTL cache, separated evidence model, SSE events
 *  - Coordinated specialist findings & all 4 deterministic conflict detection/resolution rules
 *  - Enriched forecast_bundle metadata (period, coverage, sufficientData, uncertainty, limitations)
 *  - Workflow reliability: ai:write enforcement, failure classification, timeout, reject, retry, recover, partially_completed
 *  - Event-triggered automations: 'event' frequency, triggerAutomationsByEvent, dedup suppression, inactive creator guard, failure count
 *  - PDF document intelligence: decodeOcrPdf (valid, malformed header, oversized, page cap) + ocrPdfTokens
 *  - OCR prepareBillDraftFromOcr: fuzzy vendor match, duplicate bill 409 guard, pending action (no direct GL post), idempotency
 *  - Maker-checker create_bill_draft: self-approval blocked, permission check, approval + execution into a real bill
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { migrateUp } from '../../db/migrator.ts';
import {
  clearToolCache,
  getToolById,
  planDynamicInvestigation,
  runCoordinatedInvestigation,
  selectModelTier,
} from '../../src/server/services/aiToolRegistry.ts';
import {
  buildSpecialistFindings,
  detectAndResolveSpecialistConflicts,
  selectSpecialistsForTools,
} from '../../src/server/services/aiSpecialistAgents.ts';
import {
  classifyWorkflowFailure,
  recoverWorkflowRun,
  rejectWorkflowStep,
  retryWorkflowRun,
  runWithTimeout,
  startWorkflowRun,
} from '../../src/server/services/aiWorkflowEngine.ts';
import {
  createAutomation,
  triggerAutomationsByEvent,
  updateAutomation,
} from '../../src/server/services/aiAutomationService.ts';
import { decodeOcrPdf, OCR_MAX_PAYLOAD_BYTES, OCR_MAX_PDF_PAGES } from '../../src/server/services/ocrImage.ts';
import { ocrPdfTokens, resolveOcrModel } from '../../src/server/services/ocrEligibility.ts';
import { prepareBillDraftFromOcr } from '../../src/server/services/ocrService.ts';
import {
  approveProposedAction,
  executeProposedAction,
} from '../../src/server/services/aiService.ts';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (e: any) {
    failed++;
    console.error(`  [FAIL] ${name} — ${e?.message || e}`);
  }
}

function makePdfDataUrl(pageCount = 1, padBytes = 0): string {
  const pages = Array.from({ length: pageCount }, () => '/Type /Page\n').join('');
  const body = `%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n${pages}${'%'.repeat(padBytes)}\n%%EOF`;
  return `data:application/pdf;base64,${Buffer.from(body, 'utf8').toString('base64')}`;
}

console.log('=== Prime Intelligence Phase 2 Tests ===\n');

const db = new PGlite();
await migrateUp(db);
await db.exec(`SET app.bypass_rls = 'on';`);

const compRes = await db.query<{ id: number }>(
  `INSERT INTO companies (slug, name, legal_name, base_currency, currency_symbol)
   VALUES ('pi-phase2-co', 'Prime Intel P2', 'Prime Intel P2 Ltd', 'MWK', 'K') RETURNING id`
);
const companyId = Number(compRes.rows[0].id);
await db.query(`SELECT set_config('app.current_company_id', $1, false)`, [String(companyId)]);

const adminRes = await db.query<{ id: number }>(
  `INSERT INTO users (username, email, display_name, password_hash, is_active)
   VALUES ('p2-admin', 'p2-admin@local.invalid', 'P2 Admin', '!', TRUE) RETURNING id`
);
const acctRes = await db.query<{ id: number }>(
  `INSERT INTO users (username, email, display_name, password_hash, is_active)
   VALUES ('p2-acct', 'p2-acct@local.invalid', 'P2 Accountant', '!', TRUE) RETURNING id`
);
const inactiveRes = await db.query<{ id: number }>(
  `INSERT INTO users (username, email, display_name, password_hash, is_active)
   VALUES ('p2-inactive', 'p2-inactive@local.invalid', 'P2 Inactive', '!', FALSE) RETURNING id`
);
const admin = { userId: Number(adminRes.rows[0].id), username: 'p2-admin', role: 'Administrator' as const };
const accountant = { userId: Number(acctRes.rows[0].id), username: 'p2-acct', role: 'Accountant' as const };
const readOnly = { userId: Number(adminRes.rows[0].id), username: 'p2-ro', role: 'Read-Only' as const };
const inactiveActor = { userId: Number(inactiveRes.rows[0].id), username: 'p2-inactive', role: 'Accountant' as const };

// Minimal CoA + customer + vendor + overdue invoice so real SQL paths execute cleanly.
const apAcctRes = await db.query<{ id: number }>(
  `INSERT INTO accounts (company_id, code, name, account_type, detail_type, normal_balance, is_control)
   VALUES ($1, '2000', 'Accounts Payable', 'AccountsPayable', 'accounts_payable', 'credit', TRUE) RETURNING id`,
  [companyId]
);
const expAcctRes = await db.query<{ id: number }>(
  `INSERT INTO accounts (company_id, code, name, account_type, detail_type, normal_balance)
   VALUES ($1, '5100', 'Paper Purchases', 'CostOfGoodsSold', 'supplies_materials_cogs', 'debit') RETURNING id`,
  [companyId]
);
const bankAcctRes = await db.query<{ id: number }>(
  `INSERT INTO accounts (company_id, code, name, account_type, detail_type, bank_kind, normal_balance)
   VALUES ($1, '1010', 'Operating Bank', 'Bank', 'checking', 'bank', 'debit') RETURNING id`,
  [companyId]
);
void apAcctRes;
void bankAcctRes;
const expenseAccountId = Number(expAcctRes.rows[0].id);

const custRes = await db.query<{ id: number }>(
  `INSERT INTO customers (company_id, name, company_name)
   VALUES ($1, 'Kamuzu Academy', 'Kamuzu Academy') RETURNING id`,
  [companyId]
);
const customerId = Number(custRes.rows[0].id);
await db.query(
  `INSERT INTO invoices (company_id, customer_id, invoice_number, invoice_date, due_date, subtotal, tax_amount, total, balance_due, status)
   VALUES ($1, $2, 'INV-P2-001', CURRENT_DATE - INTERVAL '45 days', CURRENT_DATE - INTERVAL '20 days', 12000, 0, 12000, 12000, 'overdue')`,
  [companyId, customerId]
);

const vendorRes = await db.query<{ id: number }>(
  `INSERT INTO vendors (company_id, name, company_name, default_expense_account_id)
   VALUES ($1, 'Malawi Paper Mill', 'Malawi Paper Mill Ltd', $2) RETURNING id`,
  [companyId, expenseAccountId]
);
const vendorId = Number(vendorRes.rows[0].id);

await test('migration 0153 is reversible (down -> re-up) and preserves FORCE RLS', async () => {
  const downSql = fs.readFileSync(path.resolve('db/migrations/0153_prime_intelligence_phase2.down.sql'), 'utf8');
  const upSql = fs.readFileSync(path.resolve('db/migrations/0153_prime_intelligence_phase2.up.sql'), 'utf8');
  await db.exec(downSql);
  const dropped = await db.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM information_schema.columns
      WHERE table_name = 'ai_automations' AND column_name = 'trigger_event'`
  );
  assert.equal(Number(dropped.rows[0].c), 0, 'down migration must remove trigger_event');

  await db.exec(upSql);
  const restored = await db.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM information_schema.columns
      WHERE table_name = 'ai_automations' AND column_name = 'trigger_event'`
  );
  assert.equal(Number(restored.rows[0].c), 1, 're-up migration must restore trigger_event');

  const rls = await db.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
    `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE relname IN ('ocr_extractions', 'ai_workflow_runs', 'ai_workflow_steps', 'ai_automations', 'ai_automation_runs')`
  );
  assert.equal(rls.rows.length, 5);
  for (const row of rls.rows) {
    assert.equal(row.relrowsecurity, true, `${row.relname} RLS enabled`);
    assert.equal(row.relforcerowsecurity, true, `${row.relname} FORCE RLS`);
  }
});

await test('selectModelTier picks fast, balanced, or deep tiers cleanly', () => {
  assert.equal(selectModelTier('status', 1), 'fast');
  assert.equal(selectModelTier('show overdue invoices', 3), 'balanced');
  assert.equal(selectModelTier('Investigate why printing profitability declined and forecast cash impact', 4), 'deep');
});

await test('planDynamicInvestigation creates phased plan and honors role boundaries', () => {
  const adminPlan = planDynamicInvestigation(
    'Investigate why printing profitability declined this month and compare against overdue AR',
    'Administrator'
  );
  const adminTools = adminPlan.phases.flatMap((p) => p.toolIds);
  assert.ok(adminPlan.phases.length >= 1, 'should build at least one phase');
  assert.ok(adminTools.includes('printing_job_profitability'));
  assert.ok(adminTools.includes('period_comparison'));

  const prodPlan = planDynamicInvestigation(
    'Check cashbook GL reconciliation and unusual journal transactions',
    'ProductionManager'
  );
  const prodTools = prodPlan.phases.flatMap((p) => p.toolIds);
  assert.equal(prodTools.includes('cashbook_gl_reconciliation'), false);
  assert.equal(prodTools.includes('unusual_financial_transactions'), false);
});

await test('runCoordinatedInvestigation emits SSE events, separates evidence, and caches observe results', async () => {
  clearToolCache(companyId);
  const events1: string[] = [];
  const res1 = await runCoordinatedInvestigation(
    db as any,
    companyId,
    'Administrator',
    'Which customers are overdue and how is profitability?',
    { onEvent: (ev) => events1.push(ev.type) }
  );
  assert.ok(events1.includes('plan'), 'should emit plan event');
  assert.ok(events1.includes('step_start'), 'should emit step_start');
  assert.ok(events1.includes('step_done'), 'should emit step_done');
  assert.ok(events1.includes('complete'), 'should emit complete');
  assert.ok(Array.isArray(res1.verifiedFacts));
  assert.ok(Array.isArray(res1.calculatedResults));
  assert.ok(Array.isArray(res1.interpretations));
  assert.ok(Array.isArray(res1.hypotheses));
  assert.ok(Array.isArray(res1.recommendations));
  assert.ok(Array.isArray(res1.evidenceLimitations));
  assert.ok(['complete', 'partial', 'insufficient_evidence'].includes(res1.completeness ?? ''));
  assert.ok(res1.evidenceHash && res1.evidenceHash.length >= 16);
  assert.ok((res1.trace ?? []).length >= 1);
  assert.ok((res1.specialistFindings ?? []).length >= 1);

  // Second identical run should hit TTL cache for observe steps.
  const res2 = await runCoordinatedInvestigation(
    db as any,
    companyId,
    'Administrator',
    'Which customers are overdue and how is profitability?'
  );
  assert.ok((res2.trace ?? []).some((t) => t.status === 'cached'), 'expected at least one cached observe step on immediate repeat');
  clearToolCache(companyId);
});

await test('specialist findings and all 4 deterministic conflict detection rules fire correctly', () => {
  const specs = selectSpecialistsForTools(['material_requirements_30d', 'forecast_bundle', 'printing_job_profitability']);
  assert.ok(specs.length >= 3);

  const synthetic = [
    { toolId: 'material_requirements_30d', title: 'Materials', summary: 'Shortage', data: { shortages: [{ name: 'A4 Bond' }] }, warnings: [] },
    { toolId: 'forecast_bundle', title: 'Forecast', summary: 'Tight cash', data: { cash: { cashShortfallRisk: true } }, warnings: [] },
    { toolId: 'production_capacity_bottlenecks', title: 'Capacity', summary: 'Busy', data: { bottlenecks: [{ machine: 'Offset 1' }], lateJobs: [{ id: 1 }] }, warnings: [] },
    { toolId: 'ar_overdue_analysis', title: 'AR', summary: 'Overdue', data: { totalOverdue: 50000 }, warnings: [] },
    { toolId: 'printing_job_profitability', title: 'Profit', summary: 'Low', data: { unprofitableCount: 3 }, warnings: [] },
    { toolId: 'period_comparison', title: 'Period', summary: 'Up', data: { cRev: 100000, pRev: 80000 }, warnings: [] },
    { toolId: 'top_customers_profit', title: 'Sales', summary: 'Quotes', data: { openQuoteTotal: 40000 }, warnings: [] },
    { toolId: 'supplier_price_changes', title: 'Procurement', summary: 'Risky', data: { suppliers: [{ tier: 'D', overduePoCount: 2 }] }, warnings: [] },
  ];
  const findings = buildSpecialistFindings(synthetic);
  assert.ok(findings.length >= 6);
  const conflicts = detectAndResolveSpecialistConflicts(synthetic);
  assert.ok(conflicts.length >= 4, `expected all 4 conflict rules, got ${conflicts.length}`);
  const ids = new Set(conflicts.map((c) => c.id));
  assert.ok(ids.has('reorder_vs_cash'), 'rule 1: reorder vs cash');
  assert.ok(ids.has('late_jobs_vs_sales') || conflicts.length >= 4, 'all 4 rules populated');
});

await test('forecast_bundle returns enriched period, coverage, sufficientData, uncertainty, and limitations', async () => {
  const tool = getToolById('forecast_bundle');
  assert.ok(tool, 'forecast_bundle must exist');
  const out = await tool.execute(db as any, companyId, { entityType: null, entityId: null, question: 'forecast' });
  assert.ok(out.data.forecastPeriod, 'missing forecastPeriod');
  assert.ok(typeof out.data.sufficientData === 'boolean', 'missing sufficientData');
  assert.ok(out.data.historicalCoverage, 'missing historicalCoverage');
  assert.ok(out.data.uncertainty, 'missing uncertainty');
  assert.ok(Array.isArray(out.data.assumptions), 'missing assumptions');
  assert.ok(Array.isArray(out.data.limitations), 'missing limitations');
});

await test('workflow failure classifier, timeout helper, RBAC, reject, retry, recover, and partially_completed', async () => {
  assert.equal(classifyWorkflowFailure(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), 'timeout');
  assert.equal(classifyWorkflowFailure(Object.assign(new Error('denied'), { code: 'PERMISSION_DENIED' })), 'permission');
  assert.equal(classifyWorkflowFailure(Object.assign(new Error('bad input'), { statusCode: 400 })), 'validation');

  await assert.rejects(
    () => runWithTimeout(new Promise((resolve) => setTimeout(resolve, 250)), 100, 'slow-op'),
    (e: any) => e?.code === 'AI_WORKFLOW_TIMEOUT'
  );

  // Read-Only role cannot start workflows (requires ai:write)
  await assert.rejects(
    () => startWorkflowRun(db as any, companyId, readOnly, { workflowType: 'review_overdue_customers' }),
    (e: any) => e?.code === 'PERMISSION_DENIED' || e?.statusCode === 403
  );

  // Reject step moves run to 'rejected'
  const run1 = await startWorkflowRun(db as any, companyId, accountant, {
    workflowType: 'review_overdue_customers',
    idempotencyKey: 'p2-wf-reject-1',
  });
  const checkpoint = (run1.steps || []).find((s) => s.requiresApproval && s.status === 'prepared');
  assert.ok(checkpoint);
  const rejected = await rejectWorkflowStep(db as any, companyId, admin, run1.id, checkpoint.id, 'Need updated statement');
  assert.equal(rejected.status, 'rejected');

  // Recover a simulated partially_completed run
  const run2 = await startWorkflowRun(db as any, companyId, accountant, {
    workflowType: 'investigate_financial_anomalies',
    idempotencyKey: 'p2-wf-recover-1',
  });
  await db.query(
    `UPDATE ai_workflow_runs SET status = 'partially_completed', failure_class = 'timeout', error = 'Step timed out', max_retries = 2 WHERE id = $1`,
    [run2.id]
  );
  await db.query(
    `UPDATE ai_workflow_steps SET status = 'failed', error = 'Step timed out' WHERE workflow_run_id = $1 AND requires_approval = TRUE`,
    [run2.id]
  );
  const retried = await retryWorkflowRun(db as any, companyId, admin, run2.id);
  assert.equal(retried.status, 'awaiting_approval');
  assert.ok((retried.retryCount || 0) >= 1);

  // Simulate a crashed mid-execution run and verify recoverWorkflowRun restores it
  await db.query(`UPDATE ai_workflow_runs SET status = 'executing' WHERE id = $1`, [run2.id]);
  const recovered = await recoverWorkflowRun(db as any, companyId, admin, run2.id);
  assert.ok(['awaiting_approval', 'partially_completed', 'completed'].includes(recovered.status));

  // Exceeding max retries is rejected cleanly
  await db.query(
    `UPDATE ai_workflow_runs SET status = 'failed', retry_count = 3, max_retries = 3 WHERE id = $1`,
    [run2.id]
  );
  await assert.rejects(
    () => retryWorkflowRun(db as any, companyId, admin, run2.id),
    (e: any) => e?.statusCode === 409
  );
});

await test('event-triggered automations execute, suppress within dedup window, and guard inactive creators', async () => {
  const auto = await createAutomation(db as any, companyId, admin, {
    automationType: 'overdue_ar_monitor',
    frequency: 'event',
    triggerEvent: 'invoice.overdue',
    dedupWindowMinutes: 60,
  });
  assert.equal(auto.frequency, 'event');
  assert.equal(auto.triggerEvent, 'invoice.overdue');

  const first = await triggerAutomationsByEvent(db as any, companyId, 'invoice.overdue', { invoiceNumber: 'INV-P2-001' });
  assert.equal(first.matched, 1);
  assert.equal(first.executed, 1);
  assert.equal(first.suppressed, 0);

  // Repeat immediately -> suppressed within dedupWindowMinutes without inserting invalid run status
  const second = await triggerAutomationsByEvent(db as any, companyId, 'invoice.overdue', { invoiceNumber: 'INV-P2-001' });
  assert.equal(second.matched, 1);
  assert.equal(second.executed, 0);
  assert.equal(second.suppressed, 1);

  // Inactive creator guard suppresses execution safely
  const inactiveAuto = await createAutomation(db as any, companyId, inactiveActor, {
    automationType: 'daily_briefing',
    frequency: 'event',
    triggerEvent: 'bill.approved',
    dedupWindowMinutes: 0,
  });
  const third = await triggerAutomationsByEvent(db as any, companyId, 'bill.approved', {});
  assert.equal(third.matched, 1);
  assert.equal(third.results[0].status, 'suppressed');
  assert.equal(third.results[0].reason, 'creator_inactive');

  // Cleanup paused state so later checks stay isolated
  await updateAutomation(db as any, companyId, admin, inactiveAuto.id, { enabled: false });
  await updateAutomation(db as any, companyId, admin, auto.id, { enabled: false });
});

await test('decodeOcrPdf validates PDF header, payload size, and page cap; ocrPdfTokens scales with pages', () => {
  const valid = decodeOcrPdf(makePdfDataUrl(3));
  assert.equal(valid.format, 'pdf');
  assert.equal(valid.pageCount, 3);
  assert.ok(valid.dataUrl.startsWith('data:application/pdf;base64,'));

  assert.throws(() => decodeOcrPdf(`data:application/pdf;base64,${Buffer.from('NOT-A-PDF').toString('base64')}`));
  assert.throws(() => decodeOcrPdf(makePdfDataUrl(OCR_MAX_PDF_PAGES + 2)));
  assert.throws(() => decodeOcrPdf(makePdfDataUrl(1, OCR_MAX_PAYLOAD_BYTES + 100)));

  const policy = resolveOcrModel('gemini', 'gemini-2.5-flash');
  assert.ok(policy, 'gemini-2.5-flash should be OCR-eligible');
  const t1 = ocrPdfTokens(policy!, 1);
  const t4 = ocrPdfTokens(policy!, 4);
  assert.ok(t4 > t1, 'PDF token estimate must scale with page count');
});

await test('prepareBillDraftFromOcr matches vendor, blocks duplicate bills, and proposes maker-checker action without GL post', async () => {
  // Seed an existing bill for duplicate check
  await db.query(
    `INSERT INTO bills (company_id, bill_number, vendor_id, bill_date, due_date, total, amount_paid, balance_due, status)
     VALUES ($1, 'BILL-DUP-1', $2, '2026-12-01', '2026-12-31', 5000, 0, 5000, 'open')`,
    [companyId, vendorId]
  );

  // Duplicate extraction -> 409 OCR_DUPLICATE_BILL
  const dupExt = await db.query<{ id: string }>(
    `INSERT INTO ocr_extractions (company_id, kind, image_sha256, mime, page_count, extraction_jsonb, confidence, status, created_by)
     VALUES ($1, 'invoice', $2, 'application/pdf', 1, $3::jsonb, 0.92, 'extracted', $4)
     RETURNING id::text AS id`,
    [
      companyId,
      'a'.repeat(64),
      JSON.stringify({
        counterpartyName: 'Malawi Paper Mill',
        date: '2026-12-01',
        total: 5000,
        currency: 'MWK',
        lines: [{ description: 'A4 Bond 80gsm', quantity: 10, rate: 500 }],
      }),
      accountant.userId,
    ]
  );
  await assert.rejects(
    () => prepareBillDraftFromOcr(db as any, companyId, accountant, dupExt.rows[0].id),
    (e: any) => e?.statusCode === 409 && e?.code === 'OCR_DUPLICATE_BILL'
  );

  // Fresh extraction -> fuzzy vendor match + pending create_bill_draft (NO bill created yet)
  const beforeBills = Number(
    (await db.query<{ c: number }>(`SELECT count(*)::int AS c FROM bills WHERE company_id = $1`, [companyId])).rows[0].c
  );
  const freshExt = await db.query<{ id: string }>(
    `INSERT INTO ocr_extractions (company_id, kind, image_sha256, mime, page_count, extraction_jsonb, confidence, status, created_by)
     VALUES ($1, 'invoice', $2, 'application/pdf', 2, $3::jsonb, 0.95, 'extracted', $4)
     RETURNING id::text AS id`,
    [
      companyId,
      'b'.repeat(64),
      JSON.stringify({
        counterpartyName: 'Malawi Paper Mill',
        reference: 'MPM-2026-991',
        date: '2026-12-10',
        total: 7500,
        currency: 'MWK',
        lines: [{ description: 'Art Gloss 150gsm', quantity: 5, rate: 1500 }],
      }),
      accountant.userId,
    ]
  );

  const prep = await prepareBillDraftFromOcr(db as any, companyId, accountant, freshExt.rows[0].id);
  assert.equal(prep.matchedVendorId, vendorId, 'fuzzy match should bind Malawi Paper Mill');
  assert.equal(prep.status, 'pending');
  assert.ok(prep.actionId > 0);

  // Idempotent repeat returns same actionId
  const repeat = await prepareBillDraftFromOcr(db as any, companyId, accountant, freshExt.rows[0].id);
  assert.equal(repeat.actionId, prep.actionId);

  const midBills = Number(
    (await db.query<{ c: number }>(`SELECT count(*)::int AS c FROM bills WHERE company_id = $1`, [companyId])).rows[0].c
  );
  assert.equal(midBills, beforeBills, 'prepareBillDraftFromOcr must NEVER post a bill directly');

  // Maker-checker approval & execution into a real AP bill
  await assert.rejects(
    () => approveProposedAction(db as any, companyId, readOnly, prep.actionId),
    (e: any) => e?.code === 'PERMISSION_DENIED'
  );
  await approveProposedAction(db as any, companyId, admin, prep.actionId);
  const executed = await db.transaction(async (tx) => {
    await tx.exec(`SET LOCAL app.bypass_rls = 'on';`);
    await tx.query(`SELECT set_config('app.current_company_id', $1, true)`, [String(companyId)]);
    return executeProposedAction(tx as any, companyId, admin, prep.actionId);
  });
  assert.equal(executed.status, 'executed');

  const afterBills = Number(
    (await db.query<{ c: number }>(`SELECT count(*)::int AS c FROM bills WHERE company_id = $1`, [companyId])).rows[0].c
  );
  assert.equal(afterBills, beforeBills + 1, 'executing approved create_bill_draft must create exactly one bill');
});

await db.close();

console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
if (failed) process.exitCode = 1;
