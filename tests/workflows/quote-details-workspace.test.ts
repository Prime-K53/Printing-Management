import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

/**
 * Quotation Details Workspace — backend contract tests.
 *
 * Covers: enriched document/customer payload, commercial terms CRUD,
 * permission gating (internal notes + write actions), lifecycle transition
 * enforcement (resend/renew/duplicate + matrix guards), idempotent concurrent
 * quote→invoice conversion with permanent linkage, revision immutability and
 * conversion from the current revision, cross-tenant isolation, authoritative
 * document preview (internal notes excluded), and audit-trail integrity.
 * All databases are isolated in-memory instances.
 */

async function runTest(name: string, fn: () => Promise<string | void>) {
  const start = Date.now();
  try {
    const d = (await fn()) || 'OK';
    console.log(`  [PASS] (${Date.now() - start}ms) ${name} - ${d}`);
  } catch (e: any) {
    console.error(`  [FAIL] (${Date.now() - start}ms) ${name} - ${e?.message || e}`);
    throw e;
  }
}

class Client {
  cookie = '';
  constructor(private baseUrl: string) {}
  async req(m: string, p: string, b?: any, headers: Record<string, string> = {}) {
    const r = await fetch(`${this.baseUrl}${p}`, {
      method: m,
      headers: {
        ...(b !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
        ...headers,
      },
      body: b !== undefined ? JSON.stringify(b) : undefined,
    });
    const sc = r.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    const t = await r.text();
    let j: any = null;
    try { j = JSON.parse(t); } catch {}
    return { status: r.status, text: t, json: j };
  }
}

const daysFromNow = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-qws-'));
  const cfg = { ...loadServerConfig(), nodeEnv: 'test', isProduction: false, attachmentsDir: tmp };
  const db: ServerDatabase = await createServerDatabase(cfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const port = (server.address() as any).port;
  const base = `http://127.0.0.1:${port}`;

  const admin = new Client(base);
  const accountant = new Client(base);
  let companyId = 1;
  let customerId = 0;
  let otherCompanyId = 0;

  let q1 = 0; // commercial + conversion lifecycle quote
  let q2 = 0; // transition guard + duplicate source
  let q3 = 0; // expired → renew
  let q4 = 0; // revision integrity → conversion
  let q5 = 0; // concurrent conversion
  let q1Number = '';
  let q2Number = '';
  let q1Total = '';

  const countInvoices = async (cid: number, custId: number) =>
    db.withCompanyDb(cid, async tx =>
      Number((await tx.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM invoices WHERE company_id = $1 AND customer_id = $2`,
        [cid, custId]
      )).rows[0].n)
    );

  try {
    await runTest('login admin + accountant', async () => {
      const r = await admin.req('POST', '/api/auth/login', { identifier: 'admin', password: 'PrintingAdmin#2026' });
      assert.equal(r.status, 200, r.text);
      companyId = r.json?.activeCompanyId || 1;
      const a = await accountant.req('POST', '/api/auth/login', { identifier: 'accountant', password: 'PrintingAdmin#2026' });
      assert.equal(a.status, 200, a.text);
      const cust = await db.withCompanyDb(companyId, async tx =>
        (await tx.query<{ id: string }>(`SELECT id FROM customers WHERE company_id = $1 ORDER BY id LIMIT 1`, [companyId])).rows
      );
      customerId = Number(cust[0]?.id);
      assert.ok(customerId > 0, 'seed customer present');
      const companies = await db.withSystemDb(async tx =>
        (await tx.query<{ id: string; name: string }>(`SELECT id, name FROM companies WHERE id <> $1 ORDER BY id LIMIT 1`, [companyId])).rows
      );
      otherCompanyId = Number(companies[0]?.id);
      assert.ok(otherCompanyId > 0, 'second seeded company present');
    });

    await runTest('GET detail returns authoritative customer + document metadata', async () => {
      const create = await admin.req('POST', '/api/quotes', {
        customerId,
        title: 'Workspace quotation',
        taxRate: 16,
        validUntil: daysFromNow(30),
        notes: 'Customer facing note',
        lines: [{ description: 'A4 book block', quantity: 10, rate: 100 }],
      });
      assert.equal(create.status, 201, create.text);
      q1 = create.json.quote.id;
      q1Number = create.json.quote.quote_number;
      q1Total = create.json.quote.total;

      const r = await admin.req('GET', `/api/quotes/${q1}`);
      assert.equal(r.status, 200, r.text);
      const q = r.json.quote;
      assert.ok(q.customer && typeof q.customer === 'string' === false, 'customer object present');
      assert.ok(String(q.customer.name || '').length > 0, 'customer name present');
      assert.ok('email' in q.customer, 'customer email field present');
      assert.ok('billingAddress' in q.customer, 'customer billing address present');
      assert.ok('terms' in q.customer, 'customer terms present');
      assert.equal(q.created_by, 'admin', 'created_by resolved from v1 author');
      assert.ok(q.updated_at, 'updated_at present');
      assert.equal(q.invoice_id, null, 'no invoice link before conversion');
      assert.equal(q.payment_terms, null, 'payment terms default empty');
      assert.equal(q.delivery_terms, null, 'delivery terms default empty');
      assert.equal(r.json.versions[0].created_by_username, 'admin', 'version author present');
      assert.equal(r.json.versions[0].lines[0].description, 'A4 book block');
      assert.equal(Number(q.total), 1160, 'subtotal 1000 + 16% tax = 1160');
      assert.equal(Number(q.current_version), 1);
    });

    await runTest('commercial terms update persists and is audited', async () => {
      const patch = await admin.req('PATCH', `/api/quotes/${q1}/commercial`, {
        paymentTerms: '50% deposit on approval',
        deliveryTerms: '5 working days after proof',
        internalNotes: 'INTERNAL-SECRET-XYZ',
      });
      assert.equal(patch.status, 200, patch.text);

      const r = await admin.req('GET', `/api/quotes/${q1}`);
      assert.equal(r.json.quote.payment_terms, '50% deposit on approval');
      assert.equal(r.json.quote.delivery_terms, '5 working days after proof');
      assert.equal(r.json.quote.internal_notes, 'INTERNAL-SECRET-XYZ');

      const logs = await admin.req('GET', '/api/audit/logs?limit=200');
      assert.equal(logs.status, 200, logs.text);
      const entry = (logs.json.logs || []).find((l: any) => l.tableName === 'quotes' && l.recordId === q1 && l.action === 'quote.update_commercial');
      assert.ok(entry, 'quote.update_commercial audited');
      assert.equal(entry.newValues.paymentTerms, '50% deposit on approval');
    });

    await runTest('internal notes and write actions require estimates:write', async () => {
      const r = await accountant.req('GET', `/api/quotes/${q1}`);
      assert.equal(r.status, 200, r.text);
      assert.equal('internal_notes' in r.json.quote, false, 'internal notes stripped without estimates:write');
      assert.ok(r.json.quote.customer, 'read-only caller still gets customer record');

      const patch = await accountant.req('PATCH', `/api/quotes/${q1}/commercial`, { internalNotes: 'leak attempt' });
      assert.equal(patch.status, 403, patch.text);

      const del = await accountant.req('DELETE', `/api/quotes/${q1}`);
      assert.equal(del.status, 403, del.text);

      const status = await accountant.req('POST', `/api/quotes/${q1}/status`, { status: 'sent' });
      assert.equal(status.status, 403, status.text);
    });

    await runTest('lifecycle transitions enforced: resend/decline/duplicate guards', async () => {
      // Resend only makes sense for a sent quote.
      const resendDraft = await admin.req('POST', `/api/quotes/${q1}/resend`, {});
      assert.equal(resendDraft.status, 409, resendDraft.text);
      assert.equal(resendDraft.json.code, 'QUOTE_NOT_SENT');

      // Cannot accept straight from draft.
      const create2 = await admin.req('POST', '/api/quotes', {
        customerId, title: 'Transition guard', taxRate: 0, validUntil: daysFromNow(30),
        lines: [{ description: 'Flyer', quantity: 100, rate: 2 }],
      });
      assert.equal(create2.status, 201, create2.text);
      q2 = create2.json.quote.id;
      q2Number = create2.json.quote.quote_number;
      const acceptDraft = await admin.req('POST', `/api/quotes/${q2}/status`, { status: 'accepted' });
      assert.equal(acceptDraft.status, 409, acceptDraft.text);
      assert.equal(acceptDraft.json.code, 'INVALID_QUOTE_TRANSITION');

      // draft → sent → resend works; sent → declined is terminal.
      assert.equal((await admin.req('POST', `/api/quotes/${q2}/status`, { status: 'sent' })).status, 200);
      const resend = await admin.req('POST', `/api/quotes/${q2}/resend`, {});
      assert.equal(resend.status, 200, resend.text);
      assert.equal((await admin.req('POST', `/api/quotes/${q2}/status`, { status: 'declined' })).status, 200);
      const fromDeclined = await admin.req('POST', `/api/quotes/${q2}/status`, { status: 'sent' });
      assert.equal(fromDeclined.status, 409, fromDeclined.text);

      // Duplicate creates an independent draft with the same snapshot across all statuses.
      const dup = await admin.req('POST', `/api/quotes/${q2}/duplicate`, {});
      assert.equal(dup.status, 201, dup.text);
      assert.notEqual(dup.json.quote.quote_number, q2Number, 'duplicate gets its own number');
      assert.equal(dup.json.quote.status, 'draft');
      assert.equal(Number(dup.json.quote.total), 200, 'duplicate preserves totals');
      assert.equal(Number(dup.json.versions[0].lines[0].quantity), 100, 'duplicate preserves lines');

      // Also duplicate a draft quotation directly.
      const dupDraft = await admin.req('POST', `/api/quotes/${q1}/duplicate`, {});
      assert.equal(dupDraft.status, 201, dupDraft.text);
      assert.equal(dupDraft.json.quote.status, 'draft');
      assert.notEqual(dupDraft.json.quote.quote_number, q1Number);

      // Source untouched.
      const src = await admin.req('GET', `/api/quotes/${q2}`);
      assert.equal(src.json.quote.status, 'declined', 'source quote unchanged');
      assert.equal(src.json.versions.length, 1, 'source keeps its history');
    });

    await runTest('expired quotes renew with a fresh validity window', async () => {
      const create3 = await admin.req('POST', '/api/quotes', {
        customerId, title: 'Expiring quote', taxRate: 0, validUntil: daysAgo(2),
        lines: [{ description: 'Banner', quantity: 1, rate: 50 }],
      });
      assert.equal(create3.status, 201, create3.text);
      q3 = create3.json.quote.id;

      await admin.req('GET', '/api/quotes'); // lazy expiry sweep runs on list
      const expired = await admin.req('GET', `/api/quotes/${q3}`);
      assert.equal(expired.json.quote.status, 'expired', 'overdue draft auto-expires');

      const pastRenew = await admin.req('POST', `/api/quotes/${q3}/renew`, { validUntil: daysAgo(1) });
      assert.equal(pastRenew.status, 400, pastRenew.text);
      assert.equal(pastRenew.json.code, 'INVALID_VALID_UNTIL');

      const renew = await admin.req('POST', `/api/quotes/${q3}/renew`, {});
      assert.equal(renew.status, 200, renew.text);
      assert.equal(renew.json.quote.status, 'draft');
      assert.ok(renew.json.quote.valid_until >= daysFromNow(29), `validity extended (got ${renew.json.quote.valid_until})`);

      // A renewed quote is revisable again.
      const rev = await admin.req('POST', `/api/quotes/${q3}/versions`, {
        lines: [{ description: 'Banner v2', quantity: 2, rate: 50 }],
      });
      assert.equal(rev.status, 201, rev.text);
      assert.equal(Number(rev.json.quote.current_version), 2);

      // Renew only applies to expired quotes.
      const again = await admin.req('POST', `/api/quotes/${q3}/renew`, {});
      assert.equal(again.status, 409, again.text);
      assert.equal(again.json.code, 'QUOTE_NOT_EXPIRED');
    });

    await runTest('conversion is idempotent, linked and preserves commercial details', async () => {
      assert.equal((await admin.req('POST', `/api/quotes/${q1}/status`, { status: 'sent' })).status, 200);
      assert.equal((await admin.req('POST', `/api/quotes/${q1}/status`, { status: 'accepted' })).status, 200);

      const before = await countInvoices(companyId, customerId);

      const conv1 = await admin.req('POST', `/api/quotes/${q1}/convert`, {}, { 'Idempotency-Key': `ws-convert-${q1}-a` });
      assert.equal(conv1.status, 200, conv1.text);
      const invoiceId = Number(conv1.json.invoice.id);
      assert.ok(invoiceId > 0, 'invoice created');

      const linked = await admin.req('GET', `/api/quotes/${q1}`);
      assert.equal(linked.json.quote.status, 'converted');
      assert.equal(Number(linked.json.quote.invoice_id), invoiceId, 'permanent quote → invoice link');
      assert.ok(linked.json.quote.invoice_number, 'invoice number surfaced on quote');

      // Repeat click with a fresh idempotency key: no second invoice.
      const conv2 = await admin.req('POST', `/api/quotes/${q1}/convert`, {}, { 'Idempotency-Key': `ws-convert-${q1}-b` });
      assert.equal(conv2.status, 200, conv2.text);
      assert.equal(conv2.json.idempotentReplay, true, 'second convert replays');
      assert.equal(Number(conv2.json.invoice.id), invoiceId, 'same invoice returned');

      const after = await countInvoices(companyId, customerId);
      assert.equal(after, before + 1, 'exactly one invoice for two converts');

      // Commercial details carried onto the invoice.
      const inv = await db.withCompanyDb(companyId, async tx =>
        (await tx.query<{ notes: string | null }>(`SELECT notes FROM invoices WHERE company_id = $1 AND id = $2`, [companyId, invoiceId])).rows
      );
      const notes = String(inv[0]?.notes || '');
      assert.ok(notes.includes(q1Number), `invoice notes reference quote (${notes})`);
      assert.ok(notes.includes('50% deposit on approval'), 'payment terms preserved');
      assert.ok(notes.includes('5 working days after proof'), 'delivery terms preserved');

      // Converted quote is frozen against edits.
      const revise = await admin.req('POST', `/api/quotes/${q1}/versions`, {
        lines: [{ description: 'sneaky edit', quantity: 1, rate: 1 }],
      });
      assert.equal(revise.status, 409, revise.text);
      assert.equal(revise.json.code, 'QUOTE_CONVERTED');

      const commercial = await admin.req('PATCH', `/api/quotes/${q1}/commercial`, { paymentTerms: 'changed' });
      assert.equal(commercial.status, 409, commercial.text);
      assert.equal(commercial.json.code, 'QUOTE_EDIT_BLOCKED');

      const status = await admin.req('POST', `/api/quotes/${q1}/status`, { status: 'draft' });
      assert.equal(status.status, 409, status.text);
      assert.equal(status.json.code, 'INVALID_QUOTE_TRANSITION');
    });

    await runTest('revision history immutable; conversion uses current revision', async () => {
      const create4 = await admin.req('POST', '/api/quotes', {
        customerId, title: 'Revision integrity', taxRate: 0, validUntil: daysFromNow(30),
        lines: [{ description: 'Poster run', quantity: 1, rate: 100 }],
      });
      assert.equal(create4.status, 201, create4.text);
      q4 = create4.json.quote.id;

      assert.equal((await admin.req('POST', `/api/quotes/${q4}/status`, { status: 'sent' })).status, 200);
      assert.equal((await admin.req('POST', `/api/quotes/${q4}/status`, { status: 'accepted' })).status, 200);

      const rev = await admin.req('POST', `/api/quotes/${q4}/versions`, {
        lines: [{ description: 'Poster run', quantity: 2, rate: 150 }],
      });
      assert.equal(rev.status, 201, rev.text);
      assert.equal(Number(rev.json.quote.current_version), 2);
      assert.equal(rev.json.quote.status, 'accepted', 'accepted quote keeps its status when revised');
      assert.equal(Number(rev.json.quote.total), 300, 'totals follow the new revision');

      const detail = await admin.req('GET', `/api/quotes/${q4}`);
      assert.equal(detail.json.versions.length, 2, 'both revisions retained');
      assert.equal(Number(detail.json.versions[0].lines[0].quantity), 1, 'v1 snapshot immutable');
      assert.equal(Number(detail.json.versions[1].lines[0].quantity), 2, 'v2 snapshot recorded');
      assert.ok(detail.json.versions[1].created_by_username, 'revision actor recorded');

      const conv = await admin.req('POST', `/api/quotes/${q4}/convert`, {}, { 'Idempotency-Key': `ws-convert-${q4}` });
      assert.equal(conv.status, 200, conv.text);
      const invoiceId = Number(conv.json.invoice.id);

      const invLines = await db.withCompanyDb(companyId, async tx =>
        (await tx.query<{ qty: string; rate: string }>(
          `SELECT quantity::text AS qty, rate::text AS rate FROM invoice_lines
            WHERE company_id = $1 AND invoice_id = $2 ORDER BY line_order ASC`,
          [companyId, invoiceId]
        )).rows
      );
      assert.equal(invLines.length, 1, 'one invoice line');
      assert.equal(Number(invLines[0].qty), 2, 'invoice carries v2 quantity, not v1');
      assert.equal(Number(invLines[0].rate), 150, 'invoice carries v2 rate, not v1');
    });

    await runTest('concurrent conversion produces exactly one invoice', async () => {
      const create5 = await admin.req('POST', '/api/quotes', {
        customerId, title: 'Concurrent conversion', taxRate: 0, validUntil: daysFromNow(30),
        lines: [{ description: 'Newsletter', quantity: 5, rate: 40 }],
      });
      assert.equal(create5.status, 201, create5.text);
      q5 = create5.json.quote.id;
      assert.equal((await admin.req('POST', `/api/quotes/${q5}/status`, { status: 'sent' })).status, 200);
      assert.equal((await admin.req('POST', `/api/quotes/${q5}/status`, { status: 'accepted' })).status, 200);

      const before = await countInvoices(companyId, customerId);
      const [r1, r2] = await Promise.all([
        admin.req('POST', `/api/quotes/${q5}/convert`, {}, { 'Idempotency-Key': `race-${q5}-1` }),
        admin.req('POST', `/api/quotes/${q5}/convert`, {}, { 'Idempotency-Key': `race-${q5}-2` }),
      ]);
      assert.equal(r1.status, 200, r1.text);
      assert.equal(r2.status, 200, r2.text);
      const id1 = Number(r1.json.invoice?.id);
      const id2 = Number(r2.json.invoice?.id);
      assert.ok(id1 > 0 && id2 > 0, 'both responses carry an invoice');
      assert.equal(id1, id2, 'both racing clicks resolve to the same invoice');
      const after = await countInvoices(companyId, customerId);
      assert.equal(after, before + 1, 'racing conversions create exactly one invoice');
    });

    await runTest('cross-tenant quote access is denied both directions', async () => {
      // Company B session cannot read a Company A quote.
      const b = new Client(base);
      const login = await b.req('POST', '/api/auth/login', { identifier: 'admin', password: 'PrintingAdmin#2026' });
      assert.equal(login.status, 200, login.text);
      const sw = await b.req('POST', '/api/auth/switch-company', { companyId: otherCompanyId });
      assert.equal(sw.status, 200, sw.text);

      const cross = await b.req('GET', `/api/quotes/${q1}`);
      assert.equal(cross.status, 404, `foreign quote must 404 (${cross.text})`);

      // A quote created in company B is invisible from company A.
      const custB = await db.withCompanyDb(otherCompanyId, async tx =>
        (await tx.query<{ id: string }>(`SELECT id FROM customers WHERE company_id = $1 ORDER BY id LIMIT 1`, [otherCompanyId])).rows
      );
      const createB = await b.req('POST', '/api/quotes', {
        customerId: Number(custB[0]?.id), title: 'B-only quote', taxRate: 0,
        lines: [{ description: 'B line', quantity: 1, rate: 10 }],
      });
      assert.equal(createB.status, 201, createB.text);
      const backHome = await admin.req('GET', `/api/quotes/${createB.json.quote.id}`);
      assert.equal(backHome.status, 404, 'company A cannot read company B quote');
    });

    await runTest('document preview is authoritative and excludes internal notes', async () => {
      const r = await admin.req('GET', `/api/documents/preview/quote/${q1}`);
      assert.equal(r.status, 200, r.text);
      const p = r.json.preview;
      assert.equal(p.kind, 'quote');
      assert.equal(p.documentNumber, q1Number, 'preview carries the quote number');
      assert.equal(Number(p.totals.total), Number(q1Total), 'totals match the quote');
      assert.equal(p.lines.length, 1, 'itemised lines present');
      assert.ok(String(p.notes || '').includes('Customer facing note'), 'customer-facing notes present');
      assert.ok(String(p.terms || '').includes('50% deposit on approval'), 'commercial terms present');
      const serialized = JSON.stringify(r.json);
      assert.equal(serialized.includes('INTERNAL-SECRET-XYZ'), false, 'internal notes never reach document output');
    });

    await runTest('audit trail records the lifecycle with integrity hashes', async () => {
      const logs = await admin.req('GET', '/api/audit/logs?limit=200');
      assert.equal(logs.status, 200, logs.text);
      const forQ1 = (logs.json.logs || []).filter((l: any) => l.tableName === 'quotes' && l.recordId === q1);
      const actions = new Set(forQ1.map((l: any) => l.action));
      for (const expected of ['quote.create', 'quote.status_change', 'quote.update_commercial', 'quote.convert']) {
        assert.ok(actions.has(expected), `audit contains ${expected} (got: ${[...actions].join(', ')})`);
      }
      for (const l of forQ1) {
        assert.ok(l.sha256Hash && String(l.sha256Hash).length >= 32, `hash chain intact for ${l.action}`);
        assert.ok(l.occurredAt, 'timestamp recorded');
        assert.equal(l.actorUsername, 'admin', 'actor recorded');
      }
    });

    await runTest('delete removes a draft quote and its versions; version immutability otherwise intact', async () => {
      const createDel = await admin.req('POST', '/api/quotes', {
        customerId, title: 'Delete me', taxRate: 0, validUntil: daysFromNow(30),
        lines: [{ description: 'Disposable line', quantity: 1, rate: 10 }],
      });
      assert.equal(createDel.status, 201, createDel.text);
      const delId = createDel.json.quote.id;

      // Append-only guard still blocks direct version mutation.
      const mutateBlocked = async (sql: string) => {
        let threw = false;
        try {
          await db.withCompanyDb(companyId, async tx => { await tx.query(sql, [companyId, delId]); });
        } catch { threw = true; }
        assert.ok(threw, `direct version mutation must be blocked: ${sql}`);
      };
      await mutateBlocked(`UPDATE quote_versions SET total = 999 WHERE company_id = $1 AND quote_id = $2`);
      await mutateBlocked(`DELETE FROM quote_versions WHERE company_id = $1 AND quote_id = $2`);

      // The DELETE endpoint succeeds (previously 500 via cascade vs trigger).
      const del = await admin.req('DELETE', `/api/quotes/${delId}`);
      assert.equal(del.status, 200, del.text);
      assert.equal(del.json.deleted, true);
      assert.equal(Number(del.json.id), delId);

      const after = await admin.req('GET', `/api/quotes/${delId}`);
      assert.equal(after.status, 404, `deleted quote must be gone (${after.text})`);

      const versionCount = await db.withCompanyDb(companyId, async tx =>
        Number((await tx.query<{ n: string }>(
          `SELECT COUNT(*)::text AS n FROM quote_versions WHERE company_id = $1 AND quote_id = $2`,
          [companyId, delId]
        )).rows[0].n)
      );
      assert.equal(versionCount, 0, 'versions are removed with their quote');
    });

  } finally {
    server.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
  console.log('Quotation details workspace tests passed');
}

main().catch(e => { console.error(e); process.exit(1); });
