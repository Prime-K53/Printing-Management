import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { startTestServer, createCookieClient } from '../helpers/testServer.ts';
import { ActorContext, AccountingError, postJournalEntry } from '../../src/server/services/accountingEngine.ts';
import {
  allocateCustomerAdvance,
  createCustomerAdvanceReceipt,
  decideAdvanceRefund,
  disburseAdvanceRefund,
  getCustomerAdvancesReconciliation,
  requestAdvanceRefund,
  requestAdvanceTransfer,
  reverseCustomerAdvanceReceipt,
} from '../../src/server/services/customerAdvanceService.ts';
import { createInvoiceOrSalesReceipt } from '../../src/server/services/salesService.ts';
import { hashPassword } from '../../src/server/supabaseAuth.ts';

async function loginAs(baseUrl: string, identifier: string, password = 'PrintingAdmin#2026') {
  const client = createCookieClient(baseUrl);
  const res = await client.request('POST', '/api/auth/login', { body: { identifier, password } });
  assert.equal(res.status, 200, `Login failed for ${identifier}: ${res.status} ${res.text}`);
  const csrfRes = await client.request('GET', '/api/auth/csrf-token');
  return { client, csrfToken: String(csrfRes.json?.csrfToken || '') };
}

test('Sign-off 1: Migration 0156 safely reclassifies ONLY customer_advances from 2300 -> 2320 and preserves 2300 Unearned Contract Retainers', async () => {
  const db = new PGlite(); // Strictly isolated in-memory database
  try {
    const migDir = path.resolve(process.cwd(), 'db/migrations');
    const upFiles = fs
      .readdirSync(migDir)
      .filter(f => f.endsWith('.up.sql'))
      .sort();

    // Apply all migrations up through 0155 (before 0156)
    const pre0156 = upFiles.filter(f => f < '0156');
    for (const file of pre0156) {
      const sql = fs.readFileSync(path.join(migDir, file), 'utf8');
      await db.exec(sql);
    }

    // Seed company, user, accounts (including 2300 Unearned Contract Retainers, 2310 Wallet, 2050 Card — NO 2320 yet!)
    await db.exec(`SET app.bypass_rls = 'on';`);
    const compId = Number(
      (
        await db.query<{ id: number }>(
          `INSERT INTO companies (slug, name, legal_name, currency_symbol, base_currency, is_active)
           VALUES ('reclass-test', 'Prime Printing Reclass Test', 'Prime Printing Reclass Test Ltd', 'MK', 'MWK', TRUE)
           RETURNING id`
        )
      ).rows[0].id
    );
    const userId = Number(
      (
        await db.query<{ id: number }>(
          `INSERT INTO users (username, email, password_hash, display_name, is_active)
           VALUES ('reclass_admin', 'reclass@test.local', 'hash', 'Reclass Admin', TRUE)
           RETURNING id`
        )
      ).rows[0].id
    );
    await db.query(
      `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active)
       VALUES ($1, $2, 'Administrator', TRUE, TRUE)`,
      [compId, userId]
    );

    const insertAcct = async (
      code: string,
      name: string,
      type: string,
      detail: string,
      normal: 'debit' | 'credit',
      bankKind: string | null = null
    ) =>
      Number(
        (
          await db.query<{ id: number }>(
            `INSERT INTO accounts (company_id, code, name, account_type, detail_type, bank_kind, normal_balance, is_system, is_active, balance)
             VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, TRUE, 0.0000)
             RETURNING id`,
            [compId, code, name, type, detail, bankKind, normal]
          )
        ).rows[0].id
      );

    const bankId = await insertAcct('1010', 'Operating Checking', 'Bank', 'bank', 'debit', 'bank');
    const arId = await insertAcct('1100', 'Accounts Receivable', 'AccountsReceivable', 'accounts_receivable', 'debit');
    const incId = await insertAcct('4000', 'Printing & Sales Revenue', 'Income', 'income', 'credit');
    await insertAcct('2050', 'Corporate Press Card', 'CreditCard', 'credit_card', 'credit', 'credit_card');
    const acct2300Id = await insertAcct('2300', 'Unearned Contract Retainers', 'OtherCurrentLiability', 'other_current_liability', 'credit');
    await insertAcct('2310', 'Customer Wallet Funds', 'OtherCurrentLiability', 'other_current_liability', 'credit');

    const custId = Number(
      (
        await db.query<{ id: number }>(
          `INSERT INTO customers (company_id, name, company_name, account_role, is_active)
           VALUES ($1, 'Legacy School', 'Legacy School', 'standalone', TRUE)
           RETURNING id`,
          [compId]
        )
      ).rows[0].id
    );
    const today = new Date().toISOString().slice(0, 10);

    // 1. Existing prepaid printing contract retainer on 2300 (K750,000) — MUST remain untouched on 2300!
    await db.transaction(async tx => {
      const retJeId = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO journal_transactions (company_id, entry_number, txn_date, description, source_type, status, is_posted, created_by, posted_by, posted_at)
             VALUES ($1, 'JE-RET-2300', $2::DATE, 'Prepaid Printing Contract Retainer', 'printing_contract', 'posted', TRUE, $3, $3, NOW())
             RETURNING id`,
            [compId, today, userId]
          )
        ).rows[0].id
      );
      await tx.query(
        `INSERT INTO journal_lines (company_id, transaction_id, line_order, account_id, debit, credit, party_type, party_id)
         VALUES ($1, $2, 1, $3, 750000.0000, 0.0000, 'customer', $5),
                ($1, $2, 2, $4, 0.0000, 750000.0000, 'customer', $5)`,
        [compId, retJeId, bankId, acct2300Id, custId]
      );
    });

    // 2. Two historical customer_advances wrongly posted to 2300 before migration 0156 (K400,000 & K150,000)
    const createLegacyAdv = async (num: string, ref: string, amount: string) =>
      db.transaction(async tx => {
        const advId = Number(
          (
            await tx.query<{ id: number }>(
              `INSERT INTO customer_advances (
                 company_id, advance_number, customer_id, department_customer_id,
                 source_type, payment_date, payment_method, reference_number,
                 deposit_to_account_id, liability_account_id, amount, status, created_by_user_id
               ) VALUES ($1, $2, $3, $3, 'unallocated', $4::DATE, 'Bank Transfer', $5, $6, $7, $8::NUMERIC(19,4), 'posted', $9)
               RETURNING id`,
              [compId, num, custId, today, ref, bankId, acct2300Id, amount, userId]
            )
          ).rows[0].id
        );
        const jeId = Number(
          (
            await tx.query<{ id: number }>(
              `INSERT INTO journal_transactions (company_id, entry_number, txn_date, description, source_type, source_id, status, is_posted, created_by, posted_by, posted_at)
               VALUES ($1, $2, $3::DATE, 'Legacy Customer Advance', 'customer_advance', $4, 'posted', TRUE, $5, $5, NOW())
               RETURNING id`,
              [compId, `JE-${num}`, today, advId, userId]
            )
          ).rows[0].id
        );
        await tx.query(
          `INSERT INTO journal_lines (company_id, transaction_id, line_order, account_id, debit, credit, party_type, party_id)
           VALUES ($1, $2, 1, $3, $5::NUMERIC(19,4), 0.0000, 'customer', $6),
                  ($1, $2, 2, $4, 0.0000, $5::NUMERIC(19,4), 'customer', $6)`,
          [compId, jeId, bankId, acct2300Id, amount, custId]
        );
        await tx.query(`UPDATE customer_advances SET journal_txn_id = $2 WHERE id = $1`, [advId, jeId]);
        return { advId, jeId };
      });

    const legacy1 = await createLegacyAdv('ADV-LEG-0001', 'LEG-REF-400K', '400000.0000');
    const legacy2 = await createLegacyAdv('ADV-LEG-0002', 'LEG-REF-150K', '150000.0000');

    // Rollback guard MUST refuse 0155.down.sql when financial rows exist
    const down0155 = fs.readFileSync(path.join(migDir, '0155_customer_advances.down.sql'), 'utf8');
    await assert.rejects(() => db.exec(down0155), /ROLLBACK_BLOCKED_FINANCIAL_DATA_EXISTS/);

    // Now apply forward migration 0156!
    const up0156 = fs.readFileSync(
      path.join(migDir, '0156_customer_advances_account_2320_and_branch_scope.up.sql'),
      'utf8'
    );
    await db.exec(`BEGIN;\n${up0156}\nCOMMIT;`);

    // Check 2300 was NOT renamed or altered
    const a2300 = (await db.query<{ name: string; normal_balance: string; account_type: string }>(
      `SELECT name, normal_balance, account_type FROM accounts WHERE company_id = $1 AND code = '2300'`,
      [compId]
    )).rows[0];
    assert.equal(a2300.name, 'Unearned Contract Retainers');
    assert.equal(a2300.account_type, 'OtherCurrentLiability');
    assert.equal(a2300.normal_balance, 'credit');

    // Check 2320 was provisioned as OtherCurrentLiability credit-normal
    const a2320 = (await db.query<{ id: number; name: string; normal_balance: string; account_type: string }>(
      `SELECT id, name, normal_balance, account_type FROM accounts WHERE company_id = $1 AND code = '2320'`,
      [compId]
    )).rows[0];
    assert.equal(a2320.name, 'Customer Advances Liability');
    assert.equal(a2320.account_type, 'OtherCurrentLiability');
    assert.equal(a2320.normal_balance, 'credit');

    // Verify exact GL balances: 2300 == 750,000.0000 (retainer untouched!), 2320 == 550,000.0000 (reclassified advances!)
    const balOf = async (code: string) =>
      (
        await db.query<{ bal: string }>(
          `SELECT COALESCE(SUM(jl.credit - jl.debit), 0)::NUMERIC(19,4)::text AS bal
             FROM journal_lines jl
             JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
            WHERE jl.company_id = $1 AND a.code = $2`,
          [compId, code]
        )
      ).rows[0].bal;

    assert.equal(await balOf('2300'), '750000.0000', 'Only customer advances reclassified; 2300 retainer untouched');
    assert.equal(await balOf('2320'), '550000.0000', 'Both historical customer advances moved to 2320');

    // Original liability_account_id & journal_txn_id remain intact on customer_advances
    const legRow1 = (
      await db.query<any>(`SELECT liability_account_id, journal_txn_id, reclassified_to_account_id, reclassification_journal_txn_id FROM customer_advances WHERE id = $1`, [legacy1.advId])
    ).rows[0];
    assert.equal(Number(legRow1.liability_account_id), acct2300Id, 'Original receipt liability_account_id preserved');
    assert.equal(Number(legRow1.journal_txn_id), legacy1.jeId, 'Original receipt journal_txn_id preserved');
    assert.equal(Number(legRow1.reclassified_to_account_id), Number(a2320.id));
    assert.ok(legRow1.reclassification_journal_txn_id);

    // Now apply remaining migrations (0157..latest, including 0162 audit events) before invoking current services
    const post0156 = upFiles.filter(f => f > '0156' && !f.startsWith('0156_'));
    for (const file of post0156) {
      const sql = fs.readFileSync(path.join(migDir, file), 'utf8');
      await db.exec(sql);
    }

    // Run real service operations on the reclassified advances inside transactions!
    const actor: ActorContext = { userId, username: 'reclass_admin', role: 'Administrator' };

    // 1. Reverse legacy2 (K150,000) -> MUST reverse BOTH original 2300 journal AND 2300->2320 reclassification journal!
    await db.transaction(tx => reverseCustomerAdvanceReceipt(tx, compId, actor, legacy2.advId, 'Entered in error'));
    assert.equal(await balOf('2300'), '750000.0000', '2300 stays at exact K750k retainer balance after reversing reclassified advance');
    assert.equal(await balOf('2320'), '400000.0000', '2320 drops cleanly to K400k after reversing reclassified advance');

    // 2. Allocate K100,000 from legacy1 onto an invoice -> MUST debit 2320 (NOT 2300)!
    const inv = await db.transaction(tx =>
      createInvoiceOrSalesReceipt(tx, compId, actor, {
        customerId: custId,
        invoiceDate: today,
        lines: [{ description: 'Test job', quantity: 1, rate: '100000.00', incomeAccountId: incId, taxable: false }],
      })
    );
    const allocOut = await db.transaction(tx =>
      allocateCustomerAdvance(tx, compId, actor, {
        advanceId: legacy1.advId,
        allocations: [{ invoiceId: Number(inv.invoice.id), amount: '100000.00' }],
      })
    );
    assert.equal(allocOut.remainingAdvanceBalance, 300000);
    assert.equal(await balOf('2300'), '750000.0000');
    assert.equal(await balOf('2320'), '300000.0000');

    // 3. Request, approve (second user), and disburse K50,000 refund from legacy1 -> MUST debit 2320 (NOT 2300)!
    const user2Id = Number(
      (
        await db.query<{ id: number }>(
          `INSERT INTO users (username, email, password_hash, display_name, is_active)
           VALUES ('reclass_approver', 'approver@test.local', 'hash', 'Reclass Approver', TRUE)
           RETURNING id`
        )
      ).rows[0].id
    );
    const approver: ActorContext = { userId: user2Id, username: 'reclass_approver', role: 'Accountant' };
    const rfd = await db.transaction(tx =>
      requestAdvanceRefund(tx, compId, actor, {
        advanceId: legacy1.advId,
        amount: '50000.00',
        reason: 'Refund from reclassified advance',
      })
    );
    await db.transaction(tx => decideAdvanceRefund(tx, compId, approver, rfd.id, 'approve', 'OK'));
    await db.transaction(tx =>
      disburseAdvanceRefund(tx, compId, approver, rfd.id, {
        payoutAccountId: bankId,
        paymentMethod: 'Bank Transfer',
        disbursementDate: today,
        referenceNumber: 'RECLASS-RFD-001',
      })
    );
    assert.equal(await balOf('2300'), '750000.0000');
    assert.equal(await balOf('2320'), '250000.0000');

    // Reconcile! Zero variance & zero unreclassified legacy balance!
    const recon = await db.transaction(tx => getCustomerAdvancesReconciliation(tx, compId, approver));
    assert.equal(recon.liabilityAccount.code, '2320');
    assert.equal(recon.generalLedger.unreclassifiedLegacyBalance4, '0.0000');
    assert.equal(recon.generalLedger.customerAdvanceModuleBalance4, '250000.0000');
    assert.equal(recon.subledger.netSubledgerLiability4, '250000.0000');
    assert.equal(recon.variance4, '0.0000');
    assert.equal(recon.isReconciled, true);

    // Ensure 0156 rollback guard ALSO refuses destructive rollback!
    const down0156 = fs.readFileSync(
      path.join(migDir, '0156_customer_advances_account_2320_and_branch_scope.down.sql'),
      'utf8'
    );
    await assert.rejects(() => db.exec(down0156), /ROLLBACK_BLOCKED_FINANCIAL_DATA_EXISTS/);

    // Avoid unused warning on arId/postJournalEntry
    assert.ok(arId > 0 && typeof postJournalEntry === 'function');
  } finally {
    await db.close();
  }
});

test('Sign-off 2: Clean rollback of 0156 and 0155 succeeds on an empty database with zero financial rows', async () => {
  const db = new PGlite();
  try {
    const migDir = path.resolve(process.cwd(), 'db/migrations');
    const upFiles = fs.readdirSync(migDir).filter(f => f.endsWith('.up.sql')).sort();
    for (const file of upFiles) {
      await db.exec(fs.readFileSync(path.join(migDir, file), 'utf8'));
    }

    // Roll back migrations from latest down through 0155 in strict reverse order
    // (0162 creates trg_cust_adv_audit_immutable referencing trg_append_only_guard from 0155).
    const downFiles = fs
      .readdirSync(migDir)
      .filter(f => f.endsWith('.down.sql') && f >= '0155')
      .sort()
      .reverse();
    for (const file of downFiles) {
      await db.exec(fs.readFileSync(path.join(migDir, file), 'utf8'));
    }

    const tbl = await db.query(`SELECT to_regclass('public.customer_advances') AS t`);
    assert.equal((tbl.rows[0] as any).t, null, 'Empty DB rolled back cleanly');
  } finally {
    await db.close();
  }
});

test('Sign-off 3: 6-persona HTTP API branch & role isolation + concurrent refund & duplicate disbursement guards', async () => {
  const srv = await startTestServer({ seedDemo: true });
  try {
    const db = srv.db;
    const today = new Date().toISOString().slice(0, 10);

    const boot = await db.withSystemDb(async (tx: any) => {
      const users = (
        await tx.query(
          `SELECT u.id, u.username, m.company_id, m.id AS membership_id, m.role
             FROM users u
             JOIN company_memberships m ON m.user_id = u.id
            WHERE u.is_active = TRUE`
        )
      ).rows;
      return users;
    });
    const adminRow = boot.find((u: any) => u.username === 'admin');
    const accountantRow = boot.find((u: any) => u.username === 'accountant');
    const bookkeeperRow = boot.find((u: any) => u.username === 'bookkeeper');
    const companyId = Number(adminRow.company_id);

    const adminActor: ActorContext = { userId: Number(adminRow.id), username: 'admin', role: 'Administrator' };
    const bookkeeperActor: ActorContext = { userId: Number(bookkeeperRow.id), username: 'bookkeeper', role: 'Bookkeeper' };
    const accountantActor: ActorContext = { userId: Number(accountantRow.id), username: 'accountant', role: 'Accountant' };

    // Provision Branch A, Branch B, extra users (Branch B operator & View-Only user), and fixtures
    const fx = await db.withCompanyDb(companyId, async tx => {
      const bankId = Number(
        (
          await tx.query<{ id: number }>(
            `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Bank' AND is_active = TRUE ORDER BY id ASC LIMIT 1`,
            [companyId]
          )
        ).rows[0].id
      );
      const incId = Number(
        (
          await tx.query<{ id: number }>(
            `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Income' AND is_active = TRUE ORDER BY id ASC LIMIT 1`,
            [companyId]
          )
        ).rows[0].id
      );
      const custId = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customers (company_id, name, company_name, account_role, is_active)
             VALUES ($1, 'Multi-Branch School', 'Multi-Branch School', 'standalone', TRUE)
             RETURNING id`,
            [companyId]
          )
        ).rows[0].id
      );
      const branchA = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customer_branches (company_id, customer_id, branch_name, branch_code)
             VALUES ($1, $2, 'Lilongwe Branch A', 'BRA') RETURNING id`,
            [companyId, custId]
          )
        ).rows[0].id
      );
      const branchB = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO customer_branches (company_id, customer_id, branch_name, branch_code)
             VALUES ($1, $2, 'Blantyre Branch B', 'BRB') RETURNING id`,
            [companyId, custId]
          )
        ).rows[0].id
      );
      const quoteA = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO quotes (company_id, quote_number, customer_id, branch_id, title, status, total)
             VALUES ($1, 'QT-BRA-1', $2, $3, 'Branch A Quote', 'accepted', 300000.0000) RETURNING id`,
            [companyId, custId, branchA]
          )
        ).rows[0].id
      );
      const quoteB = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO quotes (company_id, quote_number, customer_id, branch_id, title, status, total)
             VALUES ($1, 'QT-BRB-1', $2, $3, 'Branch B Quote', 'accepted', 300000.0000) RETURNING id`,
            [companyId, custId, branchB]
          )
        ).rows[0].id
      );
      const quoteB2 = Number(
        (
          await tx.query<{ id: number }>(
            `INSERT INTO quotes (company_id, quote_number, customer_id, branch_id, title, status, total)
             VALUES ($1, 'QT-BRB-2', $2, $3, 'Branch B Dest Quote', 'accepted', 300000.0000) RETURNING id`,
            [companyId, custId, branchB]
          )
        ).rows[0].id
      );
      return { bankId, incId, custId, branchA, branchB, quoteA, quoteB, quoteB2 };
    });

    // Scope Accountant to Branch A only; create Branch B Accountant & Read-Only Viewer
    const pwHash = await hashPassword('PrintingAdmin#2026');
    await db.withSystemDb(async (tx: any) => {
      await tx.query(
        `UPDATE company_memberships SET allowed_branch_ids = $1::bigint[] WHERE id = $2`,
        [[fx.branchA], Number(accountantRow.membership_id)]
      );
      const branchBUserId = Number(
        (
          await tx.query(
            `INSERT INTO users (username, email, password_hash, display_name, is_active, must_change_password)
             VALUES ('branchb_acc', 'branchb@test.local', $1, 'Branch B Accountant', TRUE, FALSE)
             RETURNING id`,
            [pwHash]
          )
        ).rows[0].id
      );
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active, allowed_branch_ids)
         VALUES ($1, $2, 'Accountant', TRUE, TRUE, $3::bigint[])`,
        [companyId, branchBUserId, [fx.branchB]]
      );
      const viewerId = Number(
        (
          await tx.query(
            `INSERT INTO users (username, email, password_hash, display_name, is_active, must_change_password)
             VALUES ('adv_viewer', 'viewer@test.local', $1, 'Read-Only Viewer', TRUE, FALSE)
             RETURNING id`,
            [pwHash]
          )
        ).rows[0].id
      );
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active, allowed_branch_ids)
         VALUES ($1, $2, 'Read-Only', TRUE, TRUE, NULL)`,
        [companyId, viewerId]
      );
    });

    // Seed Branch A, Branch B, and unassigned (Head Office) advances + invoices
    const advA = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.custId,
        receivingBranchId: fx.branchA,
        sourceType: 'quote',
        sourceId: fx.quoteA,
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'ISO-BRA-1',
        depositToAccountId: fx.bankId,
        amount: '100000.00',
      })
    );
    const advB = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.custId,
        receivingBranchId: fx.branchB,
        sourceType: 'quote',
        sourceId: fx.quoteB,
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'ISO-BRB-1',
        depositToAccountId: fx.bankId,
        amount: '120000.00',
      })
    );
    const advHO = await db.withCompanyDb(companyId, tx =>
      createCustomerAdvanceReceipt(tx, companyId, adminActor, {
        customerId: fx.custId,
        receivingBranchId: null,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'ISO-HO-1',
        depositToAccountId: fx.bankId,
        amount: '80000.00',
      })
    );
    const invB = await db.withCompanyDb(companyId, tx =>
      createInvoiceOrSalesReceipt(tx, companyId, adminActor, {
        customerId: fx.custId,
        branchId: fx.branchB,
        invoiceDate: today,
        lines: [{ description: 'Branch B Invoice', quantity: 1, rate: '50000.00', incomeAccountId: fx.incId, taxable: false }],
      })
    );
    // Cross-branch transfer MUST be rejected even for Head Office Admin (enforced since migration 0157)
    await assert.rejects(
      () =>
        db.withCompanyDb(companyId, tx =>
          requestAdvanceTransfer(tx, companyId, adminActor, {
            advanceId: advB.advance.id,
            sourceDocType: 'quote',
            sourceDocId: fx.quoteB,
            destDocType: 'quote',
            destDocId: fx.quoteA,
            amount: '10000.00',
            reason: 'Cross-branch HO transfer should be blocked',
          })
        ),
      (err: any) => err instanceof AccountingError && err.code === 'BRANCH_OWNERSHIP_MISMATCH'
    );
    const xferB = await db.withCompanyDb(companyId, tx =>
      requestAdvanceTransfer(tx, companyId, adminActor, {
        advanceId: advB.advance.id,
        sourceDocType: 'quote',
        sourceDocId: fx.quoteB,
        destDocType: 'quote',
        destDocId: fx.quoteB2, // same customer & same branch
        amount: '10000.00',
        reason: 'Valid same-branch transfer test',
      })
    );
    const rfdB = await db.withCompanyDb(companyId, tx =>
      requestAdvanceRefund(tx, companyId, adminActor, {
        advanceId: advB.advance.id,
        amount: '15000.00',
        reason: 'Branch B refund test',
      })
    );

    // ── Log in all 6 personas ──
    const hoSession = await loginAs(srv.baseUrl, 'admin');
    const brASession = await loginAs(srv.baseUrl, 'accountant'); // scoped to [branchA]
    const brBSession = await loginAs(srv.baseUrl, 'branchb_acc'); // scoped to [branchB]
    const noPermSession = await loginAs(srv.baseUrl, 'production'); // ProductionManager
    const viewerSession = await loginAs(srv.baseUrl, 'adv_viewer'); // Read-Only
    const opsSession = await loginAs(srv.baseUrl, 'bookkeeper'); // Bookkeeper (no approve/disburse/reconcile)

    // 1. Head Office sees all 3 test advances (plus demo-seeded contract advance) & reconciliation
    const hoList = await hoSession.client.request('GET', '/api/customer-advances');
    assert.equal(hoList.status, 200);
    const hoCustAdvances = hoList.json.advances.filter((a: any) => a.customerId === fx.custId);
    assert.equal(hoCustAdvances.length, 3);
    assert.ok(hoList.json.advances.length >= 4, 'Includes demo-seeded SEED-ADV-CONTRACT-1');
    assert.deepEqual(
      hoCustAdvances.map((a: any) => a.id).sort((x: number, y: number) => x - y),
      [advA.advance.id, advB.advance.id, advHO.advance.id].sort((x, y) => x - y)
    );
    const hoRecon = await hoSession.client.request('GET', '/api/customer-advances/reconciliation');
    assert.equal(hoRecon.status, 200);
    assert.equal(hoRecon.json.isReconciled, true);

    // 2. Branch A user strictly isolated to Branch A across every endpoint!
    const aList = await brASession.client.request('GET', '/api/customer-advances');
    assert.equal(aList.status, 200);
    assert.deepEqual(aList.json.advances.map((a: any) => a.id), [advA.advance.id]);

    assert.equal((await brASession.client.request('GET', `/api/customer-advances?branchId=${fx.branchB}`)).status, 403);
    assert.equal((await brASession.client.request('GET', `/api/customer-advances/${advB.advance.id}`)).status, 403);
    assert.equal((await brASession.client.request('GET', `/api/customer-advances/${advHO.advance.id}`)).status, 403);
    assert.equal((await brASession.client.request('GET', `/api/customer-advances/suggestions/${invB.invoice.id}`)).status, 403);
    assert.equal((await brASession.client.request('GET', '/api/customer-advances/reconciliation')).status, 403);

    // Branch A options exclude Branch B & Branch B docs
    const aOpts = await brASession.client.request('GET', '/api/customer-advances/options');
    assert.equal(aOpts.status, 200);
    assert.deepEqual(aOpts.json.branches.map((b: any) => b.id), [fx.branchA]);
    assert.ok(aOpts.json.eligibleQuotes.every((q: any) => q.branchId === fx.branchA));
    assert.ok(aOpts.json.openInvoices.every((i: any) => i.branchId === fx.branchA));

    // Branch A cannot create receipt for Branch B OR unassigned (null branch)
    const aCreateB = await brASession.client.request('POST', '/api/customer-advances', {
      headers: { 'x-csrf-token': brASession.csrfToken },
      body: {
        customerId: fx.custId,
        receivingBranchId: fx.branchB,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'BRA-FORGED-BRB',
        depositToAccountId: fx.bankId,
        amount: '5000.00',
      },
    });
    assert.equal(aCreateB.status, 403);
    const aCreateNull = await brASession.client.request('POST', '/api/customer-advances', {
      headers: { 'x-csrf-token': brASession.csrfToken },
      body: {
        customerId: fx.custId,
        receivingBranchId: null,
        sourceType: 'unallocated',
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'BRA-FORGED-NULL',
        depositToAccountId: fx.bankId,
        amount: '5000.00',
      },
    });
    assert.equal(aCreateNull.status, 403);

    // Branch A cannot reverse/allocate/transfer/refund/approve Branch B records
    assert.equal(
      (
        await brASession.client.request('POST', `/api/customer-advances/${advB.advance.id}/reverse`, {
          headers: { 'x-csrf-token': brASession.csrfToken },
          body: { reason: 'cross-branch tamper' },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await brASession.client.request('POST', `/api/customer-advances/${advB.advance.id}/allocate`, {
          headers: { 'x-csrf-token': brASession.csrfToken },
          body: { allocations: [{ invoiceId: Number(invB.invoice.id), amount: '1000.00' }] },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await brASession.client.request('POST', `/api/customer-advances/transfers/${xferB.id}/approve`, {
          headers: { 'x-csrf-token': brASession.csrfToken },
          body: { note: 'cross-branch approve' },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await brASession.client.request('POST', `/api/customer-advances/refunds/${rfdB.id}/approve`, {
          headers: { 'x-csrf-token': brASession.csrfToken },
          body: { note: 'cross-branch approve' },
        })
      ).status,
      403
    );

    // Branch A list of transfers & refunds does not leak Branch B rows
    assert.equal((await brASession.client.request('GET', '/api/customer-advances/transfers')).json.transfers.length, 0);
    assert.equal((await brASession.client.request('GET', '/api/customer-advances/refunds')).json.refunds.length, 0);

    // 3. Branch B user sees ONLY Branch B
    const bList = await brBSession.client.request('GET', '/api/customer-advances');
    assert.equal(bList.status, 200);
    assert.deepEqual(bList.json.advances.map((a: any) => a.id), [advB.advance.id]);
    assert.equal((await brBSession.client.request('GET', `/api/customer-advances/${advA.advance.id}`)).status, 403);
    assert.equal((await brBSession.client.request('GET', `/api/customer-advances/${advHO.advance.id}`)).status, 403);

    // 4. No-permission user (ProductionManager) blocked on all endpoints
    assert.equal((await noPermSession.client.request('GET', '/api/customer-advances')).status, 403);
    assert.equal((await noPermSession.client.request('GET', '/api/customer-advances/overview')).status, 403);
    assert.equal((await noPermSession.client.request('GET', '/api/customer-advances/reconciliation')).status, 403);

    // 5. View-only user (Read-Only) can read list/detail/overview, blocked on all writes & reconcile
    assert.equal((await viewerSession.client.request('GET', '/api/customer-advances')).status, 200);
    assert.equal((await viewerSession.client.request('GET', `/api/customer-advances/${advA.advance.id}`)).status, 200);
    assert.equal((await viewerSession.client.request('GET', '/api/customer-advances/reconciliation')).status, 403);
    assert.equal(
      (
        await viewerSession.client.request('POST', '/api/customer-advances', {
          headers: { 'x-csrf-token': viewerSession.csrfToken },
          body: {
            customerId: fx.custId,
            sourceType: 'unallocated',
            paymentMethod: 'Cash',
            depositToAccountId: fx.bankId,
            amount: '1000.00',
          },
        })
      ).status,
      403
    );

    // 6. Operational-no-approval user (Bookkeeper) can view & request, blocked on approve/disburse/reconcile
    assert.equal((await opsSession.client.request('GET', '/api/customer-advances')).status, 200);
    assert.equal((await opsSession.client.request('GET', '/api/customer-advances/reconciliation')).status, 403);
    assert.equal(
      (
        await opsSession.client.request('POST', `/api/customer-advances/transfers/${xferB.id}/approve`, {
          headers: { 'x-csrf-token': opsSession.csrfToken },
          body: {},
        })
      ).status,
      403
    );
    assert.equal(
      (
        await opsSession.client.request('POST', `/api/customer-advances/refunds/${rfdB.id}/approve`, {
          headers: { 'x-csrf-token': opsSession.csrfToken },
          body: {},
        })
      ).status,
      403
    );
    assert.equal(
      (
        await opsSession.client.request('POST', `/api/customer-advances/refunds/${rfdB.id}/disburse`, {
          headers: { 'x-csrf-token': opsSession.csrfToken },
          body: { payoutAccountId: fx.bankId, paymentMethod: 'Bank Transfer' },
        })
      ).status,
      403
    );

    // ── Concurrent refund request & duplicate disbursement protection ──
    // Advance advA has K100,000 available. Two concurrent refund requests for K70,000 each -> only 1 succeeds!
    const concurrentReqs = await Promise.allSettled([
      db.withCompanyDb(companyId, tx =>
        requestAdvanceRefund(tx, companyId, bookkeeperActor, {
          advanceId: advA.advance.id,
          amount: '70000.00',
          reason: 'Concurrent refund A',
        })
      ),
      db.withCompanyDb(companyId, tx =>
        requestAdvanceRefund(tx, companyId, bookkeeperActor, {
          advanceId: advA.advance.id,
          amount: '70000.00',
          reason: 'Concurrent refund B',
        })
      ),
    ]);
    assert.equal(concurrentReqs.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(concurrentReqs.filter(r => r.status === 'rejected').length, 1);
    const winningRefund = (concurrentReqs.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<any>).value;

    // Approve the winning refund via independent Accountant (Branch A)
    await db.withCompanyDb(companyId, tx =>
      decideAdvanceRefund(tx, companyId, accountantActor, winningRefund.id, 'approve', 'OK')
    );

    // Two concurrent disbursements of the SAME approved refund -> strictly 1 succeeds, 0 duplicate GL/bank entries!
    const concurrentDisb = await Promise.allSettled([
      db.withCompanyDb(companyId, tx =>
        disburseAdvanceRefund(tx, companyId, accountantActor, winningRefund.id, {
          payoutAccountId: fx.bankId,
          paymentMethod: 'Bank Transfer',
          disbursementDate: today,
          referenceNumber: 'CONC-DISB-1',
        })
      ),
      db.withCompanyDb(companyId, tx =>
        disburseAdvanceRefund(tx, companyId, adminActor, winningRefund.id, {
          payoutAccountId: fx.bankId,
          paymentMethod: 'Bank Transfer',
          disbursementDate: today,
          referenceNumber: 'CONC-DISB-2',
        })
      ),
    ]);
    assert.equal(concurrentDisb.filter(r => r.status === 'fulfilled').length, 1, 'Exactly one concurrent disbursement succeeds');
    const disbErr = (concurrentDisb.find(r => r.status === 'rejected') as PromiseRejectedResult).reason;
    assert.ok(disbErr instanceof AccountingError && disbErr.code === 'REFUND_NOT_APPROVED');

    // Verify reconciliation remains perfectly balanced after concurrent tests
    const finalRecon = await db.withCompanyDb(companyId, tx =>
      getCustomerAdvancesReconciliation(tx, companyId, adminActor)
    );
    assert.equal(finalRecon.isReconciled, true);
    assert.equal(finalRecon.variance4, '0.0000');
    assert.equal(finalRecon.generalLedger.unreclassifiedLegacyBalance4, '0.0000');

    console.log('✓ All Customer Advances sign-off checks (2320 reclassification, rollback guards, 6-persona branch isolation, concurrent refund/disbursement) passed!');
  } finally {
    await srv.close();
  }
});
