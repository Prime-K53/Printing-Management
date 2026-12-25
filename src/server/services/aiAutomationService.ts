/**
 * Prime Intelligence — Recurring & Event-Triggered AI Automations.
 *
 * Supports configuring, pausing, disabling, manually running, and scheduling
 * recurring briefings and monitors with full execution history.
 */
import type { Transaction } from '@electric-sql/pglite';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import { getToolById } from './aiToolRegistry.ts';
import { detectAnomalies, writeAiAuditLog } from './aiService.ts';
import { runPredictiveChecks } from './predictiveService.ts';

export type AutomationType =
  | 'daily_briefing'
  | 'weekly_production_report'
  | 'overdue_ar_monitor'
  | 'inventory_shortage_alert'
  | 'supplier_price_monitor'
  | 'production_deadline_monitor'
  | 'monthly_financial_analysis'
  | 'unusual_txn_monitor'
  | 'enterprise_monitoring_sweep';

export type AutomationFrequency = 'hourly' | 'daily' | 'weekly' | 'monthly' | 'manual' | 'event';

export const AUTOMATION_EVENTS = [
  'invoice.overdue',
  'bill.created',
  'bill.anomaly',
  'inventory.low_stock',
  'job.completed',
  'job.delayed',
  'ocr.needs_review',
  'workflow.failed',
] as const;

export const AUTOMATION_CATALOG: Array<{
  type: AutomationType;
  label: string;
  description: string;
  defaultFrequency: AutomationFrequency;
  defaultTriggerEvent?: string;
}> = [
  { type: 'daily_briefing', label: 'Daily Management Briefing', description: 'Cross-module KPI snapshot covering revenue, overdue AR, stock risks, and job margin.', defaultFrequency: 'daily' },
  { type: 'weekly_production_report', label: 'Weekly Production Performance Report', description: 'Job profitability, variance, and finite press capacity bottlenecks.', defaultFrequency: 'weekly' },
  { type: 'overdue_ar_monitor', label: 'Daily Overdue Customer Monitor', description: 'Scans overdue receivables above configured grace threshold and refreshes alerts.', defaultFrequency: 'daily', defaultTriggerEvent: 'invoice.overdue' },
  { type: 'inventory_shortage_alert', label: 'Inventory Shortage Monitor', description: 'Checks 30-day confirmed production demand against stock on hand and incoming POs.', defaultFrequency: 'daily', defaultTriggerEvent: 'inventory.low_stock' },
  { type: 'supplier_price_monitor', label: 'Supplier Price & Reliability Monitor', description: 'Scores vendor reliability, overdue POs, and historical bill variance.', defaultFrequency: 'weekly', defaultTriggerEvent: 'bill.created' },
  { type: 'production_deadline_monitor', label: 'Production Deadline Monitor', description: 'Flags active printing/exam jobs projected to finish past due dates.', defaultFrequency: 'daily', defaultTriggerEvent: 'job.delayed' },
  { type: 'monthly_financial_analysis', label: 'Monthly Financial Analysis', description: 'Compares current vs prior month revenue, expenses, and operating margin.', defaultFrequency: 'monthly' },
  { type: 'unusual_txn_monitor', label: 'Unusual Transaction Monitor', description: 'Scans duplicate supplier bills, 3x outlier expenses, and cashbook-vs-GL differences.', defaultFrequency: 'daily', defaultTriggerEvent: 'bill.anomaly' },
  { type: 'enterprise_monitoring_sweep', label: 'Enterprise-Wide Monitoring Sweep', description: 'Runs proactive Phase 4 checks across finance, inventory, printing production, purchasing, commercial, communications, and people with deduplication.', defaultFrequency: 'daily' },
];

function computeNextRunAt(frequency: AutomationFrequency, from = new Date()): string | null {
  if (frequency === 'manual' || frequency === 'event') return null;
  const d = new Date(from.getTime());
  if (frequency === 'hourly') d.setUTCHours(d.getUTCHours() + 1);
  else if (frequency === 'daily') d.setUTCDate(d.getUTCDate() + 1);
  else if (frequency === 'weekly') d.setUTCDate(d.getUTCDate() + 7);
  else if (frequency === 'monthly') d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString();
}

export interface AiAutomationRecord {
  id: number;
  automationType: AutomationType;
  name: string;
  description: string | null;
  frequency: AutomationFrequency;
  triggerEvent: string | null;
  dedupWindowMinutes: number;
  failureCount: number;
  lastNotificationAt: string | null;
  authorityLevel: string;
  config: Record<string, unknown>;
  enabled: boolean;
  pausedAt: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
  createdAt: string;
}

function mapAutomation(r: any): AiAutomationRecord {
  return {
    id: Number(r.id),
    automationType: r.automation_type,
    name: r.name,
    description: r.description ?? null,
    frequency: r.frequency,
    triggerEvent: r.trigger_event ?? null,
    dedupWindowMinutes: Number(r.dedup_window_minutes ?? 60),
    failureCount: Number(r.failure_count ?? 0),
    lastNotificationAt: r.last_notification_at ?? null,
    authorityLevel: r.authority_level,
    config: r.config_jsonb ?? {},
    enabled: Boolean(r.enabled),
    pausedAt: r.paused_at ?? null,
    nextRunAt: r.next_run_at ?? null,
    lastRunAt: r.last_run_at ?? null,
    lastStatus: r.last_status ?? null,
    lastError: r.last_error ?? null,
    createdAt: r.created_at,
  };
}

export async function listAutomations(tx: Transaction, companyId: number): Promise<AiAutomationRecord[]> {
  const res = await tx.query<any>(
    `SELECT * FROM ai_automations WHERE company_id = $1 ORDER BY created_at DESC`,
    [companyId]
  );
  return res.rows.map(mapAutomation);
}

const VALID_FREQUENCIES = new Set(['hourly', 'daily', 'weekly', 'monthly', 'manual', 'event']);

export async function createAutomation(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    automationType: string;
    name?: string;
    frequency?: string;
    triggerEvent?: string | null;
    dedupWindowMinutes?: number;
    authorityLevel?: string;
    config?: Record<string, unknown>;
  }
): Promise<AiAutomationRecord> {
  const meta = AUTOMATION_CATALOG.find((c) => c.type === input.automationType);
  if (!meta) {
    throw new AccountingError(400, `Unsupported automation type: ${input.automationType}`, 'AI_AUTOMATION_INVALID_TYPE');
  }
  const freq = (VALID_FREQUENCIES.has(String(input.frequency || ''))
    ? input.frequency
    : meta.defaultFrequency) as AutomationFrequency;
  const triggerEvent = freq === 'event'
    ? String(input.triggerEvent || meta.defaultTriggerEvent || '').trim().slice(0, 64) || null
    : (input.triggerEvent ? String(input.triggerEvent).trim().slice(0, 64) : null);
  if (freq === 'event' && !triggerEvent) {
    throw new AccountingError(400, 'triggerEvent is required for event-triggered automations', 'AI_AUTOMATION_INVALID_EVENT');
  }
  const dedupWindowMinutes = Math.min(10080, Math.max(0, Math.floor(Number(input.dedupWindowMinutes ?? 60))));
  const authority = ['observe', 'recommend', 'prepare'].includes(String(input.authorityLevel || ''))
    ? String(input.authorityLevel)
    : 'observe';
  const nextRunAt = computeNextRunAt(freq);
  const ins = await tx.query<any>(
    `INSERT INTO ai_automations
       (company_id, automation_type, name, description, frequency, trigger_event, dedup_window_minutes, authority_level, config_jsonb, enabled, next_run_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, TRUE, $10, $11)
     RETURNING *`,
    [
      companyId,
      meta.type,
      String(input.name || meta.label).slice(0, 255),
      meta.description,
      freq,
      triggerEvent,
      dedupWindowMinutes,
      authority,
      JSON.stringify(input.config ?? {}),
      nextRunAt,
      actor.userId,
    ]
  );
  await writeAiAuditLog(tx, companyId, actor.userId, 'AI_AUTOMATION_CREATED', `type=${meta.type}, freq=${freq}${triggerEvent ? `, event=${triggerEvent}` : ''}`);
  return mapAutomation(ins.rows[0]);
}

export async function updateAutomation(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  id: number,
  patch: { enabled?: boolean; paused?: boolean; frequency?: string; triggerEvent?: string | null; dedupWindowMinutes?: number; name?: string }
): Promise<AiAutomationRecord> {
  const curRes = await tx.query<any>(`SELECT * FROM ai_automations WHERE company_id = $1 AND id = $2 FOR UPDATE`, [companyId, id]);
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Automation not found', 'AI_AUTOMATION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  const nextFreq = (patch.frequency && VALID_FREQUENCIES.has(patch.frequency)
    ? patch.frequency
    : cur.frequency) as AutomationFrequency;
  const triggerEvent = patch.triggerEvent !== undefined
    ? (patch.triggerEvent ? String(patch.triggerEvent).trim().slice(0, 64) : null)
    : cur.trigger_event;
  const dedupWindowMinutes = patch.dedupWindowMinutes !== undefined
    ? Math.min(10080, Math.max(0, Math.floor(Number(patch.dedupWindowMinutes))))
    : Number(cur.dedup_window_minutes ?? 60);
  const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : Boolean(cur.enabled);
  const pausedAt = patch.paused === true ? new Date().toISOString() : patch.paused === false ? null : cur.paused_at;
  const nextRunAt = enabled && !pausedAt
    ? (nextFreq === 'manual' || nextFreq === 'event' ? null : (patch.frequency ? computeNextRunAt(nextFreq) : cur.next_run_at || computeNextRunAt(nextFreq)))
    : null;

  const upd = await tx.query<any>(
    `UPDATE ai_automations
        SET name = $3, frequency = $4, trigger_event = $5, dedup_window_minutes = $6,
            enabled = $7, paused_at = $8, next_run_at = $9, updated_at = NOW()
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    [companyId, id, patch.name ? String(patch.name).slice(0, 255) : cur.name, nextFreq, triggerEvent, dedupWindowMinutes, enabled, pausedAt, nextRunAt]
  );
  await writeAiAuditLog(tx, companyId, actor.userId, 'AI_AUTOMATION_UPDATED', `id=${id}, enabled=${enabled}, paused=${Boolean(pausedAt)}`);
  return mapAutomation(upd.rows[0]);
}

export async function deleteAutomation(tx: Transaction, companyId: number, actor: ActorContext, id: number): Promise<boolean> {
  const del = await tx.query(`DELETE FROM ai_automations WHERE company_id = $1 AND id = $2 RETURNING id`, [companyId, id]);
  if (del.rows.length === 0) throw new AccountingError(404, 'Automation not found', 'AI_AUTOMATION_NOT_FOUND');
  await writeAiAuditLog(tx, companyId, actor.userId, 'AI_AUTOMATION_DELETED', `id=${id}`);
  return true;
}

export async function listAutomationRuns(tx: Transaction, companyId: number, automationId?: number, limit = 30) {
  const res = await tx.query<any>(
    `SELECT r.*, a.name AS automation_name, a.automation_type
       FROM ai_automation_runs r
       JOIN ai_automations a ON a.company_id = r.company_id AND a.id = r.automation_id
      WHERE r.company_id = $1 AND ($2::BIGINT IS NULL OR r.automation_id = $2)
      ORDER BY r.started_at DESC
      LIMIT $3`,
    [companyId, automationId ?? null, Math.min(100, Math.max(1, limit))]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    automationId: Number(r.automation_id),
    automationName: r.automation_name,
    automationType: r.automation_type,
    triggerSource: r.trigger_source,
    status: r.status,
    summary: r.summary ?? null,
    result: r.result_jsonb ?? null,
    error: r.error ?? null,
    startedAt: r.started_at,
    completedAt: r.completed_at ?? null,
  }));
}

async function executeAutomationPayload(tx: Transaction, companyId: number, type: AutomationType): Promise<{ summary: string; result: Record<string, unknown> }> {
  switch (type) {
    case 'daily_briefing': {
      const [rev, ar, inv] = await Promise.all([
        getToolById('period_comparison')!.execute(tx, companyId, {}),
        getToolById('ar_overdue_analysis')!.execute(tx, companyId, {}),
        getToolById('material_requirements_30d')!.execute(tx, companyId, {}),
      ]);
      return {
        summary: `${rev.summary} | ${ar.summary} | ${inv.summary}`,
        result: { kpis: [...rev.kpis.slice(0, 2), ...ar.kpis.slice(0, 1), ...inv.kpis.slice(1, 2)] },
      };
    }
    case 'weekly_production_report': {
      const [jp, cap] = await Promise.all([
        getToolById('printing_job_profitability')!.execute(tx, companyId, {}),
        getToolById('production_capacity_bottlenecks')!.execute(tx, companyId, { horizonDays: 14 }),
      ]);
      return { summary: `${jp.summary} | ${cap.summary}`, result: { kpis: [...jp.kpis, ...cap.kpis] } };
    }
    case 'overdue_ar_monitor': {
      await detectAnomalies(tx, companyId);
      const ar = await getToolById('ar_overdue_analysis')!.execute(tx, companyId, {});
      return { summary: ar.summary, result: { kpis: ar.kpis } };
    }
    case 'inventory_shortage_alert': {
      await runPredictiveChecks(tx, companyId);
      const inv = await getToolById('material_requirements_30d')!.execute(tx, companyId, {});
      return { summary: inv.summary, result: { kpis: inv.kpis } };
    }
    case 'supplier_price_monitor': {
      const sup = await getToolById('supplier_price_changes')!.execute(tx, companyId, {});
      return { summary: sup.summary, result: { kpis: sup.kpis } };
    }
    case 'production_deadline_monitor': {
      const cap = await getToolById('production_capacity_bottlenecks')!.execute(tx, companyId, { horizonDays: 14 });
      return { summary: cap.summary, result: { kpis: cap.kpis } };
    }
    case 'monthly_financial_analysis': {
      const p = await getToolById('period_comparison')!.execute(tx, companyId, {});
      return { summary: p.summary, result: { kpis: p.kpis } };
    }
    case 'unusual_txn_monitor': {
      await runPredictiveChecks(tx, companyId);
      const [un, rec] = await Promise.all([
        getToolById('unusual_financial_transactions')!.execute(tx, companyId, {}),
        getToolById('cashbook_gl_reconciliation')!.execute(tx, companyId, {}),
      ]);
      return { summary: `${un.summary} | ${rec.summary}`, result: { kpis: [...un.kpis, ...rec.kpis] } };
    }
    case 'enterprise_monitoring_sweep': {
      const { runEnterpriseMonitoringSweep } = await import('./enterpriseIntelligenceService.ts');
      const res = await runEnterpriseMonitoringSweep(tx, companyId, { triggerSource: 'automation' });
      return { summary: res.summary, result: { ...res } };
    }
  }
}

export async function runAutomationNow(
  tx: Transaction,
  companyId: number,
  automationId: number,
  triggerSource: 'scheduler' | 'manual' | 'event' = 'manual',
  now = new Date(),
  opts: { eventPayload?: Record<string, unknown>; skipDedup?: boolean } = {}
) {
  const curRes = await tx.query<any>(
    `SELECT * FROM ai_automations WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, automationId]
  );
  if (curRes.rows.length === 0) throw new AccountingError(404, 'Automation not found', 'AI_AUTOMATION_NOT_FOUND');
  const auto = curRes.rows[0];

  // For scheduled/event runs verify creator account is still active.
  if (triggerSource !== 'manual' && auto.created_by) {
    const uRes = await tx.query<{ is_active: boolean }>(
      `SELECT is_active FROM users WHERE id = $1 LIMIT 1`,
      [auto.created_by]
    ).catch(() => ({ rows: [] as Array<{ is_active: boolean }> }));
    if (uRes.rows.length > 0 && uRes.rows[0].is_active === false) {
      return {
        runId: null,
        status: 'suppressed',
        suppressed: true,
        reason: 'creator_inactive',
      };
    }
  }

  // Deduplication suppression window for scheduler/event triggers.
  const dedupMinutes = Number(auto.dedup_window_minutes ?? 60);
  if (triggerSource !== 'manual' && !opts.skipDedup && dedupMinutes > 0 && auto.last_notification_at) {
    const lastMs = new Date(auto.last_notification_at).getTime();
    if (Number.isFinite(lastMs) && now.getTime() - lastMs < dedupMinutes * 60_000) {
      return {
        runId: null,
        status: 'suppressed',
        suppressed: true,
        reason: 'dedup_window_active',
        nextAllowedAt: new Date(lastMs + dedupMinutes * 60_000).toISOString(),
      };
    }
  }

  const runIns = await tx.query<{ id: number }>(
    `INSERT INTO ai_automation_runs (company_id, automation_id, trigger_source, status, started_at)
     VALUES ($1, $2, $3, 'running', NOW()) RETURNING id`,
    [companyId, automationId, triggerSource]
  );
  const runId = Number(runIns.rows[0].id);

  try {
    const out = await executeAutomationPayload(tx, companyId, auto.automation_type as AutomationType);
    const enrichedResult = opts.eventPayload ? { ...out.result, eventPayload: opts.eventPayload } : out.result;
    await tx.query(
      `UPDATE ai_automation_runs
          SET status = 'completed', summary = $3, result_jsonb = $4::jsonb, completed_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, runId, out.summary, JSON.stringify(enrichedResult)]
    );
    await tx.query(
      `UPDATE ai_automations
          SET last_run_at = $3, last_notification_at = $3, last_status = 'completed', last_error = NULL,
              failure_count = 0, next_run_at = $4, updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, automationId, now.toISOString(), computeNextRunAt(auto.frequency as AutomationFrequency, now)]
    );
    return { runId, status: 'completed', suppressed: false, summary: out.summary, result: enrichedResult };
  } catch (err: any) {
    const message = String(err?.message || 'Automation run failed');
    await tx.query(
      `UPDATE ai_automation_runs SET status = 'failed', error = $3, completed_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, runId, message]
    );
    await tx.query(
      `UPDATE ai_automations
          SET last_run_at = $3, last_status = 'failed', last_error = $4,
              failure_count = COALESCE(failure_count, 0) + 1,
              next_run_at = $5, updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, automationId, now.toISOString(), message, computeNextRunAt(auto.frequency as AutomationFrequency, now)]
    );
    return { runId, status: 'failed', suppressed: false, error: message };
  }
}

export async function runDueAutomationsForCompany(tx: Transaction, companyId: number, now = new Date()): Promise<number> {
  const due = await tx.query<{ id: number }>(
    `SELECT id FROM ai_automations
      WHERE company_id = $1 AND enabled = TRUE AND paused_at IS NULL
        AND frequency <> 'event'
        AND next_run_at IS NOT NULL AND next_run_at <= $2::timestamptz
      ORDER BY next_run_at ASC LIMIT 20`,
    [companyId, now.toISOString()]
  ).catch(() => ({ rows: [] as Array<{ id: number }> }));
  let executed = 0;
  for (const row of due.rows) {
    const res = await runAutomationNow(tx, companyId, Number(row.id), 'scheduler', now);
    if (!res.suppressed) executed++;
  }
  return executed;
}

export async function triggerAutomationsByEvent(
  tx: Transaction,
  companyId: number,
  eventName: string,
  payload: Record<string, unknown> = {},
  now = new Date()
): Promise<{ eventName: string; matched: number; executed: number; suppressed: number; results: any[] }> {
  const cleanEvent = String(eventName || '').trim().slice(0, 64);
  if (!cleanEvent) {
    throw new AccountingError(400, 'eventName is required', 'AI_AUTOMATION_INVALID_EVENT');
  }
  const matches = await tx.query<{ id: number }>(
    `SELECT id FROM ai_automations
      WHERE company_id = $1 AND enabled = TRUE AND paused_at IS NULL
        AND frequency = 'event' AND trigger_event = $2
      ORDER BY id ASC LIMIT 20`,
    [companyId, cleanEvent]
  );
  const results: any[] = [];
  let executed = 0;
  let suppressed = 0;
  for (const row of matches.rows) {
    const r = await runAutomationNow(tx, companyId, Number(row.id), 'event', now, { eventPayload: payload });
    results.push({ automationId: Number(row.id), ...r });
    if (r.suppressed) suppressed++;
    else executed++;
  }
  return { eventName: cleanEvent, matched: matches.rows.length, executed, suppressed, results };
}
