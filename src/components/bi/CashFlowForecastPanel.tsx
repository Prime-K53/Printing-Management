import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Landmark,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import { biApi, EnhancedCashFlowForecast } from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { EmptyState, InlineAlert, Panel, StatCard, StatusBadge } from '../common/ui';
import { motion, useReducedMotion } from 'motion/react';
import { AnimatedCounter, AnimatedSvgBar, EASE_OUT_EXPO, isTestEnvironment, MOTION_DURATIONS } from '../animation';

export const CashFlowForecastPanel: React.FC = () => {
  const { companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';

  const [horizonDays, setHorizonDays] = useState<number>(90);
  const [collectionRatePct, setCollectionRatePct] = useState<number>(100);
  const [data, setData] = useState<EnhancedCashFlowForecast | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [directionFilter, setDirectionFilter] = useState<'all' | 'inflow' | 'outflow'>('all');
  const [hoveredWeek, setHoveredWeek] = useState<number | null>(null);
  const prefersReducedMotion = useReducedMotion();
  const skipAnimation = Boolean(prefersReducedMotion) || isTestEnvironment();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res =
        collectionRatePct === 100
          ? await biApi.cashFlowForecast(horizonDays)
          : await biApi.cashFlowForecast(horizonDays, collectionRatePct);
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load cash-flow forecast');
    } finally {
      setLoading(false);
    }
  }, [horizonDays, collectionRatePct]);

  useEffect(() => {
    load();
  }, [load]);

  const weekly = data?.weeklyProjection || [];
  const maxBar = Math.max(
    1,
    ...weekly.flatMap(w => [Number(w.expectedInflowsWeighted), Number(w.expectedOutflows)])
  );
  const cashValues = weekly.map(w => Number(w.projectedCashWeighted));
  const minCash = Math.min(0, Number(data?.openingCash || 0), ...cashValues);
  const maxCash = Math.max(1, Number(data?.openingCash || 0), ...cashValues);
  const cashRange = Math.max(1, maxCash - minCash);

  const filteredItems = (data?.upcomingItems || []).filter(it =>
    directionFilter === 'all' ? true : it.direction === directionFilter
  );

  const chartW = 760;
  const chartH = 220;
  const padL = 16;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const linePoints = weekly
    .map((w, idx) => {
      const x = weekly.length <= 1 ? padL + plotW / 2 : padL + (idx / (weekly.length - 1)) * plotW;
      const y = padT + plotH - ((Number(w.projectedCashWeighted) - minCash) / cashRange) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <div className="space-y-5">
      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      {data?.cashShortfallRisk && (
        <InlineAlert tone="warning">
          <strong>Projected Cash Shortfall:</strong> Weighted cash balance is projected to dip to{' '}
          <strong className="font-mono">{formatCurrency(Number(data.lowestProjectedCash), currency)}</strong>{' '}
          by <span className="font-mono">{data.lowestProjectedDate}</span>. Review overdue receivables and upcoming supplier payments below.
        </InlineAlert>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          animationIndex={0}
          label="Opening Bank Cash"
          value={<AnimatedCounter value={Number(data?.openingCash || 0)} formatter={v => formatCurrency(v, currency)} />}
          hint={`${data?.bankAccounts.length ?? 0} active bank accounts`}
          icon={<Landmark className="h-4 w-4" />}
          tone="blue"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={1}
          label={`Expected Receipts (${horizonDays}d)`}
          value={<AnimatedCounter value={Number(data?.totalExpectedInflowsWeighted || 0)} delayMs={55} formatter={v => formatCurrency(v, currency)} />}
          hint={`Gross ${formatCurrency(Number(data?.totalExpectedInflowsGross || 0), currency)} (collection-weighted)`}
          icon={<ArrowDownLeft className="h-4 w-4" />}
          tone="emerald"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={2}
          label={`Expected Payments (${horizonDays}d)`}
          value={<AnimatedCounter value={Number(data?.totalExpectedOutflows || 0)} delayMs={110} formatter={v => formatCurrency(v, currency)} />}
          hint={`Payroll est. ${formatCurrency(Number(data?.estimatedMonthlyPayroll || 0), currency)}/mo`}
          icon={<ArrowUpRight className="h-4 w-4" />}
          tone="amber"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={3}
          label={`Projected Ending Cash (${horizonDays}d)`}
          value={<AnimatedCounter value={Number(data?.projectedEndingCash || 0)} delayMs={165} formatter={v => formatCurrency(v, currency)} />}
          hint={`Net flow ${formatCurrency(Number(data?.projectedNetCashFlow || 0), currency)}`}
          icon={data?.cashShortfallRisk ? <AlertTriangle className="h-4 w-4" /> : <Wallet className="h-4 w-4" />}
          tone={data?.cashShortfallRisk ? 'rose' : 'emerald'}
          loading={loading && !data}
        />
      </div>

      <Panel
        title="Weekly Cash-Flow Projection"
        description="Deterministic projection from open AR invoices (ageing-weighted), confirmed sales orders, active contract milestones, open AP bills, open PO commitments, and recurring payroll."
        icon={<Wallet className="h-4 w-4 text-brand-600" />}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Collection rate assumption"
              value={collectionRatePct}
              onChange={e => setCollectionRatePct(Number(e.target.value))}
              className="h-8 w-full rounded-lg border border-slate-300/80 bg-white px-2.5 text-xs font-medium text-slate-800 shadow-2xs outline-none transition focus:border-[#0f4c4a] focus:ring-2 focus:ring-[#0f4c4a]/15 dark:border-white/10 dark:bg-slate-900 dark:text-slate-100 sm:w-auto"
            >
              <option value={100}>100% Ageing-Weighted</option>
              <option value={85}>85% Conservative</option>
              <option value={70}>70% Stress Test</option>
              <option value={50}>50% Severe Stress</option>
            </select>
            <select
              aria-label="Forecast horizon"
              value={horizonDays}
              onChange={e => setHorizonDays(Number(e.target.value))}
              className="h-8 w-full rounded-lg border border-slate-300/80 bg-white px-2.5 text-xs font-medium text-slate-800 shadow-2xs outline-none transition focus:border-[#0f4c4a] focus:ring-2 focus:ring-[#0f4c4a]/15 dark:border-white/10 dark:bg-slate-900 dark:text-slate-100 sm:w-auto"
            >
              <option value={30}>30 Days</option>
              <option value={60}>60 Days</option>
              <option value={90}>90 Days</option>
              <option value={180}>180 Days</option>
            </select>
            <button
              type="button"
              onClick={load}
              disabled={loading}
              className="btn btn-secondary h-8 py-0 text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        }
      >
        {(data?.liquidBreakdown || data?.customerAdvancesLiabilityDisclosure) && (
          <div className="mb-4 grid grid-cols-1 gap-3 rounded-lg border border-slate-200/70 bg-[#faf8f4] p-3 text-xs dark:border-white/[0.06] dark:bg-white/[0.03] sm:grid-cols-2 lg:grid-cols-4">
            {data.liquidBreakdown && (
              <>
                <div>
                  <span className="text-[10px] font-semibold uppercase text-slate-500">Cash on Hand</span>
                  <div className="font-mono font-bold tabular-nums">{formatCurrency(Number(data.liquidBreakdown.cash), currency)}</div>
                </div>
                <div>
                  <span className="text-[10px] font-semibold uppercase text-slate-500">Bank Accounts</span>
                  <div className="font-mono font-bold tabular-nums">{formatCurrency(Number(data.liquidBreakdown.bank), currency)}</div>
                </div>
                <div>
                  <span className="text-[10px] font-semibold uppercase text-slate-500">Mobile Money</span>
                  <div className="font-mono font-bold tabular-nums">{formatCurrency(Number(data.liquidBreakdown.mobileMoney), currency)}</div>
                </div>
              </>
            )}
            {data.customerAdvancesLiabilityDisclosure && (
              <div>
                <span className="text-[10px] font-semibold uppercase text-slate-500">Advances Liability (2320)</span>
                <div className="font-mono font-bold tabular-nums text-amber-700 dark:text-amber-400">
                  {formatCurrency(Number(data.customerAdvancesLiabilityDisclosure.unallocatedBalance), currency)}
                </div>
                <div className="text-[10px] text-slate-500">Excluded from revenue & inflows</div>
              </div>
            )}
          </div>
        )}
        {collectionRatePct < 100 && data?.adjustedProjectedEndingCash && (
          <div className="mb-4">
            <InlineAlert tone={data.adjustedCashShortfallRisk ? 'warning' : 'info'}>
              <strong>{collectionRatePct}% Collection Assumption:</strong> Adjusted inflows{' '}
              <span className="font-mono font-semibold">{formatCurrency(Number(data.adjustedExpectedInflows || 0), currency)}</span>{' '}
              · Adjusted ending balance{' '}
              <span className="font-mono font-semibold">{formatCurrency(Number(data.adjustedProjectedEndingCash), currency)}</span>{' '}
              (no journals or payments created).
            </InlineAlert>
          </div>
        )}
        {weekly.length === 0 ? (
          <EmptyState
            title="No cash-flow projection points"
            description="Add bank accounts, invoices, or bills to generate a weekly liquidity forecast."
            icon={<Wallet className="h-6 w-6" />}
          />
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
              <div className="flex flex-wrap items-center gap-4">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Weighted Inflows
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-rose-500" /> Expected Outflows
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-4 bg-brand-600" /> Projected Cash Balance
                </span>
              </div>
              {hoveredWeek !== null && weekly[hoveredWeek] && (
                <div className="font-mono text-xs text-slate-700 dark:text-slate-200">
                  Wk {weekly[hoveredWeek].weekIndex} ({weekly[hoveredWeek].weekStart}): In{' '}
                  {formatCurrency(Number(weekly[hoveredWeek].expectedInflowsWeighted), currency)} · Out{' '}
                  {formatCurrency(Number(weekly[hoveredWeek].expectedOutflows), currency)} · Bal{' '}
                  <strong>{formatCurrency(Number(weekly[hoveredWeek].projectedCashWeighted), currency)}</strong>
                </div>
              )}
            </div>

            <div className="w-full overflow-x-auto">
              <svg
                viewBox={`0 0 ${chartW} ${chartH}`}
                className="h-56 w-full min-w-[540px]"
                aria-label="Weekly Cash Flow Forecast Chart"
              >
                {weekly.map((w, idx) => {
                  const groupW = plotW / Math.max(1, weekly.length);
                  const cx = padL + idx * groupW + groupW / 2;
                  const barW = Math.max(4, Math.min(18, groupW * 0.28));
                  const inH = (Number(w.expectedInflowsWeighted) / maxBar) * (plotH * 0.65);
                  const outH = (Number(w.expectedOutflows) / maxBar) * (plotH * 0.65);
                  const baseY = padT + plotH;
                  return (
                    <g
                      key={w.weekStart}
                      onMouseEnter={() => setHoveredWeek(idx)}
                      onMouseLeave={() => setHoveredWeek(null)}
                      className="cursor-pointer"
                    >
                      <AnimatedSvgBar
                        index={idx}
                        x={cx - barW - 1}
                        y={baseY - inH}
                        width={barW}
                        height={Math.max(1, inH)}
                        rx={2}
                        className="fill-emerald-500/80"
                      />
                      <AnimatedSvgBar
                        index={idx + 1}
                        x={cx + 1}
                        y={baseY - outH}
                        width={barW}
                        height={Math.max(1, outH)}
                        rx={2}
                        className="fill-rose-500/80"
                      />
                      {(idx === 0 || idx === weekly.length - 1 || idx % 3 === 0) && (
                        <text
                          x={cx}
                          y={chartH - 6}
                          textAnchor="middle"
                          className="fill-slate-400 text-[10px] font-mono"
                        >
                          W{w.weekIndex}
                        </text>
                      )}
                    </g>
                  );
                })}
                {weekly.length > 1 &&
                  (skipAnimation ? (
                    <polyline
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      points={linePoints}
                      className="text-brand-600 dark:text-brand-400"
                    />
                  ) : (
                    <motion.polyline
                      key={`cf-line-${horizonDays}-${weekly.length}`}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      points={linePoints}
                      className="text-brand-600 dark:text-brand-400"
                      initial={{ pathLength: 0, opacity: 0.3 }}
                      animate={{ pathLength: 1, opacity: 1 }}
                      transition={{ duration: MOTION_DURATIONS.lineDraw, delay: 0.15, ease: EASE_OUT_EXPO }}
                    />
                  ))}
              </svg>
            </div>
          </div>
        )}
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Horizon Cash Buckets" description="Net cash timing across maturity windows.">
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Window</th>
                  <th className="text-right">Receipts (Weighted)</th>
                  <th className="text-right">Payments</th>
                  <th className="text-right">Net Flow</th>
                </tr>
              </thead>
              <tbody>
                {(data?.buckets || []).map(b => {
                  const net = Number(b.netCashFlow);
                  return (
                    <tr key={b.bucket}>
                      <td className="font-mono text-xs uppercase">{b.bucket}</td>
                      <td className="text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                        {formatCurrency(Number(b.expectedReceiptsWeighted), currency)}{' '}
                        <span className="text-2xs text-slate-400">({b.receiptCount})</span>
                      </td>
                      <td className="text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">
                        {formatCurrency(Number(b.expectedPayments), currency)}{' '}
                        <span className="text-2xs text-slate-400">({b.paymentCount})</span>
                      </td>
                      <td
                        className={`text-right font-mono font-semibold tabular-nums ${
                          net >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {formatCurrency(net, currency)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {data && (
            <div className="mt-3 flex flex-wrap gap-4 border-t border-slate-200 pt-3 text-xs text-slate-500 dark:border-white/[0.07]">
              <span>
                90d Inflow Run-Rate:{' '}
                <strong className="font-mono text-slate-800 dark:text-slate-200">
                  {formatCurrency(Number(data.historical90dInflowRunRatePerWeek), currency)}/wk
                </strong>
              </span>
              <span>
                90d Outflow Run-Rate:{' '}
                <strong className="font-mono text-slate-800 dark:text-slate-200">
                  {formatCurrency(Number(data.historical90dOutflowRunRatePerWeek), currency)}/wk
                </strong>
              </span>
            </div>
          )}
        </Panel>

        <Panel title="Opening Cash Accounts" description="Active Bank GL balances anchoring the forecast.">
          <div className="space-y-2">
            {(data?.bankAccounts || []).map(acc => (
              <div
                key={acc.accountId}
                className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs dark:bg-white/[0.04]"
              >
                <div>
                  <span className="font-mono text-slate-500">{acc.code}</span>{' '}
                  <span className="font-medium text-slate-800 dark:text-slate-100">{acc.name}</span>
                </div>
                <span className="font-mono font-semibold tabular-nums">
                  {formatCurrency(Number(acc.balance), currency)}
                </span>
              </div>
            ))}
            {(data?.bankAccounts || []).length === 0 && (
              <p className="py-4 text-center text-xs text-slate-500">No active bank accounts found.</p>
            )}
          </div>
        </Panel>
      </div>

      <Panel
        title="Expected Receipts & Payments Schedule"
        description="Upcoming invoices, confirmed sales orders, active contract milestones, supplier bills, POs, and payroll."
        actions={
          <select
            aria-label="Filter cash items"
            value={directionFilter}
            onChange={e => setDirectionFilter(e.target.value as any)}
            className="h-8 w-full rounded-lg border border-slate-300/80 bg-white px-2.5 text-xs font-medium text-slate-800 shadow-2xs outline-none transition focus:border-[#0f4c4a] focus:ring-2 focus:ring-[#0f4c4a]/15 dark:border-white/10 dark:bg-slate-900 dark:text-slate-100 sm:w-auto"
          >
            <option value="all">All items</option>
            <option value="inflow">Expected Receipts</option>
            <option value="outflow">Expected Payments</option>
          </select>
        }
      >
        {filteredItems.length === 0 ? (
          <EmptyState
            title="No scheduled cash movements"
            description="No open receipts or payments fall within this horizon."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Direction</th>
                  <th>Source</th>
                  <th>Reference</th>
                  <th>Counterparty</th>
                  <th>Due Date</th>
                  <th className="text-right">Confidence</th>
                  <th className="text-right">Weighted Amount</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((it, i) => (
                  <tr key={`${it.sourceType}-${it.reference}-${i}`}>
                    <td>
                      <StatusBadge tone={it.direction === 'inflow' ? 'success' : 'warning'}>
                        {it.direction === 'inflow' ? 'Receipt' : 'Payment'}
                      </StatusBadge>
                    </td>
                    <td className="text-xs uppercase text-slate-500">{it.sourceType.replace('_', ' ')}</td>
                    <td className="font-mono text-xs">{it.reference}</td>
                    <td>{it.counterparty}</td>
                    <td className="whitespace-nowrap font-mono text-xs text-slate-500">{it.dueDate}</td>
                    <td className="text-right font-mono text-xs tabular-nums">{it.confidencePct}%</td>
                    <td
                      className={`text-right font-mono font-semibold tabular-nums ${
                        it.direction === 'inflow'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {it.direction === 'inflow' ? '+' : '-'}
                      {formatCurrency(Number(it.weightedAmount), currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
};
