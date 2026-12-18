/**
 * Transport Reserve Sanitizer
 *
 * Transport Reserve data is strictly internal ERP information and must never
 * appear on any generated customer-facing PDF, printable view, customer
 * statement, invoice screen, or preview payload.
 *
 * This module provides runtime recursive stripping (not CSS hiding) across
 * backend API responses, document preview mappers, and React-PDF templates.
 */

const EXACT_INTERNAL_KEYS = new Set([
  'transportreserve',
  'transportreserveestimate',
  'estimatedtransportreserve',
  'transportreservesummary',
  'transportreservecontribution',
  'transportreserveledger',
  'transportreserveentries',
  'reservepercentage',
  'reserveratepercent',
  'reservecontribution',
  'reserveamount',
  'ratepercent',
  'estimatedcontribution',
  'netaccumulatedcontributions',
  'grosscontributions',
  'invoicesubtotalexcltax',
]);

function normalizeKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
}

export function isTransportReserveFieldKey(key: string): boolean {
  const norm = normalizeKey(key);
  if (!norm) return false;
  if (EXACT_INTERNAL_KEYS.has(norm)) return true;
  if (norm.startsWith('transportreserve')) return true;
  if (
    /^reserve(contribution|percentage|percent|rate|amount|estimate|ledger|summary|fund)/.test(
      norm
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Recursively strips all Transport Reserve internal keys from any payload,
 * returning a sanitized clone without mutating the caller's object.
 */
export function stripTransportReserveFields<T>(
  input: T,
  seen: WeakMap<object, unknown> = new WeakMap()
): T {
  if (input === null || input === undefined) return input;
  const t = typeof input;
  if (t !== 'object') return input;

  if (input instanceof Date) return input;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(input)) return input;
  if (ArrayBuffer.isView(input) || input instanceof ArrayBuffer) return input;

  const existing = seen.get(input as unknown as object);
  if (existing !== undefined) {
    return existing as T;
  }

  if (Array.isArray(input)) {
    const out: unknown[] = [];
    seen.set(input as unknown as object, out);
    for (let i = 0; i < input.length; i++) {
      out.push(stripTransportReserveFields(input[i], seen));
    }
    return out as unknown as T;
  }

  const src = input as Record<string, unknown>;
  const dst: Record<string, unknown> = {};
  seen.set(input as unknown as object, dst);

  for (const key of Object.keys(src)) {
    if (isTransportReserveFieldKey(key)) {
      continue;
    }
    dst[key] = stripTransportReserveFields(src[key], seen);
  }
  return dst as T;
}

/**
 * Deterministic HALF-EVEN 2-decimal estimate helper matching server BigInt
 * `roundMoney4(divRoundBigInt(subtotal4 * pct4, 1000000n, 'HALF_EVEN'))`.
 */
export function calculateEstimatedTransportReserve(
  subtotalExclTax: number,
  reservePercentage: number
): number {
  if (
    !Number.isFinite(subtotalExclTax) ||
    !Number.isFinite(reservePercentage) ||
    subtotalExclTax <= 0 ||
    reservePercentage <= 0
  ) {
    return 0;
  }
  const subtotal4 = BigInt(Math.round(subtotalExclTax * 10000));
  const pct4 = BigInt(Math.round(reservePercentage * 10000));
  if (subtotal4 <= 0n || pct4 <= 0n) return 0;

  const numerator = subtotal4 * pct4;
  const divisor = 1000000n;
  // Convert raw4 to cents (scale 2): divide by 100000000n with banker's rounding (HALF_EVEN)
  const scaleCents = divisor * 100n; // 100_000_000n
  const q = numerator / scaleCents;
  const r = numerator % scaleCents;
  const twiceR = r * 2n;
  let roundedCents = q;
  if (twiceR > scaleCents || (twiceR === scaleCents && q % 2n !== 0n)) {
    roundedCents = q + 1n;
  }
  return Number(roundedCents) / 100;
}
