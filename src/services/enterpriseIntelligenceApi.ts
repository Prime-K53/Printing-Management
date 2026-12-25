import { requestJson } from './http';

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

export interface AuthorityPolicyEntry {
  actionType: string;
  label: string;
  businessHub: FindingCategory;
  maxAuthorityLevel: AuthorityLevel;
  requiresHumanApproval: boolean;
  requiredPermission: string;
  createsDraftOnly: boolean;
  rationale: string;
}

export interface AuthorityPolicyResponse {
  levels: Array<{ level: AuthorityLevel; description: string }>;
  highImpactHumanOnly: string[];
  policies: AuthorityPolicyEntry[];
}

export interface EnterpriseFinding {
  id: number;
  anomalyType: string;
  findingCategory: FindingCategory;
  severity: FindingSeverity;
  priority: FindingPriority;
  status: FindingStatus;
  description: string;
  sourceModule: string | null;
  sourceRefs: SourceRecordRef[];
  detectionMethod: string | null;
  entityType: string | null;
  entityId: string | null;
  evidence: unknown;
  impactSummary: string | null;
  recommendedAction: string | null;
  confidencePct: number | null;
  dataCompleteness: string;
  assignedToUserId: number | null;
  assignedToName: string | null;
  responsibleRole: string | null;
  authorityLevel: AuthorityLevel;
  resolutionNote: string | null;
  dismissalReason: string | null;
  occurrenceCount: number;
  lastSeenAt: string;
  createdAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
}

export interface FindingHistoryEntry {
  id: number;
  eventType: string;
  actorUserId: number | null;
  actorName: string;
  fromStatus: string | null;
  toStatus: string | null;
  assignedToUserId: number | null;
  assignedToName: string | null;
  note: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ActionCentreAction {
  id: number;
  actionType: string;
  description: string;
  parameters: Record<string, unknown>;
  status: string;
  createdByAi: boolean;
  createdBy: number;
  approvedBy: number | null;
  approvedAt: string | null;
  executedBy: number | null;
  executedAt: string | null;
  sourceFindingId: number | null;
  authorityLevel: AuthorityLevel;
  requiresHumanApproval: boolean;
  businessHub: string | null;
  lastError: string | null;
  idempotencyKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ActionCentreResponse {
  counts: {
    critical: number;
    high: number;
    open: number;
    acknowledged: number;
    investigating: number;
    resolvedRecent: number;
    dismissedRecent: number;
    awaitingApproval: number;
    prepared: number;
    executed: number;
    failed: number;
  };
  findings: EnterpriseFinding[];
  actions: {
    awaitingApproval: ActionCentreAction[];
    approvedReady: ActionCentreAction[];
    executed: ActionCentreAction[];
    failed: ActionCentreAction[];
    rejected: ActionCentreAction[];
  };
}

export interface FindingDetailResponse {
  finding: EnterpriseFinding;
  history: FindingHistoryEntry[];
  preparedActions: Array<{
    id: number;
    actionType: string;
    description: string;
    status: string;
    authorityLevel: AuthorityLevel;
    requiresHumanApproval: boolean;
    createdAt: string;
    updatedAt: string;
  }>;
}

export interface EnterpriseDashboardResponse {
  asOfDate: string;
  reportingPeriod: {
    currentMonthStart: string;
    previousMonthStart: string;
    previousMonthEnd: string;
  };
  accessScope: {
    financialsVisible: boolean;
    costsAndMarginsVisible: boolean;
  };
  monitoring: {
    enabled: boolean;
    frequency: string;
    defaultAuthorityMode: string;
    lastRunAt: string | null;
    lastRunStatus: string | null;
    lastRunDurationMs: number | null;
    lastRunSummary: string | null;
  };
  businessPerformance: {
    revenue: {
      currentMonth: number;
      previousMonth: number;
      trendPct: number | null;
      invoiceCount: number;
    } | null;
    grossProfit: {
      available: boolean;
      status: string;
      realizedProfit: number | null;
      realizedMarginPct: number | null;
      note: string;
    };
    receivables: {
      totalBalance: number;
      overdueBalance: number;
      overdueInvoiceCount: number;
    } | null;
    cashAndBank: {
      postedBalance: number;
      accountCount: number;
      isPostedActual: boolean;
    } | null;
    inventoryValue: {
      totalValue: number;
      rawMaterialValue: number;
      activeItemCount: number;
    } | null;
    productionWorkload: {
      activeJobs: number;
      queuedJobs: number;
      inProgressJobs: number;
      costOverrunJobs: number;
    };
  };
  operationalHealth: {
    totalActiveFindings: number;
    criticalFindings: number;
    findingsByHub: Record<string, { active: number; critical: number; high: number }>;
    productionDeadlineRisks: number;
    inventoryShortages: number;
    procurementDelays: number;
    unresolvedFinancialExceptions: number;
    outstandingApprovals: number;
  };
  predictiveIntelligence: {
    cashFlowOutlook: {
      postedOpeningCash: number;
      projectedEndingCash90d: number;
      lowestProjectedCash: number;
      lowestProjectedDate: string | null;
      cashShortfallRisk: boolean;
      isForecast: boolean;
      assumptions: string[];
    } | null;
    materialShortages: {
      horizonDays: number;
      shortageCount: number;
      criticalCount: number;
      estimatedReplenishmentCost: number;
      topItems: Array<{
        itemId: number;
        name: string;
        sku?: string;
        onHand: number;
        projectedAvailable?: number;
        estimatedStockoutDate: string | null;
        recommendedReplenishmentQty: number;
        riskLevel: string;
      }>;
    } | null;
    productionRisks: {
      lateCount: number;
      atRiskCount: number;
      bottleneckMachines: number;
      topLateJobs: Array<{
        jobId?: number;
        jobNumber?: string;
        dueDate?: string;
        status?: string;
        customerName?: string;
      }>;
    } | null;
    customerDemandSignals: {
      decliningAlertActive: boolean;
    };
  };
  managementActions: {
    awaitingApproval: Array<{
      id: number;
      actionType: string;
      description: string;
      businessHub: string;
      authorityLevel: string;
      status: string;
      createdAt: string;
    }>;
    recentlyCompletedOrFailed: Array<{
      id: number;
      actionType: string;
      description: string;
      status: string;
      executedAt: string | null;
      lastError: string | null;
      updatedAt: string;
    }>;
  };
  definitions: Array<{ metric: string; source: string; nature: string }>;
}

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

export interface AssigneeOption {
  id: number;
  username: string;
  displayName: string;
  role: string;
}

export interface ActionCentreQuery {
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

function toQueryString(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== '' && v !== 'all') {
      sp.set(k, String(v));
    }
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const enterpriseIntelligenceApi = {
  dashboard: () =>
    requestJson<EnterpriseDashboardResponse>('/api/enterprise-intelligence/dashboard'),

  actionCentre: (filters: ActionCentreQuery = {}) =>
    requestJson<ActionCentreResponse>(
      `/api/enterprise-intelligence/action-centre${toQueryString(filters as any)}`
    ),

  findingDetail: (id: number) =>
    requestJson<FindingDetailResponse>(`/api/enterprise-intelligence/findings/${id}`),

  updateFinding: (
    id: number,
    patch: {
      status?: FindingStatus;
      assignedToUserId?: number | null;
      note?: string;
      dismissalReason?: string;
      resolutionNote?: string;
    }
  ) =>
    requestJson<{ finding: EnterpriseFinding }>(`/api/enterprise-intelligence/findings/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  prepareAction: (
    findingId: number,
    payload: {
      actionType: string;
      description?: string;
      parameters?: Record<string, unknown>;
      idempotencyKey?: string;
    }
  ) =>
    requestJson<{ action: any; idempotentReplay: boolean; policy: AuthorityPolicyEntry }>(
      `/api/enterprise-intelligence/findings/${findingId}/prepare-action`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  monitoringConfig: () =>
    requestJson<{ config: MonitoringConfig }>('/api/enterprise-intelligence/monitoring/config'),

  updateMonitoringConfig: (patch: Partial<MonitoringConfig>) =>
    requestJson<{ config: MonitoringConfig }>('/api/enterprise-intelligence/monitoring/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  runMonitoringSweep: (force = false) =>
    requestJson<MonitoringSweepResult>('/api/enterprise-intelligence/monitoring/run', {
      method: 'POST',
      body: JSON.stringify({ force }),
    }),

  authorityPolicy: () =>
    requestJson<AuthorityPolicyResponse>('/api/enterprise-intelligence/authority-policy'),

  assignees: () =>
    requestJson<{ assignees: AssigneeOption[] }>('/api/enterprise-intelligence/assignees'),
};
