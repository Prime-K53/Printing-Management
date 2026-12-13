/**
 * Exam redesign service + endpoint integration tests.
 *
 * Real PGlite + real redesignService; the provider is a stub (no network).
 * Covers redesign from a transcription, needs_review handling, company
 * isolation, consistency/HTML-escaping, and validation/error cases.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startTestServer, createCookieClient, loginAdmin } from '../helpers/testServer.ts';
import * as redesignService from '../../src/server/services/redesignService.ts';
import { encryptSecret } from '../../src/server/services/secretCrypto.ts';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  [PASS] ${name}`); }
  catch (e: any) { failed++; console.error(`  [FAIL] ${name} — ${e?.message || e}`); }
}

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0x00, 0x00, 0x00, 0x0d]),
  Buffer.from('IHDR', 'ascii'),
  Buffer.from([0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x00, 0x00, 0x00, 0x00]),
]);
// 2x1 landscape PNG (width > height).
const LANDSCAPE_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0x00, 0x00, 0x00, 0x0d]),
  Buffer.from('IHDR', 'ascii'),
  Buffer.from([0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01, 0x08, 0x00, 0x00, 0x00, 0x00]),
]);

const EXAM = {
  title: 'Grade 10 Mathematics — Term 1',
  subject: 'Mathematics',
  grade: 'Grade 10',
  durationMinutes: 90,
  header: {
    institution: 'Prime Press Academy',
    examName: 'Term 1 Examination',
    term: 'Term 1',
    year: '2026',
    candidateName: true,
    candidateNumber: true,
  },
  instructions: ['Answer all questions.', 'Show all working.'],
  sections: [
    {
      title: 'Section A — Short Answers',
      instructions: 'Answer all.',
      questions: [
        { text: 'Simplify 2x + 3x.', marks: 2, type: 'short' },
        { text: 'Solve for x: x + 5 = 12.', marks: 2, type: 'numeric' },
      ],
    },
    {
      title: 'Section B — Structured',
      questions: [{ text: 'Explain the difference between area and perimeter.', marks: 4, type: 'long' }],
    },
  ],
  warnings: [],
};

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
      cid: number,
      buffer: Buffer = PNG,
      name = 'scan.png',
      type = 'image/png'
    ): Promise<number> => {
      const sha = crypto.createHash('sha256').update(buffer).digest('hex');
      const storageKey = `test_${cid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const dir = path.join(db.config.attachmentsDir, `company_${cid}`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, path.basename(storageKey)), buffer);
      let id = 0;
      await db.withCompanyDb(cid, async (tx: any) => {
        const r = await tx.query(
          `INSERT INTO stored_files
             (company_id, storage_kind, original_name, content_type, size_bytes, sha256_hex, storage_key, created_by)
           VALUES ($1,'local',$2,$3,$4,$5,$6,$7) RETURNING id`,
          [cid, name, type, buffer.length, sha, storageKey, adminId]
        );
        id = Number(r.rows[0].id);
      }, adminId);
      return id;
    };

    const createTranscription = async (
      cid: number,
      storedFileId: number,
      opts: { rawText: string; confidence: number; status: string }
    ): Promise<string> => {
      let id = '';
      await db.withCompanyDb(cid, async (tx: any) => {
        const r = await tx.query(
          `INSERT INTO transcriptions
             (company_id, upload_id, stored_file_id, format, raw_text, blocks_jsonb,
              warnings_jsonb, metadata_jsonb, confidence, status, model, prompt_version, created_by)
           VALUES ($1,$2,$3,'png',$4,'[]'::JSONB,'[]'::JSONB,$5::JSONB,$6,$7,'stub','v1',$8)
           RETURNING id::text AS id`,
          [cid, storedFileId, storedFileId, opts.rawText,
           JSON.stringify({ language: 'en', pageCount: 1, detectedFormat: 'png', model: 'stub', promptVersion: 'v1' }),
           opts.confidence, opts.status, adminId]
        );
        id = r.rows[0].id;
      }, adminId);
      return id;
    };

    const run = async (cid: number, transcriptionId: string, obj: any, options: any = {}) => {
      const prep: any = await db.withCompanyDb(cid, (tx: any) =>
        redesignService.prepareRedesign(
          tx, cid, actor, Number(transcriptionId), db.config.attachmentsDir, options
        ), adminId);
      const raw = await redesignService.runRedesignProvider(prep, stub(obj));
      return db.withCompanyDb(cid, (tx: any) =>
        redesignService.finalizeRedesign(tx, cid, actor, prep, raw), adminId);
    };

    console.log('=== Exam Redesign Service ===\n');

    let firstRedesignId = '';

    await test('redesigns a transcription into a consistent, persisted spec', async () => {
      const fileId = await createStoredFile(companyId);
      const tid = await createTranscription(companyId, fileId, {
        rawText: 'Simplify 2x + 3x. Solve for x: x + 5 = 12. Explain area vs perimeter.',
        confidence: 0.9, status: 'transcribed',
      });
      const out: any = await run(companyId, tid, EXAM);
      firstRedesignId = out.id;

      assert.equal(out.spec.sections.length, 2);
      assert.equal(out.spec.totalMarks, 8, 'total marks recomputed from questions');
      assert.equal(out.spec.sections[0].questions[0].number, '1.1');
      assert.equal(out.spec.sections[0].questions[1].number, '1.2');
      assert.equal(out.spec.sections[1].questions[0].number, '2.1');
      assert.ok(out.spec.sections[0].questions[0].answerLines >= 1, 'answer lines defaulted');
      assert.ok(out.renderedHtml.startsWith('<!doctype html>'));
      assert.ok(out.renderedHtml.includes('Grade 10 Mathematics'));
      assert.equal(out.status, 'redesigned');
      assert.equal(out.spec.metadata.sourceTranscriptionId, Number(tid));

      const rows = await db.withCompanyDb(companyId, (tx: any) =>
        tx.query(`SELECT company_id, transcription_id, total_marks FROM exam_redesigns WHERE company_id=$1 AND id=$2`,
          [companyId, out.id]), adminId);
      assert.equal(rows.rows.length, 1, 'redesign persisted');
      assert.equal(Number(rows.rows[0].transcription_id), Number(tid));
    });

    await test('needs_review transcription is flagged cleanly', async () => {
      const fileId = await createStoredFile(companyId);
      const tid = await createTranscription(companyId, fileId, {
        rawText: 'Unclear handwriting about algebra.',
        confidence: 0.35, status: 'needs_review',
      });
      const out: any = await run(companyId, tid, EXAM);
      assert.equal(out.status, 'needs_review');
      assert.ok(out.warnings.some((w: string) => /confidence|review/i.test(w)));
      assert.equal(out.spec.metadata.needsReview, true);
    });

    await test('model HTML is escaped (no injection)', async () => {
      const fileId = await createStoredFile(companyId);
      const tid = await createTranscription(companyId, fileId, {
        rawText: 'Question with markup.', confidence: 0.9, status: 'transcribed',
      });
      const evil = {
        ...EXAM,
        sections: [{ title: 'Section A', questions: [{ text: '<script>alert(1)</script>', marks: 1, type: 'short' }] }],
      };
      const out: any = await run(companyId, tid, evil);
      assert.ok(out.renderedHtml.includes('&lt;script&gt;'), 'script tag escaped');
      assert.ok(!out.renderedHtml.includes('<script>alert'), 'no raw script tag');
    });

    await test('company isolation: another company cannot redesign the transcription', async () => {
      const bFile = await createStoredFile(companyB);
      const bTid = await createTranscription(companyB, bFile, {
        rawText: 'Company B secret exam.', confidence: 0.9, status: 'transcribed',
      });
      await assert.rejects(
        () => db.withCompanyDb(companyId, (tx: any) =>
          redesignService.prepareRedesign(tx, companyId, actor, Number(bTid), db.config.attachmentsDir), adminId),
        (e: any) => e?.code === 'TRANSCRIPTION_NOT_FOUND',
        'company A must not see company B transcription'
      );
    });

    await test('missing transcription is rejected (TRANSCRIPTION_NOT_FOUND)', async () => {
      await assert.rejects(
        () => db.withCompanyDb(companyId, (tx: any) =>
          redesignService.prepareRedesign(tx, companyId, actor, 999999, db.config.attachmentsDir), adminId),
        (e: any) => e?.code === 'TRANSCRIPTION_NOT_FOUND'
      );
    });

    await test('unreadable model output is rejected (REDESIGN_INVALID)', async () => {
      const fileId = await createStoredFile(companyId);
      const tid = await createTranscription(companyId, fileId, {
        rawText: 'Some exam text.', confidence: 0.9, status: 'transcribed',
      });
      await assert.rejects(
        () => run(companyId, tid, 'not json'),
        (e: any) => e?.code === 'REDESIGN_INVALID'
      );
    });

    await test('empty sections are rejected (REDESIGN_EMPTY)', async () => {
      const fileId = await createStoredFile(companyId);
      const tid = await createTranscription(companyId, fileId, {
        rawText: 'Some exam text.', confidence: 0.9, status: 'transcribed',
      });
      await assert.rejects(
        () => run(companyId, tid, { ...EXAM, sections: [] }),
        (e: any) => e?.code === 'REDESIGN_EMPTY'
      );
    });

    await test('unconfigured AI is rejected (AI_NOT_CONFIGURED)', async () => {
      const bFile = await createStoredFile(companyB);
      const bTid = await createTranscription(companyB, bFile, {
        rawText: 'Company B exam.', confidence: 0.9, status: 'transcribed',
      });
      await assert.rejects(
        () => db.withCompanyDb(companyB, (tx: any) =>
          redesignService.prepareRedesign(tx, companyB, actor, Number(bTid), db.config.attachmentsDir), adminId),
        (e: any) => e?.code === 'AI_NOT_CONFIGURED'
      );
    });

    console.log('\n=== Reference Upload Style Extraction ===\n');

    await test('gemini-4-carbon is accepted for redesign', async () => {
      await db.withCompanyDb(companyId, (tx: any) => tx.query(
        `UPDATE ai_config SET provider='gemini', model_name='gemini-4-carbon' WHERE company_id=$1`,
        [companyId]), adminId);
      const fileId = await createStoredFile(companyId);
      const tid = await createTranscription(companyId, fileId, {
        rawText: 'Exam body text.', confidence: 0.9, status: 'transcribed',
      });
      const out: any = await run(companyId, tid, EXAM);
      assert.equal(out.spec.sections.length, 2);
      await db.withCompanyDb(companyId, (tx: any) => tx.query(
        `UPDATE ai_config SET provider='openai', model_name='gpt-4o' WHERE company_id=$1`,
        [companyId]), adminId);
    });

    await test('unsupported model is rejected for redesign (REDESIGN_PROVIDER_UNSUPPORTED)', async () => {
      await db.withCompanyDb(companyId, (tx: any) => tx.query(
        `UPDATE ai_config SET provider='openai', model_name='gpt-3.5-turbo-instruct' WHERE company_id=$1`,
        [companyId]), adminId);
      const fileId = await createStoredFile(companyId);
      const tid = await createTranscription(companyId, fileId, {
        rawText: 'Exam body text.', confidence: 0.9, status: 'transcribed',
      });
      await assert.rejects(
        () => db.withCompanyDb(companyId, (tx: any) =>
          redesignService.prepareRedesign(tx, companyId, actor, Number(tid), db.config.attachmentsDir), adminId),
        (e: any) => e?.code === 'REDESIGN_PROVIDER_UNSUPPORTED'
      );
      await db.withCompanyDb(companyId, (tx: any) => tx.query(
        `UPDATE ai_config SET provider='openai', model_name='gpt-4o' WHERE company_id=$1`,
        [companyId]), adminId);
    });

    await test('merges layout cues from a reference upload (landscape)', async () => {
      const fileId = await createStoredFile(companyId);
      const tid = await createTranscription(companyId, fileId, {
        rawText: 'Exam body text.', confidence: 0.9, status: 'transcribed',
      });
      const refId = await createStoredFile(companyId, LANDSCAPE_PNG, 'ref.png', 'image/png');
      // EXAM omits pageBreaks, so the reference hint should decide.
      const out: any = await run(companyId, tid, EXAM, { referenceUploadId: refId });
      assert.equal(out.spec.metadata.reference.sourceUploadId, refId);
      assert.equal(out.spec.metadata.reference.orientation, 'landscape');
      assert.equal(out.spec.pageBreaks.beforeSections, false, 'landscape reference removes forced breaks');
    });

    await test('reference upload is company-isolated', async () => {
      const fileId = await createStoredFile(companyId);
      const tid = await createTranscription(companyId, fileId, {
        rawText: 'Exam body text.', confidence: 0.9, status: 'transcribed',
      });
      const bRef = await createStoredFile(companyB, LANDSCAPE_PNG, 'bref.png', 'image/png');
      await assert.rejects(
        () => db.withCompanyDb(companyId, (tx: any) =>
          redesignService.prepareRedesign(tx, companyId, actor, Number(tid), db.config.attachmentsDir,
            { referenceUploadId: bRef }), adminId),
        (e: any) => e?.code === 'UPLOAD_NOT_FOUND',
        'company A must not use company B reference upload'
      );
    });

    await test('missing reference upload is rejected (UPLOAD_NOT_FOUND)', async () => {
      const fileId = await createStoredFile(companyId);
      const tid = await createTranscription(companyId, fileId, {
        rawText: 'Exam body text.', confidence: 0.9, status: 'transcribed',
      });
      await assert.rejects(
        () => db.withCompanyDb(companyId, (tx: any) =>
          redesignService.prepareRedesign(tx, companyId, actor, Number(tid), db.config.attachmentsDir,
            { referenceUploadId: 999999 }), adminId),
        (e: any) => e?.code === 'UPLOAD_NOT_FOUND'
      );
    });

    await test('needs_review handling is preserved when a reference is supplied', async () => {
      const fileId = await createStoredFile(companyId);
      const tid = await createTranscription(companyId, fileId, {
        rawText: 'Unclear text.', confidence: 0.3, status: 'needs_review',
      });
      const refId = await createStoredFile(companyId, LANDSCAPE_PNG, 'ref2.png', 'image/png');
      const out: any = await run(companyId, tid, EXAM, { referenceUploadId: refId });
      assert.equal(out.status, 'needs_review');
      assert.ok(out.warnings.some((w: string) => /confidence|review/i.test(w)));
      assert.equal(out.spec.metadata.reference.sourceUploadId, refId);
    });

    console.log('\n=== Exam Redesign Endpoint ===\n');

    await test('POST requires authentication (401)', async () => {
      const anon = createCookieClient(srv.baseUrl);
      const res = await anon.request('POST', `/api/transcriptions/1/redesign`);
      assert.equal(res.status, 401);
    });

    await test('POST rejects an invalid transcription id (400)', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const res = await client.request('POST', `/api/transcriptions/0/redesign`);
      assert.equal(res.status, 400);
    });

    await test('POST returns 404 for a missing transcription (no provider call)', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const res = await client.request('POST', `/api/transcriptions/999999/redesign`);
      assert.equal(res.status, 404);
      assert.equal(res.json?.code, 'TRANSCRIPTION_NOT_FOUND');
    });

    await test('GET returns the persisted redesign (company-scoped)', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const res = await client.request('GET', `/api/redesigns/${firstRedesignId}`);
      assert.equal(res.status, 200);
      assert.equal(res.json?.totalMarks, 8);
      assert.ok(res.json?.renderedHtml?.startsWith('<!doctype html>'));
    });

    await test('GET returns 404 for a missing redesign', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const res = await client.request('GET', `/api/redesigns/999999`);
      assert.equal(res.status, 404);
      assert.equal(res.json?.code, 'REDESIGN_NOT_FOUND');
    });

    await test('export?format=json returns the structured spec', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const res = await client.request('GET', `/api/redesigns/${firstRedesignId}/export?format=json`);
      assert.equal(res.status, 200);
      assert.equal(res.json?.totalMarks, 8);
      assert.equal(res.json?.spec?.sections?.length, 2);
    });

    await test('export?format=html returns print-ready HTML with @page', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const res = await client.request('GET', `/api/redesigns/${firstRedesignId}/export?format=html`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /text\/html/);
      assert.ok(res.text.startsWith('<!doctype html>'));
      assert.ok(res.text.includes('@page'));
      assert.ok(res.text.includes('Grade 10 Mathematics'));
    });

    await test('export?format=pdf returns a PDF document', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const res = await client.request('GET', `/api/redesigns/${firstRedesignId}/export?format=pdf`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /application\/pdf/);
      assert.ok(res.text.startsWith('%PDF'));
      assert.ok(res.text.includes('%%EOF'), 'PDF has a proper trailer');
      assert.ok(res.text.includes('Grade 10 Mathematics'), 'PDF contains the title');
    });

    await test('export?format=docx returns a Word document', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const res = await client.request('GET', `/api/redesigns/${firstRedesignId}/export?format=docx`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /wordprocessingml/);
      assert.ok(res.text.startsWith('PK'));
      assert.ok(res.text.includes('word/document.xml'), 'DOCX contains the main document part');
      assert.ok(res.text.includes('Grade 10 Mathematics'), 'DOCX contains the title');
    });

    await test('export rejects an unsupported format (400)', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const res = await client.request('GET', `/api/redesigns/${firstRedesignId}/export?format=xml`);
      assert.equal(res.status, 400);
    });

    await test('export requires authentication (401)', async () => {
      const anon = createCookieClient(srv.baseUrl);
      const res = await anon.request('GET', `/api/redesigns/${firstRedesignId}/export`);
      assert.equal(res.status, 401);
    });

    await test('PATCH persists edited marks and recalculates totals', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const edited = {
        title: 'Edited Exam',
        sections: [
          {
            title: 'Section A',
            questions: [
              { text: 'Edited Q1', marks: 5 },
              { text: 'Edited Q2', marks: 2.5 },
            ],
          },
        ],
      };
      const res = await client.request('PATCH', `/api/redesigns/${firstRedesignId}`, {
        body: { spec: edited },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json?.totalMarks, 7.5);
      assert.equal(res.json?.spec?.sections?.[0]?.questions?.[0]?.marks, 5);

      const get = await client.request(
        'GET',
        `/api/redesigns/${firstRedesignId}/export?format=json`
      );
      assert.equal(get.json?.totalMarks, 7.5, 'persisted export reflects edits');
    });

    await test('POST export renders an edited spec without persisting', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const edited = {
        title: 'Stateless Edit',
        sections: [{ title: 'S', questions: [{ text: 'Q', marks: 9 }] }],
      };
      const res = await client.request('POST', `/api/redesigns/${firstRedesignId}/export?format=json`, {
        body: { spec: edited },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json?.totalMarks, 9);
      assert.equal(res.json?.title, 'Stateless Edit');

      const get = await client.request(
        'GET',
        `/api/redesigns/${firstRedesignId}/export?format=json`
      );
      assert.equal(get.json?.totalMarks, 7.5, 'stateless export did not persist');
    });

    await test('POST export supports pdf with an edited spec', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const edited = {
        title: 'PDF Edit',
        sections: [{ title: 'S', questions: [{ text: 'Q', marks: 1 }] }],
      };
      const res = await client.request('POST', `/api/redesigns/${firstRedesignId}/export?format=pdf`, {
        body: { spec: edited },
      });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /application\/pdf/);
      assert.ok(res.text.startsWith('%PDF'));
    });

    await test('PATCH requires authentication (401)', async () => {
      const anon = createCookieClient(srv.baseUrl);
      const res = await anon.request('PATCH', `/api/redesigns/${firstRedesignId}`, {
        body: { spec: { title: 'X', sections: [] } },
      });
      assert.equal(res.status, 401);
    });

    await test('PATCH rejects an invalid edited spec (422)', async () => {
      const { client } = await loginAdmin(srv.baseUrl);
      const res = await client.request('PATCH', `/api/redesigns/${firstRedesignId}`, {
        body: { spec: { sections: [] } },
      });
      assert.equal(res.status, 422);
      assert.equal(res.json?.code, 'REDESIGN_INVALID');
    });

    console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
    if (failed) process.exitCode = 1;
  } finally {
    await srv.close();
  }
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });