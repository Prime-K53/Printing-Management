import React, { useCallback, useEffect, useState } from 'react';
import { Award, AlertTriangle, RefreshCw, ShieldCheck, Truck } from 'lucide-react';
import { biApi, SupplierPerformanceRow, SupplierPerformanceSummary } from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { EmptyState, InlineAlert, Panel, StatCard, StatusBadge } from '../common/ui';
import { AnimatedCounter } from '../animation';

const TIER_TONE: Record<SupplierPerformanceRow['tier'], 'success' | 'info' | 'warning' | 'danger' | 'neutral'> = {
  A: 'success',
  B: 'info',
  C: 'warning',
  D: 'danger',
  Unrated: 'neutral',
};

export const SupplierPerformancePanel: React.FC = () => {
  const { companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';

  const [tierFilter, setTierFilter] = useState<string>('all');
  const [data, setData] = useState<SupplierPerformanceSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await biApi.supplierPerformance();
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load supplier performance');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const rows = (data?.suppliers || []).filter(s =>
    tierFilter === 'all' ? true : s.tier === tierFilter
  );

  return (
    <div className="space-y-5">
      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      {(data?.summary.overduePoCount ?? 0) > 0 && (
        <InlineAlert tone="warning">
          <strong>Overdue Purchase Orders Detected:</strong> {data?.summary.overduePoCount} open purchase order(s) have passed their expected delivery date. Check Tier C/D suppliers below.
        </InlineAlert>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          animationIndex={0}
          label="Active Suppliers"
          value={<AnimatedCounter value={Number(data?.summary.totalActiveSuppliers ?? 0)} formatter={v => Math.round(v).toLocaleString()} />}
          hint={`${data?.summary.ratedSuppliers ?? 0} with PO/bill history`}
          icon={<Truck className="h-4 w-4" />}
          tone="blue"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={1}
          label="Average Score"
          value={
            data?.summary.averageScore !== null && data?.summary.averageScore !== undefined ? (
              <AnimatedCounter
                value={Number(data.summary.averageScore)}
                delayMs={70}
                formatter={v => `${Math.round(v)} / 100`}
              />
            ) : (
              '—'
            )
          }
          hint="40% on-time · 35% fill · 25% billing"
          icon={<Award className="h-4 w-4" />}
          tone="emerald"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={2}
          label="Preferred Suppliers"
          value={<AnimatedCounter value={Number(data?.summary.preferredCount ?? 0)} delayMs={140} formatter={v => Math.round(v).toLocaleString()} />}
          hint="Designated priority vendors"
          icon={<ShieldCheck className="h-4 w-4" />}
          tone="emerald"
          loading={loading && !data}
        />
        <StatCard
          animationIndex={3}
          label="At-Risk / Overdue"
          value={<AnimatedCounter value={Number(data?.summary.atRiskCount ?? 0)} delayMs={210} formatter={v => Math.round(v).toLocaleString()} />}
          hint={`${data?.summary.overduePoCount ?? 0} overdue PO(s)`}
          icon={<AlertTriangle className="h-4 w-4" />}
          tone={(data?.summary.atRiskCount ?? 0) > 0 ? 'rose' : 'neutral'}
          loading={loading && !data}
        />
      </div>

      <Panel
        title="Supplier Performance Scorecard"
        description="Deterministic 0–100 vendor rating computed from goods receipt timeliness, PO fulfillment completeness, billing accuracy, and open anomaly alerts."
        icon={<Award className="h-4 w-4 text-brand-600" />}
        actions={
          <div className="flex items-center gap-2">
            <select
              aria-label="Filter supplier tier"
              value={tierFilter}
              onChange={e => setTierFilter(e.target.value)}
              className="app-input w-auto py-1 text-xs"
            >
              <option value="all">All Tiers</option>
              <option value="A">Tier A (≥85)</option>
              <option value="B">Tier B (70–84)</option>
              <option value="C">Tier C (55–69)</option>
              <option value="D">Tier D (&lt;55)</option>
              <option value="Unrated">Unrated</option>
            </select>
            <button
              type="button"
              onClick={load}
              disabled={loading}
              className="btn btn-secondary py-1 text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        }
      >
        {rows.length === 0 ? (
          <EmptyState
            title="No suppliers match filter"
            description="Supplier scores populate as purchase orders, goods receipts, and bills are recorded."
            icon={<Truck className="h-6 w-6" />}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Supplier</th>
                  <th>Category</th>
                  <th className="text-right">POs</th>
                  <th className="text-right">PO Spend</th>
                  <th className="text-right">On-Time %</th>
                  <th className="text-right">Fulfillment %</th>
                  <th className="text-right">Billing Acc %</th>
                  <th className="text-right">Score</th>
                  <th>Tier</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(s => (
                  <tr key={s.vendorId}>
                    <td>
                      <div className="flex items-center gap-1.5 font-medium">
                        <span>{s.vendorName}</span>
                        {s.isPreferred && <StatusBadge tone="info">Preferred</StatusBadge>}
                        {s.anomalyFlags > 0 && (
                          <StatusBadge tone="warning">{s.anomalyFlags} alert</StatusBadge>
                        )}
                      </div>
                      <div className="font-mono text-2xs text-slate-400">
                        {s.vendorCode || `V-${s.vendorId}`} · Bal{' '}
                        {formatCurrency(Number(s.openBalance), currency)}
                      </div>
                    </td>
                    <td className="text-xs capitalize text-slate-500">{s.category}</td>
                    <td className="text-right font-mono tabular-nums">
                      {s.poCount}
                      {s.overduePoCount > 0 && (
                        <span className="ml-1 text-2xs text-rose-600">({s.overduePoCount} late)</span>
                      )}
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {formatCurrency(Number(s.totalPoValue), currency)}
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {s.onTimeDeliveryPct !== null ? `${s.onTimeDeliveryPct}%` : '—'}
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {s.fulfillmentRatePct !== null ? `${s.fulfillmentRatePct}%` : '—'}
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {s.billingAccuracyPct !== null ? `${s.billingAccuracyPct}%` : '—'}
                    </td>
                    <td className="text-right font-mono font-semibold tabular-nums">
                      {s.overallScore !== null ? s.overallScore.toFixed(1) : '—'}
                    </td>
                    <td>
                      <StatusBadge tone={TIER_TONE[s.tier]}>
                        {s.tier === 'Unrated' ? 'Unrated' : `Tier ${s.tier}`}
                      </StatusBadge>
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
