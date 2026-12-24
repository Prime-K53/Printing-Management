import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPercent4,
  buildMonthlySalesForecast,
  computeChangeMetric,
  computeMovingAverage,
  computePctString,
  computeWeightedMovingAverage,
  resolveDueDateAgingBucket,
  resolveReportingPeriod,
} from './managementMath.ts';
import { parseDecimal4 } from './decimal.ts';

test('resolveReportingPeriod returns equal-length prior periods for standard presets', () => {
  const mtd = resolveReportingPeriod({ preset: 'month', todayIso: '2026-03-15' });
  assert.equal(mtd.startDate, '2026-03-01');
  assert.equal(mtd.endDate, '2026-03-15');
  assert.equal(mtd.days, 15);
  assert.equal(mtd.prevDays, 15);
  assert.equal(mtd.prevEndDate, '2026-02-28');
  assert.equal(mtd.isEqualLength, true);

  const prev = resolveReportingPeriod({ preset: 'previous_period', todayIso: '2026-03-15' });
  assert.equal(prev.startDate, '2026-02-01');
  assert.equal(prev.endDate, '2026-02-28');
  assert.equal(prev.days, 28);
  assert.equal(prev.isEqualLength, true);

  const fy = resolveReportingPeriod({ preset: 'fy', todayIso: '2026-05-10', fiscalYearStartMonth: 4 });
  assert.equal(fy.startDate, '2026-04-01');
  assert.equal(fy.endDate, '2026-05-10');
});

test('BigInt percentage and change metrics handle zero denominators cleanly', () => {
  const m1 = computeChangeMetric(parseDecimal4('1500.00'), parseDecimal4('1000.00'));
  assert.equal(m1.changeAbsNumber, 500);
  assert.equal(m1.changePct, '50.00');

  const m2 = computeChangeMetric(parseDecimal4('500.00'), parseDecimal4('0.00'));
  assert.equal(m2.changeAbsNumber, 500);
  assert.equal(m2.changePct, null);

  assert.equal(computePctString(parseDecimal4('33.33'), parseDecimal4('100.00')), '33.33');
  assert.equal(computePctString(parseDecimal4('10.00'), 0n), null);
  assert.equal(applyPercent4(parseDecimal4('1000.00'), 85), parseDecimal4('850.00'));
});

test('resolveDueDateAgingBucket strictly ages from due date', () => {
  assert.deepEqual(resolveDueDateAgingBucket('2026-04-10', '2026-04-01'), { bucket: 'current', daysOverdue: 0 });
  assert.deepEqual(resolveDueDateAgingBucket('2026-04-01', '2026-04-01'), { bucket: 'current', daysOverdue: 0 });
  assert.deepEqual(resolveDueDateAgingBucket('2026-03-20', '2026-04-01'), { bucket: '1-30', daysOverdue: 12 });
  assert.deepEqual(resolveDueDateAgingBucket('2026-02-15', '2026-04-01'), { bucket: '31-60', daysOverdue: 45 });
  assert.deepEqual(resolveDueDateAgingBucket('2026-01-15', '2026-04-01'), { bucket: '61-90', daysOverdue: 76 });
  assert.deepEqual(resolveDueDateAgingBucket('2025-11-01', '2026-04-01'), { bucket: '90+', daysOverdue: 151 });
});

test('forecasting handles insufficient data, moving averages, and seasonal patterns', () => {
  const empty = buildMonthlySalesForecast([], 3);
  assert.equal(empty.insufficientData, true);
  assert.equal(empty.method, 'insufficient_data');
  assert.equal(empty.series.length, 0);

  const short = buildMonthlySalesForecast([
    { period: '2026-01', value: 1000 },
    { period: '2026-02', value: 2000 },
  ], 2);
  assert.equal(short.insufficientData, true);
  assert.equal(short.series.filter(s => s.kind === 'actual').length, 2);
  assert.equal(short.series.filter(s => s.kind === 'forecast').length, 2);

  assert.equal(computeMovingAverage([10, 20, 30], 3), 20);
  assert.equal(Math.round(computeWeightedMovingAverage([10, 20, 30], 3) * 100) / 100, 23.33);

  const twelve = Array.from({ length: 12 }, (_, i) => ({
    period: `2025-${String(i + 1).padStart(2, '0')}`,
    value: i === 11 ? 3000 : 1000,
  }));
  const seasonal = buildMonthlySalesForecast(twelve, 3);
  assert.equal(seasonal.insufficientData, false);
  assert.equal(seasonal.hasSeasonalPattern, true);
  assert.equal(seasonal.method, 'seasonal_wma');
  assert.equal(seasonal.series.filter(s => s.kind === 'forecast').length, 3);
  assert.ok(seasonal.series.filter(s => s.kind === 'forecast').every(p => p.lowerBound !== null && p.upperBound !== null));
});
