import React, { useMemo } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import type { Account } from '../../types/accounting';
import type { ApiAccount } from '../../services/accountingApi';
import type { ApiBankAccount } from '../../services/commercialApi';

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
  cash: 'Cash Accounts',
  bank: 'Bank Accounts',
  mobile_money: 'Mobile Money Wallets',
  clearing: 'Clearing & Terminal Accounts',
  undeposited: 'Undeposited Funds',
  credit_card: 'Credit Cards',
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
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    if ('is_active' in raw && raw.is_active === false) continue;
    if ('isActive' in raw && raw.isActive === false) continue;

    // ApiBankAccount shape
    if ('glAccountId' in raw) {
      const b = raw as ApiBankAccount;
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
      out.push({
        id: String(b.glAccountId),
        code: b.accountCode || '',
        name: b.accountName,
        accountType: resolvedType,
        category: cat,
        balance: Number(b.glBalance ?? 0),
        institutionName: b.institutionName,
        accountMask: b.accountMask,
      });
      continue;
    }

    // ApiAccount shape
    if ('account_type' in raw) {
      const a = raw as ApiAccount;
      const cat = classifyFinancialAccountCategory({
        code: a.code,
        name: a.name,
        accountType: a.account_type,
        detailType: a.detail_type,
        bankKind: a.bank_kind,
      });
      if (!cat) continue;
      out.push({
        id: String(a.id),
        code: a.code || '',
        name: a.name,
        accountType: a.account_type,
        category: cat,
        balance: Number(a.balanceNum ?? a.balance ?? 0),
      });
      continue;
    }

    // Client Account or POS depositAccount shape
    const a = raw as any;
    const cat = classifyFinancialAccountCategory({
      code: a.code,
      name: a.name,
      accountType: a.type ?? a.accountType,
      detailType: a.detailType,
      bankKind: a.bankKind,
      accountCategory: a.accountCategory,
    });
    if (!cat) continue;
    out.push({
      id: String(a.id),
      code: a.code || '',
      name: a.name,
      accountType: a.type ?? a.accountType ?? 'Bank',
      category: cat,
      balance: Number(a.balance ?? 0),
      institutionName: a.institutionName ?? null,
      accountMask: a.accountMask ?? null,
    });
  }
  return out;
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
  showBalance?: boolean;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  id?: string;
  ariaLabel?: string;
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
  showBalance = true,
  placeholder,
  disabled = false,
  required = false,
  className = 'app-input text-xs',
  id,
  ariaLabel,
}) => {
  const { accounts: contextAccounts, companyProfile } = useAccounting();
  const currency = providedCurrency || companyProfile.currency || 'K';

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

  const grouped = useMemo(() => {
    const normalized = normalizeFinancialAccounts(providedAccounts ?? contextAccounts).filter(
      a => allowedSet.has(a.category) && !excludedSet.has(a.id)
    );
    const map = new Map<FinancialCategoryKey, NormalizedFinancialAccount[]>();
    for (const cat of CATEGORY_ORDER) map.set(cat, []);
    for (const acc of normalized) {
      map.get(acc.category)?.push(acc);
    }
    return CATEGORY_ORDER.map(cat => ({
      category: cat,
      label: FINANCIAL_CATEGORY_LABELS[cat],
      items: (map.get(cat) || []).sort((a, b) =>
        `${a.code} ${a.name}`.localeCompare(`${b.code} ${b.name}`)
      ),
    })).filter(g => g.items.length > 0);
  }, [providedAccounts, contextAccounts, allowedSet, excludedSet]);

  const strValue = value === null || value === undefined ? '' : String(value);

  return (
    <select
      id={id}
      aria-label={ariaLabel}
      value={strValue}
      onChange={e => onChange(e.target.value)}
      disabled={disabled}
      required={required}
      className={className}
    >
      {placeholder && <option value="">{placeholder}</option>}
      {grouped.map(group => (
        <optgroup key={group.category} label={group.label}>
          {group.items.map(acc => {
            const maskSuffix = acc.accountMask ? ` (${acc.accountMask})` : '';
            const balSuffix = showBalance ? ` — ${formatCurrency(acc.balance, currency)}` : '';
            const codePrefix = acc.code ? `${acc.code} · ` : '';
            return (
              <option key={acc.id} value={acc.id}>
                {codePrefix}
                {acc.name}
                {maskSuffix}
                {balSuffix}
              </option>
            );
          })}
        </optgroup>
      ))}
    </select>
  );
};
