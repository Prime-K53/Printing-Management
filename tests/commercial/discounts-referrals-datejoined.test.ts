import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-disc-ref-'));
  const baseCfg = loadServerConfig();
  const db = await createServerDatabase(
    { ...baseCfg, nodeEnv: 'test', isProduction: false, attachmentsDir: tmpDir },
    { inMemory: true, seedDemo: true }
  );
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  let cookie = '';
  async function req(method: string, pathname: string, body?: any) {
    const res = await fetch(`${base}${pathname}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, json, text };
  }

  try {
    const login = await req('POST', '/api/auth/login', {
      identifier: 'admin',
      password: 'PrintingAdmin#2026',
    });
    assert.equal(login.status, 200);

    // Initialize smart-ops GL accounts & enable referral program in company settings.
    const init = await req('POST', '/api/smart-ops/initialize-accounts', {});
    assert.equal(init.status, 200);

    const prog = await req('POST', '/api/smart-ops/referrals/programs', {
      name: 'First Invoice Referral',
      referrerRewardType: 'percent_commission',
      referrerRewardValue: 3,
      refereeDiscountType: 'percent',
      refereeDiscountValue: 5,
    });
    assert.equal(prog.status, 201);
    const camp = await req('POST', '/api/smart-ops/referrals/campaigns', {
      programId: prog.json.program.id,
      name: 'Direct Verbal Campaign',
      channel: 'whatsapp',
      trackingCode: 'VERB-5',
      budgetAmount: 5000,
      referrerRewardType: 'percent_commission',
      referrerRewardValue: 3,
      refereeDiscountType: 'percent',
      refereeDiscountValue: 5,
      maxReferrerRewardPerOrder: 500,
      maxRefereeDiscountPerOrder: 500,
      rewardApprovalThreshold: 500,
      eligibleItemTypes: ['stationery', 'printing_service', 'printed_product'],
      attributionWindowDays: 30,
      startsAt: '2026-01-01',
      endsAt: '2027-12-31',
    });
    assert.equal(camp.status, 201);
    const campId = camp.json.campaign.id;

    const finApp = await req('POST', `/api/smart-ops/referrals/campaigns/${campId}/finance-approval`, {});
    assert.equal(finApp.status, 200);
    const mgmtApp = await req('POST', `/api/smart-ops/referrals/campaigns/${campId}/management-approval`, {});
    assert.equal(mgmtApp.status, 200);
    const actRes = await req('POST', `/api/smart-ops/referrals/campaigns/${campId}/activate`, {});
    assert.equal(actRes.status, 200);

    const settingsUpdate = await req('PUT', '/api/settings/sections/referral', {
      enabled: true,
      referrerRewardPercent: 3,
      refereeDiscountPercent: 5,
      attributionWindowDays: 30,
      minQualifyingSpend: 0,
      rewardTrigger: 'on_paid',
      requireFirstOrderOnly: true,
    });
    assert.equal(settingsUpdate.status, 200);

    // 1. Create Referrer customer + Newly Joined Referred customer with explicit dateJoined
    const advocateRes = await req('POST', '/api/customers', {
      companyName: 'Advocate Printing Partner',
      name: 'Alice Banda',
      dateJoined: '2026-01-10',
    });
    assert.equal(advocateRes.status, 201);
    const advocateId = advocateRes.json.customer.id;
    assert.equal(advocateRes.json.customer.dateJoined, '2026-01-10');

    const joinedDate = new Date().toISOString().slice(0, 10);
    const newCustRes = await req('POST', '/api/customers', {
      companyName: 'New Referred School',
      name: 'Grace Phiri',
      dateJoined: joinedDate,
      referredByCustomerId: advocateId,
    });
    assert.equal(newCustRes.status, 201);
    const newCustId = newCustRes.json.customer.id;
    assert.equal(newCustRes.json.customer.dateJoined, joinedDate);
    assert.equal(newCustRes.json.customer.referredByCustomerId, advocateId);
    assert.equal(newCustRes.json.customer.referredByName, 'Advocate Printing Partner');

    // Update dateJoined and verify persistence
    const patchDate = await req('PATCH', `/api/customers/${advocateId}`, { dateJoined: '2026-02-01' });
    assert.equal(patchDate.status, 200);
    assert.equal(patchDate.json.customer.dateJoined, '2026-02-01');

    // 2. Referral eligibility endpoint auto-detects eligible new referred customer
    const eligRes = await req('GET', `/api/customers/${newCustId}/referral-eligibility`);
    assert.equal(eligRes.status, 200);
    assert.equal(eligRes.json.eligibility.featureEnabled, true);
    assert.equal(eligRes.json.eligibility.eligible, true);
    assert.equal(eligRes.json.eligibility.referrerCustomerId, advocateId);
    assert.equal(eligRes.json.eligibility.referrerName, 'Advocate Printing Partner');
    assert.equal(eligRes.json.eligibility.refereeDiscountPercent, 5);

    // 3. Create invoice applying 5% referral discount + K 25.00 other charges + 16% tax
    // Gross = 200.00 (2 x 100), Discount (5%) = 10.00, Other Charges = 25.00, Net = 215.00, Tax (16%) = 34.40, Total = 249.40
    const invRes = await req('POST', '/api/invoices', {
      customerId: newCustId,
      taxRate: 16,
      discountType: 'percent',
      discountValue: 5,
      otherCharges: 25,
      applyReferralDiscount: true,
      lines: [{ description: 'Prospectus Booklets', quantity: 2, rate: 100, taxable: true }],
    });
    assert.equal(invRes.status, 201);
    const inv = invRes.json.invoice;
    assert.equal(Number(inv.grossSubtotal), 200);
    assert.equal(inv.discountType, 'percent');
    assert.equal(Number(inv.discountValue), 5);
    assert.equal(Number(inv.discountAmount), 10);
    assert.equal(Number(inv.otherCharges), 25);
    assert.equal(Number(inv.referralDiscountAmountNum), 10);
    assert.equal(Number(inv.subtotal), 215);
    assert.equal(Number(inv.taxAmountNum), 34.4);
    assert.equal(Number(inv.total), 249.4);
    assert.equal(Number(inv.lines[0].rate), 100, 'line item rate must stay gross');
    assert.equal(Number(inv.lines[0].amount), 200, 'line item amount must stay gross');

    // Preview and workspace carry Discount (5%) metadata + pre-discount subtotal
    const previewRes = await req('GET', `/api/documents/preview/invoice/${inv.id}`);
    assert.equal(previewRes.status, 200);
    const invPrev = previewRes.json.preview;
    assert.equal(Number(invPrev.totals.subtotal), 200);
    assert.equal(Number(invPrev.totals.discount), 10);
    assert.equal(invPrev.totals.discountType, 'percent');
    assert.equal(Number(invPrev.totals.discountValue), 5);
    assert.equal(Number(invPrev.totals.otherCharges), 25);
    assert.equal(Number(invPrev.totals.taxAmount), 34.4);
    assert.equal(Number(invPrev.totals.total), 249.4);

    const wsRes = await req('GET', `/api/invoices/${inv.id}/workspace`);
    assert.equal(wsRes.status, 200);
    assert.equal(wsRes.json.workspace.totals.subtotal, '200.0000');
    assert.equal(wsRes.json.workspace.totals.discounts, '10.0000');
    assert.equal(wsRes.json.workspace.totals.discountType, 'percent');
    assert.equal(wsRes.json.workspace.totals.discountValue, '5.0000');
    assert.equal(wsRes.json.workspace.totals.additionalCharges, '25.0000');

    // Wallet before settlement = 0
    const walBefore = await req('GET', `/api/wallets?customerId=${advocateId}`);
    assert.equal(walBefore.status, 200);
    assert.equal(walBefore.json.wallets[0]?.balance ?? 0, 0);

    // 4. Settle the invoice -> referral event qualifies & referrer receives 3% reward on net subtotal (215 * 3% = 6.45)
    const payRes = await req('POST', '/api/payments', {
      customerId: newCustId,
      amount: 249.4,
      paymentMethod: 'Cash',
      allocations: [{ invoiceId: inv.id, amount: 249.4 }],
    });
    assert.equal(payRes.status, 201);

    const walAfter = await req('GET', `/api/wallets?customerId=${advocateId}`);
    assert.equal(walAfter.status, 200);
    const expectedReward = Math.round(215 * 0.03 * 100) / 100; // 6.45
    assert.equal(Number(walAfter.json.wallets[0]?.balance), expectedReward);

    // Subsequent eligibility check for the referred customer reports already awarded / not eligible for 2nd first-order discount
    const eligAfter = await req('GET', `/api/customers/${newCustId}/referral-eligibility`);
    assert.equal(eligAfter.status, 200);
    assert.equal(eligAfter.json.eligibility.eligible, false);

    // 5. Fixed 'K' discount on a second invoice + quotation discount conversion
    const fixedInvRes = await req('POST', '/api/invoices', {
      customerId: advocateId,
      taxRate: 16,
      discountType: 'amount',
      discountValue: 15,
      otherCharges: 0,
      lines: [{ description: 'Envelopes', quantity: 1, rate: 115, taxable: true }],
    });
    assert.equal(fixedInvRes.status, 201);
    assert.equal(fixedInvRes.json.invoice.discountType, 'amount');
    assert.equal(Number(fixedInvRes.json.invoice.discountValue), 15);
    assert.equal(Number(fixedInvRes.json.invoice.discountAmount), 15);
    assert.equal(Number(fixedInvRes.json.invoice.subtotal), 100);
    assert.equal(Number(fixedInvRes.json.invoice.taxAmountNum), 16);
    assert.equal(Number(fixedInvRes.json.invoice.total), 116);

    // Quotation with 10% discount + K 10 other charges -> approve -> convert -> check carried fields
    const quoteRes = await req('POST', '/api/quotes', {
      customerId: advocateId,
      title: 'Discounted Quote',
      taxRate: 10,
      discountType: 'percent',
      discountValue: 10,
      otherCharges: 10,
      lines: [{ description: 'Brochures', quantity: 1, rate: 200 }],
    });
    assert.equal(quoteRes.status, 201);
    const q = quoteRes.json.quote;
    // Gross 200 - 20 (10%) + 10 (other) = 190 net + 19 tax = 209
    assert.equal(Number(q.gross_subtotal), 200);
    assert.equal(q.discount_type, 'percent');
    assert.equal(Number(q.discount_value), 10);
    assert.equal(Number(q.discount_amount), 20);
    assert.equal(Number(q.other_charges), 10);
    assert.equal(Number(q.total), 209);

    const quotePreview = await req('GET', `/api/documents/preview/quote/${q.id}`);
    assert.equal(quotePreview.status, 200);
    const qPrev = quotePreview.json.preview;
    assert.equal(Number(qPrev.totals.subtotal), 200);
    assert.equal(Number(qPrev.totals.discount), 20);
    assert.equal(qPrev.totals.discountType, 'percent');
    assert.equal(Number(qPrev.totals.discountValue), 10);
    assert.equal(Number(qPrev.totals.otherCharges), 10);
    assert.equal(Number(qPrev.totals.total), 209);

    await req('POST', `/api/quotes/${q.id}/status`, { status: 'sent' });
    await req('POST', `/api/quotes/${q.id}/status`, { status: 'accepted' });
    const convRes = await req('POST', `/api/quotes/${q.id}/convert`, {});
    assert.equal(convRes.status, 200);
    assert.equal(convRes.json.invoice.discountType, 'percent');
    assert.equal(Number(convRes.json.invoice.discountValue), 10);
    assert.equal(Number(convRes.json.invoice.discountAmount), 20);
    assert.equal(Number(convRes.json.invoice.otherCharges), 10);
    assert.equal(Number(convRes.json.invoice.total), 209);

    // 6. Voiding an invoice with a pending referral tracking event releases/voids the event
    const newCust2Res = await req('POST', '/api/customers', {
      companyName: 'Void Test Referred',
      name: 'Void Test Contact',
      dateJoined: joinedDate,
      referredByCustomerId: advocateId,
    });
    assert.equal(newCust2Res.status, 201);
    const invVoidTarget = await req('POST', '/api/invoices', {
      customerId: newCust2Res.json.customer.id,
      taxRate: 0,
      discountType: 'percent',
      discountValue: 5,
      applyReferralDiscount: true,
      lines: [{ description: 'Test Banner', quantity: 1, rate: 100, taxable: false }],
    });
    assert.equal(invVoidTarget.status, 201);
    const voidRes = await req('POST', `/api/invoices/${invVoidTarget.json.invoice.id}/void`, {
      reason: 'Customer cancelled',
    });
    assert.equal(voidRes.status, 200);
    // Customer should once again be eligible after their pending referral invoice was voided
    const eligAfterVoid = await req('GET', `/api/customers/${newCust2Res.json.customer.id}/referral-eligibility`);
    assert.equal(eligAfterVoid.status, 200);
    assert.equal(eligAfterVoid.json.eligibility.eligible, true);

    // 7. Quote -> revision -> Sales Order -> workspace/preview -> Complete & Invoice inheritance & explicit override
    const qSoRes = await req('POST', '/api/quotes', {
      customerId: advocateId,
      title: 'SO Discount Inheritance Test',
      taxRate: 10,
      discountType: 'amount',
      discountValue: 12,
      otherCharges: 8,
      lines: [{ description: 'Printed Booklets', quantity: 2, rate: 100 }],
    });
    assert.equal(qSoRes.status, 201);
    const qSoId = qSoRes.json.quote.id;

    // Revise quote preserving fixed discount & other charges
    const revRes = await req('POST', `/api/quotes/${qSoId}/versions`, {
      discountType: 'amount',
      discountValue: 12,
      otherCharges: 8,
      lines: [{ description: 'Printed Booklets', quantity: 2, rate: 100, taxable: true }],
    });
    assert.equal(revRes.status, 201);
    assert.equal(Number(revRes.json.quote.gross_subtotal), 200);
    assert.equal(revRes.json.quote.discount_type, 'amount');
    assert.equal(Number(revRes.json.quote.discount_amount), 12);
    assert.equal(Number(revRes.json.quote.other_charges), 8);
    // Net = 200 - 12 + 8 = 196; Tax 10% = 19.60; Total = 215.60
    assert.equal(Number(revRes.json.quote.total), 215.6);

    await req('POST', `/api/quotes/${qSoId}/status`, { status: 'sent' });
    await req('POST', `/api/quotes/${qSoId}/status`, { status: 'accepted' });

    const toSoRes = await req('POST', `/api/estimates/${qSoId}/convert-to-sales-order`, {});
    assert.equal(toSoRes.status, 201);
    const soId = toSoRes.json.salesOrder.id;
    assert.equal(toSoRes.json.salesOrder.discountType, 'amount');
    assert.equal(Number(toSoRes.json.salesOrder.discountValue), 12);
    assert.equal(Number(toSoRes.json.salesOrder.discountAmount), 12);
    assert.equal(Number(toSoRes.json.salesOrder.otherCharges), 8);
    assert.equal(Number(toSoRes.json.salesOrder.total), 215.6);

    const soWsRes = await req('GET', `/api/sales-orders/${soId}/workspace`);
    assert.equal(soWsRes.status, 200);
    assert.equal(soWsRes.json.workspace.totals.subtotal, '200.0000');
    assert.equal(soWsRes.json.workspace.totals.discounts, '12.0000');
    assert.equal(soWsRes.json.workspace.totals.discountType, 'amount');
    assert.equal(soWsRes.json.workspace.totals.additionalCharges, '8.0000');

    const soPreviewRes = await req('GET', `/api/documents/preview/sales_order/${soId}`);
    assert.equal(soPreviewRes.status, 200);
    assert.equal(Number(soPreviewRes.json.preview.totals.subtotal), 200);
    assert.equal(Number(soPreviewRes.json.preview.totals.discount), 12);
    assert.equal(soPreviewRes.json.preview.totals.discountType, 'amount');
    assert.equal(Number(soPreviewRes.json.preview.totals.otherCharges), 8);
    assert.equal(Number(soPreviewRes.json.preview.totals.total), 215.6);

    // Complete & invoice without passing overrides -> inherits SO discount & otherCharges
    const completeInherit = await req('POST', `/api/sales-orders/${soId}/complete-and-invoice`, {
      invoiceDate: joinedDate,
      completeDelivery: true,
    });
    assert.equal(completeInherit.status, 201);
    assert.equal(completeInherit.json.invoice.discountType, 'amount');
    assert.equal(Number(completeInherit.json.invoice.discountAmount), 12);
    assert.equal(Number(completeInherit.json.invoice.otherCharges), 8);
    assert.equal(Number(completeInherit.json.invoice.total), 215.6);

    // Second Quote -> SO -> Complete & Invoice with explicit zero override clears inherited values
    const qSo2Res = await req('POST', '/api/quotes', {
      customerId: advocateId,
      title: 'SO Override Clear Test',
      taxRate: 0,
      discountType: 'amount',
      discountValue: 10,
      otherCharges: 5,
      lines: [{ description: 'Notebooks', quantity: 1, rate: 100 }],
    });
    assert.equal(qSo2Res.status, 201);
    const qSo2Id = qSo2Res.json.quote.id;
    await req('POST', `/api/quotes/${qSo2Id}/status`, { status: 'sent' });
    await req('POST', `/api/quotes/${qSo2Id}/status`, { status: 'accepted' });
    const toSo2Res = await req('POST', `/api/estimates/${qSo2Id}/convert-to-sales-order`, {});
    assert.equal(toSo2Res.status, 201);
    const so2Id = toSo2Res.json.salesOrder.id;

    const completeCleared = await req('POST', `/api/sales-orders/${so2Id}/complete-and-invoice`, {
      invoiceDate: joinedDate,
      completeDelivery: true,
      discountType: null,
      discountValue: 0,
      otherCharges: 0,
    });
    assert.equal(completeCleared.status, 201);
    assert.equal(completeCleared.json.invoice.discountType, null);
    assert.equal(Number(completeCleared.json.invoice.discountAmount), 0);
    assert.equal(Number(completeCleared.json.invoice.otherCharges), 0);
    assert.equal(Number(completeCleared.json.invoice.total), 100);

    console.log('✅ discounts-referrals-datejoined integration test passed!');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
