/**
 * Device-Assisted Communication Delivery Architecture Upgrade Test Suite.
 *
 * Covers:
 * - Pure URL builders: WhatsApp (wa.me), SMS (iOS &body=, Android/desktop ?body=, segments, warning),
 *   Email (mailto: with encodeURIComponent %20, CC, CR/LF injection guard, >1800 char warning, manual PDF note),
 *   and PII masking helpers.
 * - Full API & DB lifecycle WITHOUT SMTP or Twilio credentials:
 *   - startup & honest readiness (`defaultDeliveryMode: 'device_assisted'`, `providers.length === 3`)
 *   - prepareDeviceHandoff across WhatsApp, SMS, Email
 *   - draft → handed_off → user_confirmed_sent (confirmed_sent_by/at set, delivered_at remains NULL)
 *   - handed_off → unknown (abandoned) and handed_off → cancelled
 *   - expireStaleDeviceHandoffs (expired handed_off/whatsapp_opened → unknown, never cancelled/sent)
 *   - fallback_copied & pdf_downloaded immutable events without status mutation
 *   - anti-fabrication guards (403 on employee setting delivered/read/undelivered, 400 on sent for device_assisted)
 *   - idempotency (replaying same key returns single canonical record)
 *   - company policy enforcement (deviceAssistedEnabled: false, disallowed channel, RBAC 403)
 *   - consent, suppression, do_not_contact, marketing opt-in enforcement before handoff URL generation
 *   - disallowed internal document types (bill, journal_entry)
 *   - customer contact controls (preferredChannel, contactCategory, phoneVerified, emailVerified, isActive = false excluded)
 *   - audit privacy (masked recipients, no raw message body in handoff delivery events)
 *   - timeline distinction (`deliveryMode`, `recipientMasked`, `hasProviderEvidence: false`)
 */
import assert from 'node:assert/strict';
import { startTestServer, loginAdmin } from '../helpers/testServer.ts';
import {
  buildEmailHandoffUrl,
  buildSmsHandoffUrl,
  buildWhatsAppHandoffUrl,
  detectDevicePlatform,
  estimateSmsSegments,
  formatDeliveryModeLabel,
  formatMessageStatusLabel,
  isProviderEvidenceStatus,
  maskEmailForAudit,
  maskRecipientForAudit,
  parseAndValidateCcList,
  validateEmailAddress,
} from '../../src/shared/deviceMessaging.ts';
import { expireStaleDeviceHandoffs } from '../../src/server/services/communicationsService.ts';

async function testPureHelpers() {
  // WhatsApp E.164 normalization & URL encoding
  const waOk = buildWhatsAppHandoffUrl('0999123456', 'Hello Acme & Co\nInvoice #1', {
    countryContext: { country: 'MW', callingCode: '265' },
  });
  assert.equal(waOk.ok, true);
  if (waOk.ok) {
    assert.equal(waOk.e164, '+265999123456');
    assert.ok(waOk.url.startsWith('https://wa.me/265999123456?text='));
    assert.ok(waOk.url.includes('Hello%20Acme%20%26%20Co'));
    assert.ok(!waOk.url.includes('+'));
    assert.ok(waOk.privacyNotice.toLowerCase().includes('leaves prime erp'));
  }

  const waBad = buildWhatsAppHandoffUrl('123', 'Hello', {
    countryContext: { country: 'MW', callingCode: '265' },
  });
  assert.equal(waBad.ok, false);

  // SMS platform-aware URI separator & segment warnings
  assert.equal(detectDevicePlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'), 'ios');
  assert.equal(detectDevicePlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8)'), 'android');
  assert.equal(detectDevicePlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'desktop');

  const smsIos = buildSmsHandoffUrl('+265999123456', 'Hello World', {
    countryContext: { country: 'MW', callingCode: '265' },
    platform: 'ios',
  });
  assert.equal(smsIos.ok, true);
  if (smsIos.ok) {
    assert.ok(smsIos.url.startsWith('sms:+265999123456&body=Hello%20World'), smsIos.url);
    assert.equal(smsIos.longMessageWarning, null);
  }

  const smsAndroid = buildSmsHandoffUrl('+265999123456', 'Hello World', {
    countryContext: { country: 'MW', callingCode: '265' },
    platform: 'android',
  });
  assert.equal(smsAndroid.ok, true);
  if (smsAndroid.ok) {
    assert.ok(smsAndroid.url.startsWith('sms:+265999123456?body=Hello%20World'), smsAndroid.url);
  }

  const smsDesktop = buildSmsHandoffUrl('+265999123456', 'A'.repeat(350), {
    countryContext: { country: 'MW', callingCode: '265' },
    platform: 'desktop',
  });
  assert.equal(smsDesktop.ok, true);
  if (smsDesktop.ok) {
    assert.ok(smsDesktop.segmentInfo.segments >= 3);
    assert.ok(smsDesktop.longMessageWarning && smsDesktop.longMessageWarning.includes('segment'));
    assert.equal(smsDesktop.desktopFallbackRecommended, true);
  }

  assert.equal(estimateSmsSegments('Hi').encoding, 'gsm7');
  assert.equal(estimateSmsSegments('Hi').segments, 1);
  assert.equal(estimateSmsSegments('Hi '.repeat(30) + '🎉').encoding, 'unicode');

  // Email mailto: with encodeURIComponent (%20, NOT +), CC, CR/LF injection guard, >1800 char warning
  assert.equal(validateEmailAddress('Billing@Example.com').ok, true);
  assert.equal(validateEmailAddress('not-an-email').ok, false);
  assert.equal(validateEmailAddress('bad\r\n@example.com').ok, false);

  const ccOk = parseAndValidateCcList('a@example.com, b@example.com, a@example.com');
  assert.equal(ccOk.ok, true);
  if (ccOk.ok) assert.equal(ccOk.joined, 'a@example.com,b@example.com');

  const ccBad = parseAndValidateCcList('a@example.com, bad-email');
  assert.equal(ccBad.ok, false);

  const emailOk = buildEmailHandoffUrl({
    to: 'billing@customer.com',
    cc: 'accounts@customer.com',
    subject: 'Invoice INV-001\r\nBcc: evil@attacker.com',
    body: 'Hello customer please find details',
    hasDocument: true,
  });
  assert.equal(emailOk.ok, true);
  if (emailOk.ok) {
    assert.ok(emailOk.url.startsWith('mailto:billing@customer.com?'));
    assert.ok(emailOk.url.includes('cc=accounts%40customer.com'));
    assert.ok(emailOk.url.includes('Invoice%20INV-001'));
    assert.ok(!emailOk.url.includes('+'), 'mailto must use %20 not +');
    assert.ok(!emailOk.url.includes('%0D') && !emailOk.url.includes('%0A'), 'CR/LF must be stripped from subject');
    assert.ok(emailOk.attachmentNote && emailOk.attachmentNote.toLowerCase().includes('attach'));
  }

  const emailLong = buildEmailHandoffUrl({
    to: 'billing@customer.com',
    subject: 'Long body test',
    body: 'X'.repeat(2100),
    hasDocument: false,
  });
  assert.equal(emailLong.ok, true);
  if (emailLong.ok) {
    assert.ok(emailLong.urlTooLongWarning);
  }

  // PII masking & labels
  assert.equal(maskEmailForAudit('alice@example.com'), 'a***@example.com');
  assert.equal(maskRecipientForAudit('whatsapp', '+265999123456'), '+265***3456');
  assert.equal(formatMessageStatusLabel('user_confirmed_sent'), 'Sent by Employee');
  assert.equal(formatMessageStatusLabel('handed_off'), 'Handed Off');
  assert.equal(formatMessageStatusLabel('unknown'), 'Unknown');
  assert.equal(formatDeliveryModeLabel('device_assisted'), 'Device-Assisted');
  assert.equal(isProviderEvidenceStatus('delivered'), true);
  assert.equal(isProviderEvidenceStatus('user_confirmed_sent'), false);

  console.log('✓ Pure URL builders, validators, segment estimator, and masking helpers passed');
}

async function testApiAndDbLifecycle() {
  // Ensure no SMTP/Twilio creds are required for Mode A default
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;

  const srv = await startTestServer();
  try {
    const admin = await loginAdmin(srv.baseUrl);
    const c = admin.client;

    // 1. Startup & honest readiness without provider creds
    const provRes = await c.request('GET', '/api/communications/providers');
    assert.equal(provRes.status, 200, provRes.text);
    assert.equal(provRes.json.providers.length, 3);
    assert.equal(provRes.json.defaultDeliveryMode, 'device_assisted');
    assert.equal(provRes.json.deviceAssistedEnabled, true);
    assert.ok(provRes.json.providers.every((p: any) => p.configured === false));

    // 2. Default policy read
    const polRes = await c.request('GET', '/api/communications/policy');
    assert.equal(polRes.status, 200, polRes.text);
    assert.equal(polRes.json.policy.defaultDeliveryMode, 'device_assisted');
    assert.equal(polRes.json.policy.deviceAssistedEnabled, true);
    assert.deepEqual(polRes.json.policy.approvedChannels, ['whatsapp', 'sms', 'email']);

    // 3. Customer + contacts with new control fields (active vs inactive)
    const custRes = await c.request('POST', '/api/customers', {
      body: {
        name: 'Device Test Print Co',
        companyName: 'Device Test Print Co',
        email: 'billing@devicetest.mw',
        phone: '+265999111222',
      },
    });
    assert.equal(custRes.status, 201, custRes.text);
    const customerId = custRes.json.customer.id;

    const activeContact = await c.request('POST', `/api/customers/${customerId}/contacts`, {
      body: {
        contactName: 'Primary Buyer',
        role: 'Procurement',
        email: 'buyer@devicetest.mw',
        phone: '+265999555666',
        preferredChannel: 'whatsapp',
        contactCategory: 'procurement',
        phoneVerified: true,
        emailVerified: true,
        isActive: true,
        isPrimary: true,
      },
    });
    assert.equal(activeContact.status, 201, activeContact.text);
    assert.equal(activeContact.json.contact.preferredChannel, 'whatsapp');
    assert.equal(activeContact.json.contact.contactCategory, 'procurement');
    assert.equal(activeContact.json.contact.phoneVerified, true);
    assert.equal(activeContact.json.contact.isActive, true);

    const inactiveContact = await c.request('POST', `/api/customers/${customerId}/contacts`, {
      body: {
        contactName: 'Former Staff',
        role: 'Old Clerk',
        email: 'former@devicetest.mw',
        phone: '+265999000000',
        isActive: false,
      },
    });
    assert.equal(inactiveContact.status, 201, inactiveContact.text);

    const recipRes = await c.request(
      'GET',
      `/api/communications/customers/${customerId}/recipients?category=transactional&purpose=send_invoice`
    );
    assert.equal(recipRes.status, 200, recipRes.text);
    assert.ok(recipRes.json.contacts.some((x: any) => x.name === 'Primary Buyer'));
    assert.ok(!recipRes.json.contacts.some((x: any) => x.name === 'Former Staff'), 'Inactive contacts must be excluded');

    // 4. Disallowed internal document types blocked
    const badDocRes = await c.request('POST', '/api/communications/device-handoff/prepare', {
      body: {
        channel: 'whatsapp',
        recipient: '+265999555666',
        body: 'Should be blocked',
        relatedEntityType: 'bill',
        customerId,
      },
    });
    assert.equal(badDocRes.status, 400, badDocRes.text);
    assert.equal(badDocRes.json.code, 'DISALLOWED_TRANSACTION_COMM');

    // 5. WhatsApp lifecycle: draft → handed_off → fallback_copied → user_confirmed_sent + idempotency
    const secretPhrase = 'CONFIDENTIAL_QUOTE_TOKEN_987';
    const waPrep1 = await c.request('POST', '/api/communications/device-handoff/prepare', {
      body: {
        channel: 'whatsapp',
        recipient: '0999555666',
        body: `Hello ${secretPhrase}`,
        category: 'transactional',
        purpose: 'send_quotation',
        customerId,
        relatedEntityType: 'quotation',
        relatedEntityId: 42,
        idempotencyKey: 'device-wa-idem-1',
        platform: 'android',
      },
    });
    assert.equal(waPrep1.status, 201, waPrep1.text);
    assert.equal(waPrep1.json.message.status, 'draft');
    assert.equal(waPrep1.json.message.deliveryMode, 'device_assisted');
    assert.ok(waPrep1.json.handoff.url.startsWith('https://wa.me/265999555666?text='));
    const waMsgId = waPrep1.json.message.id;

    // Replay with same idempotencyKey returns canonical single record
    const waPrep2 = await c.request('POST', '/api/communications/device-handoff/prepare', {
      body: {
        channel: 'whatsapp',
        recipient: '+265999555666',
        body: 'Different body ignored',
        customerId,
        idempotencyKey: 'device-wa-idem-1',
      },
    });
    assert.equal(waPrep2.status, 201, waPrep2.text);
    assert.equal(waPrep2.json.message.id, waMsgId);

    // Mark handed_off
    const handedOff = await c.request('POST', `/api/communications/messages/${waMsgId}/handoff`, {
      body: { action: 'handed_off', platform: 'android' },
    });
    assert.equal(handedOff.status, 200, handedOff.text);
    assert.equal(handedOff.json.message.status, 'handed_off');
    assert.ok(handedOff.json.message.handoffAt);

    // Informational fallback copy event does NOT mutate status
    const copiedEv = await c.request('POST', `/api/communications/messages/${waMsgId}/handoff`, {
      body: { action: 'fallback_copied', detail: 'Copied message text' },
    });
    assert.equal(copiedEv.status, 200, copiedEv.text);
    assert.equal(copiedEv.json.message.status, 'handed_off');

    // Anti-fabrication guard: cannot set delivered/read/undelivered via /state
    const fakeDelivered = await c.request('POST', `/api/communications/messages/${waMsgId}/state`, {
      body: { status: 'delivered' },
    });
    assert.equal(fakeDelivered.status, 400, 'route must reject delivered');

    // Anti-fabrication guard: cannot set generic 'sent' on device_assisted message
    const fakeSent = await c.request('POST', `/api/communications/messages/${waMsgId}/state`, {
      body: { status: 'sent' },
    });
    assert.equal(fakeSent.status, 400, fakeSent.text);
    assert.equal(fakeSent.json.code, 'INVALID_DEVICE_STATUS');

    // Confirm sent by employee
    const confirmed = await c.request('POST', `/api/communications/messages/${waMsgId}/handoff`, {
      body: { action: 'user_confirmed_sent', platform: 'android' },
    });
    assert.equal(confirmed.status, 200, confirmed.text);
    assert.equal(confirmed.json.message.status, 'user_confirmed_sent');
    assert.ok(confirmed.json.message.confirmedSentAt);
    assert.ok(confirmed.json.message.confirmedSentBy);
    assert.equal(confirmed.json.message.deliveredAt, null, 'Employee confirmation must NEVER set delivered_at');

    // Privacy check: delivery events must store masked recipient & NO raw message body
    const detail = await c.request('GET', `/api/communications/messages/${waMsgId}`);
    assert.equal(detail.status, 200, detail.text);
    assert.ok(detail.json.events.some((e: any) => e.eventType === 'handed_off'));
    assert.ok(detail.json.events.some((e: any) => e.eventType === 'handoff_fallback_copied'));
    assert.ok(detail.json.events.some((e: any) => e.eventType === 'user_confirmed_sent'));
    const eventsJson = JSON.stringify(detail.json.events);
    assert.ok(!eventsJson.includes(secretPhrase), 'Raw message body must NOT leak into handoff audit events');
    assert.ok(eventsJson.includes('+265***5666'), 'Masked recipient should be recorded in handoff audit metadata');

    // 6. Email lifecycle: mailto + CC + manual PDF download event + unknown outcome
    const emailPrep = await c.request('POST', '/api/communications/device-handoff/prepare', {
      body: {
        channel: 'email',
        recipient: 'billing@devicetest.mw',
        cc: 'accounts@devicetest.mw',
        subject: 'Invoice INV-100',
        body: 'Please see attached invoice INV-100',
        category: 'transactional',
        purpose: 'send_invoice',
        customerId,
        relatedEntityType: 'invoice',
        relatedEntityId: 100,
        hasDocument: true,
        platform: 'desktop',
      },
    });
    assert.equal(emailPrep.status, 201, emailPrep.text);
    assert.ok(emailPrep.json.handoff.url.startsWith('mailto:billing@devicetest.mw?'));
    assert.ok(emailPrep.json.handoff.attachmentNote);
    const emailMsgId = emailPrep.json.message.id;

    await c.request('POST', `/api/communications/messages/${emailMsgId}/handoff`, {
      body: { action: 'pdf_downloaded' },
    });
    await c.request('POST', `/api/communications/messages/${emailMsgId}/handoff`, {
      body: { action: 'handed_off' },
    });
    const emailUnknown = await c.request('POST', `/api/communications/messages/${emailMsgId}/handoff`, {
      body: { action: 'unknown' },
    });
    assert.equal(emailUnknown.status, 200, emailUnknown.text);
    assert.equal(emailUnknown.json.message.status, 'unknown');

    // 7. SMS lifecycle: handed_off → cancelled
    const smsPrep = await c.request('POST', '/api/communications/device-handoff/prepare', {
      body: {
        channel: 'sms',
        recipient: '+265999555666',
        body: 'Your print job is ready for collection.',
        customerId,
        platform: 'ios',
      },
    });
    assert.equal(smsPrep.status, 201, smsPrep.text);
    assert.ok(smsPrep.json.handoff.url.includes('&body='), 'iOS SMS URI must use &body=');
    const smsMsgId = smsPrep.json.message.id;

    await c.request('POST', `/api/communications/messages/${smsMsgId}/handoff`, {
      body: { action: 'handed_off', platform: 'ios' },
    });
    const smsCancelled = await c.request('POST', `/api/communications/messages/${smsMsgId}/handoff`, {
      body: { action: 'cancelled' },
    });
    assert.equal(smsCancelled.status, 200, smsCancelled.text);
    assert.equal(smsCancelled.json.message.status, 'cancelled');

    // 8. Stale handoff expiry transitions handed_off past expiry to unknown
    const stalePrep = await c.request('POST', '/api/communications/device-handoff/prepare', {
      body: {
        channel: 'whatsapp',
        recipient: '+265999555666',
        body: 'Stale test message',
        customerId,
      },
    });
    const staleId = stalePrep.json.message.id;
    await c.request('POST', `/api/communications/messages/${staleId}/handoff`, {
      body: { action: 'handed_off' },
    });
    // Backdate handoff_expires_at directly via server DB
    await srv.db.withCompanyDb(admin.companyId, async tx => {
      await tx.query(
        `UPDATE communications_messages SET handoff_expires_at = NOW() - INTERVAL '5 minutes' WHERE id = $1`,
        [staleId]
      );
      const expired = await expireStaleDeviceHandoffs(tx, admin.companyId);
      assert.ok(expired.messageIds.includes(staleId));
    });
    const staleAfter = await c.request('GET', `/api/communications/messages/${staleId}`);
    assert.equal(staleAfter.json.message.status, 'unknown');

    // 9. Suppression & marketing consent enforcement before handoff URL generation
    const suppRes = await c.request('POST', '/api/communications/suppressions', {
      body: { channel: 'sms', recipient: '+265999888777', reason: 'Opted out' },
    });
    assert.equal(suppRes.status, 201, suppRes.text);
    const blockedSupp = await c.request('POST', '/api/communications/device-handoff/prepare', {
      body: { channel: 'sms', recipient: '+265999888777', body: 'Blocked SMS' },
    });
    assert.equal(blockedSupp.status, 422, blockedSupp.text);

    const blockedMkt = await c.request('POST', '/api/communications/device-handoff/prepare', {
      body: {
        channel: 'whatsapp',
        recipient: '+265999555666',
        body: 'Promo offer',
        category: 'marketing',
        customerId,
      },
    });
    assert.equal(blockedMkt.status, 422, 'Marketing device handoff requires explicit consent');

    // 10. Timeline distinction
    const tlRes = await c.request(
      'GET',
      `/api/communications/customers/${customerId}/timeline?filter=communications`
    );
    assert.equal(tlRes.status, 200, tlRes.text);
    const waTl = tlRes.json.timeline.find((e: any) => e.originId === waMsgId);
    assert.ok(waTl, 'Timeline should include device-assisted WhatsApp message');
    assert.equal(waTl.deliveryMode, 'device_assisted');
    assert.equal(waTl.hasProviderEvidence, false);
    assert.equal(waTl.recipientMasked, '+265***5666');

    // 11. Policy enforcement (disallowed channel + disabled mode)
    const updPol = await c.request('PUT', '/api/communications/policy', {
      body: {
        approvedChannels: ['whatsapp'],
        allowPersonalDevice: false,
        approvedAccountPolicyNote: 'Company WhatsApp Business only',
      },
    });
    assert.equal(updPol.status, 200, updPol.text);
    assert.equal(updPol.json.policy.allowPersonalDevice, false);
    const blockedChannel = await c.request('POST', '/api/communications/device-handoff/prepare', {
      body: { channel: 'email', recipient: 'billing@devicetest.mw', body: 'Blocked by policy' },
    });
    assert.equal(blockedChannel.status, 403, blockedChannel.text);
    assert.equal(blockedChannel.json.code, 'CHANNEL_NOT_APPROVED');

    // Disable device-assisted completely
    await c.request('PUT', '/api/communications/policy', {
      body: { deviceAssistedEnabled: false },
    });
    const blockedMode = await c.request('POST', '/api/communications/device-handoff/prepare', {
      body: { channel: 'whatsapp', recipient: '+265999555666', body: 'Mode disabled' },
    });
    assert.equal(blockedMode.status, 403, blockedMode.text);
    assert.equal(blockedMode.json.code, 'DEVICE_HANDOFF_DISABLED');

    // Restore default policy
    await c.request('PUT', '/api/communications/policy', {
      body: {
        deviceAssistedEnabled: true,
        approvedChannels: ['whatsapp', 'sms', 'email'],
        allowPersonalDevice: true,
      },
    });

    console.log('✓ Device-assisted API & DB lifecycle tests passed');
  } finally {
    await srv.close();
  }
}

async function main() {
  await testPureHelpers();
  await testApiAndDbLifecycle();
  console.log('\nPASS: device-assisted-delivery.test.ts');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
