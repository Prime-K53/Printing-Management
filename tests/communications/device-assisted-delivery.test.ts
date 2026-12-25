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
import { startTestServer, createCookieClient, loginAdmin } from '../helpers/testServer.ts';
import {
  buildEmailHandoffUrl,
  buildFallbackCopyDetail,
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
  performFallbackCopy,
  validateEmailAddress,
} from '../../src/shared/deviceMessaging.ts';
import { expireStaleDeviceHandoffs } from '../../src/server/services/communicationsService.ts';
import { hashPassword } from '../../src/server/supabaseAuth.ts';

async function testPureHelpers() {
  // WhatsApp E.164 normalization & URL encoding
  const waOk = buildWhatsAppHandoffUrl('0999123456', 'Hello Acme & Co\nInvoice #1', {
    countryContext: { countryCode: 'MW', callingCode: '265' },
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
    countryContext: { countryCode: 'MW', callingCode: '265' },
  });
  assert.equal(waBad.ok, false);

  // SMS platform-aware URI separator & segment warnings
  assert.equal(detectDevicePlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'), 'ios');
  assert.equal(detectDevicePlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8)'), 'android');
  assert.equal(detectDevicePlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'desktop');

  const smsIos = buildSmsHandoffUrl('+265999123456', 'Hello World', {
    countryContext: { countryCode: 'MW', callingCode: '265' },
    platform: 'ios',
  });
  assert.equal(smsIos.ok, true);
  if (smsIos.ok) {
    assert.ok(smsIos.url.startsWith('sms:+265999123456&body=Hello%20World'), smsIos.url);
    assert.equal(smsIos.longMessageWarning, null);
  }

  const smsAndroid = buildSmsHandoffUrl('+265999123456', 'Hello World', {
    countryContext: { countryCode: 'MW', callingCode: '265' },
    platform: 'android',
  });
  assert.equal(smsAndroid.ok, true);
  if (smsAndroid.ok) {
    assert.ok(smsAndroid.url.startsWith('sms:+265999123456?body=Hello%20World'), smsAndroid.url);
  }

  const smsDesktop = buildSmsHandoffUrl('+265999123456', 'A'.repeat(350), {
    countryContext: { countryCode: 'MW', callingCode: '265' },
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
  assert.equal(maskRecipientForAudit('whatsapp', '+265999123456'), '+265***456');
  assert.equal(formatMessageStatusLabel('user_confirmed_sent'), 'User Confirmed Sent');
  assert.equal(formatMessageStatusLabel('handed_off'), 'Handed Off');
  assert.equal(formatMessageStatusLabel('unknown'), 'Unknown');
  assert.equal(formatDeliveryModeLabel('device_assisted'), 'Device-Assisted');
  assert.equal(isProviderEvidenceStatus('delivered'), true);
  assert.equal(isProviderEvidenceStatus('user_confirmed_sent'), false);

  // Fallback copy helper guarantees (clipboard-first, single event, PII-free, no event on failure)
  assert.equal(buildFallbackCopyDetail('message', 'whatsapp'), 'Copied whatsapp message text fallback');
  assert.equal(buildFallbackCopyDetail('recipient', 'email'), 'Copied email recipient fallback');
  assert.equal(buildFallbackCopyDetail('handoff_url', 'sms'), 'Copied sms fallback handoff link');
  assert.equal(buildFallbackCopyDetail('share_link', 'whatsapp'), 'Copied whatsapp protected document link fallback');

  const secretBody = 'SECRET_INVOICE_BODY_42';
  const secretEmail = 'private.person@example.com';
  const recordedPayloads: Array<{ msgId: number; detail: string; action: string }> = [];

  // Successful message copy emits exactly 1 PII-free event
  const msgCopyOk = await performFallbackCopy({
    kind: 'message',
    channel: 'whatsapp',
    text: secretBody,
    messageId: 77,
    platform: 'desktop',
    writeClipboard: async () => undefined,
    recordEvent: async (msgId, p) => {
      recordedPayloads.push({ msgId, detail: p.detail, action: p.action });
    },
  });
  assert.deepEqual(msgCopyOk, { ok: true, auditRecorded: true });
  assert.equal(recordedPayloads.length, 1);
  assert.equal(recordedPayloads[0].action, 'fallback_copied');
  assert.ok(!recordedPayloads[0].detail.includes(secretBody));

  // Successful recipient copy emits exactly 1 PII-free event
  const recCopyOk = await performFallbackCopy({
    kind: 'recipient',
    channel: 'email',
    text: secretEmail,
    messageId: 77,
    platform: 'desktop',
    writeClipboard: async () => undefined,
    recordEvent: async (msgId, p) => {
      recordedPayloads.push({ msgId, detail: p.detail, action: p.action });
    },
  });
  assert.deepEqual(recCopyOk, { ok: true, auditRecorded: true });
  assert.equal(recordedPayloads.length, 2);
  assert.ok(!recordedPayloads[1].detail.includes(secretEmail));

  // Clipboard failure emits NO audit event
  const failCopy = await performFallbackCopy({
    kind: 'message',
    channel: 'sms',
    text: 'Should not audit on failure',
    messageId: 77,
    writeClipboard: async () => {
      throw new Error('NotAllowedError');
    },
    recordEvent: async (msgId, p) => {
      recordedPayloads.push({ msgId, detail: p.detail, action: p.action });
    },
  });
  assert.deepEqual(failCopy, { ok: false, auditRecorded: false });
  assert.equal(recordedPayloads.length, 2, 'Clipboard failure must not emit fallback_copied event');

  // Empty text or missing messageId emits NO audit event
  const emptyCopy = await performFallbackCopy({
    kind: 'recipient',
    channel: 'whatsapp',
    text: '',
    messageId: 77,
    writeClipboard: async () => undefined,
    recordEvent: async (msgId, p) => {
      recordedPayloads.push({ msgId, detail: p.detail, action: p.action });
    },
  });
  assert.deepEqual(emptyCopy, { ok: false, auditRecorded: false });
  const noMsgIdCopy = await performFallbackCopy({
    kind: 'handoff_url',
    channel: 'whatsapp',
    text: 'https://wa.me/265999123456?text=hi',
    messageId: null,
    writeClipboard: async () => undefined,
    recordEvent: async (msgId, p) => {
      recordedPayloads.push({ msgId, detail: p.detail, action: p.action });
    },
  });
  assert.deepEqual(noMsgIdCopy, { ok: true, auditRecorded: false });
  assert.equal(recordedPayloads.length, 2);

  console.log('✓ Pure URL builders, validators, segment estimator, masking, and fallback-copy helpers passed');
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
    assert.ok(eventsJson.includes('+265***666'), 'Masked recipient should be recorded in handoff audit metadata');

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
    const companyId = Number(stalePrep.json.message.companyId);
    assert.ok(Number.isFinite(companyId) && companyId > 0, 'Expected valid companyId on message');
    await srv.db.withCompanyDb(companyId, async tx => {
      await tx.query(
        `UPDATE communications_messages SET handoff_expires_at = NOW() - INTERVAL '5 minutes' WHERE id = $1`,
        [staleId]
      );
      const expired = await expireStaleDeviceHandoffs(tx, companyId);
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
    const waTl = tlRes.json.timeline.find((e: any) => e.originalId === waMsgId);
    assert.ok(waTl, 'Timeline should include device-assisted WhatsApp message');
    assert.equal(waTl.deliveryMode, 'device_assisted');
    assert.equal(waTl.hasProviderEvidence, false);
    assert.equal(waTl.recipientMasked, '+265***666');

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
    // Verify policy update wrote an immutable audit_log record
    await srv.db.withCompanyDb(companyId, async tx => {
      const auditRes = await tx.query<{ action: string }>(
        `SELECT action FROM audit_log WHERE company_id = $1 AND action = 'communications.policy.updated' LIMIT 1`,
        [companyId]
      );
      assert.equal(auditRes.rows.length, 1, 'Expected audit_log entry for communications.policy.updated');
    });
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

    // 12. Hardening regression: immutable employee confirmation attribution,
    //     same-user idempotency, cross-user 409, concurrent confirmation race,
    //     and fallback-copy auditing without status mutation
    const admin2Hash = await hashPassword('SecondAdmin#2026!');
    let admin1Id = 0;
    let admin2Id = 0;
    await srv.db.withSystemDb(async tx => {
      const a1 = await tx.query<{ id: number }>(
        `SELECT id FROM users WHERE LOWER(username) = 'admin' LIMIT 1`
      );
      admin1Id = Number(a1.rows[0].id);
      const a2 = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('admin_second', 'admin2@devicetest.mw', 'Second Admin', $1, TRUE)
         RETURNING id`,
        [admin2Hash]
      );
      admin2Id = Number(a2.rows[0].id);
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active)
         VALUES ($1, $2, 'Administrator', TRUE, TRUE)`,
        [companyId, admin2Id]
      );
    });
    const admin2 = createCookieClient(srv.baseUrl);
    const a2Login = await admin2.request('POST', '/api/auth/login', {
      body: { identifier: 'admin_second', password: 'SecondAdmin#2026!' },
    });
    assert.equal(a2Login.status, 200, a2Login.text);

    // Prepare message and hand off
    const attrPrep = await c.request('POST', '/api/communications/device-handoff/prepare', {
      body: {
        channel: 'whatsapp',
        recipient: '+265999555666',
        body: 'HARDENING_BODY_SECRET_123',
        category: 'transactional',
        purpose: 'send_invoice',
        customerId,
      },
    });
    assert.equal(attrPrep.status, 201, attrPrep.text);
    const attrMsgId = Number(attrPrep.json.message.id);
    await c.request('POST', `/api/communications/messages/${attrMsgId}/handoff`, {
      body: { action: 'handed_off', platform: 'desktop' },
    });

    // Successful message-text & recipient copies via performFallbackCopy produce 1 event each & preserve status
    const liveMsgCopy = await performFallbackCopy({
      kind: 'message',
      channel: 'whatsapp',
      text: 'HARDENING_BODY_SECRET_123',
      messageId: attrMsgId,
      platform: 'desktop',
      writeClipboard: async () => undefined,
      recordEvent: (msgId, payload) =>
        c.request('POST', `/api/communications/messages/${msgId}/handoff`, { body: payload }),
    });
    assert.deepEqual(liveMsgCopy, { ok: true, auditRecorded: true });

    const liveRecipCopy = await performFallbackCopy({
      kind: 'recipient',
      channel: 'whatsapp',
      text: '+265999555666',
      messageId: attrMsgId,
      platform: 'desktop',
      writeClipboard: async () => undefined,
      recordEvent: (msgId, payload) =>
        c.request('POST', `/api/communications/messages/${msgId}/handoff`, { body: payload }),
    });
    assert.deepEqual(liveRecipCopy, { ok: true, auditRecorded: true });

    // Simulated clipboard failure emits NO audit event
    const liveFailCopy = await performFallbackCopy({
      kind: 'message',
      channel: 'whatsapp',
      text: 'HARDENING_BODY_SECRET_123',
      messageId: attrMsgId,
      platform: 'desktop',
      writeClipboard: async () => {
        throw new Error('Clipboard denied');
      },
      recordEvent: (msgId, payload) =>
        c.request('POST', `/api/communications/messages/${msgId}/handoff`, { body: payload }),
    });
    assert.deepEqual(liveFailCopy, { ok: false, auditRecorded: false });

    const attrAfterCopies = await c.request('GET', `/api/communications/messages/${attrMsgId}`);
    assert.equal(attrAfterCopies.json.message.status, 'handed_off', 'Fallback copies must not change status');
    const copyEvents = attrAfterCopies.json.events.filter((e: any) => e.eventType === 'handoff_fallback_copied');
    assert.equal(copyEvents.length, 2, 'Expected exactly 2 handoff_fallback_copied events (1 msg, 1 recipient, 0 on fail)');
    assert.ok(!JSON.stringify(copyEvents).includes('HARDENING_BODY_SECRET_123'), 'No message body in copy audit events');
    assert.ok(!JSON.stringify(copyEvents).includes('+265999555666'), 'No unmasked recipient PII in copy audit events');

    // First confirmation by admin1
    const firstConf = await c.request('POST', `/api/communications/messages/${attrMsgId}/handoff`, {
      body: { action: 'user_confirmed_sent', platform: 'desktop' },
    });
    assert.equal(firstConf.status, 200, firstConf.text);
    assert.equal(Number(firstConf.json.message.confirmedSentBy), admin1Id);
    const origConfirmedAt = firstConf.json.message.confirmedSentAt;
    assert.ok(origConfirmedAt);
    assert.equal(firstConf.json.message.deliveredAt, null);

    // Same-employee repeated confirmation is idempotent (no new timestamp, no duplicate event)
    await new Promise(r => setTimeout(r, 25));
    const repeatConf = await c.request('POST', `/api/communications/messages/${attrMsgId}/handoff`, {
      body: { action: 'user_confirmed_sent', platform: 'desktop' },
    });
    assert.equal(repeatConf.status, 200, repeatConf.text);
    assert.equal(Number(repeatConf.json.message.confirmedSentBy), admin1Id);
    assert.equal(repeatConf.json.message.confirmedSentAt, origConfirmedAt);
    assert.equal(repeatConf.json.message.deliveredAt, null);

    // Different authorized employee CANNOT overwrite original confirmation
    const crossUserConf = await admin2.request('POST', `/api/communications/messages/${attrMsgId}/handoff`, {
      body: { action: 'user_confirmed_sent', platform: 'desktop' },
    });
    assert.equal(crossUserConf.status, 409, `Expected 409 on cross-user overwrite, got ${crossUserConf.status}: ${crossUserConf.text}`);
    assert.equal(crossUserConf.json.code, 'CONFIRMATION_ALREADY_RECORDED');

    // Non-confirmation actions cannot regress an already-confirmed message
    for (const regressAction of ['handed_off', 'cancelled', 'unknown']) {
      const regRes = await c.request('POST', `/api/communications/messages/${attrMsgId}/handoff`, {
        body: { action: regressAction },
      });
      assert.equal(regRes.status, 409, `Expected 409 regressing confirmed message via ${regressAction}, got ${regRes.status}`);
    }

    const attrFinal = await c.request('GET', `/api/communications/messages/${attrMsgId}`);
    assert.equal(attrFinal.json.message.status, 'user_confirmed_sent');
    assert.equal(Number(attrFinal.json.message.confirmedSentBy), admin1Id);
    assert.equal(attrFinal.json.message.confirmedSentAt, origConfirmedAt);
    assert.equal(attrFinal.json.message.deliveredAt, null);
    assert.equal(
      attrFinal.json.events.filter((e: any) => e.eventType === 'user_confirmed_sent').length,
      1,
      'Must emit exactly 1 user_confirmed_sent event across idempotent repeat and rejected cross-user attempts'
    );

    // Concurrent confirmation race by two different authorized admins
    const racePrep = await c.request('POST', '/api/communications/device-handoff/prepare', {
      body: {
        channel: 'sms',
        recipient: '+265999555666',
        body: 'Concurrent confirmation race test',
        category: 'transactional',
        purpose: 'send_invoice',
        customerId,
      },
    });
    const raceMsgId = Number(racePrep.json.message.id);
    await c.request('POST', `/api/communications/messages/${raceMsgId}/handoff`, {
      body: { action: 'handed_off', platform: 'desktop' },
    });

    const [r1, r2] = await Promise.all([
      c.request('POST', `/api/communications/messages/${raceMsgId}/handoff`, {
        body: { action: 'user_confirmed_sent', platform: 'desktop' },
      }),
      admin2.request('POST', `/api/communications/messages/${raceMsgId}/handoff`, {
        body: { action: 'user_confirmed_sent', platform: 'desktop' },
      }),
    ]);
    const raceStatuses = [r1.status, r2.status].sort();
    assert.deepEqual(raceStatuses, [200, 409], `Expected exactly one 200 and one 409 under concurrency, got ${JSON.stringify(raceStatuses)}`);
    const winnerId = r1.status === 200 ? admin1Id : admin2Id;
    const loserRes = r1.status === 409 ? r1 : r2;
    assert.equal(loserRes.json.code, 'CONFIRMATION_ALREADY_RECORDED');

    const raceFinal = await c.request('GET', `/api/communications/messages/${raceMsgId}`);
    assert.equal(raceFinal.json.message.status, 'user_confirmed_sent');
    assert.equal(Number(raceFinal.json.message.confirmedSentBy), winnerId);
    assert.ok(raceFinal.json.message.confirmedSentAt);
    assert.equal(raceFinal.json.message.deliveredAt, null);
    assert.equal(
      raceFinal.json.events.filter((e: any) => e.eventType === 'user_confirmed_sent').length,
      1,
      'Concurrent confirmations must produce strictly 1 user_confirmed_sent event'
    );

    console.log('✓ Device-assisted API & DB lifecycle + hardening regression tests passed');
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
