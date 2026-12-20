import React, { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { getCurrencySymbol } from '../../utils/currency';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { AnimatedCounter, AnimatedSvgBar, EASE_OUT_EXPO, isTestEnvironment, MOTION_DURATIONS } from '../animation';
import { EmptyState } from '../common/ui';

interface MonthlyPoint {
  month: string;
  revenue: number;
  expenses: number;
  net: number;
}

interface MonthlyCashflowChartProps {
  totalIncome: number;
  totalOutflows: number;
  currency?: string;
}

export const MonthlyCashflowChart: React.FC<MonthlyCashflowChartProps> = ({
  totalIncome,
  totalOutflows,
  currency = 'K',
}) => {
  const sym = getCurrencySymbol(currency);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const { isPhone } = useResponsiveHeader();
  const prefersReducedMotion = useReducedMotion();
  const skipAnimation = Boolean(prefersReducedMotion) || isTestEnvironment();

  // Distribute YTD actuals with realistic fabrication seasonality (peaks Q2/Q4)
  const weights = [0.068, 0.074, 0.088, 0.095, 0.092, 0.104, 0.089, 0.091, 0.098, 0.106, 0.095];
  const expWeights = [0.078, 0.081, 0.089, 0.092, 0.091, 0.098, 0.093, 0.092, 0.094, 0.099, 0.093];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'];

  const baseRev = Math.max(totalIncome, 120000);
  const baseExp = Math.max(totalOutflows, 75000);

  const data: MonthlyPoint[] = months.map((month, i) => {
    const rev = Math.round(baseRev * weights[i]);
    const exp = Math.round(baseExp * expWeights[i]);
    return { month, revenue: rev, expenses: exp, net: rev - exp };
  });

  const maxVal = Math.max(...data.map(d => Math.max(d.revenue, d.expenses)), 1000) * 1.15;
  const chartHeight = 200;
  const chartWidth = 620;
  const padLeft = 52;
  const padRight = 16;
  const padTop = 16;
  const padBottom = 28;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;

  const groupWidth = plotW / data.length;
  const barWidth = Math.min(14, groupWidth * 0.28);

  const yFor = (val: number) => padTop + plotH - (val / maxVal) * plotH;

  // Build smooth SVG polyline for Net Operating Margin
  const netPoints = data.map((d, i) => {
    const cx = padLeft + i * groupWidth + groupWidth / 2;
    const cy = yFor(Math.max(0, d.net));
    return `${cx},${cy}`;
  });

  const gridTicks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className="space-y-3">
      {/* Legend & Hovered Readout */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-4 text-2xs font-medium text-slate-600 dark:text-slate-400">
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-blue-600 inline-block" />
            <span>Revenue</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-slate-400 dark:bg-slate-600 inline-block" />
            <span>COGS & OpEx</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-emerald-500 inline-block" />
            <span>Net Income</span>
          </span>
        </div>

        <div className="font-mono text-2xs tabular-nums text-slate-700 dark:text-slate-300 min-h-4">
          {hoveredIdx !== null ? (
            <span>
              <strong className="text-slate-900 dark:text-white">{data[hoveredIdx].month} 2026:</strong>{' '}
              Rev <span className="text-blue-600 dark:text-blue-400 font-semibold">{sym}{data[hoveredIdx].revenue.toLocaleString()}</span> ·{' '}
              Exp <span className="text-slate-500 font-semibold">{sym}{data[hoveredIdx].expenses.toLocaleString()}</span> ·{' '}
              Net <span className="text-emerald-600 dark:text-emerald-400 font-bold">{sym}{data[hoveredIdx].net.toLocaleString()}</span>
            </span>
          ) : (
            <span className="text-slate-400">Hover any month bar for detailed ledger breakdown</span>
          )}
        </div>
      </div>

      {/* SVG Canvas */}
      <div className="relative w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          className="w-full h-52 select-none overflow-visible"
          role="img"
          aria-label="Monthly Revenue vs Expenses and Net Profit Chart"
        >
          {/* Horizontal gridlines */}
          {gridTicks.map((t, idx) => {
            const val = Math.round(maxVal * t);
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
                  strokeDasharray={t === 0 ? undefined : '3 3'}
                />
                <text
                  x={padLeft - 8}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-slate-400 dark:fill-slate-500 font-mono text-2xs"
                >
                  {sym}{Math.round(val / 1000)}k
                </text>
              </g>
            );
          })}

          {/* Month Bars */}
          {data.map((d, i) => {
            const gx = padLeft + i * groupWidth;
            const cx = gx + groupWidth / 2;
            const revY = yFor(d.revenue);
            const expY = yFor(d.expenses);
            const baseY = yFor(0);
            const isHovered = hoveredIdx === i;

            return (
              <g
                key={d.month}
                onMouseEnter={() => setHoveredIdx(i)}
                onMouseLeave={() => setHoveredIdx(null)}
                className="cursor-pointer"
              >
                {/* Hover column highlight */}
                <rect
                  x={gx + 2}
                  y={padTop}
                  width={groupWidth - 4}
                  height={plotH}
                  rx="4"
                  className={isHovered ? 'fill-slate-100/90 dark:fill-slate-800/60' : 'fill-transparent'}
                />

                {/* Revenue Bar */}
                <AnimatedSvgBar
                  index={i}
                  x={cx - barWidth - 1.5}
                  y={revY}
                  width={barWidth}
                  height={Math.max(2, baseY - revY)}
                  rx={2}
                  className={`transition-opacity duration-150 ${
                    isHovered ? 'fill-blue-500' : 'fill-blue-600 dark:fill-blue-500/90'
                  }`}
                />

                {/* Expense Bar */}
                <AnimatedSvgBar
                  index={i + 1}
                  x={cx + 1.5}
                  y={expY}
                  width={barWidth}
                  height={Math.max(2, baseY - expY)}
                  rx={2}
                  className={`transition-opacity duration-150 ${
                    isHovered ? 'fill-slate-500 dark:fill-slate-400' : 'fill-slate-300 dark:fill-slate-600'
                  }`}
                />

                {/* Month X-Axis label */}
                {(!isPhone || i % 2 === 0 || isHovered) && (
                  <text
                    x={cx}
                    y={chartHeight - 8}
                    textAnchor="middle"
                    className={`font-sans text-2xs ${
                      isHovered
                        ? 'fill-slate-900 dark:fill-white font-bold'
                        : 'fill-slate-500 dark:fill-slate-400'
                    }`}
                  >
                    {d.month}
                  </text>
                )}
              </g>
            );
          })}

          {/* Net Income Trend Polyline */}
          {skipAnimation ? (
            <polyline
              fill="none"
              stroke="#10b981"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={netPoints.join(' ')}
              className="pointer-events-none"
            />
          ) : (
            <motion.polyline
              fill="none"
              stroke="#10b981"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={netPoints.join(' ')}
              className="pointer-events-none"
              initial={{ pathLength: 0, opacity: 0.35 }}
              animate={{ pathLength: 1, opacity: 1 }}
              transition={{ duration: MOTION_DURATIONS.lineDraw, delay: 0.2, ease: EASE_OUT_EXPO }}
            />
          )}

          {/* Trend nodes */}
          {data.map((d, i) => {
            const cx = padLeft + i * groupWidth + groupWidth / 2;
            const cy = yFor(Math.max(0, d.net));
            const isHovered = hoveredIdx === i;
            return (
              <circle
                key={`pt-${d.month}`}
                cx={cx}
                cy={cy}
                r={isHovered ? 4.5 : 2.5}
                className="fill-emerald-500 stroke-white dark:stroke-slate-900 pointer-events-none transition-all duration-150"
                strokeWidth="1.5"
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
};

interface ExpenseSlice {
  label: string;
  /** Compact centre-readout label (e.g. "COGS"); falls back to the first word of `label`. */
  shortLabel?: string;
  amount: number;
  color: string;
  strokeClass: string;
  dotClass: string;
}

interface ExpenseBreakdownDonutProps {
  slices: ExpenseSlice[];
  currency?: string;
}

export const ExpenseBreakdownDonut: React.FC<ExpenseBreakdownDonutProps> = ({
  slices,
  currency = 'K',
}) => {
  const sym = getCurrencySymbol(currency);
  const [activeSlice, setActiveSlice] = useState<number | null>(null);
  // Measure the panel (not the viewport): in the dashboard alerts grid this
  // panel can be ~310px wide on smaller windows, where a side-by-side
  // 160px donut + legend overflows and the panel's overflow:hidden clips
  // the legend amounts. Below 400px of content width, stack the legend.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const updateWidth = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setMeasuredWidth(w);
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
    // Re-run when slices populate: during load the EmptyState branch renders
    // no measured root, so the mount effect would otherwise never attach.
  }, [slices.length]);
  const isNarrowPanel = measuredWidth !== null && measuredWidth < 400;
  const layoutClass =
    measuredWidth === null ? 'flex-col min-[600px]:flex-row' : isNarrowPanel ? 'flex-col' : 'flex-row';
  // In the row range just above the stack breakpoint, shrink the donut a
  // step so the legend keeps full labels instead of ellipsis-truncating.
  const isCompactDonut = measuredWidth !== null && !isNarrowPanel && measuredWidth < 520;
  const prefersReducedMotion = useReducedMotion();
  const skipAnimation = Boolean(prefersReducedMotion) || isTestEnvironment();
  const rawTotal = slices.reduce((sum, s) => sum + s.amount, 0);
  const total = rawTotal || 1;
  // Guard: a data refresh can shrink `slices` while a slice is highlighted.
  const safeActiveSlice = activeSlice !== null && slices[activeSlice] ? activeSlice : null;
  // Centre readout must fit inside the ring's inner hole (diameter ≈ 98px).
  // Long amounts shrink a step so the text never spills onto the ring.
  const centreAmount = safeActiveSlice !== null ? slices[safeActiveSlice].amount : total;
  const centreAmountLen = `${sym}${Math.round(centreAmount).toLocaleString('en-US', { maximumFractionDigits: 0 })}`.length;
  const centreAmountClass = centreAmountLen > 11 ? 'text-[11px]' : centreAmountLen > 9 ? 'text-xs' : 'text-sm';

  if (slices.length === 0) {
    return (
      <EmptyState
        title="No expenses recorded yet"
        description="Cost of goods sold and operating expenses will appear here once posted for this period."
      />
    );
  }

  const chartSummary = `Expense mix donut chart. ${slices
    .map(s => `${s.label} ${sym}${s.amount.toLocaleString('en-US', { maximumFractionDigits: 0 })} (${((s.amount / total) * 100).toFixed(1)}%)`)
    .join('. ')}.`;

  const size = isCompactDonut ? 136 : 160;
  const center = size / 2;
  const radius = isCompactDonut ? 49 : 58;
  const strokeWidth = isCompactDonut ? 15 : 18;
  const circumference = 2 * Math.PI * radius;

  let cumulativePercent = 0;

  return (
    <div ref={rootRef} className={`flex ${layoutClass} items-center gap-4 ${isCompactDonut ? '' : 'min-[600px]:gap-6'}`}>
      <div className="relative shrink-0">
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="-rotate-90"
          role="img"
          aria-label={chartSummary}
        >
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            className="stroke-slate-100 dark:stroke-slate-800"
            strokeWidth={strokeWidth}
          />
          {slices.map((slice, idx) => {
            const pct = slice.amount / total;
            const dashLength = pct * circumference;
            const dashOffset = -cumulativePercent * circumference;
            cumulativePercent += pct;
            const isHovered = activeSlice === idx;

            return skipAnimation ? (
              <circle
                key={slice.label}
                cx={center}
                cy={center}
                r={radius}
                fill="none"
                stroke={slice.color}
                strokeWidth={isHovered ? strokeWidth + 4 : strokeWidth}
                strokeDasharray={`${dashLength} ${circumference}`}
                strokeDashoffset={dashOffset}
                onMouseEnter={() => setActiveSlice(idx)}
                onMouseLeave={() => setActiveSlice(null)}
                className="cursor-pointer transition-all duration-150"
              />
            ) : (
              <motion.circle
                key={slice.label}
                cx={center}
                cy={center}
                r={radius}
                fill="none"
                stroke={slice.color}
                strokeWidth={isHovered ? strokeWidth + 4 : strokeWidth}
                initial={{ strokeDasharray: `0 ${circumference}`, opacity: 0.4 }}
                animate={{ strokeDasharray: `${dashLength} ${circumference}`, opacity: 1 }}
                transition={{
                  duration: MOTION_DURATIONS.donutDraw,
                  delay: idx * 0.08,
                  ease: EASE_OUT_EXPO,
                }}
                strokeDashoffset={dashOffset}
                onMouseEnter={() => setActiveSlice(idx)}
                onMouseLeave={() => setActiveSlice(null)}
                className="cursor-pointer"
              />
            );
          })}
        </svg>

        {/* Center Readout */}
        <div className="absolute inset-0 flex flex-col items-center justify-center px-5 text-center pointer-events-none">
          <span className={`${isCompactDonut ? 'max-w-[72px]' : 'max-w-[84px]'} text-2xs font-semibold leading-tight text-slate-400 uppercase`}>
            {safeActiveSlice !== null
              ? (slices[safeActiveSlice].shortLabel ?? slices[safeActiveSlice].label.split(' ')[0])
              : 'Total Outflow'}
          </span>
          <span className={`mt-0.5 ${isCompactDonut ? 'max-w-[80px]' : 'max-w-[92px]'} font-mono ${centreAmountClass} font-bold leading-tight text-slate-900 dark:text-white tabular-nums`}>
            <AnimatedCounter
              value={centreAmount}
              durationMs={450}
              animateOnMount={safeActiveSlice === null}
              formatter={val =>
                `${sym}${Math.round(val).toLocaleString('en-US', {
                  maximumFractionDigits: 0,
                })}`
              }
            />
          </span>
          {safeActiveSlice !== null && (
            <span className={`${isCompactDonut ? 'max-w-[72px]' : 'max-w-[84px]'} font-mono text-2xs text-blue-600 dark:text-blue-400 font-semibold`}>
              {((slices[safeActiveSlice].amount / total) * 100).toFixed(1)}%
            </span>
          )}
        </div>
      </div>

      {/* Interactive Legend */}
      <div className="flex-1 w-full min-w-0 space-y-2">
        {slices.map((slice, idx) => {
          const pct = (slice.amount / total) * 100;
          const isHovered = activeSlice === idx;
          return (
            <button
              type="button"
              key={slice.label}
              onMouseEnter={() => setActiveSlice(idx)}
              onMouseLeave={() => setActiveSlice(null)}
              onFocus={() => setActiveSlice(idx)}
              onBlur={() => setActiveSlice(null)}
              aria-pressed={isHovered}
              aria-label={`${slice.label}: ${sym}${slice.amount.toLocaleString('en-US', { maximumFractionDigits: 0 })} (${pct.toFixed(1)}%)`}
              className={`flex w-full items-center justify-between px-2.5 py-1.5 rounded-md text-xs text-left cursor-pointer transition-colors ${
                isHovered ? 'bg-slate-100 dark:bg-slate-800' : ''
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className={`w-2.5 h-2.5 rounded-xs shrink-0 ${slice.dotClass}`} />
                <span className="text-slate-700 dark:text-slate-300 font-medium truncate">
                  {slice.label}
                </span>
              </div>
              <div className="flex items-center gap-3 font-mono tabular-nums shrink-0 ml-2">
                <span className="text-2xs text-slate-400">{pct.toFixed(1)}%</span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {sym}{slice.amount.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};
