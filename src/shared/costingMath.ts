/**
 * Authoritative Fixed-Point Costing & Conversion Arithmetic
 *
 * All quantities and unit costs use exact scaled BigInt integer arithmetic
 * (SCALE6 = 1,000,000 for 6dp quantities/unit costs; SCALE4 = 10,000 for 4dp
 * ledger/financial amounts) to eliminate floating-point drift across BOM rollups,
 * purchase-to-inventory conversions, moving weighted averages, and margin calculations.
 */

import { formatDecimal2, formatDecimal4, parseDecimal4, type RoundingMode } from './decimal.ts';

export const SCALE6 = 1_000_000n;
export const SCALE4 = 10_000n;

export function parseDecimal6(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined || value === '') return 0n;
  if (typeof value === 'bigint') return value * SCALE6;

  const raw = typeof value === 'number' ? String(value) : value.trim();
  if (!raw) return 0n;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) {
    throw new Error(`Invalid decimal value: "${raw}"`);
  }

  const neg = raw.startsWith('-');
  const unsigned = raw.replace(/^[+-]/, '');
  const [intPartRaw, fracPartRaw = ''] = unsigned.split('.');
  const intPart = BigInt(intPartRaw || '0');

  if (fracPartRaw.length <= 6) {
    const padded = fracPartRaw.padEnd(6, '0');
    const scaled = intPart * SCALE6 + BigInt(padded);
    return neg ? -scaled : scaled;
  }

  // HALF_EVEN beyond 6 fractional places
  const head6 = BigInt(fracPartRaw.slice(0, 6));
  const nextDigit = Number(fracPartRaw[6]);
  const restNonZero = /[1-9]/.test(fracPartRaw.slice(7));
  let roundedHead = head6;
  if (nextDigit > 5 || (nextDigit === 5 && (restNonZero || head6 % 2n === 1n))) {
    roundedHead += 1n;
  }
  const scaled = intPart * SCALE6 + roundedHead;
  return neg ? -scaled : scaled;
}

export function formatDecimal6(scaled: bigint): string {
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  const whole = abs / SCALE6;
  const frac = (abs % SCALE6).toString().padStart(6, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function divRoundBigInt(num: bigint, den: bigint, mode: RoundingMode = 'HALF_EVEN'): bigint {
  if (den === 0n) {
    throw new Error('Division by zero in costing arithmetic');
  }
  const neg = (num < 0n) !== (den < 0n);
  const absNum = num < 0n ? -num : num;
  const absDen = den < 0n ? -den : den;
  const q = absNum / absDen;
  const r = absNum % absDen;
  const twiceR = r * 2n;

  let rounded = q;
  if (twiceR > absDen) {
    rounded += 1n;
  } else if (twiceR === absDen) {
    if (mode === 'HALF_UP' || q % 2n === 1n) {
      rounded += 1n;
    }
  }
  return neg ? -rounded : rounded;
}

export function mulRound6(a6: bigint, b6: bigint, mode: RoundingMode = 'HALF_EVEN'): bigint {
  return divRoundBigInt(a6 * b6, SCALE6, mode);
}

export function divRound6(a6: bigint, b6: bigint, mode: RoundingMode = 'HALF_EVEN'): bigint {
  return divRoundBigInt(a6 * SCALE6, b6, mode);
}

export function round6To4(scaled6: bigint, mode: RoundingMode = 'HALF_EVEN'): bigint {
  return divRoundBigInt(scaled6, 100n, mode);
}

export function scale4To6(scaled4: bigint): bigint {
  return scaled4 * 100n;
}

export function scale6To2Number(scaled6: bigint, mode: RoundingMode = 'HALF_EVEN'): number {
  return Number(formatDecimal2(round6To4(scaled6, mode), mode));
}

/**
 * Converts purchase quantity into inventory/base units:
 * inventoryQty = purchaseQty * conversionFactor
 */
export function convertPurchaseToInventoryQty6(
  purchaseQty6: bigint,
  conversionFactor6: bigint,
  mode: RoundingMode = 'HALF_EVEN'
): bigint {
  if (conversionFactor6 <= 0n) {
    throw new Error('Conversion factor must be greater than zero');
  }
  return mulRound6(purchaseQty6, conversionFactor6, mode);
}

/**
 * Converts inventory/base quantity into purchase-unit equivalent:
 * purchaseQty = inventoryQty / conversionFactor
 */
export function convertInventoryToPurchaseQty6(
  inventoryQty6: bigint,
  conversionFactor6: bigint,
  mode: RoundingMode = 'HALF_EVEN'
): bigint {
  if (conversionFactor6 <= 0n) {
    throw new Error('Conversion factor must be greater than zero');
  }
  return divRound6(inventoryQty6, conversionFactor6, mode);
}

/**
 * Derives authoritative cost per inventory/base unit from cost per purchase unit:
 * inventoryUnitCost = purchaseUnitCost / conversionFactor
 */
export function calcInventoryUnitCostFromPurchase6(
  purchaseUnitCost6: bigint,
  conversionFactor6: bigint,
  mode: RoundingMode = 'HALF_EVEN'
): bigint {
  if (conversionFactor6 <= 0n) {
    throw new Error('Conversion factor must be greater than zero');
  }
  if (purchaseUnitCost6 < 0n) {
    throw new Error('Purchase unit cost cannot be negative');
  }
  return divRound6(purchaseUnitCost6, conversionFactor6, mode);
}

/**
 * Derives equivalent purchase-unit cost from inventory/base unit cost:
 * purchaseUnitCost = inventoryUnitCost * conversionFactor
 */
export function calcPurchaseUnitCostFromInventory6(
  inventoryUnitCost6: bigint,
  conversionFactor6: bigint,
  mode: RoundingMode = 'HALF_EVEN'
): bigint {
  if (conversionFactor6 <= 0n) {
    throw new Error('Conversion factor must be greater than zero');
  }
  return mulRound6(inventoryUnitCost6, conversionFactor6, mode);
}

/**
 * Computes moving weighted-average cost per inventory/base unit upon purchase receipt:
 * nextAvgCost = (currentOnHand * currentAvgCost + receivedTotalCost) / (currentOnHand + receivedQty)
 */
export function calcWeightedAvgInventoryUnitCost6(params: {
  currentQty6: bigint;
  currentAvgCost6: bigint;
  receivedQty6: bigint;
  receivedTotalCost6: bigint;
  mode?: RoundingMode;
}): bigint {
  const mode = params.mode ?? 'HALF_EVEN';
  const nextQty6 = params.currentQty6 + params.receivedQty6;
  if (nextQty6 <= 0n) {
    return params.receivedQty6 > 0n ? divRound6(params.receivedTotalCost6, params.receivedQty6, mode) : 0n;
  }
  const baseQty6 = params.currentQty6 > 0n ? params.currentQty6 : 0n;
  const currentValue4 = round6To4(mulRound6(baseQty6, params.currentAvgCost6, mode), mode);
  const receivedValue4 = round6To4(params.receivedTotalCost6, mode);
  const nextValue6 = scale4To6(currentValue4 + receivedValue4);
  return divRound6(nextValue6, nextQty6, mode);
}

/**
 * Resolves authoritative inventory/usage unit cost for a raw material or stationery item:
 * Weighted average (per inventory unit) takes precedence when positive; otherwise derives
 * from purchaseUnitCost / conversionFactor or stored unit_cost.
 */
export function resolveRawMaterialUsageUnitCost6(params: {
  avgCost6: bigint;
  purchaseUnitCost6: bigint;
  unitCost6: bigint;
  conversionFactor6: bigint;
  mode?: RoundingMode;
}): bigint {
  if (params.avgCost6 > 0n) return params.avgCost6;
  if (params.purchaseUnitCost6 > 0n && params.conversionFactor6 > 0n) {
    return calcInventoryUnitCostFromPurchase6(params.purchaseUnitCost6, params.conversionFactor6, params.mode ?? 'HALF_EVEN');
  }
  return params.unitCost6 > 0n ? params.unitCost6 : 0n;
}

/**
 * Calculates commercial selling price vs authoritative cost unit profit & gross margin:
 * - unitProfit = sellingPrice - unitCost
 * - grossMarginPctExact = (unitProfit / sellingPrice) * 100
 * - grossMarginPct2 = HALF_EVEN rounded 2dp number (e.g. 56.92)
 */
export function calcGrossMarginMetrics(params: {
  sellingPrice: string | number | bigint | null | undefined;
  unitCost: string | number | bigint | null | undefined;
  mode?: RoundingMode;
}): {
  sellingPrice4: bigint;
  unitCost4: bigint;
  unitProfit4: bigint;
  grossMarginPctExact: number | null;
  grossMarginPct2: number | null;
  grossMarginDisplay: string | null;
} {
  const mode = params.mode ?? 'HALF_EVEN';
  const sellingPrice4 = parseDecimal4(params.sellingPrice);
  const unitCost4 = parseDecimal4(params.unitCost);
  const unitProfit4 = sellingPrice4 - unitCost4;

  if (sellingPrice4 <= 0n) {
    return {
      sellingPrice4,
      unitCost4,
      unitProfit4,
      grossMarginPctExact: null,
      grossMarginPct2: null,
      grossMarginDisplay: null,
    };
  }

  // Scale to 8 fractional percent places in BigInt for precision (1% = 100_000_000n)
  const pctScaled8 = divRoundBigInt(unitProfit4 * 100_000_000_00n, sellingPrice4, mode);
  const grossMarginPctExact = Number(pctScaled8) / 100_000_000;
  const pctScaled4 = divRoundBigInt(unitProfit4 * 100_0000n, sellingPrice4, mode);
  const pctDisplay = formatDecimal2(pctScaled4, mode);
  return {
    sellingPrice4,
    unitCost4,
    unitProfit4,
    grossMarginPctExact,
    grossMarginPct2: Number(pctDisplay),
    grossMarginDisplay: `${pctDisplay}%`,
  };
}
