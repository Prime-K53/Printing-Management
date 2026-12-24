/**
 * Pure, deterministic management-intelligence math helpers shared by backend
 * services, frontend views, and unit tests.
 *
 * Financial arithmetic uses BigInt scaled fixed-point (SCALE4 = 10000n) from
 * `./decimal.ts` so KPIs, variances, and percentages avoid binary float drift.
 */
import {
  formatDecimal4,
  parseDecimal4,
  roundDivHalfUp,
  SCALE4,
  toMoneyNumber,
} from './decimal.ts';

export type ReportingPeriodPreset =
  | 'today'
  | 'week'
  | 'month'
  | 'quarter'
  | 'fy'
  | 'previous_period'
  | 'custom';

export interface ResolvedReportingPeriod {
  preset: ReportingPeriodPreset;
  label: string;
  startDate: string;
  endDate: string;
  days: number;
  prevLabel: string;
  prevStartDate: string;
  prevEndDate: string;
  prevDays: number;
  isEqualLength: boolean;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseUtcDate(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDaysIsoDate(iso: string, deltaDays: number): string {
  const d = parseUtcDate(iso);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return toIsoDate(d);
}

export function diffDaysInclusive(startIso: string, endIso: string): number {
  const a = parseUtcDate(startIso).getTime();
  const b = parseUtcDate(endIso).getTime();
  return Math.max(1, Math.round((b - a) / 86_400_000) + 1);
}

export function diffDaysSigned(fromIso: string, toIso: string): number {
  const a = parseUtcDate(fromIso).getTime();
  const b = parseUtcDate(toIso).getTime();
  return Math.round((b - a) / 86_400_000);
}

function startOfQuarter(year: number, month1: number): string {
  const qStartMonth = Math.floor((month1 - 1) / 3) * 3 + 1;
  return `${year}-${String(qStartMonth).padStart(2, '0')}-01`;
}

function endOfMonthIso(year: number, month1: number): string {
  const last = new Date(Date.UTC(year, month1, 0)).getUTCDate();
  return `${year}-${String(month1).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
}

export function resolveReportingPeriod(opts: {
  preset?: string;
  todayIso: string;
  startDate?: string;
  endDate?: string;
  fiscalYearStartMonth?: number;
}): ResolvedReportingPeriod {
  const today = ISO_DATE_RE.test(opts.todayIso) ? opts.todayIso : new Date().toISOString().slice(0, 10);
  const fyStartMonth = Math.min(12, Math.max(1, Math.floor(opts.fiscalYearStartMonth || 1)));
  const todayDate = parseUtcDate(today);
  const y = todayDate.getUTCFullYear();
  const m = todayDate.getUTCMonth() + 1;

  const validPresets: ReportingPeriodPreset[] = [
    'today',
    'week',
    'month',
    'quarter',
    'fy',
    'previous_period',
    'custom',
  ];
  const preset: ReportingPeriodPreset = validPresets.includes(opts.preset as ReportingPeriodPreset)
    ? (opts.preset as ReportingPeriodPreset)
    : opts.startDate && opts.endDate && ISO_DATE_RE.test(opts.startDate) && ISO_DATE_RE.test(opts.endDate)
      ? 'custom'
      : 'fy';

  let startDate = today;
  let endDate = today;
  let label = 'Today';

  if (preset === 'today') {
    startDate = today;
    endDate = today;
    label = 'Today';
  } else if (preset === 'week') {
    const dow = todayDate.getUTCDay(); // 0=Sun..6=Sat
    const mondayOffset = dow === 0 ? -6 : 1 - dow;
    startDate = addDaysIsoDate(today, mondayOffset);
    endDate = today;
    label = 'This Week';
  } else if (preset === 'month') {
    startDate = `${y}-${String(m).padStart(2, '0')}-01`;
    endDate = today;
    label = 'This Month (MTD)';
  } else if (preset === 'quarter') {
    startDate = startOfQuarter(y, m);
    endDate = today;
    const qNum = Math.floor((m - 1) / 3) + 1;
    label = `Q${qNum} ${y} (QTD)`;
  } else if (preset === 'previous_period') {
    const prevMonthDate = new Date(Date.UTC(y, m - 2, 1));
    const py = prevMonthDate.getUTCFullYear();
    const pm = prevMonthDate.getUTCMonth() + 1;
    startDate = `${py}-${String(pm).padStart(2, '0')}-01`;
    endDate = endOfMonthIso(py, pm);
    label = `Previous Month (${py}-${String(pm).padStart(2, '0')})`;
  } else if (preset === 'custom' && opts.startDate && opts.endDate && ISO_DATE_RE.test(opts.startDate) && ISO_DATE_RE.test(opts.endDate)) {
    startDate = opts.startDate <= opts.endDate ? opts.startDate : opts.endDate;
    endDate = opts.startDate <= opts.endDate ? opts.endDate : opts.startDate;
    label = `${startDate} to ${endDate}`;
  } else {
    // 'fy' (default)
    const fyYear = m >= fyStartMonth ? y : y - 1;
    startDate = `${fyYear}-${String(fyStartMonth).padStart(2, '0')}-01`;
    endDate = today;
    label = `FY-${fyYear} (YTD)`;
  }

  const days = diffDaysInclusive(startDate, endDate);
  const prevEndDate = addDaysIsoDate(startDate, -1);
  const prevStartDate = addDaysIsoDate(prevEndDate, -(days - 1));
  const prevDays = diffDaysInclusive(prevStartDate, prevEndDate);

  return {
    preset,
    label,
    startDate,
    endDate,
    days,
    prevLabel: `Prior ${days}d (${prevStartDate} to ${prevEndDate})`,
    prevStartDate,
    prevEndDate,
    prevDays,
    isEqualLength: days === prevDays,
  };
}

/**
 * Computes percentage (numerator / denominator * 100) using BigInt HALF_UP
 * arithmetic with 2 decimal display precision. Returns null if denominator is 0.
 */
export function computePctString(
  numerator4: bigint,
  denominator4: bigint
): string | null {
  if (denominator4 === 0n) return null;
  const scaled100 = numerator4 * 100n * 100n; // * 100 (%) * 100 (2 decimals)
  const rounded2 = roundDivHalfUp(scaled100, denominator4);
  const neg = rounded2 < 0n;
  const abs = neg ? -rounded2 : rounded2;
  const intPart = abs / 100n;
  const fracPart = String(abs % 100n).padStart(2, '0');
  return `${neg ? '-' : ''}${intPart}.${fracPart}`;
}

export interface PeriodChangeMetric {
  current: string;
  currentNumber: number;
  previous: string;
  previousNumber: number;
  changeAbs: string;
  changeAbsNumber: number;
  changePct: string | null;
}

export function computeChangeMetric(current4: bigint, previous4: bigint): PeriodChangeMetric {
  const diff4 = current4 - previous4;
  const absPrev4 = previous4 < 0n ? -previous4 : previous4;
  const changePct = absPrev4 > 0n ? computePctString(diff4, absPrev4) : null;
  return {
    current: formatDecimal4(current4),
    currentNumber: toMoneyNumber(current4),
    previous: formatDecimal4(previous4),
    previousNumber: toMoneyNumber(previous4),
    changeAbs: formatDecimal4(diff4),
    changeAbsNumber: toMoneyNumber(diff4),
    changePct,
  };
}

export function sumDecimal4(values: ReadonlyArray<string | number | bigint>): bigint {
  let acc = 0n;
  for (const v of values) {
    acc += typeof v === 'bigint' ? v : parseDecimal4(v);
  }
  return acc;
}

export function applyPercent4(amount4: bigint, pct: number): bigint {
  const clamped = Math.max(0, Math.min(100, pct));
  const pctScaled = BigInt(Math.round(clamped * 100)); // 0..10000
  return roundDivHalfUp(amount4 * pctScaled, 10000n);
}

export function divideMoney4(numerator4: bigint, divisor: bigint): bigint {
  if (divisor === 0n) return 0n;
  return roundDivHalfUp(numerator4, divisor);
}

export type DueAgingBucket = 'current' | '1-30' | '31-60' | '61-90' | '90+';

/**
 * Resolves AR ageing bucket strictly from due_date relative to asOfDate.
 */
export function resolveDueDateAgingBucket(
  dueDateIso: string,
  asOfIso: string
): { bucket: DueAgingBucket; daysOverdue: number } {
  const daysOverdue = diffDaysSigned(dueDateIso.slice(0, 10), asOfIso.slice(0, 10));
  if (daysOverdue <= 0) return { bucket: 'current', daysOverdue: 0 };
  if (daysOverdue <= 30) return { bucket: '1-30', daysOverdue };
  if (daysOverdue <= 60) return { bucket: '31-60', daysOverdue };
  if (daysOverdue <= 90) return { bucket: '61-90', daysOverdue };
  return { bucket: '90+', daysOverdue };
}

// ─── Explainable Deterministic Forecasting ───────────────────────────────────

export interface HistoricalSeriesPoint {
  period: string; // e.g. '2026-01'
  value: number;
}

export interface ForecastSeriesPoint {
  period: string;
  kind: 'actual' | 'forecast';
  value: number;
  lowerBound: number | null;
  upperBound: number | null;
  seasonalIndex: number | null;
}

export interface ExplainableForecastResult {
  method: 'seasonal_wma' | 'weighted_moving_average' | 'moving_average' | 'insufficient_data';
  methodologySummary: string;
  historicalPeriods: number;
  insufficientData: boolean;
  dataQualityWarning: string | null;
  hasSeasonalPattern: boolean;
  series: ForecastSeriesPoint[];
}

function addMonthsYm(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y || 2026, (m || 1) - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function roundMoney2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function computeMovingAverage(values: ReadonlyArray<number>, windowSize = 3): number {
  if (values.length === 0) return 0;
  const slice = values.slice(-Math.max(1, windowSize));
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

export function computeWeightedMovingAverage(values: ReadonlyArray<number>, windowSize = 3): number {
  if (values.length === 0) return 0;
  const slice = values.slice(-Math.max(1, windowSize));
  let weightedSum = 0;
  let weightTotal = 0;
  slice.forEach((v, idx) => {
    const w = idx + 1;
    weightedSum += v * w;
    weightTotal += w;
  });
  return weightTotal > 0 ? weightedSum / weightTotal : 0;
}

/**
 * Generates an explainable, auditable forecast from ordered monthly historical
 * actuals. Uses simple moving average, weighted moving average, and classical
 * monthly seasonal index when at least 12 distinct monthly points exist.
 *
 * Uncertainty bounds are derived from historical sample standard deviation and
 * widen conservatively with forecast horizon step.
 */
export function buildMonthlySalesForecast(
  historical: ReadonlyArray<HistoricalSeriesPoint>,
  horizonMonths = 3
): ExplainableForecastResult {
  const horizon = Math.min(12, Math.max(1, Math.round(horizonMonths || 3)));
  const clean = [...historical]
    .filter(p => /^\d{4}-\d{2}$/.test(p.period) && Number.isFinite(p.value))
    .sort((a, b) => a.period.localeCompare(b.period));

  const actualPoints: ForecastSeriesPoint[] = clean.map(p => ({
    period: p.period,
    kind: 'actual',
    value: roundMoney2(p.value),
    lowerBound: null,
    upperBound: null,
    seasonalIndex: null,
  }));

  if (clean.length === 0) {
    return {
      method: 'insufficient_data',
      methodologySummary: 'No posted historical monthly sales exist to produce a forecast.',
      historicalPeriods: 0,
      insufficientData: true,
      dataQualityWarning: 'No historical sales data available. Post invoices before relying on sales projections.',
      hasSeasonalPattern: false,
      series: [],
    };
  }

  const vals = clean.map(p => p.value);
  const lastYm = clean[clean.length - 1].period;

  if (clean.length < 3) {
    const baseAvg = computeMovingAverage(vals, vals.length);
    const forecastPoints: ForecastSeriesPoint[] = [];
    for (let i = 1; i <= horizon; i++) {
      forecastPoints.push({
        period: addMonthsYm(lastYm, i),
        kind: 'forecast',
        value: roundMoney2(Math.max(0, baseAvg)),
        lowerBound: roundMoney2(Math.max(0, baseAvg * 0.6)),
        upperBound: roundMoney2(Math.max(0, baseAvg * 1.4)),
        seasonalIndex: null,
      });
    }
    return {
      method: 'insufficient_data',
      methodologySummary: `Preliminary flat average over ${clean.length} month(s) of history; at least 3 months are required for trend weighting and 12 months for seasonal adjustment.`,
      historicalPeriods: clean.length,
      insufficientData: true,
      dataQualityWarning: `Only ${clean.length} month(s) of posted history available. Forecast carries wide uncertainty (±40%).`,
      hasSeasonalPattern: false,
      series: [...actualPoints, ...forecastPoints],
    };
  }

  // Standard deviation for transparent uncertainty bands
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, vals.length - 1);
  const stdDev = Math.sqrt(variance);

  // Detect seasonal indices if >= 12 months exist
  const hasSeasonal = clean.length >= 12 && mean > 0;
  const seasonalIndices = new Map<number, number>();
  if (hasSeasonal) {
    const monthBuckets = new Map<number, number[]>();
    for (const p of clean) {
      const monthNum = Number(p.period.slice(5, 7));
      const arr = monthBuckets.get(monthNum) || [];
      arr.push(p.value);
      monthBuckets.set(monthNum, arr);
    }
    for (const [monthNum, mVals] of monthBuckets.entries()) {
      const mAvg = mVals.reduce((a, b) => a + b, 0) / mVals.length;
      const idx = Math.min(2.5, Math.max(0.25, mAvg / mean));
      seasonalIndices.set(monthNum, Math.round(idx * 100) / 100);
    }
  }

  const baseLevel = clean.length >= 6
    ? computeWeightedMovingAverage(vals, 6)
    : computeWeightedMovingAverage(vals, 3);

  const forecastPoints: ForecastSeriesPoint[] = [];
  for (let i = 1; i <= horizon; i++) {
    const nextYm = addMonthsYm(lastYm, i);
    const mNum = Number(nextYm.slice(5, 7));
    const sIdx = hasSeasonal ? (seasonalIndices.get(mNum) ?? 1) : 1;
    const predicted = Math.max(0, baseLevel * sIdx);
    const spread = Math.max(predicted * 0.1, stdDev * Math.sqrt(1 + (i - 1) * 0.25));
    forecastPoints.push({
      period: nextYm,
      kind: 'forecast',
      value: roundMoney2(predicted),
      lowerBound: roundMoney2(Math.max(0, predicted - spread)),
      upperBound: roundMoney2(Math.max(0, predicted + spread)),
      seasonalIndex: hasSeasonal ? sIdx : null,
    });
  }

  const method = hasSeasonal ? 'seasonal_wma' : 'weighted_moving_average';
  const methodologySummary = hasSeasonal
    ? `Weighted moving average (6-month recency weights) adjusted by monthly historical seasonal indices across ${clean.length} months of posted invoices. Bounds reflect sample volatility widening over horizon.`
    : `Weighted moving average (${clean.length >= 6 ? 6 : 3}-month recency weights) over ${clean.length} months of posted invoices. Seasonal adjustment requires 12+ months of history.`;

  const zeroMonths = vals.filter(v => v === 0).length;
  const dataQualityWarning =
    clean.length < 12
      ? `Only ${clean.length} months of history available; seasonal patterns cannot yet be reliably separated.`
      : zeroMonths >= Math.ceil(clean.length * 0.3)
        ? `${zeroMonths} of ${clean.length} historical months have zero sales; review completeness before acting on forecasts.`
        : null;

  return {
    method,
    methodologySummary,
    historicalPeriods: clean.length,
    insufficientData: false,
    dataQualityWarning,
    hasSeasonalPattern: hasSeasonal,
    series: [...actualPoints, ...forecastPoints],
  };
}

export function formatMoney4Number(val4: bigint): number {
  return Number((val4 * 100n) / SCALE4) / 100;
}
