import { AccountingError } from './accountingEngine.ts';
import { computeTax4, divRoundBigInt, parseDecimal6 } from './commercialHelpers.ts';
import { parseDecimal4, RoundingMode } from '../lib/decimal.ts';

export type HeaderDiscountType = 'amount' | 'percent';

export interface DiscountComputationInput {
  lines: Array<{ foreignAmount4: bigint; taxable: boolean }>;
  discountType?: string | null;
  discountValue?: string | number | null;
  discountAmount?: string | number | null;
  otherCharges?: string | number | null;
  isTaxExempt: boolean;
  taxRatePct6: bigint;
  roundingMode: RoundingMode;
}

export interface DiscountComputationResult {
  grossSubtotal4: bigint;
  discountType: HeaderDiscountType | null;
  discountValue4: bigint | null;
  discount4: bigint;
  otherCharges4: bigint;
  netSubtotal4: bigint;
  taxableBase4: bigint;
  tax4: bigint;
  total4: bigint;
}

export function normalizeDiscountType(raw: unknown): HeaderDiscountType | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().toLowerCase();
  if (!s) return null;
  if (s === 'percent' || s === '%' || s === 'percentage') return 'percent';
  if (s === 'amount' || s === 'k' || s === 'flat' || s === 'fixed_amount' || s === 'fixed') {
    return 'amount';
  }
  throw new AccountingError(
    400,
    `Invalid discountType '${String(raw)}'. Expected 'amount' or 'percent'.`,
    'INVALID_DISCOUNT_TYPE'
  );
}

export function computeDocumentDiscountsAndTotals(
  input: DiscountComputationInput
): DiscountComputationResult {
  const grossSubtotal4 = input.lines.reduce((sum, l) => sum + l.foreignAmount4, 0n);

  const otherCharges4 = parseDecimal4(input.otherCharges ?? 0);
  if (otherCharges4 < 0n) {
    throw new AccountingError(400, 'Other charges cannot be negative', 'INVALID_OTHER_CHARGES');
  }

  const parsedType = normalizeDiscountType(input.discountType);
  const hasExplicitVal =
    input.discountValue !== undefined &&
    input.discountValue !== null &&
    String(input.discountValue).trim() !== '';
  const hasExplicitAmt =
    input.discountAmount !== undefined &&
    input.discountAmount !== null &&
    String(input.discountAmount).trim() !== '';

  let discountType: HeaderDiscountType | null = null;
  let discountValue4: bigint | null = null;
  let discount4 = 0n;

  if (parsedType === 'percent') {
    const pct6 = parseDecimal6(input.discountValue ?? 0);
    if (pct6 < 0n || pct6 > 100_000_000n) {
      throw new AccountingError(
        400,
        'Percentage discount must be between 0% and 100%',
        'INVALID_DISCOUNT'
      );
    }
    if (pct6 > 0n) {
      discountType = 'percent';
      discountValue4 = parseDecimal4(input.discountValue ?? 0);
      discount4 = divRoundBigInt(grossSubtotal4 * pct6, 100_000_000n, input.roundingMode);
      if (discount4 > grossSubtotal4) discount4 = grossSubtotal4;
    }
  } else if (parsedType === 'amount' || hasExplicitVal || hasExplicitAmt) {
    const rawAmt = hasExplicitVal ? input.discountValue : input.discountAmount;
    const amt4 = parseDecimal4(rawAmt ?? 0);
    if (amt4 < 0n) {
      throw new AccountingError(400, 'Discount amount cannot be negative', 'INVALID_DISCOUNT');
    }
    if (amt4 > grossSubtotal4) {
      throw new AccountingError(
        400,
        'Discount amount cannot exceed subtotal',
        'DISCOUNT_EXCEEDS_SUBTOTAL'
      );
    }
    if (amt4 > 0n) {
      discountType = 'amount';
      discountValue4 = amt4;
      discount4 = amt4;
    }
  }

  const netSubtotal4 = grossSubtotal4 - discount4 + otherCharges4;

  const grossTaxable4 = input.lines.reduce(
    (sum, l) => sum + (l.taxable ? l.foreignAmount4 : 0n),
    0n
  );

  let taxableBase4 = 0n;
  let tax4 = 0n;
  if (!input.isTaxExempt && input.taxRatePct6 > 0n) {
    let taxableDiscount4 = 0n;
    if (discount4 > 0n && grossTaxable4 > 0n && grossSubtotal4 > 0n) {
      taxableDiscount4 =
        grossTaxable4 === grossSubtotal4
          ? discount4
          : divRoundBigInt(discount4 * grossTaxable4, grossSubtotal4, input.roundingMode);
    }
    taxableBase4 = grossTaxable4 - taxableDiscount4 + otherCharges4;
    if (taxableBase4 < 0n) taxableBase4 = 0n;
    tax4 = computeTax4(taxableBase4, input.taxRatePct6, input.roundingMode);
  }

  const total4 = netSubtotal4 + tax4;

  return {
    grossSubtotal4,
    discountType,
    discountValue4,
    discount4,
    otherCharges4,
    netSubtotal4,
    taxableBase4,
    tax4,
    total4,
  };
}
