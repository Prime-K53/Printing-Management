import { describe, it, expect, vi, beforeEach } from 'vitest';

const requestJsonMock = vi.hoisted(() => vi.fn());

vi.mock('./http', () => ({
  requestJson: requestJsonMock,
  buildQuery: (params: Record<string, unknown> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    const s = qs.toString();
    return s ? `?${s}` : '';
  },
}));

import { commercialApi } from './commercialApi';

describe('commercialApi.getAccountStatement mapping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('maps backend {summary, transactions} shape onto the flat view shape with entries[]', async () => {
    requestJsonMock.mockResolvedValue({
      statement: {
        account: { id: 5, glAccountId: 42, code: '1010', name: 'Main Bank' },
        period: { startDate: '2026-12-01', endDate: '2026-12-31' },
        summary: {
          openingBalance: 1000,
          totalInflows: 250,
          totalOutflows: 40,
          netChange: 210,
          closingBalance: 1210,
          glClosingBalance: 1210,
          isReconciledToGl: true,
          transactionCount: 1,
        },
        transactions: [
          {
            id: 9,
            date: '2026-12-05',
            payee: 'Acme School',
            type: 'Sales Receipt',
            refNumber: 'RCPT-1',
            memo: '',
            category: 'Sales Receipt',
            offsetAccountName: 'Accounts Receivable',
            inflow: 250,
            outflow: 0,
            amount: 250,
            runningBalance: 1250,
            cleared: false,
            reconciliationId: null,
            journalTxnId: 77,
          },
        ],
      },
    });

    const stmt = await commercialApi.getAccountStatement(42, { startDate: '2026-12-01', endDate: '2026-12-31' });

    expect(stmt.startDate).toBe('2026-12-01');
    expect(stmt.endDate).toBe('2026-12-31');
    expect(stmt.openingBalance).toBe(1000);
    expect(stmt.totalInflows).toBe(250);
    expect(stmt.totalOutflows).toBe(40);
    expect(stmt.closingBalance).toBe(1210);
    expect(stmt.glBalance).toBe(1210);
    expect(stmt.isReconciledToGl).toBe(true);
    expect(Array.isArray(stmt.entries)).toBe(true);
    expect(stmt.entries).toHaveLength(1);
    expect(stmt.entries[0].payee).toBe('Acme School');
    expect(stmt.entries[0].netAmount).toBe(250);
    expect(stmt.entries[0].runningBalance).toBe(1250);
  });

  it('yields an empty entries array (never undefined) when the backend returns no transactions', async () => {
    requestJsonMock.mockResolvedValue({
      statement: {
        account: { id: 5 },
        period: { startDate: '2026-12-01', endDate: '2026-12-31' },
        summary: { openingBalance: 0, totalInflows: 0, totalOutflows: 0, closingBalance: 0, glClosingBalance: 0, isReconciledToGl: true },
        // transactions key absent entirely
      },
    });

    const stmt = await commercialApi.getAccountStatement(42);
    expect(stmt.entries).toEqual([]);
    expect(stmt.entries.length).toBe(0);
  });
});
