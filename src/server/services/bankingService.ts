import { Transaction } from '@electric-sql/pglite';
import {
  AccountingError,
  ActorContext,
  BankKind,
  JournalLineInput,
  createAccount,
  postJournalEntry,
  postOpeningBalances,
  reverseJournalEntry,
  updateAccount,
} from './accountingEngine.ts';
import { writeAuditLog } from '../audit.ts';
import { formatDecimal2, formatDecimal4, parseDecimal4, toMoneyNumber } from '../lib/decimal.ts';
import {
  assertIsoDate,
  checkRouteIdempotency,
  generateNextDocNumber,
  resolveCommercialContext,
  saveRouteIdempotency,
  todayIsoDate,
} from './commercialHelpers.ts';

export type FinancialAccountCategory = 'cash' | 'bank' | 'mobile_money' | 'credit_card';

export function deriveFinancialAccountCategory(
  accountType: string,
  bankKind?: string | null,
  detailType?: string | null
): FinancialAccountCategory {
  if (accountType === 'CreditCard' || bankKind === 'credit_card' || detailType === 'credit_card') {
    return 'credit_card';
  }
  if (bankKind === 'cash' || detailType === 'cash') return 'cash';
  if (bankKind === 'mobile_money' || detailType === 'mobile_money') return 'mobile_money';
  return 'bank';
}

export type EligibleFinancialCategory = FinancialAccountCategory | 'undeposited';

export interface ResolvedFinancialAccount {
  id: number;
  code: string;
  name: string;
  accountType: string;
  category: EligibleFinancialCategory;
  institutionName: string | null;
  accountMask: string | null;
}

export async function resolveEligibleFinancialAccount(
  tx: Transaction,
  companyId: number,
  accountId: unknown,
  options: {
    allowUndeposited?: boolean;
    allowCreditCard?: boolean;
    allowedCategories?: EligibleFinancialCategory[];
    fieldLabel?: string;
    errorCode?: string;
  } = {}
): Promise<ResolvedFinancialAccount> {
  const id = Number(accountId);
  const label = options.fieldLabel || 'Payment account';
  if (!Number.isInteger(id) || id <= 0) {
    throw new AccountingError(
      400,
      `${label} is required`,
      options.errorCode || 'INVALID_PAYMENT_ACCOUNT'
    );
  }

  const res = await tx.query<{
    id: number;
    code: string | null;
    name: string;
    account_type: string;
    detail_type: string | null;
    bank_kind: string | null;
    account_is_active: boolean;
    bank_account_id: number | null;
    bank_is_active: boolean | null;
    institution_name: string | null;
    account_mask: string | null;
  }>(
    `SELECT a.id, a.code, a.name, a.account_type, a.detail_type, a.bank_kind,
            a.is_active AS account_is_active,
            ba.id AS bank_account_id, ba.is_active AS bank_is_active,
            ba.institution_name, ba.account_mask
       FROM accounts a
       LEFT JOIN bank_accounts ba ON ba.company_id = a.company_id AND ba.gl_account_id = a.id
      WHERE a.company_id = $1 AND a.id = $2
      LIMIT 1`,
    [companyId, id]
  );

  if (res.rows.length === 0) {
    throw new AccountingError(
      400,
      `${label} not found in active company`,
      options.errorCode || 'INVALID_PAYMENT_ACCOUNT'
    );
  }

  const row = res.rows[0];
  if (!row.account_is_active || (row.bank_account_id !== null && row.bank_is_active === false)) {
    throw new AccountingError(
      400,
      `${label} (${row.name}) is inactive and cannot be used for transactions`,
      'INACTIVE_PAYMENT_ACCOUNT'
    );
  }

  let category: EligibleFinancialCategory | null = null;
  if (row.account_type === 'OtherCurrentAsset') {
    const code = String(row.code || '').trim();
    const lowerName = row.name.toLowerCase();
    const isUndeposited =
      code === '1050' || lowerName.includes('undeposited') || lowerName.includes('cash drawer');
    if (isUndeposited) {
      category = 'undeposited';
    }
  } else if (row.account_type === 'Bank' || row.account_type === 'CreditCard') {
    category = deriveFinancialAccountCategory(row.account_type, row.bank_kind, row.detail_type);
  }

  if (!category) {
    throw new AccountingError(
      400,
      `${label} must be a valid financial account`,
      options.errorCode || 'INELIGIBLE_PAYMENT_ACCOUNT'
    );
  }

  if (category === 'undeposited' && !options.allowUndeposited && !options.allowedCategories?.includes('undeposited')) {
    throw new AccountingError(
      400,
      `${label} cannot use Undeposited Funds for this transaction`,
      options.errorCode || 'INELIGIBLE_PAYMENT_ACCOUNT'
    );
  }
  if (category === 'credit_card' && options.allowCreditCard === false && !options.allowedCategories?.includes('credit_card')) {
    throw new AccountingError(
      400,
      `${label} cannot use a Credit Card account for this transaction`,
      options.errorCode || 'INELIGIBLE_PAYMENT_ACCOUNT'
    );
  }
  if (options.allowedCategories && !options.allowedCategories.includes(category)) {
    throw new AccountingError(
      400,
      `${label} is not eligible for this transaction`,
      options.errorCode || 'INELIGIBLE_PAYMENT_ACCOUNT'
    );
  }

  return {
    id: Number(row.id),
    code: row.code || '',
    name: row.name,
    accountType: row.account_type,
    category,
    institutionName: row.institution_name,
    accountMask: row.account_mask,
  };
}

export function deriveLegacyPaymentMethodLabel(
  category: EligibleFinancialCategory,
  fallbackMethod?: string | null,
  options: { isCheck?: boolean } = {}
): string {
  if (options.isCheck) return 'Check';
  if (category === 'cash' || category === 'undeposited') return 'Cash';
  if (category === 'mobile_money') return 'Mobile Money';
  if (category === 'credit_card') return 'Credit Card';
  const cleaned = String(fallbackMethod || '').trim();
  if (cleaned === 'Check' || cleaned === 'ACH / Wire' || cleaned === 'Bank Transfer') return cleaned;
  return 'Bank Transfer';
}

// ============================================================================
// BANK & CASH ACCOUNTS
// ============================================================================

export async function listBankAccounts(
  tx: Transaction,
  companyId: number,
  options: { includeInactive?: boolean } = {}
) {
  const activeFilter = options.includeInactive ? '' : 'AND ba.is_active = TRUE AND a.is_active = TRUE';
  const res = await tx.query<{
    id: number;
    gl_account_id: number;
    account_code: string | null;
    account_name: string;
    account_type: string;
    detail_type: string;
    bank_kind: string | null;
    description: string | null;
    is_system: boolean;
    is_control: boolean;
    institution_name: string;
    account_mask: string | null;
    feed_provider: string;
    last_synced_at: string | null;
    next_check_number: number;
    gl_balance: string;
    is_active: boolean;
  }>(
    `SELECT ba.id, ba.gl_account_id, a.code AS account_code, a.name AS account_name,
            a.account_type, a.detail_type, a.bank_kind, a.description, a.is_system, a.is_control,
            ba.institution_name, ba.account_mask, ba.feed_provider,
            ba.last_synced_at::text, ba.next_check_number,
            COALESCE(a.balance, 0)::NUMERIC(19,4)::text AS gl_balance,
            (ba.is_active AND a.is_active) AS is_active
       FROM bank_accounts ba
       JOIN accounts a ON a.company_id = ba.company_id AND a.id = ba.gl_account_id
      WHERE ba.company_id = $1 ${activeFilter}
      ORDER BY a.code ASC NULLS LAST, ba.id ASC`,
    [companyId]
  );

  // Count pending bank feed imports per account
  const pendingRes = await tx.query<{ account_id: number; cnt: string }>(
    `SELECT account_id, COUNT(*)::text AS cnt
       FROM bank_transactions
      WHERE company_id = $1 AND status = 'pending_import'
      GROUP BY account_id`,
    [companyId]
  );
  const pendingMap = new Map<number, number>();
  for (const p of pendingRes.rows) pendingMap.set(Number(p.account_id), Number(p.cnt));

  return res.rows.map(r => {
    const accountCategory = deriveFinancialAccountCategory(r.account_type, r.bank_kind, r.detail_type);
    return {
      id: Number(r.id),
      glAccountId: Number(r.gl_account_id),
      accountCode: r.account_code || '',
      accountName: r.account_name,
      accountType: r.account_type,
      detailType: r.detail_type,
      bankKind: (r.bank_kind || accountCategory) as BankKind,
      accountCategory,
      description: r.description || '',
      isSystem: Boolean(r.is_system),
      isControl: Boolean(r.is_control),
      institutionName: r.institution_name,
      accountMask: r.account_mask || '',
      feedProvider: r.feed_provider,
      lastSyncedAt: r.last_synced_at,
      nextCheckNumber: Number(r.next_check_number),
      glBalance: toMoneyNumber(parseDecimal4(r.gl_balance)),
      glBalanceStr: r.gl_balance,
      pendingImportCount: pendingMap.get(Number(r.gl_account_id)) ?? 0,
      isActive: Boolean(r.is_active),
    };
  });
}

async function generateNextFinancialAccountCode(
  tx: Transaction,
  companyId: number,
  category: FinancialAccountCategory
): Promise<string> {
  const existingRes = await tx.query<{ code: string | null }>(
    `SELECT code FROM accounts WHERE company_id = $1 AND code IS NOT NULL`,
    [companyId]
  );
  const used = new Set(existingRes.rows.map(r => String(r.code || '').trim().toLowerCase()));
  const ranges: Record<FinancialAccountCategory, number[]> = {
    cash: [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1060, 1061, 1062, 1063, 1064, 1065],
    bank: [1021, 1022, 1023, 1024, 1025, 1026, 1027, 1028, 1029, 1011, 1012, 1013, 1014, 1015, 1070, 1071, 1072],
    mobile_money: [1033, 1034, 1035, 1036, 1037, 1038, 1039, 1040, 1041, 1042, 1080, 1081, 1082],
    credit_card: [2051, 2052, 2053, 2054, 2055, 2056, 2057, 2058, 2059],
  };
  for (const cand of ranges[category]) {
    if (!used.has(String(cand))) return String(cand);
  }
  let n = category === 'credit_card' ? 2060 : 1090;
  while (used.has(String(n))) n += 1;
  return String(n);
}

export async function linkBankAccount(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    glAccountId?: number;
    name?: string;
    accountName?: string;
    code?: string | null;
    category?: FinancialAccountCategory;
    bankKind?: BankKind;
    description?: string | null;
    institutionName?: string;
    accountMask?: string | null;
    feedProvider?: 'manual' | 'simplefin' | 'mercury' | 'ofx' | 'csv';
    nextCheckNumber?: number;
    openingBalance?: string | number | null;
    openingDate?: string | null;
  }
) {
  let glAccountId = input.glAccountId ? Number(input.glAccountId) : 0;

  if (!glAccountId) {
    const accountName = String(input.accountName || input.name || input.institutionName || '').trim();
    if (!accountName) {
      throw new AccountingError(
        400,
        'Account name or existing GL account ID is required',
        'MISSING_ACCOUNT_NAME'
      );
    }
    const rawCat = input.category || input.bankKind || 'bank';
    if (!['cash', 'bank', 'mobile_money', 'credit_card'].includes(rawCat)) {
      throw new AccountingError(400, `Invalid account category '${rawCat}'`, 'INVALID_BANK_KIND');
    }
    const category = rawCat as FinancialAccountCategory;
    const code = input.code?.trim() || (await generateNextFinancialAccountCode(tx, companyId, category));
    const created = await createAccount(tx, companyId, actor, {
      code,
      name: accountName,
      accountType: category === 'credit_card' ? 'CreditCard' : 'Bank',
      detailType: category,
      bankKind: category,
      description: input.description ?? null,
    });
    glAccountId = created.id;
  }

  const acctRes = await tx.query<{ id: number; name: string; account_type: string; detail_type: string; bank_kind: string | null }>(
    `SELECT id, name, account_type, detail_type, bank_kind FROM accounts WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, glAccountId]
  );
  if (acctRes.rows.length === 0) throw new AccountingError(404, 'GL account not found');
  const acct = acctRes.rows[0];
  if (acct.account_type !== 'Bank' && acct.account_type !== 'CreditCard') {
    throw new AccountingError(400, 'Bank register must link to a Bank or CreditCard GL account');
  }

  const institutionName = String(input.institutionName || acct.name).trim();
  const nextCheck = Math.max(1, Number(input.nextCheckNumber || 1001));
  const provider = input.feedProvider || 'manual';

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO bank_accounts (
       company_id, gl_account_id, institution_name, account_mask, feed_provider, next_check_number
     ) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (company_id, gl_account_id)
     DO UPDATE SET institution_name = EXCLUDED.institution_name,
                   account_mask = COALESCE(EXCLUDED.account_mask, bank_accounts.account_mask),
                   feed_provider = EXCLUDED.feed_provider,
                   next_check_number = EXCLUDED.next_check_number,
                   is_active = TRUE
     RETURNING id`,
    [companyId, glAccountId, institutionName, input.accountMask?.trim() || null, provider, nextCheck]
  );

  // Optional explicit opening balance (only when caller explicitly passes > 0; never fabricated by default)
  const opening4 = input.openingBalance !== undefined && input.openingBalance !== null && input.openingBalance !== ''
    ? parseDecimal4(input.openingBalance)
    : 0n;
  if (opening4 < 0n) {
    throw new AccountingError(400, 'Opening balance cannot be negative', 'INVALID_OPENING_BALANCE');
  }
  if (opening4 > 0n) {
    const eqRes = await tx.query<{ id: number }>(
      `SELECT id FROM accounts
        WHERE company_id = $1 AND account_type = 'Equity' AND is_active = TRUE
        ORDER BY CASE WHEN code = '3900' THEN 0 WHEN code = '3000' THEN 1 ELSE 2 END, id ASC
        LIMIT 1`,
      [companyId]
    );
    if (eqRes.rows.length === 0) {
      throw new AccountingError(400, 'No active Equity account found for opening balance offset', 'MISSING_EQUITY_ACCOUNT');
    }
    const openingDate = input.openingDate ? assertIsoDate(input.openingDate, 'openingDate') : todayIsoDate();
    await postOpeningBalances(tx, companyId, actor, {
      txnDate: openingDate,
      description: `Opening balance — ${acct.name}`,
      reference: `OB-${glAccountId}`,
      autoBalanceAccountId: Number(eqRes.rows[0].id),
      lines: [{ accountId: glAccountId, amount: formatDecimal4(opening4) }],
    });
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'BANK_ACCOUNT_LINKED',
    tableName: 'bank_accounts',
    recordId: Number(ins.rows[0].id),
    newValues: { glAccountId, institutionName, provider, openingBalance: opening4 > 0n ? formatDecimal4(opening4) : '0.0000' },
  });

  const all = await listBankAccounts(tx, companyId);
  return all.find(b => b.id === Number(ins.rows[0].id))!;
}

export async function updateBankAccount(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  bankAccountOrGlId: number,
  input: {
    accountName?: string;
    name?: string;
    code?: string | null;
    category?: FinancialAccountCategory;
    description?: string | null;
    institutionName?: string;
    accountMask?: string | null;
    feedProvider?: 'manual' | 'simplefin' | 'mercury' | 'ofx' | 'csv';
    nextCheckNumber?: number;
    isActive?: boolean;
  }
) {
  const idNum = Number(bankAccountOrGlId);
  if (!Number.isInteger(idNum) || idNum <= 0) {
    throw new AccountingError(400, 'Invalid financial account id', 'INVALID_BANK_ACCOUNT');
  }

  let baRes = await tx.query<{
    id: number;
    gl_account_id: number;
    institution_name: string;
    account_mask: string | null;
    feed_provider: string;
    next_check_number: number;
    is_active: boolean;
  }>(
    `SELECT id, gl_account_id, institution_name, account_mask, feed_provider, next_check_number, is_active
       FROM bank_accounts
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, idNum]
  );
  if (baRes.rows.length === 0) {
    baRes = await tx.query(
      `SELECT id, gl_account_id, institution_name, account_mask, feed_provider, next_check_number, is_active
         FROM bank_accounts
        WHERE company_id = $1 AND gl_account_id = $2
        LIMIT 1`,
      [companyId, idNum]
    );
  }
  if (baRes.rows.length === 0) {
    throw new AccountingError(404, 'Financial account not found', 'BANK_ACCOUNT_NOT_FOUND');
  }
  const ba = baRes.rows[0];
  const glAccountId = Number(ba.gl_account_id);

  const glUpdates: Parameters<typeof updateAccount>[4] = {};
  const nextName = input.accountName ?? input.name;
  if (nextName !== undefined) glUpdates.name = nextName;
  if (input.code !== undefined) glUpdates.code = input.code;
  if (input.description !== undefined) glUpdates.description = input.description;
  if (input.isActive !== undefined) glUpdates.isActive = input.isActive;
  if (input.category !== undefined) {
    if (!['cash', 'bank', 'mobile_money', 'credit_card'].includes(input.category)) {
      throw new AccountingError(400, `Invalid account category '${input.category}'`, 'INVALID_BANK_KIND');
    }
    glUpdates.bankKind = input.category;
    glUpdates.detailType = input.category;
  }

  if (Object.keys(glUpdates).length > 0) {
    await updateAccount(tx, companyId, actor, glAccountId, glUpdates);
  }

  const nextInst =
    input.institutionName !== undefined ? String(input.institutionName).trim() || ba.institution_name : ba.institution_name;
  const nextMask = input.accountMask !== undefined ? (input.accountMask?.trim() || null) : ba.account_mask;
  const nextProvider = input.feedProvider || ba.feed_provider;
  const nextCheck =
    input.nextCheckNumber !== undefined ? Math.max(1, Number(input.nextCheckNumber)) : Number(ba.next_check_number);
  const nextActive = input.isActive !== undefined ? Boolean(input.isActive) : Boolean(ba.is_active);

  await tx.query(
    `UPDATE bank_accounts
        SET institution_name = $3,
            account_mask = $4,
            feed_provider = $5,
            next_check_number = $6,
            is_active = $7
      WHERE company_id = $1 AND id = $2`,
    [companyId, Number(ba.id), nextInst, nextMask, nextProvider, nextCheck, nextActive]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'BANK_ACCOUNT_UPDATED',
    tableName: 'bank_accounts',
    recordId: Number(ba.id),
    newValues: { glAccountId, institutionName: nextInst, accountMask: nextMask, nextCheckNumber: nextCheck, isActive: nextActive },
  });

  const all = await listBankAccounts(tx, companyId, { includeInactive: true });
  return all.find(b => b.id === Number(ba.id))!;
}

export async function getFinancialAccountsSummary(
  tx: Transaction,
  companyId: number,
  range: { startDate?: string; endDate?: string; includeInactive?: boolean } = {}
) {
  const today = todayIsoDate();
  const startDate = range.startDate ? assertIsoDate(range.startDate, 'startDate') : `${today.slice(0, 4)}-01-01`;
  const endDate = range.endDate ? assertIsoDate(range.endDate, 'endDate') : today;

  const [accounts, flowRes] = await Promise.all([
    listBankAccounts(tx, companyId, { includeInactive: range.includeInactive }),
    tx.query<{
      account_id: number;
      receipts: string;
      payments: string;
      transfers_in: string;
      transfers_out: string;
      txn_count: string;
    }>(
      `SELECT account_id,
              COALESCE(SUM(CASE WHEN amount > 0 AND txn_type <> 'Transfer' THEN amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS receipts,
              COALESCE(SUM(CASE WHEN amount < 0 AND txn_type <> 'Transfer' THEN ABS(amount) ELSE 0 END), 0)::NUMERIC(19,4)::text AS payments,
              COALESCE(SUM(CASE WHEN amount > 0 AND txn_type = 'Transfer' THEN amount ELSE 0 END), 0)::NUMERIC(19,4)::text AS transfers_in,
              COALESCE(SUM(CASE WHEN amount < 0 AND txn_type = 'Transfer' THEN ABS(amount) ELSE 0 END), 0)::NUMERIC(19,4)::text AS transfers_out,
              COUNT(*)::text AS txn_count
         FROM bank_transactions
        WHERE company_id = $1
          AND status = 'posted'
          AND txn_date >= $2::DATE
          AND txn_date <= $3::DATE
        GROUP BY account_id`,
      [companyId, startDate, endDate]
    ),
  ]);

  const flowMap = new Map<
    number,
    { receipts4: bigint; payments4: bigint; transfersIn4: bigint; transfersOut4: bigint; count: number }
  >();
  for (const r of flowRes.rows) {
    flowMap.set(Number(r.account_id), {
      receipts4: parseDecimal4(r.receipts),
      payments4: parseDecimal4(r.payments),
      transfersIn4: parseDecimal4(r.transfers_in),
      transfersOut4: parseDecimal4(r.transfers_out),
      count: Number(r.txn_count),
    });
  }

  let totalCash4 = 0n;
  let totalBank4 = 0n;
  let totalMobileMoney4 = 0n;
  let totalCreditCardDebt4 = 0n;
  let grandReceipts4 = 0n;
  let grandPayments4 = 0n;
  let grandTransfersIn4 = 0n;
  let grandTransfersOut4 = 0n;

  const accountSummaries = accounts.map(a => {
    const bal4 = parseDecimal4(a.glBalanceStr);
    const f = flowMap.get(a.glAccountId) ?? {
      receipts4: 0n,
      payments4: 0n,
      transfersIn4: 0n,
      transfersOut4: 0n,
      count: 0,
    };

    if (a.accountCategory === 'cash') totalCash4 += bal4;
    else if (a.accountCategory === 'mobile_money') totalMobileMoney4 += bal4;
    else if (a.accountCategory === 'credit_card') totalCreditCardDebt4 += bal4;
    else totalBank4 += bal4;

    grandReceipts4 += f.receipts4;
    grandPayments4 += f.payments4;
    grandTransfersIn4 += f.transfersIn4;
    grandTransfersOut4 += f.transfersOut4;

    const netPeriod4 = f.receipts4 - f.payments4 + f.transfersIn4 - f.transfersOut4;

    return {
      ...a,
      totalReceipts: toMoneyNumber(f.receipts4),
      totalPayments: toMoneyNumber(f.payments4),
      totalTransfersIn: toMoneyNumber(f.transfersIn4),
      totalTransfersOut: toMoneyNumber(f.transfersOut4),
      netPeriodChange: toMoneyNumber(netPeriod4),
      transactionCount: f.count,
    };
  });

  const totalBusinessFunds4 = totalCash4 + totalBank4 + totalMobileMoney4;
  const netLiquidFunds4 = totalBusinessFunds4 - totalCreditCardDebt4;

  return {
    period: { startDate, endDate },
    totals: {
      totalCash: toMoneyNumber(totalCash4),
      totalCashStr: formatDecimal4(totalCash4),
      totalBank: toMoneyNumber(totalBank4),
      totalBankStr: formatDecimal4(totalBank4),
      totalMobileMoney: toMoneyNumber(totalMobileMoney4),
      totalMobileMoneyStr: formatDecimal4(totalMobileMoney4),
      totalBusinessFunds: toMoneyNumber(totalBusinessFunds4),
      totalBusinessFundsStr: formatDecimal4(totalBusinessFunds4),
      totalCreditCardDebt: toMoneyNumber(totalCreditCardDebt4),
      totalCreditCardDebtStr: formatDecimal4(totalCreditCardDebt4),
      netLiquidFunds: toMoneyNumber(netLiquidFunds4),
      netLiquidFundsStr: formatDecimal4(netLiquidFunds4),
      totalReceipts: toMoneyNumber(grandReceipts4),
      totalPayments: toMoneyNumber(grandPayments4),
      totalTransfersIn: toMoneyNumber(grandTransfersIn4),
      totalTransfersOut: toMoneyNumber(grandTransfersOut4),
      cashAccountCount: accounts.filter(a => a.accountCategory === 'cash').length,
      bankAccountCount: accounts.filter(a => a.accountCategory === 'bank').length,
      mobileMoneyAccountCount: accounts.filter(a => a.accountCategory === 'mobile_money').length,
      creditCardAccountCount: accounts.filter(a => a.accountCategory === 'credit_card').length,
    },
    accounts: accountSummaries,
  };
}

export async function getAccountStatement(
  tx: Transaction,
  companyId: number,
  accountIdOrBankId: number,
  options: { startDate?: string; endDate?: string } = {}
) {
  const idNum = Number(accountIdOrBankId);
  if (!Number.isInteger(idNum) || idNum <= 0) {
    throw new AccountingError(400, 'Valid account id is required', 'INVALID_BANK_ACCOUNT');
  }

  const today = todayIsoDate();
  const startDate = options.startDate ? assertIsoDate(options.startDate, 'startDate') : `${today.slice(0, 7)}-01`;
  const endDate = options.endDate ? assertIsoDate(options.endDate, 'endDate') : today;
  if (endDate < startDate) {
    throw new AccountingError(400, 'endDate cannot be earlier than startDate', 'INVALID_DATE_RANGE');
  }

  let acctRes = await tx.query<{
    id: number;
    code: string | null;
    name: string;
    account_type: string;
    detail_type: string;
    bank_kind: string | null;
    normal_balance: 'debit' | 'credit';
    balance: string;
    bank_account_id: number | null;
    institution_name: string | null;
    account_mask: string | null;
  }>(
    `SELECT a.id, a.code, a.name, a.account_type, a.detail_type, a.bank_kind, a.normal_balance,
            COALESCE(a.balance, 0)::NUMERIC(19,4)::text AS balance,
            ba.id AS bank_account_id, ba.institution_name, ba.account_mask
       FROM accounts a
       LEFT JOIN bank_accounts ba ON ba.company_id = a.company_id AND ba.gl_account_id = a.id
      WHERE a.company_id = $1 AND a.id = $2
      LIMIT 1`,
    [companyId, idNum]
  );

  if (acctRes.rows.length === 0) {
    acctRes = await tx.query(
      `SELECT a.id, a.code, a.name, a.account_type, a.detail_type, a.bank_kind, a.normal_balance,
              COALESCE(a.balance, 0)::NUMERIC(19,4)::text AS balance,
              ba.id AS bank_account_id, ba.institution_name, ba.account_mask
         FROM bank_accounts ba
         JOIN accounts a ON a.company_id = ba.company_id AND a.id = ba.gl_account_id
        WHERE ba.company_id = $1 AND ba.id = $2
        LIMIT 1`,
      [companyId, idNum]
    );
  }

  if (acctRes.rows.length === 0) {
    throw new AccountingError(404, 'Financial account not found', 'BANK_ACCOUNT_NOT_FOUND');
  }
  const acct = acctRes.rows[0];
  if (acct.account_type !== 'Bank' && acct.account_type !== 'CreditCard') {
    throw new AccountingError(400, 'Statements are only available for financial accounts', 'INVALID_BANK_ACCOUNT');
  }
  const glAccountId = Number(acct.id);
  const category = deriveFinancialAccountCategory(acct.account_type, acct.bank_kind, acct.detail_type);

  const [openRegRes, periodTxnsRes, glOpenRes, glCloseRes] = await Promise.all([
    tx.query<{ bal: string }>(
      `SELECT COALESCE(SUM(amount), 0)::NUMERIC(19,4)::text AS bal
         FROM bank_transactions
        WHERE company_id = $1
          AND account_id = $2
          AND status = 'posted'
          AND txn_date < $3::DATE`,
      [companyId, glAccountId, startDate]
    ),
    tx.query<any>(
      `SELECT bt.id, bt.txn_date::text,
              CASE
                WHEN bt.customer_id IS NOT NULL AND c.id IS NOT NULL
                  AND (bt.txn_type IN ('Sales Receipt', 'Payment', 'POS Sale') OR bt.category = 'POS Refund')
                  THEN c.company_name
                ELSE bt.payee
              END AS payee,
              bt.txn_type, bt.ref_number, bt.memo,
              bt.amount::text, bt.is_cleared, bt.reconciliation_id, bt.journal_txn_id,
              bt.category, bt.offset_account_id, oa.name AS offset_account_name,
              bt.transfer_pair_txn_id
         FROM bank_transactions bt
         LEFT JOIN customers c ON c.company_id = bt.company_id AND c.id = bt.customer_id
         LEFT JOIN accounts oa ON oa.company_id = bt.company_id AND oa.id = bt.offset_account_id
        WHERE bt.company_id = $1
          AND bt.account_id = $2
          AND bt.status = 'posted'
          AND bt.txn_date >= $3::DATE
          AND bt.txn_date <= $4::DATE
        ORDER BY bt.txn_date ASC, bt.id ASC`,
      [companyId, glAccountId, startDate, endDate]
    ),
    tx.query<{ net: string }>(
      `SELECT COALESCE(SUM(l.debit - l.credit), 0)::NUMERIC(19,4)::text AS net
         FROM journal_lines l
         JOIN journal_transactions t ON t.company_id = l.company_id AND t.id = l.transaction_id
        WHERE l.company_id = $1
          AND l.account_id = $2
          AND t.is_posted = TRUE
          AND l.basis IN ('both', 'accrual')
          AND t.txn_date < $3::DATE`,
      [companyId, glAccountId, startDate]
    ),
    tx.query<{ net: string }>(
      `SELECT COALESCE(SUM(l.debit - l.credit), 0)::NUMERIC(19,4)::text AS net
         FROM journal_lines l
         JOIN journal_transactions t ON t.company_id = l.company_id AND t.id = l.transaction_id
        WHERE l.company_id = $1
          AND l.account_id = $2
          AND t.is_posted = TRUE
          AND l.basis IN ('both', 'accrual')
          AND t.txn_date <= $3::DATE`,
      [companyId, glAccountId, endDate]
    ),
  ]);

  const opening4 = parseDecimal4(openRegRes.rows[0]?.bal ?? '0');
  const glOpenRaw4 = parseDecimal4(glOpenRes.rows[0]?.net ?? '0');
  const glCloseRaw4 = parseDecimal4(glCloseRes.rows[0]?.net ?? '0');
  const glOpening4 = acct.normal_balance === 'credit' ? -glOpenRaw4 : glOpenRaw4;
  const glClosing4 = acct.normal_balance === 'credit' ? -glCloseRaw4 : glCloseRaw4;

  let running4 = opening4;
  let totalReceipts4 = 0n;
  let totalPayments4 = 0n;
  let totalTransfersIn4 = 0n;
  let totalTransfersOut4 = 0n;

  const lines = periodTxnsRes.rows.map((r: any) => {
    const amt4 = parseDecimal4(r.amount);
    running4 += amt4;

    if (r.txn_type === 'Transfer') {
      if (amt4 >= 0n) totalTransfersIn4 += amt4;
      else totalTransfersOut4 += -amt4;
    } else {
      if (amt4 >= 0n) totalReceipts4 += amt4;
      else totalPayments4 += -amt4;
    }

    return {
      id: Number(r.id),
      date: r.txn_date,
      payee: r.payee,
      type: r.txn_type,
      refNumber: r.ref_number || '',
      memo: r.memo || '',
      category: r.category || '',
      offsetAccountId: r.offset_account_id !== null ? Number(r.offset_account_id) : null,
      offsetAccountName: r.offset_account_name || '',
      inflow: amt4 > 0n ? toMoneyNumber(amt4) : 0,
      outflow: amt4 < 0n ? toMoneyNumber(-amt4) : 0,
      amount: toMoneyNumber(amt4),
      amountStr: r.amount,
      runningBalance: toMoneyNumber(running4),
      runningBalanceStr: formatDecimal4(running4),
      cleared: Boolean(r.is_cleared),
      reconciliationId: r.reconciliation_id !== null ? Number(r.reconciliation_id) : null,
      journalTxnId: r.journal_txn_id !== null ? Number(r.journal_txn_id) : null,
      transferPairTxnId: r.transfer_pair_txn_id !== null ? Number(r.transfer_pair_txn_id) : null,
    };
  });

  const totalInflows4 = totalReceipts4 + totalTransfersIn4;
  const totalOutflows4 = totalPayments4 + totalTransfersOut4;
  const netChange4 = running4 - opening4;
  const glRegisterSignedClosing4 = acct.normal_balance === 'credit' ? -running4 : running4;

  return {
    account: {
      id: acct.bank_account_id ? Number(acct.bank_account_id) : glAccountId,
      glAccountId,
      code: acct.code || '',
      name: acct.name,
      accountType: acct.account_type,
      accountCategory: category,
      bankKind: acct.bank_kind || category,
      institutionName: acct.institution_name || acct.name,
      accountMask: acct.account_mask || '',
      currentGlBalance: toMoneyNumber(parseDecimal4(acct.balance)),
    },
    period: { startDate, endDate },
    summary: {
      openingBalance: toMoneyNumber(opening4),
      openingBalanceStr: formatDecimal4(opening4),
      totalReceipts: toMoneyNumber(totalReceipts4),
      totalPayments: toMoneyNumber(totalPayments4),
      totalTransfersIn: toMoneyNumber(totalTransfersIn4),
      totalTransfersOut: toMoneyNumber(totalTransfersOut4),
      totalInflows: toMoneyNumber(totalInflows4),
      totalOutflows: toMoneyNumber(totalOutflows4),
      netChange: toMoneyNumber(netChange4),
      closingBalance: toMoneyNumber(running4),
      closingBalanceStr: formatDecimal4(running4),
      glOpeningBalance: toMoneyNumber(glOpening4),
      glClosingBalance: toMoneyNumber(glClosing4),
      isReconciledToGl: glRegisterSignedClosing4 === glCloseRaw4,
      transactionCount: lines.length,
    },
    transactions: lines,
  };
}

// ============================================================================
// BANK REGISTER QUERIES & CLEARING
// ============================================================================

export async function listBankTransactions(
  tx: Transaction,
  companyId: number,
  filters?: {
    accountId?: number;
    status?: string;
    isCleared?: boolean;
    /** Inclusive txn_date lower bound (YYYY-MM-DD). Running balances are computed over the filtered set. */
    fromDate?: string;
    /** Inclusive txn_date upper bound (YYYY-MM-DD). */
    toDate?: string;
    /** Max rows returned, applied newest-first AFTER running balances are computed (balances stay correct). */
    limit?: number;
  }
) {
  const conds: string[] = ['bt.company_id = $1'];
  const params: any[] = [companyId];
  let idx = 2;

  if (filters?.accountId) {
    conds.push(`bt.account_id = $${idx++}`);
    params.push(Number(filters.accountId));
  }
  if (filters?.status) {
    conds.push(`bt.status = $${idx++}`);
    params.push(filters.status);
  }
  if (filters?.isCleared !== undefined) {
    conds.push(`bt.is_cleared = $${idx++}`);
    params.push(filters.isCleared);
  }
  if (filters?.fromDate) {
    conds.push(`bt.txn_date >= $${idx++}::date`);
    params.push(filters.fromDate);
  }
  if (filters?.toDate) {
    conds.push(`bt.txn_date <= $${idx++}::date`);
    params.push(filters.toDate);
  }

  const res = await tx.query<any>(
    `SELECT bt.id, bt.account_id, a.name AS account_name, bt.bank_account_id,
            bt.txn_date::text,
            CASE
              WHEN bt.customer_id IS NOT NULL AND c.id IS NOT NULL
                AND (bt.txn_type IN ('Sales Receipt', 'Payment', 'POS Sale') OR bt.category = 'POS Refund')
                THEN c.company_name
              ELSE bt.payee
            END AS payee,
            bt.txn_type, bt.ref_number, bt.memo,
            bt.amount::text, bt.is_cleared, bt.status, bt.reconciliation_id,
            bt.journal_txn_id, bt.external_fitid, bt.category, bt.offset_account_id,
            oa.name AS offset_account_name, bt.transfer_pair_txn_id, bt.matched_rule_id,
            bt.vendor_id, bt.customer_id,
            cd.check_number AS cd_check_number, cd.print_later, cd.printed_at::text
       FROM bank_transactions bt
       JOIN accounts a ON a.company_id = bt.company_id AND a.id = bt.account_id
       LEFT JOIN customers c ON c.company_id = bt.company_id AND c.id = bt.customer_id
       LEFT JOIN accounts oa ON oa.company_id = bt.company_id AND oa.id = bt.offset_account_id
       LEFT JOIN bank_check_details cd ON cd.company_id = bt.company_id AND cd.bank_txn_id = bt.id
      WHERE ${conds.join(' AND ')}
      ORDER BY bt.txn_date ASC, bt.id ASC`,
    params
  );

  // Compute per-account running balance on posted transactions
  const runningByAcct = new Map<number, bigint>();
  const rows = res.rows.map((r: any) => {
    const acctId = Number(r.account_id);
    const amt4 = parseDecimal4(r.amount);
    let running4 = runningByAcct.get(acctId) ?? 0n;
    if (r.status === 'posted') {
      running4 += amt4;
      runningByAcct.set(acctId, running4);
    }
    return {
      id: Number(r.id),
      accountId: acctId,
      accountName: r.account_name,
      bankAccountId: r.bank_account_id !== null ? Number(r.bank_account_id) : null,
      date: r.txn_date,
      payee: r.payee,
      type: r.txn_type,
      refNumber: r.ref_number || '',
      memo: r.memo || '',
      amount: toMoneyNumber(amt4),
      amountStr: r.amount,
      runningBalance: toMoneyNumber(running4),
      cleared: Boolean(r.is_cleared),
      status: r.status,
      reconciliationId: r.reconciliation_id !== null ? Number(r.reconciliation_id) : null,
      journalTxnId: r.journal_txn_id !== null ? Number(r.journal_txn_id) : null,
      externalFitid: r.external_fitid || null,
      category: r.category || '',
      offsetAccountId: r.offset_account_id !== null ? Number(r.offset_account_id) : null,
      offsetAccountName: r.offset_account_name || '',
      transferPairTxnId: r.transfer_pair_txn_id !== null ? Number(r.transfer_pair_txn_id) : null,
      matchedRuleId: r.matched_rule_id !== null ? Number(r.matched_rule_id) : null,
      customerId: r.customer_id !== null && r.customer_id !== undefined ? Number(r.customer_id) : null,
      vendorId: r.vendor_id !== null && r.vendor_id !== undefined ? Number(r.vendor_id) : null,
      checkNumber: r.cd_check_number || '',
      printLater: Boolean(r.print_later),
      printedAt: r.printed_at || null,
    };
  });

  // Return newest first while keeping chronological runningBalance attached.
  // The optional limit slices the newest-first result, so returned rows keep
  // balances computed over the full filtered set (not a partial window).
  const newestFirst = rows.reverse();
  return filters?.limit ? newestFirst.slice(0, filters.limit) : newestFirst;
}

// ============================================================================
// CHECKS, EXPENSES & CREDIT CARD CHARGES
// ============================================================================

export async function recordCheckOrExpense(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    bankGlAccountId?: number;
    txnDate?: string;
    payee: string;
    txnType?: 'Check' | 'Debit' | 'Fee' | 'Credit Card Charge';
    checkNumber?: string | null;
    printLater?: boolean;
    payeeAddress?: string | null;
    vendorId?: number | null;
    memo?: string | null;
    idempotencyKey?: string | null;
    lines: Array<{
      accountId: number;
      amount: string | number;
      memo?: string | null;
      classId?: number | null;
    }>;
  }
) {
  const idem = await checkRouteIdempotency<{ transaction: any }>(
    tx,
    companyId,
    'bank_expense_create',
    input.idempotencyKey,
    input
  );
  if (idem.hit) return { transaction: idem.response.transaction, idempotentReplay: true };

  const ctx = await resolveCommercialContext(tx, companyId, actor);
  const requestedBankId =
    input.bankGlAccountId !== undefined && input.bankGlAccountId !== null
      ? input.bankGlAccountId
      : ctx.bank1010;
  const resolvedBank = await resolveEligibleFinancialAccount(tx, companyId, requestedBankId, {
    allowUndeposited: false,
    allowCreditCard: true,
    fieldLabel: 'Payment source account',
  });
  const bankGlAccountId = resolvedBank.id;

  const txnDate = input.txnDate ? assertIsoDate(input.txnDate, 'txnDate') : todayIsoDate();
  const payee = String(input.payee || '').trim();
  if (!payee) throw new AccountingError(400, 'Payee is required');
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new AccountingError(400, 'At least one expense/asset split line is required');
  }

  const txnType =
    input.txnType ||
    (resolvedBank.accountType === 'CreditCard' ? 'Credit Card Charge' : 'Check');

  let total4 = 0n;
  const jeLines: JournalLineInput[] = [];
  let primaryOffsetId: number | null = null;
  let primaryCategory = '';

  for (const l of input.lines) {
    const amt4 = parseDecimal4(l.amount);
    if (amt4 <= 0n) throw new AccountingError(400, 'Split line amount must be greater than zero');
    const expRes = await tx.query<{ id: number; name: string }>(
      `SELECT id, name FROM accounts WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, Number(l.accountId)]
    );
    if (expRes.rows.length === 0) throw new AccountingError(404, `Offset account ${l.accountId} not found`);

    if (!primaryOffsetId) {
      primaryOffsetId = Number(expRes.rows[0].id);
      primaryCategory = expRes.rows[0].name;
    }

    total4 += amt4;
    jeLines.push({
      accountId: Number(expRes.rows[0].id),
      debit: formatDecimal4(amt4),
      credit: '0.0000',
      description: l.memo?.trim() || `${txnType} — ${payee}`,
      partyType: input.vendorId ? 'vendor' : null,
      partyId: input.vendorId ? Number(input.vendorId) : null,
      classId: l.classId ? Number(l.classId) : null,
    });
  }

  const baRes = await tx.query<{ id: number; next_check_number: number }>(
    `SELECT id, next_check_number FROM bank_accounts WHERE company_id = $1 AND gl_account_id = $2 FOR UPDATE`,
    [companyId, bankGlAccountId]
  );

  let checkNumber = input.checkNumber?.trim() || null;
  if (txnType === 'Check' && !checkNumber && baRes.rows.length > 0) {
    checkNumber = String(baRes.rows[0].next_check_number);
    await tx.query(
      `UPDATE bank_accounts SET next_check_number = next_check_number + 1 WHERE company_id = $1 AND id = $2`,
      [companyId, baRes.rows[0].id]
    );
  }

  const refNumber = checkNumber || (await generateNextDocNumber(tx, companyId, 'bank_transactions', 'ref_number', 'EXP'));

  jeLines.push({
    accountId: bankGlAccountId,
    debit: '0.0000',
    credit: formatDecimal4(total4),
    description: `${txnType} ${refNumber} — ${payee}`,
  });

  const sourceType =
    txnType === 'Check'
      ? 'check'
      : txnType === 'Credit Card Charge'
      ? 'credit_card_charge'
      : 'expense';

  const postedJe = await postJournalEntry(tx, companyId, actor, {
    txnDate,
    description: `${txnType} ${refNumber} — ${payee}`,
    reference: refNumber,
    sourceType,
    idempotencyKey: `${routeIdKey(input.idempotencyKey, refNumber)}-je`,
    lines: jeLines,
  });

  const btIns = await tx.query<{ id: number }>(
    `INSERT INTO bank_transactions (
       company_id, account_id, bank_account_id, txn_date, payee, txn_type,
       ref_number, memo, amount, is_cleared, status, offset_account_id,
       journal_txn_id, vendor_id, category
     ) VALUES (
       $1, $2, $3, $4::DATE, $5, $6,
       $7, $8, $9::NUMERIC(19,4), FALSE, 'posted', $10,
       $11, $12, $13
     ) RETURNING id`,
    [
      companyId,
      bankGlAccountId,
      baRes.rows[0] ? Number(baRes.rows[0].id) : null,
      txnDate,
      payee,
      txnType,
      refNumber,
      input.memo?.trim() || null,
      formatDecimal4(-total4),
      primaryOffsetId,
      postedJe.transaction.id,
      input.vendorId ? Number(input.vendorId) : null,
      input.lines.length > 1 ? 'Split Expense' : primaryCategory,
    ]
  );
  const bankTxnId = Number(btIns.rows[0].id);

  if (txnType === 'Check') {
    await tx.query(
      `INSERT INTO bank_check_details (company_id, bank_txn_id, check_number, print_later, payee_address)
       VALUES ($1, $2, $3, $4, $5)`,
      [companyId, bankTxnId, checkNumber, Boolean(input.printLater), input.payeeAddress?.trim() || null]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: txnType === 'Check' ? 'CHECK_POSTED' : 'BANK_EXPENSE_POSTED',
    tableName: 'bank_transactions',
    recordId: bankTxnId,
    newValues: { txnType, refNumber, payee, amount: formatDecimal4(total4), journalTxnId: postedJe.transaction.id },
  });

  const all = await listBankTransactions(tx, companyId, { accountId: bankGlAccountId });
  const created = all.find(t => t.id === bankTxnId)!;
  await saveRouteIdempotency(
    tx,
    companyId,
    'bank_expense_create',
    input.idempotencyKey,
    idem.payloadHash,
    201,
    { transaction: created },
    actor.userId
  );

  return { transaction: created, idempotentReplay: false };
}

export async function markChecksPrinted(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  bankTxnIds: number[]
) {
  if (!Array.isArray(bankTxnIds) || bankTxnIds.length === 0) {
    throw new AccountingError(400, 'At least one check transaction id is required');
  }
  const upd = await tx.query<{ bank_txn_id: number }>(
    `UPDATE bank_check_details
        SET print_later = FALSE,
            printed_at = NOW()
      WHERE company_id = $1 AND bank_txn_id = ANY($2::BIGINT[])
      RETURNING bank_txn_id`,
    [companyId, bankTxnIds.map(Number)]
  );
  const printedIds = upd.rows.map(r => Number(r.bank_txn_id));
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CHECKS_PRINTED',
    tableName: 'bank_check_details',
    recordId: printedIds[0] ?? Number(bankTxnIds[0]),
    newValues: { printedIds },
  });
  return { printedCount: printedIds.length };
}

// ============================================================================
// BANK DEPOSITS & INTER-ACCOUNT TRANSFERS
// ============================================================================

export async function recordDeposit(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    bankGlAccountId?: number;
    txnDate?: string;
    receivedFrom?: string;
    memo?: string | null;
    idempotencyKey?: string | null;
    paymentIds?: number[];
    salesReceiptIds?: number[];
    lines?: Array<{
      accountId: number;
      amount: string | number;
      customerId?: number | null;
      vendorId?: number | null;
      classId?: number | null;
      memo?: string | null;
    }>;
  }
) {
  const idem = await checkRouteIdempotency<{ transaction: any }>(
    tx,
    companyId,
    'bank_deposit_create',
    input.idempotencyKey,
    input
  );
  if (idem.hit) return { transaction: idem.response.transaction, idempotentReplay: true };

  const ctx = await resolveCommercialContext(tx, companyId, actor);
  const requestedBankId =
    input.bankGlAccountId !== undefined && input.bankGlAccountId !== null
      ? input.bankGlAccountId
      : ctx.bank1010;
  const resolvedBank = await resolveEligibleFinancialAccount(tx, companyId, requestedBankId, {
    allowUndeposited: false,
    allowCreditCard: true,
    fieldLabel: 'Deposit target account',
  });
  const bankGlAccountId = resolvedBank.id;

  const paymentIds = Array.isArray(input.paymentIds) ? [...new Set(input.paymentIds.map(Number).filter(n => n > 0))] : [];
  const salesReceiptIds = Array.isArray(input.salesReceiptIds)
    ? [...new Set(input.salesReceiptIds.map(Number).filter(n => n > 0))]
    : [];
  const manualLines = Array.isArray(input.lines) ? input.lines : [];

  if (manualLines.length === 0 && paymentIds.length === 0 && salesReceiptIds.length === 0) {
    throw new AccountingError(400, 'Deposit requires at least one source line, paymentId, or salesReceiptId');
  }

  const txnDate = input.txnDate ? assertIsoDate(input.txnDate, 'txnDate') : todayIsoDate();
  let total4 = 0n;
  const creditJeLines: JournalLineInput[] = [];
  const preparedSplits: any[] = [];
  let primaryOffsetId: number | null = null;
  let primaryCat = '';

  for (const raw of manualLines) {
    const amt4 = parseDecimal4(raw.amount);
    if (amt4 <= 0n) throw new AccountingError(400, 'Deposit line amount must be positive');
    const aRes = await tx.query<{ id: number; name: string }>(
      `SELECT id, name FROM accounts WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, Number(raw.accountId)]
    );
    if (aRes.rows.length === 0) throw new AccountingError(404, `Source account ${raw.accountId} not found`);
    if (!primaryOffsetId) {
      primaryOffsetId = Number(aRes.rows[0].id);
      primaryCat = aRes.rows[0].name;
    }

    total4 += amt4;
    preparedSplits.push({
      accountId: Number(aRes.rows[0].id),
      customerId: raw.customerId ? Number(raw.customerId) : null,
      vendorId: raw.vendorId ? Number(raw.vendorId) : null,
      classId: raw.classId ? Number(raw.classId) : null,
      memo: raw.memo?.trim() || null,
      amt4,
    });
    creditJeLines.push({
      accountId: Number(aRes.rows[0].id),
      debit: '0.0000',
      credit: formatDecimal4(amt4),
      description: raw.memo?.trim() || `Deposit from ${input.receivedFrom || aRes.rows[0].name}`,
      partyType: raw.customerId ? 'customer' : raw.vendorId ? 'vendor' : null,
      partyId: raw.customerId ? Number(raw.customerId) : raw.vendorId ? Number(raw.vendorId) : null,
      classId: raw.classId ? Number(raw.classId) : null,
    });
  }

  // Lock & clear Undeposited Customer Payments
  for (const pid of paymentIds.sort((a, b) => a - b)) {
    const pRes = await tx.query<{
      id: number;
      payment_number: string;
      customer_id: number;
      customer_name: string;
      amount: string;
      deposit_to_account_id: number;
      is_voided: boolean;
      deposited_bank_txn_id: number | null;
    }>(
      `SELECT p.id, p.payment_number, p.customer_id, c.company_name AS customer_name,
              p.amount::text, p.deposit_to_account_id, p.is_voided, p.deposited_bank_txn_id
         FROM payments p
         JOIN customers c ON c.company_id = p.company_id AND c.id = p.customer_id
        WHERE p.company_id = $1 AND p.id = $2
        FOR UPDATE OF p`,
      [companyId, pid]
    );
    if (pRes.rows.length === 0) throw new AccountingError(404, `Payment ${pid} not found`);
    const p = pRes.rows[0];
    if (p.is_voided) throw new AccountingError(409, `Payment ${p.payment_number} is voided and cannot be deposited`, 'PAYMENT_VOIDED');
    if (p.deposited_bank_txn_id !== null) {
      throw new AccountingError(
        409,
        `Payment ${p.payment_number} was already deposited (bank txn #${p.deposited_bank_txn_id})`,
        'ALREADY_DEPOSITED'
      );
    }
    const amt4 = parseDecimal4(p.amount);
    const srcAcctId = Number(p.deposit_to_account_id);
    if (!primaryOffsetId) {
      primaryOffsetId = srcAcctId;
      primaryCat = 'Undeposited Funds';
    }
    total4 += amt4;
    preparedSplits.push({
      accountId: srcAcctId,
      customerId: Number(p.customer_id),
      vendorId: null,
      classId: null,
      memo: `Undeposited Payment ${p.payment_number} — ${p.customer_name}`,
      amt4,
    });
    creditJeLines.push({
      accountId: srcAcctId,
      debit: '0.0000',
      credit: formatDecimal4(amt4),
      description: `Clear Undeposited Payment ${p.payment_number}`,
      partyType: 'customer',
      partyId: Number(p.customer_id),
    });
  }

  // Lock & clear Undeposited Sales Receipts
  for (const srid of salesReceiptIds.sort((a, b) => a - b)) {
    const srRes = await tx.query<{
      id: number;
      invoice_number: string;
      customer_id: number;
      customer_name: string;
      total: string;
      status: string;
      is_sales_receipt: boolean;
      deposit_to_account_id: number | null;
      deposited_bank_txn_id: number | null;
    }>(
      `SELECT i.id, i.invoice_number, i.customer_id, c.company_name AS customer_name,
              i.total::text, i.status, i.is_sales_receipt, i.deposit_to_account_id, i.deposited_bank_txn_id
         FROM invoices i
         JOIN customers c ON c.company_id = i.company_id AND c.id = i.customer_id
        WHERE i.company_id = $1 AND i.id = $2
        FOR UPDATE OF i`,
      [companyId, srid]
    );
    if (srRes.rows.length === 0) throw new AccountingError(404, `Sales receipt ${srid} not found`);
    const sr = srRes.rows[0];
    if (!sr.is_sales_receipt) throw new AccountingError(400, `Document ${sr.invoice_number} is not a sales receipt`);
    if (sr.status === 'voided') throw new AccountingError(409, `Sales receipt ${sr.invoice_number} is voided`);
    if (sr.deposited_bank_txn_id !== null) {
      throw new AccountingError(
        409,
        `Sales receipt ${sr.invoice_number} was already deposited (bank txn #${sr.deposited_bank_txn_id})`,
        'ALREADY_DEPOSITED'
      );
    }
    const amt4 = parseDecimal4(sr.total);
    const srcAcctId = sr.deposit_to_account_id ? Number(sr.deposit_to_account_id) : bankGlAccountId;
    if (!primaryOffsetId) {
      primaryOffsetId = srcAcctId;
      primaryCat = 'Undeposited Funds';
    }
    total4 += amt4;
    preparedSplits.push({
      accountId: srcAcctId,
      customerId: Number(sr.customer_id),
      vendorId: null,
      classId: null,
      memo: `Undeposited Sales Receipt ${sr.invoice_number} — ${sr.customer_name}`,
      amt4,
    });
    creditJeLines.push({
      accountId: srcAcctId,
      debit: '0.0000',
      credit: formatDecimal4(amt4),
      description: `Clear Undeposited Sales Receipt ${sr.invoice_number}`,
      partyType: 'customer',
      partyId: Number(sr.customer_id),
    });
  }

  const refNumber = await generateNextDocNumber(tx, companyId, 'bank_transactions', 'ref_number', 'DEP');
  const payee = String(input.receivedFrom || primaryCat || 'Bank Deposit').trim();

  const postedJe = await postJournalEntry(tx, companyId, actor, {
    txnDate,
    description: `Bank Deposit ${refNumber} — ${payee}`,
    reference: refNumber,
    sourceType: 'deposit',
    idempotencyKey: `${routeIdKey(input.idempotencyKey, refNumber)}-je`,
    lines: [
      {
        accountId: bankGlAccountId,
        debit: formatDecimal4(total4),
        credit: '0.0000',
        description: `Deposit ${refNumber} — ${payee}`,
      },
      ...creditJeLines,
    ],
  });

  const baRes = await tx.query<{ id: number }>(
    `SELECT id FROM bank_accounts WHERE company_id = $1 AND gl_account_id = $2 LIMIT 1`,
    [companyId, bankGlAccountId]
  );

  const btIns = await tx.query<{ id: number }>(
    `INSERT INTO bank_transactions (
       company_id, account_id, bank_account_id, txn_date, payee, txn_type,
       ref_number, memo, amount, is_cleared, status, offset_account_id, journal_txn_id, category
     ) VALUES (
       $1, $2, $3, $4::DATE, $5, 'Deposit',
       $6, $7, $8::NUMERIC(19,4), FALSE, 'posted', $9, $10, $11
     ) RETURNING id`,
    [
      companyId,
      bankGlAccountId,
      baRes.rows[0] ? Number(baRes.rows[0].id) : null,
      txnDate,
      payee,
      refNumber,
      input.memo?.trim() || null,
      formatDecimal4(total4),
      primaryOffsetId,
      postedJe.transaction.id,
      preparedSplits.length > 1 ? 'Split Deposit' : primaryCat,
    ]
  );
  const bankTxnId = Number(btIns.rows[0].id);

  for (const s of preparedSplits) {
    await tx.query(
      `INSERT INTO deposit_other_lines (
         company_id, bank_txn_id, account_id, customer_id, vendor_id, class_id, memo, amount
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::NUMERIC(19,4))`,
      [companyId, bankTxnId, s.accountId, s.customerId, s.vendorId, s.classId, s.memo, formatDecimal4(s.amt4)]
    );
  }

  if (paymentIds.length > 0) {
    await tx.query(
      `UPDATE payments SET deposited_bank_txn_id = $3 WHERE company_id = $1 AND id = ANY($2::BIGINT[])`,
      [companyId, paymentIds, bankTxnId]
    );
  }
  if (salesReceiptIds.length > 0) {
    await tx.query(
      `UPDATE invoices SET deposited_bank_txn_id = $3 WHERE company_id = $1 AND id = ANY($2::BIGINT[])`,
      [companyId, salesReceiptIds, bankTxnId]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'BANK_DEPOSIT_POSTED',
    tableName: 'bank_transactions',
    recordId: bankTxnId,
    newValues: {
      refNumber,
      payee,
      amount: formatDecimal4(total4),
      paymentIds,
      salesReceiptIds,
      journalTxnId: postedJe.transaction.id,
    },
  });

  const all = await listBankTransactions(tx, companyId, { accountId: bankGlAccountId });
  const created = all.find(t => t.id === bankTxnId)!;
  await saveRouteIdempotency(
    tx,
    companyId,
    'bank_deposit_create',
    input.idempotencyKey,
    idem.payloadHash,
    201,
    { transaction: created },
    actor.userId
  );

  return { transaction: created, idempotentReplay: false };
}

export async function recordTransfer(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    fromAccountId: number;
    toAccountId: number;
    amount: string | number;
    feeAmount?: string | number | null;
    feeAccountId?: number | null;
    txnDate?: string;
    refNumber?: string | null;
    memo?: string | null;
    idempotencyKey?: string | null;
  }
) {
  const idem = await checkRouteIdempotency<{ fromTransaction: any; toTransaction: any; feeTransaction?: any | null }>(
    tx,
    companyId,
    'bank_transfer_create',
    input.idempotencyKey,
    input
  );
  if (idem.hit) return { ...idem.response, idempotentReplay: true };

  const fromAcct = await resolveEligibleFinancialAccount(tx, companyId, input.fromAccountId, {
    allowUndeposited: true,
    allowCreditCard: true,
    fieldLabel: 'Transfer source account',
  });
  const toAcct = await resolveEligibleFinancialAccount(tx, companyId, input.toAccountId, {
    allowUndeposited: true,
    allowCreditCard: true,
    fieldLabel: 'Transfer destination account',
  });
  const fromId = fromAcct.id;
  const toId = toAcct.id;
  if (fromId === toId) throw new AccountingError(400, 'Transfer source and destination accounts must differ');

  const amt4 = parseDecimal4(input.amount);
  if (amt4 <= 0n) throw new AccountingError(400, 'Transfer amount must be positive');

  const fee4 =
    input.feeAmount !== undefined && input.feeAmount !== null && input.feeAmount !== ''
      ? parseDecimal4(input.feeAmount)
      : 0n;
  if (fee4 < 0n) throw new AccountingError(400, 'Transfer fee cannot be negative');

  let feeAcct: { id: number; name: string } | null = null;
  if (fee4 > 0n) {
    if (input.feeAccountId) {
      const faRes = await tx.query<{ id: number; name: string; account_type: string; is_active: boolean }>(
        `SELECT id, name, account_type, is_active FROM accounts WHERE company_id = $1 AND id = $2 LIMIT 1`,
        [companyId, Number(input.feeAccountId)]
      );
      if (faRes.rows.length === 0 || !faRes.rows[0].is_active) {
        throw new AccountingError(404, 'Transfer fee expense account not found or inactive');
      }
      if (!['Expense', 'CostOfGoodsSold', 'OtherExpense'].includes(faRes.rows[0].account_type)) {
        throw new AccountingError(400, 'Transfer fee account must be an Expense account');
      }
      feeAcct = { id: Number(faRes.rows[0].id), name: faRes.rows[0].name };
    } else {
      const defFee = await tx.query<{ id: number; name: string }>(
        `SELECT id, name FROM accounts
          WHERE company_id = $1 AND is_active = TRUE AND account_type IN ('Expense', 'OtherExpense')
          ORDER BY CASE WHEN code = '6810' THEN 0 WHEN LOWER(name) LIKE '%bank charge%' OR LOWER(name) LIKE '%fee%' THEN 1 ELSE 2 END, id ASC
          LIMIT 1`,
        [companyId]
      );
      if (defFee.rows.length === 0) {
        throw new AccountingError(400, 'No active Expense account found for transfer fee');
      }
      feeAcct = { id: Number(defFee.rows[0].id), name: defFee.rows[0].name };
    }
  }

  const txnDate = input.txnDate ? assertIsoDate(input.txnDate, 'txnDate') : todayIsoDate();
  const refNumber =
    input.refNumber?.trim() ||
    (await generateNextDocNumber(tx, companyId, 'bank_transactions', 'ref_number', 'XFER'));

  // Principal transfer NEVER affects Income or Expense: Dr Destination, Cr Source
  const jeLines: JournalLineInput[] = [
    {
      accountId: toId,
      debit: formatDecimal4(amt4),
      credit: '0.0000',
      description: `Transfer In from ${fromAcct.name}`,
    },
    {
      accountId: fromId,
      debit: '0.0000',
      credit: formatDecimal4(amt4),
      description: `Transfer Out to ${toAcct.name}`,
    },
  ];
  if (fee4 > 0n && feeAcct) {
    jeLines.push(
      {
        accountId: feeAcct.id,
        debit: formatDecimal4(fee4),
        credit: '0.0000',
        description: `Transfer Fee (${refNumber})`,
      },
      {
        accountId: fromId,
        debit: '0.0000',
        credit: formatDecimal4(fee4),
        description: `Transfer Fee deducted from ${fromAcct.name}`,
      }
    );
  }

  const postedJe = await postJournalEntry(tx, companyId, actor, {
    txnDate,
    description: `Funds Transfer ${refNumber}: ${fromAcct.name} -> ${toAcct.name}${fee4 > 0n ? ` (Fee ${formatDecimal2(fee4)})` : ''}`,
    reference: refNumber,
    sourceType: 'transfer',
    idempotencyKey: `${routeIdKey(input.idempotencyKey, refNumber)}-je`,
    lines: jeLines,
  });

  const [fromBa, toBa] = await Promise.all([
    tx.query<{ id: number }>(`SELECT id FROM bank_accounts WHERE company_id = $1 AND gl_account_id = $2 LIMIT 1`, [
      companyId,
      fromId,
    ]),
    tx.query<{ id: number }>(`SELECT id FROM bank_accounts WHERE company_id = $1 AND gl_account_id = $2 LIMIT 1`, [
      companyId,
      toId,
    ]),
  ]);

  const outIns = await tx.query<{ id: number }>(
    `INSERT INTO bank_transactions (
       company_id, account_id, bank_account_id, txn_date, payee, txn_type,
       ref_number, memo, amount, is_cleared, status, offset_account_id, journal_txn_id, category
     ) VALUES ($1, $2, $3, $4::DATE, $5, 'Transfer', $6, $7, $8::NUMERIC(19,4), FALSE, 'posted', $9, $10, 'Transfer')
     RETURNING id`,
    [
      companyId,
      fromId,
      fromBa.rows[0] ? Number(fromBa.rows[0].id) : null,
      txnDate,
      `Transfer to ${toAcct.name}`,
      refNumber,
      input.memo?.trim() || null,
      formatDecimal4(-amt4),
      toId,
      postedJe.transaction.id,
    ]
  );
  const outId = Number(outIns.rows[0].id);

  const inIns = await tx.query<{ id: number }>(
    `INSERT INTO bank_transactions (
       company_id, account_id, bank_account_id, txn_date, payee, txn_type,
       ref_number, memo, amount, is_cleared, status, offset_account_id, transfer_pair_txn_id, journal_txn_id, category
     ) VALUES ($1, $2, $3, $4::DATE, $5, 'Transfer', $6, $7, $8::NUMERIC(19,4), FALSE, 'posted', $9, $10, $11, 'Transfer')
     RETURNING id`,
    [
      companyId,
      toId,
      toBa.rows[0] ? Number(toBa.rows[0].id) : null,
      txnDate,
      `Transfer from ${fromAcct.name}`,
      refNumber,
      input.memo?.trim() || null,
      formatDecimal4(amt4),
      fromId,
      outId,
      postedJe.transaction.id,
    ]
  );
  const inId = Number(inIns.rows[0].id);

  let feeTxnId: number | null = null;
  if (fee4 > 0n && feeAcct) {
    const feeIns = await tx.query<{ id: number }>(
      `INSERT INTO bank_transactions (
         company_id, account_id, bank_account_id, txn_date, payee, txn_type,
         ref_number, memo, amount, is_cleared, status, offset_account_id, journal_txn_id, category
       ) VALUES ($1, $2, $3, $4::DATE, $5, 'Fee', $6, $7, $8::NUMERIC(19,4), FALSE, 'posted', $9, $10, $11)
       RETURNING id`,
      [
        companyId,
        fromId,
        fromBa.rows[0] ? Number(fromBa.rows[0].id) : null,
        txnDate,
        `Transfer Fee (${refNumber})`,
        `${refNumber}-FEE`,
        input.memo?.trim() ? `Transfer fee: ${input.memo.trim()}` : `Transfer fee for ${fromAcct.name} -> ${toAcct.name}`,
        formatDecimal4(-fee4),
        feeAcct.id,
        postedJe.transaction.id,
        feeAcct.name,
      ]
    );
    feeTxnId = Number(feeIns.rows[0].id);
  }

  await tx.query(
    `UPDATE bank_transactions
        SET transfer_pair_txn_id = $3,
            transfer_fee_txn_id = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, outId, inId, feeTxnId]
  );
  if (feeTxnId) {
    await tx.query(
      `UPDATE bank_transactions SET transfer_fee_txn_id = $3 WHERE company_id = $1 AND id = $2`,
      [companyId, inId, feeTxnId]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'BANK_TRANSFER_POSTED',
    tableName: 'bank_transactions',
    recordId: outId,
    newValues: {
      refNumber,
      fromId,
      toId,
      amount: formatDecimal4(amt4),
      feeAmount: formatDecimal4(fee4),
      feeAccountId: feeAcct?.id ?? null,
      feeTxnId,
      journalTxnId: postedJe.transaction.id,
    },
  });

  const [fromList, toList] = await Promise.all([
    listBankTransactions(tx, companyId, { accountId: fromId }),
    listBankTransactions(tx, companyId, { accountId: toId }),
  ]);
  const resPayload = {
    fromTransaction: fromList.find(t => t.id === outId)!,
    toTransaction: toList.find(t => t.id === inId)!,
    feeTransaction: feeTxnId ? (fromList.find(t => t.id === feeTxnId) ?? null) : null,
  };
  await saveRouteIdempotency(
    tx,
    companyId,
    'bank_transfer_create',
    input.idempotencyKey,
    idem.payloadHash,
    201,
    resPayload,
    actor.userId
  );

  return { ...resPayload, idempotentReplay: false };
}

export async function voidBankTransaction(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  bankTxnId: number,
  reason?: string
) {
  const btRes = await tx.query<{
    id: number;
    status: string;
    reconciliation_id: number | null;
    journal_txn_id: number | null;
    transfer_pair_txn_id: number | null;
    transfer_fee_txn_id: number | null;
    txn_type: string;
    ref_number: string | null;
  }>(
    `SELECT id, status, reconciliation_id, journal_txn_id, transfer_pair_txn_id, transfer_fee_txn_id, txn_type, ref_number
       FROM bank_transactions WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, bankTxnId]
  );
  if (btRes.rows.length === 0) throw new AccountingError(404, 'Bank transaction not found');
  const bt = btRes.rows[0];
  if (bt.status === 'voided') throw new AccountingError(409, 'Bank transaction is already voided');
  if (bt.reconciliation_id) {
    throw new AccountingError(409, 'Cannot void a reconciled bank transaction; reverse the reconciliation first', 'RECONCILED_ENTRY_LOCKED');
  }
  if (bt.journal_txn_id) {
    // Guard subledger-owned transactions so AR/AP/Payroll/POS/Wallet stay in sync with the GL.
    const linkedPmt = await tx.query<{ payment_number: string }>(
      `SELECT payment_number FROM payments
        WHERE company_id = $1 AND journal_txn_id = $2 AND is_voided = FALSE LIMIT 1`,
      [companyId, bt.journal_txn_id]
    );
    if (linkedPmt.rows.length > 0) {
      throw new AccountingError(
        409,
        `Bank transaction is linked to customer payment ${linkedPmt.rows[0].payment_number}; void the payment instead.`,
        'LINKED_SOURCE_DOCUMENT'
      );
    }
    const linkedBillPmt = await tx.query<{ payment_number: string }>(
      `SELECT payment_number FROM bill_payments
        WHERE company_id = $1 AND journal_txn_id = $2 AND is_voided = FALSE LIMIT 1`,
      [companyId, bt.journal_txn_id]
    );
    if (linkedBillPmt.rows.length > 0) {
      throw new AccountingError(
        409,
        `Bank transaction is linked to bill payment ${linkedBillPmt.rows[0].payment_number}; void the bill payment instead.`,
        'LINKED_SOURCE_DOCUMENT'
      );
    }
    const linkedSr = await tx.query<{ invoice_number: string }>(
      `SELECT invoice_number FROM invoices
        WHERE company_id = $1 AND journal_txn_id = $2 AND is_sales_receipt = TRUE AND status <> 'voided' LIMIT 1`,
      [companyId, bt.journal_txn_id]
    );
    if (linkedSr.rows.length > 0) {
      throw new AccountingError(
        409,
        `Bank transaction is linked to sales receipt ${linkedSr.rows[0].invoice_number}; void the sales receipt instead.`,
        'LINKED_SOURCE_DOCUMENT'
      );
    }
    const linkedClaim = await tx.query<{ claim_number: string }>(
      `SELECT claim_number FROM expense_claims
        WHERE company_id = $1 AND journal_txn_id = $2 AND status = 'reimbursed' LIMIT 1`,
      [companyId, bt.journal_txn_id]
    );
    if (linkedClaim.rows.length > 0) {
      throw new AccountingError(
        409,
        `Bank transaction is linked to reimbursed expense claim ${linkedClaim.rows[0].claim_number}.`,
        'LINKED_SOURCE_DOCUMENT'
      );
    }
    const linkedPayroll = await tx.query<{ run_number: string }>(
      `SELECT run_number FROM pay_runs
        WHERE company_id = $1 AND journal_txn_id = $2 AND status = 'processed' LIMIT 1`,
      [companyId, bt.journal_txn_id]
    );
    if (linkedPayroll.rows.length > 0) {
      throw new AccountingError(
        409,
        `Bank transaction is linked to payroll run ${linkedPayroll.rows[0].run_number}.`,
        'LINKED_SOURCE_DOCUMENT'
      );
    }
    const linkedWallet = await tx.query<{ id: number }>(
      `SELECT id FROM customer_wallet_transactions
        WHERE company_id = $1 AND journal_txn_id = $2 LIMIT 1`,
      [companyId, bt.journal_txn_id]
    );
    if (linkedWallet.rows.length > 0) {
      throw new AccountingError(
        409,
        'Bank transaction is linked to a customer wallet transaction.',
        'LINKED_SOURCE_DOCUMENT'
      );
    }

    const reconLineRes = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
         FROM journal_lines
        WHERE company_id = $1 AND transaction_id = $2 AND is_reconciled = TRUE`,
      [companyId, bt.journal_txn_id]
    );
    if (Number(reconLineRes.rows[0]?.cnt ?? 0) > 0) {
      throw new AccountingError(409, 'Cannot void a bank transaction with reconciled journal lines; reverse the reconciliation first', 'RECONCILED_ENTRY_LOCKED');
    }
  }

  // Ensure any paired transfer legs or linked fee transactions are also unreconciled before voiding
  if (bt.transfer_pair_txn_id || bt.transfer_fee_txn_id || bt.txn_type === 'Fee') {
    const siblingRecon = await tx.query<{ id: number }>(
      `SELECT id FROM bank_transactions
        WHERE company_id = $1
          AND reconciliation_id IS NOT NULL
          AND (id = $2 OR id = $3 OR transfer_fee_txn_id = $4 OR ($5::BIGINT IS NOT NULL AND journal_txn_id = $5))
        LIMIT 1`,
      [
        companyId,
        bt.transfer_pair_txn_id ?? -1,
        bt.transfer_fee_txn_id ?? -1,
        bankTxnId,
        bt.journal_txn_id,
      ]
    );
    if (siblingRecon.rows.length > 0) {
      throw new AccountingError(
        409,
        'A linked leg of this transfer is reconciled; reverse its reconciliation first',
        'RECONCILED_ENTRY_LOCKED'
      );
    }
  }

  let reversalJournalId: number | null = null;
  if (bt.journal_txn_id) {
    const rev = await reverseJournalEntry(tx, companyId, actor, Number(bt.journal_txn_id), {
      reason: reason || `Void ${bt.txn_type} ${bt.ref_number || bt.id}`,
    });
    reversalJournalId = rev.reversal.id;
  }

  await tx.query(`UPDATE bank_transactions SET status = 'voided' WHERE company_id = $1 AND id = $2`, [
    companyId,
    bankTxnId,
  ]);
  await tx.query(
    `UPDATE payments SET deposited_bank_txn_id = NULL WHERE company_id = $1 AND deposited_bank_txn_id = $2`,
    [companyId, bankTxnId]
  );
  await tx.query(
    `UPDATE invoices SET deposited_bank_txn_id = NULL WHERE company_id = $1 AND deposited_bank_txn_id = $2`,
    [companyId, bankTxnId]
  );
  if (bt.transfer_pair_txn_id) {
    await tx.query(`UPDATE bank_transactions SET status = 'voided' WHERE company_id = $1 AND id = $2`, [
      companyId,
      Number(bt.transfer_pair_txn_id),
    ]);
  }
  if (bt.transfer_fee_txn_id) {
    await tx.query(`UPDATE bank_transactions SET status = 'voided' WHERE company_id = $1 AND id = $2`, [
      companyId,
      Number(bt.transfer_fee_txn_id),
    ]);
  }
  if (bt.txn_type === 'Fee' && bt.journal_txn_id) {
    await tx.query(
      `UPDATE bank_transactions
          SET status = 'voided'
        WHERE company_id = $1
          AND (transfer_fee_txn_id = $2 OR (journal_txn_id = $3 AND txn_type = 'Transfer'))`,
      [companyId, bankTxnId, bt.journal_txn_id]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'BANK_TRANSACTION_VOIDED',
    tableName: 'bank_transactions',
    recordId: bankTxnId,
    oldValues: { status: bt.status },
    newValues: { status: 'voided', reason: reason || null, reversalJournalId },
  });

  return { bankTxnId, status: 'voided', reversalJournalId };
}

export async function toggleBankTransactionCleared(
  tx: Transaction,
  companyId: number,
  bankTxnId: number,
  cleared: boolean
) {
  const res = await tx.query<{ id: number; reconciliation_id: number | null }>(
    `SELECT id, reconciliation_id FROM bank_transactions WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, bankTxnId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Bank transaction not found');
  if (res.rows[0].reconciliation_id) {
    throw new AccountingError(409, 'Transaction is locked in a completed reconciliation');
  }
  await tx.query(`UPDATE bank_transactions SET is_cleared = $3 WHERE company_id = $1 AND id = $2`, [
    companyId,
    bankTxnId,
    Boolean(cleared),
  ]);
  return { bankTxnId, cleared: Boolean(cleared) };
}

// ============================================================================
// BANKING RULES, CSV / OFX IMPORTS & CATEGORIZATION
// ============================================================================

export async function listBankRules(tx: Transaction, companyId: number) {
  const res = await tx.query<any>(
    `SELECT r.id, r.name, r.match_field, r.match_pattern, r.target_account_id,
            a.name AS target_account_name, r.default_vendor_id, r.default_customer_id,
            r.default_class_id, r.priority, r.is_active
       FROM bank_rules r
       JOIN accounts a ON a.company_id = r.company_id AND a.id = r.target_account_id
      WHERE r.company_id = $1
      ORDER BY r.priority ASC, r.id ASC`,
    [companyId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    name: r.name,
    matchField: r.match_field,
    matchPattern: r.match_pattern,
    targetAccountId: Number(r.target_account_id),
    targetAccountName: r.target_account_name,
    defaultVendorId: r.default_vendor_id !== null ? Number(r.default_vendor_id) : null,
    defaultCustomerId: r.default_customer_id !== null ? Number(r.default_customer_id) : null,
    defaultClassId: r.default_class_id !== null ? Number(r.default_class_id) : null,
    priority: Number(r.priority),
    isActive: Boolean(r.is_active),
  }));
}

export async function createBankRule(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    name: string;
    matchField: 'payee' | 'memo' | 'amount';
    matchPattern: string;
    targetAccountId: number;
    defaultVendorId?: number | null;
    defaultCustomerId?: number | null;
    priority?: number;
  }
) {
  const name = String(input.name || '').trim();
  const pattern = String(input.matchPattern || '').trim();
  if (!name || !pattern) throw new AccountingError(400, 'Rule name and matchPattern are required');
  if (!['payee', 'memo', 'amount'].includes(input.matchField)) {
    throw new AccountingError(400, 'matchField must be payee, memo, or amount');
  }

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO bank_rules (
       company_id, name, match_field, match_pattern, target_account_id,
       default_vendor_id, default_customer_id, priority
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      companyId,
      name,
      input.matchField,
      pattern,
      Number(input.targetAccountId),
      input.defaultVendorId ? Number(input.defaultVendorId) : null,
      input.defaultCustomerId ? Number(input.defaultCustomerId) : null,
      Number(input.priority ?? 10),
    ]
  );
  const id = Number(ins.rows[0].id);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'BANK_RULE_CREATED',
    tableName: 'bank_rules',
    recordId: id,
    newValues: { name, matchField: input.matchField, matchPattern: pattern },
  });

  const all = await listBankRules(tx, companyId);
  return all.find(r => r.id === id)!;
}

export async function deleteBankRule(tx: Transaction, companyId: number, ruleId: number) {
  const del = await tx.query(`DELETE FROM bank_rules WHERE company_id = $1 AND id = $2 RETURNING id`, [
    companyId,
    ruleId,
  ]);
  if (del.rows.length === 0) throw new AccountingError(404, 'Bank rule not found');
  return { deletedId: ruleId };
}

function parseStatementPayload(rawText?: string, rows?: any[]): Array<{
  date: string;
  payee: string;
  memo: string;
  amount: string;
  fitid: string | null;
}> {
  if (Array.isArray(rows) && rows.length > 0) {
    return rows.map((r, i) => ({
      date: assertIsoDate(r.date || r.txnDate || todayIsoDate(), `rows[${i}].date`),
      payee: String(r.payee || r.description || 'Bank Entry').trim(),
      memo: String(r.memo || '').trim(),
      amount: String(r.amount),
      fitid: r.fitid || r.externalFitid ? String(r.fitid || r.externalFitid).trim() : null,
    }));
  }

  const text = String(rawText || '').trim();
  if (!text) return [];

  // OFX <STMTTRN> block detection
  if (text.includes('<STMTTRN>') || text.includes('<OFX>')) {
    const blocks = text.split('<STMTTRN>').slice(1);
    const parsed: any[] = [];
    for (const blk of blocks) {
      const tag = (name: string) => {
        const m = blk.match(new RegExp(`<${name}>([^<\\r\\n]+)`, 'i'));
        return m ? m[1].trim() : '';
      };
      const dtRaw = tag('DTPOSTED').slice(0, 8);
      const iso =
        dtRaw.length === 8
          ? `${dtRaw.slice(0, 4)}-${dtRaw.slice(4, 6)}-${dtRaw.slice(6, 8)}`
          : todayIsoDate();
      const amt = tag('TRNAMT') || '0';
      const payee = tag('NAME') || tag('MEMO') || 'OFX Entry';
      const memo = tag('MEMO');
      const fitid = tag('FITID') || null;
      parsed.push({ date: iso, payee, memo, amount: amt, fitid });
    }
    return parsed;
  }

  // CSV parser (RFC-4180 quoted fields supported): expects date,payee,amount[,memo,fitid]
  const parseCsvLine = (line: string): string[] => {
    const fields: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      if (ch === '"') {
        if (inQuotes && line[j + 1] === '"') {
          current += '"';
          j++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        fields.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    fields.push(current.trim());
    return fields;
  };

  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const out: any[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    if (i === 0 && /date/i.test(cols[0])) continue; // skip header
    if (cols.length < 3) continue;
    out.push({
      date: assertIsoDate(cols[0], `csv[${i}].date`),
      payee: cols[1] || 'CSV Entry',
      amount: cols[2].replace(/,/g, ''),
      memo: cols[3] || '',
      fitid: cols[4] || null,
    });
  }
  return out;
}

export async function importBankStatement(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    bankGlAccountId: number;
    rawText?: string;
    rows?: Array<{ date: string; payee: string; amount: string | number; memo?: string; fitid?: string }>;
    autoApplyRules?: boolean;
  }
) {
  const bankGlAccountId = Number(input.bankGlAccountId);
  const acctRes = await tx.query<{ id: number }>(
    `SELECT id FROM accounts WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, bankGlAccountId]
  );
  if (acctRes.rows.length === 0) throw new AccountingError(404, 'Bank GL account not found');

  const baRes = await tx.query<{ id: number }>(
    `SELECT id FROM bank_accounts WHERE company_id = $1 AND gl_account_id = $2 LIMIT 1`,
    [companyId, bankGlAccountId]
  );
  const bankAccountId = baRes.rows[0] ? Number(baRes.rows[0].id) : null;

  const items = parseStatementPayload(input.rawText, input.rows);
  if (items.length === 0) throw new AccountingError(400, 'No valid CSV/OFX transactions found in import payload');

  const rules = await listBankRules(tx, companyId);
  let importedCount = 0;
  let skippedDuplicates = 0;
  let autoPostedCount = 0;
  const importedIds: number[] = [];

  // Pre-load existing FITID-less transaction occurrence counts so re-importing CSVs
  // without FITID skips already-imported rows while preserving genuinely identical
  // same-day transactions within the same file.
  const makeFingerprint = (date: string, amount4: bigint, payee: string, memo: string | null | undefined) =>
    `${date}|${formatDecimal4(amount4)}|${String(payee || '').trim().toLowerCase()}|${String(memo || '').trim().toLowerCase()}`;

  const seenBatchFitids = new Set<string>();
  const existingCounts = new Map<string, number>();
  const fitidLessDates = Array.from(new Set(items.filter(i => !i.fitid).map(i => i.date)));
  if (fitidLessDates.length > 0) {
    const exRes = await tx.query<{ txn_date: string; amount: string; payee: string; memo: string | null }>(
      `SELECT txn_date::text AS txn_date, amount::text AS amount, payee, memo
         FROM bank_transactions
        WHERE company_id = $1 AND account_id = $2
          AND txn_date = ANY($3::DATE[])
          AND (external_fitid IS NULL OR external_fitid = '')`,
      [companyId, bankGlAccountId, fitidLessDates]
    );
    for (const r of exRes.rows) {
      const fp = makeFingerprint(r.txn_date, parseDecimal4(r.amount), r.payee, r.memo);
      existingCounts.set(fp, (existingCounts.get(fp) ?? 0) + 1);
    }
  }

  for (const item of items) {
    const amt4 = parseDecimal4(item.amount);
    if (amt4 === 0n) continue;

    if (item.fitid) {
      if (seenBatchFitids.has(item.fitid)) {
        skippedDuplicates++;
        continue;
      }
      const dup = await tx.query<{ id: number }>(
        `SELECT id FROM bank_transactions WHERE company_id = $1 AND account_id = $2 AND external_fitid = $3 LIMIT 1`,
        [companyId, bankGlAccountId, item.fitid]
      );
      if (dup.rows.length > 0) {
        skippedDuplicates++;
        continue;
      }
      seenBatchFitids.add(item.fitid);
    } else {
      const fp = makeFingerprint(item.date, amt4, item.payee, item.memo);
      const remaining = existingCounts.get(fp) ?? 0;
      if (remaining > 0) {
        existingCounts.set(fp, remaining - 1);
        skippedDuplicates++;
        continue;
      }
    }

    // Match rules by priority
    const matchedRule = rules.find(r => {
      if (!r.isActive) return false;
      const needle = r.matchPattern.toLowerCase();
      if (r.matchField === 'payee') return item.payee.toLowerCase().includes(needle);
      if (r.matchField === 'memo') return item.memo.toLowerCase().includes(needle);
      if (r.matchField === 'amount') return formatDecimal2(amt4 < 0n ? -amt4 : amt4) === needle;
      return false;
    });

    const txnType = amt4 > 0n ? 'Deposit' : 'Debit';
    const ins = await tx.query<{ id: number }>(
      `INSERT INTO bank_transactions (
         company_id, account_id, bank_account_id, txn_date, payee, txn_type,
         memo, amount, is_cleared, status, offset_account_id, matched_rule_id,
         vendor_id, customer_id, external_fitid, category
       ) VALUES (
         $1, $2, $3, $4::DATE, $5, $6,
         $7, $8::NUMERIC(19,4), FALSE, 'pending_import', $9, $10,
         $11, $12, $13, $14
       ) RETURNING id`,
      [
        companyId,
        bankGlAccountId,
        bankAccountId,
        item.date,
        item.payee,
        txnType,
        item.memo || null,
        formatDecimal4(amt4),
        matchedRule ? matchedRule.targetAccountId : null,
        matchedRule ? matchedRule.id : null,
        matchedRule ? matchedRule.defaultVendorId : null,
        matchedRule ? matchedRule.defaultCustomerId : null,
        item.fitid,
        matchedRule ? matchedRule.targetAccountName : 'Uncategorized',
      ]
    );
    const txnId = Number(ins.rows[0].id);
    importedIds.push(txnId);
    importedCount++;

    if (input.autoApplyRules && matchedRule) {
      await categorizeImportedTransaction(tx, companyId, actor, txnId, {
        offsetAccountId: matchedRule.targetAccountId,
        vendorId: matchedRule.defaultVendorId,
        customerId: matchedRule.defaultCustomerId,
      });
      autoPostedCount++;
    }
  }

  if (bankAccountId) {
    await tx.query(`UPDATE bank_accounts SET last_synced_at = NOW() WHERE company_id = $1 AND id = $2`, [
      companyId,
      bankAccountId,
    ]);
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'BANK_STATEMENT_IMPORTED',
    tableName: 'bank_transactions',
    recordId: bankGlAccountId,
    newValues: { importedCount, skippedDuplicates, autoPostedCount },
  });

  return { importedCount, skippedDuplicates, autoPostedCount, importedIds };
}

export async function categorizeImportedTransaction(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  bankTxnId: number,
  input: {
    offsetAccountId: number;
    vendorId?: number | null;
    customerId?: number | null;
    memo?: string | null;
  }
) {
  const btRes = await tx.query<{
    id: number;
    account_id: number;
    txn_date: string;
    payee: string;
    txn_type: string;
    memo: string | null;
    amount: string;
    status: string;
  }>(
    `SELECT id, account_id, txn_date::text, payee, txn_type, memo, amount::text, status
       FROM bank_transactions WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, bankTxnId]
  );
  if (btRes.rows.length === 0) throw new AccountingError(404, 'Bank feed transaction not found');
  const bt = btRes.rows[0];
  if (bt.status !== 'pending_import') {
    throw new AccountingError(409, `Transaction is already ${bt.status}`);
  }

  const offsetAcctId = Number(input.offsetAccountId);
  const acctRes = await tx.query<{ id: number; name: string }>(
    `SELECT id, name FROM accounts WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, offsetAcctId]
  );
  if (acctRes.rows.length === 0) throw new AccountingError(404, 'Target offset account not found');

  const amt4 = parseDecimal4(bt.amount);
  const abs4 = amt4 < 0n ? -amt4 : amt4;

  const lines: JournalLineInput[] =
    amt4 > 0n
      ? [
          {
            accountId: Number(bt.account_id),
            debit: formatDecimal4(abs4),
            credit: '0.0000',
            description: `Bank Feed Deposit — ${bt.payee}`,
          },
          {
            accountId: offsetAcctId,
            debit: '0.0000',
            credit: formatDecimal4(abs4),
            description: input.memo?.trim() || bt.memo || bt.payee,
            partyType: input.customerId ? 'customer' : null,
            partyId: input.customerId ? Number(input.customerId) : null,
          },
        ]
      : [
          {
            accountId: offsetAcctId,
            debit: formatDecimal4(abs4),
            credit: '0.0000',
            description: input.memo?.trim() || bt.memo || bt.payee,
            partyType: input.vendorId ? 'vendor' : null,
            partyId: input.vendorId ? Number(input.vendorId) : null,
          },
          {
            accountId: Number(bt.account_id),
            debit: '0.0000',
            credit: formatDecimal4(abs4),
            description: `Bank Feed Withdrawal — ${bt.payee}`,
          },
        ];

  const postedJe = await postJournalEntry(tx, companyId, actor, {
    txnDate: bt.txn_date,
    description: `Bank Feed Match — ${bt.payee}`,
    reference: `FEED-${bankTxnId}`,
    sourceType: 'bank_import',
    sourceId: bankTxnId,
    idempotencyKey: `bank-feed-je-${companyId}-${bankTxnId}`,
    lines,
  });

  await tx.query(
    `UPDATE bank_transactions
        SET status = 'posted',
            offset_account_id = $3,
            vendor_id = COALESCE($4, vendor_id),
            customer_id = COALESCE($5, customer_id),
            memo = COALESCE($6, memo),
            category = $7,
            journal_txn_id = $8
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      bankTxnId,
      offsetAcctId,
      input.vendorId ? Number(input.vendorId) : null,
      input.customerId ? Number(input.customerId) : null,
      input.memo?.trim() || null,
      acctRes.rows[0].name,
      postedJe.transaction.id,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'BANK_IMPORT_CATEGORIZED',
    tableName: 'bank_transactions',
    recordId: bankTxnId,
    newValues: { offsetAccountId: offsetAcctId, journalTxnId: postedJe.transaction.id },
  });

  const list = await listBankTransactions(tx, companyId, { accountId: Number(bt.account_id) });
  return list.find(t => t.id === bankTxnId)!;
}

export async function dismissDuplicateFeedItem(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  bankTxnId: number,
  reason?: string
) {
  const bt = await tx.query<{ id: number; status: string }>(
    `SELECT id, status FROM bank_transactions WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, bankTxnId]
  );
  if (bt.rows.length === 0) throw new AccountingError(404, 'Bank transaction not found');
  if (bt.rows[0].status !== 'pending_import') {
    throw new AccountingError(409, 'Only pending_import transactions can be dismissed as duplicates');
  }
  await tx.query(
    `INSERT INTO duplicate_dismissals (company_id, bank_txn_id, dismissed_by, reason)
     VALUES ($1, $2, $3, $4)`,
    [companyId, bankTxnId, actor.userId, reason?.trim() || 'Dismissed duplicate bank feed line']
  );
  await tx.query(`UPDATE bank_transactions SET status = 'voided' WHERE company_id = $1 AND id = $2`, [
    companyId,
    bankTxnId,
  ]);
  return { bankTxnId, status: 'voided' };
}

// ============================================================================
// BANK RECONCILIATION (PREVIEW, EXACT ZERO-DIFFERENCE LOCK, & REVERSAL)
// ============================================================================

export async function listReconciliations(tx: Transaction, companyId: number, accountId?: number) {
  const res = await tx.query<any>(
    `SELECT r.id, r.account_id, a.name AS account_name, r.statement_date::text,
            r.beginning_balance::text, r.statement_ending_balance::text,
            r.cleared_total::text, r.difference::text, r.status,
            r.completed_at::text, r.reversed_at::text, r.reversal_reason
       FROM reconciliations r
       JOIN accounts a ON a.company_id = r.company_id AND a.id = r.account_id
      WHERE r.company_id = $1 ${accountId ? 'AND r.account_id = $2' : ''}
      ORDER BY r.statement_date DESC, r.id DESC`,
    accountId ? [companyId, accountId] : [companyId]
  );
  return res.rows.map((r: any) => ({
    id: Number(r.id),
    accountId: Number(r.account_id),
    accountName: r.account_name,
    statementDate: r.statement_date,
    beginningBalance: toMoneyNumber(parseDecimal4(r.beginning_balance)),
    statementEndingBalance: toMoneyNumber(parseDecimal4(r.statement_ending_balance)),
    clearedTotal: toMoneyNumber(parseDecimal4(r.cleared_total)),
    difference: toMoneyNumber(parseDecimal4(r.difference)),
    status: r.status || 'completed',
    completedAt: r.completed_at,
    reversedAt: r.reversed_at,
    reversalReason: r.reversal_reason || '',
  }));
}

export async function previewReconciliation(
  tx: Transaction,
  companyId: number,
  input: {
    accountId: number;
    statementDate?: string;
    statementEndingBalance: string | number;
    clearedBankTxnIds?: number[];
  }
) {
  const accountId = Number(input.accountId);
  const stmtDate = input.statementDate ? assertIsoDate(input.statementDate, 'statementDate') : todayIsoDate();
  const stmtEnd4 = parseDecimal4(input.statementEndingBalance);

  const lastRec = await tx.query<{ statement_ending_balance: string }>(
    `SELECT statement_ending_balance::text
       FROM reconciliations
      WHERE company_id = $1 AND account_id = $2 AND status = 'completed'
      ORDER BY statement_date DESC, id DESC
      LIMIT 1`,
    [companyId, accountId]
  );
  const beginning4 = lastRec.rows.length > 0 ? parseDecimal4(lastRec.rows[0].statement_ending_balance) : 0n;

  const unreconciled = await tx.query<{
    id: number;
    txn_date: string;
    payee: string;
    txn_type: string;
    ref_number: string | null;
    amount: string;
    is_cleared: boolean;
  }>(
    `SELECT bt.id, bt.txn_date::text,
            CASE
              WHEN bt.customer_id IS NOT NULL AND c.id IS NOT NULL
                AND (bt.txn_type IN ('Sales Receipt', 'Payment', 'POS Sale') OR bt.category = 'POS Refund')
                THEN c.company_name
              ELSE bt.payee
            END AS payee,
            bt.txn_type, bt.ref_number, bt.amount::text, bt.is_cleared
       FROM bank_transactions bt
       LEFT JOIN customers c ON c.company_id = bt.company_id AND c.id = bt.customer_id
      WHERE bt.company_id = $1 AND bt.account_id = $2
        AND bt.status = 'posted'
        AND bt.reconciliation_id IS NULL
        AND bt.txn_date <= $3::DATE
      ORDER BY bt.txn_date ASC, bt.id ASC`,
    [companyId, accountId, stmtDate]
  );

  const selectedSet = input.clearedBankTxnIds ? new Set(input.clearedBankTxnIds.map(Number)) : null;

  let clearedDeposits4 = 0n;
  let clearedPayments4 = 0n;
  const items = unreconciled.rows.map(r => {
    const id = Number(r.id);
    const amt4 = parseDecimal4(r.amount);
    const isSelected = selectedSet ? selectedSet.has(id) : Boolean(r.is_cleared);
    if (isSelected) {
      if (amt4 >= 0n) clearedDeposits4 += amt4;
      else clearedPayments4 += -amt4;
    }
    return {
      id,
      date: r.txn_date,
      payee: r.payee,
      type: r.txn_type,
      refNumber: r.ref_number || '',
      amount: toMoneyNumber(amt4),
      selected: isSelected,
    };
  });

  const clearedNet4 = clearedDeposits4 - clearedPayments4;
  const clearedBalance4 = beginning4 + clearedNet4;
  const difference4 = stmtEnd4 - clearedBalance4;

  return {
    accountId,
    statementDate: stmtDate,
    beginningBalance: toMoneyNumber(beginning4),
    statementEndingBalance: toMoneyNumber(stmtEnd4),
    clearedDeposits: toMoneyNumber(clearedDeposits4),
    clearedPayments: toMoneyNumber(clearedPayments4),
    clearedNet: toMoneyNumber(clearedNet4),
    clearedEndingBalance: toMoneyNumber(clearedBalance4),
    difference: toMoneyNumber(difference4),
    differenceExactZero: difference4 === 0n,
    items,
  };
}

export async function completeReconciliation(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    accountId: number;
    statementDate: string;
    statementEndingBalance: string | number;
    clearedBankTxnIds: number[];
  }
) {
  const accountId = Number(input.accountId);
  const stmtDate = assertIsoDate(input.statementDate, 'statementDate');
  const stmtEnd4 = parseDecimal4(input.statementEndingBalance);
  const selectedIds = Array.isArray(input.clearedBankTxnIds) ? input.clearedBankTxnIds.map(Number) : [];

  const preview = await previewReconciliation(tx, companyId, {
    accountId,
    statementDate: stmtDate,
    statementEndingBalance: input.statementEndingBalance,
    clearedBankTxnIds: selectedIds,
  });

  // Strict exact BigInt zero difference invariant (also enforced by PostgreSQL CHECK (difference = 0.0000))
  const beginning4 = parseDecimal4(preview.beginningBalance);
  let clearedNet4 = 0n;
  const journalTxnIds: number[] = [];

  if (selectedIds.length > 0) {
    const selRes = await tx.query<{ id: number; amount: string; journal_txn_id: number | null; reconciliation_id: number | null }>(
      `SELECT id, amount::text, journal_txn_id, reconciliation_id
         FROM bank_transactions
        WHERE company_id = $1 AND account_id = $2 AND status = 'posted' AND id = ANY($3::BIGINT[])
          AND txn_date <= $4::DATE
        FOR UPDATE`,
      [companyId, accountId, selectedIds, stmtDate]
    );
    if (selRes.rows.length !== selectedIds.length) {
      throw new AccountingError(400, 'One or more selected bank transactions could not be found in this account');
    }
    for (const r of selRes.rows) {
      if (r.reconciliation_id) {
        throw new AccountingError(409, `Transaction ${r.id} is already reconciled`);
      }
      clearedNet4 += parseDecimal4(r.amount);
      if (r.journal_txn_id) journalTxnIds.push(Number(r.journal_txn_id));
    }
  }

  const diff4 = stmtEnd4 - (beginning4 + clearedNet4);
  if (diff4 !== 0n) {
    throw new AccountingError(
      400,
      `Reconciliation difference must equal 0.00 before completing (current difference: ${formatDecimal2(diff4)})`,
      'RECONCILIATION_UNBALANCED'
    );
  }

  const baRes = await tx.query<{ id: number }>(
    `SELECT id FROM bank_accounts WHERE company_id = $1 AND gl_account_id = $2 LIMIT 1`,
    [companyId, accountId]
  );

  const recIns = await tx.query<{ id: number }>(
    `INSERT INTO reconciliations (
       company_id, account_id, bank_account_id, statement_date,
       statement_ending_balance, beginning_balance, cleared_total, difference,
       reconciled_by, completed_at, status
     ) VALUES (
       $1, $2, $3, $4::DATE,
       $5::NUMERIC(19,4), $6::NUMERIC(19,4), $7::NUMERIC(19,4), 0.0000,
       $8, NOW(), 'completed'
     ) RETURNING id`,
    [
      companyId,
      accountId,
      baRes.rows[0] ? Number(baRes.rows[0].id) : null,
      stmtDate,
      formatDecimal4(stmtEnd4),
      formatDecimal4(beginning4),
      formatDecimal4(clearedNet4),
      actor.userId,
    ]
  );
  const recId = Number(recIns.rows[0].id);

  if (selectedIds.length > 0) {
    await tx.query(
      `UPDATE bank_transactions
          SET is_cleared = TRUE,
              reconciliation_id = $3
        WHERE company_id = $1 AND id = ANY($2::BIGINT[])`,
      [companyId, selectedIds, recId]
    );
  }

  // Lock matching GL journal lines as reconciled so Phase 4 reverseJournalEntry blocks tampering!
  if (journalTxnIds.length > 0) {
    await tx.query(
      `UPDATE journal_lines
          SET is_reconciled = TRUE
        WHERE company_id = $1 AND account_id = $2 AND transaction_id = ANY($3::BIGINT[])`,
      [companyId, accountId, journalTxnIds]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'BANK_RECONCILIATION_COMPLETED',
    tableName: 'reconciliations',
    recordId: recId,
    newValues: {
      accountId,
      statementDate: stmtDate,
      statementEndingBalance: formatDecimal4(stmtEnd4),
      clearedCount: selectedIds.length,
      lockedJournalCount: journalTxnIds.length,
    },
  });

  const all = await listReconciliations(tx, companyId, accountId);
  return all.find(r => r.id === recId)!;
}

export async function reverseReconciliation(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  reconciliationId: number,
  reason: string
) {
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw new AccountingError(400, 'Reconciliation reversal requires an audit reason');

  const recRes = await tx.query<{ id: number; account_id: number; status: string }>(
    `SELECT id, account_id, status FROM reconciliations WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, reconciliationId]
  );
  if (recRes.rows.length === 0) throw new AccountingError(404, 'Reconciliation not found');
  const rec = recRes.rows[0];
  if (rec.status === 'reversed') throw new AccountingError(409, 'Reconciliation is already reversed');

  // Only the latest completed reconciliation for the account may be reversed.
  const newer = await tx.query<{ id: number }>(
    `SELECT id FROM reconciliations
      WHERE company_id = $1 AND account_id = $2 AND status = 'completed'
        AND statement_date > (SELECT statement_date FROM reconciliations WHERE company_id = $1 AND id = $3)
      LIMIT 1`,
    [companyId, Number(rec.account_id), reconciliationId]
  );
  if (newer.rows.length > 0) {
    throw new AccountingError(409, 'A newer completed reconciliation exists; reverse that one first');
  }

  const txns = await tx.query<{ id: number; journal_txn_id: number | null }>(
    `SELECT id, journal_txn_id FROM bank_transactions WHERE company_id = $1 AND reconciliation_id = $2 FOR UPDATE`,
    [companyId, reconciliationId]
  );
  const jIds = txns.rows.map(r => r.journal_txn_id).filter((x): x is number => x !== null).map(Number);

  if (jIds.length > 0) {
    await tx.query(
      `UPDATE journal_lines
          SET is_reconciled = FALSE
        WHERE company_id = $1 AND account_id = $2 AND transaction_id = ANY($3::BIGINT[])`,
      [companyId, Number(rec.account_id), jIds]
    );
  }

  await tx.query(
    `UPDATE bank_transactions
        SET reconciliation_id = NULL,
            is_cleared = FALSE
      WHERE company_id = $1 AND reconciliation_id = $2`,
    [companyId, reconciliationId]
  );

  await tx.query(
    `UPDATE reconciliations
        SET status = 'reversed',
            reversed_by = $3,
            reversed_at = NOW(),
            reversal_reason = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, reconciliationId, actor.userId, cleanReason]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'BANK_RECONCILIATION_REVERSED',
    tableName: 'reconciliations',
    recordId: reconciliationId,
    oldValues: { status: 'completed' },
    newValues: { status: 'reversed', reason: cleanReason, unlockedCount: txns.rows.length },
  });

  const all = await listReconciliations(tx, companyId, Number(rec.account_id));
  return all.find(r => r.id === reconciliationId)!;
}

function routeIdKey(idemKey: string | null | undefined, fallback: string): string {
  return idemKey && idemKey.trim() ? idemKey.trim() : fallback;
}
