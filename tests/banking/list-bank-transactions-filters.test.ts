/**
 * listBankTransactions filter contract (dashboard recent-feed fix).
 *
 * Verifies the optional fromDate/toDate/limit filters:
 *  - date bounds become SQL conditions with bound params (no interpolation);
 *  - results stay newest-first;
 *  - `limit` slices AFTER running balances are computed over the full
 *    filtered set, so returned rows keep correct chronological balances;
 *  - omitting the new filters preserves the legacy behaviour (all rows,
 *    newest-first) relied on by the register/context callers.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { listBankTransactions } from '../../src/server/services/bankingService.ts';

function row(id: number, date: string, amount: string) {
  return {
    id,
    account_id: 10,
    account_name: 'Operating Bank',
    bank_account_id: 5,
    txn_date: date,
    payee: `Payee ${id}`,
    txn_type: 'Deposit',
    ref_number: `REF-${id}`,
    memo: '',
    amount,
    is_cleared: true,
    status: 'posted',
    reconciliation_id: null,
    journal_txn_id: null,
    external_fitid: null,
    category: '',
    offset_account_id: null,
    vendor_id: null,
    customer_id: null,
    check_number: null,
    cd_check_number: null,
    printed_at: null,
    printed_by: null,
  };
}

// Chronological (ASC) rows, as the SQL ORDER BY returns them.
const ROWS = [row(1, '2026-01-05', '100.0000'), row(2, '2026-03-10', '50.0000'), row(3, '2026-06-20', '-30.0000')];

function fakeTx(rows: unknown[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    tx: {
      query: async (sql: string, params: unknown[]) => {
        calls.push({ sql, params });
        return { rows };
      },
    } as any,
  };
}

test('date-range + limit: bounded newest-first rows with correct running balances', async () => {
  const { tx, calls } = fakeTx(ROWS);
  const result = await listBankTransactions(tx, 7, {
    status: 'posted',
    fromDate: '2026-01-01',
    toDate: '2026-12-31',
    limit: 2,
  });

  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /bt\.txn_date >= \$3::date/);
  assert.match(calls[0].sql, /bt\.txn_date <= \$4::date/);
  assert.deepEqual(calls[0].params, [7, 'posted', '2026-01-01', '2026-12-31']);

  // Newest first, sliced to 2 AFTER balances: id3 balance = 100+50-30 = 120,
  // id2 balance = 100+50 = 150 (not recomputed over the 2-row window).
  assert.deepEqual(
    result.map(r => r.id),
    [3, 2]
  );
  assert.equal(result[0].runningBalance, 120);
  assert.equal(result[1].runningBalance, 150);
});

test('legacy behaviour without new filters: all rows newest-first, no date conditions', async () => {
  const { tx, calls } = fakeTx(ROWS);
  const result = await listBankTransactions(tx, 7, { status: 'posted' });

  assert.doesNotMatch(calls[0].sql, /txn_date >=/);
  assert.deepEqual(calls[0].params, [7, 'posted']);
  assert.deepEqual(
    result.map(r => r.id),
    [3, 2, 1]
  );
  assert.equal(result[2].runningBalance, 100);
});
