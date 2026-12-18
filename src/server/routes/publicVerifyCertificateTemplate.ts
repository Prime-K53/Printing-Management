import type * as documentQrService from '../services/documentQrService.ts';
import { formatIntegrityChecksum } from '../../pdf/documentIdentity.ts';

function esc(v: unknown): string {
  return String(v ?? '').replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)
  );
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function formatHumanDate(raw: unknown): string {
  if (!raw) return '—';
  const s = String(raw).trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]) - 1;
    const d = Number(isoMatch[3]);
    if (m >= 0 && m < 12 && d >= 1 && d <= 31) {
      return `${d} ${MONTHS[m]} ${y}`;
    }
  }
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return `${parsed.getUTCDate()} ${MONTHS[parsed.getUTCMonth()]} ${parsed.getUTCFullYear()}`;
  }
  return s;
}

function formatStatusSuffix(rawStatus: unknown): string {
  const s = String(rawStatus || '').trim();
  if (!s || s.toLowerCase() === 'authentic' || s.toLowerCase() === 'missing_token') return '';
  return s
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function buildShieldSvg(tone: 'emerald' | 'amber' | 'rose'): string {
  if (tone === 'emerald') {
    return `<svg viewBox="0 0 64 64" width="52" height="52" aria-hidden="true" role="img">
  <defs>
    <linearGradient id="shieldBlue" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#3b82f6"/>
      <stop offset="100%" stop-color="#1d4ed8"/>
    </linearGradient>
    <linearGradient id="shieldCheck" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#4ade80"/>
      <stop offset="100%" stop-color="#15803d"/>
    </linearGradient>
  </defs>
  <path d="M32 5 L53 13 V30 C53 43.5 43.8 54.4 32 59 C20.2 54.4 11 43.5 11 30 V13 L32 5 Z" fill="url(#shieldBlue)" stroke="#1e3a8a" stroke-width="1.5"/>
  <path d="M32 9.5 L48.5 16 V30 C48.5 40.8 41.2 49.6 32 53.6 C22.8 49.6 15.5 40.8 15.5 30 V16 L32 9.5 Z" fill="#ffffff" fill-opacity="0.94"/>
  <rect x="22" y="18" width="20" height="22" rx="2.5" fill="#e2e8f0" stroke="#94a3b8" stroke-width="1"/>
  <line x1="25.5" y1="23.5" x2="38.5" y2="23.5" stroke="#475569" stroke-width="2" stroke-linecap="round"/>
  <line x1="25.5" y1="28" x2="36.5" y2="28" stroke="#64748b" stroke-width="2" stroke-linecap="round"/>
  <path d="M21 32.5 L29.5 41.5 L49.5 21.5 L45.5 17.5 L29.5 33.5 L24.5 28.5 Z" fill="url(#shieldCheck)" stroke="#14532d" stroke-width="1.2" stroke-linejoin="round"/>
</svg>`;
  }

  const fillStart = tone === 'amber' ? '#f59e0b' : '#ef4444';
  const fillEnd = tone === 'amber' ? '#b45309' : '#991b1b';
  const stroke = tone === 'amber' ? '#78350f' : '#7f1d1d';
  const inner = tone === 'amber' ? '#fffbeb' : '#fef2f2';
  const glyph =
    tone === 'amber'
      ? `<path d="M32 21 V35" stroke="${stroke}" stroke-width="4" stroke-linecap="round"/><circle cx="32" cy="43" r="2.5" fill="${stroke}"/>`
      : `<path d="M24 24 L40 40 M40 24 L24 40" stroke="${stroke}" stroke-width="4" stroke-linecap="round"/>`;

  return `<svg viewBox="0 0 64 64" width="52" height="52" aria-hidden="true" role="img">
  <defs>
    <linearGradient id="shieldWarn" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${fillStart}"/>
      <stop offset="100%" stop-color="${fillEnd}"/>
    </linearGradient>
  </defs>
  <path d="M32 5 L53 13 V30 C53 43.5 43.8 54.4 32 59 C20.2 54.4 11 43.5 11 30 V13 L32 5 Z" fill="url(#shieldWarn)" stroke="${stroke}" stroke-width="1.5"/>
  <path d="M32 9.5 L48.5 16 V30 C48.5 40.8 41.2 49.6 32 53.6 C22.8 49.6 15.5 40.8 15.5 30 V16 L32 9.5 Z" fill="${inner}"/>
  ${glyph}
</svg>`;
}

export function renderPublicVerifyHtml(
  result: documentQrService.QrVerificationResult,
  companyName: string,
  fallbackMeta?: { doc?: string; num?: string }
): string {
  const state = result.verificationState;

  let statusHeadline = 'Not recognised';
  let pillLabel = 'NOT RECOGNISED';
  let tone: 'emerald' | 'amber' | 'rose' = 'rose';
  let pillBg = '#fee2e2';
  let pillText = '#991b1b';
  let leadStatement =
    'No signed verification record matched the provided token. Confirm the full QR code URL or contact the issuing organization.';

  if (state === 'authentic' || result.valid) {
    statusHeadline = 'Authentic';
    pillLabel = 'AUTHENTIC';
    tone = 'emerald';
    pillBg = '#dceee2';
    pillText = '#153e2f';
    leadStatement = 'This document has been verified against a signed verification record.';
  } else if (state === 'verification_unavailable') {
    statusHeadline = 'Verification Temporarily Unavailable';
    pillLabel = 'TEMPORARILY UNAVAILABLE';
    tone = 'amber';
    pillBg = '#fef3c7';
    pillText = '#92400e';
    leadStatement =
      'Verification could not be confirmed due to a temporary service interruption. Please try scanning again shortly. This does not indicate the document is invalid.';
  } else if (state === 'integrity_mismatch') {
    statusHeadline = 'Integrity Mismatch Detected';
    pillLabel = 'INTEGRITY MISMATCH';
    tone = 'rose';
    pillBg = '#fee2e2';
    pillText = '#991b1b';
    leadStatement =
      'The live document record no longer matches its signed verification fingerprint. Any change to document contents invalidates the check.';
  } else if (state === 'revoked' || result.revoked) {
    statusHeadline = 'Revoked';
    pillLabel = 'REVOKED';
    tone = 'rose';
    pillBg = '#fee2e2';
    pillText = '#991b1b';
    leadStatement =
      'This verification certificate has been explicitly revoked by the issuing organization.';
  } else if (state === 'superseded' || result.superseded) {
    statusHeadline = 'Superseded by Newer Version';
    pillLabel = 'SUPERSEDED';
    tone = 'amber';
    pillBg = '#fef3c7';
    pillText = '#92400e';
    leadStatement =
      'This verification record belongs to an earlier edition and has been replaced by a newer signed version.';
  } else if (state === 'cancelled' || result.cancelled) {
    statusHeadline = 'Cancelled';
    pillLabel = 'CANCELLED';
    tone = 'rose';
    pillBg = '#fee2e2';
    pillText = '#991b1b';
    leadStatement = 'The underlying document has been marked cancelled in the issuing ledger.';
  } else if (state === 'void' || result.voided) {
    statusHeadline = 'Voided';
    pillLabel = 'VOIDED';
    tone = 'rose';
    pillBg = '#fee2e2';
    pillText = '#991b1b';
    leadStatement = 'The underlying document has been voided in the issuing ledger.';
  }

  const rawDocType =
    result.documentType ||
    (result.documentKind
      ? String(result.documentKind).replace(/_/g, ' ')
      : fallbackMeta?.doc
      ? String(fallbackMeta.doc).replace(/_/g, ' ')
      : 'Verified Document');
  const docTypeDisplay = String(rawDocType).trim().toUpperCase();

  const referenceCode =
    result.documentNumber || fallbackMeta?.num || (result.documentId ? `REF-${result.documentId}` : 'Not supplied');

  const issuedBy =
    result.companyName ||
    (companyName && companyName !== 'Document Verification' ? companyName : 'Issuing Organization');

  const docPrefix = (result.documentKind || fallbackMeta?.doc || 'DOC')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 4) || 'DOC';
  const documentIdDisplay =
    result.documentId != null && Number(result.documentId) > 0
      ? `${docPrefix}-${String(result.documentId).padStart(6, '0')}`
      : 'Unassigned';

  const versionDisplay =
    result.documentVersion != null
      ? `Version ${result.documentVersion}`
      : result.documentId
      ? 'Version 1'
      : '—';

  const issuedOnDisplay = formatHumanDate(
    result.issueDate || (result.createdAt ? String(result.createdAt).slice(0, 10) : undefined)
  );

  const expiresOnDisplay =
    state === 'superseded'
      ? 'Superseded'
      : state === 'revoked'
      ? 'Revoked'
      : 'No expiry set';

  const checksumDisplay = formatIntegrityChecksum(result.documentHash, result.integrityStatus);

  const liveSubStatus =
    state === 'authentic' ? formatStatusSuffix(result.status) : '';
  const statusDetail = liveSubStatus ? `${statusHeadline} (${liveSubStatus})` : statusHeadline;

  const shieldSvg = buildShieldSvg(tone);
  const shieldGlow =
    tone === 'emerald'
      ? 'rgba(52, 211, 153, 0.45)'
      : tone === 'amber'
      ? 'rgba(245, 158, 11, 0.45)'
      : 'rgba(239, 68, 68, 0.4)';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(statusHeadline)} — ${esc(rawDocType)} | ${esc(issuedBy)}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    min-height: 100%;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
    color: #182b23;
    background: #0d1f1a;
  }
  body {
    min-height: 100vh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 36px 18px;
    background:
      radial-gradient(ellipse 68% 48% at 14% 38%, rgba(62, 168, 120, 0.22) 0%, transparent 65%),
      radial-gradient(ellipse 65% 42% at 50% 96%, rgba(220, 236, 224, 0.14) 0%, transparent 60%),
      radial-gradient(ellipse 55% 45% at 88% 20%, rgba(36, 98, 76, 0.28) 0%, transparent 62%),
      linear-gradient(158deg, #0b1b17 0%, #132c24 46%, #0a1714 100%);
  }
  body::before, body::after {
    content: "";
    position: fixed;
    border-radius: 50%;
    filter: blur(70px);
    pointer-events: none;
    z-index: 0;
  }
  body::before {
    width: 26.25rem;
    height: 26.25rem;
    background: radial-gradient(circle, rgba(52, 211, 153, 0.32), transparent 65%);
    top: -120px;
    left: -100px;
    animation: orb-drift-a 16s ease-in-out infinite alternate;
  }
  body::after {
    width: 460px;
    height: 460px;
    background: radial-gradient(circle, rgba(59, 130, 246, 0.26), transparent 65%);
    bottom: -160px;
    right: -120px;
    animation: orb-drift-b 20s ease-in-out infinite alternate;
  }
  @keyframes orb-drift-a {
    from { transform: translate(0, 0) scale(1); }
    to { transform: translate(60px, 40px) scale(1.12); }
  }
  @keyframes orb-drift-b {
    from { transform: translate(0, 0) scale(1.08); }
    to { transform: translate(-50px, -36px) scale(0.96); }
  }
  .cert-slab {
    position: relative;
    z-index: 1;
    overflow: hidden;
    width: 100%;
    max-width: 536px;
    background: linear-gradient(168deg, #f6f8f1 0%, #ecf1e6 100%);
    border-radius: 22px;
    padding: 13px;
    border: 1px solid rgba(255, 255, 255, 0.72);
    box-shadow:
      0 30px 70px rgba(0, 0, 0, 0.52),
      0 6px 18px rgba(8, 22, 17, 0.28),
      inset 0 1px 0 rgba(255, 255, 255, 0.85);
    animation: cert-in 0.7s cubic-bezier(0.22, 1, 0.36, 1) backwards;
    transition: transform 0.35s ease, box-shadow 0.35s ease;
  }
  .cert-slab::after {
    content: "";
    position: absolute;
    inset: 0;
    background: linear-gradient(115deg, transparent 30%, rgba(255, 255, 255, 0.35) 48%, transparent 62%);
    transform: translateX(-120%);
    animation: sheen 1.4s ease 0.35s 1 both;
    pointer-events: none;
  }
  @keyframes cert-in {
    from { opacity: 0; transform: translateY(18px) scale(0.985); }
    to { opacity: 1; transform: none; }
  }
  @keyframes sheen {
    to { transform: translateX(120%); }
  }
  @media (hover: hover) {
    .cert-slab:hover {
      transform: translateY(-3px);
      box-shadow:
        0 38px 84px rgba(0, 0, 0, 0.56),
        0 8px 22px rgba(8, 22, 17, 0.3),
        inset 0 1px 0 rgba(255, 255, 255, 0.85);
    }
  }
  .cert-frame {
    border: 1px solid rgba(28, 62, 49, 0.17);
    border-radius: 13px;
    padding: 32px 32px 26px;
    background: linear-gradient(180deg, rgba(255, 255, 255, 0.44) 0%, rgba(244, 247, 239, 0.12) 100%);
  }
  .cert-header {
    text-align: center;
    padding-bottom: 22px;
    border-bottom: 1px solid rgba(28, 62, 49, 0.12);
  }
  .shield-wrap {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 12px;
    filter: drop-shadow(0 6px 16px var(--shield-glow, rgba(52, 211, 153, 0.4)));
    animation: shield-pulse 2.6s ease-in-out infinite;
  }
  @keyframes shield-pulse {
    0%, 100% { transform: scale(1); }
    50% { transform: scale(1.05); }
  }
  .kicker {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: #3f534b;
    margin: 0;
  }
  .cert-title {
    margin: 7px 0 6px;
    font-size: 27px;
    line-height: 1.18;
    font-weight: 700;
    letter-spacing: -0.02em;
    background-image: linear-gradient(120deg, #162b23 20%, #1f6b4a 55%, #162b23 85%);
    -webkit-background-clip: text;
    background-clip: text;
    -webkit-text-fill-color: transparent;
    color: #162b23;
  }
  .doc-subtitle {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #4c5f57;
  }
  .status-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-top: 16px;
    padding: 7px 26px;
    border-radius: 999px;
    background-color: ${pillBg};
    background-image: linear-gradient(180deg, rgba(255, 255, 255, 0.45), rgba(255, 255, 255, 0) 55%);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.6), 0 4px 14px rgba(8, 22, 17, 0.1);
    color: ${pillText};
    font-size: 12.5px;
    font-weight: 700;
    letter-spacing: 0.09em;
    text-transform: uppercase;
  }
  .status-pill::before {
    content: "";
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.75;
    margin-right: 8px;
  }
  .verified-doc-section {
    text-align: center;
    padding: 22px 6px;
    border-bottom: 1px solid rgba(28, 62, 49, 0.12);
  }
  .section-kicker {
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: #546860;
    margin: 0 0 8px;
  }
  .verified-doc-name {
    margin: 0 0 10px;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: #162b23;
    word-break: break-word;
  }
  .verified-statement {
    margin: 0 auto;
    max-width: 39ch;
    font-size: 13.5px;
    line-height: 1.55;
    color: #2c4138;
  }
  .meta-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    column-gap: 24px;
    margin-top: 6px;
  }
  .meta-cell {
    padding: 13px 0;
    border-bottom: 1px solid rgba(28, 62, 49, 0.11);
    min-width: 0;
    animation: meta-in 0.55s cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  .meta-cell:nth-child(1) { animation-delay: 0.15s; }
  .meta-cell:nth-child(2) { animation-delay: 0.2s; }
  .meta-cell:nth-child(3) { animation-delay: 0.25s; }
  .meta-cell:nth-child(4) { animation-delay: 0.3s; }
  .meta-cell:nth-child(5) { animation-delay: 0.35s; }
  .meta-cell:nth-child(6) { animation-delay: 0.4s; }
  .meta-cell:nth-child(7) { animation-delay: 0.45s; }
  .meta-cell:nth-child(8) { animation-delay: 0.5s; }
  @keyframes meta-in {
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: none; }
  }
  .meta-label {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.13em;
    text-transform: uppercase;
    color: #566961;
    margin-bottom: 4px;
  }
  .meta-value {
    font-size: 14px;
    font-weight: 600;
    color: #152820;
    line-height: 1.35;
    word-break: break-word;
    font-variant-numeric: tabular-nums;
  }
  .guidance {
    margin-top: 18px;
    padding-top: 2px;
  }
  .guidance-label {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.13em;
    text-transform: uppercase;
    color: #566961;
    margin: 0 0 6px;
  }
  .guidance-text {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.55;
    color: #2f433b;
  }
  .guidance-note {
    margin: 8px 0 0;
    font-size: 11.5px;
    line-height: 1.48;
    color: #52655d;
  }
  @media (max-width: 520px) {
    body { padding: 20px 12px; }
    .cert-slab { padding: 10px; border-radius: 18px; }
    .cert-frame { padding: 24px 18px 20px; }
    .cert-title { font-size: 23px; }
    .verified-doc-name { font-size: 18px; }
    .meta-grid { grid-template-columns: 1fr; }
  }
  @media (prefers-reduced-motion: reduce) {
    body::before, body::after,
    .cert-slab, .cert-slab::after,
    .shield-wrap, .meta-cell {
      animation: none;
    }
    .cert-slab { transition: none; }
  }
  @media print {
    body { background: #ffffff; padding: 0; }
    body::before, body::after, .cert-slab::after { display: none; }
    .cert-slab { box-shadow: none; border: 1px solid #cbd5e1; max-width: 100%; }
  }
</style>
</head>
<body>
  <main class="cert-slab" role="main" aria-label="Document Verification Certificate">
    <div class="cert-frame">
      <header class="cert-header">
        <div class="shield-wrap" style="--shield-glow:${shieldGlow}">${shieldSvg}</div>
        <p class="kicker">VERIFICATION RESULT</p>
        <h1 class="cert-title">Certificate of authenticity</h1>
        <p class="doc-subtitle">${esc(docTypeDisplay)}</p>
        <div class="status-pill" role="status">${esc(pillLabel)}</div>
      </header>

      <section class="verified-doc-section" aria-label="Verified Document Summary">
        <p class="section-kicker">VERIFIED DOCUMENT</p>
        <h2 class="verified-doc-name">${esc(docTypeDisplay)}</h2>
        <p class="verified-statement">${esc(leadStatement)}</p>
      </section>

      <section class="meta-grid" aria-label="Certificate Metadata">
        <div class="meta-cell">
          <div class="meta-label">REFERENCE CODE</div>
          <div class="meta-value">${esc(referenceCode)}</div>
        </div>
        <div class="meta-cell">
          <div class="meta-label">ISSUED BY</div>
          <div class="meta-value">${esc(issuedBy)}</div>
        </div>

        <div class="meta-cell">
          <div class="meta-label">DOCUMENT ID</div>
          <div class="meta-value">${esc(documentIdDisplay)}</div>
        </div>
        <div class="meta-cell">
          <div class="meta-label">VERSION</div>
          <div class="meta-value">${esc(versionDisplay)}</div>
        </div>

        <div class="meta-cell">
          <div class="meta-label">ISSUED ON</div>
          <div class="meta-value">${esc(issuedOnDisplay)}</div>
        </div>
        <div class="meta-cell">
          <div class="meta-label">EXPIRES ON</div>
          <div class="meta-value">${esc(expiresOnDisplay)}</div>
        </div>

        <div class="meta-cell">
          <div class="meta-label">INTEGRITY CHECKSUM</div>
          <div class="meta-value">${esc(checksumDisplay)}</div>
        </div>
        <div class="meta-cell">
          <div class="meta-label">STATUS</div>
          <div class="meta-value">${esc(statusDetail)}</div>
        </div>
      </section>

      <footer class="guidance">
        <p class="guidance-label">RECIPIENT GUIDANCE</p>
        <p class="guidance-text">This verification page is generated from a signed payload. Any change to the document metadata invalidates the signature and fails the check.</p>
        <p class="guidance-note">This page confirms registry authenticity and document status only. It does not display confidential document contents, financial details, or customer/employee information.</p>
      </footer>
    </div>
  </main>
</body>
</html>`;
}
