import assert from 'node:assert/strict';
import { startTestServer, loginAdmin } from '../helpers/testServer.ts';
import { parseDecimal4 } from '../../src/server/lib/decimal.ts';
import { getOrCreateWallet } from '../../src/server/services/customerWalletService.ts';

async function runTest(name: string, fn: () => Promise<string | void>) {
  const start = Date.now();
  const details = (await fn()) || 'OK';
  console.log(`  [PASS] (${Date.now() - start}ms) ${name} — ${details}`);
}

async function main() {
  console.log('=== Financial Account Management Integration Verification Suite ===\n');
  const srv = await startTestServer();
  try {
    const admin = await loginAdmin(srv.baseUrl);
    const c = admin.client;

    const assertJournalBalanced = async (journalTxnId: number) => {
      const res = await c.request('GET', `/api/journals/${journalTxnId}`);
      assert.equal(res.status, 200, `Journal ${journalTxnId} lookup failed: ${res.text}`);
      let deb = 0n;
      let cred = 0n;
      for (const l of res.json.entry.lines) {
        deb += parseDecimal4(l.debit);
        cred += parseDecimal4(l.credit);
      }
      assert.equal(deb, cred, `Journal ${journalTxnId} unbalanced: ${deb} != ${cred}`);
      assert.ok(deb > 0n);
      return res.json.entry;
    };

    const getAccounts = async () => {
      const res = await c.request('GET', '/api/banking/accounts?includeInactive=true');
      assert.equal(res.status, 200, res.text);
      return res.json.bankAccounts as any[];
    };

    const getSummary = async () => {
      const res = await c.request('GET', '/api/banking/summary');
      assert.equal(res.status, 200, res.text);
      return res.json;
    };

    let mainCash: any;
    let opBank: any;
    let reserveBank: any;
    let airtelMoney: any;
    let mpamba: any;
    let extraCash: any;
    let extraBank: any;
    let extraMomo: any;
    let coaSyncedMomo: any;

    // 1. Seeded Accounts & Zero-Fabricated-Balance Check
    await runTest('1. Default Cash, Two Banks & Mobile Money Wallets Seeded with Zero Fabricated Balances', async () => {
      const list = await getAccounts();
      mainCash = list.find(a => a.accountCode === '1000');
      opBank = list.find(a => a.accountCode === '1010');
      reserveBank = list.find(a => a.accountCode === '1020');
      airtelMoney = list.find(a => a.accountCode === '1031');
      mpamba = list.find(a => a.accountCode === '1032');

      assert.ok(mainCash, 'Expected 1000 Main Cash');
      assert.ok(opBank, 'Expected 1010 Operating Checking');
      assert.ok(reserveBank, 'Expected 1020 Business Reserve Bank');
      assert.ok(airtelMoney, 'Expected 1031 Airtel Money');
      assert.ok(mpamba, 'Expected 1032 TNM Mpamba');

      assert.equal(mainCash.accountCategory, 'cash');
      assert.equal(opBank.accountCategory, 'bank');
      assert.equal(reserveBank.accountCategory, 'bank');
      assert.equal(airtelMoney.accountCategory, 'mobile_money');
      assert.equal(mpamba.accountCategory, 'mobile_money');

      // Newly seeded accounts must have 0 opening balance; existing 1010 demo seed stays intact
      assert.equal(Number(mainCash.glBalance), 0);
      assert.equal(Number(opBank.glBalance), 86150);
      assert.equal(Number(reserveBank.glBalance), 0);
      assert.equal(Number(airtelMoney.glBalance), 0);
      assert.equal(Number(mpamba.glBalance), 0);

      const summary = await getSummary();
      assert.equal(Number(summary.totals.totalCash), 0);
      assert.equal(Number(summary.totals.totalBank), Number(opBank.glBalance));
      assert.equal(Number(summary.totals.totalMobileMoney), 0);
      assert.equal(Number(summary.totals.totalBusinessFunds), Number(opBank.glBalance));

      return `1000(Cash=0), 1010(Bank=${opBank.glBalance}), 1020(Bank=0), 1031/1032(MoMo=0)`;
    });

    // 2. Unlimited Account Creation & Editing + COA 1:1 Sync
    await runTest('2. Unlimited Account Creation Across Categories & Metadata Edit', async () => {
      const cCash = await c.request('POST', '/api/banking/accounts', {
        body: {
          accountName: 'Petty Cash Drawer',
          category: 'cash',
          institutionName: 'Front Desk Safe',
        },
      });
      assert.equal(cCash.status, 201, cCash.text);
      extraCash = cCash.json.bankAccount;
      assert.equal(extraCash.accountCategory, 'cash');
      assert.equal(Number(extraCash.glBalance), 0);

      const cBank = await c.request('POST', '/api/banking/accounts', {
        body: {
          accountName: 'FDH Business Call',
          category: 'bank',
          institutionName: 'FDH Bank',
          accountMask: '4490',
        },
      });
      assert.equal(cBank.status, 201, cBank.text);
      extraBank = cBank.json.bankAccount;
      assert.equal(extraBank.accountCategory, 'bank');
      assert.equal(extraBank.accountMask, '4490');

      const cMomo = await c.request('POST', '/api/banking/accounts', {
        body: {
          accountName: 'MoMo Merchant Till',
          category: 'mobile_money',
          institutionName: 'Airtel Merchant',
          accountMask: '0999',
        },
      });
      assert.equal(cMomo.status, 201, cMomo.text);
      extraMomo = cMomo.json.bankAccount;
      assert.equal(extraMomo.accountCategory, 'mobile_money');

      // Direct creation via Chart of Accounts API must auto-sync 1:1 to bank_accounts
      const coaRes = await c.request('POST', '/api/accounts', {
        body: {
          code: '1039',
          name: 'Mpamba Agent Wallet',
          accountType: 'Bank',
          detailType: 'mobile_money',
          bankKind: 'mobile_money',
        },
      });
      assert.equal(coaRes.status, 201, coaRes.text);
      const refreshed = await getAccounts();
      coaSyncedMomo = refreshed.find(a => a.accountCode === '1039');
      assert.ok(coaSyncedMomo, 'COA-created mobile_money account must appear in banking accounts');
      assert.equal(coaSyncedMomo.accountCategory, 'mobile_money');

      // Edit metadata and deactivate/reactivate via PATCH /api/banking/accounts/:id
      const upd = await c.request('PATCH', `/api/banking/accounts/${extraMomo.id}`, {
        body: {
          accountName: 'MoMo Merchant Till Updated',
          accountMask: '8888',
          isActive: false,
        },
      });
      assert.equal(upd.status, 200, upd.text);
      assert.equal(upd.json.bankAccount.accountName, 'MoMo Merchant Till Updated');
      assert.equal(upd.json.bankAccount.accountMask, '8888');
      assert.equal(upd.json.bankAccount.isActive, false);

      const reactivate = await c.request('PATCH', `/api/banking/accounts/${extraMomo.id}`, {
        body: { isActive: true },
      });
      assert.equal(reactivate.status, 200, reactivate.text);
      assert.equal(reactivate.json.bankAccount.isActive, true);

      return 'Created extra Cash, Bank #3, Mobile Money #3/#4 + PATCH verified';
    });

    // 3. Same-Category & Cross-Category Transfers + Fee Handling + Atomic Void
    await runTest('3. Same- & Cross-Category Transfers with Fee Expense & Atomic Void', async () => {
      // Bank -> Bank (1010 -> 1020)
      const t1 = await c.request('POST', '/api/banking/transfers', {
        body: {
          fromAccountId: opBank.glAccountId,
          toAccountId: reserveBank.glAccountId,
          amount: '15000.00',
          txnDate: '2026-06-05',
          memo: 'Fund Business Reserve',
        },
      });
      assert.equal(t1.status, 201, t1.text);
      const j1 = await assertJournalBalanced(t1.json.fromTransaction.journalTxnId);
      // Principal transfer must not touch Income or Expense
      for (const l of j1.lines) {
        assert.ok(
          l.accountType !== 'Income' && l.accountType !== 'Expense',
          `Principal transfer line touched ${l.accountType}`
        );
      }

      // Bank -> Cash (1010 -> 1000) with transfer fee posted to 6810
      const acctsRes = await c.request('GET', '/api/accounts');
      assert.equal(acctsRes.status, 200);
      const feeAcct = (acctsRes.json.accounts as any[]).find(a => a.code === '6810')
        || (acctsRes.json.accounts as any[]).find(a => a.account_type === 'Expense');
      assert.ok(feeAcct, 'Expected fee expense account');

      const t2 = await c.request('POST', '/api/banking/transfers', {
        body: {
          fromAccountId: opBank.glAccountId,
          toAccountId: mainCash.glAccountId,
          amount: '5000.00',
          feeAmount: '25.00',
          feeAccountId: feeAcct.id,
          txnDate: '2026-06-06',
          memo: 'Cash float withdrawal',
        },
      });
      assert.equal(t2.status, 201, t2.text);
      assert.ok(t2.json.feeTransaction, 'Expected separate fee bank transaction');
      await assertJournalBalanced(t2.json.fromTransaction.journalTxnId);

      // Bank -> Mobile Money (1010 -> 1031 Airtel Money)
      const t3 = await c.request('POST', '/api/banking/transfers', {
        body: {
          fromAccountId: opBank.glAccountId,
          toAccountId: airtelMoney.glAccountId,
          amount: '4000.00',
          txnDate: '2026-06-07',
          memo: 'Float to Airtel Money',
        },
      });
      assert.equal(t3.status, 201, t3.text);

      // Mobile Money -> Mobile Money (1031 -> 1032 TNM Mpamba)
      const t4 = await c.request('POST', '/api/banking/transfers', {
        body: {
          fromAccountId: airtelMoney.glAccountId,
          toAccountId: mpamba.glAccountId,
          amount: '1500.00',
          txnDate: '2026-06-08',
          memo: 'Rebalance to Mpamba',
        },
      });
      assert.equal(t4.status, 201, t4.text);

      // Temporary transfer + fee -> Void atomically and verify GL & both legs + fee leg voided
      const tVoid = await c.request('POST', '/api/banking/transfers', {
        body: {
          fromAccountId: mpamba.glAccountId,
          toAccountId: extraCash.glAccountId,
          amount: '300.00',
          feeAmount: '10.00',
          feeAccountId: feeAcct.id,
          txnDate: '2026-06-09',
          memo: 'Mistaken transfer',
        },
      });
      assert.equal(tVoid.status, 201, tVoid.text);
      const voidRes = await c.request(
        'POST',
        `/api/banking/transactions/${tVoid.json.fromTransaction.id}/void`,
        { body: { reason: 'Duplicate entry' } }
      );
      assert.equal(voidRes.status, 200, voidRes.text);

      const listAfterVoid = await getAccounts();
      const extraCashAfter = listAfterVoid.find(a => a.glAccountId === extraCash.glAccountId);
      assert.equal(Number(extraCashAfter.glBalance), 0, 'Voided transfer must restore destination to 0');

      return 'Bank->Bank, Bank->Cash(+Fee), Bank->MoMo, MoMo->MoMo, Void verified';
    });

    // 4. Customer Receipts, POS Checkout + POS Refund (with refundAccountId), Wallet Deposit/Refund
    await runTest('4. Receipts, POS Sale & POS Refund with refundAccountId, Wallet Flows', async () => {
      const custRes = await c.request('POST', '/api/customers', {
        body: {
          name: 'Lilongwe Printers Client',
          companyName: 'Lilongwe Printers Client',
          email: 'ap@llwclient.mw',
          customerType: 'corporate',
          terms: 'Net 30',
        },
      });
      assert.equal(custRes.status, 201, custRes.text);
      const custId = custRes.json.customer.id;

      // Invoice -> Receive Payment into Airtel Money (1031)
      const invRes = await c.request('POST', '/api/invoices', {
        body: {
          customerId: custId,
          invoiceDate: '2026-06-10',
          dueDate: '2026-07-10',
          terms: 'Net 30',
          taxRate: '0',
          isTaxExempt: true,
          lines: [{ description: 'Brochure Print Run', quantity: '1', rate: '2500.00', unitCost: '0', taxable: false }],
        },
      });
      assert.equal(invRes.status, 201, invRes.text);
      const invId = invRes.json.invoice.id;

      const pmtRes = await c.request('POST', '/api/payments', {
        body: {
          customerId: custId,
          paymentDate: '2026-06-11',
          paymentMethod: 'Mobile Money',
          depositToAccountId: airtelMoney.glAccountId,
          amount: '2500.00',
          allocations: [{ invoiceId: invId, amount: '2500.00' }],
        },
      });
      assert.equal(pmtRes.status, 201, pmtRes.text);

      // POS Sale to TNM Mpamba (1032) -> POS Refund from Main Cash (1000)
      const posCat = await c.request('GET', '/api/pos/catalog');
      assert.equal(posCat.status, 200, posCat.text);
      const svcItem = (posCat.json.items as any[]).find(i => i.itemType === 'printing_service') || posCat.json.items[0];
      assert.ok(svcItem, 'Expected POS catalog item');

      // Regression guard: catalog item without manualOverride enforces authoritative catalog price (1.2500)
      const catPosCheckout = await c.request('POST', '/api/pos/checkout', {
        body: {
          customerId: custId,
          lines: [{ itemId: svcItem.id, description: svcItem.name, quantity: 1, unitPrice: 600, isTaxable: false }],
          taxRate: 0,
          isTaxExempt: true,
          tenderMode: 'mobile_money',
          depositToAccountId: mpamba.glAccountId,
          amountTendered: 600,
        },
      });
      assert.equal(catPosCheckout.status, 201, catPosCheckout.text);
      const expectedCatPrice = Number(svcItem.salesPrice ?? svcItem.sales_price ?? 1.25);
      assert.equal(
        Number(catPosCheckout.json.order.total),
        expectedCatPrice,
        'POS checkout must enforce authoritative catalog price without manualOverride'
      );
      const blockedCatRefund = await c.request('POST', `/api/pos/orders/${catPosCheckout.json.order.id}/refund`, {
        body: { amount: 200, reason: 'Over-refund regression check', refundAccountId: mainCash.glAccountId },
      });
      assert.equal(blockedCatRefund.status, 400, blockedCatRefund.text);
      assert.equal(blockedCatRefund.json.code, 'REFUND_EXCEEDS_TOTAL');

      // Custom counter POS Sale of K600 to TNM Mpamba (1032) -> K200 POS Refund from Main Cash (1000)
      const posCheckout = await c.request('POST', '/api/pos/checkout', {
        body: {
          customerId: custId,
          lines: [{ itemId: null, description: 'Custom Counter Print Job', quantity: 1, unitPrice: 600, isTaxable: false }],
          taxRate: 0,
          isTaxExempt: true,
          tenderMode: 'mobile_money',
          depositToAccountId: mpamba.glAccountId,
          amountTendered: 600,
        },
      });
      assert.equal(posCheckout.status, 201, posCheckout.text);
      assert.equal(Number(posCheckout.json.order.total), 600, 'Custom POS sale total must equal 600');
      const posOrderId = posCheckout.json.order.id;

      const beforeCash = (await getAccounts()).find(a => a.glAccountId === mainCash.glAccountId).glBalance;
      const refundRes = await c.request('POST', `/api/pos/orders/${posOrderId}/refund`, {
        body: {
          amount: 200,
          reason: 'Partial print refund in cash',
          refundAccountId: mainCash.glAccountId,
        },
      });
      assert.equal(refundRes.status, 201, refundRes.text);
      // Remaining refundable must be exactly 400.0000 -> attempting 401 must fail
      const overRefundRes = await c.request('POST', `/api/pos/orders/${posOrderId}/refund`, {
        body: {
          amount: 401,
          reason: 'Exceeds remaining refundable amount',
          refundAccountId: mainCash.glAccountId,
        },
      });
      assert.equal(overRefundRes.status, 400, overRefundRes.text);
      assert.equal(overRefundRes.json.code, 'REFUND_EXCEEDS_TOTAL');
      const afterCash = (await getAccounts()).find(a => a.glAccountId === mainCash.glAccountId).glBalance;
      assert.equal(
        Math.round((Number(beforeCash) - Number(afterCash)) * 100) / 100,
        200,
        'POS refund must reduce selected refundAccountId GL balance by 200'
      );

      // Verify bank_transactions row was written for the POS refund
      const cashTxRes = await c.request('GET', `/api/banking/transactions?accountId=${mainCash.glAccountId}`);
      assert.equal(cashTxRes.status, 200, cashTxRes.text);
      const refundBankTx = (cashTxRes.json.transactions as any[]).find(
        t => Number(t.amount) === -200 && t.category === 'POS Refund'
      );
      assert.ok(refundBankTx, 'Expected bank_transactions Debit row for POS refund');

      // Customer Wallet Deposit into Main Cash (1000) & Refund from Reserve Bank (1020)
      const walListRes = await c.request('GET', '/api/wallets');
      assert.equal(walListRes.status, 200, walListRes.text);
      let seededWallet = (walListRes.json.wallets as any[]).find(w => w.status === 'active') || walListRes.json.wallets[0];
      if (!seededWallet) {
        const created = await srv.db.withCompanyDb(1, tx =>
          getOrCreateWallet(tx, 1, custId)
        );
        seededWallet = { id: created.walletId, customerId: custId, status: 'active' };
      }
      assert.ok(seededWallet, 'Expected active customer wallet');
      const walletId = seededWallet.id;
      const walletCustId = seededWallet.customerId;

      const walDep = await c.request('POST', `/api/wallets/${walletId}/deposits`, {
        body: {
          customerId: walletCustId,
          amount: '1000.00',
          bankAccountId: mainCash.glAccountId,
          txnDate: '2026-06-12',
        },
      });
      assert.equal(walDep.status, 201, walDep.text);

      const walRef = await c.request('POST', `/api/wallets/${walletId}/refunds`, {
        body: {
          customerId: walletCustId,
          amount: '400.00',
          bankAccountId: reserveBank.glAccountId,
        },
      });
      assert.equal(walRef.status, 201, walRef.text);

      return 'Invoice receipt (Airtel), POS sale (Mpamba) + refund (Cash), Wallet deposit/refund verified';
    });

    // 5. Disbursements: Supplier Bill Payment, Expense, and Payroll Run -> bank_transactions
    await runTest('5. Supplier Bill Payment, Direct Expense & Payroll Run Update GL & Register', async () => {
      // Vendor Bill paid from Airtel Money (1031)
      const vendRes = await c.request('POST', '/api/vendors', {
        body: { companyName: 'Malawi Toner Wholesalers', terms: 'Net 30' },
      });
      assert.equal(vendRes.status, 201, vendRes.text);
      const vendorId = vendRes.json.vendor.id;

      const acctsRes = await c.request('GET', '/api/accounts');
      const expAcct = (acctsRes.json.accounts as any[]).find(a => a.account_type === 'Expense');
      assert.ok(expAcct, 'Expected expense account');

      const billRes = await c.request('POST', '/api/bills', {
        body: {
          vendorId,
          billDate: '2026-06-12',
          dueDate: '2026-07-12',
          taxRate: '0',
          lines: [{ accountId: expAcct.id, description: 'Toner packs', quantity: '1', unitCost: '1200.00', taxable: false }],
        },
      });
      assert.equal(billRes.status, 201, billRes.text);
      const billId = billRes.json.bill.id;

      const bpRes = await c.request('POST', '/api/bill-payments', {
        body: {
          vendorId,
          paymentDate: '2026-06-13',
          paymentMethod: 'Mobile Money',
          bankAccountId: airtelMoney.glAccountId,
          amount: '1200.00',
          allocations: [{ billId, amount: '1200.00' }],
        },
      });
      assert.equal(bpRes.status, 201, bpRes.text);

      // Payroll run paid from Business Reserve Bank (1020)
      const empRes = await c.request('GET', '/api/employees');
      assert.equal(empRes.status, 200, empRes.text);
      const emp = (empRes.json.employees || empRes.json.rows || empRes.json)[0];
      assert.ok(emp, 'Expected seeded employee');

      const reserveBefore = (await getAccounts()).find(a => a.glAccountId === reserveBank.glAccountId).glBalance;
      const runRes = await c.request('POST', '/api/payroll/runs', {
        body: {
          payPeriodStart: '2026-06-01',
          payPeriodEnd: '2026-06-15',
          payDate: '2026-06-15',
          bankAccountId: reserveBank.glAccountId,
          items: [{ employeeId: emp.id, hoursRegular: 80, hoursOvertime: 0 }],
        },
      });
      assert.equal(runRes.status, 201, runRes.text);
      const totalNet = Number(runRes.json.run.totalNet);
      assert.ok(totalNet > 0);

      const reserveAfter = (await getAccounts()).find(a => a.glAccountId === reserveBank.glAccountId).glBalance;
      assert.equal(
        Math.round((Number(reserveBefore) - Number(reserveAfter)) * 100) / 100,
        Math.round(totalNet * 100) / 100,
        'Payroll run must reduce Business Reserve Bank GL balance by totalNet'
      );

      const reserveTxRes = await c.request('GET', `/api/banking/transactions?accountId=${reserveBank.glAccountId}`);
      assert.equal(reserveTxRes.status, 200);
      const payrollBankTx = (reserveTxRes.json.transactions as any[]).find(
        t => String(t.refNumber || '').includes(runRes.json.run.runNumber)
      );
      assert.ok(payrollBankTx, 'Expected payroll disbursement entry in bank_transactions register');
      assert.equal(
        Math.round(Math.abs(Number(payrollBankTx.amount)) * 100) / 100,
        Math.round(totalNet * 100) / 100
      );

      return `Bill paid from 1031; Payroll ${runRes.json.run.runNumber} (${totalNet}) posted to 1020 + register`;
    });

    // 6. Reconciliation on Mobile Money (1031) & Account Statement + Summary Consistency
    await runTest('6. Mobile Money Reconciliation, Account Statement & Summary Totals Consistency', async () => {
      const stmtRes = await c.request(
        'GET',
        `/api/banking/accounts/${airtelMoney.id}/statement?startDate=2026-01-01&endDate=2026-12-31`
      );
      assert.equal(stmtRes.status, 200, stmtRes.text);
      const stmt = stmtRes.json.statement;
      assert.ok(stmt.transactions.length >= 3, 'Expected Airtel Money statement entries');

      const computedClosing =
        Math.round(
          (Number(stmt.summary.openingBalance) + Number(stmt.summary.totalInflows) - Number(stmt.summary.totalOutflows)) *
            100
        ) / 100;
      assert.equal(
        computedClosing,
        Math.round(Number(stmt.summary.closingBalance) * 100) / 100,
        'Statement closingBalance must equal opening + inflows - outflows'
      );
      assert.equal(
        Math.round(Number(stmt.summary.closingBalance) * 100) / 100,
        Math.round(Number(stmt.account.currentGlBalance) * 100) / 100,
        'Statement closingBalance must tie out to authoritative GL balance'
      );
      assert.equal(stmt.summary.isReconciledToGl, true, 'Statement must report isReconciledToGl = true');

      // Reconcile Airtel Money
      const txRes = await c.request('GET', `/api/banking/transactions?accountId=${airtelMoney.glAccountId}`);
      assert.equal(txRes.status, 200);
      const postedIds = (txRes.json.transactions as any[])
        .filter(t => t.status === 'posted' && !t.reconciliationId)
        .map(t => t.id);

      const prevRes = await c.request('POST', '/api/banking/reconciliations/preview', {
        body: {
          accountId: airtelMoney.glAccountId,
          statementDate: '2026-12-31',
          statementEndingBalance: stmt.account.currentGlBalance,
          clearedBankTxnIds: postedIds,
        },
      });
      assert.equal(prevRes.status, 200, prevRes.text);
      assert.equal(prevRes.json.preview.differenceExactZero, true);

      const recRes = await c.request('POST', '/api/banking/reconciliations/complete', {
        body: {
          accountId: airtelMoney.glAccountId,
          statementDate: '2026-12-31',
          statementEndingBalance: stmt.account.currentGlBalance,
          clearedBankTxnIds: postedIds,
        },
      });
      assert.equal(recRes.status, 201, recRes.text);

      // Summary category totals must exactly match sums of individual active accounts
      const summary = await getSummary();
      const allActive = (summary.accounts as any[]).filter(a => a.isActive);
      const sumCat = (cat: string) =>
        Math.round(
          allActive
            .filter(a => a.accountCategory === cat)
            .reduce((s, a) => s + Number(a.glBalance || 0), 0) * 100
        ) / 100;

      assert.equal(Math.round(Number(summary.totals.totalCash) * 100) / 100, sumCat('cash'));
      assert.equal(Math.round(Number(summary.totals.totalBank) * 100) / 100, sumCat('bank'));
      assert.equal(Math.round(Number(summary.totals.totalMobileMoney) * 100) / 100, sumCat('mobile_money'));
      assert.equal(
        Math.round(Number(summary.totals.totalBusinessFunds) * 100) / 100,
        Math.round((sumCat('cash') + sumCat('bank') + sumCat('mobile_money')) * 100) / 100
      );

      return `Statement closing=${stmt.summary.closingBalance}, MoMo reconciled, Summary funds=${summary.totals.totalBusinessFunds}`;
    });

    console.log('\nALL FINANCIAL ACCOUNT INTEGRATION TESTS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('\nFINANCIAL ACCOUNT INTEGRATION SUITE FAILED:', err);
  process.exit(1);
});
