/**
 * Prime Intelligence — Controlled Multi-Step Workflow Execution Engine.
 *
 * Implements real, database-backed multi-step workflows with:
 *  - Authority levels: observe -> recommend -> prepare -> execute
 *  - Idempotency keys (prevents duplicate runs)
 *  - Step-level status tracking & approval checkpoints
 *  - Failure handling & explicit retry
 *  - Audit logging via ai_audit_logs
 */
import type { Transaction } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import { hasPermission } from '../permissions.ts';
import { getToolById, type AuthorityLevel } from './aiToolRegistry.ts';
import { writeAiAuditLog, proposeAction } from './aiService.ts';

export type WorkflowFailureClass =
  | 'timeout'
  | 'permission'
  | 'validation'
  | 'transient'
  | 'internal';

export function classifyWorkflowFailure(err: unknown): WorkflowFailureClass {
  const e = err as any;
  const code = String(e?.code || '').toUpperCase();
  const msg = String(e?.message || '').toLowerCase();
  if (code === 'AI_WORKFLOW_TIMEOUT' || msg.includes('timed out') || msg.includes('timeout')) return 'timeout';
  if (code === 'PERMISSION_DENIED' || e?.statusCode === 403 || msg.includes('permission')) return 'permission';
  if (e?.statusCode === 400 || e?.statusCode === 422 || msg.includes('invalid') || msg.includes('required')) return 'validation';
  if (code.includes('TIMEOUT') || code.includes('CIRCUIT') || msg.includes('deadlock') || msg.includes('econnreset') || msg.includes('network')) {
    return 'transient';
  }
  return 'internal';
}

export async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new AccountingError(504, `Step '${label}' timed out after ${timeoutMs}ms`, 'AI_WORKFLOW_TIMEOUT'));
        }, Math.max(100, timeoutMs));
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type WorkflowType =
  | 'prepare_exam_production'
  | 'investigate_financial_anomalies'
  | 'review_overdue_customers'
  | 'prepare_material_replenishment'
  | 'review_production_cost_overruns';

export interface WorkflowStepDefinition {
  stepKey: string;
  title: string;
  agentName: string;
  authorityLevel: AuthorityLevel;
  requiresApproval: boolean;
  run: (tx: Transaction, companyId: number, actor: ActorContext, context: Record<string, unknown>, prevOutputs: Record<string, any>) => Promise<Record<string, unknown>>;
}

export interface WorkflowDefinition {
  type: WorkflowType;
  title: string;
  description: string;
  defaultAuthority: AuthorityLevel;
  steps: WorkflowStepDefinition[];
}

export const WORKFLOW_DEFINITIONS: Record<WorkflowType, WorkflowDefinition> = {
  prepare_exam_production: {
    type: 'prepare_exam_production',
    title: 'Prepare Confirmed Examination Orders for Production',
    description: 'Retrieves due exam batches, checks inventory availability & shortages, evaluates finite press capacity, flags profitability risks, and prepares a consolidated production & replenishment plan.',
    defaultAuthority: 'prepare',
    steps: [
      {
        stepKey: 'load_exam_orders',
        title: 'Retrieve confirmed examination orders & due dates',
        agentName: 'Production Planning Agent',
        authorityLevel: 'observe',
        requiresApproval: false,
        run: async (tx, companyId) => {
          const res = await tx.query<any>(
            `SELECT id, assessment_name, class_name, learners_count, class_revenue::text AS class_revenue,
                    contract_id, invoice_id, created_at::text AS created_at
               FROM exam_assessment_batches
              WHERE company_id = $1 AND invoice_id IS NULL
              ORDER BY created_at DESC
              LIMIT 50`,
            [companyId]
          );
          return {
            batchCount: res.rows.length,
            batches: res.rows,
            summary: `Found ${res.rows.length} unbilled examination/assessment batch(es) requiring planning.`,
          };
        },
      },
      {
        stepKey: 'check_materials',
        title: 'Analyse 30-day material requirements & inventory shortages',
        agentName: 'Inventory Intelligence Agent',
        authorityLevel: 'observe',
        requiresApproval: false,
        run: async (tx, companyId) => {
          const tool = getToolById('material_requirements_30d')!;
          const result = await tool.execute(tx, companyId, {});
          return {
            summary: result.summary,
            kpis: result.kpis,
            shortageCount: Array.isArray(result.data.shortages) ? result.data.shortages.length : 0,
            shortages: result.data.shortages ?? [],
          };
        },
      },
      {
        stepKey: 'check_press_capacity',
        title: 'Identify machine capacity conflicts & deadline risks',
        agentName: 'Production Planning Agent',
        authorityLevel: 'observe',
        requiresApproval: false,
        run: async (tx, companyId) => {
          const tool = getToolById('production_capacity_bottlenecks')!;
          const result = await tool.execute(tx, companyId, { horizonDays: 14 });
          return {
            summary: result.summary,
            kpis: result.kpis,
            bottleneckCount: Array.isArray(result.data.bottlenecks) ? result.data.bottlenecks.length : 0,
            lateJobCount: Array.isArray(result.data.lateJobs) ? result.data.lateJobs.length : 0,
          };
        },
      },
      {
        stepKey: 'evaluate_cost_profitability',
        title: 'Evaluate job profitability & cost variances',
        agentName: 'Printing Estimating Agent',
        authorityLevel: 'recommend',
        requiresApproval: false,
        run: async (tx, companyId) => {
          const tool = getToolById('printing_job_profitability')!;
          const result = await tool.execute(tx, companyId, {});
          return {
            summary: result.summary,
            kpis: result.kpis,
            unprofitableCount: Number(result.data.unprofitableCount ?? 0),
          };
        },
      },
      {
        stepKey: 'prepare_production_plan',
        title: 'Approve consolidated production & replenishment plan',
        agentName: 'Management Reporting Agent',
        authorityLevel: 'prepare',
        requiresApproval: true,
        run: async (_tx, _companyId, _actor, _ctx, prev) => {
          const batchCount = Number(prev.load_exam_orders?.batchCount ?? 0);
          const shortageCount = Number(prev.check_materials?.shortageCount ?? 0);
          const bottlenecks = Number(prev.check_press_capacity?.bottleneckCount ?? 0);
          const lateJobs = Number(prev.check_press_capacity?.lateJobCount ?? 0);
          return {
            status: 'plan_approved',
            summary: `Production readiness confirmed for ${batchCount} exam batch(es): ${shortageCount} material shortage(s), ${bottlenecks} bottleneck machine(s), ${lateJobs} late-risk job(s) logged for action.`,
            nextActions: [
              shortageCount > 0 ? `Raise purchase requisitions for ${shortageCount} short material item(s).` : 'Stock levels cover planned demand.',
              bottlenecks > 0 ? `Re-sequence ${bottlenecks} overloaded press(es) in Production Planning.` : 'No press capacity conflicts detected.',
            ],
          };
        },
      },
    ],
  },

  investigate_financial_anomalies: {
    type: 'investigate_financial_anomalies',
    title: 'Investigate Unusual Financial Transactions',
    description: 'Scans duplicate bills, outlier expenses, cashbook-vs-GL differences, and month-over-month variances, then prepares corrective recommendations.',
    defaultAuthority: 'recommend',
    steps: [
      {
        stepKey: 'scan_duplicates_outliers',
        title: 'Detect duplicate supplier bills & outlier expenses',
        agentName: 'Financial Control Agent',
        authorityLevel: 'observe',
        requiresApproval: false,
        run: async (tx, companyId) => {
          const tool = getToolById('unusual_financial_transactions')!;
          const result = await tool.execute(tx, companyId, {});
          return { summary: result.summary, kpis: result.kpis, data: result.data };
        },
      },
      {
        stepKey: 'reconcile_cashbook_gl',
        title: 'Check cashbook vs posted general ledger balances',
        agentName: 'Financial Control Agent',
        authorityLevel: 'observe',
        requiresApproval: false,
        run: async (tx, companyId) => {
          const tool = getToolById('cashbook_gl_reconciliation')!;
          const result = await tool.execute(tx, companyId, {});
          return { summary: result.summary, kpis: result.kpis, discrepancyCount: Number(result.data.discrepancyCount ?? 0), totalDiff: Number(result.data.totalDiff ?? 0) };
        },
      },
      {
        stepKey: 'compare_period',
        title: 'Compare current month performance against prior month',
        agentName: 'Business Intelligence Agent',
        authorityLevel: 'observe',
        requiresApproval: false,
        run: async (tx, companyId) => {
          const tool = getToolById('period_comparison')!;
          const result = await tool.execute(tx, companyId, {});
          return { summary: result.summary, kpis: result.kpis };
        },
      },
      {
        stepKey: 'sign_off_findings',
        title: 'Review investigation report & sign off corrective plan',
        agentName: 'Financial Control Agent',
        authorityLevel: 'recommend',
        requiresApproval: true,
        run: async (_tx, _companyId, _actor, _ctx, prev) => {
          const dupExposure = Number(prev.scan_duplicates_outliers?.data?.dupExposure ?? 0);
          const glDiff = Number(prev.reconcile_cashbook_gl?.totalDiff ?? 0);
          return {
            summary: `Financial investigation acknowledged. Quantified duplicate exposure: ${dupExposure.toFixed(2)}; cashbook-vs-GL absolute variance: ${glDiff.toFixed(2)}. No ledger entries were modified automatically.`,
          };
        },
      },
    ],
  },

  review_overdue_customers: {
    type: 'review_overdue_customers',
    title: 'Review Overdue Customer Accounts & Prepare Follow-Ups',
    description: 'Retrieves overdue AR, ranks credit exposure, checks recent commercial activity, and prepares a prioritized follow-up queue for approval.',
    defaultAuthority: 'prepare',
    steps: [
      {
        stepKey: 'retrieve_overdue_ar',
        title: 'Retrieve overdue customer accounts & exposure',
        agentName: 'Financial Control Agent',
        authorityLevel: 'observe',
        requiresApproval: false,
        run: async (tx, companyId) => {
          const tool = getToolById('ar_overdue_analysis')!;
          const result = await tool.execute(tx, companyId, {});
          return {
            summary: result.summary,
            kpis: result.kpis,
            customers: result.data.customers ?? [],
            totalOverdue: Number(result.data.totalOverdue ?? 0),
          };
        },
      },
      {
        stepKey: 'prioritize_follow_ups',
        title: 'Prepare prioritized customer follow-up messages (drafts)',
        agentName: 'Sales & Customer Intelligence Agent',
        authorityLevel: 'prepare',
        requiresApproval: false,
        run: async (_tx, _companyId, _actor, _ctx, prev) => {
          const customers = Array.isArray(prev.retrieve_overdue_ar?.customers) ? prev.retrieve_overdue_ar.customers : [];
          const drafts = customers.slice(0, 15).map((c: any, idx: number) => ({
            priority: idx + 1,
            customerId: Number(c.customer_id),
            customerName: String(c.company_name),
            overdueBalance: Number(c.overdue_balance || 0).toFixed(2),
            maxDaysOverdue: Number(c.max_days_overdue || 0),
            draftSubject: `Payment Reminder — Overdue Account (${Number(c.max_days_overdue || 0)} days past due)`,
            draftBody: `Dear ${c.company_name}, our records show ${c.invoice_count} overdue invoice(s) totalling ${Number(c.overdue_balance || 0).toFixed(2)}. Please confirm payment status or let us know if you require a copy of your statement.`,
          }));
          return {
            draftCount: drafts.length,
            drafts,
            summary: `Prepared ${drafts.length} prioritized overdue follow-up draft(s). No external messages were dispatched.`,
          };
        },
      },
      {
        stepKey: 'approve_follow_up_queue',
        title: 'Approve customer follow-up draft queue',
        agentName: 'Sales & Customer Intelligence Agent',
        authorityLevel: 'execute',
        requiresApproval: true,
        run: async (tx, companyId, actor, _ctx, prev) => {
          const count = Number(prev.prioritize_follow_ups?.draftCount ?? 0);
          await writeAiAuditLog(
            tx,
            companyId,
            actor.userId,
            'AI_WORKFLOW_FOLLOWUP_APPROVED',
            `Approved ${count} overdue follow-up draft(s) for dispatch`
          );
          return {
            approvedDraftCount: count,
            summary: `Approved ${count} overdue follow-up draft(s). Ready for authorized dispatch via Communications.`,
          };
        },
      },
    ],
  },

  prepare_material_replenishment: {
    type: 'prepare_material_replenishment',
    title: 'Prepare Material Replenishment Plan & Draft Requisitions',
    description: 'Forecasts 30-day shortages across consumption, open job demand, and incoming POs, cross-checks supplier reliability, and prepares draft purchase requisitions for approval.',
    defaultAuthority: 'prepare',
    steps: [
      {
        stepKey: 'forecast_shortages',
        title: 'Evaluate 30-day material demand, cover & stockout dates',
        agentName: 'Inventory Intelligence Agent',
        authorityLevel: 'observe',
        requiresApproval: false,
        run: async (tx, companyId) => {
          const { getInventoryForecast } = await import('./enterpriseIntelligenceService.ts');
          const forecast = await getInventoryForecast(tx, companyId, 30);
          const shortages = forecast.items.filter((i) => i.riskLevel !== 'ok');
          return {
            shortageCount: shortages.length,
            criticalCount: forecast.criticalCount,
            totalEstimatedReplenishmentCost: forecast.totalEstimatedReplenishmentCost,
            shortages: shortages.slice(0, 20),
            summary: `Found ${shortages.length} material shortage risk(s) (${forecast.criticalCount} critical); estimated replenishment cost ${forecast.totalEstimatedReplenishmentCost.toFixed(2)}.`,
          };
        },
      },
      {
        stepKey: 'check_suppliers',
        title: 'Review supplier reliability & overdue POs',
        agentName: 'Procurement Agent',
        authorityLevel: 'observe',
        requiresApproval: false,
        run: async (tx, companyId) => {
          const { getSupplierIntelligence } = await import('./enterpriseIntelligenceService.ts');
          const sup = await getSupplierIntelligence(tx, companyId);
          return {
            supplierCount: sup.supplierCount,
            atRiskSupplierCount: sup.atRiskSupplierCount,
            overduePoCount: sup.commitments.overduePoCount,
            summary: `Reviewed ${sup.supplierCount} supplier(s); ${sup.atRiskSupplierCount} at-risk and ${sup.commitments.overduePoCount} overdue PO(s).`,
          };
        },
      },
      {
        stepKey: 'approve_pr_drafts',
        title: 'Approve draft purchase requisition preparation',
        agentName: 'Procurement Agent',
        authorityLevel: 'prepare',
        requiresApproval: true,
        run: async (tx, companyId, actor, _ctx, prev) => {
          const shortages = Array.isArray(prev.forecast_shortages?.shortages) ? prev.forecast_shortages.shortages : [];
          if (shortages.length === 0) {
            return { summary: 'No replenishment requisitions required — stock covers projected 30-day demand.' };
          }
          const action = await proposeAction(
            tx,
            companyId,
            actor.userId,
            null,
            'create_purchase_requisition_draft',
            `Draft replenishment requisition for ${shortages.length} short material item(s)`,
            {
              demandSource: 'reorder_level',
              items: shortages
                .filter((i: any) => Number(i.recommendedReplenishmentQty || 0) > 0)
                .map((i: any) => ({
                  itemId: i.itemId,
                  name: i.name,
                  quantity: i.recommendedReplenishmentQty,
                  unitCost: i.unitCost,
                })),
            },
            { isAiGenerated: true }
          );
          return {
            proposedActionId: action.id,
            summary: `Staged draft purchase requisition proposal #${action.id} awaiting AP/Procurement approval. No PO committed.`,
          };
        },
      },
    ],
  },

  review_production_cost_overruns: {
    type: 'review_production_cost_overruns',
    title: 'Review Printing Cost Overruns & Deadline Risks',
    description: 'Compares estimated vs actual printing costs, highlights abnormal waste and late-risk jobs, and pauses for production manager sign-off.',
    defaultAuthority: 'recommend',
    steps: [
      {
        stepKey: 'analyse_production_intelligence',
        title: 'Compare estimate vs actual job costs, waste & deadlines',
        agentName: 'Printing Estimating Agent',
        authorityLevel: 'observe',
        requiresApproval: false,
        run: async (tx, companyId) => {
          const { getProductionIntelligence } = await import('./enterpriseIntelligenceService.ts');
          const intel = await getProductionIntelligence(tx, companyId);
          return {
            overrunCount: intel.costVariance.overrunCount,
            wasteLines: intel.wasteAnalysis.linesAboveThreshold,
            lateJobs: intel.deadlineRisks.lateCount,
            bottlenecks: intel.capacitySummary.bottlenecks.length,
            summary: `Detected ${intel.costVariance.overrunCount} cost overrun job(s), ${intel.wasteAnalysis.linesAboveThreshold} high-waste line(s), ${intel.deadlineRisks.lateCount} late-risk job(s), and ${intel.capacitySummary.bottlenecks.length} bottleneck machine(s).`,
          };
        },
      },
      {
        stepKey: 'manager_sign_off',
        title: 'Production manager review & corrective action sign-off',
        agentName: 'Production Planning Agent',
        authorityLevel: 'recommend',
        requiresApproval: true,
        run: async (_tx, _companyId, _actor, _ctx, prev) => {
          const r = prev.analyse_production_intelligence || {};
          return {
            summary: `Production variance review signed off: ${Number(r.overrunCount ?? 0)} overrun job(s), ${Number(r.lateJobs ?? 0)} deadline-risk job(s), ${Number(r.wasteLines ?? 0)} high-waste line(s). No approved jobs were modified automatically.`,
          };
        },
      },
    ],
  },
};

export interface WorkflowStepRecord {
  id: number;
  stepOrder: number;
  stepKey: string;
  title: string;
  agentName: string;
  authorityLevel: AuthorityLevel;
  requiresApproval: boolean;
  status: string;
  output: Record<string, unknown> | null;
  error: string | null;
  failureClass: string | null;
  durationMs: number | null;
  isIdempotent: boolean;
  attempts: number;
  approvedBy: number | null;
  approvedAt: string | null;
  completedAt: string | null;
}

export interface WorkflowRunRecord {
  id: number;
  workflowType: WorkflowType;
  title: string;
  instruction: string | null;
  authorityLevel: AuthorityLevel;
  status: string;
  requestingRole: string | null;
  failureClass: string | null;
  retryCount: number;
  maxRetries: number;
  timeoutMs: number;
  recoveryCheckpoint: string | null;
  toolsInvoked: string[];
  recordsTouched: string[];
  evidenceHash: string | null;
  summary: Record<string, unknown> | null;
  error: string | null;
  createdBy: number;
  approvedBy: number | null;
  createdAt: string;
  completedAt: string | null;
  steps?: WorkflowStepRecord[];
}

function mapStep(r: any): WorkflowStepRecord {
  return {
    id: Number(r.id),
    stepOrder: Number(r.step_order),
    stepKey: r.step_key,
    title: r.title,
    agentName: r.agent_name,
    authorityLevel: r.authority_level,
    requiresApproval: Boolean(r.requires_approval),
    status: r.status,
    output: r.output_jsonb ?? null,
    error: r.error ?? null,
    failureClass: r.failure_class ?? null,
    durationMs: r.duration_ms != null ? Number(r.duration_ms) : null,
    isIdempotent: r.is_idempotent !== false,
    attempts: Number(r.attempts ?? 0),
    approvedBy: r.approved_by ? Number(r.approved_by) : null,
    approvedAt: r.approved_at ?? null,
    completedAt: r.completed_at ?? null,
  };
}

function mapRun(r: any, steps?: WorkflowStepRecord[]): WorkflowRunRecord {
  return {
    id: Number(r.id),
    workflowType: r.workflow_type,
    title: r.title,
    instruction: r.instruction ?? null,
    authorityLevel: r.authority_level,
    status: r.status,
    requestingRole: r.requesting_role ?? null,
    failureClass: r.failure_class ?? null,
    retryCount: Number(r.retry_count ?? 0),
    maxRetries: Number(r.max_retries ?? 3),
    timeoutMs: Number(r.timeout_ms ?? 30000),
    recoveryCheckpoint: r.recovery_checkpoint ?? null,
    toolsInvoked: Array.isArray(r.tools_invoked_jsonb) ? r.tools_invoked_jsonb : [],
    recordsTouched: Array.isArray(r.records_touched_jsonb) ? r.records_touched_jsonb : [],
    evidenceHash: r.evidence_hash ?? null,
    summary: r.summary_jsonb ?? null,
    error: r.error ?? null,
    createdBy: Number(r.created_by),
    approvedBy: r.approved_by ? Number(r.approved_by) : null,
    createdAt: r.created_at,
    completedAt: r.completed_at ?? null,
    ...(steps ? { steps } : {}),
  };
}

export async function listWorkflowRuns(tx: Transaction, companyId: number, limit = 30): Promise<WorkflowRunRecord[]> {
  const res = await tx.query<any>(
    `SELECT * FROM ai_workflow_runs WHERE company_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [companyId, Math.min(100, Math.max(1, limit))]
  );
  return res.rows.map((r) => mapRun(r));
}

export async function getWorkflowRun(tx: Transaction, companyId: number, runId: number): Promise<WorkflowRunRecord> {
  const runRes = await tx.query<any>(
    `SELECT * FROM ai_workflow_runs WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, runId]
  );
  if (runRes.rows.length === 0) {
    throw new AccountingError(404, 'Workflow run not found', 'AI_WORKFLOW_NOT_FOUND');
  }
  const stepsRes = await tx.query<any>(
    `SELECT * FROM ai_workflow_steps WHERE company_id = $1 AND workflow_run_id = $2 ORDER BY step_order ASC`,
    [companyId, runId]
  );
  return mapRun(runRes.rows[0], stepsRes.rows.map(mapStep));
}

/**
 * Create and execute all non-approval-gated steps immediately; pause cleanly at
 * any approval checkpoint (`awaiting_approval`). Idempotency key returns the
 * existing run without re-executing.
 */
export async function startWorkflowRun(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { workflowType: string; instruction?: string; idempotencyKey?: string; context?: Record<string, unknown>; timeoutMs?: number }
): Promise<WorkflowRunRecord> {
  if (!hasPermission(actor.role, 'ai:write')) {
    throw new AccountingError(403, "Role lacks required permission 'ai:write'", 'PERMISSION_DENIED');
  }
  const def = WORKFLOW_DEFINITIONS[input.workflowType as WorkflowType];
  if (!def) {
    throw new AccountingError(400, `Unknown workflow type: ${input.workflowType}`, 'AI_WORKFLOW_INVALID_TYPE');
  }
  const idempKey = input.idempotencyKey?.trim() || null;
  if (idempKey) {
    const existing = await tx.query<{ id: number }>(
      `SELECT id FROM ai_workflow_runs WHERE company_id = $1 AND idempotency_key = $2 LIMIT 1`,
      [companyId, idempKey]
    );
    if (existing.rows.length > 0) {
      return getWorkflowRun(tx, companyId, Number(existing.rows[0].id));
    }
  }
  const timeoutMs = Math.min(120_000, Math.max(1_000, Math.floor(Number(input.timeoutMs ?? 30_000))));

  const runIns = await tx.query<any>(
    `INSERT INTO ai_workflow_runs
       (company_id, workflow_type, title, instruction, idempotency_key, authority_level, status, context_jsonb, requesting_role, timeout_ms, created_by, started_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'executing', $7::jsonb, $8, $9, $10, NOW())
     RETURNING *`,
    [
      companyId,
      def.type,
      def.title,
      input.instruction || null,
      idempKey,
      def.defaultAuthority,
      JSON.stringify(input.context ?? {}),
      actor.role,
      timeoutMs,
      actor.userId,
    ]
  );
  const runId = Number(runIns.rows[0].id);

  for (let i = 0; i < def.steps.length; i++) {
    const s = def.steps[i];
    const depKey = i > 0 ? def.steps[i - 1].stepKey : null;
    await tx.query(
      `INSERT INTO ai_workflow_steps
         (company_id, workflow_run_id, step_order, step_key, title, agent_name, authority_level, requires_approval, depends_on_step_key, is_idempotent, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, 'pending')`,
      [companyId, runId, i + 1, s.stepKey, s.title, s.agentName, s.authorityLevel, s.requiresApproval, depKey]
    );
  }

  await advanceWorkflowRun(tx, companyId, actor, runId);
  await writeAiAuditLog(tx, companyId, actor.userId, 'AI_WORKFLOW_STARTED', `run=${runId}, type=${def.type}, role=${actor.role}`);
  return getWorkflowRun(tx, companyId, runId);
}

async function advanceWorkflowRun(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  runId: number
): Promise<void> {
  const run = await getWorkflowRun(tx, companyId, runId);
  const def = WORKFLOW_DEFINITIONS[run.workflowType];
  if (!def) return;

  const prevOutputs: Record<string, any> = {};
  const toolsInvoked = new Set<string>(run.toolsInvoked || []);
  let lastCompletedKey: string | null = run.recoveryCheckpoint || null;
  let completedCount = 0;

  for (const s of run.steps || []) {
    if (s.status === 'completed') {
      completedCount++;
      lastCompletedKey = s.stepKey;
      toolsInvoked.add(s.stepKey);
      if (s.output) prevOutputs[s.stepKey] = s.output;
    }
  }

  let pausedForApproval = false;
  let failedError: string | null = null;
  let failedClass: WorkflowFailureClass | null = null;
  let rejected = false;

  for (const stepRow of run.steps || []) {
    // Idempotent resume: never re-run completed, skipped, or rejected steps.
    if (stepRow.status === 'completed' || stepRow.status === 'skipped') continue;
    if (stepRow.status === 'rejected') {
      rejected = true;
      break;
    }
    const stepDef = def.steps.find((d) => d.stepKey === stepRow.stepKey);
    if (!stepDef) continue;

    if (stepRow.requiresApproval && stepRow.status !== 'approved') {
      await tx.query(
        `UPDATE ai_workflow_steps SET status = 'prepared', updated_at = NOW() WHERE company_id = $1 AND id = $2`,
        [companyId, stepRow.id]
      );
      pausedForApproval = true;
      break;
    }

    await tx.query(
      `UPDATE ai_workflow_steps SET status = 'executing', attempts = attempts + 1, started_at = NOW(), error = NULL, failure_class = NULL, updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, stepRow.id]
    );
    const stepStart = Date.now();
    try {
      const output = await runWithTimeout(
        stepDef.run(tx, companyId, actor, {}, prevOutputs),
        run.timeoutMs || 30_000,
        stepRow.stepKey
      );
      const durationMs = Date.now() - stepStart;
      prevOutputs[stepRow.stepKey] = output;
      completedCount++;
      lastCompletedKey = stepRow.stepKey;
      toolsInvoked.add(stepRow.stepKey);
      await tx.query(
        `UPDATE ai_workflow_steps
            SET status = 'completed', output_jsonb = $3::jsonb, duration_ms = $4, completed_at = NOW(), updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, stepRow.id, JSON.stringify(output), durationMs]
      );
    } catch (err: any) {
      const durationMs = Date.now() - stepStart;
      failedError = String(err?.message || 'Step execution failed');
      failedClass = classifyWorkflowFailure(err);
      await tx.query(
        `UPDATE ai_workflow_steps
            SET status = 'failed', error = $3, failure_class = $4, duration_ms = $5, updated_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, stepRow.id, failedError, failedClass, durationMs]
      );
      break;
    }
  }

  const nextStatus = rejected
    ? 'rejected'
    : failedError
      ? (completedCount > 0 ? 'partially_completed' : 'failed')
      : pausedForApproval
        ? 'awaiting_approval'
        : 'completed';
  const isCompleted = nextStatus === 'completed';
  const summary = {
    stepsCompleted: completedCount,
    totalSteps: (run.steps || []).length,
    failureClass: failedClass,
    checkpoint: lastCompletedKey,
    highlights: Object.entries(prevOutputs).map(([k, v]) => ({ stepKey: k, summary: v?.summary || null })),
  };
  const evidenceHash = createHash('sha256')
    .update(JSON.stringify({ runId, status: nextStatus, steps: summary.highlights }))
    .digest('hex')
    .slice(0, 32);

  await tx.query(
    `UPDATE ai_workflow_runs
        SET status = $3,
            summary_jsonb = $4::jsonb,
            error = $5,
            failure_class = $6,
            recovery_checkpoint = $7,
            tools_invoked_jsonb = $8::jsonb,
            evidence_hash = $9,
            completed_at = CASE WHEN $10::boolean THEN NOW() ELSE completed_at END,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      runId,
      nextStatus,
      JSON.stringify(summary),
      failedError,
      failedClass,
      lastCompletedKey,
      JSON.stringify([...toolsInvoked]),
      evidenceHash,
      isCompleted,
    ]
  );
}

export async function approveWorkflowStep(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  runId: number,
  stepId: number
): Promise<WorkflowRunRecord> {
  if (!hasPermission(actor.role, 'ai:write')) {
    throw new AccountingError(403, "Role lacks required permission 'ai:write'", 'PERMISSION_DENIED');
  }
  const sRes = await tx.query<any>(
    `SELECT * FROM ai_workflow_steps WHERE company_id = $1 AND workflow_run_id = $2 AND id = $3 FOR UPDATE`,
    [companyId, runId, stepId]
  );
  if (sRes.rows.length === 0) {
    throw new AccountingError(404, 'Workflow step not found', 'AI_WORKFLOW_STEP_NOT_FOUND');
  }
  const step = sRes.rows[0];
  if (!['prepared', 'pending', 'proposed'].includes(step.status)) {
    throw new AccountingError(409, `Cannot approve step in state '${step.status}'`, 'AI_WORKFLOW_INVALID_STATE');
  }
  await tx.query(
    `UPDATE ai_workflow_steps
        SET status = 'approved', approved_by = $3, approved_at = NOW(), updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, stepId, actor.userId]
  );
  await tx.query(
    `UPDATE ai_workflow_runs SET status = 'executing', approved_by = $3, approved_at = NOW(), updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, runId, actor.userId]
  );
  await advanceWorkflowRun(tx, companyId, actor, runId);
  await writeAiAuditLog(tx, companyId, actor.userId, 'AI_WORKFLOW_STEP_APPROVED', `run=${runId}, step=${stepId}`);
  return getWorkflowRun(tx, companyId, runId);
}

export async function rejectWorkflowStep(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  runId: number,
  stepId: number,
  reason?: string
): Promise<WorkflowRunRecord> {
  if (!hasPermission(actor.role, 'ai:write')) {
    throw new AccountingError(403, "Role lacks required permission 'ai:write'", 'PERMISSION_DENIED');
  }
  const sRes = await tx.query<any>(
    `SELECT * FROM ai_workflow_steps WHERE company_id = $1 AND workflow_run_id = $2 AND id = $3 FOR UPDATE`,
    [companyId, runId, stepId]
  );
  if (sRes.rows.length === 0) {
    throw new AccountingError(404, 'Workflow step not found', 'AI_WORKFLOW_STEP_NOT_FOUND');
  }
  const step = sRes.rows[0];
  if (!['prepared', 'pending', 'proposed'].includes(step.status)) {
    throw new AccountingError(409, `Cannot reject step in state '${step.status}'`, 'AI_WORKFLOW_INVALID_STATE');
  }
  const cleanReason = reason ? String(reason).trim().slice(0, 500) : 'Rejected by reviewer';
  await tx.query(
    `UPDATE ai_workflow_steps
        SET status = 'rejected', error = $3, approved_by = $4, approved_at = NOW(), updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, stepId, cleanReason, actor.userId]
  );
  await tx.query(
    `UPDATE ai_workflow_runs SET status = 'rejected', error = $3, updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, runId, cleanReason]
  );
  await writeAiAuditLog(tx, companyId, actor.userId, 'AI_WORKFLOW_STEP_REJECTED', `run=${runId}, step=${stepId}, reason=${cleanReason.slice(0, 120)}`);
  return getWorkflowRun(tx, companyId, runId);
}

export async function retryWorkflowRun(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  runId: number
): Promise<WorkflowRunRecord> {
  if (!hasPermission(actor.role, 'ai:write')) {
    throw new AccountingError(403, "Role lacks required permission 'ai:write'", 'PERMISSION_DENIED');
  }
  const run = await getWorkflowRun(tx, companyId, runId);
  if (!['failed', 'partially_completed'].includes(run.status)) {
    throw new AccountingError(409, `Cannot retry workflow in state '${run.status}'`, 'AI_WORKFLOW_INVALID_STATE');
  }
  if (run.retryCount >= run.maxRetries) {
    throw new AccountingError(409, `Maximum retry limit (${run.maxRetries}) reached for this workflow run`, 'AI_WORKFLOW_MAX_RETRIES');
  }
  await tx.query(
    `UPDATE ai_workflow_steps SET status = 'pending', error = NULL, failure_class = NULL, updated_at = NOW()
      WHERE company_id = $1 AND workflow_run_id = $2 AND status = 'failed'`,
    [companyId, runId]
  );
  await tx.query(
    `UPDATE ai_workflow_runs
        SET status = 'executing', error = NULL, failure_class = NULL, retry_count = retry_count + 1, updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, runId]
  );
  await advanceWorkflowRun(tx, companyId, actor, runId);
  await writeAiAuditLog(tx, companyId, actor.userId, 'AI_WORKFLOW_RETRIED', `run=${runId}, retry=${run.retryCount + 1}`);
  return getWorkflowRun(tx, companyId, runId);
}

export async function recoverWorkflowRun(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  runId: number
): Promise<WorkflowRunRecord> {
  if (!hasPermission(actor.role, 'ai:write')) {
    throw new AccountingError(403, "Role lacks required permission 'ai:write'", 'PERMISSION_DENIED');
  }
  const run = await getWorkflowRun(tx, companyId, runId);
  if (!['executing', 'failed', 'partially_completed'].includes(run.status)) {
    throw new AccountingError(409, `Workflow run in state '${run.status}' does not require recovery`, 'AI_WORKFLOW_INVALID_STATE');
  }
  // Reset interrupted/executing or failed steps back to pending while keeping completed steps untouched.
  await tx.query(
    `UPDATE ai_workflow_steps
        SET status = 'pending', error = NULL, failure_class = NULL, updated_at = NOW()
      WHERE company_id = $1 AND workflow_run_id = $2 AND status IN ('executing', 'failed')`,
    [companyId, runId]
  );
  await tx.query(
    `UPDATE ai_workflow_runs
        SET status = 'executing', error = NULL, failure_class = NULL, retry_count = retry_count + 1, updated_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, runId]
  );
  await advanceWorkflowRun(tx, companyId, actor, runId);
  await writeAiAuditLog(tx, companyId, actor.userId, 'AI_WORKFLOW_RECOVERED', `run=${runId}, checkpoint=${run.recoveryCheckpoint || 'start'}`);
  return getWorkflowRun(tx, companyId, runId);
}

export async function cancelWorkflowRun(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  runId: number
): Promise<WorkflowRunRecord> {
  if (!hasPermission(actor.role, 'ai:write')) {
    throw new AccountingError(403, "Role lacks required permission 'ai:write'", 'PERMISSION_DENIED');
  }
  const upd = await tx.query<any>(
    `UPDATE ai_workflow_runs SET status = 'cancelled', updated_at = NOW()
      WHERE company_id = $1 AND id = $2 AND status NOT IN ('completed', 'cancelled', 'rejected')
      RETURNING id`,
    [companyId, runId]
  );
  if (upd.rows.length === 0) {
    throw new AccountingError(409, 'Workflow run cannot be cancelled', 'AI_WORKFLOW_INVALID_STATE');
  }
  await writeAiAuditLog(tx, companyId, actor.userId, 'AI_WORKFLOW_CANCELLED', `run=${runId}`);
  return getWorkflowRun(tx, companyId, runId);
}

/** Optional helper to bridge workflow outcomes into maker-checker proposed actions. */
export async function proposeWorkflowAction(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  actionType: string,
  description: string,
  parameters: Record<string, unknown>
) {
  return proposeAction(tx, companyId, actor.userId, null, actionType, description, parameters, { isAiGenerated: true });
}
