/**
 * Prime Intelligence Phase 4 — Enterprise-Wide Operational Intelligence,
 * Proactive Monitoring, Action Centre & Controlled Decision Automation.
 *
 * Extends (never replaces) existing Prime ERP authoritative engines:
 *  - Finance & Cash Flow: biForecastingService.getCashFlowForecast, GL accounts, invoices, bills, customer_advances
 *  - Inventory & Materials: inventory_items, job_material_requirements, purchase_order_lines, inventory_movements, inventory_adjustments
 *  - Production & Printing: productionPlanningService.getProductionPlanningOverview, operationalReports.getPrintingJobProfitability, getEstimateVsActualReport
 *  - Purchasing & Suppliers: biForecastingService.getSupplierPerformance, purchase_orders, purchase_order_lines, bills
 *  - Alerts & Governance: ai_anomaly_alerts (extended via 0166), ai_finding_history, ai_monitoring_config, ai_proposed_actions, ai_audit_logs
 *
 * Never duplicates financial, inventory, or production transaction tables.
 * Never auto-posts GL entries, auto-issues POs, or bypasses human approval.
 */
import type { Transaction } from '@electric-sql/pglite';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import { hasPermission, isValidCompanyRole, type Permission } from '../permissions.ts';
import {
  getCashFlowForecast,
  getSupplierPerformance,
  type CashFlowForecast,
} from './biForecastingService.ts';
import { getProductionPlanningOverview } from './productionPlanningService.ts';
import { getEstimateVsActualReport, getPrintingJobProfitability } from './operationalReports.ts';
import { writeAiAuditLog, detectAnomalies } from './aiService.ts';
import { runPredictiveChecks } from './predictiveService.ts';

export type FindingCategory =
  | 'finance'
  | 'inventory'
  | 'production'
  | 'purchasing'
  | 'commercial'
  | 'people'
  | 'communications'
  | 'system';

export type FindingPriority = 'p1_critical' | 'p2_high' | 'p3_medium' | 'p4_low';
export type FindingSeverity = 'info' | 'warning' | 'alert' | 'critical';
export type FindingStatus = 'open' | 'acknowledged' | 'investigating' | 'resolved' | 'dismissed';
export type AuthorityLevel = 'observe' | 'recommend' | 'prepare' | 'execute';

export interface SourceRecordRef {
  kind: string;
  id: number | string;
  label: string;
  routeViewId?: string;
}

export interface AuthorityPolicyEntry {
  actionType: string;
  label: string;
  businessHub: FindingCategory;
  maxAuthorityLevel: AuthorityLevel;
  requiresHumanApproval: boolean;
  requiredPermission: Permission;
  createsDraftOnly: boolean;
  rationale: string;
}

/**
 * Authoritative 4-level governance policy. High-impact ERP changes ALWAYS
 * require human approval via maker-checker and can never execute autonomously.
 */
export const AUTHORITY_POLICY: Record<string, AuthorityPolicyEntry> = {
  create_purchase_requisition_draft: {
    actionType: 'create_purchase_requisition_draft',
    label: 'Prepare Draft Purchase Requisition',
    businessHub: 'purchasing',
    maxAuthorityLevel: 'prepare',
    requiresHumanApproval: true,
    requiredPermission: 'vendors:write',
    createsDraftOnly: true,
    rationale: 'Creates an uncommitted draft requisition only; converting to a PO requires separate approval.',
  },
  create_customer_reminder: {
    actionType: 'create_customer_reminder',
    label: 'Prepare Customer Follow-up Reminder',
    businessHub: 'commercial',
    maxAuthorityLevel: 'prepare',
    requiresHumanApproval: true,
    requiredPermission: 'communications:write',
    createsDraftOnly: true,
    rationale: 'Creates an internal follow-up reminder; outbound customer messages require explicit review.',
  },
  create_quote_draft: {
    actionType: 'create_quote_draft',
    label: 'Prepare Draft Quotation',
    businessHub: 'commercial',
    maxAuthorityLevel: 'prepare',
    requiresHumanApproval: true,
    requiredPermission: 'estimates:write',
    createsDraftOnly: true,
    rationale: 'Creates a draft quotation pending commercial review before sending.',
  },
  create_bill_draft: {
    actionType: 'create_bill_draft',
    label: 'Prepare Supplier Bill Draft',
    businessHub: 'purchasing',
    maxAuthorityLevel: 'prepare',
    requiresHumanApproval: true,
    requiredPermission: 'bills:write',
    createsDraftOnly: true,
    rationale: 'Requires accounts payable approval before execution.',
  },
  create_invoice: {
    actionType: 'create_invoice',
    label: 'Propose Customer Invoice',
    businessHub: 'finance',
    maxAuthorityLevel: 'execute',
    requiresHumanApproval: true,
    requiredPermission: 'invoices:write',
    createsDraftOnly: false,
    rationale: 'Posts revenue and receivable entries; strictly requires human approval.',
  },
  post_journal: {
    actionType: 'post_journal',
    label: 'Propose Journal Entry',
    businessHub: 'finance',
    maxAuthorityLevel: 'execute',
    requiresHumanApproval: true,
    requiredPermission: 'journals:write',
    createsDraftOnly: false,
    rationale: 'Financial postings always require human checker approval.',
  },
  create_purchase_order: {
    actionType: 'create_purchase_order',
    label: 'Purchase Order Commitment',
    businessHub: 'purchasing',
    maxAuthorityLevel: 'recommend',
    requiresHumanApproval: true,
    requiredPermission: 'vendors:write',
    createsDraftOnly: false,
    rationale: 'Financial commitment to a supplier — must follow PO approval workflow.',
  },
  payment_execution: {
    actionType: 'payment_execution',
    label: 'Payment Execution',
    businessHub: 'finance',
    maxAuthorityLevel: 'recommend',
    requiresHumanApproval: true,
    requiredPermission: 'bills:write',
    createsDraftOnly: false,
    rationale: 'Cash disbursement is strictly human-executed.',
  },
  payment_reversal: {
    actionType: 'payment_reversal',
    label: 'Payment Reversal',
    businessHub: 'finance',
    maxAuthorityLevel: 'recommend',
    requiresHumanApproval: true,
    requiredPermission: 'journals:write',
    createsDraftOnly: false,
    rationale: 'Reversals impact bank reconciliation and audit trails; human approval mandatory.',
  },
  credit_limit_change: {
    actionType: 'credit_limit_change',
    label: 'Customer Credit Limit Change',
    businessHub: 'commercial',
    maxAuthorityLevel: 'recommend',
    requiresHumanApproval: true,
    requiredPermission: 'customers:write',
    createsDraftOnly: false,
    rationale: 'Credit exposure changes require management authorization.',
  },
  create_credit_note: {
    actionType: 'create_credit_note',
    label: 'Customer Credit Note',
    businessHub: 'finance',
    maxAuthorityLevel: 'recommend',
    requiresHumanApproval: true,
    requiredPermission: 'invoices:write',
    createsDraftOnly: false,
    rationale: 'Directly reduces receivable balance and revenue.',
  },
  stock_adjustment: {
    actionType: 'stock_adjustment',
    label: 'Material Stock Adjustment',
    businessHub: 'inventory',
    maxAuthorityLevel: 'recommend',
    requiresHumanApproval: true,
    requiredPermission: 'inventory:write',
    createsDraftOnly: false,
    rationale: 'Impacts inventory valuation and COGS; requires stock count verification.',
  },
  modify_approved_job: {
    actionType: 'modify_approved_job',
    label: 'Modify Approved Production Job',
    businessHub: 'production',
    maxAuthorityLevel: 'recommend',
    requiresHumanApproval: true,
    requiredPermission: 'printing:write',
    createsDraftOnly: false,
    rationale: 'Approved job specifications and schedules require production manager sign-off.',
  },
  employee_compliance_action: {
    actionType: 'employee_compliance_action',
    label: 'Employee or Compliance Action',
    businessHub: 'people',
    maxAuthorityLevel: 'recommend',
    requiresHumanApproval: true,
    requiredPermission: 'ai:admin',
    createsDraftOnly: false,
    rationale: 'Sensitive HR/compliance actions require authorized human review.',
  },
};

export const HIGH_IMPACT_HUMAN_ONLY_ACTIONS = new Set([
  'post_journal',
  'payment_execution',
  'payment_reversal',
  'credit_limit_change',
  'create_purchase_order',
  'create_credit_note',
  'stock_adjustment',
  'modify_approved_job',
  'employee_compliance_action',
]);

export interface MonitoringConfig {
  companyId: number;
  enabled: boolean;
  monitoringFrequency: 'hourly' | 'daily' | 'weekly' | 'manual';
  defaultAuthorityMode: 'observe' | 'recommend' | 'prepare';
  cashLowThreshold: number;
  overdueArWarningAmount: number;
  costOverrunPctThreshold: number;
  wastePctThreshold: number;
  priceIncreasePctThreshold: number;
  shortageHorizonDays: number;
  deadlineRiskHoursBuffer: number;
  slowMovingDays: number;
  largeJournalThreshold: number;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  lastRunDurationMs: number | null;
  lastRunSummary: string | null;
  lastRunError: string | null;
  updatedAt: string | null;
}

function toNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function severityToPriority(sev: FindingSeverity): FindingPriority {
  if (sev === 'critical') return 'p1_critical';
  if (sev === 'alert' || sev === 'warning') return 'p2_high';
  return 'p3_medium';
}

function mapConfigRow(companyId: number, r: any | undefined): MonitoringConfig {
  if (!r) {
    return {
      companyId,
      enabled: true,
      monitoringFrequency: 'daily',
      defaultAuthorityMode: 'recommend',
      cashLowThreshold: 0,
      overdueArWarningAmount: 0,
      costOverrunPctThreshold: 15,
      wastePctThreshold: 10,
      priceIncreasePctThreshold: 10,
      shortageHorizonDays: 30,
      deadlineRiskHoursBuffer: 0,
      slowMovingDays: 90,
      largeJournalThreshold: 0,
      lastRunAt: null,
      lastRunStatus: null,
      lastRunDurationMs: null,
      lastRunSummary: null,
      lastRunError: null,
      updatedAt: null,
    };
  }
  return {
    companyId: Number(r.company_id),
    enabled: Boolean(r.enabled),
    monitoringFrequency: r.monitoring_frequency,
    defaultAuthorityMode: r.default_authority_mode,
    cashLowThreshold: toNum(r.cash_low_threshold),
    overdueArWarningAmount: toNum(r.overdue_ar_warning_amount),
    costOverrunPctThreshold: toNum(r.cost_overrun_pct_threshold, 15),
    wastePctThreshold: toNum(r.waste_pct_threshold, 10),
    priceIncreasePctThreshold: toNum(r.price_increase_pct_threshold, 10),
    shortageHorizonDays: Number(r.shortage_horizon_days ?? 30),
    deadlineRiskHoursBuffer: toNum(r.deadline_risk_hours_buffer),
    slowMovingDays: Number(r.slow_moving_days ?? 90),
    largeJournalThreshold: toNum(r.large_journal_threshold),
    lastRunAt: r.last_run_at ?? null,
    lastRunStatus: r.last_run_status ?? null,
    lastRunDurationMs: r.last_run_duration_ms != null ? Number(r.last_run_duration_ms) : null,
    lastRunSummary: r.last_run_summary ?? null,
    lastRunError: r.last_run_error ?? null,
    updatedAt: r.updated_at ?? null,
  };
}

export async function getMonitoringConfig(tx: Transaction, companyId: number): Promise<MonitoringConfig> {
  const res = await tx.query<any>(
    `SELECT * FROM ai_monitoring_config WHERE company_id = $1 LIMIT 1`,
    [companyId]
  );
  return mapConfigRow(companyId, res.rows[0]);
}

export async function upsertMonitoringConfig(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  patch: Partial<MonitoringConfig>
): Promise<MonitoringConfig> {
  if (!hasPermission(actor.role, 'ai:admin')) {
    throw new AccountingError(403, "Role lacks required permission 'ai:admin'", 'PERMISSION_DENIED');
  }
  const cur = await getMonitoringConfig(tx, companyId);
  const freq = ['hourly', 'daily', 'weekly', 'manual'].includes(String(patch.monitoringFrequency || ''))
    ? String(patch.monitoringFrequency)
    : cur.monitoringFrequency;
  const authMode = ['observe', 'recommend', 'prepare'].includes(String(patch.defaultAuthorityMode || ''))
    ? String(patch.defaultAuthorityMode)
    : cur.defaultAuthorityMode;
  const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled;
  const cashLow = patch.cashLowThreshold !== undefined ? Math.max(0, toNum(patch.cashLowThreshold)) : cur.cashLowThreshold;
  const overdueWarn = patch.overdueArWarningAmount !== undefined ? Math.max(0, toNum(patch.overdueArWarningAmount)) : cur.overdueArWarningAmount;
  const overrunPct = patch.costOverrunPctThreshold !== undefined ? Math.min(500, Math.max(0, toNum(patch.costOverrunPctThreshold))) : cur.costOverrunPctThreshold;
  const wastePct = patch.wastePctThreshold !== undefined ? Math.min(100, Math.max(0, toNum(patch.wastePctThreshold))) : cur.wastePctThreshold;
  const pricePct = patch.priceIncreasePctThreshold !== undefined ? Math.min(500, Math.max(0, toNum(patch.priceIncreasePctThreshold))) : cur.priceIncreasePctThreshold;
  const horizon = patch.shortageHorizonDays !== undefined ? Math.min(180, Math.max(7, Math.round(toNum(patch.shortageHorizonDays, 30)))) : cur.shortageHorizonDays;
  const bufferHrs = patch.deadlineRiskHoursBuffer !== undefined ? Math.max(0, toNum(patch.deadlineRiskHoursBuffer)) : cur.deadlineRiskHoursBuffer;
  const slowDays = patch.slowMovingDays !== undefined ? Math.min(730, Math.max(15, Math.round(toNum(patch.slowMovingDays, 90)))) : cur.slowMovingDays;
  const largeJe = patch.largeJournalThreshold !== undefined ? Math.max(0, toNum(patch.largeJournalThreshold)) : cur.largeJournalThreshold;

  const res = await tx.query<any>(
    `INSERT INTO ai_monitoring_config
       (company_id, enabled, monitoring_frequency, default_authority_mode,
        cash_low_threshold, overdue_ar_warning_amount, cost_overrun_pct_threshold,
        waste_pct_threshold, price_increase_pct_threshold, shortage_horizon_days,
        deadline_risk_hours_buffer, slow_moving_days, large_journal_threshold,
        updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW())
     ON CONFLICT (company_id) DO UPDATE SET
       enabled = EXCLUDED.enabled,
       monitoring_frequency = EXCLUDED.monitoring_frequency,
       default_authority_mode = EXCLUDED.default_authority_mode,
       cash_low_threshold = EXCLUDED.cash_low_threshold,
       overdue_ar_warning_amount = EXCLUDED.overdue_ar_warning_amount,
       cost_overrun_pct_threshold = EXCLUDED.cost_overrun_pct_threshold,
       waste_pct_threshold = EXCLUDED.waste_pct_threshold,
       price_increase_pct_threshold = EXCLUDED.price_increase_pct_threshold,
       shortage_horizon_days = EXCLUDED.shortage_horizon_days,
       deadline_risk_hours_buffer = EXCLUDED.deadline_risk_hours_buffer,
       slow_moving_days = EXCLUDED.slow_moving_days,
       large_journal_threshold = EXCLUDED.large_journal_threshold,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()
     RETURNING *`,
    [
      companyId,
      enabled,
      freq,
      authMode,
      cashLow.toFixed(4),
      overdueWarn.toFixed(4),
      overrunPct.toFixed(2),
      wastePct.toFixed(2),
      pricePct.toFixed(2),
      horizon,
      bufferHrs.toFixed(2),
      slowDays,
      largeJe.toFixed(4),
      actor.userId,
    ]
  );
  await writeAiAuditLog(tx, companyId, actor.userId, 'AI_MONITORING_CONFIG_UPDATED', `enabled=${enabled}, freq=${freq}, mode=${authMode}`);
  return mapConfigRow(companyId, res.rows[0]);
}

interface FindingCandidate {
  anomalyType: string;
  findingCategory: FindingCategory;
  severity: FindingSeverity;
  priority?: FindingPriority;
  description: string;
  sourceModule: string;
  sourceRefs: SourceRecordRef[];
  detectionMethod: string;
  entityType: string;
  entityId: string;
  evidence: Record<string, unknown>;
  impactSummary: string;
  recommendedAction: string;
  confidencePct: number | null;
  dataCompleteness: 'complete' | 'partial' | 'limited';
  responsibleRole: string;
  authorityLevel: AuthorityLevel;
}

async function upsertEnterpriseFinding(
  tx: Transaction,
  companyId: number,
  c: FindingCandidate
): Promise<'created' | 'recurred'> {
  const priority = c.priority || severityToPriority(c.severity);
  const existing = await tx.query<{ id: number; status: string }>(
    `SELECT id, status FROM ai_anomaly_alerts
      WHERE company_id = $1
        AND anomaly_type = $2
        AND COALESCE(entity_type, '') = COALESCE($3, '')
        AND COALESCE(entity_id, '') = COALESCE($4, '')
        AND status IN ('open', 'acknowledged', 'investigating')
      ORDER BY last_seen_at DESC NULLS LAST
      LIMIT 1`,
    [companyId, c.anomalyType, c.entityType, c.entityId]
  );

  if (existing.rows.length > 0) {
    const id = Number(existing.rows[0].id);
    await tx.query(
      `UPDATE ai_anomaly_alerts
          SET severity = $3,
              priority = $4,
              description = $5,
              evidence = $6::jsonb,
              impact_summary = $7,
              recommended_action = $8,
              finding_category = $9,
              source_module = $10,
              source_refs_jsonb = $11::jsonb,
              detection_method = $12,
              confidence_pct = $13,
              data_completeness = $14,
              responsible_role = COALESCE(responsible_role, $15),
              authority_level = $16,
              occurrence_count = COALESCE(occurrence_count, 1) + 1,
              last_seen_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [
        companyId,
        id,
        c.severity,
        priority,
        c.description,
        JSON.stringify(c.evidence),
        c.impactSummary,
        c.recommendedAction,
        c.findingCategory,
        c.sourceModule,
        JSON.stringify(c.sourceRefs),
        c.detectionMethod,
        c.confidencePct,
        c.dataCompleteness,
        c.responsibleRole,
        c.authorityLevel,
      ]
    );
    await tx.query(
      `INSERT INTO ai_finding_history (company_id, alert_id, event_type, to_status, note, metadata_jsonb)
       VALUES ($1, $2, 'recurred', $3, $4, $5::jsonb)`,
      [
        companyId,
        id,
        existing.rows[0].status,
        `Condition persisted during monitoring sweep (${c.detectionMethod}).`,
        JSON.stringify({ severity: c.severity, priority }),
      ]
    );
    return 'recurred';
  }

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO ai_anomaly_alerts
       (company_id, anomaly_type, severity, priority, description, evidence,
        entity_type, entity_id, impact_summary, recommended_action,
        finding_category, source_module, source_refs_jsonb, detection_method,
        confidence_pct, data_completeness, responsible_role, authority_level,
        status, occurrence_count, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb,
             $7, $8, $9, $10,
             $11, $12, $13::jsonb, $14,
             $15, $16, $17, $18,
             'open', 1, NOW())
     RETURNING id`,
    [
      companyId,
      c.anomalyType,
      c.severity,
      priority,
      c.description,
      JSON.stringify(c.evidence),
      c.entityType,
      c.entityId,
      c.impactSummary,
      c.recommendedAction,
      c.findingCategory,
      c.sourceModule,
      JSON.stringify(c.sourceRefs),
      c.detectionMethod,
      c.confidencePct,
      c.dataCompleteness,
      c.responsibleRole,
      c.authorityLevel,
    ]
  );
  const newId = Number(ins.rows[0].id);
  await tx.query(
    `INSERT INTO ai_finding_history (company_id, alert_id, event_type, to_status, note, metadata_jsonb)
     VALUES ($1, $2, 'detected', 'open', $3, $4::jsonb)`,
    [
      companyId,
      newId,
      `Detected by ${c.detectionMethod} in ${c.sourceModule}.`,
      JSON.stringify({ severity: c.severity, priority, category: c.findingCategory }),
    ]
  );
  return 'created';
}

// ─── 1. Inventory Forecasting (Consumption, Demand, POs, Lead Time) ──────────

export interface InventoryForecastItem {
  itemId: number;
  sku: string | null;
  name: string;
  itemType: string;
  onHand: number;
  reservedQty: number;
  availableQty: number;
  incomingPoQty: number;
  openJobDemandQty: number;
  consumedLast30d: number;
  dailyConsumptionRate: number;
  reorderPoint: number;
  leadTimeDays: number;
  projectedStockEndOfHorizon: number;
  daysOfCover: number | null;
  expectedShortageDate: string | null;
  recommendedReplenishmentQty: number;
  unitCost: number;
  estimatedReplenishmentCost: number;
  riskLevel: 'critical' | 'warning' | 'ok';
  confidence: 'high' | 'medium' | 'low';
  basis: string;
}

export interface InventoryForecastResult {
  asOfDate: string;
  horizonDays: number;
  totalItemsEvaluated: number;
  shortageCount: number;
  criticalCount: number;
  warningCount: number;
  totalEstimatedReplenishmentCost: number;
  items: InventoryForecastItem[];
  assumptions: string[];
  limitations: string[];
}

export async function getInventoryForecast(
  tx: Transaction,
  companyId: number,
  horizonDaysRaw = 30
): Promise<InventoryForecastResult> {
  const horizonDays = Math.min(180, Math.max(7, Math.round(toNum(horizonDaysRaw, 30))));
  const today = new Date().toISOString().slice(0, 10);

  const res = await tx.query<any>(
    `SELECT i.id, i.sku, i.name, i.item_type,
            COALESCE(i.on_hand, 0)::text AS on_hand,
            COALESCE(i.reserved_qty, 0)::text AS reserved_qty,
            COALESCE(i.reorder_point, 0)::text AS reorder_point,
            COALESCE(i.conversion_factor, 1)::text AS conversion_factor,
            COALESCE(i.lead_time_days, 0)::int AS lead_time_days,
            COALESCE(NULLIF(i.avg_cost, 0), i.unit_cost, 0)::text AS unit_cost,
            COALESCE((
              SELECT SUM(GREATEST(0, jmr.planned_usage_qty - jmr.issued_usage_qty))
                FROM job_material_requirements jmr
                JOIN printing_jobs pj ON pj.company_id = jmr.company_id AND pj.id = jmr.printing_job_id
               WHERE jmr.company_id = i.company_id AND jmr.raw_material_item_id = i.id
                 AND pj.status NOT IN ('completed', 'delivered', 'cancelled')
            ), 0)::text AS open_job_demand,
            COALESCE((
              SELECT SUM(jmr.actual_good_usage_qty + jmr.waste_usage_qty)
                FROM job_material_requirements jmr
               WHERE jmr.company_id = i.company_id AND jmr.raw_material_item_id = i.id
                 AND jmr.created_at >= NOW() - INTERVAL '30 days'
            ), 0)::text AS consumed_jmr_30d,
            COALESCE((
              SELECT SUM(ABS(im.quantity_delta))
                FROM inventory_movements im
               WHERE im.company_id = i.company_id AND im.item_id = i.id
                 AND im.movement_type IN ('production_consume', 'sale')
                 AND im.movement_at >= NOW() - INTERVAL '30 days'
            ), 0)::text AS consumed_mov_30d,
            COALESCE((
              SELECT SUM(GREATEST(0, pol.quantity - pol.received_qty))
                FROM purchase_order_lines pol
                JOIN purchase_orders po ON po.company_id = pol.company_id AND po.id = pol.purchase_order_id
               WHERE pol.company_id = i.company_id AND pol.item_id = i.id
                 AND po.status IN ('open', 'partially_received')
            ), 0)::text AS incoming_po_qty
       FROM inventory_items i
      WHERE i.company_id = $1 AND i.is_active = TRUE
        AND i.item_type NOT IN ('service', 'printing_service')
      ORDER BY i.name ASC
      LIMIT 250`,
    [companyId]
  );

  const items: InventoryForecastItem[] = res.rows.map((r: any) => {
    const conv = Math.max(1, toNum(r.conversion_factor, 1));
    const onHand = toNum(r.on_hand);
    const reserved = toNum(r.reserved_qty);
    const available = onHand - reserved;
    const incoming = toNum(r.incoming_po_qty) * conv;
    const openDemand = toNum(r.open_job_demand);
    const consumed30d = Math.max(toNum(r.consumed_jmr_30d), toNum(r.consumed_mov_30d));
    const dailyRate = consumed30d / 30;
    const reorderPoint = toNum(r.reorder_point);
    const leadTimeDays = Number(r.lead_time_days ?? 0);
    const unitCost = toNum(r.unit_cost);

    const runRateDemand = dailyRate * horizonDays;
    const effectiveDemand = Math.max(openDemand, runRateDemand);
    const projectedEnd = available + incoming - effectiveDemand;
    const effectiveDailyRate = Math.max(dailyRate, openDemand > 0 ? openDemand / horizonDays : 0);

    let daysOfCover: number | null = null;
    let expectedShortageDate: string | null = null;
    if (effectiveDailyRate > 0) {
      daysOfCover = round2(Math.max(0, (available + incoming) / effectiveDailyRate));
      if (daysOfCover <= horizonDays || (leadTimeDays > 0 && daysOfCover < leadTimeDays)) {
        expectedShortageDate = new Date(Date.now() + Math.floor(daysOfCover) * 86_400_000).toISOString().slice(0, 10);
      }
    }

    const targetBuffer = reorderPoint > 0 ? reorderPoint : leadTimeDays > 0 ? effectiveDailyRate * leadTimeDays : 0;
    const shortfall = Math.max(0, targetBuffer - projectedEnd);
    const recommendedOrderQty = shortfall > 0 ? Math.ceil(shortfall / conv) * conv : 0;

    let riskLevel: 'critical' | 'warning' | 'ok' = 'ok';
    if (onHand < 0 || projectedEnd < 0 || (daysOfCover !== null && leadTimeDays > 0 && daysOfCover < leadTimeDays)) {
      riskLevel = 'critical';
    } else if ((reorderPoint > 0 && available <= reorderPoint) || (daysOfCover !== null && daysOfCover <= horizonDays)) {
      riskLevel = 'warning';
    }

    const confidence: 'high' | 'medium' | 'low' =
      consumed30d > 0 && openDemand > 0 ? 'high'
        : consumed30d > 0 || openDemand > 0 ? 'medium'
          : 'low';

    const basis = consumed30d > 0 && openDemand > 0
      ? '30d actual consumption + open job requirements + incoming POs'
      : openDemand > 0
        ? 'Confirmed open job material requirements + incoming POs'
        : consumed30d > 0
          ? '30d historical movement/consumption run rate + incoming POs'
          : 'Stock & reorder policy only (no recent consumption recorded)';

    return {
      itemId: Number(r.id),
      sku: r.sku ?? null,
      name: r.name,
      itemType: r.item_type,
      onHand: round2(onHand),
      reservedQty: round2(reserved),
      availableQty: round2(available),
      incomingPoQty: round2(incoming),
      openJobDemandQty: round2(openDemand),
      consumedLast30d: round2(consumed30d),
      dailyConsumptionRate: Math.round(dailyRate * 10000) / 10000,
      reorderPoint: round2(reorderPoint),
      leadTimeDays,
      projectedStockEndOfHorizon: round2(projectedEnd),
      daysOfCover,
      expectedShortageDate,
      recommendedReplenishmentQty: round2(recommendedOrderQty),
      unitCost: Math.round(unitCost * 10000) / 10000,
      estimatedReplenishmentCost: round2(recommendedOrderQty * unitCost),
      riskLevel,
      confidence,
      basis,
    };
  });

  const sorted = [...items].sort((a, b) => {
    const rank = { critical: 0, warning: 1, ok: 2 };
    return rank[a.riskLevel] - rank[b.riskLevel] || a.projectedStockEndOfHorizon - b.projectedStockEndOfHorizon;
  });
  const shortages = sorted.filter((i) => i.riskLevel !== 'ok');

  return {
    asOfDate: today,
    horizonDays,
    totalItemsEvaluated: sorted.length,
    shortageCount: shortages.length,
    criticalCount: sorted.filter((i) => i.riskLevel === 'critical').length,
    warningCount: sorted.filter((i) => i.riskLevel === 'warning').length,
    totalEstimatedReplenishmentCost: round2(shortages.reduce((s, i) => s + i.estimatedReplenishmentCost, 0)),
    items: sorted,
    assumptions: [
      `Projected demand uses MAX(confirmed open job requirements, 30-day consumption run-rate projected across ${horizonDays}d).`,
      'Incoming open/partially received PO quantities are scaled by item conversion_factor.',
      'Replenishment recommendations do NOT create purchase orders automatically.',
    ],
    limitations: [
      'Unconfigured supplier lead times default to 0 days; configure lead_time_days per item for tighter stockout alerts.',
      'Seasonal demand multipliers require multi-quarter consumption history not assumed here.',
    ],
  };
}

// ─── 2. Cash-Flow Outlook (Strict Actual vs Forecast Separation) ─────────────

export interface CashFlowOutlookResponse {
  asOfDate: string;
  horizonDays: number;
  postedBalances: {
    label: string;
    authoritativeSource: string;
    totalCashAndBank: string;
    bankAccounts: CashFlowForecast['bankAccounts'];
  };
  confirmedFutureTransactions: {
    label: string;
    note: string;
    openReceivablesGross: string;
    openPayablesTotal: string;
    confirmedSalesOrders: string;
    contractMilestones: string;
    openPurchaseCommitments: string;
  };
  expectedReceiptsWeighted: {
    label: string;
    total: string;
    note: string;
  };
  forecasts: {
    label: string;
    estimatedMonthlyPayroll: string;
    projectedNetCashFlow: string;
    projectedEndingCash: string;
    lowestProjectedCash: string;
    lowestProjectedDate: string;
    cashShortfallRisk: boolean;
    buckets: CashFlowForecast['buckets'];
    weeklyProjection: CashFlowForecast['weeklyProjection'];
  };
  upcomingItems: CashFlowForecast['upcomingItems'];
  assumptions: string[];
  limitations: string[];
}

export async function getCashFlowOutlook(
  tx: Transaction,
  companyId: number,
  horizonDays = 90
): Promise<CashFlowOutlookResponse> {
  const cash = await getCashFlowForecast(tx, companyId, horizonDays);
  const sumBy = (dir: 'inflow' | 'outflow', st: string) =>
    round2(cash.upcomingItems.filter((i) => i.direction === dir && i.sourceType === st).reduce((s, i) => s + toNum(i.amount), 0)).toFixed(2);

  return {
    asOfDate: cash.asOfDate,
    horizonDays: cash.horizonDays,
    postedBalances: {
      label: 'Posted Cash & Bank Balances',
      authoritativeSource: 'accounts (account_type = Bank, posted GL authority)',
      totalCashAndBank: cash.openingCash,
      bankAccounts: cash.bankAccounts,
    },
    confirmedFutureTransactions: {
      label: 'Confirmed Open Commitments & Obligations',
      note: 'Derived from open invoices, bills, sales orders, active contract milestones, and open POs. Not posted cash.',
      openReceivablesGross: sumBy('inflow', 'invoice'),
      openPayablesTotal: sumBy('outflow', 'bill'),
      confirmedSalesOrders: sumBy('inflow', 'sales_order'),
      contractMilestones: sumBy('inflow', 'contract_milestone'),
      openPurchaseCommitments: sumBy('outflow', 'purchase_order'),
    },
    expectedReceiptsWeighted: {
      label: 'Confidence-Weighted Expected Receipts',
      total: cash.totalExpectedInflowsWeighted,
      note: 'Applies aging-based collection confidence weights to gross open receivables (not an accounting balance).',
    },
    forecasts: {
      label: `${cash.horizonDays}-Day Forward Cash-Flow Forecast`,
      estimatedMonthlyPayroll: cash.estimatedMonthlyPayroll,
      projectedNetCashFlow: cash.projectedNetCashFlow,
      projectedEndingCash: cash.projectedEndingCash,
      lowestProjectedCash: cash.lowestProjectedCash,
      lowestProjectedDate: cash.lowestProjectedDate,
      cashShortfallRisk: cash.cashShortfallRisk,
      buckets: cash.buckets,
      weeklyProjection: cash.weeklyProjection,
    },
    upcomingItems: cash.upcomingItems.slice(0, 60),
    assumptions: [
      'Aging collection weighting: 100% current, 85% (1–30d overdue), 70% (31–60d), 50% (>60d).',
      'Payroll estimate reflects historical average of processed pay_runs over the prior 180 days.',
      'Forecasts are planning projections and are NEVER treated as posted accounting balances.',
    ],
    limitations: [
      'Excludes unrecorded tax liabilities, unplanned capex, loan drawdowns, and unissued recurring contracts.',
      ...(cash.upcomingItems.length === 0 ? ['No open AR/AP maturities fall inside the selected forecast window.'] : []),
    ],
  };
}

// ─── 3. Production & Printing Intelligence ───────────────────────────────────

export interface ProductionIntelligenceResult {
  asOfDate: string;
  horizonDays: number;
  capacitySummary: {
    activeMachines: number;
    bottlenecks: any[];
    machines: any[];
    unconfiguredCapacityMachines: number;
  };
  deadlineRisks: {
    lateCount: number;
    atRiskCount: number;
    lateJobs: any[];
    atRiskJobs: any[];
  };
  costVariance: {
    jobsEvaluated: number;
    overrunCount: number;
    overrunThresholdPct: number;
    totals: any;
    topOverruns: any[];
  };
  wasteAnalysis: {
    linesAboveThreshold: number;
    wasteThresholdPct: number;
    totalWasteQty: number;
    topWasteLines: any[];
  };
  unapprovedOrQueuedJobs: Array<{
    id: number;
    jobNumber: string;
    title: string;
    status: string;
    dueDate: string | null;
    daysWaiting: number;
  }>;
  assumptions: string[];
  limitations: string[];
}

export async function getProductionIntelligence(
  tx: Transaction,
  companyId: number,
  opts: { horizonDays?: number; overrunThresholdPct?: number; wasteThresholdPct?: number } = {}
): Promise<ProductionIntelligenceResult> {
  const cfg = await getMonitoringConfig(tx, companyId);
  const horizonDays = Math.min(60, Math.max(7, Math.round(toNum(opts.horizonDays, 14))));
  const overrunPct = opts.overrunThresholdPct ?? cfg.costOverrunPctThreshold;
  const wastePct = opts.wasteThresholdPct ?? cfg.wastePctThreshold;
  const today = new Date().toISOString().slice(0, 10);

  const [planning, jp, eva, wasteRes, waitingRes] = await Promise.all([
    getProductionPlanningOverview(tx, companyId, { horizonDays }),
    getPrintingJobProfitability(tx, companyId).catch(() => ({ rows: [] as any[], totals: {} as any })),
    getEstimateVsActualReport(tx, companyId).catch(() => ({ rows: [] as any[], totals: {} as any })),
    tx.query<any>(
      `SELECT jmr.id, jmr.printing_job_id, pj.job_number, pj.title,
              ii.name AS item_name, jmr.material_role,
              jmr.issued_usage_qty::text AS issued_qty,
              jmr.waste_usage_qty::text AS waste_qty,
              ROUND((jmr.waste_usage_qty / NULLIF(jmr.issued_usage_qty, 0)) * 100, 2)::text AS waste_pct
         FROM job_material_requirements jmr
         JOIN printing_jobs pj ON pj.company_id = jmr.company_id AND pj.id = jmr.printing_job_id
         JOIN inventory_items ii ON ii.company_id = jmr.company_id AND ii.id = jmr.raw_material_item_id
        WHERE jmr.company_id = $1 AND jmr.issued_usage_qty > 0
          AND (jmr.waste_usage_qty / jmr.issued_usage_qty) * 100 > $2
        ORDER BY (jmr.waste_usage_qty / jmr.issued_usage_qty) DESC
        LIMIT 20`,
      [companyId, wastePct]
    ).catch(() => ({ rows: [] as any[] })),
    tx.query<any>(
      `SELECT id, job_number, title, status, due_date::text AS due_date,
              GREATEST(0, (CURRENT_DATE - job_date))::int AS days_waiting
         FROM printing_jobs
        WHERE company_id = $1 AND status IN ('queued', 'qc_pending')
        ORDER BY due_date ASC NULLS LAST, job_date ASC
        LIMIT 20`,
      [companyId]
    ).catch(() => ({ rows: [] as any[] })),
  ]);

  const lateJobs = planning.jobForecasts.filter((j) => j.delayRisk === 'late');
  const atRiskJobs = planning.jobForecasts.filter((j) => j.delayRisk === 'at_risk');
  const unconfiguredCapacity = planning.machines.filter((m) => toNum(m.netAvailableHours) <= 0).length;

  const evaRows = (eva.rows || []).map((r: any) => {
    const est = toNum(r.estimatedCost);
    const act = toNum(r.actualCost);
    const variance = act - est;
    const variancePct = est > 0 ? round2((variance / est) * 100) : null;
    return { ...r, estimatedCost: round2(est), actualCost: round2(act), variance: round2(variance), variancePct };
  });
  const overruns = evaRows
    .filter((r: any) => r.variancePct !== null && r.variancePct > overrunPct)
    .sort((a: any, b: any) => (b.variancePct ?? 0) - (a.variancePct ?? 0));

  const totalWasteQty = round2(wasteRes.rows.reduce((s: number, r: any) => s + toNum(r.waste_qty), 0));

  return {
    asOfDate: today,
    horizonDays,
    capacitySummary: {
      activeMachines: planning.machines.length,
      bottlenecks: planning.bottlenecks,
      machines: planning.machines,
      unconfiguredCapacityMachines: unconfiguredCapacity,
    },
    deadlineRisks: {
      lateCount: lateJobs.length,
      atRiskCount: atRiskJobs.length,
      lateJobs: lateJobs.slice(0, 20),
      atRiskJobs: atRiskJobs.slice(0, 20),
    },
    costVariance: {
      jobsEvaluated: Math.max((jp.rows || []).length, evaRows.length),
      overrunCount: overruns.length,
      overrunThresholdPct: overrunPct,
      totals: jp.totals || {},
      topOverruns: overruns.slice(0, 15),
    },
    wasteAnalysis: {
      linesAboveThreshold: wasteRes.rows.length,
      wasteThresholdPct: wastePct,
      totalWasteQty,
      topWasteLines: wasteRes.rows.map((r: any) => ({
        id: Number(r.id),
        jobId: Number(r.printing_job_id),
        jobNumber: r.job_number,
        title: r.title,
        itemName: r.item_name,
        materialRole: r.material_role,
        issuedQty: round2(toNum(r.issued_qty)),
        wasteQty: round2(toNum(r.waste_qty)),
        wastePct: toNum(r.waste_pct),
      })),
    },
    unapprovedOrQueuedJobs: waitingRes.rows.map((r: any) => ({
      id: Number(r.id),
      jobNumber: r.job_number,
      title: r.title,
      status: r.status,
      dueDate: r.due_date ?? null,
      daysWaiting: Number(r.days_waiting ?? 0),
    })),
    assumptions: [
      'Uses configured machine calendars, shift availability, and production routing from productionPlanningService.',
      'Cost variances come directly from the deterministic printing-costing & operational reports engines.',
    ],
    limitations: [
      ...(unconfiguredCapacity > 0
        ? [`${unconfiguredCapacity} machine(s) have 0 configured available hours; capacity forecasts omit unconfigured shift rates.`]
        : []),
      ...(evaRows.length === 0 ? ['No estimate-linked jobs found for estimate-vs-actual variance analysis.'] : []),
    ],
  };
}

// ─── 4. Purchasing & Supplier Intelligence ───────────────────────────────────

export async function getSupplierIntelligence(tx: Transaction, companyId: number) {
  const cfg = await getMonitoringConfig(tx, companyId);
  const [perf, commitmentsRes, priceTrendRes] = await Promise.all([
    getSupplierPerformance(tx, companyId),
    tx.query<any>(
      `SELECT COUNT(*)::int AS open_po_count,
              COALESCE(SUM(GREATEST(0, po.total - COALESCE(pol_sum.billed, 0))), 0)::text AS uncommitted_balance,
              COUNT(*) FILTER (WHERE po.expected_date IS NOT NULL AND po.expected_date < CURRENT_DATE)::int AS overdue_po_count
         FROM purchase_orders po
         LEFT JOIN (
           SELECT company_id, purchase_order_id, SUM(billed_amount) AS billed
             FROM purchase_order_lines
            WHERE company_id = $1
            GROUP BY company_id, purchase_order_id
         ) pol_sum ON pol_sum.company_id = po.company_id AND pol_sum.purchase_order_id = po.id
        WHERE po.company_id = $1 AND po.status IN ('open', 'partially_received')`,
      [companyId]
    ).catch(() => ({ rows: [{ open_po_count: 0, uncommitted_balance: '0', overdue_po_count: 0 }] })),
    tx.query<any>(
      `WITH recent_po AS (
         SELECT pol.item_id, ii.name AS item_name, po.vendor_id, v.company_name AS vendor_name,
                pol.rate, po.po_date,
                AVG(pol.rate) OVER (PARTITION BY pol.item_id) AS avg_item_rate,
                COUNT(*) OVER (PARTITION BY pol.item_id) AS obs_count
           FROM purchase_order_lines pol
           JOIN purchase_orders po ON po.company_id = pol.company_id AND po.id = pol.purchase_order_id
           LEFT JOIN inventory_items ii ON ii.company_id = pol.company_id AND ii.id = pol.item_id
           LEFT JOIN vendors v ON v.company_id = po.company_id AND v.id = po.vendor_id
          WHERE pol.company_id = $1 AND pol.item_id IS NOT NULL
            AND pol.rate > 0
            AND po.status <> 'cancelled'
            AND po.po_date >= CURRENT_DATE - INTERVAL '180 days'
       )
       SELECT DISTINCT ON (item_id)
              item_id, item_name, vendor_id, vendor_name,
              rate::text AS latest_rate,
              avg_item_rate::text AS avg_rate,
              obs_count::int AS observation_count,
              ROUND(((rate - avg_item_rate) / NULLIF(avg_item_rate, 0)) * 100, 2)::text AS pct_vs_avg,
              po_date::text AS latest_po_date
         FROM recent_po
        WHERE obs_count >= 2 AND rate > avg_item_rate * (1 + ($2::numeric / 100))
        ORDER BY item_id, po_date DESC
        LIMIT 20`,
      [companyId, cfg.priceIncreasePctThreshold]
    ).catch(() => ({ rows: [] as any[] })),
  ]);

  const comm = commitmentsRes.rows[0] || {};
  const atRiskSuppliers = perf.suppliers.filter((s) => s.tier === 'D' || s.overduePoCount > 0);
  return {
    asOfDate: new Date().toISOString().slice(0, 10),
    priceIncreaseThresholdPct: cfg.priceIncreasePctThreshold,
    commitments: {
      openPoCount: Number(comm.open_po_count ?? 0),
      overduePoCount: Number(comm.overdue_po_count ?? 0),
      outstandingPoValue: round2(toNum(comm.uncommitted_balance)),
    },
    supplierCount: perf.suppliers.length,
    atRiskSupplierCount: atRiskSuppliers.length,
    suppliers: perf.suppliers.slice(0, 40),
    priceIncreases: priceTrendRes.rows.map((r: any) => ({
      itemId: Number(r.item_id),
      itemName: r.item_name || `Item #${r.item_id}`,
      vendorId: r.vendor_id ? Number(r.vendor_id) : null,
      vendorName: r.vendor_name || 'Unknown supplier',
      latestRate: round2(toNum(r.latest_rate)),
      avgRate180d: round2(toNum(r.avg_rate)),
      pctAboveAvg: toNum(r.pct_vs_avg),
      observationCount: Number(r.observation_count),
      latestPoDate: r.latest_po_date,
    })),
    limitations: [
      'Price movement alerts reflect actual recorded PO history only; no alternative supplier pricing is fabricated.',
    ],
  };
}

// ─── 5. Proactive Enterprise Monitoring Sweep ────────────────────────────────

export interface MonitoringSweepResult {
  ran: boolean;
  skippedReason?: string;
  durationMs: number;
  created: number;
  recurred: number;
  totalSignalsEvaluated: number;
  byCategory: Record<string, number>;
  summary: string;
  completedAt: string;
}

export async function runEnterpriseMonitoringSweep(
  tx: Transaction,
  companyId: number,
  opts: { force?: boolean; triggerSource?: 'scheduler' | 'manual' | 'automation' } = {}
): Promise<MonitoringSweepResult> {
  const started = Date.now();
  const cfg = await getMonitoringConfig(tx, companyId);

  if (!cfg.enabled && !opts.force) {
    return {
      ran: false,
      skippedReason: 'monitoring_disabled_by_kill_switch',
      durationMs: Date.now() - started,
      created: 0,
      recurred: 0,
      totalSignalsEvaluated: 0,
      byCategory: {},
      summary: 'Enterprise monitoring sweep skipped because the monitoring kill switch is disabled.',
      completedAt: new Date().toISOString(),
    };
  }

  let created = 0;
  let recurred = 0;
  const byCategory: Record<string, number> = {};
  const emit = async (c: FindingCandidate) => {
    const outcome = await upsertEnterpriseFinding(tx, companyId, c);
    if (outcome === 'created') created++;
    else recurred++;
    byCategory[c.findingCategory] = (byCategory[c.findingCategory] ?? 0) + 1;
  };

  try {
    // Reuse existing anomaly & predictive engines first (zero duplication)
    await detectAnomalies(tx, companyId).catch(() => []);
    await runPredictiveChecks(tx, companyId).catch(() => undefined);

    // ── Finance Intelligence ──────────────────────────────────────────
    const [cashOutlook, advRes, unallocPayRes, bigJeRes, dupPayRes] = await Promise.all([
      getCashFlowOutlook(tx, companyId, 90).catch(() => null),
      tx.query<{ cnt: number; total: string }>(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(amount - allocated_amount), 0)::text AS total
           FROM customer_advances
          WHERE company_id = $1 AND status IN ('open', 'partially_allocated') AND (amount - allocated_amount) > 0`,
        [companyId]
      ).catch(() => ({ rows: [{ cnt: 0, total: '0' }] })),
      tx.query<{ cnt: number; total: string }>(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(p.amount - COALESCE(pa.alloc, 0)), 0)::text AS total
           FROM payments p
           LEFT JOIN (
             SELECT company_id, payment_id, SUM(amount) AS alloc
               FROM payment_allocations WHERE company_id = $1 GROUP BY company_id, payment_id
           ) pa ON pa.company_id = p.company_id AND pa.payment_id = p.id
          WHERE p.company_id = $1 AND p.is_voided = FALSE
            AND p.amount - COALESCE(pa.alloc, 0) > 0.01`,
        [companyId]
      ).catch(() => ({ rows: [{ cnt: 0, total: '0' }] })),
      cfg.largeJournalThreshold > 0
        ? tx.query<any>(
            `SELECT jt.id, jt.entry_number, jt.txn_date::text AS txn_date, jt.description,
                    COALESCE(SUM(jl.debit), 0)::text AS total_debit
               FROM journal_transactions jt
               JOIN journal_lines jl ON jl.company_id = jt.company_id AND jl.transaction_id = jt.id
              WHERE jt.company_id = $1 AND jt.is_posted = TRUE AND jt.source_type = 'manual'
                AND jt.txn_date >= CURRENT_DATE - INTERVAL '30 days'
              GROUP BY jt.id, jt.entry_number, jt.txn_date, jt.description
             HAVING COALESCE(SUM(jl.debit), 0) >= $2
              LIMIT 10`,
            [companyId, cfg.largeJournalThreshold]
          ).catch(() => ({ rows: [] as any[] }))
        : Promise.resolve({ rows: [] as any[] }),
      tx.query<any>(
        `SELECT vendor_id, payment_date::text AS d, amount::text AS amt, COUNT(*)::int AS c
           FROM bill_payments
          WHERE company_id = $1 AND is_voided = FALSE
            AND payment_date >= CURRENT_DATE - INTERVAL '90 days'
          GROUP BY vendor_id, payment_date, amount
         HAVING COUNT(*) > 1
          LIMIT 10`,
        [companyId]
      ).catch(() => ({ rows: [] as any[] })),
    ]);

    if (cashOutlook) {
      const cashBalance = toNum(cashOutlook.postedBalances.totalCashAndBank);
      if (cfg.cashLowThreshold > 0 && cashBalance < cfg.cashLowThreshold) {
        await emit({
          anomalyType: 'cash_below_threshold',
          findingCategory: 'finance',
          severity: 'critical',
          priority: 'p1_critical',
          description: `Posted cash & bank balance (${cashBalance.toFixed(2)}) is below configured minimum threshold (${cfg.cashLowThreshold.toFixed(2)}).`,
          sourceModule: 'Banking & General Ledger',
          sourceRefs: cashOutlook.postedBalances.bankAccounts.slice(0, 5).map((b) => ({
            kind: 'account',
            id: b.accountId,
            label: `${b.code} ${b.name}`.trim(),
            routeViewId: 'banking',
          })),
          detectionMethod: 'enterprise_cash_threshold_check',
          entityType: 'portfolio',
          entityId: 'cash_threshold',
          evidence: { cashBalance, threshold: cfg.cashLowThreshold, lowestProjected90d: cashOutlook.forecasts.lowestProjectedCash },
          impactSummary: `Immediate liquidity pressure: balance is ${(cfg.cashLowThreshold - cashBalance).toFixed(2)} below minimum reserve.`,
          recommendedAction: 'Accelerate overdue receivable collections and defer non-critical purchase commitments.',
          confidencePct: 100,
          dataCompleteness: 'complete',
          responsibleRole: 'Accountant',
          authorityLevel: 'recommend',
        });
      }
      if (cashOutlook.forecasts.cashShortfallRisk) {
        await emit({
          anomalyType: 'cash_shortfall_risk',
          findingCategory: 'finance',
          severity: 'critical',
          priority: 'p1_critical',
          description: `90-day cash-flow forecast projects negative balance (${cashOutlook.forecasts.lowestProjectedCash}) by ${cashOutlook.forecasts.lowestProjectedDate}.`,
          sourceModule: 'BI Cash-Flow Forecast',
          sourceRefs: [{ kind: 'report', id: 'cash_flow_forecast', label: '90-Day Cash-Flow Outlook', routeViewId: 'ai-agent' }],
          detectionMethod: 'bi_cashflow_forecast_90d',
          entityType: 'portfolio',
          entityId: 'cash_shortfall_90d',
          evidence: {
            postedOpeningCash: cashOutlook.postedBalances.totalCashAndBank,
            lowestProjectedCash: cashOutlook.forecasts.lowestProjectedCash,
            lowestProjectedDate: cashOutlook.forecasts.lowestProjectedDate,
          },
          impactSummary: 'Projected liquidity shortfall requires action before supplier obligations mature. (Forecast — not a posted balance.)',
          recommendedAction: 'Review overdue customer follow-ups and stage open purchase obligations against expected collections.',
          confidencePct: 75,
          dataCompleteness: 'partial',
          responsibleRole: 'Accountant',
          authorityLevel: 'recommend',
        });
      }
    }

    const unallocAdvCount = Number(advRes.rows[0]?.cnt ?? 0);
    if (unallocAdvCount > 0) {
      await emit({
        anomalyType: 'unallocated_customer_advances',
        findingCategory: 'finance',
        severity: 'info',
        priority: 'p3_medium',
        description: `${unallocAdvCount} open customer advance(s) hold unallocated credit totalling ${round2(toNum(advRes.rows[0]?.total)).toFixed(2)}.`,
        sourceModule: 'Customer Advances',
        sourceRefs: [{ kind: 'module', id: 'customer-advances', label: 'Customer Advances', routeViewId: 'customers' }],
        detectionMethod: 'unallocated_advance_scan',
        entityType: 'portfolio',
        entityId: 'unallocated_advances',
        evidence: { count: unallocAdvCount, unallocatedTotal: round2(toNum(advRes.rows[0]?.total)) },
        impactSummary: 'Open liability balances remain unapplied against issued customer invoices.',
        recommendedAction: 'Review eligible open invoices and apply available customer advances through the Advances workspace.',
        confidencePct: 100,
        dataCompleteness: 'complete',
        responsibleRole: 'Accountant',
        authorityLevel: 'recommend',
      });
    }

    const unallocPayCount = Number(unallocPayRes.rows[0]?.cnt ?? 0);
    if (unallocPayCount > 0) {
      await emit({
        anomalyType: 'unallocated_payments',
        findingCategory: 'finance',
        severity: 'warning',
        priority: 'p2_high',
        description: `${unallocPayCount} customer payment(s) have unallocated balances totalling ${round2(toNum(unallocPayRes.rows[0]?.total)).toFixed(2)}.`,
        sourceModule: 'Accounts Receivable',
        sourceRefs: [{ kind: 'module', id: 'invoices', label: 'Customer Payments & AR', routeViewId: 'invoices' }],
        detectionMethod: 'unallocated_payment_scan',
        entityType: 'portfolio',
        entityId: 'unallocated_payments',
        evidence: { count: unallocPayCount, unallocatedTotal: round2(toNum(unallocPayRes.rows[0]?.total)) },
        impactSummary: 'AR ageing may overstate customer overdue balances until payments are allocated.',
        recommendedAction: 'Reconcile and allocate unapplied receipts against open customer invoices.',
        confidencePct: 100,
        dataCompleteness: 'complete',
        responsibleRole: 'Accountant',
        authorityLevel: 'recommend',
      });
    }

    if (bigJeRes.rows.length > 0) {
      await emit({
        anomalyType: 'unusual_manual_journal',
        findingCategory: 'finance',
        severity: 'warning',
        priority: 'p2_high',
        description: `${bigJeRes.rows.length} large manual journal entry/entries posted in the last 30 days (>= ${cfg.largeJournalThreshold.toFixed(2)}).`,
        sourceModule: 'General Ledger',
        sourceRefs: bigJeRes.rows.slice(0, 6).map((j: any) => ({
          kind: 'journal',
          id: Number(j.id),
          label: `${j.entry_number || `JE-${j.id}`} (${round2(toNum(j.total_debit)).toFixed(2)})`,
          routeViewId: 'journals',
        })),
        detectionMethod: 'large_manual_journal_threshold',
        entityType: 'portfolio',
        entityId: 'large_manual_journals',
        evidence: { threshold: cfg.largeJournalThreshold, entries: bigJeRes.rows.slice(0, 10) },
        impactSummary: 'High-value manual GL postings merit audit review.',
        recommendedAction: 'Inspect supporting documentation and approval trail for each manual journal.',
        confidencePct: 90,
        dataCompleteness: 'complete',
        responsibleRole: 'Accountant',
        authorityLevel: 'observe',
      });
    }

    if (dupPayRes.rows.length > 0) {
      await emit({
        anomalyType: 'duplicate_supplier_payment',
        findingCategory: 'finance',
        severity: 'warning',
        priority: 'p2_high',
        description: `${dupPayRes.rows.length} possible duplicate supplier payment group(s) detected in the past 90 days.`,
        sourceModule: 'Accounts Payable',
        sourceRefs: [{ kind: 'module', id: 'bills', label: 'Bill Payments', routeViewId: 'bills' }],
        detectionMethod: 'duplicate_bill_payment_scan',
        entityType: 'portfolio',
        entityId: 'dup_bill_payments',
        evidence: { groups: dupPayRes.rows },
        impactSummary: 'Potential double disbursement of funds. Statistical signal only — verify bank statements.',
        recommendedAction: 'Cross-check payment references and bank statements before initiating any reversal.',
        confidencePct: 80,
        dataCompleteness: 'complete',
        responsibleRole: 'Accountant',
        authorityLevel: 'observe',
      });
    }

    // ── Inventory Intelligence ────────────────────────────────────────
    const [invForecast, slowRes, adjRes] = await Promise.all([
      getInventoryForecast(tx, companyId, cfg.shortageHorizonDays).catch(() => null),
      tx.query<{ cnt: number; value: string }>(
        `SELECT COUNT(*)::int AS cnt,
                COALESCE(SUM(GREATEST(0, i.on_hand) * COALESCE(NULLIF(i.avg_cost, 0), i.unit_cost, 0)), 0)::text AS value
           FROM inventory_items i
          WHERE i.company_id = $1 AND i.is_active = TRUE
            AND i.item_type NOT IN ('service', 'printing_service')
            AND i.on_hand > 0
            AND NOT EXISTS (
              SELECT 1 FROM inventory_movements im
               WHERE im.company_id = i.company_id AND im.item_id = i.id
                 AND im.movement_type IN ('production_consume', 'sale')
                 AND im.movement_at >= NOW() - ($2 || ' days')::INTERVAL
            )
            AND i.created_at < NOW() - ($2 || ' days')::INTERVAL`,
        [companyId, String(cfg.slowMovingDays)]
      ).catch(() => ({ rows: [{ cnt: 0, value: '0' }] })),
      tx.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM inventory_adjustments
          WHERE company_id = $1 AND adj_date >= CURRENT_DATE - INTERVAL '30 days'`,
        [companyId]
      ).catch(() => ({ rows: [{ cnt: 0 }] })),
    ]);

    if (invForecast && invForecast.shortageCount > 0) {
      const crit = invForecast.criticalCount > 0;
      const topShort = invForecast.items.filter((i) => i.riskLevel !== 'ok').slice(0, 10);
      await emit({
        anomalyType: 'inventory_projected_shortage',
        findingCategory: 'inventory',
        severity: crit ? 'critical' : 'warning',
        priority: crit ? 'p1_critical' : 'p2_high',
        description: `${invForecast.shortageCount} material/stock item(s) face projected shortage within ${invForecast.horizonDays} days (${invForecast.criticalCount} critical).`,
        sourceModule: 'Inventory & Materials',
        sourceRefs: topShort.slice(0, 6).map((i) => ({
          kind: 'inventory_item',
          id: i.itemId,
          label: `${i.name} (proj ${i.projectedStockEndOfHorizon})`,
          routeViewId: 'inventory',
        })),
        detectionMethod: 'enterprise_inventory_forecast',
        entityType: 'portfolio',
        entityId: `shortage_${invForecast.horizonDays}d`,
        evidence: {
          horizonDays: invForecast.horizonDays,
          shortageCount: invForecast.shortageCount,
          estimatedReplenishmentCost: invForecast.totalEstimatedReplenishmentCost,
          topItems: topShort,
        },
        impactSummary: `Estimated replenishment requirement of ${invForecast.totalEstimatedReplenishmentCost.toFixed(2)} to protect confirmed production runs.`,
        recommendedAction: 'Prepare a draft purchase requisition for approval before stockout dates occur.',
        confidencePct: topShort.some((i) => i.confidence === 'high') ? 85 : 65,
        dataCompleteness: 'partial',
        responsibleRole: 'ProductionManager',
        authorityLevel: 'prepare',
      });
    }

    const slowCount = Number(slowRes.rows[0]?.cnt ?? 0);
    if (slowCount > 0) {
      await emit({
        anomalyType: 'slow_moving_inventory',
        findingCategory: 'inventory',
        severity: 'info',
        priority: 'p3_medium',
        description: `${slowCount} stock item(s) show no consumption/sales movement in over ${cfg.slowMovingDays} days (value: ${round2(toNum(slowRes.rows[0]?.value)).toFixed(2)}).`,
        sourceModule: 'Inventory & Materials',
        sourceRefs: [{ kind: 'module', id: 'inventory', label: 'Inventory Items', routeViewId: 'inventory' }],
        detectionMethod: 'slow_moving_stock_scan',
        entityType: 'portfolio',
        entityId: `slow_moving_${cfg.slowMovingDays}d`,
        evidence: { count: slowCount, carryingValue: round2(toNum(slowRes.rows[0]?.value)), days: cfg.slowMovingDays },
        impactSummary: 'Working capital is tied up in slow-moving paper, consumables, or stationery.',
        recommendedAction: 'Review carrying quantities and adjust reorder points before committing to replenishment.',
        confidencePct: 90,
        dataCompleteness: 'complete',
        responsibleRole: 'ProductionManager',
        authorityLevel: 'observe',
      });
    }

    const adjCount = Number(adjRes.rows[0]?.cnt ?? 0);
    if (adjCount >= 5) {
      await emit({
        anomalyType: 'frequent_stock_adjustments',
        findingCategory: 'inventory',
        severity: 'warning',
        priority: 'p2_high',
        description: `${adjCount} manual inventory adjustment(s) recorded in the last 30 days.`,
        sourceModule: 'Inventory Adjustments',
        sourceRefs: [{ kind: 'module', id: 'inventory-ops', label: 'Inventory Operations', routeViewId: 'inventory' }],
        detectionMethod: 'stock_adjustment_frequency_check',
        entityType: 'portfolio',
        entityId: 'stock_adjustments_30d',
        evidence: { countLast30d: adjCount },
        impactSummary: 'Frequent manual adjustments may signal unrecorded waste, shrinkage, or issuance lag.',
        recommendedAction: 'Schedule a cycle count on high-value paper and toner items.',
        confidencePct: 85,
        dataCompleteness: 'complete',
        responsibleRole: 'ProductionManager',
        authorityLevel: 'observe',
      });
    }

    // ── Production & Printing Intelligence ────────────────────────────
    const prodIntel = await getProductionIntelligence(tx, companyId, {
      overrunThresholdPct: cfg.costOverrunPctThreshold,
      wasteThresholdPct: cfg.wastePctThreshold,
    }).catch(() => null);

    if (prodIntel) {
      if (prodIntel.costVariance.overrunCount > 0) {
        await emit({
          anomalyType: 'job_cost_overrun',
          findingCategory: 'production',
          severity: 'warning',
          priority: 'p2_high',
          description: `${prodIntel.costVariance.overrunCount} printing job(s) exceeded estimated cost by more than ${cfg.costOverrunPctThreshold}%.`,
          sourceModule: 'Printing Costing & Jobs',
          sourceRefs: prodIntel.costVariance.topOverruns.slice(0, 5).map((j: any) => ({
            kind: 'printing_job',
            id: Number(j.jobId || j.id || 0),
            label: `${j.jobNumber || j.title || `#${j.jobId}`} (+${j.variancePct}%)`,
            routeViewId: 'printing-jobs',
          })),
          detectionMethod: 'estimate_vs_actual_variance',
          entityType: 'portfolio',
          entityId: 'job_cost_overruns',
          evidence: {
            overrunCount: prodIntel.costVariance.overrunCount,
            thresholdPct: cfg.costOverrunPctThreshold,
            examples: prodIntel.costVariance.topOverruns.slice(0, 8),
          },
          impactSummary: 'Actual paper, toner, setup, or finishing costs are eroding realized printing margins.',
          recommendedAction: 'Audit substrate wastage and press setup assumptions on top variance jobs.',
          confidencePct: 95,
          dataCompleteness: 'complete',
          responsibleRole: 'ProductionManager',
          authorityLevel: 'recommend',
        });
      }
      if (prodIntel.deadlineRisks.lateCount > 0) {
        await emit({
          anomalyType: 'schedule_delay_risk',
          findingCategory: 'production',
          severity: 'critical',
          priority: 'p1_critical',
          description: `${prodIntel.deadlineRisks.lateCount} active printing job(s) are projected to miss their delivery deadlines.`,
          sourceModule: 'Production Planning',
          sourceRefs: prodIntel.deadlineRisks.lateJobs.slice(0, 6).map((j: any) => ({
            kind: 'printing_job',
            id: Number(j.jobId),
            label: `${j.jobNumber} (due ${j.dueDate || 'N/A'})`,
            routeViewId: 'production-planning',
          })),
          detectionMethod: 'finite_capacity_deadline_check',
          entityType: 'portfolio',
          entityId: 'late_jobs',
          evidence: { lateCount: prodIntel.deadlineRisks.lateCount, jobs: prodIntel.deadlineRisks.lateJobs.slice(0, 10) },
          impactSummary: 'Customer delivery commitments and exam schedules are at direct risk.',
          recommendedAction: 'Re-sequence jobs in Production Planning or confirm press overtime with management.',
          confidencePct: 85,
          dataCompleteness: 'partial',
          responsibleRole: 'ProductionManager',
          authorityLevel: 'recommend',
        });
      }
      if (prodIntel.wasteAnalysis.linesAboveThreshold > 0) {
        await emit({
          anomalyType: 'wastage_high',
          findingCategory: 'production',
          severity: 'warning',
          priority: 'p2_high',
          description: `${prodIntel.wasteAnalysis.linesAboveThreshold} job material line(s) show waste above ${cfg.wastePctThreshold}% (${prodIntel.wasteAnalysis.totalWasteQty} units).`,
          sourceModule: 'Production Material Consumption',
          sourceRefs: prodIntel.wasteAnalysis.topWasteLines.slice(0, 5).map((l: any) => ({
            kind: 'printing_job',
            id: l.jobId,
            label: `${l.jobNumber} (${l.wastePct}% waste)`,
            routeViewId: 'printing-jobs',
          })),
          detectionMethod: 'job_waste_threshold_scan',
          entityType: 'portfolio',
          entityId: 'production_wastage',
          evidence: { linesAboveThreshold: prodIntel.wasteAnalysis.linesAboveThreshold, examples: prodIntel.wasteAnalysis.topWasteLines.slice(0, 8) },
          impactSummary: `Spoilage of ${prodIntel.wasteAnalysis.totalWasteQty} units directly reduces gross profit.`,
          recommendedAction: 'Inspect press calibration, imposition efficiency, and operator makeready logs.',
          confidencePct: 95,
          dataCompleteness: 'complete',
          responsibleRole: 'ProductionManager',
          authorityLevel: 'observe',
        });
      }
    }

    // ── Purchasing & Supplier Intelligence ────────────────────────────
    const supIntel = await getSupplierIntelligence(tx, companyId).catch(() => null);
    if (supIntel) {
      if (supIntel.priceIncreases.length > 0) {
        await emit({
          anomalyType: 'supplier_price_increase',
          findingCategory: 'purchasing',
          severity: 'warning',
          priority: 'p2_high',
          description: `${supIntel.priceIncreases.length} item(s) show recent PO unit prices exceeding 180-day average by >${cfg.priceIncreasePctThreshold}%.`,
          sourceModule: 'Purchasing & Suppliers',
          sourceRefs: supIntel.priceIncreases.slice(0, 5).map((p: any) => ({
            kind: 'inventory_item',
            id: p.itemId,
            label: `${p.itemName} (+${p.pctAboveAvg}%)`,
            routeViewId: 'purchase-orders',
          })),
          detectionMethod: 'po_unit_price_variance_scan',
          entityType: 'portfolio',
          entityId: 'supplier_price_increases',
          evidence: { thresholdPct: cfg.priceIncreasePctThreshold, items: supIntel.priceIncreases.slice(0, 10) },
          impactSummary: 'Rising raw material unit costs compress future printing estimate margins.',
          recommendedAction: 'Review supplier pricing agreements and update costing templates before quoting.',
          confidencePct: 90,
          dataCompleteness: 'complete',
          responsibleRole: 'Admin',
          authorityLevel: 'observe',
        });
      }
      if (supIntel.commitments.overduePoCount > 0) {
        await emit({
          anomalyType: 'overdue_purchase_orders',
          findingCategory: 'purchasing',
          severity: 'warning',
          priority: 'p2_high',
          description: `${supIntel.commitments.overduePoCount} open purchase order(s) have passed their expected delivery date.`,
          sourceModule: 'Purchasing & Suppliers',
          sourceRefs: [{ kind: 'module', id: 'purchase-orders', label: 'Purchase Orders', routeViewId: 'purchase-orders' }],
          detectionMethod: 'overdue_po_delivery_scan',
          entityType: 'portfolio',
          entityId: 'overdue_pos',
          evidence: supIntel.commitments,
          impactSummary: 'Delayed raw materials may halt scheduled printing jobs.',
          recommendedAction: 'Follow up with suppliers on overdue shipments and check alternative stock buffers.',
          confidencePct: 100,
          dataCompleteness: 'complete',
          responsibleRole: 'ProductionManager',
          authorityLevel: 'recommend',
        });
      }
    }

    // ── Commercial & Customer Intelligence (bounded SQL) ──────────────
    const [expiringQuotesRes, decliningCustRes] = await Promise.all([
      tx.query<{ cnt: number; total: string }>(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(total), 0)::text AS total
           FROM quotes
          WHERE company_id = $1 AND status IN ('draft', 'sent')
            AND valid_until IS NOT NULL
            AND valid_until BETWEEN CURRENT_DATE AND CURRENT_DATE + INTERVAL '7 days'`,
        [companyId]
      ).catch(() => ({ rows: [{ cnt: 0, total: '0' }] })),
      tx.query<any>(
        `SELECT c.id, c.company_name,
                MAX(i.invoice_date)::text AS last_invoice_date,
                COALESCE(SUM(CASE WHEN i.invoice_date >= CURRENT_DATE - INTERVAL '90 days' THEN i.total ELSE 0 END), 0)::text AS rev_90,
                COALESCE(SUM(CASE WHEN i.invoice_date >= CURRENT_DATE - INTERVAL '180 days' AND i.invoice_date < CURRENT_DATE - INTERVAL '90 days' THEN i.total ELSE 0 END), 0)::text AS rev_prev_90
           FROM customers c
           JOIN invoices i ON i.company_id = c.company_id AND i.customer_id = c.id AND i.status <> 'voided'
          WHERE c.company_id = $1 AND c.is_active = TRUE
          GROUP BY c.id, c.company_name
         HAVING SUM(CASE WHEN i.invoice_date >= CURRENT_DATE - INTERVAL '180 days' AND i.invoice_date < CURRENT_DATE - INTERVAL '90 days' THEN i.total ELSE 0 END) > 0
            AND SUM(CASE WHEN i.invoice_date >= CURRENT_DATE - INTERVAL '90 days' THEN i.total ELSE 0 END)
                < SUM(CASE WHEN i.invoice_date >= CURRENT_DATE - INTERVAL '180 days' AND i.invoice_date < CURRENT_DATE - INTERVAL '90 days' THEN i.total ELSE 0 END) * 0.6
          ORDER BY (SUM(CASE WHEN i.invoice_date >= CURRENT_DATE - INTERVAL '180 days' AND i.invoice_date < CURRENT_DATE - INTERVAL '90 days' THEN i.total ELSE 0 END)
                    - SUM(CASE WHEN i.invoice_date >= CURRENT_DATE - INTERVAL '90 days' THEN i.total ELSE 0 END)) DESC
          LIMIT 15`,
        [companyId]
      ).catch(() => ({ rows: [] as any[] })),
    ]);

    const expQCount = Number(expiringQuotesRes.rows[0]?.cnt ?? 0);
    if (expQCount > 0) {
      await emit({
        anomalyType: 'expiring_quotations',
        findingCategory: 'commercial',
        severity: 'info',
        priority: 'p3_medium',
        description: `${expQCount} open quotation(s) totalling ${round2(toNum(expiringQuotesRes.rows[0]?.total)).toFixed(2)} expire within 7 days.`,
        sourceModule: 'Quotes & Pipeline',
        sourceRefs: [{ kind: 'module', id: 'quotes', label: 'Open Quotations', routeViewId: 'quotes' }],
        detectionMethod: 'expiring_quote_window_7d',
        entityType: 'portfolio',
        entityId: 'expiring_quotes_7d',
        evidence: { count: expQCount, totalValue: round2(toNum(expiringQuotesRes.rows[0]?.total)) },
        impactSummary: 'Potential near-term sales revenue requires follow-up before validity expires.',
        recommendedAction: 'Assign sales follow-ups to confirm acceptance or extend validity.',
        confidencePct: 100,
        dataCompleteness: 'complete',
        responsibleRole: 'Admin',
        authorityLevel: 'prepare',
      });
    }

    if (decliningCustRes.rows.length > 0) {
      await emit({
        anomalyType: 'declining_customer_activity',
        findingCategory: 'commercial',
        severity: 'warning',
        priority: 'p2_high',
        description: `${decliningCustRes.rows.length} customer(s) declined by >40% in 90-day invoiced revenue versus the prior 90 days.`,
        sourceModule: 'Customer Intelligence',
        sourceRefs: decliningCustRes.rows.slice(0, 5).map((r: any) => ({
          kind: 'customer',
          id: Number(r.id),
          label: r.company_name,
          routeViewId: 'customers',
        })),
        detectionMethod: 'customer_90d_revenue_drop_40pct',
        entityType: 'portfolio',
        entityId: 'declining_customers_90d',
        evidence: {
          count: decliningCustRes.rows.length,
          customers: decliningCustRes.rows.map((r: any) => ({
            customerId: Number(r.id),
            name: r.company_name,
            rev90d: round2(toNum(r.rev_90)),
            revPrev90d: round2(toNum(r.rev_prev_90)),
            lastInvoiceDate: r.last_invoice_date,
          })),
        },
        impactSummary: 'Key accounts show lower repeat ordering momentum and elevated churn risk.',
        recommendedAction: 'Review affected Customer 360 profiles and prepare retention outreach reminders.',
        confidencePct: 85,
        dataCompleteness: 'complete',
        responsibleRole: 'Admin',
        authorityLevel: 'prepare',
      });
    }

    // ── Communications & People (lightweight, real-table signals) ─────
    const [failedCommsRes, pendingLeaveRes] = await Promise.all([
      tx.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM communications_messages
          WHERE company_id = $1 AND status IN ('failed', 'undelivered')
            AND created_at >= NOW() - INTERVAL '7 days'`,
        [companyId]
      ).catch(() => ({ rows: [{ cnt: 0 }] })),
      tx.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM leave_requests
          WHERE company_id = $1 AND status = 'pending'`,
        [companyId]
      ).catch(() => ({ rows: [{ cnt: 0 }] })),
    ]);

    const failedComms = Number(failedCommsRes.rows[0]?.cnt ?? 0);
    if (failedComms > 0) {
      await emit({
        anomalyType: 'failed_outbound_communications',
        findingCategory: 'communications',
        severity: 'info',
        priority: 'p3_medium',
        description: `${failedComms} outbound communication message(s) failed or went undelivered in the past 7 days.`,
        sourceModule: 'Communications Engine',
        sourceRefs: [{ kind: 'module', id: 'communications-inbox', label: 'Communications Inbox', routeViewId: 'communications-inbox' }],
        detectionMethod: 'failed_comms_7d_scan',
        entityType: 'portfolio',
        entityId: 'failed_comms_7d',
        evidence: { failedCount: failedComms },
        impactSummary: 'Customer statements, reminders, or updates may not have reached recipients.',
        recommendedAction: 'Inspect delivery errors and verify contact details in the Communications Inbox.',
        confidencePct: 100,
        dataCompleteness: 'complete',
        responsibleRole: 'Admin',
        authorityLevel: 'observe',
      });
    }

    const pendingLeaves = Number(pendingLeaveRes.rows[0]?.cnt ?? 0);
    if (pendingLeaves > 0) {
      await emit({
        anomalyType: 'pending_leave_approvals',
        findingCategory: 'people',
        severity: 'info',
        priority: 'p4_low',
        description: `${pendingLeaves} employee leave request(s) are awaiting manager approval.`,
        sourceModule: 'People & Compliance',
        sourceRefs: [{ kind: 'module', id: 'payroll', label: 'Leave & Payroll', routeViewId: 'payroll' }],
        detectionMethod: 'pending_leave_requests_scan',
        entityType: 'portfolio',
        entityId: 'pending_leave_approvals',
        evidence: { count: pendingLeaves },
        impactSummary: 'Unresolved leave requests may affect upcoming shift/press staffing.',
        recommendedAction: 'Review pending leave requests inside People & Payroll.',
        confidencePct: 100,
        dataCompleteness: 'complete',
        responsibleRole: 'Admin',
        authorityLevel: 'observe',
      });
    }

    const durationMs = Date.now() - started;
    const summary = `Sweep complete (${opts.triggerSource || 'manual'}): ${created} new finding(s), ${recurred} recurring finding(s) refreshed across ${Object.keys(byCategory).length} hub(s) in ${durationMs}ms.`;

    await tx.query(
      `INSERT INTO ai_monitoring_config (company_id, last_run_at, last_run_status, last_run_duration_ms, last_run_summary, last_run_error, updated_at)
       VALUES ($1, NOW(), 'completed', $2, $3, NULL, NOW())
       ON CONFLICT (company_id) DO UPDATE SET
         last_run_at = NOW(),
         last_run_status = 'completed',
         last_run_duration_ms = EXCLUDED.last_run_duration_ms,
         last_run_summary = EXCLUDED.last_run_summary,
         last_run_error = NULL,
         updated_at = NOW()`,
      [companyId, durationMs, summary]
    );

    return {
      ran: true,
      durationMs,
      created,
      recurred,
      totalSignalsEvaluated: created + recurred,
      byCategory,
      summary,
      completedAt: new Date().toISOString(),
    };
  } catch (err: any) {
    const durationMs = Date.now() - started;
    const msg = String(err?.message || 'Monitoring sweep failed');
    await tx.query(
      `INSERT INTO ai_monitoring_config (company_id, last_run_at, last_run_status, last_run_duration_ms, last_run_error, updated_at)
       VALUES ($1, NOW(), 'failed', $2, $3, NOW())
       ON CONFLICT (company_id) DO UPDATE SET
         last_run_at = NOW(),
         last_run_status = 'failed',
         last_run_duration_ms = EXCLUDED.last_run_duration_ms,
         last_run_error = EXCLUDED.last_run_error,
         updated_at = NOW()`,
      [companyId, durationMs, msg]
    ).catch(() => undefined);
    throw err;
  }
}

// ─── 6. Action Centre & Finding Lifecycle ────────────────────────────────────

export interface ActionCentreFilter {
  hub?: string;
  category?: string;
  priority?: string;
  severity?: string;
  status?: string;
  assignedToUserId?: number;
  fromDate?: string;
  toDate?: string;
  search?: string;
  limit?: number;
}

function mapEnterpriseFinding(r: any) {
  return {
    id: Number(r.id),
    anomalyType: r.anomaly_type,
    findingCategory: r.finding_category || 'system',
    severity: r.severity,
    priority: r.priority || 'p3_medium',
    status: r.status,
    description: r.description,
    sourceModule: r.source_module || null,
    sourceRefs: Array.isArray(r.source_refs_jsonb) ? r.source_refs_jsonb : [],
    detectionMethod: r.detection_method || null,
    entityType: r.entity_type || null,
    entityId: r.entity_id || null,
    evidence: r.evidence ?? null,
    impactSummary: r.impact_summary || null,
    recommendedAction: r.recommended_action || null,
    confidencePct: r.confidence_pct != null ? Number(r.confidence_pct) : null,
    dataCompleteness: r.data_completeness || 'complete',
    assignedToUserId: r.assigned_to_user_id != null ? Number(r.assigned_to_user_id) : null,
    assignedToName: r.assigned_to_name || null,
    responsibleRole: r.responsible_role || null,
    authorityLevel: r.authority_level || 'observe',
    resolutionNote: r.resolution_note || null,
    dismissalReason: r.dismissal_reason || null,
    occurrenceCount: r.occurrence_count != null ? Number(r.occurrence_count) : 1,
    lastSeenAt: r.last_seen_at || r.created_at,
    createdAt: r.created_at,
    acknowledgedAt: r.acknowledged_at || null,
    resolvedAt: r.resolved_at || null,
  };
}

export async function listActionCentre(
  tx: Transaction,
  companyId: number,
  filters: ActionCentreFilter = {}
) {
  const conditions: string[] = ['a.company_id = $1'];
  const params: any[] = [companyId];
  const push = (val: any) => {
    params.push(val);
    return `$${params.length}`;
  };

  const cat = filters.category || filters.hub;
  if (cat && cat !== 'all') conditions.push(`a.finding_category = ${push(cat)}`);
  if (filters.priority && filters.priority !== 'all') conditions.push(`a.priority = ${push(filters.priority)}`);
  if (filters.severity && filters.severity !== 'all') conditions.push(`a.severity = ${push(filters.severity)}`);
  if (filters.status && filters.status !== 'all') {
    if (filters.status === 'active') {
      conditions.push(`a.status IN ('open', 'acknowledged', 'investigating')`);
    } else {
      conditions.push(`a.status = ${push(filters.status)}`);
    }
  }
  if (filters.assignedToUserId) conditions.push(`a.assigned_to_user_id = ${push(filters.assignedToUserId)}`);
  if (filters.fromDate) conditions.push(`a.last_seen_at >= ${push(filters.fromDate)}::date`);
  if (filters.toDate) conditions.push(`a.last_seen_at < (${push(filters.toDate)}::date + INTERVAL '1 day')`);
  if (filters.search && filters.search.trim()) {
    const q = `%${filters.search.trim()}%`;
    conditions.push(`(a.description ILIKE ${push(q)} OR a.anomaly_type ILIKE ${push(q)} OR COALESCE(a.source_module,'') ILIKE ${push(q)})`);
  }

  const limit = Math.min(200, Math.max(1, Math.round(filters.limit || 100)));
  const [findingsRes, countsRes, actionsRes] = await Promise.all([
    tx.query<any>(
      `SELECT a.*, u.display_name AS assigned_to_name
         FROM ai_anomaly_alerts a
         LEFT JOIN users u ON u.id = a.assigned_to_user_id
        WHERE ${conditions.join(' AND ')}
        ORDER BY
          CASE a.priority
            WHEN 'p1_critical' THEN 1
            WHEN 'p2_high' THEN 2
            WHEN 'p3_medium' THEN 3
            ELSE 4
          END ASC,
          a.last_seen_at DESC NULLS LAST
        LIMIT ${limit}`,
      params
    ),
    tx.query<any>(
      `SELECT
         COUNT(*) FILTER (WHERE status IN ('open', 'acknowledged', 'investigating') AND severity = 'critical')::int AS critical,
         COUNT(*) FILTER (WHERE status IN ('open', 'acknowledged', 'investigating') AND priority = 'p2_high')::int AS high,
         COUNT(*) FILTER (WHERE status = 'open')::int AS open_count,
         COUNT(*) FILTER (WHERE status = 'acknowledged')::int AS acknowledged,
         COUNT(*) FILTER (WHERE status = 'investigating')::int AS investigating,
         COUNT(*) FILTER (WHERE status = 'resolved' AND resolved_at >= NOW() - INTERVAL '14 days')::int AS resolved_recent,
         COUNT(*) FILTER (WHERE status = 'dismissed' AND resolved_at >= NOW() - INTERVAL '14 days')::int AS dismissed_recent
       FROM ai_anomaly_alerts
       WHERE company_id = $1`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT id, action_type, description, parameters, status, created_by_ai,
              created_by, approved_by, approved_at, executed_by, executed_at,
              source_finding_id, authority_level, requires_human_approval, business_hub,
              last_error, idempotency_key, created_at, updated_at
         FROM ai_proposed_actions
        WHERE company_id = $1
        ORDER BY updated_at DESC
        LIMIT 80`,
      [companyId]
    ),
  ]);

  const actions = actionsRes.rows.map((r: any) => ({
    id: Number(r.id),
    actionType: r.action_type,
    description: r.description,
    parameters: r.parameters ?? {},
    status: r.status,
    createdByAi: Boolean(r.created_by_ai),
    createdBy: Number(r.created_by),
    approvedBy: r.approved_by != null ? Number(r.approved_by) : null,
    approvedAt: r.approved_at ?? null,
    executedBy: r.executed_by != null ? Number(r.executed_by) : null,
    executedAt: r.executed_at ?? null,
    sourceFindingId: r.source_finding_id != null ? Number(r.source_finding_id) : null,
    authorityLevel: r.authority_level || 'prepare',
    requiresHumanApproval: r.requires_human_approval !== false,
    businessHub: r.business_hub || null,
    lastError: r.last_error || null,
    idempotencyKey: r.idempotency_key || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));

  const c = countsRes.rows[0] || {};
  return {
    counts: {
      critical: Number(c.critical ?? 0),
      high: Number(c.high ?? 0),
      open: Number(c.open_count ?? 0),
      acknowledged: Number(c.acknowledged ?? 0),
      investigating: Number(c.investigating ?? 0),
      resolvedRecent: Number(c.resolved_recent ?? 0),
      dismissedRecent: Number(c.dismissed_recent ?? 0),
      awaitingApproval: actions.filter((a) => a.status === 'pending').length,
      prepared: actions.filter((a) => a.status === 'approved').length,
      executed: actions.filter((a) => a.status === 'executed').length,
      failed: actions.filter((a) => a.status === 'failed').length,
    },
    findings: findingsRes.rows.map(mapEnterpriseFinding),
    actions: {
      awaitingApproval: actions.filter((a) => a.status === 'pending'),
      approvedReady: actions.filter((a) => a.status === 'approved'),
      executed: actions.filter((a) => a.status === 'executed'),
      failed: actions.filter((a) => a.status === 'failed'),
      rejected: actions.filter((a) => a.status === 'rejected'),
    },
  };
}

export async function getFindingDetail(tx: Transaction, companyId: number, findingId: number) {
  const fRes = await tx.query<any>(
    `SELECT a.*, u.display_name AS assigned_to_name
       FROM ai_anomaly_alerts a
       LEFT JOIN users u ON u.id = a.assigned_to_user_id
      WHERE a.company_id = $1 AND a.id = $2
      LIMIT 1`,
    [companyId, findingId]
  );
  if (fRes.rows.length === 0) {
    throw new AccountingError(404, 'Finding not found', 'AI_FINDING_NOT_FOUND');
  }
  const [histRes, actionsRes] = await Promise.all([
    tx.query<any>(
      `SELECT h.*, u.display_name AS actor_name, au.display_name AS assignee_name
         FROM ai_finding_history h
         LEFT JOIN users u ON u.id = h.actor_user_id
         LEFT JOIN users au ON au.id = h.assigned_to_user_id
        WHERE h.company_id = $1 AND h.alert_id = $2
        ORDER BY h.created_at DESC
        LIMIT 100`,
      [companyId, findingId]
    ),
    tx.query<any>(
      `SELECT id, action_type, description, status, authority_level, requires_human_approval, created_at, updated_at
         FROM ai_proposed_actions
        WHERE company_id = $1 AND source_finding_id = $2
        ORDER BY created_at DESC`,
      [companyId, findingId]
    ),
  ]);

  return {
    finding: mapEnterpriseFinding(fRes.rows[0]),
    history: histRes.rows.map((h: any) => ({
      id: Number(h.id),
      eventType: h.event_type,
      actorUserId: h.actor_user_id != null ? Number(h.actor_user_id) : null,
      actorName: h.actor_name || 'System Monitor',
      fromStatus: h.from_status || null,
      toStatus: h.to_status || null,
      assignedToUserId: h.assigned_to_user_id != null ? Number(h.assigned_to_user_id) : null,
      assignedToName: h.assignee_name || null,
      note: h.note || null,
      metadata: h.metadata_jsonb ?? {},
      createdAt: h.created_at,
    })),
    preparedActions: actionsRes.rows.map((a: any) => ({
      id: Number(a.id),
      actionType: a.action_type,
      description: a.description,
      status: a.status,
      authorityLevel: a.authority_level,
      requiresHumanApproval: a.requires_human_approval !== false,
      createdAt: a.created_at,
      updatedAt: a.updated_at,
    })),
  };
}

export async function updateFindingLifecycle(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  findingId: number,
  input: {
    status?: string;
    assignedToUserId?: number | null;
    note?: string;
    dismissalReason?: string;
    resolutionNote?: string;
  }
) {
  if (!hasPermission(actor.role, 'ai:write')) {
    throw new AccountingError(403, "Role lacks required permission 'ai:write'", 'PERMISSION_DENIED');
  }
  const curRes = await tx.query<any>(
    `SELECT * FROM ai_anomaly_alerts WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, findingId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Finding not found', 'AI_FINDING_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  const nextStatus = input.status ? String(input.status) : cur.status;
  if (!['open', 'acknowledged', 'investigating', 'resolved', 'dismissed'].includes(nextStatus)) {
    throw new AccountingError(400, `Invalid finding status '${nextStatus}'`, 'AI_FINDING_INVALID_STATUS');
  }
  if (nextStatus === 'dismissed' && !String(input.dismissalReason || input.note || '').trim()) {
    throw new AccountingError(400, 'A dismissal reason is required when dismissing a finding.', 'DISMISSAL_REASON_REQUIRED');
  }

  let assignedTo: number | null = cur.assigned_to_user_id != null ? Number(cur.assigned_to_user_id) : null;
  if (input.assignedToUserId !== undefined) {
    if (input.assignedToUserId === null) {
      assignedTo = null;
    } else {
      const mRes = await tx.query<{ id: number }>(
        `SELECT cm.user_id AS id
           FROM company_memberships cm
           JOIN users u ON u.id = cm.user_id
          WHERE cm.company_id = $1 AND cm.user_id = $2 AND cm.is_active = TRUE AND u.is_active = TRUE
          LIMIT 1`,
        [companyId, Number(input.assignedToUserId)]
      );
      if (mRes.rows.length === 0) {
        throw new AccountingError(400, 'Assigned user is not an active member of this company.', 'INVALID_ASSIGNEE');
      }
      assignedTo = Number(mRes.rows[0].id);
    }
  }

  const dismissalReason = nextStatus === 'dismissed'
    ? String(input.dismissalReason || input.note || '').trim().slice(0, 1000)
    : cur.dismissal_reason;
  const resolutionNote = nextStatus === 'resolved'
    ? String(input.resolutionNote || input.note || cur.resolution_note || '').trim().slice(0, 1000) || null
    : cur.resolution_note;

  const upd = await tx.query<any>(
    `UPDATE ai_anomaly_alerts
        SET status = $3,
            assigned_to_user_id = $4,
            dismissal_reason = $5,
            resolution_note = $6,
            acknowledged_by = CASE WHEN $3 = 'acknowledged' THEN $7 ELSE acknowledged_by END,
            acknowledged_at = CASE WHEN $3 = 'acknowledged' THEN NOW() ELSE acknowledged_at END,
            resolved_by = CASE WHEN $3 IN ('resolved', 'dismissed') THEN $7 ELSE resolved_by END,
            resolved_at = CASE WHEN $3 IN ('resolved', 'dismissed') THEN NOW() ELSE resolved_at END
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    [companyId, findingId, nextStatus, assignedTo, dismissalReason, resolutionNote, actor.userId]
  );

  const eventType = input.status && input.status !== cur.status
    ? 'status_changed'
    : input.assignedToUserId !== undefined
      ? 'assigned'
      : 'note_added';

  await tx.query(
    `INSERT INTO ai_finding_history
       (company_id, alert_id, event_type, actor_user_id, from_status, to_status, assigned_to_user_id, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      companyId,
      findingId,
      eventType,
      actor.userId,
      cur.status,
      nextStatus,
      assignedTo,
      String(input.note || input.dismissalReason || input.resolutionNote || '').trim().slice(0, 1000) || null,
    ]
  );
  await writeAiAuditLog(
    tx,
    companyId,
    actor.userId,
    'AI_FINDING_UPDATED',
    `finding=${findingId}, ${cur.status}->${nextStatus}, assignee=${assignedTo ?? 'none'}`
  );

  return mapEnterpriseFinding(upd.rows[0]);
}

/**
 * Prepares a controlled action from a finding while strictly enforcing the
 * 4-level authority model, RBAC permissions, idempotency, and mandatory human approval.
 */
export async function prepareActionFromFinding(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  findingId: number,
  input: {
    actionType: string;
    description?: string;
    parameters?: Record<string, unknown>;
    idempotencyKey?: string;
  }
) {
  if (!hasPermission(actor.role, 'ai:write')) {
    throw new AccountingError(403, "Role lacks required permission 'ai:write'", 'PERMISSION_DENIED');
  }
  const policy = AUTHORITY_POLICY[input.actionType];
  if (!policy) {
    throw new AccountingError(400, `Unsupported action type '${input.actionType}'`, 'AI_ACTION_UNSUPPORTED');
  }
  if (!hasPermission(actor.role, policy.requiredPermission)) {
    throw new AccountingError(
      403,
      `Role lacks required permission '${policy.requiredPermission}' for '${input.actionType}'`,
      'PERMISSION_DENIED'
    );
  }
  const cfg = await getMonitoringConfig(tx, companyId);
  if (cfg.defaultAuthorityMode === 'observe') {
    throw new AccountingError(
      403,
      'Company monitoring authority mode is set to Observe-only. Switch to Recommend or Prepare to stage actions.',
      'AUTHORITY_MODE_OBSERVE_ONLY'
    );
  }

  const fRes = await tx.query<any>(
    `SELECT * FROM ai_anomaly_alerts WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, findingId]
  );
  if (fRes.rows.length === 0) {
    throw new AccountingError(404, 'Finding not found', 'AI_FINDING_NOT_FOUND');
  }
  const finding = fRes.rows[0];

  const idempKey = input.idempotencyKey?.trim() || null;
  if (idempKey) {
    const existing = await tx.query<any>(
      `SELECT * FROM ai_proposed_actions WHERE company_id = $1 AND idempotency_key = $2 LIMIT 1`,
      [companyId, idempKey]
    );
    if (existing.rows.length > 0) {
      return { action: existing.rows[0], idempotentReplay: true, policy };
    }
  }

  const authorityLevel: AuthorityLevel = policy.createsDraftOnly ? 'prepare' : 'recommend';
  const desc = String(input.description || `${policy.label}: ${finding.description}`).trim().slice(0, 500);
  const requiresHumanApproval = true; // Phase 4: every proposed ERP action requires human approval.

  const ins = await tx.query<any>(
    `INSERT INTO ai_proposed_actions
       (company_id, action_type, description, parameters, status,
        created_by, created_by_ai, source_finding_id, authority_level,
        requires_human_approval, business_hub, idempotency_key)
     VALUES ($1, $2, $3, $4::jsonb, 'pending',
             $5, TRUE, $6, $7,
             $8, $9, $10)
     RETURNING *`,
    [
      companyId,
      policy.actionType,
      desc,
      JSON.stringify({
        ...(input.parameters || {}),
        sourceFindingId: findingId,
        anomalyType: finding.anomaly_type,
      }),
      actor.userId,
      findingId,
      authorityLevel,
      requiresHumanApproval,
      policy.businessHub,
      idempKey,
    ]
  );

  await tx.query(
    `INSERT INTO ai_finding_history (company_id, alert_id, event_type, actor_user_id, note, metadata_jsonb)
     VALUES ($1, $2, 'action_prepared', $3, $4, $5::jsonb)`,
    [
      companyId,
      findingId,
      actor.userId,
      `Prepared '${policy.actionType}' (pending human approval).`,
      JSON.stringify({ proposedActionId: Number(ins.rows[0].id), authorityLevel }),
    ]
  );
  await writeAiAuditLog(
    tx,
    companyId,
    actor.userId,
    'AI_FINDING_ACTION_PREPARED',
    `finding=${findingId}, action=${ins.rows[0].id}, type=${policy.actionType}`
  );

  return { action: ins.rows[0], idempotentReplay: false, policy };
}

// ─── 7. Enterprise Intelligence Dashboard ────────────────────────────────────

export async function getEnterpriseDashboard(
  tx: Transaction,
  companyId: number,
  role: string
) {
  const validRole = isValidCompanyRole(role) ? role : null;
  const canReadFinance = validRole ? hasPermission(validRole, 'reports:read') : false;
  const canReadBanking = validRole ? hasPermission(validRole, 'banking:read') : false;
  const canReadCosts = validRole ? hasPermission(validRole, 'estimates:read_costs') : false;
  const curMonthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString().slice(0, 10);
  const prevMonthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
  const prevMonthEnd = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 0)).toISOString().slice(0, 10);

  const cfg = await getMonitoringConfig(tx, companyId);
  const [
    revRes,
    arRes,
    invValRes,
    prodWorkRes,
    findingsAggRes,
    pendingActionsRes,
    cashOutlook,
    invForecast,
    prodIntel,
    supIntel,
    recentExecutedRes,
    decliningCountRes,
  ] = await Promise.all([
    canReadFinance
      ? tx.query<{ cur_rev: string; prev_rev: string; cur_inv_cnt: number }>(
          `SELECT
             COALESCE(SUM(CASE WHEN invoice_date >= $2::date THEN total ELSE 0 END), 0)::text AS cur_rev,
             COALESCE(SUM(CASE WHEN invoice_date BETWEEN $3::date AND $4::date THEN total ELSE 0 END), 0)::text AS prev_rev,
             COUNT(*) FILTER (WHERE invoice_date >= $2::date)::int AS cur_inv_cnt
           FROM invoices
           WHERE company_id = $1 AND status <> 'voided'`,
          [companyId, curMonthStart, prevMonthStart, prevMonthEnd]
        ).catch(() => ({ rows: [{ cur_rev: '0', prev_rev: '0', cur_inv_cnt: 0 }] }))
      : Promise.resolve({ rows: [{ cur_rev: '0', prev_rev: '0', cur_inv_cnt: 0 }] }),
    canReadFinance
      ? tx.query<{ total_ar: string; overdue_ar: string; overdue_cnt: number }>(
          `SELECT
             COALESCE(SUM(balance_due), 0)::text AS total_ar,
             COALESCE(SUM(CASE WHEN due_date < CURRENT_DATE THEN balance_due ELSE 0 END), 0)::text AS overdue_ar,
             COUNT(*) FILTER (WHERE due_date < CURRENT_DATE)::int AS overdue_cnt
           FROM invoices
           WHERE company_id = $1 AND balance_due > 0 AND status NOT IN ('voided', 'paid', 'draft')`,
          [companyId]
        ).catch(() => ({ rows: [{ total_ar: '0', overdue_ar: '0', overdue_cnt: 0 }] }))
      : Promise.resolve({ rows: [{ total_ar: '0', overdue_ar: '0', overdue_cnt: 0 }] }),
    tx.query<{ total_value: string; item_count: number; raw_value: string }>(
      `SELECT
         COALESCE(SUM(GREATEST(0, on_hand) * COALESCE(NULLIF(avg_cost, 0), unit_cost, 0)), 0)::text AS total_value,
         COALESCE(SUM(CASE WHEN item_type = 'raw_material' THEN GREATEST(0, on_hand) * COALESCE(NULLIF(avg_cost, 0), unit_cost, 0) ELSE 0 END), 0)::text AS raw_value,
         COUNT(*)::int AS item_count
       FROM inventory_items
       WHERE company_id = $1 AND is_active = TRUE AND item_type NOT IN ('service', 'printing_service')`,
      [companyId]
    ).catch(() => ({ rows: [{ total_value: '0', item_count: 0, raw_value: '0' }] })),
    tx.query<{ active_jobs: number; queued_jobs: number; in_progress_jobs: number }>(
      `SELECT
         COUNT(*) FILTER (WHERE status NOT IN ('completed', 'delivered', 'cancelled'))::int AS active_jobs,
         COUNT(*) FILTER (WHERE status = 'queued')::int AS queued_jobs,
         COUNT(*) FILTER (WHERE status IN ('in_production', 'finishing', 'qc_pending'))::int AS in_progress_jobs
       FROM printing_jobs
       WHERE company_id = $1`,
      [companyId]
    ).catch(() => ({ rows: [{ active_jobs: 0, queued_jobs: 0, in_progress_jobs: 0 }] })),
    tx.query<any>(
      `SELECT finding_category,
              COUNT(*) FILTER (WHERE status IN ('open', 'acknowledged', 'investigating'))::int AS active_count,
              COUNT(*) FILTER (WHERE status IN ('open', 'acknowledged', 'investigating') AND severity = 'critical')::int AS critical_count,
              COUNT(*) FILTER (WHERE status IN ('open', 'acknowledged', 'investigating') AND priority = 'p2_high')::int AS high_count
         FROM ai_anomaly_alerts
        WHERE company_id = $1
        GROUP BY finding_category`,
      [companyId]
    ),
    tx.query<any>(
      `SELECT id, action_type, description, business_hub, authority_level, status, created_at
         FROM ai_proposed_actions
        WHERE company_id = $1 AND status = 'pending'
        ORDER BY created_at DESC LIMIT 8`,
      [companyId]
    ),
    canReadFinance && canReadBanking ? getCashFlowOutlook(tx, companyId, 90).catch(() => null) : Promise.resolve(null),
    getInventoryForecast(tx, companyId, cfg.shortageHorizonDays).catch(() => null),
    getProductionIntelligence(tx, companyId).catch(() => null),
    getSupplierIntelligence(tx, companyId).catch(() => null),
    tx.query<any>(
      `SELECT id, action_type, description, status, executed_at, last_error, updated_at
         FROM ai_proposed_actions
        WHERE company_id = $1 AND status IN ('executed', 'failed')
        ORDER BY updated_at DESC LIMIT 6`,
      [companyId]
    ),
    tx.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM ai_anomaly_alerts
        WHERE company_id = $1 AND anomaly_type = 'declining_customer_activity' AND status IN ('open', 'acknowledged', 'investigating')`,
      [companyId]
    ).catch(() => ({ rows: [{ cnt: 0 }] })),
  ]);

  const byHub: Record<string, { active: number; critical: number; high: number }> = {};
  let totalCritical = 0;
  let totalActive = 0;
  for (const r of findingsAggRes.rows) {
    const active = Number(r.active_count ?? 0);
    const crit = Number(r.critical_count ?? 0);
    const high = Number(r.high_count ?? 0);
    byHub[r.finding_category || 'system'] = { active, critical: crit, high };
    totalActive += active;
    totalCritical += crit;
  }

  const curRev = toNum(revRes.rows[0]?.cur_rev);
  const prevRev = toNum(revRes.rows[0]?.prev_rev);
  const revTrendPct = prevRev > 0 ? round2(((curRev - prevRev) / prevRev) * 100) : null;

  const jpTotals = prodIntel?.costVariance?.totals || {};
  const realizedProfit = canReadCosts && canReadFinance && jpTotals.realizedProfit != null
    ? round2(toNum(jpTotals.realizedProfit))
    : null;
  const realizedMarginPct = canReadCosts && canReadFinance && jpTotals.realizedMarginPct != null
    ? round2(toNum(jpTotals.realizedMarginPct))
    : null;

  return {
    asOfDate: new Date().toISOString().slice(0, 10),
    reportingPeriod: {
      currentMonthStart: curMonthStart,
      previousMonthStart: prevMonthStart,
      previousMonthEnd: prevMonthEnd,
    },
    accessScope: {
      financialsVisible: canReadFinance,
      bankingVisible: canReadFinance && canReadBanking,
      costsAndMarginsVisible: canReadCosts && canReadFinance,
    },
    monitoring: {
      enabled: cfg.enabled,
      frequency: cfg.monitoringFrequency,
      defaultAuthorityMode: cfg.defaultAuthorityMode,
      lastRunAt: cfg.lastRunAt,
      lastRunStatus: cfg.lastRunStatus,
      lastRunDurationMs: cfg.lastRunDurationMs,
      lastRunSummary: cfg.lastRunSummary,
    },
    businessPerformance: {
      revenue: canReadFinance
        ? {
            currentMonth: round2(curRev),
            previousMonth: round2(prevRev),
            trendPct: revTrendPct,
            invoiceCount: Number(revRes.rows[0]?.cur_inv_cnt ?? 0),
          }
        : null,
      grossProfit: {
        available: realizedProfit !== null,
        status: !canReadCosts || !canReadFinance ? 'restricted' : realizedProfit !== null ? 'authoritative_job_realized' : 'unavailable',
        realizedProfit,
        realizedMarginPct,
        note: 'Derived strictly from operationalReports.getPrintingJobProfitability (invoiced revenue vs recorded job costs). Overhead not allocated.',
      },
      receivables: canReadFinance
        ? {
            totalBalance: round2(toNum(arRes.rows[0]?.total_ar)),
            overdueBalance: round2(toNum(arRes.rows[0]?.overdue_ar)),
            overdueInvoiceCount: Number(arRes.rows[0]?.overdue_cnt ?? 0),
          }
        : null,
      cashAndBank: canReadFinance && canReadBanking && cashOutlook
        ? {
            postedBalance: toNum(cashOutlook.postedBalances.totalCashAndBank),
            accountCount: cashOutlook.postedBalances.bankAccounts.length,
            isPostedActual: true,
          }
        : null,
      inventoryValue: canReadCosts
        ? {
            totalValue: round2(toNum(invValRes.rows[0]?.total_value)),
            rawMaterialValue: round2(toNum(invValRes.rows[0]?.raw_value)),
            activeItemCount: Number(invValRes.rows[0]?.item_count ?? 0),
          }
        : null,
      productionWorkload: {
        activeJobs: Number(prodWorkRes.rows[0]?.active_jobs ?? 0),
        queuedJobs: Number(prodWorkRes.rows[0]?.queued_jobs ?? 0),
        inProgressJobs: Number(prodWorkRes.rows[0]?.in_progress_jobs ?? 0),
        costOverrunJobs: prodIntel?.costVariance?.overrunCount ?? 0,
      },
    },
    operationalHealth: {
      totalActiveFindings: totalActive,
      criticalFindings: totalCritical,
      findingsByHub: byHub,
      productionDeadlineRisks: prodIntel?.deadlineRisks?.lateCount ?? 0,
      inventoryShortages: invForecast?.shortageCount ?? 0,
      procurementDelays: supIntel?.commitments?.overduePoCount ?? 0,
      unresolvedFinancialExceptions: byHub.finance?.active ?? 0,
      outstandingApprovals: pendingActionsRes.rows.length,
    },
    predictiveIntelligence: {
      cashFlowOutlook: cashOutlook
        ? {
            postedOpeningCash: toNum(cashOutlook.postedBalances.totalCashAndBank),
            projectedEndingCash90d: toNum(cashOutlook.forecasts.projectedEndingCash),
            lowestProjectedCash: toNum(cashOutlook.forecasts.lowestProjectedCash),
            lowestProjectedDate: cashOutlook.forecasts.lowestProjectedDate,
            cashShortfallRisk: cashOutlook.forecasts.cashShortfallRisk,
            isForecast: true,
            assumptions: cashOutlook.assumptions,
          }
        : null,
      materialShortages: invForecast
        ? {
            horizonDays: invForecast.horizonDays,
            shortageCount: invForecast.shortageCount,
            criticalCount: invForecast.criticalCount,
            estimatedReplenishmentCost: invForecast.totalEstimatedReplenishmentCost,
            topItems: invForecast.items.filter((i) => i.riskLevel !== 'ok').slice(0, 6),
          }
        : null,
      productionRisks: prodIntel
        ? {
            lateCount: prodIntel.deadlineRisks.lateCount,
            atRiskCount: prodIntel.deadlineRisks.atRiskCount,
            bottleneckMachines: prodIntel.capacitySummary.bottlenecks.length,
            topLateJobs: prodIntel.deadlineRisks.lateJobs.slice(0, 5),
          }
        : null,
      customerDemandSignals: {
        decliningAlertActive: Number(decliningCountRes.rows[0]?.cnt ?? 0) > 0,
      },
    },
    managementActions: {
      awaitingApproval: pendingActionsRes.rows.map((r: any) => ({
        id: Number(r.id),
        actionType: r.action_type,
        description: r.description,
        businessHub: r.business_hub || 'system',
        authorityLevel: r.authority_level || 'prepare',
        status: r.status,
        createdAt: r.created_at,
      })),
      recentlyCompletedOrFailed: recentExecutedRes.rows.map((r: any) => ({
        id: Number(r.id),
        actionType: r.action_type,
        description: r.description,
        status: r.status,
        executedAt: r.executed_at || null,
        lastError: r.last_error || null,
        updatedAt: r.updated_at,
      })),
    },
    definitions: [
      { metric: 'Posted Cash & Bank', source: 'accounts (Bank)', nature: 'Posted Actual' },
      { metric: '90-Day Cash Outlook', source: 'biForecastingService.getCashFlowForecast', nature: 'Weighted Forecast (not accounting balance)' },
      { metric: 'Invoiced Revenue', source: 'invoices (excl. voided)', nature: 'Posted Actual' },
      { metric: 'Realized Job Profit', source: 'operationalReports.getPrintingJobProfitability', nature: 'Authoritative Job Margin (excludes unallocated overhead)' },
      { metric: 'Inventory Valuation', source: 'inventory_items (on_hand × avg_cost/unit_cost)', nature: 'Authoritative Cost Basis' },
      { metric: 'Production Deadline Risk', source: 'productionPlanningService.getProductionPlanningOverview', nature: 'Finite-Capacity Projection' },
    ],
  };
}

// ─── 8. Forecast Backtesting & Accuracy Evaluation (Phase 5) ─────────────────

export interface BacktestDomainResult {
  domain: 'cash_flow' | 'inventory_consumption' | 'production_deadlines' | 'customer_retention';
  label: string;
  status: 'evaluated' | 'insufficient_data';
  horizonDays: number;
  sampleSize: number;
  dataQuality: 'good' | 'limited' | 'missing';
  modelAccuracy: {
    mae: number | null;
    mapePct: number | null;
    bias: number | null;
    hitRatePct: number | null;
    unit: string;
  };
  summary: string;
  limitations: string[];
  evidenceSource?: string;
  legacyUnstampedCompletedJobs?: number;
  reopenedJobsCount?: number;
}

export interface ForecastBacktestReport {
  asOfDate: string;
  generatedAt: string;
  overallStatus: 'evaluated' | 'partial' | 'insufficient_data';
  note: string;
  domains: BacktestDomainResult[];
}

/**
 * Evaluates historical forecast & schedule accuracy strictly from persisted ERP
 * history. Never fabricates accuracy percentages when historical observations
 * or prediction snapshots are missing.
 */
export async function getForecastBacktest(
  tx: Transaction,
  companyId: number
): Promise<ForecastBacktestReport> {
  const generatedAt = new Date().toISOString();
  const asOfDate = generatedAt.slice(0, 10);

  const [cashHistRes, invHistRes, prodHistRes, custSnapRes] = await Promise.all([
    // Cash-flow collection vs invoice due totals over the last 90 days (settled vs due)
    tx.query<{
      invoice_count: number;
      total_invoiced: string;
      total_paid_on_time: string;
      total_paid: string;
      mae_days: string | null;
    }>(
      `WITH settled AS (
         SELECT i.id,
                i.total,
                i.due_date,
                MIN(p.payment_date) AS first_paid_date,
                COALESCE(SUM(pa.amount), 0) AS paid_amount
           FROM invoices i
           LEFT JOIN payment_allocations pa ON pa.company_id = i.company_id AND pa.invoice_id = i.id
           LEFT JOIN payments p ON p.company_id = pa.company_id AND p.id = pa.payment_id AND COALESCE(p.is_voided, FALSE) = FALSE
          WHERE i.company_id = $1
            AND i.status NOT IN ('voided', 'draft')
            AND i.due_date IS NOT NULL
            AND i.due_date BETWEEN CURRENT_DATE - INTERVAL '90 days' AND CURRENT_DATE
          GROUP BY i.id, i.total, i.due_date
       )
       SELECT COUNT(*)::int AS invoice_count,
              COALESCE(SUM(total), 0)::text AS total_invoiced,
              COALESCE(SUM(CASE WHEN first_paid_date IS NOT NULL AND first_paid_date <= due_date THEN paid_amount ELSE 0 END), 0)::text AS total_paid_on_time,
              COALESCE(SUM(paid_amount), 0)::text AS total_paid,
              AVG(CASE WHEN first_paid_date IS NOT NULL THEN ABS((first_paid_date - due_date))::numeric ELSE NULL END)::text AS mae_days
         FROM settled`,
      [companyId]
    ).then((r) => r),
    // Inventory consumption variance: prior 30d run-rate vs recent 30d actual consumption
    tx.query<{
      item_id: number;
      prior_30d: string;
      recent_30d: string;
    }>(
      `SELECT item_id,
              COALESCE(SUM(CASE WHEN movement_at >= NOW() - INTERVAL '60 days' AND movement_at < NOW() - INTERVAL '30 days'
                                THEN ABS(quantity_delta) ELSE 0 END), 0)::text AS prior_30d,
              COALESCE(SUM(CASE WHEN movement_at >= NOW() - INTERVAL '30 days'
                                THEN ABS(quantity_delta) ELSE 0 END), 0)::text AS recent_30d
         FROM inventory_movements
        WHERE company_id = $1
          AND movement_type IN ('production_consume', 'sale')
          AND movement_at >= NOW() - INTERVAL '60 days'
        GROUP BY item_id
       HAVING SUM(CASE WHEN movement_at >= NOW() - INTERVAL '60 days' AND movement_at < NOW() - INTERVAL '30 days'
                       THEN ABS(quantity_delta) ELSE 0 END) > 0`,
      [companyId]
    ),
    // Production deadline accuracy: ONLY authoritative completed_at timestamps
    // recorded by migration 0168 completion triggers/events (never updated_at proxy).
    tx.query<{
      job_count: number;
      on_time_count: number;
      mae_days: string | null;
      bias_days: string | null;
      legacy_unstamped_count: number;
      reopened_jobs_count: number;
    }>(
      `WITH job_evidence AS (
         SELECT pj.id,
                pj.due_date,
                pj.reopened_count,
                COALESCE(
                  pj.completed_at,
                  (
                    SELECT MIN(ev.event_at)
                      FROM printing_job_completion_events ev
                     WHERE ev.company_id = pj.company_id
                       AND ev.printing_job_id = pj.id
                       AND ev.event_type IN ('completed', 'delivered')
                  )
                ) AS auth_completed_at
           FROM printing_jobs pj
          WHERE pj.company_id = $1
            AND pj.status IN ('completed', 'delivered')
            AND pj.due_date IS NOT NULL
       )
       SELECT COUNT(*) FILTER (WHERE auth_completed_at IS NOT NULL AND auth_completed_at >= NOW() - INTERVAL '180 days')::int AS job_count,
              COUNT(*) FILTER (WHERE auth_completed_at IS NOT NULL AND auth_completed_at >= NOW() - INTERVAL '180 days' AND auth_completed_at::date <= due_date)::int AS on_time_count,
              AVG(ABS((auth_completed_at::date - due_date))::numeric) FILTER (WHERE auth_completed_at IS NOT NULL AND auth_completed_at >= NOW() - INTERVAL '180 days')::text AS mae_days,
              AVG((auth_completed_at::date - due_date)::numeric) FILTER (WHERE auth_completed_at IS NOT NULL AND auth_completed_at >= NOW() - INTERVAL '180 days')::text AS bias_days,
              COUNT(*) FILTER (WHERE auth_completed_at IS NULL)::int AS legacy_unstamped_count,
              COUNT(*) FILTER (WHERE reopened_count > 0)::int AS reopened_jobs_count
         FROM job_evidence`,
      [companyId]
    ),
    // Customer intelligence snapshots vs subsequent orders (30d follow-up window)
    tx.query<{
      snap_count: number;
      at_risk_snaps: number;
      at_risk_no_order: number;
      healthy_snaps: number;
      healthy_ordered: number;
    }>(
      `WITH aged AS (
         SELECT s.customer_id,
                s.health_band,
                s.calculated_at,
                EXISTS (
                  SELECT 1 FROM invoices i
                   WHERE i.company_id = s.company_id
                     AND i.customer_id = s.customer_id
                     AND i.status NOT IN ('voided', 'draft')
                     AND i.invoice_date > s.calculated_at::date
                     AND i.invoice_date <= (s.calculated_at::date + INTERVAL '30 days')::date
                ) AS ordered_after
           FROM customer_intelligence_snapshots s
          WHERE s.company_id = $1
            AND s.calculated_at <= NOW() - INTERVAL '30 days'
            AND s.health_band IN ('healthy', 'watch', 'at_risk', 'critical')
       )
       SELECT COUNT(*)::int AS snap_count,
              COUNT(*) FILTER (WHERE health_band IN ('at_risk', 'critical'))::int AS at_risk_snaps,
              COUNT(*) FILTER (WHERE health_band IN ('at_risk', 'critical') AND NOT ordered_after)::int AS at_risk_no_order,
              COUNT(*) FILTER (WHERE health_band = 'healthy')::int AS healthy_snaps,
              COUNT(*) FILTER (WHERE health_band = 'healthy' AND ordered_after)::int AS healthy_ordered
         FROM aged`,
      [companyId]
    ),
  ]);

  const domains: BacktestDomainResult[] = [];

  // 1. Cash-flow timing accuracy
  const ch = cashHistRes.rows[0] || { invoice_count: 0, total_invoiced: '0', total_paid_on_time: '0', total_paid: '0', mae_days: null };
  const invCount = Number(ch.invoice_count ?? 0);
  const totalInvoiced = toNum(ch.total_invoiced);
  const totalPaid = toNum(ch.total_paid);
  const paidOnTime = toNum(ch.total_paid_on_time);
  if (invCount >= 3 && totalInvoiced > 0) {
    const onTimeRate = round2((paidOnTime / totalInvoiced) * 100);
    const collectionBias = round2(totalPaid - totalInvoiced);
    domains.push({
      domain: 'cash_flow',
      label: 'Receivables Collection Timing vs Due Dates',
      status: 'evaluated',
      horizonDays: 90,
      sampleSize: invCount,
      dataQuality: invCount >= 15 ? 'good' : 'limited',
      modelAccuracy: {
        mae: ch.mae_days !== null ? round2(toNum(ch.mae_days)) : null,
        mapePct: null,
        bias: collectionBias,
        hitRatePct: onTimeRate,
        unit: 'days_from_due_date',
      },
      summary: `${invCount} due invoice(s) evaluated over 90 days; ${onTimeRate}% of invoiced value collected by due date.`,
      limitations: [
        'Measures actual collection timing against invoice due dates; dedicated historical cash-balance forecast snapshots are not stored separately.',
      ],
    });
  } else {
    domains.push({
      domain: 'cash_flow',
      label: 'Receivables Collection Timing vs Due Dates',
      status: 'insufficient_data',
      horizonDays: 90,
      sampleSize: invCount,
      dataQuality: invCount > 0 ? 'limited' : 'missing',
      modelAccuracy: { mae: null, mapePct: null, bias: null, hitRatePct: null, unit: 'days_from_due_date' },
      summary: `Insufficient settled invoices (${invCount}) with due dates in the last 90 days to evaluate collection timing accuracy.`,
      limitations: ['At least 3 due invoices inside the 90-day lookback window are required.'],
    });
  }

  // 2. Inventory consumption run-rate error (prior 30d vs recent 30d)
  const invRows = invHistRes.rows;
  if (invRows.length >= 3) {
    let absErrSum = 0;
    let pctErrSum = 0;
    let errSum = 0;
    for (const r of invRows) {
      const forecast = toNum(r.prior_30d);
      const actual = toNum(r.recent_30d);
      const err = actual - forecast;
      errSum += err;
      absErrSum += Math.abs(err);
      pctErrSum += Math.abs(err) / Math.max(forecast, 1e-6);
    }
    const n = invRows.length;
    domains.push({
      domain: 'inventory_consumption',
      label: '30-Day Consumption Run-Rate Forecast',
      status: 'evaluated',
      horizonDays: 30,
      sampleSize: n,
      dataQuality: n >= 10 ? 'good' : 'limited',
      modelAccuracy: {
        mae: round2(absErrSum / n),
        mapePct: round2((pctErrSum / n) * 100),
        bias: round2(errSum / n),
        hitRatePct: null,
        unit: 'stock_units',
      },
      summary: `Backtested prior 30-day consumption rate against actual recent 30-day usage across ${n} active stocked item(s).`,
      limitations: [
        'Uses naive 30-day trailing run rate; zero-movement baseline items are excluded from MAPE denominator.',
      ],
    });
  } else {
    domains.push({
      domain: 'inventory_consumption',
      label: '30-Day Consumption Run-Rate Forecast',
      status: 'insufficient_data',
      horizonDays: 30,
      sampleSize: invRows.length,
      dataQuality: invRows.length > 0 ? 'limited' : 'missing',
      modelAccuracy: { mae: null, mapePct: null, bias: null, hitRatePct: null, unit: 'stock_units' },
      summary: `Insufficient 60-day consumption history (${invRows.length} stocked items with prior-period usage) to compute run-rate error.`,
      limitations: ['At least 3 items with recorded production/sale consumption in days 31–60 are required.'],
    });
  }

  // 3. Production deadline accuracy (authoritative completion events only — never updated_at)
  const ph = prodHistRes.rows[0] || {
    job_count: 0,
    on_time_count: 0,
    mae_days: null,
    bias_days: null,
    legacy_unstamped_count: 0,
    reopened_jobs_count: 0,
  };
  const jobCount = Number(ph.job_count ?? 0);
  const legacyUnstamped = Number(ph.legacy_unstamped_count ?? 0);
  const reopenedJobsCount = Number(ph.reopened_jobs_count ?? 0);
  const prodLimitations: string[] = [
    'Positive bias indicates jobs finished later than due date on average.',
    'Evaluates authoritative printing_jobs.completed_at and append-only printing_job_completion_events only; updated_at is never used as a proxy.',
  ];
  if (legacyUnstamped > 0) {
    prodLimitations.push(
      `${legacyUnstamped} legacy completed/delivered job(s) lack an authoritative completion timestamp and are excluded rather than inferred from updated_at.`
    );
  }
  if (reopenedJobsCount > 0) {
    prodLimitations.push(
      `${reopenedJobsCount} completed job(s) have been reopened at least once (audit trail retained in printing_job_completion_events).`
    );
  }
  if (jobCount >= 3) {
    const hitRate = round2((Number(ph.on_time_count ?? 0) / jobCount) * 100);
    domains.push({
      domain: 'production_deadlines',
      label: 'Production Promised vs Actual Completion',
      status: 'evaluated',
      horizonDays: 180,
      sampleSize: jobCount,
      dataQuality: jobCount >= 10 && legacyUnstamped === 0 ? 'good' : 'limited',
      modelAccuracy: {
        mae: ph.mae_days !== null ? round2(toNum(ph.mae_days)) : null,
        mapePct: null,
        bias: ph.bias_days !== null ? round2(toNum(ph.bias_days)) : null,
        hitRatePct: hitRate,
        unit: 'days_variance',
      },
      evidenceSource: 'printing_jobs.completed_at / printing_job_completion_events',
      legacyUnstampedCompletedJobs: legacyUnstamped,
      reopenedJobsCount,
      summary: `${jobCount} completed job(s) with authoritative completion timestamps evaluated over 180 days; ${hitRate}% finished on or before due date.`,
      limitations: prodLimitations,
    });
  } else {
    domains.push({
      domain: 'production_deadlines',
      label: 'Production Promised vs Actual Completion',
      status: 'insufficient_data',
      horizonDays: 180,
      sampleSize: jobCount,
      dataQuality: jobCount > 0 ? 'limited' : 'missing',
      modelAccuracy: { mae: null, mapePct: null, bias: null, hitRatePct: null, unit: 'days_variance' },
      evidenceSource: 'printing_jobs.completed_at / printing_job_completion_events',
      legacyUnstampedCompletedJobs: legacyUnstamped,
      reopenedJobsCount,
      summary: `Insufficient completed jobs (${jobCount}) with authoritative completion timestamps and due dates inside 180 days${legacyUnstamped > 0 ? ` (${legacyUnstamped} legacy unstamped excluded)` : ''}.`,
      limitations: [
        'At least 3 completed/delivered jobs with due_date and authoritative completed_at / completion events are required.',
        ...prodLimitations,
      ],
    });
  }

  // 4. Customer retention snapshot directional accuracy
  const cs = custSnapRes.rows[0] || { snap_count: 0, at_risk_snaps: 0, at_risk_no_order: 0, healthy_snaps: 0, healthy_ordered: 0 };
  const snapCount = Number(cs.snap_count ?? 0);
  const evalPairs = Number(cs.at_risk_snaps ?? 0) + Number(cs.healthy_snaps ?? 0);
  if (evalPairs >= 5) {
    const hits = Number(cs.at_risk_no_order ?? 0) + Number(cs.healthy_ordered ?? 0);
    const hitRate = round2((hits / evalPairs) * 100);
    domains.push({
      domain: 'customer_retention',
      label: 'Customer Health Band vs 30-Day Order Outcome',
      status: 'evaluated',
      horizonDays: 30,
      sampleSize: evalPairs,
      dataQuality: evalPairs >= 20 ? 'good' : 'limited',
      modelAccuracy: {
        mae: null,
        mapePct: null,
        bias: null,
        hitRatePct: hitRate,
        unit: 'directional_hit_rate_pct',
      },
      summary: `${evalPairs} aged health snapshot(s) compared against subsequent 30-day invoicing (${hitRate}% directional alignment).`,
      limitations: ['Only evaluates snapshots older than 30 days in healthy, at_risk, or critical bands.'],
    });
  } else {
    domains.push({
      domain: 'customer_retention',
      label: 'Customer Health Band vs 30-Day Order Outcome',
      status: 'insufficient_data',
      horizonDays: 30,
      sampleSize: snapCount,
      dataQuality: snapCount > 0 ? 'limited' : 'missing',
      modelAccuracy: { mae: null, mapePct: null, bias: null, hitRatePct: null, unit: 'directional_hit_rate_pct' },
      summary: `Insufficient aged customer intelligence snapshots (${evalPairs} evaluable, ${snapCount} total >= 30d old) to backtest retention health bands.`,
      limitations: ['Historical accuracy requires at least 5 healthy/at-risk/critical snapshots aged 30+ days.'],
    });
  }

  const evaluatedCount = domains.filter((d) => d.status === 'evaluated').length;
  return {
    asOfDate,
    generatedAt,
    overallStatus: evaluatedCount === domains.length ? 'evaluated' : evaluatedCount > 0 ? 'partial' : 'insufficient_data',
    note: 'Read-only retrospective evaluation grounded solely in persisted ERP history. Domains lacking minimum historical observations report insufficient_data rather than fabricated accuracy.',
    domains,
  };
}

// ─── 9. Admin-Only Operations Health Observability (Phase 5) ─────────────────

export interface OperationsHealthReport {
  checkedAt: string;
  database: {
    driver: 'postgres' | 'pglite';
    reachable: boolean;
    latencyMs: number;
  };
  monitoring: {
    enabled: boolean;
    frequency: string;
    defaultAuthorityMode: string;
    lastRunAt: string | null;
    lastRunStatus: string | null;
    lastRunDurationMs: number | null;
    hasLastError: boolean;
    lastRunErrorSummary: string | null;
  };
  workflows: {
    awaitingApproval: number;
    executing: number;
    staleExecutingOver1h: number;
    failedLast7d: number;
    completedLast7d: number;
  };
  proposedActions: {
    pending: number;
    approvedReady: number;
    failed: number;
    executedLast7d: number;
  };
  automations: {
    totalEnabled: number;
    paused: number;
    failedLast7d: number;
  };
  ai: {
    configured: boolean;
    enabled: boolean;
    provider: string | null;
    modelName: string | null;
    hasApiKey: boolean;
    hasFallbackProvider: boolean;
    envGeminiKeyPresent: boolean;
    envOpenAiKeyPresent: boolean;
    currentPeriod: string;
    monthlyTokenLimit: number;
    settledTokens: number;
    reservedTokens: number;
    monthlyCostLimit: number;
    estimatedCost: number;
    budgetUtilizationPct: number | null;
  };
  communications: {
    queued: number;
    failed: number;
    sentLast7d: number;
    smtpConfigured: boolean;
    twilioConfigured: boolean;
    suppressedRecipients: number;
  };
  warnings: string[];
}

/**
 * Returns an admin-only operational health snapshot containing zero secrets,
 * API keys, credentials, or personal customer data.
 */
export async function getOperationsHealth(
  tx: Transaction,
  companyId: number,
  opts: { dbDriver?: 'postgres' | 'pglite' } = {}
): Promise<OperationsHealthReport> {
  const checkedAt = new Date().toISOString();
  const period = checkedAt.slice(0, 7);
  const t0 = Date.now();
  await tx.query('SELECT 1');
  const latencyMs = Date.now() - t0;

  const dbDriver: 'postgres' | 'pglite' = opts.dbDriver || (process.env.DATABASE_URL ? 'postgres' : 'pglite');

  const [cfg, wfRes, actRes, autoRes, aiCfgRes, budgetRes, usageRes, commsRes, suppRes] = await Promise.all([
    getMonitoringConfig(tx, companyId),
    tx.query<{
      awaiting: number;
      executing: number;
      stale: number;
      failed_7d: number;
      completed_7d: number;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'awaiting_approval')::int AS awaiting,
         COUNT(*) FILTER (WHERE status = 'executing')::int AS executing,
         COUNT(*) FILTER (WHERE status = 'executing' AND updated_at < NOW() - INTERVAL '1 hour')::int AS stale,
         COUNT(*) FILTER (WHERE status = 'failed' AND updated_at >= NOW() - INTERVAL '7 days')::int AS failed_7d,
         COUNT(*) FILTER (WHERE status = 'completed' AND updated_at >= NOW() - INTERVAL '7 days')::int AS completed_7d
       FROM ai_workflow_runs
       WHERE company_id = $1`,
      [companyId]
    ),
    tx.query<{ pending: number; approved: number; failed: number; executed_7d: number }>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
         COUNT(*) FILTER (WHERE status = 'approved')::int AS approved,
         COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
         COUNT(*) FILTER (WHERE status = 'executed' AND executed_at >= NOW() - INTERVAL '7 days')::int AS executed_7d
       FROM ai_proposed_actions
       WHERE company_id = $1`,
      [companyId]
    ),
    tx.query<{ enabled_cnt: number; paused_cnt: number; failed_7d: number }>(
      `SELECT
         COUNT(*) FILTER (WHERE enabled = TRUE AND paused_at IS NULL)::int AS enabled_cnt,
         COUNT(*) FILTER (WHERE paused_at IS NOT NULL)::int AS paused_cnt,
         (SELECT COUNT(*)::int FROM ai_automation_runs r
           WHERE r.company_id = $1 AND r.status = 'failed' AND r.started_at >= NOW() - INTERVAL '7 days') AS failed_7d
       FROM ai_automations
       WHERE company_id = $1`,
      [companyId]
    ),
    tx.query<{
      provider: string | null;
      model_name: string | null;
      enabled: boolean;
      has_key: boolean;
      has_fallback: boolean;
    }>(
      `SELECT provider,
              model_name,
              COALESCE(enabled, FALSE) AS enabled,
              (COALESCE(api_key_encrypted, '') <> '') AS has_key,
              (COALESCE(fallback_provider, '') <> '' AND COALESCE(fallback_api_key_encrypted, '') <> '') AS has_fallback
         FROM ai_config
        WHERE company_id = $1
        ORDER BY id DESC LIMIT 1`,
      [companyId]
    ),
    tx.query<{ monthly_token_limit: string; monthly_cost_limit: string; cost_per_1k_tokens: string }>(
      `SELECT monthly_token_limit::text, monthly_cost_limit::text, cost_per_1k_tokens::text
         FROM ai_budgets WHERE company_id = $1 LIMIT 1`,
      [companyId]
    ),
    tx.query<{ reserved_tokens: string; settled_tokens: string }>(
      `SELECT reserved_tokens::text, settled_tokens::text
         FROM ai_budget_usage WHERE company_id = $1 AND period = $2 LIMIT 1`,
      [companyId, period]
    ),
    tx.query<{ queued: number; failed: number; sent_7d: number }>(
      `SELECT
         COUNT(*) FILTER (WHERE status IN ('queued', 'pending', 'sending'))::int AS queued,
         COUNT(*) FILTER (WHERE status IN ('failed', 'undelivered'))::int AS failed,
         COUNT(*) FILTER (WHERE status IN ('sent', 'delivered', 'read') AND COALESCE(sent_at, updated_at) >= NOW() - INTERVAL '7 days')::int AS sent_7d
       FROM communications_messages
       WHERE company_id = $1`,
      [companyId]
    ),
    tx.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM communication_suppressions WHERE company_id = $1`,
      [companyId]
    ),
  ]);

  const wf = wfRes.rows[0] || { awaiting: 0, executing: 0, stale: 0, failed_7d: 0, completed_7d: 0 };
  const act = actRes.rows[0] || { pending: 0, approved: 0, failed: 0, executed_7d: 0 };
  const auto = autoRes.rows[0] || { enabled_cnt: 0, paused_cnt: 0, failed_7d: 0 };
  const aiRow = aiCfgRes.rows[0];
  const bRow = budgetRes.rows[0];
  const uRow = usageRes.rows[0];
  const comms = commsRes.rows[0] || { queued: 0, failed: 0, sent_7d: 0 };

  const monthlyTokenLimit = bRow ? Number(bRow.monthly_token_limit) : 1_000_000;
  const monthlyCostLimit = bRow ? toNum(bRow.monthly_cost_limit) : 0;
  const costPer1k = bRow ? toNum(bRow.cost_per_1k_tokens) : 0;
  const settledTokens = uRow ? Number(uRow.settled_tokens) : 0;
  const reservedTokens = uRow ? Number(uRow.reserved_tokens) : 0;
  const estimatedCost = costPer1k > 0 ? Math.round((((settledTokens + reservedTokens) / 1000) * costPer1k) * 10000) / 10000 : 0;
  const budgetUtilizationPct =
    monthlyTokenLimit > 0 ? round2(((settledTokens + reservedTokens) / monthlyTokenLimit) * 100) : null;

  const smtpConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM);
  const twilioConfigured = Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN);

  const warnings: string[] = [];
  if (dbDriver === 'pglite') {
    warnings.push('Running on embedded PGlite database; set DATABASE_URL for multi-instance PostgreSQL production deployments.');
  }
  if (!cfg.enabled) {
    warnings.push('Enterprise monitoring kill switch is disabled.');
  }
  if (cfg.lastRunError) {
    warnings.push('Last enterprise monitoring sweep recorded an error.');
  }
  if (Number(wf.stale) > 0) {
    warnings.push(`${wf.stale} AI workflow run(s) have remained in executing state for over 1 hour.`);
  }
  if (Number(act.failed) > 0) {
    warnings.push(`${act.failed} proposed AI action(s) are in failed state and require review.`);
  }
  if (budgetUtilizationPct !== null && budgetUtilizationPct >= 85) {
    warnings.push(`AI monthly token budget utilization is high (${budgetUtilizationPct}%).`);
  }
  if (!smtpConfigured) {
    warnings.push('SMTP outbound email environment variables are not configured.');
  }
  if (!twilioConfigured) {
    warnings.push('Twilio SMS/WhatsApp environment variables are not configured.');
  }

  return {
    checkedAt,
    database: {
      driver: dbDriver,
      reachable: true,
      latencyMs,
    },
    monitoring: {
      enabled: cfg.enabled,
      frequency: cfg.monitoringFrequency,
      defaultAuthorityMode: cfg.defaultAuthorityMode,
      lastRunAt: cfg.lastRunAt,
      lastRunStatus: cfg.lastRunStatus,
      lastRunDurationMs: cfg.lastRunDurationMs,
      hasLastError: Boolean(cfg.lastRunError),
      lastRunErrorSummary: cfg.lastRunError ? String(cfg.lastRunError).slice(0, 200) : null,
    },
    workflows: {
      awaitingApproval: Number(wf.awaiting ?? 0),
      executing: Number(wf.executing ?? 0),
      staleExecutingOver1h: Number(wf.stale ?? 0),
      failedLast7d: Number(wf.failed_7d ?? 0),
      completedLast7d: Number(wf.completed_7d ?? 0),
    },
    proposedActions: {
      pending: Number(act.pending ?? 0),
      approvedReady: Number(act.approved ?? 0),
      failed: Number(act.failed ?? 0),
      executedLast7d: Number(act.executed_7d ?? 0),
    },
    automations: {
      totalEnabled: Number(auto.enabled_cnt ?? 0),
      paused: Number(auto.paused_cnt ?? 0),
      failedLast7d: Number(auto.failed_7d ?? 0),
    },
    ai: {
      configured: Boolean(aiRow),
      enabled: Boolean(aiRow?.enabled),
      provider: aiRow?.provider ?? null,
      modelName: aiRow?.model_name ?? null,
      hasApiKey: Boolean(aiRow?.has_key),
      hasFallbackProvider: Boolean(aiRow?.has_fallback),
      envGeminiKeyPresent: Boolean(process.env.GEMINI_API_KEY),
      envOpenAiKeyPresent: Boolean(process.env.OPENAI_API_KEY),
      currentPeriod: period,
      monthlyTokenLimit,
      settledTokens,
      reservedTokens,
      monthlyCostLimit,
      estimatedCost,
      budgetUtilizationPct,
    },
    communications: {
      queued: Number(comms.queued ?? 0),
      failed: Number(comms.failed ?? 0),
      sentLast7d: Number(comms.sent_7d ?? 0),
      smtpConfigured,
      twilioConfigured,
      suppressedRecipients: Number(suppRes.rows[0]?.cnt ?? 0),
    },
    warnings,
  };
}
