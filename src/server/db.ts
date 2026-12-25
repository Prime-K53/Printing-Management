import fs from 'node:fs';
import path from 'node:path';
import { PGlite, Transaction } from '@electric-sql/pglite';
import { migrateUp, SqlExecutor } from '../../db/migrator.ts';
import { ServerConfig } from './config.ts';
import { CompanyRole } from './permissions.ts';
import { acquireDatabaseInstanceLock, AcquiredInstanceLock, InstanceLockHealthStatus } from './lib/instanceLock.ts';
import { verifyExistingDatabaseLayout } from './lib/storageProbe.ts';
import { hashPassword } from './supabaseAuth.ts';
import { writeAuditLog } from './audit.ts';
import { postJournalEntry, postOpeningBalances } from './services/accountingEngine.ts';
import {
  activatePrintingContract,
  createExamBatch,
  createPrintingContract,
  fundContractFromWallet,
  recordContractAcceptance,
  requestContractActivation,
} from './services/printingRecordsService.ts';
import { createCustomerAdvanceReceipt } from './services/customerAdvanceService.ts';
import { seedDefaultMalawiConfig } from './services/malawiPayroll.ts';
import { seedCompanySettingsDefaults } from './services/settingsService.ts';
import { ensureDefaultSegmentsAndPriceLists } from './services/pricingEngineService.ts';
import { seedDefaultFinancialYearsInTx } from './services/financialYearService.ts';
import { ensureTransportReserveDefaults } from './services/transportReserveService.ts';

/**
 * Driver-neutral transaction surface.
 *
 * Every service consumes only `query` and `exec`, so this is the whole
 * contract a database driver must provide inside a transaction.
 */
export interface DatabaseTransaction {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount?: number | null }>;
  exec(sql: string): Promise<void>;
}

/**
 * Driver-neutral database surface.
 *
 * Uses cloud PostgreSQL / Supabase (`pg.Pool`) when `DATABASE_URL` is configured
 * and falls back to embedded PGlite when running locally without `DATABASE_URL`.
 */
export interface DatabaseDriver {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount?: number | null }>;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: DatabaseTransaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  /** PGlite-only: raw data-directory dump used by local PGlite snapshots. */
  dumpDataDir?(): Promise<Blob>;
}

export interface ServerDatabase {
  pg: DatabaseDriver;
  config: ServerConfig;
  withSystemDb<T>(fn: (tx: Transaction) => Promise<T>): Promise<T>;
  withCompanyDb<T>(companyId: number, fn: (tx: Transaction) => Promise<T>, userId?: number): Promise<T>;
  createCompanyWithDefaults(params: {
    name: string;
    legalName?: string;
    ein?: string;
    currencySymbol?: string;
    baseCurrency?: string;
    fiscalYearStartMonth?: number;
    accountingMethod?: 'accrual' | 'cash';
    ownerUserId: number;
    ownerUsername: string;
    makeDefault?: boolean;
  }): Promise<{ companyId: number; membershipId: number; slug: string }>;
  close(): Promise<void>;
  /** Runs maintenance work (e.g. consistent backup snapshot) serialized against DB transactions. */
  runExclusiveMaintenance?<T>(fn: () => Promise<T>): Promise<T>;
  runWithAttachmentBarrier?<T>(fn: () => Promise<T>): Promise<T>;
  getLockStatus?(): InstanceLockHealthStatus;
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return base || 'company';
}

async function seedDefaultCoa(tx: SqlExecutor, companyId: number): Promise<Record<string, number>> {
  const res = await tx.query<{ id: number; code: string }>(
    `INSERT INTO accounts (
       company_id, code, name, account_type, detail_type, bank_kind,
       normal_balance, is_system, is_control, is_contra, balance
     )
     VALUES
       ($1, '1000', 'Main Cash', 'Bank', 'cash', 'cash', 'debit', true, false, false, 0.0000),
       ($1, '1010', 'Operating Checking', 'Bank', 'bank', 'bank', 'debit', true, true, false, 0.0000),
       ($1, '1020', 'Business Reserve Bank', 'Bank', 'bank', 'bank', 'debit', true, false, false, 0.0000),
       ($1, '1031', 'Airtel Money', 'Bank', 'mobile_money', 'mobile_money', 'debit', true, false, false, 0.0000),
       ($1, '1032', 'TNM Mpamba', 'Bank', 'mobile_money', 'mobile_money', 'debit', true, false, false, 0.0000),
       ($1, '1100', 'Accounts Receivable', 'AccountsReceivable', 'accounts_receivable', NULL, 'debit', true, true, false, 0.0000),
       ($1, '1200', 'Inventory Asset', 'Inventory', 'other_current_asset', NULL, 'debit', true, true, false, 0.0000),
       ($1, '1500', 'Printing Presses & Equipment', 'FixedAsset', 'fixed_asset', NULL, 'debit', true, false, false, 0.0000),
       ($1, '1590', 'Accumulated Depreciation', 'FixedAsset', 'fixed_asset', NULL, 'credit', true, false, true, 0.0000),
       ($1, '2000', 'Accounts Payable', 'AccountsPayable', 'accounts_payable', NULL, 'credit', true, true, false, 0.0000),
       ($1, '2050', 'Corporate Press Card', 'CreditCard', 'credit_card', 'credit_card', 'credit', true, false, false, 0.0000),
       ($1, '2100', 'Payroll Liabilities', 'PayrollLiability', 'payroll_liabilities', NULL, 'credit', true, false, false, 0.0000),
       ($1, '2200', 'Sales Tax Payable', 'OtherCurrentLiability', 'other_current_liability', NULL, 'credit', true, true, false, 0.0000),
       ($1, '2300', 'Unearned Contract Retainers', 'OtherCurrentLiability', 'other_current_liability', NULL, 'credit', true, true, false, 0.0000),
       ($1, '2320', 'Customer Advances Liability', 'OtherCurrentLiability', 'other_current_liability', NULL, 'credit', true, false, false, 0.0000),
       ($1, '2500', 'Equipment Financing Loan', 'LongTermLiability', 'long_term_liability', NULL, 'credit', true, false, false, 0.0000),
       ($1, '3000', 'Owner Capital & Equity', 'Equity', 'equity', NULL, 'credit', true, false, false, 0.0000),
       ($1, '3200', 'Retained Earnings', 'Equity', 'equity', NULL, 'credit', true, true, false, 0.0000),
       ($1, '3900', 'Opening Balance Equity', 'Equity', 'equity', NULL, 'credit', true, true, false, 0.0000),
       ($1, '4000', 'Printing & Sales Revenue', 'Income', 'income', NULL, 'credit', true, true, false, 0.0000),
       ($1, '4900', 'Other Miscellaneous Income', 'Income', 'other_income', NULL, 'credit', true, false, false, 0.0000),
       ($1, '5000', 'Cost of Goods Sold', 'CostOfGoodsSold', 'cost_of_goods_sold', NULL, 'debit', true, true, false, 0.0000),
       ($1, '6100', 'Payroll Expenses', 'Expense', 'expense', NULL, 'debit', true, false, false, 0.0000),
       ($1, '6200', 'Rent & Utilities Expense', 'Expense', 'expense', NULL, 'debit', true, false, false, 0.0000),
       ($1, '6300', 'Depreciation & Press Wear', 'Expense', 'expense', NULL, 'debit', true, false, false, 0.0000),
       ($1, '6320', 'Bad Debt Expense', 'Expense', 'expense', NULL, 'debit', true, false, false, 0.0000),
       ($1, '6810', 'Bank Charges & Fees', 'Expense', 'expense', NULL, 'debit', true, false, false, 0.0000),
       ($1, '6900', 'Other Non-Operating Expense', 'OtherExpense', 'other_expense', NULL, 'debit', true, false, false, 0.0000)
     RETURNING id, code`,
    [companyId]
  );
  const map: Record<string, number> = {};
  for (const r of res.rows) map[r.code] = Number(r.id);
  return map;
}

export async function createCompanyInTx(
  tx: SqlExecutor,
  params: {
    name: string;
    legalName?: string;
    ein?: string;
    currencySymbol?: string;
    baseCurrency?: string;
    fiscalYearStartMonth?: number;
    accountingMethod?: 'accrual' | 'cash';
    ownerUserId: number;
    ownerUsername: string;
    makeDefault?: boolean;
    accountClassification?: 'test_demo' | 'production';
  }
): Promise<{ companyId: number; membershipId: number; slug: string; accountsByCode: Record<string, number> }> {
  await tx.exec(`SET LOCAL app.bypass_rls = 'on';`);
  const classification = params.accountClassification === 'test_demo' ? 'test_demo' : 'production';
  if (classification === 'test_demo') {
    await tx.query(`SELECT set_config('app.platform_admin_op', 'on', true)`);
  }

  const baseSlug = slugify(params.name);
  let slug = baseSlug;
  for (let i = 1; i <= 50; i++) {
    const existing = await tx.query<{ id: number }>(`SELECT id FROM companies WHERE slug = $1`, [slug]);
    if (existing.rows.length === 0) break;
    slug = `${baseSlug}-${i + 1}`;
  }

  const compRes = await tx.query<{ id: number }>(
    `INSERT INTO companies (
       slug, name, legal_name, tax_id_ein, base_currency, currency_symbol,
       fiscal_year_start_month, accounting_method, account_classification, classification_reason
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id`,
    [
      slug,
      params.name.trim(),
      (params.legalName || params.name).trim(),
      params.ein || 'TPIN-000000',
      params.baseCurrency || 'MWK',
      params.currencySymbol || 'K',
      params.fiscalYearStartMonth ?? 1,
      params.accountingMethod || 'accrual',
      classification,
      classification === 'test_demo' ? 'Internal seedDemo / test fixture company' : null,
    ]
  );
  if (classification === 'test_demo') {
    await tx.query(`SELECT set_config('app.platform_admin_op', 'off', true)`);
  }
  const companyId = Number(compRes.rows[0].id);

  if (params.makeDefault) {
    await tx.query(`UPDATE company_memberships SET is_default = FALSE WHERE user_id = $1`, [params.ownerUserId]);
  }

  const memRes = await tx.query<{ id: number }>(
    `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active, invited_by)
     VALUES ($1, $2, 'Administrator', $3, TRUE, $2)
     RETURNING id`,
    [companyId, params.ownerUserId, Boolean(params.makeDefault)]
  );
  const membershipId = Number(memRes.rows[0].id);

  const accountsByCode = await seedDefaultCoa(tx, companyId);

  // Seed default payment terms & linked bank/card registers for every new company
  await tx.query(
    `INSERT INTO payment_terms (company_id, name, kind, net_days)
     VALUES
       ($1, 'Due on Receipt', 'standard', 0),
       ($1, 'Net 15', 'standard', 15),
       ($1, 'Net 30', 'standard', 30),
       ($1, 'Net 60', 'standard', 60)
     ON CONFLICT DO NOTHING`,
    [companyId]
  );

  const registerSeeds: Array<[string, string, string, number]> = [
    ['1000', 'Main Cash Till', 'CASH-1', 1001],
    ['1010', 'Zanaco Business Banking', '4410', 4411],
    ['1020', 'National Bank Business', '2048', 1001],
    ['1031', 'Airtel Money', 'AIRTEL', 1001],
    ['1032', 'TNM Mpamba', 'MPAMBA', 1001],
    ['2050', 'Stanbic Corporate Card', '8821', 1001],
  ];
  for (const [code, institution, mask, nextCheck] of registerSeeds) {
    if (accountsByCode[code]) {
      await tx.query(
        `INSERT INTO bank_accounts (company_id, gl_account_id, institution_name, account_mask, feed_provider, next_check_number)
         VALUES ($1, $2, $3, $4, 'manual', $5)
         ON CONFLICT DO NOTHING`,
        [companyId, accountsByCode[code], institution, mask, nextCheck]
      );
    }
  }

  await seedCompanySettingsDefaults(tx, companyId);
  await ensureDefaultSegmentsAndPriceLists(tx, companyId, params.baseCurrency || 'MWK');
  await seedDefaultFinancialYearsInTx(tx, companyId, params.fiscalYearStartMonth ?? 1);
  await ensureTransportReserveDefaults(tx, companyId);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: params.ownerUserId,
    actorUsername: params.ownerUsername,
    action: 'COMPANY_CREATED',
    tableName: 'companies',
    recordId: companyId,
    newValues: { slug, name: params.name.trim(), ownerRole: 'Administrator' },
    changedFields: ['name', 'slug'],
  });

  return { companyId, membershipId, slug, accountsByCode };
}

export async function seedDemoWorkspaceIfEmpty(db: ServerDatabase): Promise<void> {
  const existingUsers = await db.withSystemDb(async tx => {
    const res = await tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM users`);
    return Number(res.rows[0].cnt);
  });
  if (existingUsers > 0) return;

  await db.withSystemDb(async tx => {
    await tx.exec(`SET LOCAL app.bypass_rls = 'on';`);

    // Create default operational demo users (Administrator + multi-role team)
    const demoPassHash = hashPassword('PrintingAdmin#2026');
    const uAdmin = await tx.query<{ id: number }>(
      `INSERT INTO users (username, email, display_name, password_hash, is_active)
       VALUES ('admin', 'admin@primepress.zm', 'Chanda Mwansa (Director)', $1, TRUE)
       RETURNING id`,
      [demoPassHash]
    );
    const adminId = Number(uAdmin.rows[0].id);

    const uBookkeeper = await tx.query<{ id: number }>(
      `INSERT INTO users (username, email, display_name, password_hash, is_active)
       VALUES ('bookkeeper', 'books@primepress.zm', 'Mutale Banda (Bookkeeper)', $1, TRUE)
       RETURNING id`,
      [demoPassHash]
    );
    const bookkeeperId = Number(uBookkeeper.rows[0].id);

    const uAccountant = await tx.query<{ id: number }>(
      `INSERT INTO users (username, email, display_name, password_hash, is_active)
       VALUES ('accountant', 'audit@primepress.zm', 'Kabwe Phiri (CPA)', $1, TRUE)
       RETURNING id`,
      [demoPassHash]
    );
    const accountantId = Number(uAccountant.rows[0].id);

    const uProd = await tx.query<{ id: number }>(
      `INSERT INTO users (username, email, display_name, password_hash, is_active)
       VALUES ('production', 'press@primepress.zm', 'Thandiwe Lungu (Press Lead)', $1, TRUE)
       RETURNING id`,
      [demoPassHash]
    );
    const prodId = Number(uProd.rows[0].id);

    // Company A: Prime Educational Press Ltd (testing/demo company)
    const compA = await createCompanyInTx(tx, {
      name: 'Prime Educational Press Ltd',
      legalName: 'Prime Educational Press Limited',
      ein: 'TPIN-1004829104',
      ownerUserId: adminId,
      ownerUsername: 'admin',
      makeDefault: true,
      accountClassification: 'test_demo',
    });

    // Grant Company A memberships across roles
    const grantsA: Array<[number, CompanyRole]> = [
      [bookkeeperId, 'Bookkeeper'],
      [accountantId, 'Accountant'],
      [prodId, 'ProductionManager'],
    ];
    for (const [uid, role] of grantsA) {
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active, invited_by)
         VALUES ($1, $2, $3, TRUE, TRUE, $4)`,
        [compA.companyId, uid, role, adminId]
      );
    }

    // Company B: Copperbelt Printers & Stationery (Isolated second testing/demo company)
    const compB = await createCompanyInTx(tx, {
      name: 'Copperbelt Printers & Stationery',
      legalName: 'Copperbelt Printers & Stationery Ltd',
      ein: 'TPIN-2009914451',
      ownerUserId: adminId,
      ownerUsername: 'admin',
      makeDefault: false,
      accountClassification: 'test_demo',
    });

    // Default Malawi statutory configuration (editable per effective date).
    await seedDefaultMalawiConfig(tx, compA.companyId);
    await seedDefaultMalawiConfig(tx, compB.companyId);

    // Seed isolated data in Company A (legacy demo school intentionally keeps unverified NULL district/zone)
    await tx.query(`SET LOCAL app.allow_legacy_school_import = 'on'`);
    const custA = await tx.query<{ id: number }>(
      `INSERT INTO customers (company_id, customer_code, customer_type, name, company_name, email, balance)
       VALUES ($1, 'CUST-000001', 'school', 'Lusaka Boys Secondary', 'Lusaka Boys Secondary School', 'bursar@lbs.edu.zm', 5400.0000)
       RETURNING id`,
      [compA.companyId]
    );
    await tx.query(`SET LOCAL app.allow_legacy_school_import = 'off'`);
    const custAId = Number(custA.rows[0].id);

    const invARes = await tx.query<{ id: number }>(
      `INSERT INTO invoices (
         company_id, invoice_number, customer_id, invoice_date, due_date, status,
         subtotal, tax_rate, tax_amount, total, total_cost, amount_paid, balance_due
       ) VALUES (
         $1, 'INV-PEP-1001', $2, '2026-11-01', '2026-12-01', 'sent',
         5400.0000, 0.000000, 0.0000, 5400.0000, 2150.0000, 0.0000, 5400.0000
       ) RETURNING id`,
      [compA.companyId, custAId]
    );

    const estA = await tx.query<{ id: number }>(
      `INSERT INTO estimates (
         company_id, estimate_number, customer_id, estimate_date, expiry_date,
         status, subtotal, tax_rate, tax_amount, total, total_cost, notes
       ) VALUES (
         $1, 'EST-PEP-301', $2, '2026-11-10', '2026-12-10',
         'pending', 3600.0000, 0.000000, 0.0000, 3600.0000, 1420.0000,
         'Grade 12 Mock Examination Batch'
       ) RETURNING id`,
      [compA.companyId, custAId]
    );
    await tx.query(
      `INSERT INTO estimate_lines (company_id, estimate_id, line_order, description, quantity, unit_cost, rate, amount)
       VALUES ($1, $2, 1, 'Printed Exam Booklets (120 learners)', 120.000000, 11.833333, 30.0000, 3600.0000)`,
      [compA.companyId, Number(estA.rows[0].id)]
    );

    const seededQuote = await tx.query<{ id: number }>(
      `INSERT INTO quotes (
         company_id, quote_number, customer_id, title, status, current_version,
         total, tax_rate, valid_until, notes, total_cost
       ) VALUES (
         $1, 'EST-PEP-301', $2, 'Quotation EST-PEP-301', 'draft', 1,
         3600.0000, 0.000000, '2026-12-10', 'Grade 12 Mock Examination Batch', 1420.0000
       )
       RETURNING id`,
      [compA.companyId, custAId]
    );
    await tx.query(
      `INSERT INTO quote_versions (
         company_id, quote_id, version_no, lines, subtotal, tax_rate, tax_amount, total, notes
       ) VALUES (
         $1, $2, 1, $3::jsonb, 3600.0000, 0.000000, 0.0000, 3600.0000, 'Grade 12 Mock Examination Batch'
       )`,
      [
        compA.companyId,
        Number(seededQuote.rows[0].id),
        JSON.stringify([
          {
            description: 'Printed Exam Booklets (120 learners)',
            quantity: '120',
            rate: '30',
            unitCost: '11.8333',
            amount: '3600',
            taxable: true,
          },
        ]),
      ]
    );

    await tx.query(
      `INSERT INTO inventory_items (
         company_id, sku, name, item_type, description, purchase_unit_cost, unit_cost, avg_cost, sales_price, on_hand, reorder_point,
         purchase_unit, usage_unit, conversion_factor, costing_method, asset_account_id, cogs_account_id, income_account_id
       ) VALUES
         ($1, 'RM-A4-80G', 'A4 80gsm White Bond Paper', 'raw_material', 'Internal press paper ream', 145.000000, 0.290000, 0.290000, 0.0000, 60000.000000, 12500.000000, 'Ream', 'Sheet', 500.000000, 'weighted_average', $2, $3, $4),
         ($1, 'RM-TONER-K', 'Kyocera TK-1124 Toner Cartridge', 'raw_material', 'Black toner cartridge for press', 320.000000, 0.032000, 0.032000, 0.0000, 400000.000000, 80000.000000, 'Cartridge', 'Impression', 10000.000000, 'weighted_average', $2, $3, $4),
         ($1, 'PP-EXBOOK-A4', 'Custom School Exercise Book', 'printed_product', 'Non-stocked BOM printed item', 0.000000, 6.400000, 6.400000, 14.0000, 0.000000, 0.000000, 'Book', 'Book', 1.000000, 'bom_rollup', $2, $3, $4),
         ($1, 'ST-PEN-BOX', 'Blue Ballpoint Pen Box (12s)', 'stationery', 'Stocked retail stationery', 18.000000, 18.000000, 18.000000, 32.0000, 48.000000, 10.000000, 'Box', 'Box', 1.000000, 'weighted_average', $2, $3, $4),
         ($1, 'PS-DUPLEX-EXAM', 'Duplex Exam Printing Service', 'printing_service', 'Automated duplex press service', 0.000000, 0.390000, 0.390000, 1.2500, 0.000000, 0.000000, 'Page', 'Page', 1.000000, 'standard_cost', $2, $3, $4)`,
      [compA.companyId, compA.accountsByCode['1200'], compA.accountsByCode['5000'], compA.accountsByCode['4000']]
    );

    const paperItemRes = await tx.query<{ id: number }>(
      `SELECT id FROM inventory_items WHERE company_id = $1 AND sku = 'RM-A4-80G'`,
      [compA.companyId]
    );
    const tonerItemRes = await tx.query<{ id: number }>(
      `SELECT id FROM inventory_items WHERE company_id = $1 AND sku = 'RM-TONER-K'`,
      [compA.companyId]
    );
    const seedPaperItemId = paperItemRes.rows[0] ? Number(paperItemRes.rows[0].id) : 0;
    const seedTonerItemId = tonerItemRes.rows[0] ? Number(tonerItemRes.rows[0].id) : 0;

    await tx.query(
      `INSERT INTO employees (
         company_id, first_name, last_name, job_title, department, email,
         ssn_last4_masked, hire_date, pay_type, pay_rate, pay_frequency
       ) VALUES (
         $1, 'Bwalya', 'Tembo', 'Senior Offset Press Operator', 'Press Floor', 'bwalya@primepress.zm',
         '***-**-4812', '2024-03-01', 'salary', 12500.0000, 'monthly'
       )`,
      [compA.companyId]
    );

    // Post reconciled Double-Entry Journal foundation entries for Company A
    const adminActor = { userId: adminId, username: 'admin', role: 'Administrator' as const };
    const accountantActor = { userId: accountantId, username: 'accountant', role: 'Accountant' as const };
    const acA = compA.accountsByCode;

    // Opening inventory breakdown from seeded stocked items above:
    //   RM-A4-80G:  60,000 sheets × 0.290000     = 17,400.0000
    //   RM-TONER-K: 400,000 impressions × 0.032  = 12,800.0000
    //   ST-PEN-BOX: 48 boxes × 18.000000         =    864.0000
    //   Total opening GL 1200 Inventory Asset    = 31,064.0000
    // (Prior seed omitted RM-TONER-K = 12,800.0000 from OB-2026.)
    await postOpeningBalances(tx, compA.companyId, adminActor, {
      txnDate: '2026-01-01',
      description: 'FY 2026 Opening Balances — Prime Educational Press Ltd',
      reference: 'OB-2026',
      autoBalanceAccountId: acA['3900'],
      idempotencyKey: 'seed-ob-comp-a',
      lines: [
        { accountId: acA['1010'], amount: '85000.0000' },
        { accountId: acA['1200'], amount: '31064.0000' },
        { accountId: acA['1500'], amount: '140000.0000' },
        { accountId: acA['1590'], amount: '-24000.0000' },
        { accountId: acA['2500'], amount: '45000.0000' },
        { accountId: acA['3000'], amount: '187064.0000' },
      ],
    });

    await postJournalEntry(tx, compA.companyId, adminActor, {
      txnDate: '2026-11-01',
      description: 'Invoice INV-PEP-1001 — Lusaka Boys Secondary School',
      reference: 'INV-PEP-1001',
      sourceType: 'invoice',
      sourceId: Number(invARes.rows[0].id),
      idempotencyKey: 'seed-inv-pep-1001',
      lines: [
        { accountId: acA['1100'], debit: '5400.0000', credit: '0.0000', description: 'Accounts Receivable — INV-PEP-1001' },
        { accountId: acA['4000'], debit: '0.0000', credit: '5400.0000', description: 'Exam & exercise book printing revenue' },
        { accountId: acA['5000'], debit: '2150.0000', credit: '0.0000', description: 'Production paper & toner COGS' },
        { accountId: acA['1200'], debit: '0.0000', credit: '2150.0000', description: 'Raw materials issued from inventory' },
      ],
    });

    const utilJe = await postJournalEntry(tx, compA.companyId, adminActor, {
      txnDate: '2026-11-05',
      description: 'Press Floor Electricity & Utilities — ZESCO',
      reference: 'CHK-4410',
      sourceType: 'check',
      idempotencyKey: 'seed-util-comp-a',
      lines: [
        { accountId: acA['6200'], debit: '1850.0000', credit: '0.0000', description: 'Three-phase press floor power' },
        { accountId: acA['1010'], debit: '0.0000', credit: '1850.0000', description: 'Paid via Operating Checking' },
      ],
    });

    // Seed a prepaid printing contract + examination batch for Company A so the
    // Printing Contracts and Examination modules load and round-trip through the
    // backend instead of relying only on bundled demo state.
    //
    // The seed exercises the full lifecycle — draft, wallet-funded, accepted,
    // approved, activated — because activation is only reachable that way (D-1).
    if (seedPaperItemId && seedTonerItemId) {
      // The wallet service requires a credit-normal wallet liability account
      // (default code 2310). Ensure it exists before any wallet movement.
      await tx.query(
        `INSERT INTO accounts (company_id, code, name, account_type, detail_type, normal_balance, is_active)
         SELECT $1, '2310', 'Customer Wallet Funds', 'OtherCurrentLiability',
                'other_current_liability', 'credit', TRUE
          WHERE NOT EXISTS (
            SELECT 1 FROM accounts WHERE company_id = $1 AND code = '2310'
          )`,
        [compA.companyId]
      );

      const draft = await createPrintingContract(tx, compA.companyId, adminActor, {
        schoolCustomerId: custAId,
        title: 'Grade 12 Mock & Final Examination Retainer',
        academicYear: '2026',
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        totalPrepaidAmount: '3000.0000',
        totalAssessments: 3,
        depositBankAccountId: acA['1010'],
        notes: 'Annual school examination printing retainer (3 assessments)',
        assessments: [
          { assessmentNumber: 1, label: 'Term 1 Mock', scheduledDate: '2026-03-15', agreedAmount: '1000.0000', rawPaperItemId: seedPaperItemId, rawTonerItemId: seedTonerItemId, estimatedSheets: '5000.000000', estimatedImpressions: '10000.000000', paperCost: '450.0000', tonerCost: '120.0000' },
          { assessmentNumber: 2, label: 'Mid-Year Mock', scheduledDate: '2026-07-15', agreedAmount: '1000.0000', rawPaperItemId: seedPaperItemId, rawTonerItemId: seedTonerItemId, estimatedSheets: '5000.000000', estimatedImpressions: '10000.000000', paperCost: '450.0000', tonerCost: '120.0000' },
          { assessmentNumber: 3, label: 'Final Examination', scheduledDate: '2026-11-15', agreedAmount: '1000.0000', rawPaperItemId: seedPaperItemId, rawTonerItemId: seedTonerItemId, estimatedSheets: '5000.000000', estimatedImpressions: '10000.000000', paperCost: '450.0000', tonerCost: '120.0000' },
        ],
      });

      // 1. Cash into Customer Advances (Dr Bank / Cr 2320 Customer Advances Liability).
      const seedAdvance = await createCustomerAdvanceReceipt(tx, compA.companyId, adminActor, {
        customerId: custAId,
        sourceType: 'printing_contract',
        sourceId: draft.contractId,
        paymentDate: '2026-01-05',
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'SEED-ADV-CONTRACT-1',
        depositToAccountId: acA['1010'],
        amount: '3000.0000',
        memo: 'Retainer deposit — Grade 12 Mock & Final Examination Retainer',
        idempotencyKey: 'seed-advance-receipt-contract-a',
      });

      // 2. Allocate the customer advance to the contract (Dr 2320 / Cr 2300; contract remains a draft).
      await fundContractFromWallet(tx, compA.companyId, adminActor, draft.contractId, {
        advanceId: seedAdvance.advance.id,
        amount: '3000.0000',
        idempotencyKey: 'seed-contract-fund-a',
        notes: 'Seed retainer funding from customer advance',
      });

      // 3. Record customer acceptance.
      await recordContractAcceptance(tx, compA.companyId, adminActor, draft.contractId, {
        method: 'drawn',
        signerName: 'Seeded School Administrator',
        documentVersion: 'v1',
        outcome: 'accepted',
      });

      // 4. Create and approve the activation request. Administrators do not raise
      //    internal approvals (maker-checker + customer-approval rule), so the
      //    request is raised by the Bookkeeper and approved by the Accountant.
      const seedRequester = { userId: bookkeeperId, username: 'bookkeeper', role: 'Bookkeeper' as const };
      const seedDecider = { userId: accountantId, username: 'accountant', role: 'Accountant' as const };
      const activationRequest = await requestContractActivation(tx, compA.companyId, seedRequester, draft.contractId, {
        reason: 'Seed contract activation',
        amount: '3000.0000',
      });

      await tx.query(
        `UPDATE approval_requests
            SET status = 'approved', decided_by = $3, decided_at = NOW(),
                decision_note = 'Approved during seed'
          WHERE company_id = $1 AND id = $2 AND status = 'pending'`,
        [compA.companyId, activationRequest.requestId, seedDecider.userId]
      );

      // 5. Activate — now reachable because funding, acceptance and approval exist.
      await activatePrintingContract(tx, compA.companyId, adminActor, draft.contractId);

      await createExamBatch(tx, compA.companyId, adminActor, {
        schoolCustomerId: custAId,
        assessmentName: 'Grade 12 Mock Examination',
        className: 'Grade 12',
        learnersCount: 120,
        pricePerLearner: '30.0000',
        contractId: draft.contractId,
        assessmentNumber: 1,
        papers: [
          { subjectName: 'Mathematics', pages: 8, copies: 120, rawPaperItemId: seedPaperItemId, rawTonerItemId: seedTonerItemId, printSide: 'Duplex', bindingType: 'Stapled', sheetsUsed: '480.000000', impressionsUsed: '960.000000', paperCost: '43.2000', tonerCost: '9.6000', productionDate: '2026-03-10', notes: 'Seed batch' },
          { subjectName: 'English', pages: 6, copies: 120, rawPaperItemId: seedPaperItemId, rawTonerItemId: seedTonerItemId, printSide: 'Duplex', bindingType: 'Stapled', sheetsUsed: '360.000000', impressionsUsed: '720.000000', paperCost: '32.4000', tonerCost: '7.2000', productionDate: '2026-03-10', notes: 'Seed batch' },
        ],
      });
    }

    // Mirror seeded check & vendor/template commercial defaults in Company A
    const bank1010Res = await tx.query<{ id: number }>(
      `SELECT id FROM bank_accounts WHERE company_id = $1 AND gl_account_id = $2 LIMIT 1`,
      [compA.companyId, acA['1010']]
    );
    const bank1010Id = bank1010Res.rows[0] ? Number(bank1010Res.rows[0].id) : null;
    await tx.query(
      `INSERT INTO bank_transactions (
         company_id, account_id, bank_account_id, txn_date, payee, txn_type,
         ref_number, memo, amount, is_cleared, status, offset_account_id, journal_txn_id, category
       ) VALUES (
         $1, $2, $3, '2026-11-05', 'ZESCO Commercial Power', 'Check',
         'CHK-4410', 'Three-phase press floor power', -1850.0000, FALSE, 'posted', $4, $5, 'Rent & Utilities Expense'
       )`,
      [compA.companyId, acA['1010'], bank1010Id, acA['6200'], utilJe.transaction.id]
    );

    await tx.query(
      `INSERT INTO vendors (
         company_id, name, company_name, email, phone, address, ein_or_ssn,
         is_1099_eligible, default_expense_account_id, terms_label, balance
       ) VALUES (
         $1, 'Zambia Paper Mills Ltd', 'Zambia Paper Mills Limited', 'orders@zambiapaper.zm',
         '+260 211 550120', 'Plot 44 Industrial Rd, Lusaka', 'TPIN-3008812241',
         FALSE, $2, 'Net 30', 0.0000
       )`,
      [compA.companyId, acA['1200']]
    );

    await tx.query(
      `INSERT INTO email_templates (company_id, kind, subject, body, is_default)
       VALUES
         ($1, 'invoice', 'Invoice {{invoiceNumber}} from Prime Educational Press', 'Dear {{customerName}},\n\nPlease find attached invoice {{invoiceNumber}} totaling {{total}} due on {{dueDate}}.', TRUE),
         ($1, 'statement', 'Account Statement for {{customerName}}', 'Dear {{customerName}},\n\nAttached is your current statement of account showing open balance {{balance}}.', TRUE)`,
      [compA.companyId]
    );

    await tx.query(
      `INSERT INTO invoice_reminder_rules (company_id, days_from_due, enabled, subject, body)
       VALUES ($1, 7, TRUE, 'Overdue Invoice Reminder: {{invoiceNumber}}', 'This is a friendly reminder that invoice {{invoiceNumber}} is 7 days past due.')`,
      [compA.companyId]
    );

    await tx.query(
      `INSERT INTO tax_category_mappings (company_id, account_id, tax_line)
       VALUES
         ($1, $2, 'ZRA VAT Output Tax (Standard 16%)'),
         ($1, $3, 'Gross Printing & Stationery Sales')`,
      [compA.companyId, acA['2200'], acA['4000']]
    );

    await postJournalEntry(tx, compA.companyId, accountantActor, {
      txnDate: '2026-11-10',
      description: 'Monthly Offset Press Depreciation Adjustment',
      reference: 'ADJ-2026-11',
      sourceType: 'depreciation',
      isAdjusting: true,
      idempotencyKey: 'seed-depr-comp-a',
      lines: [
        { accountId: acA['6300'], debit: '1200.0000', credit: '0.0000', description: 'Monthly press equipment depreciation' },
        { accountId: acA['1590'], debit: '0.0000', credit: '1200.0000', description: 'Accumulated depreciation — presses' },
      ],
    });

    // Seed isolated data in Company B (strictly invisible to Company A sessions!)
    const custB = await tx.query<{ id: number }>(
      `INSERT INTO customers (company_id, customer_code, customer_type, name, company_name, email, balance)
       VALUES ($1, 'CUST-000002', 'corporate', 'Ndola Mining Supplies', 'Ndola Mining Supplies Ltd', 'ap@ndolamining.zm', 9800.0000)
       RETURNING id`,
      [compB.companyId]
    );
    const invBRes = await tx.query<{ id: number }>(
      `INSERT INTO invoices (
         company_id, invoice_number, customer_id, invoice_date, due_date, status,
         subtotal, tax_rate, tax_amount, total, total_cost, amount_paid, balance_due
       ) VALUES (
         $1, 'INV-CB-9001', $2, '2026-11-02', '2026-12-02', 'sent',
         9800.0000, 0.000000, 0.0000, 9800.0000, 4100.0000, 0.0000, 9800.0000
       ) RETURNING id`,
      [compB.companyId, Number(custB.rows[0].id)]
    );
    await tx.query(
      `INSERT INTO inventory_items (
         company_id, sku, name, item_type, description, unit_cost, avg_cost, sales_price, on_hand, reorder_point,
         purchase_unit, usage_unit, conversion_factor, asset_account_id, cogs_account_id, income_account_id
       ) VALUES (
         $1, 'CB-NCR-A4', 'Carbonless NCR Receipt Pads', 'printed_product', 'Company B exclusive book', 22.000000, 22.000000, 45.0000, 0.000000, 0.000000,
         'Pad', 'Pad', 1.000000, $2, $3, $4
       )`,
      [compB.companyId, compB.accountsByCode['1200'], compB.accountsByCode['5000'], compB.accountsByCode['4000']]
    );

    const acB = compB.accountsByCode;
    await postOpeningBalances(tx, compB.companyId, adminActor, {
      txnDate: '2026-01-01',
      description: 'FY 2026 Opening Balances — Copperbelt Printers',
      reference: 'OB-CB-2026',
      autoBalanceAccountId: acB['3900'],
      idempotencyKey: 'seed-ob-comp-b',
      lines: [
        { accountId: acB['1010'], amount: '42000.0000' },
        { accountId: acB['3000'], amount: '42000.0000' },
      ],
    });
    await postJournalEntry(tx, compB.companyId, adminActor, {
      txnDate: '2026-11-02',
      description: 'Invoice INV-CB-9001 — Ndola Mining Supplies',
      reference: 'INV-CB-9001',
      sourceType: 'invoice',
      sourceId: Number(invBRes.rows[0].id),
      idempotencyKey: 'seed-inv-cb-9001',
      lines: [
        { accountId: acB['1100'], debit: '9800.0000', credit: '0.0000' },
        { accountId: acB['4000'], debit: '0.0000', credit: '9800.0000' },
      ],
    });
  });
}

async function probeRuntimeRoles(instance: PGlite): Promise<boolean> {
  try {
    await instance.transaction(async tx => {
      await tx.exec(`SET LOCAL ROLE pms_app_role;`);
      await tx.query(
        `SELECT 'pms_app_role'::regrole, 'pms_definer_role'::regrole, 'pms_issuer_role'::regrole`
      );
    });
    return true;
  } catch {
    return false;
  }
}

async function ensureRuntimeRolesAndCatalogHealth(
  instance: PGlite,
  options: { hadStalePid: boolean; migrationsApplied: number }
): Promise<void> {
  const probeOk = await probeRuntimeRoles(instance);
  const needsRepair = !probeOk || options.hadStalePid;

  if (needsRepair) {
    console.warn(
      `[db] Repairing PGlite catalog/role indexes (${
        !probeOk ? 'runtime role probe failed' : 'unclean shutdown detected'
      })...`
    );
    // Rebuilding pg_authid indexes repairs desynchronized global role B-tree
    // indexes (e.g. pg_authid_rolname_index) left by unclean container snapshots.
    await instance.exec(`REINDEX TABLE pg_catalog.pg_authid;`);
    await instance.exec(`REINDEX SCHEMA pg_catalog;`);
    await instance.exec(`REINDEX SCHEMA public;`);

    const existingRolesRes = await instance.query<{ rolname: string }>(
      `SELECT rolname FROM pg_roles WHERE rolname IN ('pms_app_role', 'pms_definer_role', 'pms_issuer_role')`
    );
    const existingRoles = new Set(existingRolesRes.rows.map(r => r.rolname));
    const missingAppRole = !existingRoles.has('pms_app_role');
    const missingDefinerRole = !existingRoles.has('pms_definer_role');

    if (missingAppRole) {
      await instance.exec(`CREATE ROLE pms_app_role NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;`);
    }
    if (missingDefinerRole) {
      await instance.exec(`CREATE ROLE pms_definer_role NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;`);
    }
    if (!existingRoles.has('pms_issuer_role')) {
      await instance.exec(`CREATE ROLE pms_issuer_role NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;`);
    }

    if (missingAppRole || missingDefinerRole) {
      await instance.exec(`
        GRANT USAGE ON SCHEMA public TO pms_app_role;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pms_app_role;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO pms_app_role;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO pms_app_role;
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pms_app_role;
        GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO pms_app_role;
        GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO pms_app_role;
        REVOKE UPDATE ON customers FROM pms_app_role;
        GRANT UPDATE (
          name, company_name, customer_type, email, phone, billing_address, shipping_address,
          terms_label, credit_limit, is_tax_exempt, notes, is_active, customer_status, currency_code,
          tax_registration_number, tax_jurisdiction, exemption_certificate_number,
          exemption_certificate_expiry_date, withholding_tax_classification, balance,
          opening_balance_invoice_id, updated_at
        ) ON customers TO pms_app_role;
      `);
      await instance.exec(`
        DO $$ BEGIN
          BEGIN
            EXECUTE 'REVOKE ALL ON FUNCTION issue_capability(BIGINT,BIGINT,VARCHAR,BIGINT,TIMESTAMPTZ) FROM PUBLIC';
            EXECUTE 'REVOKE ALL ON FUNCTION issue_capability(BIGINT,BIGINT,VARCHAR,BIGINT,TIMESTAMPTZ) FROM pms_app_role';
            EXECUTE 'GRANT EXECUTE ON FUNCTION issue_capability(BIGINT,BIGINT,VARCHAR,BIGINT,TIMESTAMPTZ) TO pms_issuer_role';
          EXCEPTION WHEN OTHERS THEN NULL;
          END;
          BEGIN
            EXECUTE 'ALTER TABLE priv_capabilities OWNER TO pms_definer_role';
            EXECUTE 'ALTER FUNCTION issue_capability(BIGINT,BIGINT,VARCHAR,BIGINT,TIMESTAMPTZ) OWNER TO pms_definer_role';
            EXECUTE 'ALTER FUNCTION classify_customer(TEXT,VARCHAR,BIGINT,TEXT,BIGINT,VARCHAR) OWNER TO pms_definer_role';
            EXECUTE 'ALTER FUNCTION reassign_department(TEXT,BIGINT) OWNER TO pms_definer_role';
          EXCEPTION WHEN OTHERS THEN NULL;
          END;
          BEGIN
            EXECUTE 'ALTER FUNCTION classify_customer_server(BIGINT, BIGINT, TEXT, BIGINT, VARCHAR) OWNER TO pms_definer_role';
            EXECUTE 'REVOKE ALL ON FUNCTION classify_customer_server(BIGINT, BIGINT, TEXT, BIGINT, VARCHAR) FROM PUBLIC';
            EXECUTE 'GRANT EXECUTE ON FUNCTION classify_customer_server(BIGINT, BIGINT, TEXT, BIGINT, VARCHAR) TO pms_app_role';
            EXECUTE 'GRANT USAGE ON SCHEMA public TO pms_definer_role';
            EXECUTE 'GRANT SELECT, UPDATE ON customers TO pms_definer_role';
            EXECUTE 'GRANT SELECT ON company_memberships TO pms_definer_role';
          EXCEPTION WHEN OTHERS THEN NULL;
          END;
        END $$;
      `);
    }

    // Fail fast if runtime role lookup is still broken after repair.
    await instance.transaction(async tx => {
      await tx.exec(`SET LOCAL ROLE pms_app_role;`);
    });
  }

  if (needsRepair || options.migrationsApplied > 0) {
    await instance.exec(`CHECKPOINT;`);
  }
}

export async function createServerDatabase(
  config: ServerConfig,
  options: { inMemory?: boolean; seedDemo?: boolean } = {}
): Promise<ServerDatabase> {
  if (!options.inMemory && config.databaseUrl) {
    const isTestMode = config.nodeEnv === 'test' || process.env.NODE_ENV === 'test';
    if (isTestMode) {
      let host = '';
      try {
        host = new URL(config.databaseUrl).hostname.toLowerCase();
      } catch {
        host = '';
      }
      const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
      if (
        !isLocal &&
        (process.env.PMS_PG_TEST !== '1' || process.env.PMS_ALLOW_HOSTED_PG_TEST !== '1')
      ) {
        throw new Error(
          `Refusing unintended non-local PostgreSQL connection during test run (host=${host || 'invalid'}). ` +
            `Use local PGlite (databaseUrl='') or explicitly set PMS_PG_TEST=1 PMS_ALLOW_HOSTED_PG_TEST=1.`
        );
      }
    }
    const { createPostgresServerDatabase } = await import('./dbPostgres.ts');
    return createPostgresServerDatabase(config, {
      connectionString: config.databaseUrl,
      maxPoolSize: config.databasePoolMax,
      runMigrations: process.env.SKIP_DB_MIGRATIONS !== '1',
      seedDemo: options.seedDemo !== false && !config.isProduction,
    });
  }

  let pg: PGlite;
  let instanceLock: AcquiredInstanceLock | null = null;
  if (options.inMemory) {
    pg = new PGlite();
  } else {
    const resolvedDbDir = path.resolve(config.dbDataDir);
    const resolvedAttDir = path.resolve(config.attachmentsDir);

    if (process.env.PMS_REQUIRE_EXISTING_DB === '1') {
      const layout = verifyExistingDatabaseLayout(resolvedDbDir);
      if (!layout.ok) {
        throw new Error(
          `Required existing database directory is missing or uninitialized at "${resolvedDbDir}" (missing: ${layout.missing.join(', ')}; PMS_REQUIRE_EXISTING_DB=1). Refuse to create an empty replacement database.`
        );
      }
    }

    // Verify persistent database & attachment directories are accessible and writable before opening PGlite.
    try {
      fs.mkdirSync(resolvedDbDir, { recursive: true, mode: 0o700 });
      fs.accessSync(resolvedDbDir, fs.constants.R_OK | fs.constants.W_OK);
    } catch (err: any) {
      throw new Error(
        `Database directory "${resolvedDbDir}" is unavailable or not writable: ${err?.message || err}`
      );
    }
    try {
      fs.mkdirSync(resolvedAttDir, { recursive: true, mode: 0o700 });
      fs.accessSync(resolvedAttDir, fs.constants.R_OK | fs.constants.W_OK);
    } catch (err: any) {
      throw new Error(
        `Attachments directory "${resolvedAttDir}" is unavailable or not writable: ${err?.message || err}`
      );
    }

    // Acquire process-safe exclusive ownership lock BEFORE touching postmaster.pid or PGlite.
    instanceLock = acquireDatabaseInstanceLock(resolvedDbDir);

    const openAndMigrateDiskDb = async () => {
      let hadStalePid = false;
      if (fs.existsSync(path.join(resolvedDbDir, 'PG_VERSION'))) {
        const requiredRuntimeDirs = [
          'pg_commit_ts',
          'pg_dynshmem',
          'pg_logical/mappings',
          'pg_logical/snapshots',
          'pg_multixact/members',
          'pg_multixact/offsets',
          'pg_notify',
          'pg_replslot',
          'pg_serial',
          'pg_snapshots',
          'pg_stat',
          'pg_stat_tmp',
          'pg_subtrans',
          'pg_tblspc',
          'pg_twophase',
          'pg_wal/archive_status',
          'pg_wal/summaries',
          'pg_xact',
        ];
        for (const rel of requiredRuntimeDirs) {
          fs.mkdirSync(path.join(resolvedDbDir, rel), { recursive: true });
        }
        const stalePid = path.join(resolvedDbDir, 'postmaster.pid');
        if (fs.existsSync(stalePid)) {
          hadStalePid = true;
          fs.rmSync(stalePid, { force: true });
        }
      }
      const instance = new PGlite(resolvedDbDir);
      try {
        await instance.waitReady;
        const migResult = await migrateUp(instance);
        await ensureRuntimeRolesAndCatalogHealth(instance, {
          hadStalePid,
          migrationsApplied: migResult.applied.length,
        });
        return instance;
      } catch (err) {
        await instance.close().catch(() => undefined);
        throw err;
      }
    };

    try {
      pg = await openAndMigrateDiskDb();
    } catch (err: any) {
      if (config.isProduction) {
        instanceLock?.release();
        instanceLock = null;
        throw err;
      }
      console.warn(
        `[db] Dev PGlite directory at ${resolvedDbDir} failed to initialize (${err?.message || err}); resetting dev database cleanly.`
      );
      try {
        // Preserve the active instance lock file while clearing corrupt dev PGlite data.
        for (const entry of fs.readdirSync(resolvedDbDir)) {
          if (entry === '.pms-instance.lock' || entry === '.auth-session-secret') continue;
          fs.rmSync(path.join(resolvedDbDir, entry), { recursive: true, force: true });
        }
        pg = await openAndMigrateDiskDb();
      } catch (retryErr) {
        instanceLock?.release();
        instanceLock = null;
        throw retryErr;
      }
    }
  }

  if (options.inMemory) {
    await migrateUp(pg);
  }

  // PGlite exposes one connection. Overlapping `transaction()` calls can
  // interleave their statements and observe the same pre-commit row values,
  // which would let two FIFO issues over-consume a lot. Serialise transactions
  // through a promise queue so every transaction sees the previous commit.
  // (The PostgreSQL test driver keeps database-level locking.)
  let txQueue: Promise<unknown> = Promise.resolve();
  function serialized<T>(run: () => Promise<T>): Promise<T> {
    const next = txQueue.then(run, run);
    txQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  // Reader/writer barrier coordinating attachment filesystem mutations with
  // exclusive backup snapshots. Lock order invariant: barrier -> serialized (no deadlock).
  let activeAttachmentOps = 0;
  let exclusiveWaiting = 0;
  let exclusiveActive = false;
  const barrierWaiters: Array<() => void> = [];
  const wakeBarrierWaiters = () => {
    while (barrierWaiters.length > 0) {
      const next = barrierWaiters.shift()!;
      next();
    }
  };
  const acquireSharedAttachmentSlot = async () => {
    while (exclusiveActive || exclusiveWaiting > 0) {
      await new Promise<void>(resolve => barrierWaiters.push(resolve));
    }
    activeAttachmentOps += 1;
  };
  const releaseSharedAttachmentSlot = () => {
    activeAttachmentOps = Math.max(0, activeAttachmentOps - 1);
    if (activeAttachmentOps === 0) wakeBarrierWaiters();
  };
  const acquireExclusiveBarrier = async () => {
    exclusiveWaiting += 1;
    try {
      while (exclusiveActive || activeAttachmentOps > 0) {
        await new Promise<void>(resolve => barrierWaiters.push(resolve));
      }
      exclusiveActive = true;
    } finally {
      exclusiveWaiting = Math.max(0, exclusiveWaiting - 1);
    }
  };
  const releaseExclusiveBarrier = () => {
    exclusiveActive = false;
    wakeBarrierWaiters();
  };

  const db: ServerDatabase = {
    pg: pg as unknown as DatabaseDriver,
    config,
    async withSystemDb<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
      return serialized(() =>
        pg.transaction(async tx => {
          await tx.exec(`SET LOCAL app.bypass_rls = 'on';`);
          return fn(tx);
        })
      );
    },
    async withCompanyDb<T>(companyId: number, fn: (tx: Transaction) => Promise<T>, userId?: number): Promise<T> {
      if (!Number.isInteger(companyId) || companyId <= 0) {
        throw new Error('Invalid companyId for scoped transaction');
      }
      return serialized(() =>
        pg.transaction(async tx => {
          await tx.exec(`SET LOCAL ROLE pms_app_role;`);
          await tx.exec(`SELECT set_config('app.bypass_rls', 'off', true);`);
          await tx.query(`SELECT set_config('app.current_company_id', $1, true)`, [String(companyId)]);
          if (userId && Number.isInteger(userId) && userId > 0) {
            await tx.query(`SELECT set_config('app.user_id', $1, true)`, [String(userId)]);
          }
          return fn(tx);
        })
      );
    },
    async createCompanyWithDefaults(params) {
      return serialized(() =>
        pg.transaction(async tx => {
          const res = await createCompanyInTx(tx, params);
          return { companyId: res.companyId, membershipId: res.membershipId, slug: res.slug };
        })
      );
    },
    async runWithAttachmentBarrier<T>(fn: () => Promise<T>): Promise<T> {
      await acquireSharedAttachmentSlot();
      try {
        return await fn();
      } finally {
        releaseSharedAttachmentSlot();
      }
    },
    async runExclusiveMaintenance<T>(fn: () => Promise<T>): Promise<T> {
      await acquireExclusiveBarrier();
      try {
        return await serialized(fn);
      } finally {
        releaseExclusiveBarrier();
      }
    },
    getLockStatus(): InstanceLockHealthStatus {
      if (instanceLock) return instanceLock.getStatus();
      return {
        active: false,
        lockPath: null,
        instanceId: null,
        pid: null,
        hostname: null,
        heartbeatHealthy: true,
        lastHeartbeatAt: null,
        lastHeartbeatError: null,
        consecutiveHeartbeatFailures: 0,
        ownershipLost: false,
      };
    },
    async close() {
      try {
        await serialized(async () => {
          await pg.exec(`CHECKPOINT;`).catch(() => undefined);
          await pg.close();
        });
      } finally {
        instanceLock?.release();
        instanceLock = null;
      }
    },
  };

  if (options.seedDemo !== false) {
    await seedDemoWorkspaceIfEmpty(db);
  }

  // Ensure attachments directory exists cleanly
  if (!options.inMemory) {
    fs.mkdirSync(path.resolve(config.attachmentsDir), { recursive: true });
  }

  return db;
}



