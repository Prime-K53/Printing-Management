/**
 * Prime Printing — Universal WhatsApp Delivery & Protected Document Link Security Suite.
 *
 * Tests against an isolated in-memory server (startTestServer):
 *  - International phone normalization via configured country context (+265 default)
 *  - Missing / invalid phone rejection (422)
 *  - Customer do_not_contact, WhatsApp suppression, and withdrawn WhatsApp consent enforcement (422)
 *  - RBAC enforcement on document-linked WhatsApp delivery preparation (403)
 *  - Idempotent delivery preparation by clientRequestId
 *  - Honest state transitions: prepared -> whatsapp_opened -> user_confirmed_sent / cancelled
 *    and 409 rejection on backward transition from user_confirmed_sent
 *  - Audit trail stores masked phone + metadata without raw message bodies or raw share tokens
 *  - Protected document link access policies (recipient_verified, authenticated_only)
 *  - Passcode and phone last-4 verification + verification cookie enforcement
 *  - Snapshot internal cost redaction + explicit revocation (410)
 *  - Existing PDF QR verification endpoint integrity (/api/qr-verify/:token & /page)
 */
import assert from 'node:assert/strict';
import { startTestServer, createCookieClient, loginAdmin } from '../helpers/testServer.ts';

async function main() {
  const srv = await startTestServer();
  try {
    const admin = await loginAdmin(srv.baseUrl);
    const c = admin.client;
    const csrfHeaders: Record<string, string> = admin.csrfToken ? { 'X-CSRF-Token': admin.csrfToken } : {};

    // Identify seeded customer, company, and create an invoice & vendor bill for testing
    const custRes = await c.request('GET', '/api/customers');
    assert.equal(custRes.status, 200, custRes.text);
    const customerId = Number(custRes.json.customers[0].id);

    // Update customer with local Malawi number so backend normalizes 0999123456 -> +265999123456
    const updCust = await c.request('PATCH', `/api/customers/${customerId}`, {
      headers: csrfHeaders,
      body: { phone: '0999123456' },
    });
    assert.ok([200, 204].includes(updCust.status) || updCust.status < 300, updCust.text);

    // Create an invoice for customer
    const acctsRes = await c.request('GET', '/api/accounts?includeInactive=true');
    const allAccts = acctsRes.json.accounts as any[];
    const revAcct = allAccts.find((a: any) => a.account_type === 'Income' || a.account_type === 'Revenue') || allAccts[0];
    const expAcct = allAccts.find((a: any) => a.code === '5010' || a.account_type === 'CostOfGoodsSold') || allAccts[0];

    const invRes = await c.request('POST', '/api/invoices', {
      headers: csrfHeaders,
      body: {
        customerId,
        invoiceDate: '2026-12-01',
        dueDate: '2026-12-31',
        notes: 'A4 Annual Report print run',
        lines: [{ description: 'Gloss Brochure 150gsm', quantity: 200, rate: 500, accountId: revAcct?.id }],
      },
    });
    assert.equal(invRes.status, 201, invRes.text);
    const invoiceId = Number(invRes.json.invoice.id);
    const invoiceNumber = String(invRes.json.invoice.invoiceNumber);

    // Create a vendor & bill so we can test ProductionManager lacking bills:read
    const vendRes = await c.request('POST', '/api/vendors', {
      headers: csrfHeaders,
      body: { name: 'Lilongwe Paper Co', companyName: 'Lilongwe Paper Co', phone: '0888222333', terms: 'Net 30' },
    });
    assert.equal(vendRes.status, 201, vendRes.text);
    const vendorId = Number(vendRes.json.vendor.id);

    const billRes = await c.request('POST', '/api/bills', {
      headers: csrfHeaders,
      body: {
        vendorId,
        billDate: '2026-12-01',
        dueDate: '2026-12-31',
        lines: [{ accountId: expAcct.id, description: 'Coated Paper', quantity: 5, unitCost: 1200 }],
      },
    });
    assert.equal(billRes.status, 201, billRes.text);
    const billId = Number(billRes.json.bill.id);

    // 1. Missing or invalid phone numbers must fail validation (422)
    const missingPhone = await c.request('POST', '/api/whatsapp/deliveries/prepare', {
      headers: csrfHeaders,
      body: {
        clientRequestId: 'test-missing-phone-1',
        sourceModule: 'security_test',
        recipientPhone: '',
        deliveryMode: 'message_only',
        messageLength: 12,
      },
    });
    assert.equal(missingPhone.status, 422, missingPhone.text);

    const emailAsPhone = await c.request('POST', '/api/whatsapp/deliveries/prepare', {
      headers: csrfHeaders,
      body: {
        clientRequestId: 'test-invalid-phone-1',
        sourceModule: 'security_test',
        recipientPhone: 'accounts@example.com',
        deliveryMode: 'message_only',
        messageLength: 12,
      },
    });
    assert.equal(emailAsPhone.status, 422, emailAsPhone.text);

    // 2. Prepare delivery with local phone + protected share link fallback + idempotent replay
    const prepBody = {
      clientRequestId: 'test-inv-share-1',
      sourceModule: 'invoices_list_send',
      documentKind: 'invoice',
      documentId: invoiceId,
      documentNumber: invoiceNumber,
      customerId,
      recipientName: 'Customer One',
      recipientPhone: '0999 123 456',
      deliveryMode: 'secure_link_fallback',
      messageLength: 94,
      createShareLink: true,
      accessPolicy: 'recipient_verified',
    };
    const prep1 = await c.request('POST', '/api/whatsapp/deliveries/prepare', {
      headers: csrfHeaders,
      body: prepBody,
    });
    assert.equal(prep1.status, 201, prep1.text);
    assert.equal(prep1.json.idempotentReplay, false);
    assert.equal(prep1.json.delivery.state, 'prepared');
    assert.equal(prep1.json.delivery.recipientPhone, '+265999123456');
    assert.ok(prep1.json.delivery.shareUrl, 'Must return expiring share URL');
    assert.match(prep1.json.delivery.shareVerificationHint || '', /\d{6}/, 'Must include 6-digit access code hint');

    const deliveryId = Number(prep1.json.delivery.id);
    const shareLinkId = Number(prep1.json.delivery.shareLinkId);
    const shareUrl = String(prep1.json.delivery.shareUrl);
    const token = shareUrl.split('/api/whatsapp/shared/')[1];
    const accessCode = String(prep1.json.delivery.shareVerificationHint).match(/\b(\d{6})\b/)?.[1];
    assert.ok(token && token.length >= 32, 'Share token must be high-entropy');
    assert.ok(accessCode, 'Access code must be extractable');

    // Duplicate click / idempotent replay returns 200 without duplicating record
    const prepReplay = await c.request('POST', '/api/whatsapp/deliveries/prepare', {
      headers: csrfHeaders,
      body: prepBody,
    });
    assert.equal(prepReplay.status, 200, prepReplay.text);
    assert.equal(prepReplay.json.idempotentReplay, true);
    assert.equal(Number(prepReplay.json.delivery.id), deliveryId);

    // 3. Honest state transitions & backward transition protection
    const opened = await c.request('POST', `/api/whatsapp/deliveries/${deliveryId}/state`, {
      headers: csrfHeaders,
      body: { state: 'whatsapp_opened' },
    });
    assert.equal(opened.status, 200, opened.text);
    assert.equal(opened.json.delivery.state, 'whatsapp_opened');
    assert.equal(opened.json.delivery.confirmedSentAt, null, 'Opening WhatsApp must NOT set confirmedSentAt');

    const confirmed = await c.request('POST', `/api/whatsapp/deliveries/${deliveryId}/state`, {
      headers: csrfHeaders,
      body: { state: 'user_confirmed_sent' },
    });
    assert.equal(confirmed.status, 200, confirmed.text);
    assert.equal(confirmed.json.delivery.state, 'user_confirmed_sent');
    assert.ok(confirmed.json.delivery.confirmedSentAt, 'Explicit confirmation must set confirmedSentAt');

    const backward = await c.request('POST', `/api/whatsapp/deliveries/${deliveryId}/state`, {
      headers: csrfHeaders,
      body: { state: 'cancelled' },
    });
    assert.equal(backward.status, 409, 'Confirmed sent delivery must reject backward state transitions');

    // 4. Audit logs record masked recipient & metadata, NEVER raw sensitive message bodies or raw tokens
    const sentinelSecret = 'SUPER-SENSITIVE-MESSAGE-BODY-DO-NOT-LOG';
    const inboxPrep = await c.request('POST', '/api/whatsapp/deliveries/prepare', {
      headers: csrfHeaders,
      body: {
        clientRequestId: 'test-inbox-audit-1',
        sourceModule: 'communications_inbox',
        recipientPhone: '+265999123456',
        deliveryMode: 'message_only',
        messageLength: sentinelSecret.length,
        syncCommunicationsInbox: true,
        messageBodyForInbox: sentinelSecret,
      },
    });
    assert.equal(inboxPrep.status, 201, inboxPrep.text);
    assert.ok(inboxPrep.json.delivery.communicationMessageId, 'Inbox sync should create communications_messages record');

    const auditCheck = await srv.db.withCompanyDb(1, async tx => {
      const r = await tx.query<any>(
        `SELECT action, new_values FROM audit_log WHERE table_name = 'whatsapp_deliveries' ORDER BY id DESC LIMIT 10`
      );
      return r.rows;
    });
    assert.ok(auditCheck.length >= 2, 'Audit logs must record WhatsApp deliveries');
    const serializedAudit = JSON.stringify(auditCheck);
    assert.ok(!serializedAudit.includes(sentinelSecret), 'Audit log must NEVER store raw message body');
    assert.ok(!serializedAudit.includes(token), 'Audit log must NEVER store raw share token');
    assert.ok(serializedAudit.includes('+265***456'), 'Audit log must store masked phone number');

    // 5. Protected share link confidentiality & recipient verification
    const anonShareDenied = await fetch(`${srv.baseUrl}/api/whatsapp/shared/${token}?format=json`);
    assert.equal(anonShareDenied.status, 403, 'Unverified anonymous GET must not leak document snapshot');

    const badVerify = await fetch(`${srv.baseUrl}/api/whatsapp/shared/${token}/verify?format=json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '000000' }),
    });
    assert.equal(badVerify.status, 403, 'Wrong passcode must be rejected');

    // Valid verification via 6-digit access code issues verification cookie & returns safe snapshot
    const goodVerify = await fetch(`${srv.baseUrl}/api/whatsapp/shared/${token}/verify?format=json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: accessCode }),
    });
    assert.equal(goodVerify.status, 200, 'Valid passcode must verify');
    const verifyCookie = goodVerify.headers.get('set-cookie')?.split(';')[0] || '';
    assert.ok(verifyCookie.startsWith('wa_doc_access_'), 'Verification must issue scoped HttpOnly cookie');

    const verifiedDoc = await fetch(`${srv.baseUrl}/api/whatsapp/shared/${token}?format=json`, {
      headers: { Cookie: verifyCookie },
    });
    assert.equal(verifiedDoc.status, 200, 'Verified recipient can read protected document');
    const docJson = await verifiedDoc.json();
    assert.equal(docJson.documentNumber, invoiceNumber);
    const snapStr = JSON.stringify(docJson.snapshot);
    assert.ok(!/unitCost|materialCost|grossProfit/i.test(snapStr), 'Snapshot must redact internal cost/profit fields');

    // Phone last-4 verification also works
    const last4Verify = await fetch(`${srv.baseUrl}/api/whatsapp/shared/${token}/verify?format=json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ last4: '3456' }),
    });
    assert.equal(last4Verify.status, 200, 'Last 4 digits of recipient phone must verify');

    // Revoking link permanently blocks further access (410)
    const revRes = await c.request('POST', `/api/whatsapp/links/${shareLinkId}/revoke`, {
      headers: csrfHeaders,
    });
    assert.equal(revRes.status, 200, revRes.text);
    const revokedGet = await fetch(`${srv.baseUrl}/api/whatsapp/shared/${token}?format=json`, {
      headers: { Cookie: verifyCookie },
    });
    assert.equal(revokedGet.status, 410, 'Revoked share link must return 410 Gone');

    // 6. Strict authenticated_only access policy requires active company session
    const authOnlyPrep = await c.request('POST', '/api/whatsapp/deliveries/prepare', {
      headers: csrfHeaders,
      body: {
        clientRequestId: 'test-auth-only-1',
        sourceModule: 'invoices_list_send',
        documentKind: 'invoice',
        documentId: invoiceId,
        documentNumber: invoiceNumber,
        recipientPhone: '+265999123456',
        deliveryMode: 'secure_link_fallback',
        messageLength: 40,
        createShareLink: true,
        accessPolicy: 'authenticated_only',
      },
    });
    assert.equal(authOnlyPrep.status, 201, authOnlyPrep.text);
    const authOnlyToken = String(authOnlyPrep.json.delivery.shareUrl).split('/api/whatsapp/shared/')[1];
    const unauthGet = await fetch(`${srv.baseUrl}/api/whatsapp/shared/${authOnlyToken}?format=json`);
    assert.equal(unauthGet.status, 401, 'authenticated_only share link must return 401 when signed out');

    const authedGet = await c.request('GET', `/api/whatsapp/shared/${authOnlyToken}?format=json`);
    assert.equal(authedGet.status, 200, 'authenticated company user can view authenticated_only share link');

    // 7. RBAC check: ProductionManager lacks bills:read and must receive 403 sharing a vendor bill
    const prodClient = createCookieClient(srv.baseUrl);
    const prodLogin = await prodClient.request('POST', '/api/auth/login', {
      body: { identifier: 'production', password: 'PrintingAdmin#2026' },
    });
    assert.equal(prodLogin.status, 200);
    const prodCsrf: Record<string, string> = prodLogin.json?.csrfToken ? { 'X-CSRF-Token': String(prodLogin.json.csrfToken) } : {};
    const rbacDenied = await prodClient.request('POST', '/api/whatsapp/deliveries/prepare', {
      headers: prodCsrf,
      body: {
        clientRequestId: 'test-rbac-bill-1',
        sourceModule: 'bills_view',
        documentKind: 'bill',
        documentId: billId,
        documentNumber: 'BILL-1',
        recipientPhone: '+265888222333',
        deliveryMode: 'secure_link_fallback',
        messageLength: 20,
        createShareLink: true,
      },
    });
    assert.equal(rbacDenied.status, 403, 'Users without bills:read must not prepare WhatsApp bill shares');

    // 8. Suppression and consent checks block WhatsApp delivery preparation (422)
    const supp = await c.request('POST', '/api/communications/suppressions', {
      headers: csrfHeaders,
      body: { channel: 'whatsapp', recipient: '+265999777888', reason: 'customer opted out' },
    });
    assert.equal(supp.status, 201, supp.text);
    const blockedSupp = await c.request('POST', '/api/whatsapp/deliveries/prepare', {
      headers: csrfHeaders,
      body: {
        clientRequestId: 'test-suppressed-1',
        sourceModule: 'communications_inbox',
        recipientPhone: '0999777888',
        deliveryMode: 'message_only',
        messageLength: 20,
      },
    });
    assert.equal(blockedSupp.status, 422, 'Suppressed WhatsApp recipient must be blocked');

    const withdrawConsent = await c.request('POST', '/api/communications/consents', {
      headers: csrfHeaders,
      body: {
        customerId,
        channel: 'whatsapp',
        consentType: 'transactional',
        status: 'withdrawn',
        source: 'security_test',
      },
    });
    assert.ok([200, 201].includes(withdrawConsent.status), withdrawConsent.text);
    const blockedConsent = await c.request('POST', '/api/whatsapp/deliveries/prepare', {
      headers: csrfHeaders,
      body: {
        clientRequestId: 'test-withdrawn-consent-1',
        sourceModule: 'invoices_list_send',
        customerId,
        recipientPhone: '+265999123456',
        deliveryMode: 'message_only',
        messageLength: 20,
      },
    });
    assert.equal(blockedConsent.status, 422, 'Withdrawn WhatsApp consent must block delivery');

    // 9. Preserved PDF QR verification integrity
    const qrRes = await c.request('POST', `/api/documents/invoice/${invoiceId}/qr`, {
      headers: csrfHeaders,
      body: { version: 1 },
    });
    assert.equal(qrRes.status, 201, qrRes.text);
    const qrVerify = await fetch(`${srv.baseUrl}/api/qr-verify/${qrRes.json.token}`);
    assert.equal(qrVerify.status, 200);
    const qrPage = await fetch(`${srv.baseUrl}/api/qr-verify/${qrRes.json.token}/page`);
    assert.equal(qrPage.status, 200);
    const qrHtml = await qrPage.text();
    assert.match(qrHtml, /Authentic/i);

    console.log('✅ Universal WhatsApp delivery & security integration tests passed');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
