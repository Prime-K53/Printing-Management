/**
 * Unified Communication Engine, Operational Views, Transaction Integration,
 * Prime Intelligence, and Security integration tests.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestServer, loginAdmin } from '../helpers/testServer.ts';

function twilioSignature(url: string, form: Record<string, string>, authToken: string): string {
  const data =
    url +
    Object.keys(form)
      .sort()
      .reduce((acc, key) => acc + key + form[key], '');
  return crypto.createHmac('sha1', authToken).update(data).digest('base64');
}

async function main() {
  process.env.TWILIO_AUTH_TOKEN = 'test-twilio-token';
  const srv = await startTestServer();
  try {
    const admin = await loginAdmin(srv.baseUrl);
    const c = admin.client;

    // 1. Provider readiness reports honestly when SMTP/Twilio account creds are absent.
    const provRes = await c.request('GET', '/api/communications/providers');
    assert.equal(provRes.status, 200, provRes.text);
    assert.equal(provRes.json.providers.length, 3);
    assert.ok(provRes.json.providers.every((p: any) => typeof p.configured === 'boolean'));

    // 2. Create two customers sharing the same phone to test ambiguous inbound matching.
    const cust1Res = await c.request('POST', '/api/customers', {
      body: {
        name: 'Alpha School',
        companyName: 'Alpha School',
        email: 'alpha@example.com',
        phone: '+265999111222',
      },
    });
    assert.equal(cust1Res.status, 201, cust1Res.text);
    const cust1Id = cust1Res.json.customer.id;

    const cust2Res = await c.request('POST', '/api/customers', {
      body: {
        name: 'Beta Academy',
        companyName: 'Beta Academy',
        email: 'beta@example.com',
        phone: '+265999333444',
      },
    });
    assert.equal(cust2Res.status, 201, cust2Res.text);
    const cust2Id = cust2Res.json.customer.id;

    // Add a contact on Beta Academy sharing Alpha School's phone number to test safe ambiguous matching.
    const sharedContact = await c.request('POST', `/api/customers/${cust2Id}/contacts`, {
      body: {
        contactName: 'Shared Bursar',
        role: 'Bursar',
        phone: '+265999111222',
        notifyFinancial: true,
        notifyTransactional: true,
      },
    });
    assert.equal(sharedContact.status, 201, sharedContact.text);

    // 3. Idempotent message creation & draft/scheduled sections.
    const draft = await c.request('POST', '/api/communications/send', {
      body: {
        channel: 'email',
        recipient: 'alpha@example.com',
        subject: 'Draft Subject',
        body: 'Draft body text',
        status: 'draft',
        customerId: cust1Id,
        idempotencyKey: 'test-idem-draft-1',
      },
    });
    assert.equal(draft.status, 201, draft.text);
    assert.equal(draft.json.message.status, 'draft');

    // Replaying same idempotencyKey must return the exact same message record.
    const draftDup = await c.request('POST', '/api/communications/send', {
      body: {
        channel: 'email',
        recipient: 'alpha@example.com',
        subject: 'Draft Subject',
        body: 'Different body',
        status: 'draft',
        customerId: cust1Id,
        idempotencyKey: 'test-idem-draft-1',
      },
    });
    assert.equal(draftDup.status, 201, draftDup.text);
    assert.equal(draftDup.json.message.id, draft.json.message.id);

    const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const scheduled = await c.request('POST', '/api/communications/send', {
      body: {
        channel: 'email',
        recipient: 'alpha@example.com',
        subject: 'Scheduled notice',
        body: 'Scheduled follow-up message',
        customerId: cust1Id,
        scheduledFor: futureIso,
      },
    });
    assert.equal(scheduled.status, 201, scheduled.text);
    assert.equal(scheduled.json.message.status, 'queued');

    const schedList = await c.request('GET', '/api/communications/messages?section=scheduled');
    assert.equal(schedList.status, 200);
    assert.ok(schedList.json.messages.some((m: any) => m.id === scheduled.json.message.id));

    // 4. Separate marketing consent enforcement.
    const withdrawn = await c.request('POST', '/api/communications/consents', {
      body: {
        customerId: cust1Id,
        channel: 'email',
        consentType: 'marketing',
        status: 'withdrawn',
        source: 'customer_request',
        evidenceNote: 'Opted out via email',
      },
    });
    assert.equal(withdrawn.status, 201, withdrawn.text);

    const mktBlocked = await c.request('POST', '/api/communications/send', {
      body: {
        channel: 'email',
        recipient: 'alpha@example.com',
        body: 'Promo discount!',
        category: 'marketing',
        customerId: cust1Id,
      },
    });
    assert.equal(mktBlocked.status, 201, mktBlocked.text);
    assert.equal(mktBlocked.json.message.status, 'failed');
    assert.match(String(mktBlocked.json.message.error || ''), /consent|withdrawn/i);

    // Transactional message to the same customer is NOT blocked by withdrawn marketing consent.
    const txnOk = await c.request('POST', '/api/communications/send', {
      body: {
        channel: 'email',
        recipient: 'alpha@example.com',
        subject: 'Invoice INV-1',
        body: 'Your invoice INV-1 is attached.',
        category: 'transactional',
        purpose: 'send_invoice',
        customerId: cust1Id,
      },
    });
    assert.equal(txnOk.status, 201, txnOk.text);
    assert.notEqual(txnOk.json.message.status, 'failed');

    // 5. Inbound Twilio webhook rejects bad signature and flags ambiguous match safely.
    const inboundUrl = `${srv.baseUrl}/api/communications/webhooks/twilio/inbound`;
    const inboundForm = {
      MessageSid: 'SM-INB-100',
      From: 'whatsapp:+265999111222',
      To: 'whatsapp:+265999000000',
      Body: 'Please check my invoice balance and order status.',
    };
    const badSigRes = await fetch(inboundUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': 'bad-signature',
      },
      body: new URLSearchParams(inboundForm).toString(),
    });
    assert.equal(badSigRes.status, 403);

    const goodSig = twilioSignature(inboundUrl, inboundForm, 'test-twilio-token');
    const inbRes = await fetch(inboundUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': goodSig,
      },
      body: new URLSearchParams(inboundForm).toString(),
    });
    assert.equal(inbRes.status, 200);

    const inboxList = await c.request('GET', '/api/communications/messages?section=inbox');
    assert.equal(inboxList.status, 200);
    const inbMsg = inboxList.json.messages.find((m: any) => m.providerMessageId === 'SM-INB-100');
    assert.ok(inbMsg, 'inbound message must be stored');
    assert.equal(inbMsg.matchingStatus, 'ambiguous', 'shared phone must not auto-attach silently');
    assert.equal(inbMsg.customerId, null);

    // Manually resolve ambiguous inbound message to cust1.
    const resolvedRes = await c.request('POST', `/api/communications/messages/${inbMsg.id}/resolve-customer`, {
      body: { customerId: cust1Id },
    });
    assert.equal(resolvedRes.status, 200, resolvedRes.text);
    assert.equal(resolvedRes.json.message.customerId, cust1Id);
    assert.equal(resolvedRes.json.message.matchingStatus, 'resolved_manually');

    // Immutable delivery event history exists.
    const detail = await c.request('GET', `/api/communications/messages/${inbMsg.id}`);
    assert.equal(detail.status, 200, detail.text);
    assert.ok(detail.json.events.length >= 2);

    // 6. Reminders & Follow-ups lifecycle never deletes/alters linked communications.
    const remRes = await c.request('POST', '/api/communications/reminders', {
      body: {
        customerId: cust1Id,
        category: 'follow_up',
        title: 'Call bursar about term order',
        dueDate: new Date().toISOString().slice(0, 10),
        priority: 'high',
      },
    });
    assert.equal(remRes.status, 201, remRes.text);
    const remId = remRes.json.reminder.id;

    const initMsg = await c.request('POST', `/api/communications/reminders/${remId}/initiate-communication`, {
      body: {
        channel: 'email',
        recipient: 'alpha@example.com',
        body: 'Following up on your term order.',
      },
    });
    assert.equal(initMsg.status, 201, initMsg.text);
    const linkedMsgId = initMsg.json.message.id;

    const completeRes = await c.request('PATCH', `/api/communications/reminders/${remId}`, {
      body: { status: 'completed', completionNotes: 'Confirmed delivery date', resolutionOutcome: 'completed' },
    });
    assert.equal(completeRes.status, 200, completeRes.text);
    assert.equal(completeRes.json.reminder.status, 'completed');

    const linkedCheck = await c.request('GET', `/api/communications/messages/${linkedMsgId}`);
    assert.equal(linkedCheck.status, 200);
    assert.equal(linkedCheck.json.message.body, 'Following up on your term order.');

    // 7. Activity Log & Consolidated Customer Timeline.
    const actRes = await c.request('GET', `/api/communications/activity-log?customerId=${cust1Id}`);
    assert.equal(actRes.status, 200, actRes.text);
    assert.ok(actRes.json.activities.some((a: any) => a.sourceKind === 'communication'));

    const tlRes = await c.request('GET', `/api/communications/customers/${cust1Id}/timeline?filter=all`);
    assert.equal(tlRes.status, 200, tlRes.text);
    assert.ok(tlRes.json.timeline.some((e: any) => e.bucket === 'communications'));
    assert.ok(tlRes.json.timeline.some((e: any) => e.bucket === 'reminders'));

    // 8. Transaction-triggered prep allows customer docs and rejects internal docs.
    const prepInv = await c.request('POST', '/api/communications/transaction-prepare', {
      body: {
        transactionType: 'invoice',
        entityId: 999,
        customerId: cust1Id,
        docNumber: 'INV-0999',
        amount: '1500.00',
      },
    });
    assert.equal(prepInv.status, 200, prepInv.text);
    assert.equal(prepInv.json.idempotencyKey, 'txn:invoice:999:invoice_send');

    const prepBill = await c.request('POST', '/api/communications/transaction-prepare', {
      body: {
        transactionType: 'supplier_bill',
        entityId: 1,
        customerId: cust1Id,
        docNumber: 'BILL-1',
      },
    });
    assert.equal(prepBill.status, 400);

    const prepJournal = await c.request('POST', '/api/communications/transaction-prepare', {
      body: {
        transactionType: 'general_journal',
        entityId: 1,
        customerId: cust1Id,
        docNumber: 'JE-1',
      },
    });
    assert.equal(prepJournal.status, 400);

    // 9. Prime Intelligence grounded draft, reply assistant, intelligence (no mutation), health & NBA.
    const draftAi = await c.request('POST', '/api/communications/ai/draft', {
      body: {
        scenario: 'invoice_email',
        tone: 'formal',
        channel: 'email',
        customerId: cust1Id,
      },
    });
    assert.equal(draftAi.status, 200, draftAi.text);
    assert.ok(draftAi.json.body.includes('Alpha School'));
    assert.ok(['llm', 'deterministic_fallback'].includes(draftAi.json.aiSource));

    const analyzeRes = await c.request('POST', `/api/communications/ai/analyze/${inbMsg.id}`);
    assert.equal(analyzeRes.status, 200, analyzeRes.text);
    assert.equal(analyzeRes.json.sourceMessageId, inbMsg.id);
    const afterAnalyze = await c.request('GET', `/api/communications/messages/${inbMsg.id}`);
    assert.equal(
      afterAnalyze.json.message.body,
      'Please check my invoice balance and order status.',
      'AI analysis must never mutate original inbound message'
    );

    const suggestRes = await c.request('POST', '/api/communications/ai/suggest-reply', {
      body: { messageId: inbMsg.id, tone: 'professional' },
    });
    assert.equal(suggestRes.status, 200, suggestRes.text);
    assert.ok(suggestRes.json.reply.length > 10);

    const insightsRes = await c.request('GET', `/api/communications/customers/${cust1Id}/ai-insights`);
    assert.equal(insightsRes.status, 200, insightsRes.text);
    assert.equal(typeof insightsRes.json.health.score, 'number');
    assert.ok(Array.isArray(insightsRes.json.health.factors));
    assert.ok(Array.isArray(insightsRes.json.recommendations));

    // Confirm cust2 does not see cust1's timeline records.
    const cust2Tl = await c.request('GET', `/api/communications/customers/${cust2Id}/timeline?filter=all`);
    assert.equal(cust2Tl.status, 200);
    assert.ok(!cust2Tl.json.timeline.some((e: any) => e.originId === inbMsg.id && e.originTable === 'communications_messages'));

    console.log('✓ All unified communication engine integration tests passed!');
  } finally {
    delete process.env.TWILIO_AUTH_TOKEN;
    await srv.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
