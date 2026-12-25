import React from 'react';
import {
  ArrowUpRight,
  AlertTriangle,
  CheckCircle2,
  Download,
  Landmark,
  Layers,
  Wallet,
} from 'lucide-react';
import { ExecutiveKpiCard, ExecutiveManagementSummary } from '../../services/v2Api';
import { formatCurrency } from '../../utils/currency';
import { downloadSafeCsv } from '../../utils/csv';
import { InlineAlert, Panel, StatusBadge } from '../common/ui';

interface ExecutiveOverviewPanelProps {
  summary: ExecutiveManagementSummary | null;
  currency: string;
  loading: boolean;
  onNavigateTab?: (tab: string) => void;
}

const PROVENANCE_TONE: Record<ExecutiveKpiCard['provenance'], 'success' | 'info' | 'warning'> = {
  actual: 'success',
  calculated: 'info',
  estimated: 'warning',
};

function formatKpiVal(kpi: ExecutiveKpiCard, currency: string): string {
  if (kpi.unit === 'currency') return formatCurrency(kpi.currentNumber, currency);
  if (kpi.unit === 'percent') return `${kpi.currentNumber.toFixed(2)}%`;
  return Math.round(kpi.currentNumber).toLocaleString();
}

function formatPrevVal(kpi: ExecutiveKpiCard, currency: string): string {
  if (kpi.unit === 'currency') return formatCurrency(kpi.previousNumber, currency);
  if (kpi.unit === 'percent') return `${kpi.previousNumber.toFixed(2)}%`;
  return Math.round(kpi.previousNumber).toLocaleString();
}

export const ExecutiveOverviewPanel: React.FC<ExecutiveOverviewPanelProps> = ({
  summary,
  currency,
  loading,
}) => {
  if (!summary && loading) {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div
            key={i}
            className="h-24 animate-pulse rounded-xl border border-slate-200/70 bg-slate-100/70 dark:border-white/[0.06] dark:bg-white/[0.04]"
          />
        ))}
      </div>
    );
  }
  if (!summary) return null;

  const exportCsv = () => {
    const headers = [
      'Section',
      'Metric',
      'Value',
      'Period',
      'Prior Value',
      'Change Abs',
      'Change %',
      'Provenance',
      'Source',
    ];
    const rows = [
      ...summary.financialKpis.map(k => [
        'Financial Position',
        k.label,
        k.current,
        k.periodLabel,
        k.previous,
        k.changeAbs,
        k.changePct ?? 'N/A',
        k.provenance,
        k.sourceLabel,
      ]),
      ...summary.operationalKpis.map(k => [
        'Operational Position',
        k.label,
        k.current,
        k.periodLabel,
        k.previous,
        k.changeAbs,
        k.changePct ?? 'N/A',
        k.provenance,
        k.sourceLabel,
      ]),
    ];
    downloadSafeCsv(`prime-executive-summary-${summary.period.startDate}-${summary.period.endDate}.csv`, headers, rows);
  };

  const d = summary.financialBasisDistinction;

  const renderCard = (k: ExecutiveKpiCard) => {
    const changePos = k.changeAbsNumber >= 0;
    const isPointInTime = k.periodLabel.startsWith('As of ');
    return (
      <a
        key={k.key}
        href={k.drilldownRoute}
        className="group flex flex-col justify-between rounded-xl border border-slate-200/80 bg-white p-3.5 transition-colors hover:border-[#0f4c4a]/50 hover:bg-[#faf8f4] dark:border-white/[0.08] dark:bg-slate-900/70 dark:hover:border-teal-500/40"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {k.label}
            </p>
            <p className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-white">
              {formatKpiVal(k, currency)}
            </p>
          </div>
          <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-slate-300 transition-colors group-hover:text-[#0f4c4a] dark:group-hover:text-teal-400" />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-100 pt-2 text-[11px] dark:border-white/[0.06]">
          <StatusBadge tone={PROVENANCE_TONE[k.provenance]}>{k.provenance}</StatusBadge>
          {!isPointInTime && k.changePct !== null ? (
            <span
              className={`font-mono font-medium tabular-nums ${
                changePos ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
              }`}
              title={`Prior period: ${formatPrevVal(k, currency)}`}
            >
              {changePos ? '+' : ''}
              {k.changePct}% vs prior
            </span>
          ) : (
            <span className="truncate text-[10px] text-slate-500 dark:text-slate-400">
              {k.hint || k.sourceLabel}
            </span>
          )}
        </div>
      </a>
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#0f4c4a]/20 bg-[#f6f9f8] px-4 py-3 text-xs dark:border-teal-500/20 dark:bg-teal-950/30">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2 font-semibold text-[#0f4c4a] dark:text-teal-300">
            {summary.glReconciliationOk ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-amber-600" />
            )}
            <span>
              {summary.period.label} ({summary.period.startDate} to {summary.period.endDate})
            </span>
            <span className="font-normal text-slate-500">
              vs {summary.period.prevLabel} · {summary.scope.basis.toUpperCase()} basis
            </span>
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-400">
            {summary.scope.note}
            {!summary.glReconciliationOk && (
              <span className="ml-2 font-medium text-amber-700 dark:text-amber-400">
                GL vs invoice subtotal diff: {formatCurrency(Number(summary.glReconciliationDiff), currency)}
              </span>
            )}
          </p>
        </div>
        <button type="button" onClick={exportCsv} className="btn btn-secondary py-1.5 text-xs">
          <Download className="h-3.5 w-3.5" />
          Export Executive CSV
        </button>
      </div>

      {/* Explicit Financial Basis Distinction — avoids confusing accrual revenue with cash */}
      <Panel
        title="Accounting vs Cash Position"
        description="Revenue, profit, receivables, customer advances, and inventory are kept strictly separate from available cash."
        icon={<Landmark className="h-4 w-4 text-[#0f4c4a]" />}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-lg border border-slate-200/70 bg-[#faf8f4] p-3 dark:border-white/[0.06] dark:bg-white/[0.03]">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Accrual Revenue</div>
            <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[#0f4c4a] dark:text-teal-300">
              {formatCurrency(d.accrualRevenueNumber, currency)}
            </div>
            <div className="text-[10px] text-slate-500">Earned in period</div>
          </div>
          <div className="rounded-lg border border-slate-200/70 bg-[#faf8f4] p-3 dark:border-white/[0.06] dark:bg-white/[0.03]">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Cash Received</div>
            <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
              {formatCurrency(d.cashReceivedInPeriodNumber, currency)}
            </div>
            <div className="text-[10px] text-slate-500">Posted customer payments</div>
          </div>
          <div className="rounded-lg border border-slate-200/70 bg-[#faf8f4] p-3 dark:border-white/[0.06] dark:bg-white/[0.03]">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Receivables vs Cash</div>
            <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-amber-700 dark:text-amber-400">
              {formatCurrency(d.receivablesBalanceNumber, currency)}
            </div>
            <div className="text-[10px] text-slate-500">
              Cash on hand/bank: {formatCurrency(d.availableCashAndBankNumber, currency)}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200/70 bg-[#faf8f4] p-3 dark:border-white/[0.06] dark:bg-white/[0.03]">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Unallocated Advances</div>
            <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-800 dark:text-slate-100">
              {formatCurrency(d.customerAdvancesLiabilityNumber, currency)}
            </div>
            <div className="text-[10px] text-slate-500">Unearned liability (2320)</div>
          </div>
          <div className="rounded-lg border border-slate-200/70 bg-[#faf8f4] p-3 dark:border-white/[0.06] dark:bg-white/[0.03]">
            <div className="text-[10px] font-semibold uppercase text-slate-500">FIFO Inventory Value</div>
            <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-800 dark:text-slate-100">
              {formatCurrency(d.fifoInventoryValueNumber, currency)}
            </div>
            <div className="text-[10px] text-slate-500">Asset value (not cash)</div>
          </div>
        </div>
      </Panel>

      <div className="space-y-2.5">
        <div className="flex items-center gap-2">
          <Wallet className="h-4 w-4 text-[#0f4c4a]" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Financial Position KPIs
          </h3>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {summary.financialKpis.map(renderCard)}
        </div>
      </div>

      {/* Liquid Accounts Breakdown */}
      <Panel
        title="Liquid Accounts (Cash, Bank & Mobile Money)"
        description="Authoritative GL balances grouped by active financial account category."
        icon={<Wallet className="h-4 w-4 text-[#d99a1c]" />}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 mb-3">
          <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs dark:bg-white/[0.04]">
            <span className="text-slate-500">Cash on Hand</span>
            <p className="font-mono text-sm font-bold tabular-nums">
              {formatCurrency(summary.liquidBalances.cashNumber, currency)}
            </p>
          </div>
          <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs dark:bg-white/[0.04]">
            <span className="text-slate-500">Bank Accounts</span>
            <p className="font-mono text-sm font-bold tabular-nums">
              {formatCurrency(summary.liquidBalances.bankNumber, currency)}
            </p>
          </div>
          <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs dark:bg-white/[0.04]">
            <span className="text-slate-500">Mobile Money</span>
            <p className="font-mono text-sm font-bold tabular-nums">
              {formatCurrency(summary.liquidBalances.mobileMoneyNumber, currency)}
            </p>
          </div>
        </div>
        {summary.liquidBalances.accounts.length === 0 ? (
          <InlineAlert tone="info">No active Bank, Cash, or Mobile Money accounts found.</InlineAlert>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Account</th>
                  <th>Category</th>
                  <th className="text-right">GL Balance</th>
                </tr>
              </thead>
              <tbody>
                {summary.liquidBalances.accounts.map(acc => (
                  <tr key={acc.id}>
                    <td className="font-mono text-xs">{acc.code}</td>
                    <td className="font-medium">{acc.name}</td>
                    <td className="text-xs uppercase text-slate-500">{acc.bucket.replace('_', ' ')}</td>
                    <td className="text-right font-mono font-semibold tabular-nums">
                      {formatCurrency(acc.balanceNumber, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <div className="space-y-2.5">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-[#0f4c4a]" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Operational Position KPIs
          </h3>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {summary.operationalKpis.map(renderCard)}
        </div>
      </div>
    </div>
  );
};
