import test from 'node:test';
import assert from 'node:assert/strict';
import { renderPublicVerifyHtml } from '../../src/server/routes/publicVerifyCertificateTemplate.ts';
import type { QrVerificationResult } from '../../src/server/services/documentQrService.ts';

function makeResult(overrides: Partial<QrVerificationResult> = {}): QrVerificationResult {
  return {
    valid: true,
    verificationState: 'authentic',
    documentType: 'Partnership Agreement',
    documentKind: 'printing_contract',
    documentId: 260413054,
    documentNumber: 'VD-EMP-W7T',
    companyName: 'Mypryme',
    issueDate: '2026-04-13',
    status: 'active',
    documentVersion: 1,
    integrityStatus: 'verified',
    revoked: false,
    voided: false,
    cancelled: false,
    superseded: false,
    downloadAuthorized: false,
    verifiedAt: '2026-04-13T10:00:00.000Z',
    documentHash: 'b812b4b55c28a1d3e9f40123456789abcdef0123456789abcdef0123456789ab',
    ...overrides,
  };
}

test('renders Certificate of Authenticity card with all required structured sections and metadata', () => {
  const html = renderPublicVerifyHtml(makeResult(), 'Mypryme');

  for (const expected of [
    'VERIFICATION RESULT',
    'Certificate of authenticity',
    'PARTNERSHIP AGREEMENT',
    'AUTHENTIC',
    'VERIFIED DOCUMENT',
    'This document has been verified against a signed verification record.',
    'REFERENCE CODE',
    'VD-EMP-W7T',
    'ISSUED BY',
    'Mypryme',
    'DOCUMENT ID',
    'PRIN-260413054',
    'VERSION',
    'Version 1',
    'ISSUED ON',
    '13 April 2026',
    'EXPIRES ON',
    'No expiry set',
    'INTEGRITY CHECKSUM',
    'STATUS',
    'Authentic (Active)',
    'RECIPIENT GUIDANCE',
    'This verification page is generated from a signed payload.',
    'does not display confidential document contents',
  ]) {
    assert.ok(html.includes(expected), `Expected certificate HTML to contain "${expected}"`);
  }
});

test('renders distinct visual states safely and escapes HTML in untrusted fallback params', () => {
  const tampered = renderPublicVerifyHtml(
    makeResult({
      valid: false,
      verificationState: 'integrity_mismatch',
      integrityStatus: 'mismatch',
      status: 'integrity_mismatch',
    }),
    'Mypryme'
  );
  assert.ok(tampered.includes('INTEGRITY MISMATCH'));
  assert.ok(tampered.includes('Integrity Mismatch Detected'));
  assert.ok(tampered.includes('Mismatch'));

  const revoked = renderPublicVerifyHtml(
    makeResult({
      valid: false,
      verificationState: 'revoked',
      revoked: true,
      status: 'revoked',
    }),
    'Mypryme'
  );
  assert.ok(revoked.includes('REVOKED'));
  assert.ok(revoked.includes('Revoked'));

  const unavailable = renderPublicVerifyHtml(
    makeResult({
      valid: false,
      verificationState: 'verification_unavailable',
      integrityStatus: 'unavailable',
      status: 'verification_unavailable',
    }),
    'Document Verification'
  );
  assert.ok(unavailable.includes('Verification Temporarily Unavailable'));
  assert.ok(unavailable.includes('does not indicate the document is invalid'));

  const xssAttempt = renderPublicVerifyHtml(
    makeResult({
      valid: false,
      verificationState: 'invalid',
      documentType: '',
      documentKind: undefined,
      documentId: undefined,
      documentNumber: undefined,
      companyName: undefined,
      documentHash: null,
      integrityStatus: 'not_applicable',
      status: 'not_found',
    }),
    'Document Verification',
    { doc: '<script>alert(1)</script>', num: '<img src=x onerror=alert(2)>' }
  );
  assert.ok(!xssAttempt.includes('<script>alert(1)</script>'));
  assert.ok(xssAttempt.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(xssAttempt.includes('&lt;img src=x onerror=alert(2)&gt;'));
  assert.ok(xssAttempt.includes('Not recognised'));
});
