import { AccountingError } from '../services/accountingEngine.ts';

/**
 * Strictly parses a positive integer route/query identifier.
 * Rejects non-digit strings, decimals, zero, and negative numbers with HTTP 400
 * instead of passing NaN into PostgreSQL queries.
 */
export function parsePositiveIntParam(raw: unknown, label = 'id'): number {
  const str = String(raw ?? '').trim();
  if (!/^\d+$/.test(str)) {
    throw new AccountingError(400, `Invalid ${label}`, 'INVALID_ID');
  }
  const n = Number(str);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new AccountingError(400, `Invalid ${label}`, 'INVALID_ID');
  }
  return n;
}
