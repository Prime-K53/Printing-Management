/**
 * Canonical Assessment Completion Receipt Hash & Formatting Helpers
 *
 * Shared identically by:
 * - Backend authoritative receipt payload builder (`printingRecordsService.ts`)
 * - Backend QR verification & live integrity recomputation (`documentQrService.ts`)
 * - Client-side preview fallback when offline/unit-test fixtures run (`PrintingContractsView.tsx`)
 *
 * Uses a zero-dependency FIPS 180-4 SHA-256 implementation over UTF-8 canonical JSON
 * so both Node.js and browser bundles produce the exact same lowercase 64-hex digest.
 */

export function formatCompletionReceiptNumber(
  contractNumber: string,
  assessmentNumber: number
): string {
  const cleanContract = String(contractNumber || '')
    .trim()
    .replace(/^CTR-/i, '');
  const seqNum = Math.max(1, Math.trunc(Number(assessmentNumber) || 1));
  const paddedSeq = String(seqNum).padStart(3, '0');
  return cleanContract ? `CR-${cleanContract}-${paddedSeq}` : `CR-A-${paddedSeq}`;
}

export interface CompletionReceiptHashMaterial {
  milestoneId: number;
  receiptNumber: string;
  contractNumber: string;
  academicYear: string;
  schoolCustomerId: number;
  assessmentNumber: number;
  assessmentLabel: string;
  status: string;
  completedDate: string;
  financialTransactionDate: string;
  learnersCount: number | null;
  actualPagesPerLearner: number | null;
  actualSheetsPerLearner: number | null;
  wasteSheets4: string;
  wastePages4: string;
  contractValue4: string;
  previousConsumption4: string;
  currentAssessmentCharge4: string;
  cumulativeConsumption4: string;
  remainingContractBalance4: string;
  ledgerEntryRef: string;
  walletTxnRef: string;
}

function stableStringifyValue(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringifyValue).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringifyValue(obj[k])}`).join(',')}}`;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function sha256HexSync(input: string): string {
  const utf8 = new TextEncoder().encode(input);
  const bitLen = utf8.length * 8;
  const paddedLen = Math.ceil((utf8.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(utf8);
  buf[utf8.length] = 0x80;

  const view = new DataView(buf.buffer);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  view.setUint32(paddedLen - 8, hi, false);
  view.setUint32(paddedLen - 4, lo, false);

  const hash = new Uint32Array(SHA256_INIT);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }

  return Array.from(hash)
    .map(word => word.toString(16).padStart(8, '0'))
    .join('');
}

export function normalizeDecimal4String(raw: unknown): string {
  const clean = String(raw ?? '0').trim().replace(/,/g, '');
  if (!clean || !/^-?\d+(\.\d+)?$/.test(clean)) return '0.0000';
  const neg = clean.startsWith('-');
  const abs = neg ? clean.slice(1) : clean;
  const [intPart = '0', fracPart = ''] = abs.split('.');
  const frac4 = (fracPart + '0000').slice(0, 4);
  const normInt = intPart.replace(/^0+(?=\d)/, '') || '0';
  return `${neg && (normInt !== '0' || frac4 !== '0000') ? '-' : ''}${normInt}.${frac4}`;
}

export function computeCompletionReceiptCanonicalHash(
  material: CompletionReceiptHashMaterial
): string {
  const canonical = stableStringifyValue({
    kind: 'contract_completion_receipt',
    version: 2,
    milestoneId: Number(material.milestoneId || 0),
    receiptNumber: String(material.receiptNumber || '').trim(),
    contractNumber: String(material.contractNumber || '').trim(),
    academicYear: String(material.academicYear || '').trim(),
    schoolCustomerId: Number(material.schoolCustomerId || 0),
    assessmentNumber: Number(material.assessmentNumber || 0),
    assessmentLabel: String(material.assessmentLabel || '').trim(),
    status: String(material.status || '').trim().toLowerCase(),
    completedDate: String(material.completedDate || '').trim().slice(0, 10),
    financialTransactionDate: String(material.financialTransactionDate || '').trim().slice(0, 10),
    learnersCount: material.learnersCount != null ? Number(material.learnersCount) : null,
    actualPagesPerLearner:
      material.actualPagesPerLearner != null ? Number(material.actualPagesPerLearner) : null,
    actualSheetsPerLearner:
      material.actualSheetsPerLearner != null ? Number(material.actualSheetsPerLearner) : null,
    wasteSheets4: normalizeDecimal4String(material.wasteSheets4),
    wastePages4: normalizeDecimal4String(material.wastePages4),
    contractValue4: normalizeDecimal4String(material.contractValue4),
    previousConsumption4: normalizeDecimal4String(material.previousConsumption4),
    currentAssessmentCharge4: normalizeDecimal4String(material.currentAssessmentCharge4),
    cumulativeConsumption4: normalizeDecimal4String(material.cumulativeConsumption4),
    remainingContractBalance4: normalizeDecimal4String(material.remainingContractBalance4),
    ledgerEntryRef: String(material.ledgerEntryRef || '').trim(),
    walletTxnRef: String(material.walletTxnRef || '').trim(),
  });
  return sha256HexSync(canonical);
}
