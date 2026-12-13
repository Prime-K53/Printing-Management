import { describe, expect, it } from 'vitest';
import {
  CURRENCY_CATALOGUE,
  CURRENCY_CODES,
  DEFAULT_CURRENCY,
  DEFAULT_CURRENCY_SYMBOL,
  MALAWI_KWACHA,
  formatCompactCurrency,
  formatCurrency,
  getCurrencyName,
  getCurrencySymbol,
  getCurrencyWord,
  isMalawiKwacha,
} from './currency';

describe('currency catalogue', () => {
  it('makes Malawi Kwacha the default and the first selectable currency', () => {
    expect(MALAWI_KWACHA).toMatchObject({ code: 'MWK', symbol: 'K', name: 'Malawi Kwacha' });
    expect(DEFAULT_CURRENCY).toBe('MWK');
    expect(DEFAULT_CURRENCY_SYMBOL).toBe('K');
    expect(CURRENCY_CATALOGUE[0]).toEqual(MALAWI_KWACHA);
    expect(CURRENCY_CODES[0]).toBe('MWK');
  });

  it('resolves the K symbol for Malawi Kwacha and legacy Kwacha codes', () => {
    expect(getCurrencySymbol('MWK')).toBe('K');
    expect(getCurrencySymbol('mwk')).toBe('K');
    expect(getCurrencySymbol('K')).toBe('K');
    expect(getCurrencySymbol('ZMW')).toBe('K');
    expect(getCurrencySymbol('ZWG')).toBe('K');
    expect(getCurrencySymbol()).toBe('K');
  });

  it('resolves symbols for the other catalogue currencies', () => {
    expect(getCurrencySymbol('USD')).toBe('$');
    expect(getCurrencySymbol('ZAR')).toBe('R');
    expect(getCurrencySymbol('GBP')).toBe('£');
    expect(getCurrencySymbol('EUR')).toBe('€');
    expect(getCurrencySymbol('KES')).toBe('KSh');
    expect(getCurrencySymbol('NGN')).toBe('₦');
  });

  it('describes Malawi Kwacha', () => {
    expect(getCurrencyName('MWK')).toBe('Malawi Kwacha');
    expect(getCurrencyName('K')).toBe('Malawi Kwacha');
    expect(getCurrencyWord('MWK')).toBe('Kwacha');
    expect(isMalawiKwacha('MWK')).toBe(true);
    expect(isMalawiKwacha('ZMW')).toBe(true);
    expect(isMalawiKwacha('USD')).toBe(false);
  });
});

describe('currency formatting', () => {
  it('defaults to Malawi Kwacha', () => {
    expect(formatCurrency(1234.5)).toBe('K1,234.50');
    expect(formatCurrency(1234.5, 'MWK')).toBe('K1,234.50');
    expect(formatCurrency(1234.5, 'ZMW')).toBe('K1,234.50');
  });

  it('formats negatives and explicit signs', () => {
    expect(formatCurrency(-99.5, 'MWK')).toBe('-K99.50');
    expect(formatCurrency(99.5, 'MWK', { showSign: true })).toBe('+K99.50');
  });

  it('formats foreign currencies with their own symbol', () => {
    expect(formatCurrency(1234.5, 'USD')).toBe('$1,234.50');
    expect(formatCurrency(1234.5, 'ZAR')).toBe('R1,234.50');
  });

  it('formats compact Malawi Kwacha amounts', () => {
    expect(formatCompactCurrency(1500)).toBe('K2k');
    expect(formatCompactCurrency(2_500_000)).toBe('K2.5M');
    expect(formatCompactCurrency(-1500, 'MWK')).toBe('-K2k');
  });
});
