/**
 * Currency catalogue and formatting helpers.
 *
 * Malawi Kwacha (`MWK`, symbol `K`) is the application's default currency and
 * the first entry in every selector. The symbol is shared with the Zambian
 * Kwacha, so the legacy `ZMW` code is intentionally mapped to `K` as well.
 */
export interface CurrencyDefinition {
  /** ISO 4217 code. */
  code: string;
  /** Display symbol (e.g. `K`). */
  symbol: string;
  /** Human-readable name. */
  name: string;
  /** Minor-unit digits used by default when formatting. */
  decimals: number;
}

export const MALAWI_KWACHA: CurrencyDefinition = {
  code: 'MWK',
  symbol: 'K',
  name: 'Malawi Kwacha',
  decimals: 2,
};

/** ISO code of the default (base) currency. */
export const DEFAULT_CURRENCY = MALAWI_KWACHA.code;
/** Symbol of the default (base) currency. */
export const DEFAULT_CURRENCY_SYMBOL = MALAWI_KWACHA.symbol;

/** Currency catalogue. MWK is first so selectors naturally default to it. */
export const CURRENCY_CATALOGUE: CurrencyDefinition[] = [
  MALAWI_KWACHA,
  { code: 'USD', symbol: '$', name: 'US Dollar', decimals: 2 },
  { code: 'ZAR', symbol: 'R', name: 'South African Rand', decimals: 2 },
  { code: 'GBP', symbol: '£', name: 'British Pound', decimals: 2 },
  { code: 'EUR', symbol: '€', name: 'Euro', decimals: 2 },
  { code: 'KES', symbol: 'KSh', name: 'Kenyan Shilling', decimals: 2 },
  { code: 'NGN', symbol: '₦', name: 'Nigerian Naira', decimals: 2 },
];

/** ISO codes in catalogue order (MWK first). */
export const CURRENCY_CODES = CURRENCY_CATALOGUE.map(currency => currency.code);

/** Ready-to-render `<option>` entries for currency selectors. */
export const CURRENCY_OPTIONS = CURRENCY_CATALOGUE.map(currency => ({
  value: currency.code,
  label: `${currency.code} — ${currency.name} (${currency.symbol})`,
}));

const CURRENCY_BY_CODE = new Map(CURRENCY_CATALOGUE.map(currency => [currency.code, currency]));

/**
 * Symbols for codes that are not in the catalogue (including legacy Zambian
 * Kwacha codes that share the `K` symbol with Malawi Kwacha).
 */
const SYMBOL_ALIASES: Record<string, string> = {
  MWK: 'K',
  ZMW: 'K',
  ZWG: 'K',
  K: 'K',
  USD: '$',
  ZAR: 'R',
  GBP: '£',
  EUR: '€',
  KES: 'KSh',
  NGN: '₦',
};

function normalizeCurrency(currency?: string): string {
  return String(currency || '').trim().toUpperCase();
}

/**
 * Resolves the display symbol for a currency code or symbol.
 *
 * Unknown values are returned unchanged so callers can still pass an
 * already-formatted symbol (e.g. `K`, `$`).
 */
export function getCurrencySymbol(currency?: string): string {
  const trimmed = String(currency || '').trim();
  if (!trimmed) return DEFAULT_CURRENCY_SYMBOL;

  const upper = trimmed.toUpperCase();
  const definition = CURRENCY_BY_CODE.get(upper);
  if (definition) return definition.symbol;

  return SYMBOL_ALIASES[upper] ?? trimmed;
}

/** Resolves the human-readable name for a currency code. */
export function getCurrencyName(currency?: string): string {
  const upper = normalizeCurrency(currency);
  const definition = CURRENCY_BY_CODE.get(upper);
  if (definition) return definition.name;
  if (upper === 'ZMW' || upper === 'ZWG' || upper === 'K') return MALAWI_KWACHA.name;
  return upper || MALAWI_KWACHA.name;
}

/** True when the value resolves to Malawi Kwacha. */
export function isMalawiKwacha(currency?: string): boolean {
  const upper = normalizeCurrency(currency);
  return upper === 'MWK' || upper === 'K' || upper === 'ZMW' || upper === 'ZWG';
}

export function formatCurrency(
  amount: number,
  currency: string = DEFAULT_CURRENCY,
  options?: {
    decimals?: number;
    showSign?: boolean;
  }
): string {
  const symbol = getCurrencySymbol(currency);
  const definition = CURRENCY_BY_CODE.get(normalizeCurrency(currency));
  const decimals = options?.decimals ?? definition?.decimals ?? 2;
  const isNegative = amount < 0;
  const absFormatted = Math.abs(amount).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });

  if (isNegative) {
    return `-${symbol}${absFormatted}`;
  }
  if (options?.showSign && amount > 0) {
    return `+${symbol}${absFormatted}`;
  }
  return `${symbol}${absFormatted}`;
}

export function formatCompactCurrency(
  amount: number,
  currency: string = DEFAULT_CURRENCY
): string {
  const symbol = getCurrencySymbol(currency);
  const absVal = Math.abs(amount);
  const sign = amount < 0 ? '-' : '';
  if (absVal >= 1_000_000) {
    return `${sign}${symbol}${(absVal / 1_000_000).toFixed(1)}M`;
  }
  if (absVal >= 1_000) {
    return `${sign}${symbol}${(absVal / 1_000).toFixed(0)}k`;
  }
  return `${sign}${symbol}${absVal.toFixed(0)}`;
}

export function getCurrencyWord(currency?: string): string {
  const upper = normalizeCurrency(currency);
  if (isMalawiKwacha(upper)) return 'Kwacha';
  if (upper === 'USD') return 'Dollars';
  if (upper === 'ZAR') return 'Rand';
  if (upper === 'GBP') return 'Pounds';
  if (upper === 'EUR') return 'Euros';
  if (upper === 'KES') return 'Shillings';
  if (upper === 'NGN') return 'Naira';
  return getCurrencySymbol(currency);
}
