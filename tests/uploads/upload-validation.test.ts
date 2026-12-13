import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectFormat,
  formatFromFileName,
  formatFromMime,
  UPLOAD_MAX_BYTES,
  validateUpload,
} from '../../src/server/services/uploadValidation.ts';

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'ascii');
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('IHDR-fake-body', 'ascii'),
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
// Legacy Word OLE2 compound header.
const DOC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);
// Minimal DOCX: ZIP local header + stored "word/document.xml".
const DOCX = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.from('word/document.xml', 'ascii'),
]);

test('detectFormat identifies PDF/PNG/JPEG from magic bytes', () => {
  assert.equal(detectFormat(PDF), 'pdf');
  assert.equal(detectFormat(PNG), 'png');
  assert.equal(detectFormat(JPEG), 'jpeg');
  assert.equal(detectFormat(Buffer.from('not a real file', 'utf8')), null);
  assert.equal(detectFormat(Buffer.alloc(0)), null);
});

test('formatFromFileName / formatFromMime resolve aliases', () => {
  assert.equal(formatFromFileName('scan.PDF'), 'pdf');
  assert.equal(formatFromFileName('photo.jpeg'), 'jpeg');
  assert.equal(formatFromFileName('image.jpg'), 'jpeg');
  assert.equal(formatFromFileName('notes.txt'), null);
  assert.equal(formatFromMime('image/png'), 'png');
  assert.equal(formatFromMime('image/jpg; charset=binary'), 'jpeg');
  assert.equal(formatFromMime('application/zip'), null);
  assert.equal(formatFromFileName('letter.doc'), 'doc');
  assert.equal(formatFromFileName('letter.docx'), 'docx');
  assert.equal(formatFromMime('application/msword'), 'doc');
  assert.equal(
    formatFromMime('application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    'docx'
  );
});

test('validateUpload accepts genuine PDF/PNG/JPEG bytes', () => {
  for (const [buffer, format] of [
    [PDF, 'pdf'],
    [PNG, 'png'],
    [JPEG, 'jpeg'],
    [DOC, 'doc'],
    [DOCX, 'docx'],
  ] as const) {
    const res = validateUpload({ fileName: `file.${format}`, contentType: '', buffer });
    assert.equal(res.ok, true);
    assert.equal(res.format, format);
    assert.equal(res.code, 'UPLOAD_OK');
    assert.equal(res.sizeBytes, buffer.length);
  }
});

test('validateUpload rejects empty content', () => {
  const res = validateUpload({ fileName: 'empty.pdf', buffer: Buffer.alloc(0) });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'UPLOAD_EMPTY');
});

test('validateUpload rejects files above the size limit', () => {
  const res = validateUpload({
    fileName: 'big.pdf',
    contentType: 'application/pdf',
    size: UPLOAD_MAX_BYTES + 1,
    buffer: PDF,
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'UPLOAD_TOO_LARGE');
});

test('validateUpload rejects unsupported / corrupt bytes', () => {
  const res = validateUpload({
    fileName: 'evil.pdf',
    contentType: 'application/pdf',
    buffer: Buffer.from('MZ not really a pdf', 'utf8'),
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'UPLOAD_UNSUPPORTED');
});

test('validateUpload rejects a declared type that conflicts with the bytes', () => {
  const res = validateUpload({
    fileName: 'actually-a-pdf.png',
    contentType: 'image/png',
    buffer: PDF,
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'UPLOAD_TYPE_MISMATCH');
  assert.equal(res.format, 'pdf');
});

test('validateUpload falls back to filename/MIME when no bytes are supplied', () => {
  const byName = validateUpload({ fileName: 'contract.pdf', size: 1234 });
  assert.equal(byName.ok, true);
  assert.equal(byName.format, 'pdf');

  const byMime = validateUpload({ contentType: 'image/jpeg', size: 1234 });
  assert.equal(byMime.ok, true);
  assert.equal(byMime.format, 'jpeg');

  const unknown = validateUpload({ fileName: 'archive.zip', size: 1234 });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, 'UPLOAD_UNSUPPORTED');
});