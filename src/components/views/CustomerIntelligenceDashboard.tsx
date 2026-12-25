import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Clock,
  ExternalLink,
  RefreshCw,
  Repeat,
  ShieldAlert,
  Sparkles,
  TrendingDown,
  Users,
} from 'lucide-react';
import {
  customerIntelligenceApi,
  type AssistantResponse,
  type PortfolioIntelligenceDashboard,
  type SalesAssistantBrief,
} from '../../services/customerIntelligenceApi';
import { openCustomerRecord, openViewTabTarget } from '../../services/recordNavigation';
import { formatCurrency } from '../../utils/currency';
import { useAuth } from '../../context/AuthContext';
import { useAccounting } from '../../context/AccountingContext';
import { Button, InlineAlert, LoadingState, StatusBadge } from '../common/ui';

export const CustomerIntelligenceDashboard: React.FC = () => {
  const { activeCompany, companies, hasPermission } = useAuth();
  const { setCurrentView } = useAccounting();
  const activeCompanyMeta = companies.find(c => c.id === activeCompany?.id);
  const currency = activeCompanyMeta?.baseCurrency || activeCompanyMeta?.currencySymbol || 'MWK';
  const canUseAi = hasPermission('ai:read');

  const navigateToCustomer360 = useCallback(
    (customerId: number) => {
      openViewTabTarget({ view: 'customers', tab: 'intelligence_360' });
      openCustomerRecord(customerId);
      setCurrentView('customers');
    },
    [setCurrentView]
  );

  const [data, setData] = useState<PortfolioIntelligenceDashboard | null>(null);
  const [salesBrief, setSalesBrief] = useState<SalesAssistantBrief | null>(null);
  const [mgmtSummary, setMgmtSummary] = useState<AssistantResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAi, setBusyAi] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [inactiveDays, setInactiveDays] = useState(90);
  const [activeTab, setActiveTab] = useState<'overview' | 'profitability' | 'risks' | 'reorders' | 'opportunities' | 'followups'>('overview');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dash, brief] = await Promise.all([
        customerIntelligenceApi.getDashboard({
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          inactiveDays,
        }),
        customerIntelligenceApi.getSalesBrief({
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          inactiveDays,
        }).catch(() => null),
      ]);
      setData(dash);
      setSalesBrief(brief);
    } catch (err: any) {
      setError(err?.message || 'Failed to load Customer Intelligence dashboard.');
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, inactiveDays]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleGenerateMgmtSummary = async () => {
    setBusyAi(true);
    setError(null);
    try {
      const res = await customerIntelligenceApi.askManagementSummary({
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        inactiveDays,
      });
      setMgmtSummary(res);
    } catch (err: any) {
      setError(err?.message || 'Could not generate management summary.');
    } finally {
      setBusyAi(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="p-8">
        <LoadingState label="Aggregating portfolio intelligence from authoritative ERP ledgers..." />
      </div>
    );
  }

  const kpis = data?.kpis;
  const hd = kpis?.healthDistribution;
  const totalDist = Math.max(1, kpis?.totalCustomers ?? 1);

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 p-4 md:p-6 text-xs">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900 dark:text-white">
            <Users className="h-5 w-5 text-[#0f4c4a]" /> Customer Intelligence &amp; Retention
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Authoritative profitability, explainable health scoring, reorder radar, and retention risk signals sourced from live ERP records.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} aria-label="From date" className="app-input h-8 w-36 text-xs" />
          <span className="text-slate-400">to</span>
          <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} aria-label="To date" className="app-input h-8 w-36 text-xs" />
          {(dateFrom || dateTo) && (
            <Button type="button" variant="ghost" size="sm" onClick={() => { setDateFrom(''); setDateTo(''); }}>
              Clear
            </Button>
          )}
          <select
            value={inactiveDays}
            onChange={e => setInactiveDays(Number(e.target.value))}
            aria-label="Inactivity threshold"
            className="app-input h-8 w-32 text-xs"
          >
            <option value={60}>Inactive ≥60d</option>
            <option value={90}>Inactive ≥90d</option>
            <option value={120}>Inactive ≥120d</option>
            <option value={180}>Inactive ≥180d</option>
          </select>
          <Button type="button" variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </Button>
          {canUseAi && (
            <Button type="button" variant="primary" size="sm" onClick={() => void handleGenerateMgmtSummary()} disabled={busyAi}>
              <Sparkles className="h-3.5 w-3.5" /> {busyAi ? 'Summarizing...' : 'Management Brief'}
            </Button>
          )}
        </div>
      </div>

      {error && <InlineAlert tone="error" onDismiss={() => setError(null)}>{error}</InlineAlert>}

      {/* KPI Strip */}
      {kpis && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Portfolio Customers</div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums">{kpis.totalCustomers}</div>
            <div className="text-[11px] text-slate-500">{kpis.activeCustomers} active · {kpis.inactiveCustomers} inactive</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Net Revenue (ex-tax)</div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums text-[#0f4c4a] dark:text-teal-300">
              {formatCurrency(kpis.totalNetRevenue, currency)}
            </div>
            <div className="text-[11px] text-slate-500">Top 3 concentration: {kpis.concentration.top3SharePct ?? 0}%</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Gross Profit ({kpis.portfolioCostStatus})</div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums">
              {kpis.grossProfit !== null ? formatCurrency(kpis.grossProfit, currency) : 'Withheld'}
            </div>
            <div className="text-[11px] text-slate-500">
              {kpis.grossMarginPct !== null ? `${kpis.grossMarginPct}% · ` : ''}Coverage: {kpis.costCoveragePct}%
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Overdue AR Exposure</div>
            <div className={`mt-1 font-mono text-xl font-bold tabular-nums ${kpis.totalOverdueExposure > 0 ? 'text-rose-600' : ''}`}>
              {formatCurrency(kpis.totalOverdueExposure, currency)}
            </div>
            <div className="text-[11px] text-slate-500">Total AR: {formatCurrency(kpis.totalOutstandingReceivables, currency)}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Open Follow-ups</div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums">{kpis.openFollowUpsCount}</div>
            <div className={`text-[11px] ${kpis.overdueFollowUpsCount > 0 ? 'font-semibold text-rose-600' : 'text-slate-500'}`}>
              {kpis.overdueFollowUpsCount} overdue
            </div>
          </div>
        </div>
      )}

      {/* Health Distribution Bar */}
      {hd && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-slate-800 dark:text-slate-100">Customer Health Distribution</span>
            <span className="text-[11px] text-slate-500">
              Latest invoice: {data?.sourceDataFreshness.latestInvoiceDate || '—'} · Latest payment: {data?.sourceDataFreshness.latestPaymentDate || '—'}
            </span>
          </div>
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            <div style={{ width: `${(hd.healthy / totalDist) * 100}%` }} className="bg-emerald-500" title={`Healthy: ${hd.healthy}`} />
            <div style={{ width: `${(hd.watch / totalDist) * 100}%` }} className="bg-amber-400" title={`Watch: ${hd.watch}`} />
            <div style={{ width: `${(hd.at_risk / totalDist) * 100}%` }} className="bg-orange-500" title={`At risk: ${hd.at_risk}`} />
            <div style={{ width: `${(hd.critical / totalDist) * 100}%` }} className="bg-rose-600" title={`Critical: ${hd.critical}`} />
            <div style={{ width: `${(hd.insufficient_data / totalDist) * 100}%` }} className="bg-slate-300 dark:bg-slate-600" title={`Insufficient data: ${hd.insufficient_data}`} />
          </div>
          <div className="mt-2 flex flex-wrap gap-4 text-[11px] text-slate-600 dark:text-slate-300">
            <span><strong className="text-emerald-700 dark:text-emerald-400">{hd.healthy}</strong> Healthy</span>
            <span><strong className="text-amber-700 dark:text-amber-400">{hd.watch}</strong> Watch</span>
            <span><strong className="text-orange-700 dark:text-orange-400">{hd.at_risk}</strong> At Risk</span>
            <span><strong className="text-rose-700 dark:text-rose-400">{hd.critical}</strong> Critical</span>
            <span><strong>{hd.insufficient_data}</strong> Insufficient Data</span>
          </div>
        </div>
      )}

      {/* Management Intelligence Brief */}
      {mgmtSummary && (
        <div className="space-y-2 rounded-xl border border-[#0f4c4a]/25 bg-teal-50/30 p-4 dark:border-teal-800 dark:bg-teal-950/20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-bold text-[#0f4c4a] dark:text-teal-300">
              <Sparkles className="h-4 w-4" /> Prime Intelligence — Management Brief
            </span>
            <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
              <span>Trace: {mgmtSummary.traceRef}</span>
              {mgmtSummary.rejectedClaims.length > 0 && (
                <span className="inline-flex items-center gap-1 font-semibold text-rose-600">
                  <AlertTriangle className="h-3 w-3" /> {mgmtSummary.rejectedClaims.length} unsupported claim(s) flagged
                </span>
              )}
              <StatusBadge tone={mgmtSummary.aiSource === 'llm' ? 'info' : 'neutral'}>
                {mgmtSummary.aiSource === 'llm' ? 'LLM (Grounded)' : 'Deterministic Fallback'}
              </StatusBadge>
            </div>
          </div>
          <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-800 dark:text-slate-100">
            {mgmtSummary.answer}
          </pre>
          {mgmtSummary.limitations && mgmtSummary.limitations.length > 0 && (
            <div className="rounded border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-[10px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
              <strong>Data limitations:</strong> {mgmtSummary.limitations.join(' ')}
            </div>
          )}
          {mgmtSummary.evidence.length > 0 && (
            <div className="flex flex-wrap gap-2 text-[10px] text-slate-500">
              {mgmtSummary.evidence.map((ev, i) => (
                <span key={i} className="rounded border border-slate-200 bg-white px-2 py-0.5 dark:border-slate-700 dark:bg-slate-900">
                  <strong>{ev.reference}:</strong> {ev.detail}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Section Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-700">
        {([
          ['overview', 'Portfolio Overview'],
          ['profitability', 'Profitability'],
          ['risks', `Risk Radar (${data?.riskRadar.length ?? 0})`],
          ['reorders', `Reorder Radar (${data?.reorderRadar.length ?? 0})`],
          ['opportunities', `Opportunities (${data?.opportunityRadar.length ?? 0})`],
          ['followups', `Follow-ups (${data?.followUpsNeedingAttention.length ?? 0})`],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`px-3.5 py-2 text-xs font-semibold transition-colors border-b-2 ${
              activeTab === id
                ? 'border-[#0f4c4a] text-[#0f4c4a] dark:border-teal-400 dark:text-teal-300'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Overview Tab */}
      {activeTab === 'overview' && data && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
            <h2 className="mb-2 font-bold text-slate-900 dark:text-white">Top Customers by Net Revenue</h2>
            <table className="w-full text-left text-[11px]">
              <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-700">
                <tr>
                  <th className="py-1.5">Customer</th>
                  <th className="py-1.5 text-right">Net Revenue</th>
                  <th className="py-1.5 text-right">Overdue</th>
                  <th className="py-1.5 pl-2">Health</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.topCustomersByRevenue.map(row => (
                  <tr key={row.customerId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-1.5">
                      <button
                        type="button"
                        onClick={() => navigateToCustomer360(row.customerId)}
                        className="inline-flex items-center gap-1 font-semibold text-[#0f4c4a] hover:underline dark:text-teal-300"
                      >
                        {row.customerName} <ExternalLink className="h-3 w-3" />
                      </button>
                    </td>
                    <td className="py-1.5 text-right font-mono tabular-nums">{formatCurrency(row.netRevenue, currency)}</td>
                    <td className={`py-1.5 text-right font-mono tabular-nums ${row.overdueBalance > 0 ? 'text-rose-600' : ''}`}>
                      {formatCurrency(row.overdueBalance, currency)}
                    </td>
                    <td className="py-1.5 pl-2">
                      <StatusBadge tone={row.healthBand === 'healthy' ? 'success' : row.healthBand === 'watch' ? 'warning' : row.healthBand === 'insufficient_data' ? 'neutral' : 'danger'}>
                        {row.healthScore !== null ? `${row.healthScore}` : 'N/A'}
                      </StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
            <h2 className="mb-2 flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
              <TrendingDown className="h-4 w-4 text-rose-600" /> Declining &amp; Retention Risk Accounts
            </h2>
            {data.retentionRiskCustomers.length === 0 ? (
              <p className="py-4 text-center text-slate-500">No customers flagged with retention risk signals.</p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.retentionRiskCustomers.slice(0, 8).map(row => (
                  <div key={row.customerId} className="flex items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => navigateToCustomer360(row.customerId)}
                        className="font-semibold text-[#0f4c4a] hover:underline dark:text-teal-300"
                      >
                        {row.customerName}
                      </button>
                      <div className="truncate text-[11px] text-slate-500">{row.topRiskReason || 'Flagged by health scoring'}</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {row.riskDomains.map(d => (
                        <StatusBadge key={d} tone={d === 'financial' ? 'danger' : 'warning'}>{d}</StatusBadge>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Top Customers by Profit */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
            <h2 className="mb-2 flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
              <BarChart3 className="h-4 w-4 text-[#0f4c4a]" /> Top Customers by Gross Profit
            </h2>
            {!data.costAccessGranted ? (
              <p className="py-4 text-center text-slate-500">Requires estimates:read_costs permission to view profitability.</p>
            ) : data.topCustomersByProfit.length === 0 ? (
              <p className="py-4 text-center text-slate-500">No customers with recorded cost data yet.</p>
            ) : (
              <table className="w-full text-left text-[11px]">
                <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-700">
                  <tr>
                    <th className="py-1.5">Customer</th>
                    <th className="py-1.5 text-right">Gross Profit</th>
                    <th className="py-1.5 text-right">Margin</th>
                    <th className="py-1.5 pl-2">Basis</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.topCustomersByProfit.map(row => (
                    <tr key={row.customerId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-1.5">
                        <button
                          type="button"
                          onClick={() => navigateToCustomer360(row.customerId)}
                          className="inline-flex items-center gap-1 font-semibold text-[#0f4c4a] hover:underline dark:text-teal-300"
                        >
                          {row.customerName} <ExternalLink className="h-3 w-3" />
                        </button>
                      </td>
                      <td className="py-1.5 text-right font-mono tabular-nums">
                        {row.grossProfit !== null ? formatCurrency(row.grossProfit, currency) : '—'}
                      </td>
                      <td className="py-1.5 text-right font-mono tabular-nums">
                        {row.grossMarginPct !== null ? `${row.grossMarginPct}%` : '—'}
                      </td>
                      <td className="py-1.5 pl-2 capitalize text-slate-500">{row.costStatus}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Overdue Customer Exposure */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
            <h2 className="mb-2 flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
              <AlertTriangle className="h-4 w-4 text-rose-600" /> Overdue Customer Exposure
            </h2>
            {data.overdueExposureCustomers.length === 0 ? (
              <p className="py-4 text-center text-slate-500">No customers currently have overdue balances.</p>
            ) : (
              <table className="w-full text-left text-[11px]">
                <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-700">
                  <tr>
                    <th className="py-1.5">Customer</th>
                    <th className="py-1.5 text-right">Overdue</th>
                    <th className="py-1.5 text-right">Total AR</th>
                    <th className="py-1.5 pl-2">Reliability</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.overdueExposureCustomers.slice(0, 8).map(row => (
                    <tr key={row.customerId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-1.5">
                        <button
                          type="button"
                          onClick={() => navigateToCustomer360(row.customerId)}
                          className="font-semibold text-[#0f4c4a] hover:underline dark:text-teal-300"
                        >
                          {row.customerName}
                        </button>
                      </td>
                      <td className="py-1.5 text-right font-mono font-bold tabular-nums text-rose-600">
                        {formatCurrency(row.overdueBalance, currency)}
                      </td>
                      <td className="py-1.5 text-right font-mono tabular-nums">
                        {formatCurrency(row.outstandingReceivables, currency)}
                      </td>
                      <td className="py-1.5 pl-2 capitalize text-slate-500">{row.paymentReliability.replace('_', ' ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {salesBrief && salesBrief.priorityContacts.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 lg:col-span-2 dark:border-slate-700 dark:bg-slate-900">
              <h2 className="mb-2 flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                <Sparkles className="h-4 w-4 text-[#0f4c4a]" /> Sales Assistant Priority Call List
              </h2>
              <p className="mb-2 text-[11px] text-slate-500">{salesBrief.summary}</p>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
                {salesBrief.priorityContacts.slice(0, 6).map((c, idx) => (
                  <div key={idx} className="rounded-lg border border-slate-200 p-2.5 text-[11px] dark:border-slate-700">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => navigateToCustomer360(c.customerId)}
                        className="truncate font-bold text-[#0f4c4a] hover:underline dark:text-teal-300"
                      >
                        {c.customerName}
                      </button>
                      <StatusBadge tone={c.priority === 'high' ? 'warning' : 'info'}>{c.priority}</StatusBadge>
                    </div>
                    <div className="mt-0.5 font-medium text-slate-800 dark:text-slate-200">{c.headline}</div>
                    <div className="mt-0.5 text-[10px] text-slate-500">{c.evidence}</div>
                    {c.doNotContact && (
                      <div className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-rose-600">
                        <AlertTriangle className="h-3 w-3" /> Do Not Contact
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Profitability Tab */}
      {activeTab === 'profitability' && data && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
              <BarChart3 className="h-4 w-4 text-[#0f4c4a]" /> Customer Profitability Breakdown
            </h2>
            <span className="text-[11px] text-slate-500">
              Basis: {data.kpis.portfolioCostStatus} · Coverage: {data.kpis.costCoveragePct}%
            </span>
          </div>
          {!data.costAccessGranted ? (
            <InlineAlert tone="info">Internal cost &amp; profit margin breakdown requires estimates:read_costs permission.</InlineAlert>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[11px]">
                <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-700">
                  <tr>
                    <th className="py-2">Customer</th>
                    <th className="py-2 text-right">Net Revenue</th>
                    <th className="py-2 text-right">Gross Profit</th>
                    <th className="py-2 text-right">Margin</th>
                    <th className="py-2 text-right">Coverage</th>
                    <th className="py-2 pl-2">Cost Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.allCustomers.map(row => (
                    <tr key={row.customerId}>
                      <td className="py-2">
                        <button onClick={() => navigateToCustomer360(row.customerId)} className="font-semibold text-[#0f4c4a] hover:underline dark:text-teal-300">
                          {row.customerName}
                        </button>
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums">{formatCurrency(row.netRevenue, currency)}</td>
                      <td className="py-2 text-right font-mono tabular-nums">{row.grossProfit !== null ? formatCurrency(row.grossProfit, currency) : 'Withheld'}</td>
                      <td className="py-2 text-right font-mono tabular-nums">{row.grossMarginPct !== null ? `${row.grossMarginPct}%` : '—'}</td>
                      <td className="py-2 text-right font-mono tabular-nums">{row.costCoveragePct}%</td>
                      <td className="py-2 pl-2 capitalize">{row.costStatus}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Risk Radar Tab */}
      {activeTab === 'risks' && data && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <h2 className="mb-3 flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
            <ShieldAlert className="h-4 w-4 text-rose-600" /> Separated Commercial, Financial &amp; Service Risks
          </h2>
          {data.riskRadar.length === 0 ? (
            <p className="py-4 text-center text-slate-500">No active customer risk signals.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.riskRadar.map(r => (
                <div key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5 text-[11px]">
                  <div className="min-w-0">
                    <button onClick={() => navigateToCustomer360(r.customerId)} className="font-bold text-[#0f4c4a] hover:underline dark:text-teal-300">
                      {r.customerName}
                    </button>
                    <div className="font-semibold text-slate-900 dark:text-white">{r.title}</div>
                    <div className="text-slate-500">{r.evidence}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge tone={r.domain === 'financial' ? 'danger' : r.domain === 'service' ? 'info' : 'warning'}>
                      {r.domain}
                    </StatusBadge>
                    <StatusBadge tone={r.severity === 'critical' || r.severity === 'high' ? 'danger' : 'warning'}>
                      {r.severity}
                    </StatusBadge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Reorder Radar Tab */}
      {activeTab === 'reorders' && data && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <h2 className="mb-3 flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
            <Repeat className="h-4 w-4 text-sky-600" /> Predictive Reorder Radar (Signals Only — Not Guaranteed)
          </h2>
          {data.reorderRadar.length === 0 ? (
            <p className="py-4 text-center text-slate-500">No upcoming or overdue reorder cycles detected yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[11px]">
                <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-700">
                  <tr>
                    <th className="py-2">Customer</th>
                    <th className="py-2">Product</th>
                    <th className="py-2">Window</th>
                    <th className="py-2">Status</th>
                    <th className="py-2">Confidence</th>
                    <th className="py-2">Evidence</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.reorderRadar.map(r => (
                    <tr key={r.id}>
                      <td className="py-2">
                        <button onClick={() => navigateToCustomer360(r.customerId)} className="font-semibold text-[#0f4c4a] hover:underline dark:text-teal-300">
                          {r.customerName}
                        </button>
                      </td>
                      <td className="py-2 font-medium">{r.productLabel}</td>
                      <td className="py-2 font-mono">{r.expectedReorderWindow.from} → {r.expectedReorderWindow.to}</td>
                      <td className="py-2"><StatusBadge tone={r.windowStatus === 'overdue_cycle' ? 'warning' : 'info'}>{r.windowStatus.replace('_', ' ')}</StatusBadge></td>
                      <td className="py-2 capitalize">{r.confidence}</td>
                      <td className="py-2 text-slate-500">{r.evidence}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Opportunities Tab */}
      {activeTab === 'opportunities' && data && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <h2 className="mb-3 flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
            <Activity className="h-4 w-4 text-[#0f4c4a]" /> Evidence-Backed Opportunity Radar
          </h2>
          {data.opportunityRadar.length === 0 ? (
            <p className="py-4 text-center text-slate-500">No opportunities detected from current ERP evidence.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.opportunityRadar.map(o => (
                <div key={o.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5 text-[11px]">
                  <div>
                    <button onClick={() => navigateToCustomer360(o.customerId)} className="font-bold text-[#0f4c4a] hover:underline dark:text-teal-300">
                      {o.customerName}
                    </button>
                    <div className="font-semibold text-slate-900 dark:text-white">{o.title}</div>
                    <div className="text-slate-500">{o.evidence} — {o.suggestedAction}</div>
                  </div>
                  <div className="text-right">
                    {o.estimatedValue !== null && (
                      <div className="font-mono font-bold text-[#0f4c4a] dark:text-teal-300">
                        {formatCurrency(o.estimatedValue, currency)}
                      </div>
                    )}
                    <StatusBadge tone={o.priority === 'high' ? 'warning' : 'info'}>{o.priority}</StatusBadge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Follow-ups Tab */}
      {activeTab === 'followups' && data && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
          <h2 className="mb-3 flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
            <Clock className="h-4 w-4 text-[#0f4c4a]" /> Follow-ups Requiring Attention
          </h2>
          {data.followUpsNeedingAttention.length === 0 ? (
            <p className="py-4 text-center text-slate-500">No open follow-up reminders requiring attention.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.followUpsNeedingAttention.map(f => (
                <div key={f.id} className="flex items-center justify-between gap-2 py-2 text-[11px]">
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-white">{f.title}</div>
                    <div className="text-slate-500">
                      {f.customerName && f.customerId ? (
                        <button onClick={() => navigateToCustomer360(f.customerId!)} className="font-medium text-[#0f4c4a] hover:underline dark:text-teal-300">
                          {f.customerName}
                        </button>
                      ) : 'General'}
                      {f.assignedToUsername ? ` • @${f.assignedToUsername}` : ''}
                      {f.dueDate ? ` • Due ${f.dueDate}` : ''}
                    </div>
                  </div>
                  <StatusBadge tone={f.isOverdue ? 'danger' : 'warning'}>{f.isOverdue ? 'overdue' : f.status}</StatusBadge>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {/* KPI Definitions & Data Sources */}
      {kpis?.kpiDefinitions && (
        <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400">
          <div className="mb-1 font-semibold text-slate-700 dark:text-slate-300">KPI Definitions &amp; Authoritative Data Sources</div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
            {Object.entries(kpis.kpiDefinitions).map(([k, desc]) => (
              <div key={k}>
                <span className="font-semibold capitalize">{k.replace(/([A-Z])/g, ' $1')}:</span> {desc}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
