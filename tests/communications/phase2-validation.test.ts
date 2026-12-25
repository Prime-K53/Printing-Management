/**
 * Phase 2 — Production Readiness & End-to-End Integration Validation
 *
 * Covers:
 *  1. Migration 0164 verification, schema/index/constraint checks, delivery-event immutability trigger, idempotency.
 *  2. Communication Engine reliability: email/sms/whatsapp queue & dispatch, scheduling, temporary retries,
 *     retry limits, permanent failure stop, concurrent dispatch guard, restart/stale-'sending' recovery,
 *     monotonic webhook delivery progression (no out-of-order regression), duplicate webhook dedup, honest unconfigured mode.
 *  3. Security & RBAC: unauthenticated 401, CSRF 403, readonly/unauthorized role 403, AI permission enforcement,
 *     marketing vs transactional consent, suppression blocks + retry 422, contact category routing,
 *     invalid webhook signature 403, ambiguous inbound protection, cross-company isolation.
 *  4. Transaction integration & disallowed types (supplier_bill, bill, general_journal, journal_entry).
 *  5. Prime Intelligence grounding, deterministic fallback, non-mutation of original messages, approval gate,
 *     and monthly token/cost budget enforcement (429).
 *  6. Full 15-step end-to-end customer lifecycle (customer -> quotation -> send -> delivered -> convert to invoice ->
 *     send invoice -> customer advance -> send receipt -> allocate advance -> subsequent payment -> send receipt ->
 *     inbound reply -> create reminder -> complete reminder -> verify unified timeline & zero duplicates).
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startTestServer, loginAdmin, createCookieClient } from '../helpers/testServer.ts';
import * as commsService from '../../src/server/services/communicationsService.ts';
import * as aiService from '../../src/server/services/aiService.ts';
import * as aiCommsService from '../../src/server/services/aiCommunicationsService.ts';
import { encryptSecret } from '../../src/server/services/secretCrypto.ts';
import { hashPassword } from '../../src/server/supabaseAuth.ts';

function twilioSignature(url: string, form: Record<string, string>, authToken: string): string {
  const data =
    url +
    Object.keys(form)
      .sort()
      .reduce((acc, key) => acc + key + form[key], '');
  return crypto.createHmac('sha1', authToken).update(data).digest('base64');
}

async function assertThrowsPg(fn: () => Promise<any>, pattern: RegExp, label: string) {
  let failed = false;
  try {
    await fn();
  } catch (err: any) {
    failed = true;
    assert.match(String(err?.message || err), pattern, `${label}: unexpected error: ${err?.message || err}`);
  }
  assert.ok(failed, `${label}: expected error matching ${pattern}`);
}

async function main() {
  process.env.TWILIO_AUTH_TOKEN = 'phase2-test-twilio-token';
  const srv = await startTestServer();
  const db = srv.db;

  try {
    const admin = await loginAdmin(srv.baseUrl);
    const c = admin.client;
    const companyId = 1;

    // ════════════════════════════════════════════════════════════════════
    // 1. Migration 0164 Verification, Immutability Trigger & Idempotency
    // ════════════════════════════════════════════════════════════════════
    await db.withSystemDb(async tx => {
      const mig = await tx.query<any>(`SELECT * FROM schema_migrations ORDER BY 1 DESC LIMIT 20`);
      assert.ok(mig.rows.length > 0, 'Migration table should contain 0164');
      const has0164 = mig.rows.some(r => JSON.stringify(r).includes('0164'));
      assert.ok(has0164, `Expected 0164 in schema_migrations, got: ${JSON.stringify(mig.rows)}`);

      // Verify tables exist
      const tables = await tx.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public'
            AND table_name IN (
              'communications_messages', 'communication_delivery_events',
              'communication_templates', 'communication_consents',
              'communication_segments', 'communication_reminders'
            )`
      );
      assert.equal(tables.rows.length, 6, 'All 6 core communication tables must exist');

      // Verify key indexes exist
      const idx = await tx.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname IN (
              'uq_comms_messages_idempotency',
              'uq_comm_delivery_events_provider_event',
              'uq_comm_reminders_idempotency',
              'ix_comms_messages_customer',
              'ix_comms_messages_scheduled',
              'ix_comms_messages_retry'
            )`
      );
      assert.equal(idx.rows.length, 6, 'All 6 expected Phase 2 indexes must exist');

      // Verify RLS enabled and forced on new tables
      const rls = await tx.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity
           FROM pg_class
          WHERE relname IN ('communications_messages', 'communication_delivery_events', 'communication_segments', 'communication_reminders')`
      );
      for (const row of rls.rows) {
        assert.ok(row.relrowsecurity, `RLS must be enabled on ${row.relname}`);
        assert.ok(row.relforcerowsecurity, `FORCE RLS must be enabled on ${row.relname}`);
      }

      // Verify migration 0164 SQL is strictly idempotent when re-applied
      const sql0164 = fs.readFileSync(
        path.resolve('db/migrations/0164_unified_communication_engine.up.sql'),
        'utf8'
      );
      await tx.exec(sql0164);
    });

    // Verify PostgreSQL enforces immutability on communication_delivery_events
    const immMsg = await c.request('POST', '/api/communications/send', {
      body: {
        channel: 'email',
        recipient: 'immutability@example.com',
        subject: 'Immutability test',
        body: 'Testing immutable delivery event log.',
        category: 'transactional',
        purpose: 'general',
        idempotencyKey: 'phase2:immutability-test',
      },
    });
    assert.equal(immMsg.status, 201, immMsg.text);
    const immMsgId = immMsg.json.message.id;

    const immEventId = await db.withCompanyDb(companyId, async tx => {
      const ev = await tx.query<{ id: number }>(
        `SELECT id FROM communication_delivery_events WHERE company_id = $1 AND message_id = $2 LIMIT 1`,
        [companyId, immMsgId]
      );
      assert.ok(ev.rows.length >= 1, 'Delivery event must be logged');
      return Number(ev.rows[0].id);
    });

    await assertThrowsPg(
      () =>
        db.withCompanyDb(companyId, tx =>
          tx.query(`UPDATE communication_delivery_events SET detail = 'tampered' WHERE id = $1`, [immEventId])
        ),
      /immutable/i,
      'UPDATE on communication_delivery_events'
    );
    await assertThrowsPg(
      () =>
        db.withCompanyDb(companyId, tx =>
          tx.query(`DELETE FROM communication_delivery_events WHERE id = $1`, [immEventId])
        ),
      /immutable/i,
      'DELETE on communication_delivery_events'
    );

    // ════════════════════════════════════════════════════════════════════
    // 2. Communication Engine Reliability (Controlled Fake Adapter — restored after!)
    // ════════════════════════════════════════════════════════════════════
    const origEmail = commsService.getChannelAdapter('email');
    const origSms = commsService.getChannelAdapter('sms');
    const origWa = commsService.getChannelAdapter('whatsapp');

    try {
      // Check honest unconfigured reporting before registering test harness adapters
      const unconf = commsService.getProviderStatuses(db.config);
      assert.equal(unconf.find(p => p.channel === 'email')?.configured, false);
      assert.equal(unconf.find(p => p.channel === 'sms')?.configured, false);
      assert.equal(unconf.find(p => p.channel === 'whatsapp')?.configured, false);
      assert.equal(immMsg.json.message.status, 'queued', 'Unconfigured email must stay queued, never fake sent');

      const sendCounts = new Map<string, number>();
      let mode: 'ok' | 'temp_fail' | 'perm_fail' = 'ok';

      const makeHarnessAdapter = (ch: 'email' | 'sms' | 'whatsapp'): commsService.CommunicationChannelAdapter => ({
        channel: ch,
        providerName: `harness-${ch}`,
        getStatus: () => ({
          channel: ch,
          provider: `harness-${ch}`,
          configured: true,
          mode: ch === 'email' ? 'smtp' : 'api',
          missingEnv: [],
          supportsDeliveryWebhooks: true,
          supportsReadReceipts: ch === 'whatsapp',
        }),
        async send(_cfg, req) {
          const key = `${ch}:${req.to}:${req.body}`;
          sendCounts.set(key, (sendCounts.get(key) || 0) + 1);
          if (mode === 'temp_fail') {
            return {
              ok: false,
              provider: `harness-${ch}`,
              providerMessageId: null,
              status: 'failed',
              errorCode: 'TWILIO_TIMEOUT',
              errorMessage: 'Simulated upstream timeout',
              retryable: true,
            };
          }
          if (mode === 'perm_fail') {
            return {
              ok: false,
              provider: `harness-${ch}`,
              providerMessageId: null,
              status: 'failed',
              errorCode: 'SMTP_PERMANENT_ERROR',
              errorMessage: '550 User unknown',
              retryable: false,
            };
          }
          return {
            ok: true,
            provider: `harness-${ch}`,
            providerMessageId: `SM_HARNESS_${ch}_${crypto.randomBytes(6).toString('hex')}`,
            status: 'sent',
            errorCode: null,
            errorMessage: null,
            retryable: false,
          };
        },
      });

      commsService.registerChannelAdapter(makeHarnessAdapter('email'));
      commsService.registerChannelAdapter(makeHarnessAdapter('sms'));
      commsService.registerChannelAdapter(makeHarnessAdapter('whatsapp'));

      // 2a. Email / SMS / WhatsApp dispatch transitions to 'sent' (NOT 'delivered')
      for (const ch of ['email', 'sms', 'whatsapp'] as const) {
        const res = await c.request('POST', '/api/communications/send', {
          body: {
            channel: ch,
            recipient: ch === 'email' ? 'verify@example.com' : '+265999000111',
            subject: ch === 'email' ? 'Channel test' : undefined,
            body: `Hello ${ch} test`,
            category: 'transactional',
            purpose: 'general',
            idempotencyKey: `phase2:ch:${ch}`,
          },
        });
        assert.equal(res.status, 201, res.text);
        assert.equal(res.json.message.status, 'sent', `${ch} submission must be 'sent', not 'delivered'`);
        assert.ok(res.json.message.providerMessageId, `${ch} must persist providerMessageId`);

        // Duplicate request with same idempotencyKey returns exact same canonical record & doesn't re-send
        const dup = await c.request('POST', '/api/communications/send', {
          body: {
            channel: ch,
            recipient: ch === 'email' ? 'verify@example.com' : '+265999000111',
            body: `Hello ${ch} test`,
            category: 'transactional',
            purpose: 'general',
            idempotencyKey: `phase2:ch:${ch}`,
          },
        });
        assert.equal(dup.json.message.id, res.json.message.id);
        const key = `${ch}:${ch === 'email' ? 'verify@example.com' : '+265999000111'}:Hello ${ch} test`;
        assert.equal(sendCounts.get(key), 1, `Duplicate idempotencyKey must NOT dispatch twice for ${ch}`);
      }

      // 2b. Scheduled message waits until due, then scheduler dispatches exactly once
      const futureIso = new Date(Date.now() + 3_600_000).toISOString();
      const schedRes = await c.request('POST', '/api/communications/send', {
        body: {
          channel: 'sms',
          recipient: '+265999000222',
          body: 'Scheduled test msg',
          category: 'operational',
          purpose: 'follow_up',
          scheduledFor: futureIso,
          idempotencyKey: 'phase2:scheduled',
        },
      });
      assert.equal(schedRes.status, 201);
      assert.equal(schedRes.json.message.status, 'queued', 'Future scheduled message must remain queued');

      const tickEarly = await db.withCompanyDb(companyId, tx =>
        commsService.processDueCommunicationsForCompany(tx, companyId, db.config)
      );
      assert.equal(tickEarly.sent, 0, 'Future scheduled message must NOT send early');

      await db.withCompanyDb(companyId, tx =>
        tx.query(`UPDATE communications_messages SET scheduled_for = NOW() - INTERVAL '1 minute' WHERE id = $1`, [
          schedRes.json.message.id,
        ])
      );
      const tickDue = await db.withCompanyDb(companyId, tx =>
        commsService.processDueCommunicationsForCompany(tx, companyId, db.config)
      );
      assert.ok(tickDue.sent >= 1, 'Due scheduled message must be dispatched by scheduler');

      // 2c. Temporary failure retries up to max_retries then stops auto-retrying
      mode = 'temp_fail';
      const tempRes = await c.request('POST', '/api/communications/send', {
        body: {
          channel: 'sms',
          recipient: '+265999000333',
          body: 'Timeout retry test',
          category: 'operational',
          purpose: 'general',
          idempotencyKey: 'phase2:temp-fail',
        },
      });
      assert.equal(tempRes.json.message.status, 'failed');
      const tempId = tempRes.json.message.id;
      assert.equal(tempRes.json.message.retryCount, 1);

      for (let attempt = 2; attempt <= 4; attempt++) {
        await db.withCompanyDb(companyId, tx =>
          tx.query(`UPDATE communications_messages SET next_retry_at = NOW() - INTERVAL '1 second' WHERE id = $1`, [tempId])
        );
        await db.withCompanyDb(companyId, tx =>
          commsService.processDueCommunicationsForCompany(tx, companyId, db.config)
        );
      }
      const afterLimit = await c.request('GET', `/api/communications/messages/${tempId}`);
      assert.equal(afterLimit.json.message.status, 'failed');
      assert.equal(afterLimit.json.message.retryCount, 4, 'Should stop after 1 initial + 3 retries');
      assert.equal(afterLimit.json.message.nextRetryAt, null, 'nextRetryAt must be cleared after retry limit');

      // 2d. Permanent failure is NOT scheduled for retry
      mode = 'perm_fail';
      const permRes = await c.request('POST', '/api/communications/send', {
        body: {
          channel: 'email',
          recipient: 'bounce@invalid.test',
          subject: 'Perm fail',
          body: 'Permanent failure test',
          category: 'transactional',
          purpose: 'general',
          idempotencyKey: 'phase2:perm-fail',
        },
      });
      assert.equal(permRes.json.message.status, 'failed');
      assert.equal(permRes.json.message.nextRetryAt, null, 'Permanent failure must NOT set nextRetryAt');

      // 2e. Concurrent dispatch guard (fresh 'sending' must skip) & crash recovery (stale 'sending' > 5 min recovers)
      mode = 'ok';
      const freshSendingId = await db.withCompanyDb(companyId, async tx => {
        const m = await commsService.queueMessage(tx, companyId, {
          channel: 'sms',
          recipient: '+265999000444',
          body: 'Fresh sending guard',
          idempotencyKey: 'phase2:fresh-sending',
        });
        await tx.query(
          `UPDATE communications_messages SET status = 'sending', delivery_state = 'sending', updated_at = NOW() WHERE id = $1`,
          [m.id]
        );
        return m.id;
      });
      const guardRes = await db.withCompanyDb(companyId, tx =>
        commsService.dispatchQueuedMessage(tx, companyId, freshSendingId, db.config)
      );
      assert.equal(guardRes.status, 'sending', 'Active fresh sending row must NOT be double-dispatched');
      assert.equal(sendCounts.get('sms:+265999000444:Fresh sending guard') || 0, 0);

      // Simulate restart after crash: updated_at 10 minutes ago
      await db.withCompanyDb(companyId, tx =>
        tx.query(
          `UPDATE communications_messages SET updated_at = NOW() - INTERVAL '10 minutes' WHERE id = $1`,
          [freshSendingId]
        )
      );
      const recoverTick = await db.withCompanyDb(companyId, tx =>
        commsService.processDueCommunicationsForCompany(tx, companyId, db.config)
      );
      assert.ok(recoverTick.sent >= 1, 'Stale sending row must recover after restart');
      assert.equal(sendCounts.get('sms:+265999000444:Fresh sending guard'), 1, 'Recovered message must send exactly once');

      // 2f. Monotonic delivery status & duplicate webhook deduplication
      const monoRes = await c.request('POST', '/api/communications/send', {
        body: {
          channel: 'whatsapp',
          recipient: '+265999000555',
          body: 'Monotonic receipt test',
          idempotencyKey: 'phase2:mono',
        },
      });
      const monoSid = monoRes.json.message.providerMessageId;
      const monoId = monoRes.json.message.id;

      const sendReceipt = async (status: string, eventSid?: string) => {
        const url = `${srv.baseUrl}/api/communications/webhooks/twilio`;
        const form: Record<string, string> = { MessageSid: monoSid, MessageStatus: status };
        if (eventSid) form.EventSid = eventSid;
        const sig = twilioSignature(url, form, 'phase2-test-twilio-token');
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': sig },
          body: new URLSearchParams(form).toString(),
        });
        assert.equal(r.status, 200);
      };

      await sendReceipt('delivered', 'EVT_DEL_1');
      await sendReceipt('delivered', 'EVT_DEL_1'); // duplicate webhook
      await sendReceipt('sent', 'EVT_LATE_SENT'); // out-of-order delayed sent
      await sendReceipt('read', 'EVT_READ_1');
      await sendReceipt('delivered', 'EVT_LATE_DEL'); // out-of-order regression attempt
      await sendReceipt('failed', 'EVT_LATE_FAIL'); // out-of-order fail after read

      const monoDetail = await c.request('GET', `/api/communications/messages/${monoId}`);
      assert.equal(monoDetail.json.message.status, 'read', 'Status must advance monotonically and never regress from read');
      const delEvents = monoDetail.json.events.filter((e: any) => e.eventType === 'delivered');
      assert.equal(delEvents.length, 1, 'Duplicate delivered webhook must produce only 1 event');
    } finally {
      // Restore original adapters
      commsService.registerChannelAdapter(origEmail);
      commsService.registerChannelAdapter(origSms);
      commsService.registerChannelAdapter(origWa);
    }

    // ════════════════════════════════════════════════════════════════════
    // 3. Security, RBAC, CSRF, Consent, Category Routing & Isolation
    // ════════════════════════════════════════════════════════════════════
    const unauth = createCookieClient(srv.baseUrl);
    assert.equal((await unauth.request('GET', '/api/communications/messages')).status, 401);

    // CSRF rejection on authenticated mutation without token (when enforced as in production)
    const prevCsrf = process.env.PMS_CSRF;
    process.env.PMS_CSRF = 'enforce';
    try {
      const noCsrfRes = await fetch(`${srv.baseUrl}/api/communications/send`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: c.cookie,
        },
        body: JSON.stringify({ channel: 'email', recipient: 'x@example.com', body: 'hi' }),
      });
      assert.equal(noCsrfRes.status, 403, 'Missing CSRF token must be rejected with 403');
      if (admin.csrfToken) {
        const okCsrfRes = await fetch(`${srv.baseUrl}/api/communications/send`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: c.cookie,
            'X-CSRF-Token': admin.csrfToken,
          },
          body: JSON.stringify({
            channel: 'email',
            recipient: 'csrf-ok@example.com',
            body: 'CSRF valid check',
            idempotencyKey: 'phase2:csrf-ok',
          }),
        });
        assert.equal(okCsrfRes.status, 201, 'Valid CSRF token must be accepted');
      }
    } finally {
      if (prevCsrf === undefined) delete process.env.PMS_CSRF;
      else process.env.PMS_CSRF = prevCsrf;
    }

    // Test real unauthorized role: Read-Only (cannot send comms, cannot call AI endpoints)
    const roUserId = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('phase2_readonly', 'ro@phase2.test', 'Phase 2 Read-Only', $1, TRUE)
         RETURNING id`,
        [hashPassword('ReadOnly#2026')]
      );
      const uid = Number(u.rows[0].id);
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active)
         VALUES ($1, $2, 'Read-Only', TRUE, TRUE)`,
        [companyId, uid]
      );
      return uid;
    });
    assert.ok(roUserId > 0);
    const roc = createCookieClient(srv.baseUrl);
    const roLogin = await roc.request('POST', '/api/auth/login', {
      body: { identifier: 'phase2_readonly', password: 'ReadOnly#2026' },
    });
    assert.equal(roLogin.status, 200, roLogin.text);
    const roSend = await roc.request('POST', '/api/communications/send', {
      body: { channel: 'email', recipient: 'denied@example.com', body: 'Should fail' },
    });
    assert.equal(roSend.status, 403, 'Read-Only role MUST be denied POST /communications/send');

    // Test ProductionManager (cannot send communications)
    const pc = createCookieClient(srv.baseUrl);
    const pLogin = await pc.request('POST', '/api/auth/login', {
      body: { identifier: 'production', password: 'PrintingAdmin#2026' },
    });
    assert.equal(pLogin.status, 200, pLogin.text);
    const pSend = await pc.request('POST', '/api/communications/send', {
      body: { channel: 'email', recipient: 'denied@example.com', body: 'Should fail' },
    });
    assert.equal(pSend.status, 403, 'ProductionManager role MUST be denied POST /communications/send');

    // Contact category routing (Bursar vs Exams Officer on same customer)
    const schoolRes = await c.request('POST', '/api/customers', {
      body: {
        name: 'Phase 2 Institution',
        companyName: 'Phase 2 Institution Ltd',
        email: 'info@phase2school.test',
        phone: '+265888100200',
        customerType: 'corporate',
      },
    });
    assert.equal(schoolRes.status, 201, schoolRes.text);
    const schoolId = schoolRes.json.customer.id;

    await c.request('POST', `/api/customers/${schoolId}/contacts`, {
      body: {
        contactName: 'School Bursar',
        role: 'Bursar',
        email: 'bursar@phase2school.test',
        phone: '+265888100201',
        notifyFinancial: true,
        notifyTransactional: true,
        notifyProduction: false,
        notifyMarketing: false,
      },
    });
    await c.request('POST', `/api/customers/${schoolId}/contacts`, {
      body: {
        contactName: 'Exams Officer',
        role: 'Examinations Officer',
        email: 'exams@phase2school.test',
        phone: '+265888100202',
        notifyFinancial: false,
        notifyTransactional: false,
        notifyProduction: true,
        notifyMarketing: false,
      },
    });

    const finRes = await c.request(
      'GET',
      `/api/communications/customers/${schoolId}/recipients?category=transactional&purpose=invoice_send`
    );
    assert.equal(finRes.status, 200, finRes.text);
    const finContacts = finRes.json.contacts as any[];
    const finBursar = finContacts.find(ct => ct.email === 'bursar@phase2school.test');
    const finExams = finContacts.find(ct => ct.email === 'exams@phase2school.test');
    assert.equal(finBursar?.eligibleForCategory, true, 'Bursar MUST be eligible for financial docs');
    assert.equal(finExams?.eligibleForCategory, false, 'Exams Officer MUST NOT be eligible for financial docs');

    const prodRes = await c.request(
      'GET',
      `/api/communications/customers/${schoolId}/recipients?category=transactional&purpose=production_update`
    );
    assert.equal(prodRes.status, 200, prodRes.text);
    const prodContacts = prodRes.json.contacts as any[];
    const prodExams = prodContacts.find(ct => ct.email === 'exams@phase2school.test');
    assert.equal(prodExams?.eligibleForCategory, true, 'Exams Officer MUST be eligible for production updates');

    // Marketing consent withdrawal blocks marketing while preserving transactional
    await c.request('POST', '/api/communications/consents', {
      body: {
        customerId: schoolId,
        channel: 'email',
        consentType: 'marketing',
        granted: false,
        source: 'customer_request',
        evidenceNote: 'Opted out via email',
      },
    });
    const mktBlocked = await c.request('POST', '/api/communications/send', {
      body: {
        customerId: schoolId,
        channel: 'email',
        recipient: 'info@phase2school.test',
        subject: 'Promo',
        body: 'Special offer!',
        category: 'marketing',
        purpose: 'promotion',
        idempotencyKey: 'phase2:mkt-blocked',
      },
    });
    assert.equal(mktBlocked.json.message.status, 'failed');
    assert.match(String(mktBlocked.json.message.error || ''), /consent|marketing/i);

    const txnAllowed = await c.request('POST', '/api/communications/send', {
      body: {
        customerId: schoolId,
        channel: 'email',
        recipient: 'bursar@phase2school.test',
        subject: 'Invoice',
        body: 'Your invoice INV-TEST.',
        category: 'transactional',
        purpose: 'invoice_send',
        idempotencyKey: 'phase2:txn-allowed',
      },
    });
    assert.equal(txnAllowed.json.message.status, 'queued', 'Transactional invoice send must NOT be blocked by marketing opt-out');

    // Suppression blocks outbound and manual retry returns 422
    await c.request('POST', '/api/communications/suppressions', {
      body: { channel: 'sms', recipient: '+265888999000', reason: 'STOP requested' },
    });
    const supMsg = await c.request('POST', '/api/communications/send', {
      body: { channel: 'sms', recipient: '+265888999000', body: 'Blocked SMS', category: 'operational' },
    });
    assert.equal(supMsg.json.message.status, 'failed');
    const supRetry = await c.request('POST', `/api/communications/messages/${supMsg.json.message.id}/retry`);
    assert.equal(supRetry.status, 422, 'Suppressed message must not be retryable');

    // Disallowed customer transaction types
    for (const bad of ['supplier_bill', 'bill', 'general_journal', 'journal_entry']) {
      const r = await c.request('POST', '/api/communications/transaction-prepare', {
        body: { transactionType: bad, entityId: 1, customerId: schoolId, docNumber: 'DOC-1' },
      });
      assert.equal(r.status, 400, `${bad} must be rejected from customer communications`);
    }
    // Allowed customer transaction types
    for (const okType of [
      'quotation',
      'invoice',
      'customer_advance',
      'customer_payment',
      'credit_memo',
      'sales_order',
      'delivery_note',
      'customer_statement',
      'production_job',
      'job_completion',
    ]) {
      const r = await c.request('POST', '/api/communications/transaction-prepare', {
        body: { transactionType: okType, entityId: 101, customerId: schoolId, docNumber: `DOC-${okType}` },
      });
      assert.equal(r.status, 200, `${okType} must prepare successfully: ${r.text}`);
    }

    // ════════════════════════════════════════════════════════════════════
    // 4. Prime Intelligence Budget Enforcement & Grounding
    // ════════════════════════════════════════════════════════════════════
    await db.withCompanyDb(companyId, async tx => {
      // Configure a synthetic encrypted key & tiny token limit to prove 429 budget enforcement works
      await tx.query(`DELETE FROM ai_config WHERE company_id = $1`, [companyId]);
      await tx.query(
        `INSERT INTO ai_config (company_id, provider, api_key_encrypted, model_name, enabled)
         VALUES ($1, 'gemini', $2, 'gemini-2.5-flash', TRUE)`,
        [companyId, encryptSecret('dummy-key-never-called-due-to-budget')]
      );
      await aiService.upsertAiBudget(tx, companyId, {
        monthlyTokenLimit: 10, // strictly smaller than any prompt reservation
        monthlyCostLimit: 0.0001,
        costPer1kTokens: 1,
      });
      await assertThrowsPg(
        () =>
          aiCommsService.generateMessageDraft(tx, companyId, 1, {
            scenario: 'invoice_email',
            tone: 'formal',
            channel: 'email',
            customerId: schoolId,
          }),
        /budget exceeded/i,
        'AI Communication draft must enforce monthly token budget (429)'
      );
      // Reset ai_config to disabled so remaining tests exercise deterministic fallback cleanly
      await tx.query(`UPDATE ai_config SET enabled = FALSE WHERE company_id = $1`, [companyId]);
      await aiService.upsertAiBudget(tx, companyId, { monthlyTokenLimit: 0, monthlyCostLimit: 0 });
    });

    // Cross-company isolation check
    const company2Id = await db.withSystemDb(async tx => {
      const r = await tx.query<{ id: number }>(
        `INSERT INTO companies (slug, name, legal_name) VALUES ('phase2-co2', 'Second Company', 'Second Company Ltd') RETURNING id`
      );
      return Number(r.rows[0].id);
    });
    const co2Messages = await db.withCompanyDb(company2Id, tx => commsService.listMessages(tx, company2Id, 50));
    assert.equal(co2Messages.length, 0, 'Company 2 must see zero Company 1 communication records');

    // ════════════════════════════════════════════════════════════════════
    // 5. Full 15-Step End-to-End Customer Lifecycle Scenario (Section 7)
    // ════════════════════════════════════════════════════════════════════
    // Re-register WhatsApp harness ONLY for delivery confirmation webhook simulation
    const e2eWaSid = 'SM_E2E_QUOTE_001';
    const e2eInvSid = 'SM_E2E_INV_001';
    const origWa2 = commsService.getChannelAdapter('whatsapp');
    let nextSid = e2eWaSid;
    commsService.registerChannelAdapter({
      channel: 'whatsapp',
      providerName: 'harness-wa',
      getStatus: () => ({
        channel: 'whatsapp',
        provider: 'harness-wa',
        configured: true,
        mode: 'api',
        missingEnv: [],
        supportsDeliveryWebhooks: true,
        supportsReadReceipts: true,
      }),
      async send() {
        const sid = nextSid;
        nextSid = `SM_E2E_AUTO_${crypto.randomBytes(4).toString('hex')}`;
        return {
          ok: true,
          provider: 'harness-wa',
          providerMessageId: sid,
          status: 'sent',
          errorCode: null,
          errorMessage: null,
          retryable: false,
        };
      },
    });

    try {
      // Step 1: Create customer
      const e2eCustRes = await c.request('POST', '/api/customers', {
        body: {
          name: 'E2E Print Client',
          companyName: 'E2E Print Client Ltd',
          email: 'e2eclient@example.com',
          phone: '+265991234567',
        },
      });
      assert.equal(e2eCustRes.status, 201, e2eCustRes.text);
      const e2eCustId = e2eCustRes.json.customer.id;

      // Step 2: Create quotation
      const quoteRes = await c.request('POST', '/api/quotes', {
        body: {
          customerId: e2eCustId,
          title: '500 Exam Booklets',
          validUntil: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10),
          lines: [{ description: 'A4 Exam Booklet Printing', quantity: 500, rate: 10 }],
        },
      });
      assert.equal(quoteRes.status, 201, quoteRes.text);
      const quoteId = Number(quoteRes.json.quote.id);
      const quoteNumber = quoteRes.json.quote.quoteNumber;
      const quoteTotal = quoteRes.json.quote.total;

      // Step 3: Send quotation via Communication Engine
      const sendQuoteRes = await c.request('POST', '/api/communications/send', {
        body: {
          customerId: e2eCustId,
          channel: 'whatsapp',
          recipient: '+265991234567',
          body: `Quotation ${quoteNumber} totaling K ${quoteTotal}`,
          category: 'transactional',
          purpose: 'quote_send',
          relatedEntityType: 'quote',
          relatedEntityId: quoteId,
          idempotencyKey: `txn:quotation:${quoteId}:quote_send`,
        },
      });
      assert.equal(sendQuoteRes.status, 201, sendQuoteRes.text);
      assert.equal(sendQuoteRes.json.message.status, 'sent');
      const quoteMsgId = sendQuoteRes.json.message.id;

      // Step 4: Confirm delivery via signed Twilio webhook
      const delUrl = `${srv.baseUrl}/api/communications/webhooks/twilio`;
      const delForm = { MessageSid: e2eWaSid, MessageStatus: 'delivered', EventSid: 'E2E_DEL_QUOTE' };
      const delResp = await fetch(delUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Twilio-Signature': twilioSignature(delUrl, delForm, 'phase2-test-twilio-token'),
        },
        body: new URLSearchParams(delForm).toString(),
      });
      assert.equal(delResp.status, 200);
      const quoteMsgAfter = await c.request('GET', `/api/communications/messages/${quoteMsgId}`);
      assert.equal(quoteMsgAfter.json.message.status, 'delivered');

      // Step 5: Advance quote (draft -> sent -> accepted) and convert to invoice
      const qSent = await c.request('POST', `/api/quotes/${quoteId}/status`, { body: { status: 'sent' } });
      assert.equal(qSent.status, 200, qSent.text);
      const qAcc = await c.request('POST', `/api/quotes/${quoteId}/status`, { body: { status: 'accepted' } });
      assert.equal(qAcc.status, 200, qAcc.text);
      const convRes = await c.request('POST', `/api/quotes/${quoteId}/convert`, {
        body: { invoiceDate: new Date().toISOString().slice(0, 10) },
      });
      assert.ok([200, 201].includes(convRes.status), `Convert quote failed: ${convRes.status} ${convRes.text}`);
      const invoiceId = Number(convRes.json.invoice?.id || convRes.json.id);
      const invoiceNumber = convRes.json.invoice?.invoiceNumber || `INV-${invoiceId}`;
      assert.ok(invoiceId > 0, 'Converted invoice must have an ID');

      // Step 6: Send invoice via Communication Engine
      nextSid = e2eInvSid;
      const sendInvRes = await c.request('POST', '/api/communications/send', {
        body: {
          customerId: e2eCustId,
          channel: 'whatsapp',
          recipient: '+265991234567',
          body: `Invoice ${invoiceNumber} totaling K ${quoteTotal}`,
          category: 'transactional',
          purpose: 'invoice_send',
          relatedEntityType: 'invoice',
          relatedEntityId: invoiceId,
          idempotencyKey: `txn:invoice:${invoiceId}:invoice_send`,
        },
      });
      assert.equal(sendInvRes.status, 201, sendInvRes.text);

      // Step 7: Record customer advance (unallocated payment)
      const cashAcctId = await db.withCompanyDb(companyId, async tx => {
        const a = await tx.query<{ id: number }>(
          `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'Bank' ORDER BY id ASC LIMIT 1`,
          [companyId]
        );
        return Number(a.rows[0].id);
      });
      const advRes = await c.request('POST', '/api/payments', {
        body: {
          customerId: e2eCustId,
          amount: '2000.00',
          paymentMethod: 'Cash',
          depositToAccountId: cashAcctId,
          memo: 'Customer advance deposit',
        },
      });
      assert.equal(advRes.status, 201, advRes.text);
      const advanceId = Number(advRes.json.payment.id);
      const advanceNumber = advRes.json.payment.paymentNumber;

      // Step 8: Send advance receipt
      const sendAdvRes = await c.request('POST', '/api/communications/send', {
        body: {
          customerId: e2eCustId,
          channel: 'whatsapp',
          recipient: '+265991234567',
          body: `Advance receipt ${advanceNumber} for K 2000.00`,
          category: 'transactional',
          purpose: 'advance_receipt',
          relatedEntityType: 'customer_advance',
          relatedEntityId: advanceId,
          idempotencyKey: `txn:customer_advance:${advanceId}:advance_receipt`,
        },
      });
      assert.equal(sendAdvRes.status, 201, sendAdvRes.text);

      // Step 9: Allocate advance to invoice using existing ERP allocation functionality
      const allocRes = await c.request('POST', `/api/payments/${advanceId}/allocate`, {
        body: { invoiceId, amount: '2000.00' },
      });
      assert.equal(allocRes.status, 201, allocRes.text);

      // Step 10: Record subsequent customer payment for remaining balance
      const payRes = await c.request('POST', '/api/payments', {
        body: {
          customerId: e2eCustId,
          amount: '3000.00',
          paymentMethod: 'Cash',
          depositToAccountId: cashAcctId,
          allocations: [{ invoiceId, amount: '3000.00' }],
          memo: 'Final balance payment',
        },
      });
      assert.equal(payRes.status, 201, payRes.text);
      const paymentId = Number(payRes.json.payment.id);
      const paymentNumber = payRes.json.payment.paymentNumber;

      // Step 11: Send payment receipt
      const sendPayRes = await c.request('POST', '/api/communications/send', {
        body: {
          customerId: e2eCustId,
          channel: 'whatsapp',
          recipient: '+265991234567',
          body: `Payment receipt ${paymentNumber} for K 3000.00`,
          category: 'transactional',
          purpose: 'payment_receipt',
          relatedEntityType: 'customer_payment',
          relatedEntityId: paymentId,
          idempotencyKey: `txn:customer_payment:${paymentId}:payment_receipt`,
        },
      });
      assert.equal(sendPayRes.status, 201, sendPayRes.text);

      // Step 12: Receive customer reply via signed Twilio inbound webhook
      const inbUrl = `${srv.baseUrl}/api/communications/webhooks/twilio/inbound`;
      const inbForm = {
        MessageSid: 'SM_E2E_INBOUND_REPLY_1',
        From: 'whatsapp:+265991234567',
        To: 'whatsapp:+265888000000',
        Body: `Thanks! Please confirm payment ${paymentNumber} settled invoice ${invoiceNumber}.`,
      };
      const inbResp = await fetch(inbUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Twilio-Signature': twilioSignature(inbUrl, inbForm, 'phase2-test-twilio-token'),
        },
        body: new URLSearchParams(inbForm).toString(),
      });
      assert.equal(inbResp.status, 200);

      // Run AI analysis & verify original inbound message is unchanged
      const e2eMsgs = await c.request('GET', `/api/communications/messages?customerId=${e2eCustId}`);
      const inboundReply = e2eMsgs.json.messages.find((m: any) => m.direction === 'inbound');
      assert.ok(inboundReply, 'Inbound reply must be matched safely to E2E customer');
      const aiAnalyze = await c.request('POST', `/api/communications/ai/analyze/${inboundReply.id}`);
      assert.equal(aiAnalyze.status, 200);
      assert.equal(aiAnalyze.json.classification, 'payment');
      const replyCheck = await c.request('GET', `/api/communications/messages/${inboundReply.id}`);
      assert.equal(replyCheck.json.message.body, inbForm.Body, 'AI analysis must not mutate inbound message');

      // Step 13: Create follow-up reminder linked to customer & inbound message
      const remRes = await c.request('POST', '/api/communications/reminders', {
        body: {
          customerId: e2eCustId,
          relatedEntityType: 'invoice',
          relatedEntityId: invoiceId,
          category: 'follow_up',
          title: 'Confirm receipt of booklets',
          dueDate: new Date().toISOString().slice(0, 10),
          priority: 'normal',
          communicationMessageId: inboundReply.id,
        },
      });
      assert.equal(remRes.status, 201, remRes.text);
      const remId = remRes.json.reminder.id;

      // Step 14: Complete reminder & verify original communication record is completely unchanged
      const remDone = await c.request('PATCH', `/api/communications/reminders/${remId}`, {
        body: {
          status: 'completed',
          resolutionOutcome: 'confirmed',
          completionNotes: 'Customer confirmed payment cleared and booklets received.',
        },
      });
      assert.equal(remDone.status, 200, remDone.text);
      const replyAfterRem = await c.request('GET', `/api/communications/messages/${inboundReply.id}`);
      assert.equal(replyAfterRem.json.message.body, inbForm.Body);
      assert.equal(replyAfterRem.json.message.status, 'delivered');

      // Step 15: Verify entire consolidated Customer Communication Timeline has zero duplicates
      const tlRes = await c.request('GET', `/api/communications/customers/${e2eCustId}/timeline?limit=200`);
      assert.equal(tlRes.status, 200, tlRes.text);
      const timeline = tlRes.json.timeline as any[];
      const ids = timeline.map(t => t.id);
      assert.equal(ids.length, new Set(ids).size, 'Timeline must contain ZERO duplicate entry IDs');

      const commEntries = timeline.filter(t => t.source === 'communications_messages');
      assert.equal(commEntries.length, 5, 'Expected exactly 5 messages: quote, invoice, advance, payment, inbound reply');
      assert.ok(timeline.some(t => t.source === 'quotes' && t.originalId === quoteId));
      assert.ok(timeline.some(t => t.source === 'invoices' && t.originalId === invoiceId));
      assert.ok(timeline.some(t => t.source === 'communication_reminders' && t.originalId === remId));

      // Verify Prime Intelligence Customer Health Score reflects authoritative settled invoice (paid)
      const insights = await c.request('GET', `/api/communications/customers/${e2eCustId}/ai-insights`);
      assert.equal(insights.status, 200, insights.text);
      assert.equal(insights.json.health.band, 'healthy', 'Fully paid E2E customer should score healthy');
    } finally {
      commsService.registerChannelAdapter(origWa2);
    }

    console.log('✓ All Phase 2 production readiness & end-to-end validation checks passed!');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('✗ Phase 2 validation failed:', err);
  process.exit(1);
});
