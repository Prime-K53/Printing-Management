import React, { useCallback, useEffect, useState } from 'react';
import { Calculator, RefreshCw, RotateCcw, Sliders, TrendingUp } from 'lucide-react';
import {
  biApi,
  PricingProfitabilityScenarioResult,
  PricingScenarioInput,
} from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { Button, InlineAlert, Panel, StatCard, StatusBadge } from '../common/ui';
import { AnimatedCounter } from '../animation';

const DEFAULT_INPUTS: Required<PricingScenarioInput> = {
  lookbackDays: 365,
  priceChangePct: 0,
  volumeChangePct: 0,
  paperCostChangePct: 0,
  tonerCostChangePct: 0,
  labourOverheadChangePct: 0,
  wasteReductionPct: 0,
  targetGrossMarginPct: 40,
  jobTypeFilter: 'all',
};

const PRESETS: Array<{ label: string; patch: Partial<PricingScenarioInput> }> = [
  { label: 'Reset Baseline', patch: DEFAULT_INPUTS },
  {
    label: 'Paper Inflation (+15%)',
    patch: { ...DEFAULT_INPUTS, paperCostChangePct: 15, priceChangePct: 0 },
  },
  {
    label: 'Price Uplift (+8%)',
    patch: { ...DEFAULT_INPUTS, priceChangePct: 8, volumeChangePct: -3 },
  },
  {
    label: 'Volume Push (-5% Price / +20% Vol)',
    patch: { ...DEFAULT_INPUTS, priceChangePct: -5, volumeChangePct: 20 },
  },
  {
    label: 'Waste Lean (-40% Spoilage)',
    patch: { ...DEFAULT_INPUTS, wasteReductionPct: 40 },
  },
];

export const PricingScenarioPanel: React.FC = () => {
  const { companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';

  const [inputs, setInputs] = useState<Required<PricingScenarioInput>>(DEFAULT_INPUTS);
  const [result, setResult] = useState<PricingProfitabilityScenarioResult | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const runScenario = useCallback(async (payload: Required<PricingScenarioInput>) => {
    setLoading(true);
    setError(null);
    try {
      const res = await biApi.pricingScenario(payload);
      setResult(res);
    } catch (err: any) {
      setError(err?.message || 'Failed to compute pricing scenario');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void runScenario(inputs);
    }, 150);
    return () => clearTimeout(timer);
  }, [inputs, runScenario]);

  const updateField = <K extends keyof PricingScenarioInput>(
    key: K,
    val: Required<PricingScenarioInput>[K]
  ) => {
    setInputs(prev => ({ ...prev, [key]: val }));
  };

  const priceSteps = [-10, -5, 0, 5, 10];
  const matSteps = [-10, 0, 10, 20];
  const floorPct = Number(result?.minimumMarginFloorPct ?? 15);

  const deltaFmt = (val: string) => {
    const n = Number(val);
    const prefix = n > 0 ? '+' : '';
    return `${prefix}${formatCurrency(n, currency)}`;
  };

  return (
    <div className="space-y-5">
      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      <Panel
        title="Pricing & Profitability Scenario Simulator"
        description="Deterministic what-if model anchored to your actual invoice revenue, printing job material/labour/waste costs, operating expenses, and company margin floor."
        icon={<Sliders className="h-4 w-4 text-brand-600" />}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Scenario baseline window"
              value={inputs.lookbackDays}
              onChange={e => updateField('lookbackDays', Number(e.target.value))}
              className="app-input w-auto py-1 text-xs"
            >
              <option value={90}>Trailing 90 Days</option>
              <option value={180}>Trailing 180 Days</option>
              <option value={365}>Trailing 12 Months</option>
              <option value={0}>All-Time Baseline</option>
            </select>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setInputs(DEFAULT_INPUTS)}
              icon={<RotateCcw className="h-3.5 w-3.5" />}
            >
              Reset
            </Button>
          </div>
        }
      >
        <div className="flex flex-wrap gap-2 pb-4">
          {PRESETS.map(p => (
            <button
              key={p.label}
              type="button"
              onClick={() => setInputs({ ...DEFAULT_INPUTS, ...p.patch, lookbackDays: inputs.lookbackDays })}
              className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-brand-400 hover:bg-brand-50 hover:text-brand-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-brand-500/15"
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block space-y-1 text-xs">
            <div className="flex justify-between font-medium">
              <span>Selling Price Adjustment</span>
              <span className="font-mono font-semibold text-brand-600">
                {inputs.priceChangePct >= 0 ? '+' : ''}
                {inputs.priceChangePct}%
              </span>
            </div>
            <input
              type="range"
              min={-30}
              max={50}
              step={1}
              value={inputs.priceChangePct}
              onChange={e => updateField('priceChangePct', Number(e.target.value))}
              className="w-full accent-brand-600"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <div className="flex justify-between font-medium">
              <span>Volume / Demand Shift</span>
              <span className="font-mono font-semibold">
                {inputs.volumeChangePct >= 0 ? '+' : ''}
                {inputs.volumeChangePct}%
              </span>
            </div>
            <input
              type="range"
              min={-40}
              max={60}
              step={1}
              value={inputs.volumeChangePct}
              onChange={e => updateField('volumeChangePct', Number(e.target.value))}
              className="w-full accent-brand-600"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <div className="flex justify-between font-medium">
              <span>Paper Cost Change</span>
              <span className="font-mono font-semibold">
                {inputs.paperCostChangePct >= 0 ? '+' : ''}
                {inputs.paperCostChangePct}%
              </span>
            </div>
            <input
              type="range"
              min={-30}
              max={60}
              step={1}
              value={inputs.paperCostChangePct}
              onChange={e => updateField('paperCostChangePct', Number(e.target.value))}
              className="w-full accent-brand-600"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <div className="flex justify-between font-medium">
              <span>Toner Cost Change</span>
              <span className="font-mono font-semibold">
                {inputs.tonerCostChangePct >= 0 ? '+' : ''}
                {inputs.tonerCostChangePct}%
              </span>
            </div>
            <input
              type="range"
              min={-30}
              max={60}
              step={1}
              value={inputs.tonerCostChangePct}
              onChange={e => updateField('tonerCostChangePct', Number(e.target.value))}
              className="w-full accent-brand-600"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <div className="flex justify-between font-medium">
              <span>Labour &amp; Overhead Change</span>
              <span className="font-mono font-semibold">
                {inputs.labourOverheadChangePct >= 0 ? '+' : ''}
                {inputs.labourOverheadChangePct}%
              </span>
            </div>
            <input
              type="range"
              min={-30}
              max={50}
              step={1}
              value={inputs.labourOverheadChangePct}
              onChange={e => updateField('labourOverheadChangePct', Number(e.target.value))}
              className="w-full accent-brand-600"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <div className="flex justify-between font-medium">
              <span>Spoilage / Waste Reduction</span>
              <span className="font-mono font-semibold text-emerald-600">
                {inputs.wasteReductionPct}%
              </span>
            </div>
            <input
              type="range"
              min={-50}
              max={80}
              step={5}
              value={inputs.wasteReductionPct}
              onChange={e => updateField('wasteReductionPct', Number(e.target.value))}
              className="w-full accent-brand-600"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="font-medium">Target Gross Margin (%)</span>
            <input
              type="number"
              min={5}
              max={85}
              step={1}
              value={inputs.targetGrossMarginPct}
              onChange={e => updateField('targetGrossMarginPct', Number(e.target.value) || 35)}
              className="app-input w-full font-mono tabular-nums"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="font-medium">Job Segment Filter</span>
            <select
              value={inputs.jobTypeFilter}
              onChange={e => updateField('jobTypeFilter', e.target.value)}
              className="app-input w-full"
            >
              <option value="all">All Revenue &amp; Jobs</option>
              <option value="exam_paper">Exam Papers</option>
              <option value="quick_photocopy">Quick Photocopy</option>
              <option value="type_and_printing">Type &amp; Printing</option>
              <option value="general_print">General Print</option>
              <option value="printed_product">Printed Products</option>
            </select>
          </label>
        </div>
      </Panel>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          animationIndex={0}
          label="Projected Revenue"
          value={<AnimatedCounter value={Number(result?.projected.revenue || 0)} formatter={v => formatCurrency(v, currency)} />}
          hint={`Baseline ${formatCurrency(Number(result?.baseline.revenue || 0), currency)} (${deltaFmt(result?.deltas.revenueDelta || '0')})`}
          icon={<TrendingUp className="h-4 w-4" />}
          tone="blue"
          loading={loading && !result}
        />
        <StatCard
          animationIndex={1}
          label="Projected Gross Profit"
          value={<AnimatedCounter value={Number(result?.projected.grossProfit || 0)} delayMs={70} formatter={v => formatCurrency(v, currency)} />}
          hint={`${result?.projected.grossMarginPct ?? '0.0'}% margin (${Number(result?.deltas.grossMarginPtsDelta || 0) >= 0 ? '+' : ''}${result?.deltas.grossMarginPtsDelta ?? '0.0'} pts)`}
          icon={<Calculator className="h-4 w-4" />}
          tone={Number(result?.deltas.grossProfitDelta || 0) >= 0 ? 'emerald' : 'amber'}
          loading={loading && !result}
        />
        <StatCard
          animationIndex={2}
          label="Projected Net Operating Profit"
          value={<AnimatedCounter value={Number(result?.projected.netOperatingProfit || 0)} delayMs={140} formatter={v => formatCurrency(v, currency)} />}
          hint={`Net delta ${deltaFmt(result?.deltas.netProfitDelta || '0')}`}
          icon={<TrendingUp className="h-4 w-4" />}
          tone={Number(result?.projected.netOperatingProfit || 0) >= 0 ? 'emerald' : 'rose'}
          loading={loading && !result}
        />
        <StatCard
          animationIndex={3}
          label={`Price Uplift for ${inputs.targetGrossMarginPct}% GM`}
          value={
            result?.requiredPriceChangeForTargetMarginPct !== null &&
            result?.requiredPriceChangeForTargetMarginPct !== undefined
              ? `${Number(result.requiredPriceChangeForTargetMarginPct) >= 0 ? '+' : ''}${result.requiredPriceChangeForTargetMarginPct}%`
              : '—'
          }
          hint={`Break-even rev ${formatCurrency(Number(result?.projected.breakEvenRevenue || 0), currency)}`}
          icon={<RefreshCw className="h-4 w-4" />}
          tone="neutral"
          loading={loading && !result}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="Baseline vs Scenario P&L Bridge"
          description={`Configured minimum margin floor: ${result?.minimumMarginFloorPct ?? '15.0'}% · Default markup policy: ${result?.defaultMarkupPct ?? '35.0'}%.`}
        >
          {result && (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Line Item</th>
                    <th className="text-right">Baseline</th>
                    <th className="text-right">Scenario</th>
                    <th className="text-right">Variance</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ['Revenue', result.baseline.revenue, result.projected.revenue],
                    ['Paper Cost', result.baseline.paperCost, result.projected.paperCost],
                    ['Toner Cost', result.baseline.tonerCost, result.projected.tonerCost],
                    ['Waste / Spoilage', result.baseline.wasteCost, result.projected.wasteCost],
                    ['Labour & Machine', result.baseline.labourAndMachineCost, result.projected.labourAndMachineCost],
                    ['Other / Stock COGS', result.baseline.otherCogs, result.projected.otherCogs],
                    ['Gross Profit', result.baseline.grossProfit, result.projected.grossProfit],
                    ['Operating Expenses', result.baseline.operatingExpenses, result.projected.operatingExpenses],
                    ['Net Operating Profit', result.baseline.netOperatingProfit, result.projected.netOperatingProfit],
                  ].map(([label, base, proj]) => {
                    const diff = Number(proj) - Number(base);
                    return (
                      <tr key={label}>
                        <td className="font-medium">{label}</td>
                        <td className="text-right font-mono tabular-nums">
                          {formatCurrency(Number(base), currency)}
                        </td>
                        <td className="text-right font-mono font-semibold tabular-nums">
                          {formatCurrency(Number(proj), currency)}
                        </td>
                        <td className="text-right font-mono text-xs tabular-nums text-slate-500">
                          {diff >= 0 ? '+' : ''}
                          {formatCurrency(diff, currency)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <Panel
          title="Price vs Material Cost Sensitivity Matrix"
          description="Projected Gross Margin % across selling price shifts (rows) and paper/toner inflation (columns)."
        >
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Price \ Mat. Cost</th>
                  {matSteps.map(ms => (
                    <th key={ms} className="text-right font-mono">
                      {ms >= 0 ? `+${ms}%` : `${ms}%`}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {priceSteps.map(ps => (
                  <tr key={ps}>
                    <td className="font-mono font-semibold">
                      {ps >= 0 ? `+${ps}%` : `${ps}%`}
                    </td>
                    {matSteps.map(ms => {
                      const cell = result?.sensitivityMatrix.find(
                        c => c.priceChangePct === ps && c.materialCostChangePct === ms
                      );
                      const gm = Number(cell?.projectedGrossMarginPct ?? 0);
                      const ok = gm >= floorPct;
                      return (
                        <td
                          key={`${ps}-${ms}`}
                          className={`text-right font-mono tabular-nums ${
                            ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {cell ? `${cell.projectedGrossMarginPct}%` : '—'}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>

      <Panel
        title="Job Type Margin Floor Impact"
        description={`Flags any production line whose projected gross margin drops below the ${result?.minimumMarginFloorPct ?? '15.0'}% floor.`}
      >
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>Job Type</th>
                <th className="text-right">Jobs</th>
                <th className="text-right">Baseline Rev</th>
                <th className="text-right">Projected Rev</th>
                <th className="text-right">Baseline GM%</th>
                <th className="text-right">Projected GM%</th>
                <th>Floor Status</th>
              </tr>
            </thead>
            <tbody>
              {(result?.byJobType || []).map(row => (
                <tr key={row.jobType}>
                  <td className="font-medium capitalize">{row.jobType.replace(/_/g, ' ')}</td>
                  <td className="text-right font-mono tabular-nums">{row.jobCount}</td>
                  <td className="text-right font-mono tabular-nums">
                    {formatCurrency(Number(row.baselineRevenue), currency)}
                  </td>
                  <td className="text-right font-mono font-semibold tabular-nums">
                    {formatCurrency(Number(row.projectedRevenue), currency)}
                  </td>
                  <td className="text-right font-mono tabular-nums">{row.baselineMarginPct}%</td>
                  <td className="text-right font-mono font-semibold tabular-nums">
                    {row.projectedMarginPct}%
                  </td>
                  <td>
                    <StatusBadge tone={row.belowMarginFloor ? 'danger' : 'success'}>
                      {row.belowMarginFloor ? 'Below Floor' : 'Healthy'}
                    </StatusBadge>
                  </td>
                </tr>
              ))}
              {(result?.byJobType || []).length === 0 && (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-xs text-slate-500">
                    No printing job records in baseline window.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
};
