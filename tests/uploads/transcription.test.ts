/**
 * Transcription service + endpoint integration tests.
 *
 * Real PGlite + real transcriptionService; the external provider is a stub (no
 * network). Covers image (PNG) and PDF inputs, structured output + persistence,
 * auth/company-isolation, and error handling for empty/unreadable extractions
 * and unsupported/missing uploads.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startTestServer, createCookieClient, loginAdmin } from '../helpers/testServer.ts';
import * as transcriptionService from '../../src/server/services/transcriptionService.ts';
import { encryptSecret } from '../../src/server/services/secretCrypto.ts';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  [PASS] ${name}`); }
  catch (e: any) { failed++; console.error(`  [FAIL] ${name} — ${e?.message || e}`); }
}

// Minimal but structurally valid PNG header (signature + IHDR 1x1).
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0x00, 0x00, 0x00, 0x0d]),
  Buffer.from('IHDR', 'ascii'),
  Buffer.from([0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x00, 0x00, 0x00, 0x00]),
]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'ascii');

async function main() {
  const srv = await startTestServer({ seedDemo: true });
  const db: any = srv.db;
  try {
    const companyId = await db.withSystemDb(async (tx: any) =>
      Number((await tx.query(`SELECT id FROM companies ORDER BY id ASC LIMIT 1`)).rows[0].id));
    const companyB = await db.withSystemDb(async (tx: any) =>
      Number((await tx.query(`SELECT id FROM companies ORDER BY id DESC LIMIT 1`)).rows[0].id));
    const adminId = await db.withSystemDb(async (tx: any) =>
      Number((await tx.query(`SELECT id FROM users WHERE username='admin'`)).rows[0].id));
    const actor = { userId: adminId, username: 'admin' };

    // Configure AI for company A only (company B stays unconfigured).
    await db.withCompanyDb(companyId, (tx: any) => tx.query(
      `INSERT INTO ai_config (company_id, provider, api_key_encrypted, model_name, enabled)
       VALUES ($1,'openai',$2,'gpt-4o',TRUE)`,
      [companyId, encryptSecret('test-key')]
    ), adminId);
    await db.withCompanyDb(companyId, (tx: any) => tx.query(
      `INSERT INTO ai_budgets (company_id, monthly_token_limit, monthly_cost_limit) VALUES ($1,1000000,0)
       ON CONFLICT (company_id) DO UPDATE SET monthly_token_limit = EXCLUDED.monthly_token_limit`,
      [companyId]), adminId);

    const stub = (obj: any) => async (_cfg: any, _msgs: any) => ({
      content: typeof obj === 'string' ? obj : JSON.stringify(obj),
      model: 'stub-model',
      usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 },
    });

    const createStoredFile = async (
      cid: number, fileName: string, contentType: string, buffer: Buffer
    ): Promise<number> => {
      const sha = crypto.createHash('sha256').update(buffer).digest('hex');
      const storageKey = `test_${cid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const dir = path.join(db.config.attachmentsDir, `company_${cid}`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, path.basename(storageKey)), buffer);
      let uploadId = 0;
      await db.withCompanyDb(cid, async (tx: any) => {
        const r = await tx.query(
          `INSERT INTO stored_files
             (company_id, storage_kind, original_name, content_type, size_bytes, sha256_hex, storage_key, created_by)
           VALUES ($1,'local',$2,$3,$4,$5,$6,$7) RETURNING id`,
          [cid, fileName, contentType, buffer.length, sha, storageKey, adminId]
        );
        uploadId = Number(r.rows[0].id);
      }, adminId);
      return uploadId;
    };

    const run = async (cid: number, uploadId: number, obj: any) => {
      const prep: any = await db.withCompanyDb(cid, (tx: any) =>
        transcriptionService.prepareTranscription(tx, cid, actor, uploadId, db.config.attachmentsDir), adminId);
      const raw = await transcriptionService.runTranscriptionProvider(prep, stub(obj));
      return db.withCompanyDb(cid, (tx: any) =>
        transcriptionService.finalizeTranscription(tx, cid, actor, prep, raw), adminId);
    };

    console.log('=== Transcription Service ===\n');

    await test('PNG image is transcribed, structured and persisted', async () => {
      const uploadId = await createStoredFile(companyId, 'notes.png', 'image/png', PNG);
      const out: any = await run(companyId, uploadId, {
        rawText: 'Q1: Solve for x.\nA1: x = 2.',
        blocks: [
          { section: 'Question 1', text: 'Solve for x.', confidence: 0.92, page: null },
          { section: 'Answer', text: 'x = 2.', confidence: 0.88, page: null },
        ],
        confidence: 0.95, warnings: [], metadata: { language: 'en', pageCount: 1 },
      });
      assert.equal(out.format, 'png');
      assert.equal(out.status, 'transcribed');
      assert.ok(out.result.rawText.includes('Solve for x'));
      assert.equal(out.result.blocks.length, 2);
      assert.ok(out.result.confidence > 0.8 && out.result.confidence <= 1);

      const rows = await db.withCompanyDb(companyId, (tx: any) =>
        tx.query(`SELECT company_id, upload_id, raw_text FROM transcriptions WHERE company_id=$1 AND upload_id=$2`,
          [companyId, uploadId]), adminId);
      assert.equal(rows.rows.length, 1, 'one transcription persisted');
      assert.equal(Number(rows.rows[0].upload_id), uploadId);
    });

    await test('PDF input is transcribed with page blocks', async () => {
      const uploadId = await createStoredFile(companyId, 'paper.pdf', 'application/pdf', PDF);
      const out: any = await run(companyId, uploadId, {
        rawText: 'Page 1 text',
        blocks: [{ section: 'Page 1', text: 'Page 1 text', confidence: 0.8, page: 1 }],
        confidence: 0.8, warnings: [], metadata: { language: 'en', pageCount: 1 },
      });
      assert.equal(out.format, 'pdf');
      assert.equal(out.result.blocks[0].page, 1);
      assert.equal(out.result.metadata.detectedFormat, 'pdf');
    });

    await test('low confidence is flagged needs_review with a warning', async () => {
      const uploadId = await createStoredFile(companyId, 'blurry.png', 'image/png', PNG);
      const out: any = await run(companyId, uploadId, {
        rawText: 'unclear note',
        blocks: [{ section: 'Notes', text: 'unclear note', confidence: 0.3, page: null }],
        confidence: 0.3, warnings: [], metadata: { language: null, pageCount: 1 },
      });
      assert.equal(out.status, 'needs_review');
      assert.ok(out.result.warnings.some((w: string) => /confidence/i.test(w)));
    });

    await test('empty extraction is rejected (TRANSCRIPTION_EMPTY)', async () => {
      const uploadId = await createStoredFile(companyId, 'blank.png', 'image/png', PNG);
      await assert.rejects(
        () => run(companyId, uploadId, {
          rawText: '', blocks: [], confidence: 0, warnings: [], metadata: { language: null, pageCount: 1 },
        }),
        (e: any) => e?.code === 'TRANSCRIPTION_EMPTY'
      );
    });

    await test('unreadable model output is rejected (TRANSCRIPTION_INVALID)', async () => {
      const uploadId = await createStoredFile(companyId, 'bad.png', 'image/png', PNG);
      await assert.rejects(
        () => run(companyId, uploadId, 'this is not json'),
        (e: any) => e?.code === 'TRANSCRIPTION_INVALID'
      );
    });

    await test('unsupported stored file type is rejected', async () => {
      const uploadId = await createStoredFile(companyId, 'a.txt', 'text/plain', Buffer.from('hello'));
      await assert.rejects(
        () => db.withCompanyDb(companyId, (tx: any) =>
          transcriptionService.prepareTranscription(tx, companyId, actor, uploadId, db.config.attachmentsDir), adminId),
        (e: any) => e?.code === 'TRANSCRIPTION_FORMAT_UNSUPPORTED'
      );
    });

    await test('missing upload is rejected (UPLOAD_NOT_FOUND)', async () => {
      await assert.rejects(
        () => db.withCompanyDb(companyId, (tx: any) =>
          transcriptionService.prepareTranscription(tx, companyId, actor, 999999, db.config.attachmentsDir), adminId),
        (e: any) => e?.code === 'UPLOAD_NOT_FOUND'
      );
    });

    await test('company isolation: another company cannot read the upload', async () => {
      const bUpload = await createStoredFile(companyB, 'b.png', 'image/png', PNG);
      await assert.rejects(
        () => db.withCompanyDb(companyId, (tx: any) =>
          transcriptionService.prepareTranscription(tx, companyId, actor, bUpload, db.config.attachmentsDir), adminId),
        (e: any) => e?.code === 'UPLOAD_NOT_FOUND',
        'company A must not see company B upload'
      );
    });

    await test('unconfigured AI is rejected (AI_NOT_CONFIGURED)', async () => {
      const bUpload = await createStoredFile(companyB, 'b2.png', 'image/png', PNG);
      await assert.rejects(
        () => db.withCompanyDb(companyB, (tx: any) =>
          transcriptionService.prepareTranscription(tx, companyB, actor, bUpload, db.config.attachmentsDir), adminId),
        (e: any) => e?.code === 'AI_NOT_CONFIGURED'
      );
    });

    await test('gemini-4-carbon is accepted for transcription', async () => {
      await db.withCompanyDb(companyId, (tx: any) => tx.query(
        `UPDATE ai_config SET provider='gemini', model_name='gemini-4-carbon' WHERE company_id=$1`,
        [companyId]), adminId);
      const uploadId = await createStoredFile(companyId, 'gem.png', 'image/png', PNG);
      const out: any = await run(companyId, uploadId, {
        rawText: 'Gemini text', blocks: [{ section: 'S', text: 'Gemini text', confidence: 0.9 }],
        confidence: 0.9, warnings: [], metadata: { language: 'en', pageCount: 1 },
      });
      assert.equal(out.result.rawText, 'Gemini text');
      // Restore openai for later tests.
      await db.withCompanyDb(companyId, (tx: any) => tx.query(
        `UPDATE ai_config SET provider='openai', model_name='gpt-4o' WHERE company_id=$1`,
        [companyId]), adminId);
    });

    await test('unsupported text-only model is rejected (TRANSCRIPTION_PROVIDER_UNSUPPORTED)', async () => {
      await db.withCompanyDb(companyId, (tx: any) => tx.query(
        `UPDATE ai_config SET provider='openai', model_name='gpt-3.5-turbo-instruct' WHERE company_id=$1`,
        [companyId]), adminId);
      const uploadId = await createStoredFile(companyId, 'x.png', 'image/png', PNG);
      await assert.rejects(
        () => db.withCompanyDb(companyId, (tx: any) =>
          transcriptionService.prepareTranscription(tx, companyId, actor, uploadId, db.config.attachmentsDir), adminId),
        (e: any) => e?.code === 'TRANSCRIPTION_PROVIDER_UNSUPPORTED'
      );
      await db.withCompanyDb(companyId, (tx: any) => tx.query(
        `UPDATE ai_config SET provider='openai', model_name='gpt-4o' WHERE company_id=$1`,
        [companyId]), adminId);
    });

    console.log('\n=== Transcription Endpoint ===\n');

    await test('POST requires authentication (401)', async () => {
      const anon = createCookieClient(srv.baseUrl);
      const res = await anon.request('POST', `/api/uploads/1/transcribe`);
      assert.equal(res.status, 401);
    });

    await test('POST rejects an invalid upload id (400)', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const res = await client.request('POST', `/api/uploads/0/transcribe`);
      assert.equal(res.status, 400);
    });

    await test('POST returns 404 for a missing upload (no provider call)', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const res = await client.request('POST', `/api/uploads/999999/transcribe`);
      assert.equal(res.status, 404);
      assert.equal(res.json?.code, 'UPLOAD_NOT_FOUND');
    });

    await test('GET returns 404 when no transcription exists yet', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const uploadId = await createStoredFile(companyId, 'fresh.png', 'image/png', PNG);
      const res = await client.request('GET', `/api/uploads/${uploadId}/transcribe`);
      assert.equal(res.status, 404);
      assert.equal(res.json?.code, 'TRANSCRIPTION_NOT_FOUND');
    });

    console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
    if (failed) process.exitCode = 1;
  } finally {
    await srv.close();
  }
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });