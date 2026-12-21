/**
 * Prime Intelligence — 9 Specialist Agent Profiles.
 *
 * Shared infrastructure (no separate chatbots): every specialist uses the same
 * RBAC check, RLS-scoped database transactions, tool registry, and audit log.
 */
import { listAuthorizedTools } from './aiToolRegistry.ts';

export interface SpecialistAgentProfile {
  id: string;
  name: string;
  domain: string;
  description: string;
  toolIds: string[];
  workflowTypes: string[];
  samplePrompts: string[];
}

export const SPECIALIST_AGENTS: SpecialistAgentProfile[] = [
  {
    id: 'business_intelligence',
    name: 'Business Intelligence Agent',
    domain: 'Executive & Cross-Module',
    description: 'Synthesizes month-over-month revenue, margin, AR, inventory, and cash signals across ERP modules.',
    toolIds: ['period_comparison', 'ar_overdue_analysis', 'printing_job_profitability', 'material_requirements_30d'],
    workflowTypes: [],
    samplePrompts: [
      "Compare this month's performance against last month.",
      'Give me an executive snapshot across finance, production, and stock.',
    ],
  },
  {
    id: 'printing_estimating',
    name: 'Printing Estimating Agent',
    domain: 'Printing & Costing',
    description: 'Analyses estimate vs actual job costs, wastage variance, and job profitability.',
    toolIds: ['printing_job_profitability'],
    workflowTypes: ['prepare_exam_production'],
    samplePrompts: [
      'Which printing jobs are currently unprofitable?',
      'Where are actual costs exceeding estimates?',
    ],
  },
  {
    id: 'production_planning',
    name: 'Production Planning Agent',
    domain: 'Production & Scheduling',
    description: 'Evaluates finite press capacity, machine bottlenecks, exam batches, and delivery deadline risk.',
    toolIds: ['production_capacity_bottlenecks', 'printing_job_profitability'],
    workflowTypes: ['prepare_exam_production'],
    samplePrompts: [
      'Which outstanding jobs are at risk of missing delivery deadlines?',
      'Where are our press capacity bottlenecks over the next 14 days?',
    ],
  },
  {
    id: 'inventory_intelligence',
    name: 'Inventory Intelligence Agent',
    domain: 'Inventory & Materials',
    description: 'Checks on-hand, reserved, incoming POs, and confirmed production demand to forecast shortages.',
    toolIds: ['material_requirements_30d'],
    workflowTypes: ['prepare_exam_production'],
    samplePrompts: [
      'Will our current inventory support all confirmed production jobs over the next 30 days?',
      'Which raw materials need immediate reordering?',
    ],
  },
  {
    id: 'procurement',
    name: 'Procurement Agent',
    domain: 'Purchasing & Suppliers',
    description: 'Scores supplier reliability, overdue POs, and historical purchase bill variance.',
    toolIds: ['supplier_price_changes', 'material_requirements_30d'],
    workflowTypes: ['prepare_exam_production'],
    samplePrompts: [
      'Which suppliers have overdue purchase orders or rising bill prices?',
      'Compare supplier performance across our active vendors.',
    ],
  },
  {
    id: 'financial_control',
    name: 'Financial Control Agent',
    domain: 'Accounting & Controls',
    description: 'Checks cashbook vs GL alignment, duplicate bills, outlier expenses, and overdue AR exposure.',
    toolIds: ['cashbook_gl_reconciliation', 'unusual_financial_transactions', 'ar_overdue_analysis', 'period_comparison'],
    workflowTypes: ['investigate_financial_anomalies', 'review_overdue_customers'],
    samplePrompts: [
      'Why does the cashbook differ from the general ledger?',
      'Investigate unusual financial transactions and potential duplicates.',
    ],
  },
  {
    id: 'sales_customer_intelligence',
    name: 'Sales & Customer Intelligence Agent',
    domain: 'Commercial & CRM',
    description: 'Ranks customer revenue, tracks open quotation pipelines, and identifies overdue accounts.',
    toolIds: ['top_customers_profit', 'ar_overdue_analysis'],
    workflowTypes: ['review_overdue_customers'],
    samplePrompts: [
      'Which customers generate the highest revenue and have unconverted quotes?',
      'Which customers have overdue balances?',
    ],
  },
  {
    id: 'document_processing',
    name: 'Document Processing Agent',
    domain: 'OCR, Transcription & Redesign',
    description: 'Monitors OCR extractions, low-confidence reviews, transcriptions, and exam paper redesigns.',
    toolIds: ['document_intelligence_summary'],
    workflowTypes: [],
    samplePrompts: [
      'Summarize our OCR review queue and recent exam redesigns.',
    ],
  },
  {
    id: 'management_reporting',
    name: 'Management Reporting Agent',
    domain: 'Forecasts & Briefings',
    description: 'Prepares statistical 90-day cash-flow forecasts, period comparisons, and scheduled executive briefings.',
    toolIds: ['forecast_bundle', 'period_comparison', 'production_capacity_bottlenecks'],
    workflowTypes: [],
    samplePrompts: [
      'Show our 90-day cash-flow forecast and key risks.',
    ],
  },
];

export function listSpecialistsForRole(role: string) {
  const authorizedTools = new Set(listAuthorizedTools(role).map((t) => t.id));
  return SPECIALIST_AGENTS.map((agent) => {
    const activeTools = agent.toolIds.filter((id) => authorizedTools.has(id));
    return {
      ...agent,
      authorizedToolIds: activeTools,
      available: activeTools.length > 0,
    };
  });
}

export interface SpecialistFinding {
  specialistId: string;
  specialistName: string;
  domain: string;
  toolIds: string[];
  summary: string;
  keySignals: string[];
  confidence: 'high' | 'medium' | 'low';
}

export interface SpecialistConflict {
  id: string;
  specialists: string[];
  topic: string;
  tension: string;
  resolution: string;
  priority: 'high' | 'medium' | 'low';
}

const TOOL_PRIMARY_SPECIALIST: Record<string, string> = {
  period_comparison: 'business_intelligence',
  ar_overdue_analysis: 'financial_control',
  cashbook_gl_reconciliation: 'financial_control',
  unusual_financial_transactions: 'financial_control',
  printing_job_profitability: 'printing_estimating',
  production_capacity_bottlenecks: 'production_planning',
  material_requirements_30d: 'inventory_intelligence',
  supplier_price_changes: 'procurement',
  top_customers_profit: 'sales_customer_intelligence',
  document_intelligence_summary: 'document_processing',
  forecast_bundle: 'management_reporting',
};

export function getSpecialistForTool(toolId: string): SpecialistAgentProfile | undefined {
  const primaryId = TOOL_PRIMARY_SPECIALIST[toolId];
  if (primaryId) {
    const match = SPECIALIST_AGENTS.find((a) => a.id === primaryId);
    if (match) return match;
  }
  return SPECIALIST_AGENTS.find((a) => a.toolIds.includes(toolId));
}

export function selectSpecialistsForTools(toolIds: string[]): SpecialistAgentProfile[] {
  const seen = new Set<string>();
  const out: SpecialistAgentProfile[] = [];
  for (const tid of toolIds) {
    const spec = getSpecialistForTool(tid);
    if (spec && !seen.has(spec.id)) {
      seen.add(spec.id);
      out.push(spec);
    }
  }
  return out;
}

export function buildSpecialistFindings(
  toolResults: Array<{ toolId: string; title: string; summary: string; data: Record<string, unknown>; warnings: string[] }>
): SpecialistFinding[] {
  const bySpec = new Map<string, { spec: SpecialistAgentProfile; results: typeof toolResults }>();
  for (const r of toolResults) {
    const spec = getSpecialistForTool(r.toolId);
    if (!spec) continue;
    const entry = bySpec.get(spec.id) ?? { spec, results: [] };
    entry.results.push(r);
    bySpec.set(spec.id, entry);
  }
  const findings: SpecialistFinding[] = [];
  for (const { spec, results } of bySpec.values()) {
    const warningCount = results.reduce((s, r) => s + r.warnings.length, 0);
    findings.push({
      specialistId: spec.id,
      specialistName: spec.name,
      domain: spec.domain,
      toolIds: results.map((r) => r.toolId),
      summary: results.map((r) => r.summary).join(' '),
      keySignals: results.map((r) => r.title),
      confidence: warningCount === 0 ? 'high' : warningCount <= 2 ? 'medium' : 'low',
    });
  }
  return findings;
}

/**
 * Deterministic cross-specialist conflict detection & resolution rules.
 */
export function detectAndResolveSpecialistConflicts(
  toolResults: Array<{ toolId: string; data: Record<string, unknown> }>
): SpecialistConflict[] {
  const byId = new Map(toolResults.map((r) => [r.toolId, r.data || {}]));
  const conflicts: SpecialistConflict[] = [];

  const inv = byId.get('material_requirements_30d');
  const cap = byId.get('production_capacity_bottlenecks');
  const cash = byId.get('forecast_bundle');
  const ar = byId.get('ar_overdue_analysis');
  const jp = byId.get('printing_job_profitability');
  const period = byId.get('period_comparison');
  const sales = byId.get('top_customers_profit');
  const proc = byId.get('supplier_price_changes');

  const shortages = Array.isArray(inv?.shortages) ? inv!.shortages : [];
  const bottlenecks = Array.isArray(cap?.bottlenecks) ? cap!.bottlenecks : [];
  const lateJobs = Array.isArray(cap?.lateJobs) ? cap!.lateJobs : [];
  const cashShortfall = Boolean((cash?.cash as any)?.cashShortfallRisk);
  const totalOverdue = Number(ar?.totalOverdue ?? 0);
  const unprofitableCount = Number(jp?.unprofitableCount ?? 0);
  const cRev = Number(period?.cRev ?? 0);
  const pRev = Number(period?.pRev ?? 0);
  const revUp = pRev > 0 && cRev > pRev;
  const openQuoteTotal = Number(sales?.openQuoteTotal ?? 0);
  const riskySuppliers = Array.isArray(proc?.suppliers)
    ? (proc!.suppliers as any[]).filter((s) => s?.tier === 'D' || Number(s?.overduePoCount ?? 0) > 0)
    : [];

  // Rule 1: Reorder urgency vs Cash shortfall risk
  if (shortages.length > 0 && cashShortfall) {
    conflicts.push({
      id: 'reorder_vs_cash',
      specialists: ['Inventory Intelligence Agent', 'Management Reporting Agent'],
      topic: 'Material replenishment vs projected cash shortfall',
      tension: `Inventory flagged ${shortages.length} material shortage(s) requiring purchase orders, while the 90-day forecast projects a cash shortfall.`,
      resolution: 'Prioritize replenishment strictly for confirmed near-term/exam jobs and stage remaining POs after overdue receivables are collected.',
      priority: 'high',
    });
  }

  // Rule 2: Revenue/pipeline growth vs declining job profitability
  if ((revUp || openQuoteTotal > 0) && unprofitableCount > 0) {
    conflicts.push({
      id: 'growth_vs_margin',
      specialists: ['Business Intelligence Agent', 'Printing Estimating Agent'],
      topic: 'Sales momentum vs unprofitable printing jobs',
      tension: `Commercial activity shows ${revUp ? 'higher month-over-month revenue' : 'active unconverted quote pipeline'}, yet ${unprofitableCount} printing job(s) carry negative realized margin.`,
      resolution: 'Review estimate-vs-actual paper/waste assumptions and apply minimum margin guardrails before converting new quotations.',
      priority: 'high',
    });
  }

  // Rule 3: Urgent production demand vs overdue customer credit exposure
  if ((lateJobs.length > 0 || openQuoteTotal > 0) && totalOverdue > 0) {
    conflicts.push({
      id: 'demand_vs_ar_risk',
      specialists: ['Sales & Customer Intelligence Agent', 'Financial Control Agent'],
      topic: 'Active fulfillment vs overdue customer receivables',
      tension: `Receivables show ${totalOverdue.toFixed(2)} overdue while production/sales pipeline remains active.`,
      resolution: 'Require credit review or deposit confirmation on accounts exceeding grace thresholds before releasing non-contract jobs to press.',
      priority: 'medium',
    });
  }

  // Rule 4: Press bottlenecks/material shortages vs unreliable suppliers
  if ((bottlenecks.length > 0 || shortages.length > 0) && riskySuppliers.length > 0) {
    conflicts.push({
      id: 'schedule_vs_supplier_risk',
      specialists: ['Production Planning Agent', 'Procurement Agent'],
      topic: 'Tight production capacity vs at-risk suppliers',
      tension: `${riskySuppliers.length} supplier(s) show low reliability or overdue POs alongside active material shortages or press bottlenecks.`,
      resolution: 'Split critical raw-material replenishment to Tier A/B vendors and adjust press schedule buffer around confirmed delivery dates.',
      priority: 'medium',
    });
  }

  return conflicts;
}

