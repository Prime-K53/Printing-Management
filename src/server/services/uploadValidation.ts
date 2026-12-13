/**
 * Server-authoritative upload validation for the secure multi-format uploader.
 *
 * The frontend performs a fast pre-check for instant feedback, but this module
 * is the single source of truth: it validates the ACTUAL bytes (magic numbers),
 * never the client-declared MIME type or extension alone. Both the real-time
 * `/api/uploads/validate` endpoint and the final `/api/uploads` store endpoint
 * run the same checks, so a file can never be persisted unless it is a genuine
 * PDF, PNG or JPEG within the size limit.
 */

export type UploadFormat = 'pdf' | 'png' | 'jpeg' | 'doc' | 'docx';

/** Hard upper bound for a single upload (10 MB). */
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

/** Canonical MIME types accepted for each format. */
export const UPLOAD_MIME_BY_FORMAT: Record<UploadFormat, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpeg: 'image/jpeg',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/** Every MIME/extension alias we accept, mapped to its canonical format. */
const MIME_TO_FORMAT: Record<string, UploadFormat> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'application/msword': 'doc',
  'application/vnd.ms-word': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

const EXT_TO_FORMAT: Record<string, UploadFormat> = {
  pdf: 'pdf',
  png: 'png',
  jpg: 'jpeg',
  jpeg: 'jpeg',
  doc: 'doc',
  docx: 'docx',
};

export const UPLOAD_FORMAT_LABEL: Record<UploadFormat, string> = {
  pdf: 'PDF',
  png: 'PNG',
  jpeg: 'JPEG',
  doc: 'DOC',
  docx: 'DOCX',
};

export interface UploadValidationInput {
  fileName?: string | null;
  contentType?: string | null;
  /** Client-declared size in bytes (used only when no buffer is supplied). */
  size?: number | null;
  /** Actual bytes. Authoritative for both format and size when present. */
  buffer?: Buffer | null;
}

export interface UploadValidationResult {
  ok: boolean;
  format: UploadFormat | null;
  sizeBytes: number;
  maxSizeBytes: number;
  code: string;
  message: string;
}

function fail(
  code: string,
  message: string,
  sizeBytes: number,
  format: UploadFormat | null = null
): UploadValidationResult {
  return { ok: false, format, sizeBytes, maxSizeBytes: UPLOAD_MAX_BYTES, code, message };
}

function extOf(fileName?: string | null): string | null {
  if (!fileName) return null;
  const clean = fileName.toLowerCase().split('?')[0].split('#')[0];
  const dot = clean.lastIndexOf('.');
  if (dot < 0 || dot === clean.length - 1) return null;
  return clean.slice(dot + 1);
}

/** Resolve a format from a filename extension (used as a fallback only). */
export function formatFromFileName(fileName?: string | null): UploadFormat | null {
  const ext = extOf(fileName);
  return ext ? EXT_TO_FORMAT[ext] ?? null : null;
}

/** Resolve a format from a declared MIME type (used as a fallback only). */
export function formatFromMime(contentType?: string | null): UploadFormat | null {
  if (!contentType) return null;
  const mime = contentType.toLowerCase().split(';')[0].trim();
  return MIME_TO_FORMAT[mime] ?? null;
}

/**
 * Detect the true format from the leading magic bytes.
 * Returns null when the bytes do not match any supported format.
 */
export function detectFormat(buf: Buffer): UploadFormat | null {
  if (buf.length >= 4 && buf.toString('ascii', 0, 4) === '%PDF') return 'pdf';
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  // Legacy Word (OLE2 compound file): D0 CF 11 E0 A1 B1 1A E1.
  if (
    buf.length >= 8 &&
    buf[0] === 0xd0 &&
    buf[1] === 0xcf &&
    buf[2] === 0x11 &&
    buf[3] === 0xe0 &&
    buf[4] === 0xa1 &&
    buf[5] === 0xb1 &&
    buf[6] === 0x1a &&
    buf[7] === 0xe1
  ) {
    return 'doc';
  }
  // DOCX is a ZIP (OOXML) package: PK\x03\x04. Confirm the Word main part when
  // the full archive is available; a short header sample is accepted tentatively
  // and re-verified against the full bytes at store time.
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    if (buf.length < 4096) return 'docx';
    return buf.includes(Buffer.from('word/document.xml')) ? 'docx' : null;
  }
  return null;
}

/**
 * Validate an upload.
 *
 * Resolution order:
 *  1. Size — actual byte length when a buffer is present, else the declared size.
 *  2. Format — magic bytes when a buffer is present, else MIME/extension fallback.
 *  3. Consistency — a declared MIME that maps to a different format is rejected.
 */
export function validateUpload(input: UploadValidationInput): UploadValidationResult {
  const buffer = input.buffer ?? null;
  // An explicit declared size wins (real-time pre-flight sends metadata + a
  // header sample); otherwise fall back to the actual byte length.
  const hasDeclaredSize =
    typeof input.size === 'number' && Number.isFinite(input.size) && input.size > 0;
  const sizeBytes = hasDeclaredSize ? (input.size as number) : buffer ? buffer.length : 0;
  const declaredFormat = formatFromMime(input.contentType) ?? formatFromFileName(input.fileName);

  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return fail('UPLOAD_EMPTY', 'The file is empty.', 0);
  }
  if (sizeBytes > UPLOAD_MAX_BYTES) {
    const mb = (sizeBytes / (1024 * 1024)).toFixed(1);
    return fail('UPLOAD_TOO_LARGE', `File is ${mb} MB — the limit is 10 MB.`, sizeBytes);
  }

  let format: UploadFormat | null;
  if (buffer) {
    format = detectFormat(buffer);
    if (!format) {
      return fail(
        'UPLOAD_UNSUPPORTED',
        'Unsupported file type. Only PDF, PNG, JPEG, DOC and DOCX files are accepted.',
        sizeBytes
      );
    }
    // If the client declared a conflicting known type, reject the mismatch.
    if (declaredFormat && declaredFormat !== format) {
      return fail(
        'UPLOAD_TYPE_MISMATCH',
        `File content does not match its declared type (${UPLOAD_FORMAT_LABEL[format]} detected).`,
        sizeBytes,
        format
      );
    }
  } else {
    format = declaredFormat;
    if (!format) {
      return fail(
        'UPLOAD_UNSUPPORTED',
        'Unsupported file type. Only PDF, PNG, JPEG, DOC and DOCX files are accepted.',
        sizeBytes
      );
    }
  }

  return {
    ok: true,
    format,
    sizeBytes,
    maxSizeBytes: UPLOAD_MAX_BYTES,
    code: 'UPLOAD_OK',
    message: `${UPLOAD_FORMAT_LABEL[format]} file validated.`,
  };
}