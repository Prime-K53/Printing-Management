/**
 * Server-side attachment upload idempotency & GET /api/settings RLS tests.
 *
 * Covers:
 *   1. POST /api/uploads with Idempotency-Key returns 201 and persists request_keys with future expiry.
 *   2. Retrying the exact same request (simulating network drop after commit) returns 200 replayed:true
 *      with identical attachmentId/fileId and creates zero duplicate DB rows or storage files.
 *   3. Simultaneous concurrent retries with the same Idempotency-Key converge to one attachment.
 *   4. Reusing the same Idempotency-Key with a different payload returns 409 IDEMPOTENCY_KEY_REUSED.
 *   5. Same Idempotency-Key across a different user or tenant is isolated (creates separate records).
 *   6. Expired idempotency records are cleaned up and allow fresh uploads.
 *   7. Invalid Idempotency-Key format returns 400 INVALID_IDEMPOTENCY_KEY.
 *   8. GET /api/settings returns 200 under RLS (migration 0148 p_companies_isolation policy).
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startTestServer, loginAdmin } from '../helpers/testServer.ts';

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'ascii');
const PDF_ALT = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Pages >>\nendobj\n%%EOF\n', 'ascii');

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name} — ${err?.message || err}`);
  }
}

async function rawUpload(params: {
  baseUrl: string;
  cookie: string;
  csrfToken: string | null;
  companyId?: number;
  fileName: string;
  buffer: Buffer;
  idempotencyKey?: string;
  entityType?: string;
  entityId?: number;
}) {
  const qs = new URLSearchParams({
    fileName: params.fileName,
    contentType: 'application/pdf',
    entityType: params.entityType || 'company_vault',
    entityId: String(params.entityId ?? 1),
  });
  const headers: Record<string, string> = {
    'Content-Type': 'application/pdf',
    Cookie: params.cookie,
    ...(params.csrfToken ? { 'X-CSRF-Token': params.csrfToken } : {}),
    ...(params.companyId ? { 'X-Company-Id': String(params.companyId) } : {}),
    ...(params.idempotencyKey ? { 'Idempotency-Key': params.idempotencyKey } : {}),
  };
  const res = await fetch(`${params.baseUrl}/api/uploads?${qs.toString()}`, {
    method: 'POST',
    headers,
    body: new Uint8Array(params.buffer),
  });
  const json: any = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function main() {
  const srv = await startTestServer({ seedDemo: true });
  const db: any = srv.db;
  const createdDirs = new Set<string>();
  try {
    const { client: admin, csrfToken } = await loginAdmin(srv.baseUrl);
    const companyIds: number[] = await db.withSystemDb(async (tx: any) =>
      (await tx.query(`SELECT id FROM companies ORDER BY id ASC`)).rows.map((r: any) => Number(r.id))
    );
    const companyA = companyIds[0];
    const companyB = companyIds[1] ?? null;
    createdDirs.add(path.resolve(db.config.attachmentsDir, `company_${companyA}`));
    if (companyB) createdDirs.add(path.resolve(db.config.attachmentsDir, `company_${companyB}`));

    // Create a second admin user in Company A for cross-user idempotency isolation check
    const { hashPassword } = await import('../../src/server/supabaseAuth.ts');
    const secondUserPass = 'SecondUser#2026';
    const secondUserHash = await hashPassword(secondUserPass);
    const secondUserId: number = await db.withSystemDb(async (tx: any) => {
      const u = await tx.query(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('second_upload_admin', 'second_upload@test.local', 'Second Upload Admin', $1, TRUE)
         RETURNING id`,
        [secondUserHash]
      );
      const uid = Number(u.rows[0].id);
      await tx.query(
        `INSERT INTO company_memberships (user_id, company_id, role, is_default)
         VALUES ($1, $2, 'Administrator', TRUE)`,
        [uid, companyA]
      );
      return uid;
    });
    assert.ok(secondUserId > 0);

    const { createCookieClient } = await import('../helpers/testServer.ts');
    const user2 = createCookieClient(srv.baseUrl);
    const u2Login = await user2.request('POST', '/api/auth/login', {
      body: { identifier: 'second_upload_admin', password: secondUserPass },
    });
    assert.equal(u2Login.status, 200);
    const user2Csrf = u2Login.json?.csrfToken ?? null;

    await test('GET /api/settings returns 200 under RLS (migration 0148)', async () => {
      const res = await admin.request('GET', '/api/settings', {
        headers: { 'X-Company-Id': String(companyA) },
      });
      assert.equal(res.status, 200);
      assert.equal(Number(res.json?.companyId), companyA);
    });

    await test('invalid Idempotency-Key returns 400', async () => {
      const res = await rawUpload({
        baseUrl: srv.baseUrl,
        cookie: admin.cookie,
        csrfToken,
        companyId: companyA,
        fileName: 'bad-key.pdf',
        buffer: PDF,
        idempotencyKey: 'bad key with spaces!@#',
      });
      assert.equal(res.status, 400);
      assert.equal(res.json?.code, 'INVALID_IDEMPOTENCY_KEY');
    });

    let firstAttachmentId = 0;
    let firstFileId = 0;
    const idemKey = `att-idem-${crypto.randomUUID()}`;

    await test('first POST /api/uploads with Idempotency-Key persists key and returns 201', async () => {
      const res = await rawUpload({
        baseUrl: srv.baseUrl,
        cookie: admin.cookie,
        csrfToken,
        companyId: companyA,
        fileName: 'receipt.pdf',
        buffer: PDF,
        idempotencyKey: idemKey,
      });
      assert.equal(res.status, 201);
      assert.equal(res.json?.ok, true);
      firstAttachmentId = Number(res.json.attachment.attachmentId);
      firstFileId = Number(res.json.attachment.fileId);
      assert.ok(firstAttachmentId > 0);
      assert.ok(firstFileId > 0);

      const rk = await db.withCompanyDb(companyA, async (tx: any) =>
        (
          await tx.query(
            `SELECT status_code, expires_at FROM request_keys
              WHERE company_id = $1 AND idempotency_key = $2`,
            [companyA, idemKey]
          )
        ).rows
      );
      assert.equal(rk.length, 1);
      assert.equal(Number(rk[0].status_code), 201);
      assert.ok(new Date(rk[0].expires_at).getTime() > Date.now() + 24 * 60 * 60 * 1000);
    });

    await test('retrying identical upload returns original result with zero duplicate DB rows or files', async () => {
      const beforeAtts = await db.withCompanyDb(companyA, async (tx: any) =>
        Number((await tx.query(`SELECT COUNT(*)::int AS cnt FROM attachments WHERE company_id = $1`, [companyA])).rows[0].cnt)
      );
      const beforeFiles = await db.withCompanyDb(companyA, async (tx: any) =>
        Number((await tx.query(`SELECT COUNT(*)::int AS cnt FROM stored_files WHERE company_id = $1`, [companyA])).rows[0].cnt)
      );

      // Simulate client retrying after network dropped before receiving the 201 response.
      const retry = await rawUpload({
        baseUrl: srv.baseUrl,
        cookie: admin.cookie,
        csrfToken,
        companyId: companyA,
        fileName: 'receipt.pdf',
        buffer: PDF,
        idempotencyKey: idemKey,
      });
      assert.equal(retry.status, 200);
      assert.equal(retry.json?.ok, true);
      assert.equal(retry.json?.replayed, true);
      assert.equal(Number(retry.json.attachment.attachmentId), firstAttachmentId);
      assert.equal(Number(retry.json.attachment.fileId), firstFileId);

      const afterAtts = await db.withCompanyDb(companyA, async (tx: any) =>
        Number((await tx.query(`SELECT COUNT(*)::int AS cnt FROM attachments WHERE company_id = $1`, [companyA])).rows[0].cnt)
      );
      const afterFiles = await db.withCompanyDb(companyA, async (tx: any) =>
        Number((await tx.query(`SELECT COUNT(*)::int AS cnt FROM stored_files WHERE company_id = $1`, [companyA])).rows[0].cnt)
      );
      assert.equal(afterAtts, beforeAtts);
      assert.equal(afterFiles, beforeFiles);
    });

    await test('reusing Idempotency-Key with different payload returns 409', async () => {
      const res = await rawUpload({
        baseUrl: srv.baseUrl,
        cookie: admin.cookie,
        csrfToken,
        companyId: companyA,
        fileName: 'receipt.pdf',
        buffer: PDF_ALT,
        idempotencyKey: idemKey,
      });
      assert.equal(res.status, 409);
      assert.equal(res.json?.code, 'IDEMPOTENCY_KEY_REUSED');
    });

    await test('same Idempotency-Key from a different user is isolated', async () => {
      const res = await rawUpload({
        baseUrl: srv.baseUrl,
        cookie: user2.cookie,
        csrfToken: user2Csrf,
        companyId: companyA,
        fileName: 'receipt.pdf',
        buffer: PDF,
        idempotencyKey: idemKey,
      });
      assert.equal(res.status, 201);
      assert.notEqual(Number(res.json.attachment.attachmentId), firstAttachmentId);
    });

    await test('simultaneous identical retries converge to exactly one attachment', async () => {
      const raceKey = `att-race-${crypto.randomUUID()}`;
      const beforeAtts = await db.withCompanyDb(companyA, async (tx: any) =>
        Number((await tx.query(`SELECT COUNT(*)::int AS cnt FROM attachments WHERE company_id = $1`, [companyA])).rows[0].cnt)
      );

      const responses = await Promise.all(
        [1, 2, 3, 4].map(() =>
          rawUpload({
            baseUrl: srv.baseUrl,
            cookie: admin.cookie,
            csrfToken,
            companyId: companyA,
            fileName: 'concurrent.pdf',
            buffer: PDF,
            idempotencyKey: raceKey,
          })
        )
      );

      const okResponses = responses.filter(r => r.status === 201 || r.status === 200);
      assert.equal(okResponses.length, 4, `expected all 4 concurrent uploads to converge, got statuses: ${responses.map(r => r.status).join(',')}`);
      const ids = new Set(okResponses.map(r => Number(r.json.attachment.attachmentId)));
      assert.equal(ids.size, 1, 'all concurrent retries must resolve to the exact same attachmentId');

      const afterAtts = await db.withCompanyDb(companyA, async (tx: any) =>
        Number((await tx.query(`SELECT COUNT(*)::int AS cnt FROM attachments WHERE company_id = $1`, [companyA])).rows[0].cnt)
      );
      assert.equal(afterAtts, beforeAtts + 1);
    });

    await test('expired idempotency key is cleaned up and allows a fresh upload', async () => {
      const expKey = `att-exp-${crypto.randomUUID()}`;
      const first = await rawUpload({
        baseUrl: srv.baseUrl,
        cookie: admin.cookie,
        csrfToken,
        companyId: companyA,
        fileName: 'expiring.pdf',
        buffer: PDF,
        idempotencyKey: expKey,
      });
      assert.equal(first.status, 201);

      await db.withCompanyDb(companyA, (tx: any) =>
        tx.query(
          `UPDATE request_keys SET expires_at = NOW() - INTERVAL '1 hour'
            WHERE company_id = $1 AND idempotency_key = $2`,
          [companyA, expKey]
        )
      );

      const second = await rawUpload({
        baseUrl: srv.baseUrl,
        cookie: admin.cookie,
        csrfToken,
        companyId: companyA,
        fileName: 'expiring.pdf',
        buffer: PDF,
        idempotencyKey: expKey,
      });
      assert.equal(second.status, 201);
      assert.notEqual(Number(second.json.attachment.attachmentId), Number(first.json.attachment.attachmentId));
    });

    if (companyB) {
      await test('same Idempotency-Key in a different tenant is isolated', async () => {
        const res = await rawUpload({
          baseUrl: srv.baseUrl,
          cookie: admin.cookie,
          csrfToken,
          companyId: companyB,
          fileName: 'receipt.pdf',
          buffer: PDF,
          idempotencyKey: idemKey,
        });
        // Admin may or may not belong to companyB; 201 if member, 403 if not — neither may replay companyA.
        assert.ok(res.status === 201 || res.status === 403, `unexpected status ${res.status}`);
        if (res.status === 201) {
          assert.equal(res.json?.replayed, undefined);
        }
      });
    }
  } finally {
    await srv.close();
    for (const dir of createdDirs) {
      try {
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }

  console.log(`\nUpload Idempotency Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
