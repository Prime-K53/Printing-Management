import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Loader2, Pin, RefreshCw, WifiOff } from 'lucide-react';
import { biApi, type SalesTrend } from '../../services/v2Api';
import { formatCurrency } from '../../utils/currency';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

type Period = 'daily' | 'weekly' | 'monthly' | 'quarterly';

const PERIOD_OPTIONS: Array<{ value: Period; label: string; menuLabel: string }> = [
  { value: 'monthly', label: 'Year', menuLabel: 'Year (Monthly)' },
  { value: 'quarterly', label: 'Quarter', menuLabel: 'Quarterly' },
  { value: 'weekly', label: 'Week', menuLabel: 'Weekly' },
  { value: 'daily', label: 'Day', menuLabel: 'Daily' },
];

interface ChartDataPoint {
  raw: string;
  label: string;
  revenue: number;
  cost: number;
  margin: number;
  invoiceCount: number;
}

interface ScreenPoint {
  x: number;
  revY: number;
  costY: number;
}

export interface SalesOverviewChartProps {
  currency?: string;
  /** Optional custom panel title (defaults to "Sales Overview"). */
  title?: string;
  /** Optional custom subtitle (defaults to "Revenue & Expenditures"). */
  subtitle?: string;
  /** Optional custom link label (defaults to "Open report →"). */
  reportLabel?: string;
  /** Optional link to the full report. */
  onOpenReport?: () => void;
  /** Additional className applied to the outer card. */
  className?: string;
  /** Optional Financial Year start date (YYYY-MM-DD). */
  startDate?: string;
  /** Optional Financial Year end date (YYYY-MM-DD). */
  endDate?: string;
}

function toUtcMonthKey(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function formatMonthShort(date: Date, includeYear = false): string {
  return new Intl.DateTimeFormat(
    'en',
    includeYear
      ? { month: 'short', year: '2-digit', timeZone: 'UTC' }
      : { month: 'short', timeZone: 'UTC' }
  ).format(date);
}

function formatPeriodLabel(raw: string, period: Period, multiYear = false): string {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    return raw.length > 12 ? `${raw.slice(0, 11)}…` : raw;
  }
  if (period === 'daily') {
    return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(date);
  }
  if (period === 'weekly') {
    const label = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(date);
    return `Wk ${label}`;
  }
  if (period === 'quarterly') {
    const q = Math.floor(date.getUTCMonth() / 3) + 1;
    return `Q${q} ${date.getUTCFullYear()}`;
  }
  return formatMonthShort(date, multiYear);
}

/**
 * Expands sparse monthly DB rows into a continuous 12-month timeline (Jan-Dec or
 * the specified fiscal year range) so quiet months sit cleanly at 0 along the baseline,
 * matching standard annual Financial Performance charts without fabricating values.
 */
function buildChartSeries(
  trends: SalesTrend[],
  period: Period,
  startDate?: string,
  endDate?: string
): ChartDataPoint[] {
  if (trends.length === 0) return [];

  if (period === 'monthly') {
    const byMonth = new Map<string, { revenue: number; cost: number; margin: number; invoiceCount: number }>();
    const parsedDates: Date[] = [];

    for (const t of trends) {
      const d = new Date(t.period);
      if (Number.isNaN(d.getTime())) continue;
      parsedDates.push(d);
      const key = toUtcMonthKey(d);
      const rev = Number(t.revenue) || 0;
      const cost = Number(t.cost) || 0;
      const margin = Number.isFinite(Number(t.margin)) ? Number(t.margin) : rev - cost;
      const prev = byMonth.get(key) || { revenue: 0, cost: 0, margin: 0, invoiceCount: 0 };
      byMonth.set(key, {
        revenue: prev.revenue + rev,
        cost: prev.cost + cost,
        margin: prev.margin + margin,
        invoiceCount: prev.invoiceCount + (Number(t.invoiceCount) || 0),
      });
    }

    if (parsedDates.length > 0) {
      parsedDates.sort((a, b) => a.getTime() - b.getTime());
      const years = new Set(parsedDates.map(d => d.getUTCFullYear()));

      if (startDate && endDate) {
        const s = new Date(startDate);
        const e = new Date(endDate);
        if (!Number.isNaN(s.getTime()) && !Number.isNaN(e.getTime()) && e >= s) {
          const months: ChartDataPoint[] = [];
          const cursor = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 1));
          const limit = new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth(), 1));
          const spansMultiYear = s.getUTCFullYear() !== e.getUTCFullYear();
          let guard = 0;
          while (cursor <= limit && guard < 24) {
            const key = toUtcMonthKey(cursor);
            const match = byMonth.get(key);
            months.push({
              raw: `${key}-01`,
              label: formatMonthShort(cursor, spansMultiYear),
              revenue: match?.revenue ?? 0,
              cost: match?.cost ?? 0,
              margin: match?.margin ?? 0,
              invoiceCount: match?.invoiceCount ?? 0,
            });
            cursor.setUTCMonth(cursor.getUTCMonth() + 1);
            guard++;
          }
          if (months.length > 0) return months;
        }
      }

      if (years.size === 1) {
        const targetYear = parsedDates[0].getUTCFullYear();
        return Array.from({ length: 12 }, (_, m) => {
          const d = new Date(Date.UTC(targetYear, m, 1));
          const key = toUtcMonthKey(d);
          const match = byMonth.get(key);
          return {
            raw: `${key}-01`,
            label: formatMonthShort(d, false),
            revenue: match?.revenue ?? 0,
            cost: match?.cost ?? 0,
            margin: match?.margin ?? 0,
            invoiceCount: match?.invoiceCount ?? 0,
          };
        });
      }
    }
  }

  const multiYear =
    period === 'monthly' &&
    new Set(
      trends
        .map(t => new Date(t.period))
        .filter(d => !Number.isNaN(d.getTime()))
        .map(d => d.getUTCFullYear())
    ).size > 1;

  return trends.map(t => {
    const rev = Number(t.revenue) || 0;
    const cost = Number(t.cost) || 0;
    return {
      raw: t.period,
      label: formatPeriodLabel(t.period, period, multiYear),
      revenue: rev,
      cost,
      margin: Number.isFinite(Number(t.margin)) ? Number(t.margin) : rev - cost,
      invoiceCount: Number(t.invoiceCount) || 0,
    };
  });
}

function computeNiceScale(maxVal: number, tickCount = 4): { niceMax: number; ticks: number[] } {
  const safeMax = Math.max(100, maxVal);
  const roughStep = safeMax / tickCount;
  const mag = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const norm = roughStep / mag;
  const niceNorm =
    norm <= 1 ? 1 : norm <= 1.5 ? 1.5 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = niceNorm * mag;
  const niceMax = step * tickCount;
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) => i * step);
  return { niceMax, ticks };
}

function formatCompactTick(val: number): string {
  if (val === 0) return '0';
  if (val >= 1000000) {
    const m = val / 1000000;
    return `${m.toFixed(1)}M`;
  }
  if (val >= 1000) {
    const k = val / 1000;
    const formatted = Number.isInteger(k) ? String(k) : k.toFixed(1).replace(/\.0$/, '');
    return `${formatted}k`;
  }
  return String(Math.round(val));
}

/**
 * Monotone cubic Hermite spline (Fritsch-Carlson) so smooth curves flow naturally
 * between peaks and sit cleanly flat along 0 without negative overshoot.
 */
function buildSmoothLinePath(points: Array<{ x: number; y: number }>, baselineY: number): string {
  const n = points.length;
  if (n < 2) return '';
  if (n === 2) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)} L ${points[1].x.toFixed(2)} ${points[1].y.toFixed(2)}`;
  }

  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const h = Math.max(0.0001, points[i + 1].x - points[i].x);
    dx.push(h);
    slope.push((points[i + 1].y - points[i].y) / h);
  }

  const tangents = new Array<number>(n);
  tangents[0] = slope[0];
  tangents[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (slope[i - 1] * slope[i] <= 0) {
      tangents[i] = 0;
    } else {
      tangents[i] = (slope[i - 1] + slope[i]) / 2;
    }
  }

  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(slope[i]) < 1e-6) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i] / slope[i];
      const b = tangents[i + 1] / slope[i];
      const mag = a * a + b * b;
      if (mag > 9) {
        const tau = 3 / Math.sqrt(mag);
        tangents[i] = tau * a * slope[i];
        tangents[i + 1] = tau * b * slope[i];
      }
    }
  }

  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i];
    const cp1x = points[i].x + h / 3;
    const cp1y = Math.min(baselineY, points[i].y + (tangents[i] * h) / 3);
    const cp2x = points[i + 1].x - h / 3;
    const cp2y = Math.min(baselineY, points[i + 1].y - (tangents[i + 1] * h) / 3);
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${points[i + 1].x.toFixed(2)} ${points[i + 1].y.toFixed(2)}`;
  }
  return d;
}

function buildSmoothAreaPath(points: Array<{ x: number; y: number }>, baselineY: number): string {
  if (points.length < 2) return '';
  const line = buildSmoothLinePath(points, baselineY);
  return `${line} L ${points[points.length - 1].x.toFixed(2)} ${baselineY.toFixed(2)} L ${points[0].x.toFixed(2)} ${baselineY.toFixed(2)} Z`;
}

/**
 * Financial Performance / Sales Overview chart — clean two-series smooth spline area-line
 * graph (Income in emerald green, Expenses in crimson red) with inline circular legend dots,
 * pill-shaped period dropdown, dotted gridlines, and hover/keyboard inspection.
 */
export const SalesOverviewChart: React.FC<SalesOverviewChartProps> = ({
  currency = 'K',
  title = 'Sales Overview',
  subtitle = 'Revenue & Expenditures',
  reportLabel = 'Open report →',
  onOpenReport,
  className = '',
  startDate,
  endDate,
}) => {
  const chartId = useId().replace(/:/g, '');
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const { isPhone } = useResponsiveHeader();

  const [period, setPeriod] = useState<Period>('monthly');
  const [menuOpen, setMenuOpen] = useState(false);
  const [showIncome, setShowIncome] = useState(true);
  const [showExpenses, setShowExpenses] = useState(true);

  const [trends, setTrends] = useState<SalesTrend[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res =
        startDate || endDate
          ? await biApi.salesTrends(period, { startDate, endDate })
          : await biApi.salesTrends(period);
      setTrends(res.trends || []);
      setHoveredIdx(null);
      setPinnedIdx(null);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to load sales trends';
      setError(message);
      setTrends([]);
    } finally {
      setLoading(false);
    }
  }, [period, startDate, endDate]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (e: PointerEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [menuOpen]);

  const data = useMemo(
    () => buildChartSeries(trends, period, startDate, endDate),
    [trends, period, startDate, endDate]
  );

  const maxVal = useMemo(() => {
    if (data.length === 0) return 0;
    const vals: number[] = [];
    for (const d of data) {
      if (showIncome) vals.push(d.revenue);
      if (showExpenses) vals.push(d.cost);
    }
    return Math.max(0, ...vals);
  }, [data, showIncome, showExpenses]);

  const { niceMax, ticks } = useMemo(() => computeNiceScale(maxVal, 4), [maxVal]);

  const chartHeight = isPhone ? 236 : 250;
  const chartWidth = isPhone ? 460 : 680;
  const padLeft = isPhone ? 44 : 50;
  const padRight = isPhone ? 12 : 18;
  const padTop = 18;
  const padBottom = 30;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;

  const xForIndex = useCallback(
    (index: number) => {
      if (data.length <= 1) return padLeft + plotW / 2;
      return padLeft + (index / (data.length - 1)) * plotW;
    },
    [data.length, padLeft, plotW]
  );

  const yFor = useCallback(
    (val: number) => padTop + plotH - (Math.max(0, val) / niceMax) * plotH,
    [padTop, plotH, niceMax]
  );
  const baseY = yFor(0);

  const pts: ScreenPoint[] = useMemo(
    () =>
      data.map((d, i) => ({
        x: xForIndex(i),
        revY: yFor(d.revenue),
        costY: yFor(d.cost),
      })),
    [data, xForIndex, yFor]
  );

  const revLine = useMemo(
    () => buildSmoothLinePath(pts.map(p => ({ x: p.x, y: p.revY })), baseY),
    [pts, baseY]
  );
  const revArea = useMemo(
    () => buildSmoothAreaPath(pts.map(p => ({ x: p.x, y: p.revY })), baseY),
    [pts, baseY]
  );
  const costLine = useMemo(
    () => buildSmoothLinePath(pts.map(p => ({ x: p.x, y: p.costY })), baseY),
    [pts, baseY]
  );
  const costArea = useMemo(
    () => buildSmoothAreaPath(pts.map(p => ({ x: p.x, y: p.costY })), baseY),
    [pts, baseY]
  );

  const activeIdx = hoveredIdx ?? pinnedIdx;
  const activeDatum = activeIdx !== null && data[activeIdx] ? data[activeIdx] : null;
  const activePoint = activeIdx !== null && pts[activeIdx] ? pts[activeIdx] : null;

  const xLabelStep = isPhone
    ? data.length > 6
      ? Math.ceil(data.length / 5)
      : 1
    : data.length > 13
      ? Math.ceil(data.length / 10)
      : 1;
  const currentPeriodOption = PERIOD_OPTIONS.find(p => p.value === period) ?? PERIOD_OPTIONS[0];

  const toggleIncome = () => {
    if (showIncome && !showExpenses) return;
    setShowIncome(v => !v);
  };

  const toggleExpenses = () => {
    if (showExpenses && !showIncome) return;
    setShowExpenses(v => !v);
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (pts.length === 0 || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * chartWidth;
    let nearestIdx = 0;
    let minDist = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const dist = Math.abs(pts[i].x - svgX);
      if (dist < minDist) {
        minDist = dist;
        nearestIdx = i;
      }
    }
    setHoveredIdx(nearestIdx);
  };

  const handleSvgClick = () => {
    if (hoveredIdx === null) return;
    setPinnedIdx(prev => (prev === hoveredIdx ? null : hoveredIdx));
  };

  const handleKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    if (data.length === 0) return;
    const current = hoveredIdx ?? pinnedIdx ?? data.length - 1;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = Math.min(data.length - 1, current + 1);
      setHoveredIdx(next);
      setPinnedIdx(next);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = Math.max(0, current - 1);
      setHoveredIdx(next);
      setPinnedIdx(next);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setHoveredIdx(0);
      setPinnedIdx(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      const last = data.length - 1;
      setHoveredIdx(last);
      setPinnedIdx(last);
    } else if (e.key === 'Escape') {
      setHoveredIdx(null);
      setPinnedIdx(null);
    }
  };

  const tooltipAlignRight = activePoint ? activePoint.x > chartWidth * 0.56 : false;

  return (
    <section
      className={`surface dashboard-panel sales-overview-panel ${className}`.trim()}
      aria-label={title}
    >
      <div className="dashboard-panel-header flex-wrap">
        <div className="min-w-0">
          <h2 className="text-base min-[600px]:text-[19px] font-bold tracking-tight text-slate-900 dark:text-white leading-tight truncate">
            {title}
          </h2>
          <p className="mt-0.5 text-xs font-medium text-slate-500 dark:text-slate-400">
            {subtitle}
          </p>
        </div>

        <div className="flex w-full min-[600px]:w-auto shrink-0 flex-wrap items-center justify-between min-[600px]:justify-end gap-2.5 min-[600px]:gap-4">
          <div className="chart-legend" role="group" aria-label="Chart series">
            <button
              type="button"
              className="chart-legend-toggle"
              aria-pressed={showIncome}
              onClick={toggleIncome}
            >
              <span className="chart-legend-swatch is-revenue" aria-hidden="true" />
              Income
            </button>
            <button
              type="button"
              className="chart-legend-toggle"
              aria-pressed={showExpenses}
              onClick={toggleExpenses}
            >
              <span className="chart-legend-swatch is-cost" aria-hidden="true" />
              Expenses
            </button>
          </div>

          <div className="chart-period-dropdown" ref={dropdownRef}>
            <button
              type="button"
              className="chart-period-trigger"
              aria-haspopup="listbox"
              aria-expanded={menuOpen}
              aria-label={`Timeframe: ${currentPeriodOption.label}`}
              onClick={() => setMenuOpen(o => !o)}
            >
              <span>{currentPeriodOption.label}</span>
              <ChevronDown className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
            </button>

            {menuOpen && (
              <div className="chart-period-menu" role="listbox" aria-label="Select timeframe">
                {PERIOD_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={period === opt.value}
                    className={`chart-period-option ${period === opt.value ? 'is-active' : ''}`}
                    onClick={() => {
                      setPeriod(opt.value);
                      setMenuOpen(false);
                    }}
                  >
                    <span>{opt.menuLabel}</span>
                    {period === opt.value && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                  </button>
                ))}
                {onOpenReport && (
                  <>
                    <div className="my-1 border-t border-slate-200 dark:border-slate-700" />
                    <button
                      type="button"
                      className="chart-period-option font-semibold text-brand-600 dark:text-brand-400"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenReport();
                      }}
                    >
                      <span>{reportLabel}</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="dashboard-panel-body">
        {loading && (
          <div className="chart-empty-card flex-row gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-brand-600 dark:text-brand-400" aria-hidden="true" />
            <span>Loading sales data…</span>
          </div>
        )}

        {!loading && error && (
          <div className="chart-empty-card">
            <WifiOff className="h-4 w-4 text-rose-500" aria-hidden="true" />
            <span>{error}</span>
            <button type="button" className="btn btn-secondary btn-sm mt-1" onClick={() => void load()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </button>
          </div>
        )}

        {!loading && !error && data.length === 0 && (
          <div className="chart-empty-card">
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              No posted invoices in this period
            </span>
            <span className="text-2xs text-slate-500 dark:text-slate-400">
              Post a customer invoice or switch timeframe to inspect historical performance.
            </span>
          </div>
        )}

        {!loading && !error && data.length > 0 && (
          <div className="chart-canvas">
            {activeDatum && activePoint && (
              <div
                className={`chart-tooltip ${tooltipAlignRight ? 'left-3' : 'right-3'}`}
                role="status"
                aria-label={`Details for ${activeDatum.label}`}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-slate-200/80 pb-1 dark:border-slate-700/80">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {activeDatum.label}
                  </span>
                  <span className="inline-flex items-center gap-1 font-mono text-2xs text-slate-500 dark:text-slate-400 tabular-nums">
                    {pinnedIdx === activeIdx && (
                      <Pin className="h-3 w-3 text-brand-600 dark:text-brand-400" aria-hidden="true" />
                    )}
                    {activeDatum.invoiceCount} inv
                  </span>
                </div>
                <div className="space-y-1 font-mono tabular-nums">
                  {showIncome && (
                    <div className="flex items-center justify-between gap-3">
                      <span className="inline-flex items-center gap-1.5 font-sans text-slate-600 dark:text-slate-300">
                        <span className="chart-legend-swatch is-revenue" aria-hidden="true" />
                        Income
                      </span>
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {formatCurrency(activeDatum.revenue, currency)}
                      </span>
                    </div>
                  )}
                  {showExpenses && (
                    <div className="flex items-center justify-between gap-3">
                      <span className="inline-flex items-center gap-1.5 font-sans text-slate-600 dark:text-slate-300">
                        <span className="chart-legend-swatch is-cost" aria-hidden="true" />
                        Expenses
                      </span>
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        {formatCurrency(activeDatum.cost, currency)}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-3 border-t border-slate-200/80 pt-1 dark:border-slate-700/80">
                    <span className="font-sans text-slate-500 dark:text-slate-400">Net</span>
                    <span
                      className={`font-semibold ${
                        activeDatum.margin >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {formatCurrency(activeDatum.margin, currency)}
                    </span>
                  </div>
                </div>
              </div>
            )}

            <svg
              ref={svgRef}
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
              className="chart-svg-region h-52 min-[600px]:h-64 w-full select-none"
              role="img"
              tabIndex={0}
              aria-label={`${title}: Income versus expenses smooth area line graph across ${data.length} period${data.length === 1 ? '' : 's'}. Use left and right arrow keys to inspect periods.`}
              onPointerMove={handleSvgPointerMove}
              onPointerLeave={() => setHoveredIdx(null)}
              onClick={handleSvgClick}
              onKeyDown={handleKeyDown}
            >
              <defs>
                <linearGradient id={`income-area-${chartId}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--color-success)" stopOpacity="0.42" />
                  <stop offset="60%" stopColor="var(--color-success)" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="var(--color-success)" stopOpacity="0" />
                </linearGradient>
                <linearGradient id={`expenses-area-${chartId}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--color-danger)" stopOpacity="0.24" />
                  <stop offset="70%" stopColor="var(--color-danger)" stopOpacity="0.06" />
                  <stop offset="100%" stopColor="var(--color-danger)" stopOpacity="0" />
                </linearGradient>
              </defs>

              {/* Horizontal dotted gridlines matching reference */}
              {ticks.map((val, idx) => {
                const y = yFor(val);
                return (
                  <g key={idx}>
                    <line
                      x1={padLeft}
                      y1={y}
                      x2={chartWidth - padRight}
                      y2={y}
                      className="stroke-slate-200 dark:stroke-slate-800"
                      strokeWidth="1"
                      strokeDasharray="3 4"
                    />
                    <text
                      x={padLeft - 10}
                      y={y + 3.5}
                      textAnchor="end"
                      className="fill-slate-400 dark:fill-slate-500 font-sans text-[11px] font-medium tabular-nums"
                    >
                      {formatCompactTick(val)}
                    </text>
                  </g>
                );
              })}

              {/* Hover/focus crosshair guide */}
              {activePoint && (
                <line
                  x1={activePoint.x}
                  y1={padTop}
                  x2={activePoint.x}
                  y2={baseY}
                  className="stroke-slate-300 dark:stroke-slate-700"
                  strokeWidth="1.25"
                  strokeDasharray="3 3"
                />
              )}

              {/* Smooth area fills */}
              {showIncome && revArea && (
                <path d={revArea} fill={`url(#income-area-${chartId})`} />
              )}
              {showExpenses && costArea && (
                <path d={costArea} fill={`url(#expenses-area-${chartId})`} />
              )}

              {/* Smooth monotone lines (Income green + Expenses red) */}
              {showIncome && revLine && (
                <path
                  d={revLine}
                  fill="none"
                  stroke="var(--color-success)"
                  strokeWidth="2.25"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  data-series="income"
                />
              )}
              {showExpenses && costLine && (
                <path
                  d={costLine}
                  fill="none"
                  stroke="var(--color-danger)"
                  strokeWidth="2.25"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  data-series="expenses"
                />
              )}

              {/* Single-point markers only when non-monthly filter returns 1 point */}
              {data.length === 1 && pts[0] && (
                <>
                  {showIncome && (
                    <circle
                      cx={pts[0].x}
                      cy={pts[0].revY}
                      r={5}
                      fill="var(--color-surface)"
                      stroke="var(--color-success)"
                      strokeWidth="2.25"
                    />
                  )}
                  {showExpenses && (
                    <circle
                      cx={pts[0].x}
                      cy={pts[0].costY}
                      r={5}
                      fill="var(--color-surface)"
                      stroke="var(--color-danger)"
                      strokeWidth="2.25"
                    />
                  )}
                </>
              )}

              {/* Active hover/focus markers only (sleek unbroken lines at rest) */}
              {activePoint && (
                <>
                  {showIncome && (
                    <circle
                      cx={activePoint.x}
                      cy={activePoint.revY}
                      r={4.75}
                      fill="var(--color-surface)"
                      stroke="var(--color-success)"
                      strokeWidth="2.25"
                    />
                  )}
                  {showExpenses && (
                    <circle
                      cx={activePoint.x}
                      cy={activePoint.costY}
                      r={4.75}
                      fill="var(--color-surface)"
                      stroke="var(--color-danger)"
                      strokeWidth="2.25"
                    />
                  )}
                </>
              )}

              {/* X-axis period labels */}
              {data.map((d, i) => {
                const isActive = activeIdx === i;
                const isLast = i === data.length - 1;
                if (!isActive && i % xLabelStep !== 0 && !isLast) return null;
                return (
                  <text
                    key={`${d.raw}-${i}`}
                    x={pts[i]?.x ?? padLeft}
                    y={chartHeight - 8}
                    textAnchor="middle"
                    className={`font-sans text-[11px] ${
                      isActive
                        ? 'fill-slate-900 dark:fill-white font-semibold'
                        : 'fill-slate-400 dark:fill-slate-500 font-medium'
                    }`}
                  >
                    {d.label}
                  </text>
                );
              })}
            </svg>
          </div>
        )}
      </div>
    </section>
  );
};
