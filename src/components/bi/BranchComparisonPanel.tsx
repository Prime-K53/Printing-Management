import React, { useCallback, useEffect, useState } from 'react';
import { Building2, Download, RefreshCw, Trophy } from 'lucide-react';
import { biApi, BranchPerformanceComparison, BranchStatementRow } from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { downloadSafeCsv } from '../../utils/csv';
import { EmptyState, InlineAlert, Panel, StatusBadge } from '../common/ui';

interface BranchComparisonPanelProps {
  preset: string;
  startDate?: string;
  endDate?: string;
}

export const BranchComparisonPanel: React.FC<BranchComparisonPanelProps> = ({
  preset,
  startDate,
  endDate,
}) => {
  const { companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const [data, setData] = useState<BranchPerformanceComparison | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await biApi.branchComparison({
        preset,
        ...(preset === 'custom' && startDate && endDate ? { startDate, endDate } : {}),
      });
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to load branch performance comparison');
    } finally {
      setLoading(false);
    }
  }, [preset, startDate, endDate]);

  useEffect(() => {
    load();
  }, [load]);

  const rows: BranchStatementRow[] = [];
  if (data?.headOffice) rows.push(data.headOffice);
  if (data?.branches) rows.push(...data.branches);
  if (data?.consolidated) rows.push(data.consolidated);

  const exportCsv = () => {
    if (!data) return;
    downloadSafeCsv(
      `prime-branch-comparison-${data.period.startDate}-${data.period.endDate}.csv`,
      [
        'Code',
        'Segment',
        'Revenue',
        'COGS',
        'Gross Profit',
        'Gross Margin %',
        'Invoices',
        'Avg Txn Value',
        'Cash Collected',
        'Outstanding AR',
        'Collection Eff %',
        'Jobs Completed',
        'Wastage Cost',
        'Reprints',
      ],
      rows.map(r => [
        r.branchCode,
        r.branchName,
        r.revenue,
        r.costOfSales,
        r.grossProfit,
        r.grossMarginPct,
        r.invoiceCount,
        r.averageTransactionValue,
        r.cashCollected,
        r.outstandingReceivables,
        r.collectionEfficiencyPct,
        r.jobsCompleted,
        r.wastageCost,
        r.reprintCount,
      ])
    );
  };

  return (
    <div className="space-y-5">
      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      {data?.unallocatedCosts && data.unallocatedCosts.operatingExpensesNumber > 0 && (
        <InlineAlert tone="info">
          <strong>Unallocated Shared Overhead:</strong>{' '}
          <span className="font-mono font-semibold">
            {formatCurrency(data.unallocatedCosts.operatingExpensesNumber, currency)}
          </span>{' '}
          — {data.unallocatedCosts.note}
        </InlineAlert>
      )}

      <Panel
        title="Branch Performance Statements"
        description={
          data
            ? `${data.period.label} (${data.period.startDate} to ${data.period.endDate}). ${data.eliminationNote}`
            : 'Head Office, individual branches, and consolidated company totals without double-counting.'
        }
        icon={<Building2 className="h-4 w-4 text-[#0f4c4a]" />}
        actions={
          <div className="flex items-center gap-2">
            <button type="button" onClick={exportCsv} disabled={!rows.length} className="btn btn-secondary py-1.5 text-xs">
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
            <button type="button" onClick={load} disabled={loading} className="btn btn-secondary py-1.5 text-xs">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        }
      >
        {rows.length === 0 && !loading ? (
          <EmptyState title="No branch activity" description="No posted transactions exist for the accessible branches in this period." />
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Segment</th>
                  <th className="text-right">Revenue</th>
                  <th className="text-right">COGS</th>
                  <th className="text-right">Gross Profit</th>
                  <th className="text-right">GM %</th>
                  <th className="text-right">Invoices</th>
                  <th className="text-right">ATV</th>
                  <th className="text-right">Collected</th>
                  <th className="text-right">AR Due</th>
                  <th className="text-right">Coll %</th>
                  <th className="text-right">Jobs</th>
                  <th className="text-right">Wastage</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => {
                  const isCons = r.branchKey === 'consolidated';
                  return (
                    <tr
                      key={r.branchKey}
                      className={isCons ? 'bg-[#f6f9f8] font-semibold dark:bg-teal-950/30' : ''}
                    >
                      <td>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[11px] text-slate-500">{r.branchCode}</span>
                          <a href={r.drilldownRoute} className="hover:underline">
                            {r.branchName}
                          </a>
                          {r.isHeadOffice && <StatusBadge tone="neutral">HQ</StatusBadge>}
                          {isCons && <StatusBadge tone="info">Consolidated</StatusBadge>}
                        </div>
                      </td>
                      <td className="text-right font-mono tabular-nums">{formatCurrency(r.revenueNumber, currency)}</td>
                      <td className="text-right font-mono tabular-nums">{formatCurrency(r.costOfSalesNumber, currency)}</td>
                      <td className="text-right font-mono tabular-nums">{formatCurrency(r.grossProfitNumber, currency)}</td>
                      <td className="text-right font-mono tabular-nums">{r.grossMarginPct}%</td>
                      <td className="text-right font-mono tabular-nums">{r.invoiceCount}</td>
                      <td className="text-right font-mono tabular-nums">{formatCurrency(r.averageTransactionValueNumber, currency)}</td>
                      <td className="text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {formatCurrency(r.cashCollectedNumber, currency)}
                      </td>
                      <td className="text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">
                        {formatCurrency(r.outstandingReceivablesNumber, currency)}
                      </td>
                      <td className="text-right font-mono tabular-nums">{r.collectionEfficiencyPct}%</td>
                      <td className="text-right font-mono tabular-nums">{r.jobsCompleted}</td>
                      <td className="text-right font-mono tabular-nums">{formatCurrency(r.wastageCostNumber, currency)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {data && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Panel title="Ranked by Revenue" icon={<Trophy className="h-4 w-4 text-[#d99a1c]" />}>
            <ol className="space-y-2 text-xs">
              {data.rankings.byRevenue.map((r, i) => (
                <li key={r.branchName} className="flex items-center justify-between gap-2">
                  <span className="truncate">
                    <span className="mr-1.5 font-mono text-slate-400">{i + 1}.</span>
                    {r.branchName}
                  </span>
                  <span className="font-mono font-semibold tabular-nums">{formatCurrency(r.value, currency)}</span>
                </li>
              ))}
            </ol>
          </Panel>
          <Panel title="Ranked by Gross Profit" icon={<Trophy className="h-4 w-4 text-emerald-600" />}>
            <ol className="space-y-2 text-xs">
              {data.rankings.byProfitability.map((r, i) => (
                <li key={r.branchName} className="flex items-center justify-between gap-2">
                  <span className="truncate">
                    <span className="mr-1.5 font-mono text-slate-400">{i + 1}.</span>
                    {r.branchName}
                  </span>
                  <span className="font-mono font-semibold tabular-nums">{formatCurrency(r.value, currency)}</span>
                </li>
              ))}
            </ol>
          </Panel>
          <Panel title="Collection Efficiency" icon={<Trophy className="h-4 w-4 text-[#0f4c4a]" />}>
            <ol className="space-y-2 text-xs">
              {data.rankings.byCollectionEfficiency.map((r, i) => (
                <li key={r.branchName} className="flex items-center justify-between gap-2">
                  <span className="truncate">
                    <span className="mr-1.5 font-mono text-slate-400">{i + 1}.</span>
                    {r.branchName}
                  </span>
                  <span className="font-mono font-semibold tabular-nums">{r.formatted}</span>
                </li>
              ))}
            </ol>
          </Panel>
          <Panel title="Production Output" icon={<Trophy className="h-4 w-4 text-slate-600" />}>
            <ol className="space-y-2 text-xs">
              {data.rankings.byProductionEfficiency.map((r, i) => (
                <li key={r.branchName} className="flex items-center justify-between gap-2">
                  <span className="truncate">
                    <span className="mr-1.5 font-mono text-slate-400">{i + 1}.</span>
                    {r.branchName}
                  </span>
                  <span className="font-mono tabular-nums">{r.jobsCompleted} jobs</span>
                </li>
              ))}
            </ol>
          </Panel>
        </div>
      )}
    </div>
  );
};
