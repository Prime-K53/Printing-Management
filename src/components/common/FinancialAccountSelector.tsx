import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { ACCOUNTING_UPDATED_EVENT, type ApiAccount } from '../../services/accountingApi';
import { commercialApi, type ApiBankAccount } from '../../services/commercialApi';
import { formatCurrency } from '../../utils/currency';
import type { Account } from '../../types/accounting';

export type FinancialCategoryKey =
  | 'cash'
  | 'bank'
  | 'mobile_money'
  | 'clearing'
  | 'credit_card'
  | 'undeposited';

export interface NormalizedFinancialAccount {
  id: string;
  code: string;
  name: string;
  accountType: string;
  category: FinancialCategoryKey;
  balance: number;
  institutionName?: string | null;
  accountMask?: string | null;
  currencyCode?: string | null;
}

const CATEGORY_ORDER: FinancialCategoryKey[] = [
  'cash',
  'bank',
  'mobile_money',
  'clearing',
  'undeposited',
  'credit_card',
];

export const FINANCIAL_CATEGORY_LABELS: Record<FinancialCategoryKey, string> = {
  cash: 'Cash',
  bank: 'Bank',
  mobile_money: 'Mobile Money',
  clearing: 'Clearing & Terminal',
  undeposited: 'Undeposited Funds',
  credit_card: 'Credit Card',
};

export const FINANCIAL_CATEGORY_SHORT_LABELS: Record<FinancialCategoryKey, string> = {
  cash: 'Cash',
  bank: 'Bank',
  mobile_money: 'Mobile Money',
  clearing: 'Clearing',
  undeposited: 'Cash Drawer',
  credit_card: 'Credit Card',
};

export function classifyFinancialAccountCategory(input: {
  code?: string | null;
  name?: string | null;
  accountType?: string | null;
  detailType?: string | null;
  bankKind?: string | null;
  accountCategory?: string | null;
}): FinancialCategoryKey | null {
  const explicit = String(input.accountCategory || '').toLowerCase();
  if (
    explicit === 'cash' ||
    explicit === 'bank' ||
    explicit === 'mobile_money' ||
    explicit === 'clearing' ||
    explicit === 'credit_card' ||
    explicit === 'undeposited'
  ) {
    return explicit;
  }

  const type = String(input.accountType || '');
  const detail = String(input.detailType || '').toLowerCase();
  const kind = String(input.bankKind || '').toLowerCase();
  const code = String(input.code || '').trim();
  const name = String(input.name || '').toLowerCase();

  if (type === 'CreditCard' || kind === 'credit_card' || detail === 'credit_card') {
    return 'credit_card';
  }
  if (type === 'OtherCurrentAsset') {
    if (code === '1050' || name.includes('undeposited') || name.includes('cash drawer')) {
      return 'undeposited';
    }
    return null;
  }
  if (type !== 'Bank' && !kind && detail !== 'cash' && detail !== 'bank' && detail !== 'mobile_money') {
    return null;
  }

  if (kind === 'cash' || detail === 'cash') return 'cash';
  if (kind === 'mobile_money' || detail === 'mobile_money') return 'mobile_money';
  if (code === '1030' || (name.includes('clearing') && !kind)) return 'clearing';
  if (kind === 'bank' || detail === 'bank' || type === 'Bank') return 'bank';

  return null;
}

export function normalizeFinancialAccounts(
  rawList: ReadonlyArray<Account | ApiBankAccount | ApiAccount | Record<string, any>>
): NormalizedFinancialAccount[] {
  const out: NormalizedFinancialAccount[] = [];
  const seenIds = new Set<string>();
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    if ('is_active' in raw && raw.is_active === false) continue;
    if ('isActive' in raw && raw.isActive === false) continue;

    // ApiBankAccount shape
    if ('glAccountId' in raw) {
      const b = raw as ApiBankAccount & { currencyCode?: string | null };
      const id = String(b.glAccountId);
      if (seenIds.has(id)) continue;
      const resolvedType = b.accountType || 'Bank';
      const cat = classifyFinancialAccountCategory({
        code: b.accountCode,
        name: b.accountName,
        accountType: resolvedType,
        detailType: b.detailType,
        bankKind: b.bankKind,
        accountCategory: b.accountCategory,
      });
      if (!cat) continue;
      seenIds.add(id);
      out.push({
        id,
        code: b.accountCode || '',
        name: b.accountName,
        accountType: resolvedType,
        category: cat,
        balance: Number(b.glBalance ?? 0),
        institutionName: b.institutionName,
        accountMask: b.accountMask,
        currencyCode: b.currencyCode ?? null,
      });
      continue;
    }

    // ApiAccount shape
    if ('account_type' in raw) {
      const a = raw as ApiAccount & { currency_code?: string | null };
      const id = String(a.id);
      if (seenIds.has(id)) continue;
      const cat = classifyFinancialAccountCategory({
        code: a.code,
        name: a.name,
        accountType: a.account_type,
        detailType: a.detail_type,
        bankKind: a.bank_kind,
      });
      if (!cat) continue;
      seenIds.add(id);
      out.push({
        id,
        code: a.code || '',
        name: a.name,
        accountType: a.account_type,
        category: cat,
        balance: Number(a.balanceNum ?? a.balance ?? 0),
        currencyCode: a.currency_code ?? null,
      });
      continue;
    }

    // Client Account or POS depositAccount shape
    const a = raw as any;
    const id = String(a.id);
    if (seenIds.has(id)) continue;
    const cat = classifyFinancialAccountCategory({
      code: a.code,
      name: a.name,
      accountType: a.type ?? a.accountType,
      detailType: a.detailType,
      bankKind: a.bankKind,
      accountCategory: a.accountCategory ?? a.category,
    });
    if (!cat) continue;
    seenIds.add(id);
    out.push({
      id,
      code: a.code || '',
      name: a.name,
      accountType: a.type ?? a.accountType ?? 'Bank',
      category: cat,
      balance: Number(a.balance ?? 0),
      institutionName: a.institutionName ?? null,
      accountMask: a.accountMask ?? null,
      currencyCode: a.currencyCode ?? null,
    });
  }
  return out;
}

export function formatFinancialAccountOptionLabel(
  acc: NormalizedFinancialAccount,
  options: { showCode?: boolean; showBalance?: boolean; currency?: string } = {}
): string {
  const maskSuffix = acc.accountMask ? ` (${acc.accountMask})` : '';
  const typeLabel = FINANCIAL_CATEGORY_SHORT_LABELS[acc.category] || acc.accountType;
  const codePrefix = options.showCode && acc.code ? `${acc.code} · ` : '';
  const balSuffix =
    options.showBalance && options.currency
      ? ` — ${formatCurrency(acc.balance, options.currency)}`
      : '';
  return `${codePrefix}${acc.name}${maskSuffix} — ${typeLabel}${balSuffix}`;
}

export interface UseFinancialAccountsResult {
  accounts: NormalizedFinancialAccount[];
  loading: boolean;
  error: string | null;
  reload: () => void;
}

export function useFinancialAccounts(
  providedAccounts?: ReadonlyArray<Account | ApiBankAccount | ApiAccount | Record<string, any>>,
  options: { includeUndepositedFallback?: boolean } = {}
): UseFinancialAccountsResult {
  const { accounts: contextAccounts } = useAccounting();
  const [liveBankAccounts, setLiveBankAccounts] = useState<ApiBankAccount[] | null>(null);
  const [loading, setLoading] = useState<boolean>(!providedAccounts);
  const [error, setError] = useState<string | null>(null);

  const shouldFetchLive = providedAccounts === undefined;

  const fetchLive = useCallback(async () => {
    if (!shouldFetchLive) return;
    if (typeof commercialApi?.listBankAccounts !== 'function') {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await commercialApi.listBankAccounts(false);
      setLiveBankAccounts(Array.isArray(list) ? list : []);
    } catch (err: any) {
      setError(err?.message || 'Unable to load payment accounts');
    } finally {
      setLoading(false);
    }
  }, [shouldFetchLive]);

  useEffect(() => {
    if (!shouldFetchLive) {
      setLoading(false);
      setError(null);
      return;
    }
    let active = true;
    const run = async () => {
      if (typeof commercialApi?.listBankAccounts !== 'function') {
        if (active) setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const list = await commercialApi.listBankAccounts(false);
        if (active) setLiveBankAccounts(Array.isArray(list) ? list : []);
      } catch (err: any) {
        if (active) setError(err?.message || 'Unable to load payment accounts');
      } finally {
        if (active) setLoading(false);
      }
    };
    void run();

    const onUpdated = () => {
      void run();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
    }
    return () => {
      active = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
      }
    };
  }, [shouldFetchLive]);

  const normalized = useMemo(() => {
    if (providedAccounts !== undefined) {
      return normalizeFinancialAccounts(providedAccounts);
    }
    if (liveBankAccounts !== null) {
      if (options.includeUndepositedFallback) {
        const undepositedFromContext = normalizeFinancialAccounts(contextAccounts || []).filter(
          a => a.category === 'undeposited'
        );
        const base = normalizeFinancialAccounts(liveBankAccounts);
        const existingIds = new Set(base.map(a => a.id));
        return [...base, ...undepositedFromContext.filter(u => !existingIds.has(u.id))];
      }
      return normalizeFinancialAccounts(liveBankAccounts);
    }
    return normalizeFinancialAccounts(contextAccounts || []);
  }, [providedAccounts, liveBankAccounts, contextAccounts, options.includeUndepositedFallback]);

  // If live fetch failed but contextAccounts had nothing to show, surface the error state cleanly
  const effectiveError =
    shouldFetchLive && error && (liveBankAccounts === null || liveBankAccounts.length === 0)
      ? error
      : null;

  return {
    accounts: normalized,
    loading: shouldFetchLive && loading && liveBankAccounts === null,
    error: effectiveError,
    reload: fetchLive,
  };
}

export interface FinancialAccountSelectorProps {
  value: string | number | null | undefined;
  onChange: (accountId: string) => void;
  accounts?: ReadonlyArray<Account | ApiBankAccount | ApiAccount | Record<string, any>>;
  includeCategories?: FinancialCategoryKey[];
  includeCreditCard?: boolean;
  includeUndeposited?: boolean;
  excludeAccountIds?: Array<string | number>;
  currency?: string;
  filterCurrencyCode?: string;
  showCode?: boolean;
  showBalance?: boolean;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  id?: string;
  ariaLabel?: string;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  emptyMessage?: string;
}

export const FinancialAccountSelector: React.FC<FinancialAccountSelectorProps> = ({
  value,
  onChange,
  accounts: providedAccounts,
  includeCategories,
  includeCreditCard = false,
  includeUndeposited = false,
  excludeAccountIds = [],
  currency: providedCurrency,
  filterCurrencyCode,
  showCode = false,
  showBalance = false,
  placeholder = 'Select payment method…',
  disabled = false,
  required = false,
  className = 'app-input text-xs',
  id,
  ariaLabel,
  loading: externalLoading,
  error: externalError,
  onRetry,
  emptyMessage = 'No active payment accounts configured.',
}) => {
  const { companyProfile } = useAccounting();
  const currency = providedCurrency || companyProfile.currency || 'K';
  const hook = useFinancialAccounts(providedAccounts, {
    includeUndepositedFallback: includeUndeposited,
  });

  const isLoading = externalLoading ?? hook.loading;
  const loadError = externalError !== undefined ? externalError : hook.error;
  const handleRetry = onRetry ?? hook.reload;

  const allowedSet = useMemo(() => {
    const base: FinancialCategoryKey[] = includeCategories
      ? [...includeCategories]
      : ['cash', 'bank', 'mobile_money', 'clearing'];
    if (includeCreditCard && !base.includes('credit_card')) base.push('credit_card');
    if (includeUndeposited && !base.includes('undeposited')) base.push('undeposited');
    return new Set(base);
  }, [includeCategories, includeCreditCard, includeUndeposited]);

  const excludedSet = useMemo(
    () => new Set(excludeAccountIds.map(x => String(x))),
    [excludeAccountIds]
  );

  const normalizedFilterIso =
    filterCurrencyCode && /^[A-Z]{3}$/.test(filterCurrencyCode.trim().toUpperCase())
      ? filterCurrencyCode.trim().toUpperCase()
      : null;

  const eligibleAccounts = useMemo(() => {
    return hook.accounts.filter(a => {
      if (!allowedSet.has(a.category)) return false;
      if (excludedSet.has(a.id)) return false;
      if (normalizedFilterIso && a.currencyCode && /^[A-Z]{3}$/.test(a.currencyCode.toUpperCase())) {
        if (a.currencyCode.toUpperCase() !== normalizedFilterIso) return false;
      }
      return true;
    });
  }, [hook.accounts, allowedSet, excludedSet, normalizedFilterIso]);

  const grouped = useMemo(() => {
    const map = new Map<FinancialCategoryKey, NormalizedFinancialAccount[]>();
    for (const cat of CATEGORY_ORDER) map.set(cat, []);
    for (const acc of eligibleAccounts) {
      map.get(acc.category)?.push(acc);
    }
    return CATEGORY_ORDER.map(cat => ({
      category: cat,
      label: FINANCIAL_CATEGORY_LABELS[cat],
      items: (map.get(cat) || []).sort((a, b) => a.name.localeCompare(b.name)),
    })).filter(g => g.items.length > 0);
  }, [eligibleAccounts]);

  const rawStrValue = value === null || value === undefined ? '' : String(value);
  const strValue = eligibleAccounts.some(a => a.id === rawStrValue) ? rawStrValue : '';
  const isEmpty = !isLoading && !loadError && eligibleAccounts.length === 0;

  if (loadError && eligibleAccounts.length === 0) {
    return (
      <div className="space-y-1.5">
        <select
          id={id}
          aria-label={ariaLabel}
          value=""
          onChange={() => {}}
          disabled
          className={`${className} border-rose-300 text-rose-700 dark:border-rose-500/40 dark:text-rose-300`}
        >
          <option value="">Unable to load payment accounts</option>
        </select>
        <div className="flex items-center justify-between gap-2 text-2xs text-rose-600 dark:text-rose-400">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={handleRetry}
            className="font-semibold underline underline-offset-2 hover:text-rose-800 dark:hover:text-rose-200"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <select
        id={id}
        aria-label={ariaLabel}
        aria-busy={isLoading || undefined}
        value={strValue}
        onChange={e => onChange(e.target.value)}
        disabled={disabled || isLoading || isEmpty}
        required={required}
        className={className}
      >
        <option value="">
          {isLoading
            ? 'Loading payment methods…'
            : isEmpty
            ? 'No active payment accounts configured'
            : placeholder}
        </option>
        {grouped.map(group => (
          <optgroup key={group.category} label={group.label}>
            {group.items.map(acc => (
              <option key={acc.id} value={acc.id}>
                {formatFinancialAccountOptionLabel(acc, {
                  showCode,
                  showBalance,
                  currency,
                })}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {isEmpty && (
        <p className="text-2xs text-amber-700 dark:text-amber-300">
          {emptyMessage}
        </p>
      )}
    </div>
  );
};
