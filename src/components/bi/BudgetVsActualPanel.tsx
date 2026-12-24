import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download, RefreshCw, Target } from 'lucide-react';
import { biApi, BudgetVsActualIntelligence } from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { downloadSafeCsv } from '../../utils/csv';
import { EmptyState, InlineAlert, Panel, StatCard, StatusBadge } from '../common/ui';

export const BudgetVsActualPanel: React.FC = () => {
  const { companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const currentYear = new Date().getFullYear();

  const [fiscalYear, setFiscalYear] = useState<number>(currentYear);
  const [data, setData] = useState<BudgetVsActualIntelligence | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const res = await biApi.budgetVsActual({ fiscalYear, startMonth: 1, endMonth: 12 });
      setData(res);
    } catch (err: any) {
      if (err?.status === 403 || /403|permission|forbidden/i.test(err?.message || '')) {
        setForbidden(true);
      } else {
        setError(err?.message || 'Failed to load budget vs actual performance');
      }
    } finally {
      setLoading(false);
    }
  }, [fiscalYear]);

  useEffect(() => {
    load();
  }, [load]);

  const exportCsv = () => {
    if (!data) return;
    downloadSafeCsv(
      `prime-budget-vs-actual-${data.fiscalYear}.csv`,
      ['Code', 'Account', 'Type', 'Budget', 'Actual', 'Variance', 'Variance %', 'Utilization %', 'Flag'],
      data.lines.map(l => [
        l.code,
        l.name,
        l.accountType,
        l.budget,
        l.actual,
        l.variance,
        l.variancePct ?? 'N/A',
        l.utilizationPct ?? 'N/A',
        l.exceptionFlag,
      ])
    );
  };

  if (forbidden) {
    return (
      <InlineAlert tone="warning">
        Your role does not include <code>budgets:read</code> permission. Contact an Administrator or Accountant to review approved budget-vs-actual statements.
      </InlineAlert>
    );
  }

  return (
    <div className="space-y-5">
      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      {data && <InlineAlert tone="info">{data.branchBudgetScopeNote}</InlineAlert>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Revenue (Actual / Budget)"
          value={formatCurrency(data?.summary.actualRevenue || 0, currency)}
          hint={`Budget ${formatCurrency(data?.summary.budgetedRevenue || 0, currency)}${data?.summary.revenueVariancePct ? ` (${data.summary.revenueVariancePct}%)` : ''}`}
          icon={<Target className="h-4 w-4" />}
          tone="emerald"
          loading={loading && !data}
        />
        <StatCard
          label="Expenses (Actual / Budget)"
          value={formatCurrency(data?.summary.actualExpenses || 0, currency)}
          hint={`Budget ${formatCurrency(data?.summary.budgetedExpenses || 0, currency)}${data?.summary.utilizationPct ? ` · ${data.summary.utilizationPct}% used` : ''}`}
          icon={<Target className="h-4 w-4" />}
          tone="amber"
          loading={loading && !data}
        />
        <StatCard
          label="Gross Profit (Actual / Bud.)"
          value={formatCurrency(data?.summary.actualGrossProfit || 0, currency)}
          hint={`Budget ${formatCurrency(data?.summary.budgetedGrossProfit || 0, currency)}`}
          icon={<Target className="h-4 w-4" />}
          tone="blue"
          loading={loading && !data}
        />
        <StatCard
          label="Operating Profit (Actual / Bud.)"
          value={formatCurrency(data?.summary.actualOperatingProfit || 0, currency)}
          hint={`Budget ${formatCurrency(data?.summary.budgetedOperatingProfit || 0, currency)}`}
          icon={<Target className="h-4 w-4" />}
          tone={(data?.summary.actualOperatingProfit || 0) >= 0 ? 'emerald' : 'rose'}
          loading={loading && !data}
        />
      </div>

      {data && data.exceptions.length > 0 && (
        <Panel title="Budget Exception Flags" icon={<AlertTriangle className="h-4 w-4 text-amber-600" />}>
          <div className="space-y-2 text-xs">
            {data.exceptions.map((ex, i) => (
              <div key={`${ex.code}-${ex.accountName}-${i}`} className="flex flex-wrap items-center justify-between gap-2 rounded bg-amber-50 px-3 py-2 dark:bg-amber-950/30">
                <div>
                  <span className="font-semibold">{ex.accountName}:</span> {ex.message}
                </div>
                <StatusBadge tone={ex.severity === 'critical' ? 'danger' : 'warning'}>
                  {ex.code.replace('_', ' ')}
                </StatusBadge>
              </div>
            ))}
          </div>
        </Panel>
      )}

      <Panel
        title="Budget vs Actual Performance (Accrual Basis)"
        description="Compares posted GL accrual actuals against approved company budgets."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Fiscal year"
              value={fiscalYear}
              onChange={e => setFiscalYear(Number(e.target.value))}
              className="app-input w-auto py-1 text-xs"
            >
              {[currentYear - 1, currentYear, currentYear + 1].map(y => (
                <option key={y} value={y}>
                  FY {y}
                </option>
              ))}
            </select>
            <button type="button" onClick={exportCsv} disabled={!data?.lines.length} className="btn btn-secondary py-1 text-xs">
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
            <button type="button" onClick={load} disabled={loading} className="btn btn-secondary py-1 text-xs">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        }
      >
        {(data?.lines || []).length === 0 ? (
          <EmptyState title="No budget lines found" description="Create approved account budgets in Financial Management to monitor variance." />
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Type</th>
                  <th className="text-right">Budget</th>
                  <th className="text-right">Actual</th>
                  <th className="text-right">Variance</th>
                  <th className="text-right">Util %</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data!.lines.map(l => (
                  <tr key={l.accountId}>
                    <td>
                      <span className="font-mono text-xs text-slate-500">{l.code}</span>{' '}
                      <span className="font-medium">{l.name}</span>
                    </td>
                    <td className="text-xs text-slate-500">{l.accountType}</td>
                    <td className="text-right font-mono tabular-nums">{formatCurrency(l.budget, currency)}</td>
                    <td className="text-right font-mono tabular-nums">{formatCurrency(l.actual, currency)}</td>
                    <td className={`text-right font-mono font-semibold tabular-nums ${l.favorable ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600'}`}>
                      {l.variance >= 0 ? '+' : ''}
                      {formatCurrency(l.variance, currency)}
                    </td>
                    <td className="text-right font-mono tabular-nums">
                      {l.utilizationPct !== null ? `${l.utilizationPct}%` : '—'}
                    </td>
                    <td>
                      {l.exceptionFlag !== 'none' ? (
                        <StatusBadge tone={l.exceptionFlag === 'overspending' ? 'danger' : 'warning'}>
                          {l.exceptionFlag.replace('_', ' ')}
                        </StatusBadge>
                      ) : (
                        <StatusBadge tone="success">On Track</StatusBadge>
                      )}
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
