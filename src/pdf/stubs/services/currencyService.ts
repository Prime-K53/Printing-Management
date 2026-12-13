import { DEFAULT_CURRENCIES } from '../types/currency';

/**
 * Malawi Kwacha is the base currency. The symbol table also resolves legacy
 * Zambian (`ZMW`) and Zimbabwean (`ZWG`) Kwacha codes to `K` because they share
 * the symbol.
 */
export const currencyService = {
  getCurrency: (code: string) => {
    const normalized = String(code || '').trim().toUpperCase();
    const match = DEFAULT_CURRENCIES.find(currency => currency.code === normalized);
    if (match) return match;
    if (normalized === 'ZMW' || normalized === 'ZWG' || normalized === 'K') {
      return DEFAULT_CURRENCIES[0];
    }
    return { code: normalized || 'MWK', symbol: normalized || 'K' };
  },
  getBaseCurrency: () => 'MWK',
};
