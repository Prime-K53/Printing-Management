import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateSalesTotals,
  aggregateTenders,
  buildReportNumber,
  classifyMovementTotals,
  computeCashDrawerReconciliation,
  escapeCsvCell,
  isIsoDate,
} from './posReportMath.ts';

test('isIsoDate validates calendar dates strictly', () => {
  assert.equal(isIsoDate('2026-12-22'), true);
  assert.equal(isIsoDate('2024-02-29'), true);
  assert.equal(isIsoDate('2025-02-29'), false);
  assert.equal(isIsoDate('2026-13-01'), false);
  assert.equal(isIsoDate('22-12-2026'), false);
  assert.equal(isIsoDate(''), false);
});

test('classifyMovementTotals groups cash in/out/deposits accurately', () => {
  const res = classifyMovementTotals([
    { movementType: 'cash_in', amount: 15000 },
    { movementType: 'paid_in', amount: 5000 },
    { movementType: 'cash_out', amount: 3000 },
    { movementType: 'paid_out', amount: 2500 },
    { movementType: 'deposit', amount: 10000 },
    { movementType: 'cash_in', amount: 0 },
  ]);
  assert.deepEqual(res, { cashIn: 20000, cashOut: 5500, cashDeposits: 10000 });
});

test('computeCashDrawerReconciliation matches posService formula and variance statuses', () => {
  const openDrawer = computeCashDrawerReconciliation({
    openingFloat: 50000,
    cashSales: 120000,
    cashIn: 10000,
    cashRefunds: 5000,
    cashOut: 8000,
    cashDeposits: 40000,
    actualCash: null,
  });
  // 50000 + 120000 + 10000 - 5000 - 8000 - 40000 = 127000
  assert.equal(openDrawer.expectedCash, 127000);
  assert.equal(openDrawer.actualCash, null);
  assert.equal(openDrawer.variance, null);
  assert.equal(openDrawer.varianceStatus, 'open');

  const overDrawer = computeCashDrawerReconciliation({
    openingFloat: 50000,
    cashSales: 100000,
    cashIn: 0,
    cashRefunds: 0,
    cashOut: 0,
    cashDeposits: 0,
    actualCash: 152500,
  });
  assert.equal(overDrawer.expectedCash, 150000);
  assert.equal(overDrawer.variance, 2500);
  assert.equal(overDrawer.varianceStatus, 'over');

  const shortDrawer = computeCashDrawerReconciliation({
    openingFloat: 50000,
    cashSales: 100000,
    cashIn: 0,
    cashRefunds: 0,
    cashOut: 0,
    cashDeposits: 0,
    actualCash: 148000,
  });
  assert.equal(shortDrawer.variance, -2000);
  assert.equal(shortDrawer.varianceStatus, 'short');

  const balanced = computeCashDrawerReconciliation({
    openingFloat: 100,
    cashSales: 50,
    cashIn: 0,
    cashRefunds: 0,
    cashOut: 0,
    cashDeposits: 0,
    actualCash: 150.005,
  });
  assert.equal(balanced.varianceStatus, 'balanced');
});

test('aggregateSalesTotals separates voids and completed refunds cleanly', () => {
  const summary = aggregateSalesTotals(
    [
      {
        grossSubtotal: 1000,
        promoDiscount: 100,
        referralDiscount: 50,
        totalDiscount: 150,
        netSubtotal: 850,
        taxAmount: 140.25,
        total: 990.25,
        refundedAmount: 0,
        status: 'completed',
      },
      {
        grossSubtotal: 500,
        promoDiscount: 0,
        referralDiscount: 0,
        totalDiscount: 0,
        netSubtotal: 500,
        taxAmount: 82.5,
        total: 582.5,
        refundedAmount: 0,
        status: 'on_account',
      },
      {
        grossSubtotal: 200,
        promoDiscount: 0,
        referralDiscount: 0,
        totalDiscount: 0,
        netSubtotal: 200,
        taxAmount: 33,
        total: 233,
        refundedAmount: 0,
        status: 'voided',
      },
    ],
    [
      { amount: 100, status: 'completed' },
      { amount: 50, status: 'reversed' },
    ]
  );

  assert.equal(summary.completedCount, 2);
  assert.equal(summary.voidedCount, 1);
  assert.equal(summary.refundedCount, 1);
  assert.equal(summary.grossSales, 1500);
  assert.equal(summary.totalDiscounts, 150);
  assert.equal(summary.netSales, 1350);
  assert.equal(summary.taxCollected, 222.75);
  assert.equal(summary.totalSales, 1572.75);
  assert.equal(summary.voidedTotal, 233);
  assert.equal(summary.refundedTotal, 100);
  assert.equal(summary.netRevenue, 1472.75);
  assert.equal(summary.averageBasketSize, 786.38);
});

test('aggregateTenders computes percentages and sorts descending', () => {
  const rows = aggregateTenders([
    { tenderMethod: 'Cash', amount: 300 },
    { tenderMethod: 'Card', amount: 100 },
    { tenderMethod: 'Cash', amount: 100 },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].method, 'Cash');
  assert.equal(rows[0].amount, 400);
  assert.equal(rows[0].count, 2);
  assert.equal(rows[0].sharePct, 80);
  assert.equal(rows[1].method, 'Card');
  assert.equal(rows[1].amount, 100);
  assert.equal(rows[1].sharePct, 20);
});

test('buildReportNumber and escapeCsvCell sanitize output safely', () => {
  assert.equal(buildReportNumber('Z', '2026-12-22'), 'Z-2026-12-22');
  assert.equal(escapeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(escapeCsvCell('Hello, "World"'), '"Hello, ""World"""');
});
