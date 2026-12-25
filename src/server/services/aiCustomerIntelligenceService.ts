/**
 * Phase 3 — Prime Intelligence: Customer Intelligence, Sales & Management Assistants.
 *
 * Strictly reuses existing Prime Intelligence infrastructure:
 *  - aiService (getAiConfig, reserveAttempt, settleAttempt, recordProviderFailure)
 *  - aiProvider (chatCompletion)
 *  - secretCrypto (decryptSecret)
 *  - aiFinancialGrounding (normMoney) for deterministic claim verification
 *
 * Never fabricates financial figures, profit margins, balances, or transaction
 * history. Always exposes supporting ERP evidence and discloses missing data.
 */
import crypto from 'node:crypto';
import type { Transaction } from '@electric-sql/pglite';
import * as aiService from './aiService.ts';
import * as aiProvider from './aiProvider.ts';
import { decryptSecret } from './secretCrypto.ts';
import { normMoney } from './aiFinancialGrounding.ts';
import {
  getCustomer360Intelligence,
  getPortfolioIntelligenceDashboard,
  type Customer360Intelligence,
  type IntelligenceOptions,
} from './customerIntelligenceService.ts';

export interface GroundedClaimCheck {
  metric: string;
  claimedAmount: string;
  verified: boolean;
  reason: string;
  source?: string;
}

export interface AssistantResponse {
  answer: string;
  aiSource: 'llm' | 'deterministic_fallback';
  providerConfigured: boolean;
  traceRef: string;
  evidence: Array<{ type: string; id?: number; reference: string; detail: string }>;
  limitations: string[];
  claimChecks: GroundedClaimCheck[];
  rejectedClaims: GroundedClaimCheck[];
  generatedAt: string;
}

async function resolveActiveProvider(
  tx: Transaction,
  companyId: number
): Promise<aiProvider.AiProviderConfig | null> {
  const cfg = await aiService.getAiConfig(tx, companyId);
  if (!cfg.enabled || !cfg.hasApiKey || !cfg.provider || !cfg.modelName) return null;
  const rowRes = await tx.query<{ api_key_encrypted: string }>(
    `SELECT api_key_encrypted FROM ai_config WHERE company_id = $1 ORDER BY id DESC LIMIT 1`,
    [companyId]
  );
  const enc = rowRes.rows[0]?.api_key_encrypted;
  if (!enc) return null;
  const apiKey = decryptSecret(enc);
  if (!apiKey) return null;
  return {
    provider: cfg.provider as aiProvider.AiProvider,
    apiKey,
    modelName: cfg.modelName,
  };
}

/**
 * Verifies model-returned numeric claims strictly against authoritative ERP
 * metrics produced for this request. Any unsupported or mismatched claim is
 * rejected rather than passed through as verified fact.
 */
export function verifyNumericClaimsAgainstFacts(
  claims: Array<{ metric: string; amount: string | number }>,
  authoritativeFacts: Record<string, number | null | undefined>
): { verified: GroundedClaimCheck[]; rejected: GroundedClaimCheck[] } {
  const verified: GroundedClaimCheck[] = [];
  const rejected: GroundedClaimCheck[] = [];

  for (const c of claims) {
    const metric = String(c.metric || '').trim();
    if (!(metric in authoritativeFacts)) {
      rejected.push({
        metric,
        claimedAmount: String(c.amount),
        verified: false,
        reason: 'metric_not_in_authoritative_evidence',
      });
      continue;
    }
    const authVal = authoritativeFacts[metric];
    if (authVal === null || authVal === undefined) {
      rejected.push({
        metric,
        claimedAmount: String(c.amount),
        verified: false,
        reason: 'authoritative_value_unavailable',
      });
      continue;
    }
    if (normMoney(c.amount) !== normMoney(authVal)) {
      rejected.push({
        metric,
        claimedAmount: String(c.amount),
        verified: false,
        reason: `amount_mismatch (authoritative=${normMoney(authVal)})`,
      });
      continue;
    }
    verified.push({
      metric,
      claimedAmount: normMoney(c.amount),
      verified: true,
      reason: 'matched_authoritative_erp_record',
      source: metric,
    });
  }
  return { verified, rejected };
}

function buildCustomerDeterministicAnswer(intel: Customer360Intelligence, question: string): string {
  const ccy = intel.customer.currencyCode;
  const name = intel.customer.companyName || intel.customer.name;
  const q = question.toLowerCase();
  const lines: string[] = [];

  lines.push(`Authoritative ERP summary for ${name} (calculated ${intel.calculatedAt.slice(0, 10)}):`);

  if (/profit|margin|cost/.test(q) || !q.trim()) {
    if (!intel.profitability.costAccessGranted) {
      lines.push(`- Profitability: Restricted for your role (missing estimates:read_costs permission). Net recognised revenue is ${ccy} ${intel.profitability.netRevenue.toFixed(2)}.`);
    } else if (intel.profitability.costStatus === 'unavailable') {
      lines.push(`- Profitability: Unavailable. Net revenue is ${ccy} ${intel.profitability.netRevenue.toFixed(2)}, but no COGS or production costs are recorded, so gross profit is withheld.`);
    } else {
      lines.push(
        `- Profitability (${intel.profitability.costStatus}, ${intel.profitability.costCoveragePct}% cost coverage): Net revenue ${ccy} ${intel.profitability.netRevenue.toFixed(2)}, attributed cost ${ccy} ${(intel.profitability.totalAttributedCost ?? 0).toFixed(2)}, gross profit ${ccy} ${(intel.profitability.grossProfit ?? 0).toFixed(2)} (${intel.profitability.grossMarginPct ?? 0}% margin).`
      );
    }
  }

  if (/health|risk|churn|leave|inactive/.test(q) || !q.trim()) {
    lines.push(
      `- Health Score: ${intel.health.score !== null ? `${intel.health.score}/100` : 'Insufficient data'} (${intel.health.band.replace('_', ' ')}, ${intel.health.dataCompletenessPct}% completeness, ${intel.health.confidence} confidence).`
    );
    if (intel.risks.length > 0) {
      lines.push(`- Active Risks (${intel.risks.length}): ${intel.risks.slice(0, 3).map(r => `[${r.domain}] ${r.title}`).join('; ')}.`);
    } else {
      lines.push(`- Active Risks: None detected from current ERP records.`);
    }
  }

  if (/pay|overdue|balance|credit|debt|receivable/.test(q) || !q.trim()) {
    lines.push(
      `- Financials: Outstanding receivables ${ccy} ${intel.financial.outstandingReceivables.toFixed(2)}, overdue ${ccy} ${intel.financial.overdueBalance.toFixed(2)} (${intel.financial.overdueInvoicesCount} invoice(s)), payment reliability "${intel.financial.paymentReliability}", unapplied advances ${ccy} ${intel.financial.unappliedAdvancesAmount.toFixed(2)}.`
    );
  }

  if (/reorder|buy|repeat|product|quote|opportunit|next|follow/.test(q) || !q.trim()) {
    const dueReorders = intel.reorders.filter(r => r.windowStatus === 'overdue_cycle' || r.windowStatus === 'due_soon');
    if (dueReorders.length > 0) {
      lines.push(
        `- Reorder Signals (${dueReorders.length}): ${dueReorders.slice(0, 2).map(r => `${r.productLabel} (${r.windowStatus.replace('_', ' ')}, avg ${r.averageIntervalDays}d cycle, ${r.confidence} confidence)`).join('; ')}.`
      );
    }
    if (intel.opportunities.length > 0) {
      lines.push(
        `- Recommended Next Action: ${intel.opportunities[0].title} — ${intel.opportunities[0].suggestedAction}`
      );
    } else if (intel.risks.length > 0) {
      lines.push(`- Recommended Next Action: Address ${intel.risks[0].domain} risk "${intel.risks[0].title}".`);
    }
  }

  if (intel.profitability.limitations.length > 0) {
    lines.push(`- Data limitations: ${intel.profitability.limitations[0]}`);
  }
  return lines.join('\n');
}

export async function askCustomerIntelligenceAssistant(
  tx: Transaction,
  companyId: number,
  userId: number,
  customerId: number,
  question: string,
  options: IntelligenceOptions = {}
): Promise<AssistantResponse> {
  const intel = await getCustomer360Intelligence(tx, companyId, customerId, options);
  const traceRef = `ci-assist-${crypto.randomUUID().slice(0, 8)}`;
  const generatedAt = new Date().toISOString();

  const authoritativeFacts: Record<string, number | null> = {
    netRevenue: intel.profitability.netRevenue,
    recognisedRevenue: intel.profitability.recognisedRevenue,
    creditNoteAdjustments: intel.profitability.creditNoteAdjustments,
    grossProfit: intel.profitability.grossProfit,
    grossMarginPct: intel.profitability.grossMarginPct,
    totalAttributedCost: intel.profitability.totalAttributedCost,
    outstandingReceivables: intel.financial.outstandingReceivables,
    overdueBalance: intel.financial.overdueBalance,
    unappliedAdvancesAmount: intel.financial.unappliedAdvancesAmount,
    creditExposure: intel.financial.creditExposure,
    healthScore: intel.health.score,
    openQuotesValue: intel.commercial.openQuotesValue,
    averageOrderValue: intel.commercial.averageOrderValue,
  };

  const evidence: AssistantResponse['evidence'] = [
    {
      type: 'customer',
      id: intel.customer.id,
      reference: intel.customer.customerCode || `CUST-${intel.customer.id}`,
      detail: `Health ${intel.health.score ?? 'N/A'}/100 (${intel.health.band}), completeness ${intel.health.dataCompletenessPct}%`,
    },
    {
      type: 'profitability',
      reference: intel.profitability.costStatus,
      detail: `Net revenue ${intel.profitability.netRevenue.toFixed(2)}, cost coverage ${intel.profitability.costCoveragePct}%, gross profit ${intel.profitability.grossProfit !== null ? intel.profitability.grossProfit.toFixed(2) : 'withheld'}`,
    },
    {
      type: 'receivables',
      reference: 'AR Aging',
      detail: `Outstanding ${intel.financial.outstandingReceivables.toFixed(2)}, overdue ${intel.financial.overdueBalance.toFixed(2)} (${intel.financial.overdueInvoicesCount} invoice(s))`,
    },
    ...intel.opportunities.slice(0, 2).map(o => ({
      type: o.type,
      reference: o.sourceRecords[0]?.reference || o.id,
      detail: o.title,
    })),
  ];

  const limitations = [...intel.profitability.limitations];
  if (intel.health.unavailableFactors.length > 0) {
    limitations.push(`Unavailable health factors excluded from score: ${intel.health.unavailableFactors.join(', ')}.`);
  }

  const providerCfg = await resolveActiveProvider(tx, companyId);
  if (providerCfg) {
    const messages = [
      {
        role: 'system' as const,
        content: `You are Prime Intelligence Customer Analyst. Answer ONLY using the authoritative ERP JSON provided.
STRICT RULES:
- Never fabricate sales, profit, cost, balance, delivery, or production figures.
- If a value is null or marked unavailable/restricted/incomplete, explicitly state that limitation.
- Return ONLY JSON: {"answer": "...", "claims": [{"metric": "<key from authoritativeFacts>", "amount": "<number>"}]}`,
      },
      {
        role: 'user' as const,
        content: JSON.stringify({
          question: question || 'Summarize profitability, health, risks, and recommended next actions.',
          customer: intel.customer.companyName || intel.customer.name,
          currency: intel.customer.currencyCode,
          authoritativeFacts,
          costStatus: intel.profitability.costStatus,
          costCoveragePct: intel.profitability.costCoveragePct,
          healthBand: intel.health.band,
          positiveContributors: intel.health.positiveContributors,
          negativeContributors: intel.health.negativeContributors,
          risks: intel.risks.map(r => ({ domain: r.domain, title: r.title, evidence: r.evidence })),
          opportunities: intel.opportunities.slice(0, 4).map(o => ({ title: o.title, evidence: o.evidence, action: o.suggestedAction })),
          reorders: intel.reorders.slice(0, 3).map(r => ({ product: r.productLabel, status: r.windowStatus, evidence: r.evidence })),
          limitations,
        }),
      },
    ];

    const { attemptId } = await aiService.reserveAttempt(
      tx,
      companyId,
      crypto.randomUUID(),
      userId,
      providerCfg.provider,
      providerCfg.modelName,
      messages,
      640
    );

    try {
      const completion = await aiProvider.chatCompletion(providerCfg, messages, { maxOutputTokens: 640 });
      await aiService.settleAttempt(tx, companyId, attemptId, completion.usage, completion.requestId);
      const cleaned = completion.content.replace(/```json\s*|```/g, '').trim();
      const parsed = JSON.parse(cleaned) as { answer?: string; claims?: Array<{ metric: string; amount: string | number }> };
      const checks = verifyNumericClaimsAgainstFacts(
        Array.isArray(parsed.claims) ? parsed.claims : [],
        authoritativeFacts
      );
      return {
        answer: String(parsed.answer || '').trim() || buildCustomerDeterministicAnswer(intel, question),
        aiSource: 'llm',
        providerConfigured: true,
        traceRef,
        evidence,
        limitations,
        claimChecks: checks.verified,
        rejectedClaims: checks.rejected,
        generatedAt,
      };
    } catch (err: any) {
      const msg = String(err?.message || 'LLM call failed');
      const isAmbiguous = /timeout|timed out|abort|econnreset|network|fetch failed/i.test(msg);
      await aiService.recordProviderFailure(tx, companyId, attemptId, isAmbiguous, msg);
      if (err?.statusCode === 429 || err?.status === 429 || /budget exceeded/i.test(msg)) {
        throw err;
      }
      // Fall through cleanly to deterministic grounded response
    }
  }

  return {
    answer: buildCustomerDeterministicAnswer(intel, question),
    aiSource: 'deterministic_fallback',
    providerConfigured: Boolean(providerCfg),
    traceRef,
    evidence,
    limitations,
    claimChecks: Object.entries(authoritativeFacts)
      .filter(([, v]) => v !== null && v !== undefined)
      .slice(0, 6)
      .map(([metric, v]) => ({
        metric,
        claimedAmount: normMoney(v),
        verified: true,
        reason: 'computed_by_authoritative_erp_service',
        source: metric,
      })),
    rejectedClaims: [],
    generatedAt,
  };
}

export async function askPortfolioManagementIntelligence(
  tx: Transaction,
  companyId: number,
  userId: number,
  options: IntelligenceOptions & { question?: string } = {}
): Promise<AssistantResponse> {
  const dash = await getPortfolioIntelligenceDashboard(tx, companyId, options);
  const traceRef = `ci-mgmt-${crypto.randomUUID().slice(0, 8)}`;
  const generatedAt = new Date().toISOString();
  const k = dash.kpis;

  const authoritativeFacts: Record<string, number | null> = {
    totalCustomers: k.totalCustomers,
    activeCustomers: k.activeCustomers,
    inactiveCustomers: k.inactiveCustomers,
    totalNetRevenue: k.totalNetRevenue,
    grossProfit: k.grossProfit,
    grossMarginPct: k.grossMarginPct,
    totalOutstandingReceivables: k.totalOutstandingReceivables,
    totalOverdueExposure: k.totalOverdueExposure,
    top1SharePct: k.concentration.top1SharePct,
    top3SharePct: k.concentration.top3SharePct,
  };

  const limitations: string[] = [];
  if (!dash.costAccessGranted) {
    limitations.push('Portfolio profitability withheld: missing estimates:read_costs permission.');
  } else if (k.portfolioCostStatus === 'unavailable') {
    limitations.push('No direct COGS or production costs recorded in the selected period — gross profit is withheld.');
  } else if (k.portfolioCostStatus === 'incomplete') {
    limitations.push(`Cost coverage is ${k.costCoveragePct}% of invoiced revenue; gross profit omits revenue lines without recorded costs.`);
  }

  const deterministicLines = [
    `Portfolio Management Summary (as of ${dash.period.asOfDate}):`,
    `- Customer Base: ${k.totalCustomers} active-record customer(s) (${k.activeCustomers} active buyers, ${k.inactiveCustomers} inactive ≥${dash.period.inactiveThresholdDays}d, ${k.noTransactionsYet} with no posted invoices).`,
    `- Health Distribution: ${k.healthDistribution.healthy} healthy, ${k.healthDistribution.watch} watch, ${k.healthDistribution.at_risk} at risk, ${k.healthDistribution.critical} critical, ${k.healthDistribution.insufficient_data} insufficient data.`,
    `- Revenue & Profit: Net revenue ${k.totalNetRevenue.toFixed(2)}. ${
      k.grossProfit !== null
        ? `Gross profit ${k.grossProfit.toFixed(2)} (${k.grossMarginPct ?? 0}% margin, basis: ${k.portfolioCostStatus}, ${k.costCoveragePct}% coverage).`
        : `Gross profit unavailable (basis: ${k.portfolioCostStatus}).`
    }`,
    `- Concentration Risk: ${k.concentration.concentrationRisk} (Top 1: ${k.concentration.top1SharePct ?? 0}%, Top 3: ${k.concentration.top3SharePct ?? 0}%).`,
    `- Receivables Exposure: Total outstanding ${k.totalOutstandingReceivables.toFixed(2)}, overdue ${k.totalOverdueExposure.toFixed(2)}.`,
    `- Action Queues: ${dash.retentionRiskCustomers.length} risk-flagged account(s), ${dash.reorderRadar.length} reorder signal(s), ${dash.opportunityRadar.length} opportunity(ies), ${k.overdueFollowUpsCount} overdue follow-up(s).`,
  ];

  const evidence: AssistantResponse['evidence'] = [
    { type: 'portfolio_kpis', reference: 'Customer Portfolio', detail: `${k.totalCustomers} customers, net revenue ${k.totalNetRevenue.toFixed(2)}` },
    { type: 'ar_aging', reference: 'AR Exposure', detail: `Overdue ${k.totalOverdueExposure.toFixed(2)} of ${k.totalOutstandingReceivables.toFixed(2)}` },
    { type: 'concentration', reference: 'Top 3 Share', detail: `${k.concentration.top3SharePct ?? 0}% (${k.concentration.concentrationRisk})` },
  ];

  const providerCfg = await resolveActiveProvider(tx, companyId);
  if (providerCfg) {
    const messages = [
      {
        role: 'system' as const,
        content: `You are Prime Intelligence Executive Advisor. Summarize the customer portfolio using ONLY the authoritative JSON facts. Never invent figures. Disclose incomplete/unavailable cost data. Return ONLY JSON: {"answer": "...", "claims": [{"metric": "<key>", "amount": "<number>"}]}`,
      },
      {
        role: 'user' as const,
        content: JSON.stringify({
          question: options.question || 'Executive summary of portfolio profitability, concentration, overdue exposure, opportunities, and retention risks.',
          authoritativeFacts,
          portfolioCostStatus: k.portfolioCostStatus,
          costCoveragePct: k.costCoveragePct,
          healthDistribution: k.healthDistribution,
          topRisks: dash.riskRadar.slice(0, 5).map(r => ({ customer: r.customerName, domain: r.domain, title: r.title })),
          topOpportunities: dash.opportunityRadar.slice(0, 5).map(o => ({ customer: o.customerName, title: o.title, value: o.estimatedValue })),
          limitations,
        }),
      },
    ];
    const { attemptId } = await aiService.reserveAttempt(
      tx,
      companyId,
      crypto.randomUUID(),
      userId,
      providerCfg.provider,
      providerCfg.modelName,
      messages,
      640
    );
    try {
      const completion = await aiProvider.chatCompletion(providerCfg, messages, { maxOutputTokens: 640 });
      await aiService.settleAttempt(tx, companyId, attemptId, completion.usage, completion.requestId);
      const parsed = JSON.parse(completion.content.replace(/```json\s*|```/g, '').trim()) as {
        answer?: string;
        claims?: Array<{ metric: string; amount: string | number }>;
      };
      const checks = verifyNumericClaimsAgainstFacts(
        Array.isArray(parsed.claims) ? parsed.claims : [],
        authoritativeFacts
      );
      return {
        answer: String(parsed.answer || '').trim() || deterministicLines.join('\n'),
        aiSource: 'llm',
        providerConfigured: true,
        traceRef,
        evidence,
        limitations,
        claimChecks: checks.verified,
        rejectedClaims: checks.rejected,
        generatedAt,
      };
    } catch (err: any) {
      const msg = String(err?.message || 'LLM call failed');
      const isAmbiguous = /timeout|timed out|abort|econnreset|network|fetch failed/i.test(msg);
      await aiService.recordProviderFailure(tx, companyId, attemptId, isAmbiguous, msg);
      if (err?.statusCode === 429 || err?.status === 429 || /budget exceeded/i.test(msg)) {
        throw err;
      }
    }
  }

  return {
    answer: deterministicLines.join('\n'),
    aiSource: 'deterministic_fallback',
    providerConfigured: Boolean(providerCfg),
    traceRef,
    evidence,
    limitations,
    claimChecks: Object.entries(authoritativeFacts)
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([metric, v]) => ({
        metric,
        claimedAmount: normMoney(v),
        verified: true,
        reason: 'computed_by_authoritative_erp_service',
        source: metric,
      })),
    rejectedClaims: [],
    generatedAt,
  };
}

export async function generateSalesAssistantBrief(
  tx: Transaction,
  companyId: number,
  options: IntelligenceOptions = {}
) {
  const dash = await getPortfolioIntelligenceDashboard(tx, companyId, options);
  const priorityContacts: Array<{
    customerId: number;
    customerName: string;
    reasonType: 'pending_quote' | 'reorder_window' | 'retention_risk' | 'overdue_followup';
    priority: 'high' | 'medium' | 'low';
    headline: string;
    evidence: string;
    estimatedValue: number | null;
    doNotContact: boolean;
    suggestedMessageBody: string;
  }> = [];

  const custById = new Map(dash.allCustomers.map(c => [c.customerId, c]));

  for (const opp of dash.opportunityRadar.slice(0, 12)) {
    const cust = custById.get(opp.customerId);
    const reasonType =
      opp.type === 'pending_quote'
        ? 'pending_quote'
        : opp.type === 'reorder_window'
        ? 'reorder_window'
        : opp.type === 'overdue_commercial_followup'
        ? 'overdue_followup'
        : 'retention_risk';
    priorityContacts.push({
      customerId: opp.customerId,
      customerName: opp.customerName,
      reasonType,
      priority: opp.priority,
      headline: opp.title,
      evidence: opp.evidence,
      estimatedValue: opp.estimatedValue,
      doNotContact: Boolean(cust?.doNotContact),
      suggestedMessageBody:
        opp.type === 'pending_quote'
          ? `Hello ${opp.customerName}, we are following up on ${opp.sourceRecords[0]?.reference || 'your recent quotation'}. Please let us know if you have any questions or would like to proceed.`
          : opp.type === 'reorder_window'
          ? `Hello ${opp.customerName}, based on your past orders we are checking whether you expect to restock soon. We would be happy to prepare an updated quotation.`
          : `Hello ${opp.customerName}, we are checking in on your printing and stationery needs. Please let us know how we can assist.`,
    });
  }

  return {
    calculatedAt: dash.calculatedAt,
    summary: `Found ${priorityContacts.length} prioritized sales follow-up(s): ${dash.opportunityRadar.filter(o => o.type === 'pending_quote').length} open quote(s), ${dash.reorderRadar.filter(r => r.windowStatus === 'overdue_cycle' || r.windowStatus === 'due_soon').length} due reorder signal(s), and ${dash.retentionRiskCustomers.length} risk-flagged account(s).`,
    priorityContacts,
    note: 'All suggested messages are drafts for human review and must be routed through the Unified Communication Engine respecting consent and Do Not Contact controls.',
  };
}
