/**
 * Prime Intelligence end-to-end backend tests (real PGlite/Postgres 17).
 *
 * Covers Phase 1 stabilization fixes + new Prime Intelligence capabilities:
 *  - Migration 0152 FORCE RLS on ocr_extractions & new tables
 *  - RBAC split (ai:admin vs operational ai:read/ai:write)
 *  - reserveAttempt monthlyCostLimit enforcement
 *  - prepareChat no-duplicate current message
 *  - finalizeChat sets created_by_ai = true on auto-proposed actions
 *  - detectAnomalies refresh/occurrence_count + enriched impact/recommendedAction
 *  - aiToolRegistry cross-module RBAC-gated execution
 *  - aiSpecialistAgents 9 specialist profiles
 *  - aiWorkflowEngine 3 multi-step workflows, idempotency, approval checkpoint, cancel
 *  - aiAutomationService CRUD, pause/resume, manual & scheduler execution history
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrateUp } from '../../db/migrator.ts';
import { hasPermission } from '../../src/server/permissions.ts';
import {
  detectAnomalies,
  finalizeChat,
  prepareChat,
  reserveAttempt,
  upsertAiBudget,
} from '../../src/server/services/aiService.ts';
import {
  listAuthorizedTools,
  runCrossModuleInvestigation,
} from '../../src/server/services/aiToolRegistry.ts';
import { listSpecialistsForRole } from '../../src/server/services/aiSpecialistAgents.ts';
import {
  approveWorkflowStep,
  cancelWorkflowRun,
  startWorkflowRun,
} from '../../src/server/services/aiWorkflowEngine.ts';
import {
  createAutomation,
  listAutomationRuns,
  runAutomationNow,
  runDueAutomationsForCompany,
  updateAutomation,
} from '../../src/server/services/aiAutomationService.ts';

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

console.log('=== Prime Intelligence Platform Tests ===\n');

const db = new PGlite();
await migrateUp(db);
await db.exec(`SET app.bypass_rls = 'on';`);

const compRes = await db.query<{ id: number }>(
  `INSERT INTO companies (slug, name, legal_name, base_currency, currency_symbol)
   VALUES ('prime-intel-co', 'Prime Intel Co', 'Prime Intel Co Ltd', 'MWK', 'K') RETURNING id`
);
const companyId = Number(compRes.rows[0].id);
await db.query(`SELECT set_config('app.current_company_id', $1, false)`, [String(companyId)]);

const userRes = await db.query<{ id: number }>(
  `INSERT INTO users (username, email, display_name, password_hash, is_active)
   VALUES ('pi-admin', 'pi-admin@local.invalid', 'PI Admin', '!', TRUE) RETURNING id`
);
const userId = Number(userRes.rows[0].id);
const actor = { userId, username: 'pi-admin', role: 'Administrator' as const };

// Seed a customer + overdue invoice so anomaly/AR/workflow checks exercise real data.
const custRes = await db.query<{ id: number }>(
  `INSERT INTO customers (company_id, name, company_name) VALUES ($1, 'Acme Schools', 'Acme Schools') RETURNING id`,
  [companyId]
);
const customerId = Number(custRes.rows[0].id);
await db.query(
  `INSERT INTO invoices (company_id, customer_id, invoice_number, invoice_date, due_date, subtotal, tax_amount, total, balance_due, status)
   VALUES ($1, $2, 'INV-PI-001', CURRENT_DATE - INTERVAL '40 days', CURRENT_DATE - INTERVAL '25 days', 5000, 0, 5000, 5000, 'overdue')`,
  [companyId, customerId]
);

await test('0152 enforces FORCE ROW LEVEL SECURITY on ocr_extractions and new tables', async () => {
  const res = await db.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
    `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
      WHERE c.relname IN ('ocr_extractions', 'ai_workflow_runs', 'ai_workflow_steps', 'ai_automations', 'ai_automation_runs')
      ORDER BY c.relname`
  );
  assert.equal(res.rows.length, 5, 'Expected all 5 AI tables to exist');
  for (const r of res.rows) {
    assert.equal(r.relrowsecurity, true, `${r.relname} must enable RLS`);
    assert.equal(r.relforcerowsecurity, true, `${r.relname} must FORCE RLS`);
  }
});

await test('RBAC splits ai:admin from operational ai:read/ai:write', () => {
  assert.equal(hasPermission('Administrator', 'ai:admin'), true);
  assert.equal(hasPermission('Accountant', 'ai:admin'), false);
  assert.equal(hasPermission('Bookkeeper', 'ai:admin'), false);
  assert.equal(hasPermission('ProductionManager', 'ai:admin'), false);
  assert.equal(hasPermission('Read-Only', 'ai:admin'), false);

  assert.equal(hasPermission('Accountant', 'ai:read'), true);
  assert.equal(hasPermission('Accountant', 'ai:write'), true);
  assert.equal(hasPermission('Bookkeeper', 'ai:read'), true);
  assert.equal(hasPermission('ProductionManager', 'ai:write'), true);
  assert.equal(hasPermission('Read-Only', 'ai:read'), true);
  assert.equal(hasPermission('Read-Only', 'ai:write'), false);
});

await test('reserveAttempt enforces monthlyCostLimit (AI_COST_BUDGET_EXCEEDED)', async () => {
  await upsertAiBudget(db as any, companyId, {
    monthlyTokenLimit: 1_000_000,
    monthlyCostLimit: 0.01,
    costPer1kTokens: 1.0,
  });
  await assert.rejects(
    () =>
      reserveAttempt(db as any, companyId, randomUUID(), 1, 'openai', 'gpt-4o-mini', [
        { role: 'user', content: 'Hello world' },
      ], 100),
    (err: any) => err?.statusCode === 429 && err?.code === 'AI_COST_BUDGET_EXCEEDED'
  );
  // Restore generous budget for remaining tests
  await upsertAiBudget(db as any, companyId, {
    monthlyTokenLimit: 1_000_000,
    monthlyCostLimit: 100,
    costPer1kTokens: 0.002,
  });
});

await test('prepareChat does not duplicate current user message', async () => {
  const prep = await prepareChat(db as any, companyId, userId, 'Administrator', 'Prime Intel Co', null, 'How are our overdue invoices?');
  const userMsgs = prep.messages.filter((m) => m.role === 'user');
  assert.equal(userMsgs.length, 1, `Expected 1 user message in first turn, got ${userMsgs.length}`);
});

await test('finalizeChat marks auto-proposed actions with created_by_ai = true', async () => {
  const prep = await prepareChat(db as any, companyId, userId, 'Administrator', 'Prime Intel Co', null, 'Prepare a quote draft');
  const rawJson = JSON.stringify({
    claims: [],
    explanation: 'Prepared a draft quote proposal.',
    proposedAction: {
      actionType: 'create_quote_draft',
      description: 'AI draft quote test',
      parameters: { customerId, title: 'Test', lines: [{ description: 'Book', quantity: 10, unitPrice: 50 }] },
    },
  });
  await finalizeChat(db as any, companyId, prep, { content: rawJson, usage: { totalTokens: 50 } });
  const row = await db.query<{ created_by_ai: boolean }>(
    `SELECT created_by_ai FROM ai_proposed_actions WHERE company_id = $1 AND description = 'AI draft quote test' LIMIT 1`,
    [companyId]
  );
  assert.equal(row.rows.length, 1);
  assert.equal(row.rows[0].created_by_ai, true, 'Chat auto-proposals must set created_by_ai = true');
});

await test('detectAnomalies refreshes open alert occurrence_count and populates impact/recommendedAction', async () => {
  const first = await detectAnomalies(db as any, companyId);
  const ar1 = first.find((a) => a.anomalyType === 'overdue_receivables');
  assert.ok(ar1, 'Expected overdue_receivables alert');
  assert.ok(ar1.impactSummary, 'Expected impactSummary');
  assert.ok(ar1.recommendedAction, 'Expected recommendedAction');

  const second = await detectAnomalies(db as any, companyId);
  const arAll = second.filter((a) => a.anomalyType === 'overdue_receivables');
  assert.equal(arAll.length, 1, 'Should not duplicate open alert');
  assert.equal(arAll[0].occurrenceCount, 2, 'Should increment occurrenceCount on refresh');
});

await test('aiToolRegistry & specialists enforce RBAC and execute cross-module investigation', async () => {
  const adminTools = listAuthorizedTools('Administrator');
  assert.ok(adminTools.length >= 8, `Expected >=8 tools for Administrator, got ${adminTools.length}`);
  const prodTools = listAuthorizedTools('ProductionManager').map((t) => t.id);
  assert.equal(prodTools.includes('cashbook_gl_reconciliation'), false, 'ProductionManager must not access GL reconciliation');

  const specialists = listSpecialistsForRole('Administrator');
  assert.equal(specialists.length, 9, 'Expected 9 specialist agents');
  assert.ok(specialists.every((s) => s.available));

  const inv = await runCrossModuleInvestigation(db as any, companyId, 'Administrator', 'Which customers have overdue balances and how does this month compare?');
  assert.ok(inv.specialistIds.includes('ar_overdue_analysis'));
  assert.ok(inv.specialistIds.includes('period_comparison'));
  assert.ok(inv.kpis.length >= 4);
  assert.ok(inv.suggestedActions.some((a) => a.target === 'review_overdue_customers'));
});

await test('aiWorkflowEngine runs 3 workflows, honors idempotency, pauses at approval checkpoint, and cancels', async () => {
  const run1 = await startWorkflowRun(db as any, companyId, actor, {
    workflowType: 'review_overdue_customers',
    idempotencyKey: 'pi-wf-overdue-1',
  });
  assert.equal(run1.status, 'awaiting_approval');
  const dup = await startWorkflowRun(db as any, companyId, actor, {
    workflowType: 'review_overdue_customers',
    idempotencyKey: 'pi-wf-overdue-1',
  });
  assert.equal(dup.id, run1.id, 'Idempotency key must return existing run');

  const checkpoint = (run1.steps || []).find((s) => s.requiresApproval && s.status === 'prepared');
  assert.ok(checkpoint, 'Expected prepared approval checkpoint step');
  const completed = await approveWorkflowStep(db as any, companyId, actor, run1.id, checkpoint.id);
  assert.equal(completed.status, 'completed');

  const examRun = await startWorkflowRun(db as any, companyId, actor, { workflowType: 'prepare_exam_production' });
  assert.equal(examRun.status, 'awaiting_approval');
  const cancelled = await cancelWorkflowRun(db as any, companyId, actor, examRun.id);
  assert.equal(cancelled.status, 'cancelled');

  const finRun = await startWorkflowRun(db as any, companyId, actor, { workflowType: 'investigate_financial_anomalies' });
  assert.equal(finRun.status, 'awaiting_approval');
});

await test('aiAutomationService creates, runs, pauses, resumes, and records history', async () => {
  const auto = await createAutomation(db as any, companyId, actor, {
    automationType: 'daily_briefing',
    frequency: 'daily',
  });
  assert.equal(auto.enabled, true);

  const manual = await runAutomationNow(db as any, companyId, auto.id, 'manual');
  assert.equal(manual.status, 'completed');
  assert.ok(manual.summary);

  const paused = await updateAutomation(db as any, companyId, actor, auto.id, { paused: true });
  assert.ok(paused.pausedAt);

  const dueWhilePaused = await runDueAutomationsForCompany(db as any, companyId, new Date(Date.now() + 86_400_000 * 5));
  assert.equal(dueWhilePaused, 0, 'Paused automations must not fire');

  await updateAutomation(db as any, companyId, actor, auto.id, { paused: false, frequency: 'hourly' });
  const dueAfterResume = await runDueAutomationsForCompany(db as any, companyId, new Date(Date.now() + 86_400_000));
  assert.equal(dueAfterResume, 1, 'Resumed due automation should run');

  const history = await listAutomationRuns(db as any, companyId, auto.id);
  assert.equal(history.length, 2);
});

await db.close();

console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
if (failed) process.exitCode = 1;
