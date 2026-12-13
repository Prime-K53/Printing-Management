import { getAuthHeaders, requestJson, requestJsonRaw } from './http';

/**
 * Client for the secure multi-format upload endpoints.
 *
 * The browser never decides whether a file is acceptable on its own: it asks
 * the server (`/api/uploads/validate`) for a real-time verdict as soon as a file
 * is chosen, and only a server-approved file is sent to `/api/uploads` for
 * storage. The server re-validates the actual bytes before persisting.
 */

export type UploadFormat = 'pdf' | 'png' | 'jpeg' | 'doc' | 'docx';

/** Mirror of the server policy (kept in sync via /api/uploads/policy). */
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const UPLOAD_ACCEPT =
  'application/pdf,image/png,image/jpeg,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.pdf,.png,.jpg,.jpeg,.doc,.docx';
export const UPLOAD_FORMAT_LIST: UploadFormat[] = ['pdf', 'png', 'jpeg'];

export interface UploadVerdict {
  ok: boolean;
  format: UploadFormat | null;
  sizeBytes: number;
  maxSizeBytes: number;
  code: string;
  message: string;
}

export interface UploadedAttachment {
  attachmentId: number;
  fileId: number;
  originalName: string;
  sha256Hex: string;
  format: UploadFormat;
}

export interface UploadTarget {
  entityType: string;
  entityId: number;
  notes?: string;
}

export interface UploadPolicy {
  maxSizeBytes: number;
  formats: UploadFormat[];
  accept: string;
}

/** Minimal stored-upload row used by the transcription/redesign UI. */
export interface UploadListItem {
  storedFileId: number;
  originalName: string;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface TranscriptionBlock {
  section: string;
  text: string;
  confidence: number;
  page?: number | null;
}

export interface TranscriptionMetadata {
  language?: string | null;
  pageCount?: number | null;
  detectedFormat: UploadFormat;
  model: string;
  promptVersion: string;
}

export interface TranscriptionResult {
  rawText: string;
  blocks: TranscriptionBlock[];
  confidence: number;
  warnings: string[];
  metadata: TranscriptionMetadata;
}

export interface TranscriptionOutcome {
  id: string;
  uploadId: number;
  format: UploadFormat;
  result: TranscriptionResult;
  model: string;
  status: string;
  createdAt: string;
}

export interface ExamQuestion {
  number: string;
  text: string;
  marks: number;
  type: string;
  answerLines: number;
  answerSpaceMm: number;
}

export interface ExamSection {
  number: number;
  title: string;
  instructions: string | null;
  marks: number;
  questions: ExamQuestion[];
}

export interface ExamTypography {
  fontFamily: string;
  fontSizePt: number;
  lineHeight: number;
  headingSizePt: number;
  questionSpacingPt: number;
  sectionSpacingPt: number;
}

export interface ExamPageBreaks {
  beforeSections: boolean;
  questionsPerPage: number;
}

export interface ReferenceStyleHints {
  sourceUploadId: number;
  format: UploadFormat;
  width: number | null;
  height: number | null;
  orientation: 'portrait' | 'landscape' | 'square' | 'unknown';
  aspectRatio: number | null;
  suggestedPageBreaks: { beforeSections: boolean };
  suggestedTypography: Partial<ExamTypography>;
}

export interface ExamHeader {
  institution: string | null;
  examName: string | null;
  term: string | null;
  year: string | null;
  candidateName: boolean;
  candidateNumber: boolean;
}

export interface ExamSpec {
  title: string;
  subject: string | null;
  grade: string | null;
  durationMinutes: number | null;
  header: ExamHeader;
  instructions: string[];
  sections: ExamSection[];
  totalMarks: number;
  typography: ExamTypography;
  pageBreaks: ExamPageBreaks;
  warnings: string[];
  metadata: {
    preset: string;
    model: string;
    promptVersion: string;
    sourceTranscriptionId: number;
    needsReview: boolean;
    reference?: ReferenceStyleHints | null;
  };
}

export interface RedesignOutcome {
  id: string;
  transcriptionId: number;
  title: string;
  totalMarks: number;
  status: string;
  model: string;
  createdAt: string;
  spec: ExamSpec;
  renderedHtml: string;
  warnings: string[];
}

export interface RedesignRequestOptions {
  preset?: string;
  styleInstructions?: string;
  referenceText?: string;
  referenceUploadId?: number;
}

/** Read a small leading slice of the file as base64 (magic bytes live here). */
async function readHeaderSample(file: File, bytes = 2048): Promise<string> {
  const slice = file.slice(0, bytes);
  const buffer = await slice.arrayBuffer();
  const arr = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < arr.length; i += 1) binary += String.fromCharCode(arr[i]);
  return btoa(binary);
}

export const uploadApi = {
  /** Real-time server validation. Resolves with the verdict (never throws on a
   *  rejection — a rejected file is a valid `{ ok: false }` result). */
  async validateFile(file: File): Promise<UploadVerdict> {
    const headerBase64 = await readHeaderSample(file);
    const { data } = await requestJsonRaw<UploadVerdict>('/api/uploads/validate', {
      method: 'POST',
      body: JSON.stringify({
        fileName: file.name,
        contentType: file.type,
        size: file.size,
        headerBase64,
      }),
    });
    return data;
  },

  /** Persist a single validated file. Throws on server rejection. */
  async uploadFile(file: File, target: UploadTarget): Promise<UploadedAttachment> {
    const qs = new URLSearchParams({
      fileName: file.name,
      contentType: file.type,
      entityType: target.entityType,
      entityId: String(target.entityId),
      ...(target.notes ? { notes: target.notes } : {}),
    });
    const res = await fetch(`/api/uploads?${qs.toString()}`, {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders('POST'),
      body: file,
    });
    let body: any = {};
    try {
      body = await res.json();
    } catch {
      body = {};
    }
    if (!res.ok) {
      throw new Error(body?.error || body?.message || `Upload failed (${res.status})`);
    }
    return body.attachment as UploadedAttachment;
  },

  /** Persist several validated files sequentially (stable, ordered). */
  async uploadFiles(files: File[], target: UploadTarget): Promise<UploadedAttachment[]> {
    const out: UploadedAttachment[] = [];
    for (const file of files) {
      out.push(await this.uploadFile(file, target));
    }
    return out;
  },

  /** Fetch the active upload policy so the UI can mirror server limits. */
  async getPolicy(): Promise<UploadPolicy> {
    return requestJson<UploadPolicy>('/api/uploads/policy');
  },

  /** List stored uploads available for transcription/redesign. */
  async listUploads(): Promise<UploadListItem[]> {
    const d = await requestJson<{ attachments: UploadListItem[] }>('/api/attachments');
    return (d.attachments || []).map(a => ({
      storedFileId: Number(a.storedFileId),
      originalName: a.originalName,
      contentType: a.contentType,
      sizeBytes: Number(a.sizeBytes),
      createdAt: a.createdAt,
    }));
  },

  /** Trigger transcription on a stored upload. */
  async transcribe(uploadId: number): Promise<TranscriptionOutcome> {
    return requestJson<TranscriptionOutcome>(`/api/uploads/${uploadId}/transcribe`, {
      method: 'POST',
    });
  },

  /** Fetch the latest transcription for an upload (if any). */
  async getTranscription(uploadId: number): Promise<TranscriptionOutcome> {
    return requestJson<TranscriptionOutcome>(`/api/uploads/${uploadId}/transcribe`);
  },

  /** Generate an exam redesign from a persisted transcription. */
  async redesign(
    transcriptionId: number,
    options: RedesignRequestOptions = {}
  ): Promise<RedesignOutcome> {
    return requestJson<RedesignOutcome>(`/api/transcriptions/${transcriptionId}/redesign`, {
      method: 'POST',
      body: JSON.stringify(options),
    });
  },

  /** Fetch a persisted redesign. */
  async getRedesign(redesignId: number): Promise<RedesignOutcome> {
    return requestJson<RedesignOutcome>(`/api/redesigns/${redesignId}`);
  },

  /** Fetch print-ready HTML for a redesign. */
  async exportHtml(redesignId: number): Promise<string> {
    const res = await fetch(`/api/redesigns/${redesignId}/export?format=html`, {
      credentials: 'include',
      headers: getAuthHeaders('GET'),
    });
    if (!res.ok) {
      throw new Error(`Failed to export redesign (${res.status})`);
    }
    return res.text();
  },

  /** Fetch the structured JSON spec for a redesign. */
  async exportJson(redesignId: number): Promise<RedesignOutcome> {
    return requestJson<RedesignOutcome>(`/api/redesigns/${redesignId}/export?format=json`);
  },

  /** Fetch a print-ready PDF for a redesign. */
  async exportPdf(redesignId: number): Promise<Blob> {
    return this.exportBlob(redesignId, 'pdf');
  },

  /** Fetch a Word (.docx) export for a redesign. */
  async exportDocx(redesignId: number): Promise<Blob> {
    return this.exportBlob(redesignId, 'docx');
  },

  /** Fetch a binary export (pdf/docx) as a Blob. */
  async exportBlob(redesignId: number, format: 'pdf' | 'docx'): Promise<Blob> {
    const res = await fetch(`/api/redesigns/${redesignId}/export?format=${format}`, {
      credentials: 'include',
      headers: getAuthHeaders('GET'),
    });
    if (!res.ok) {
      throw new Error(`Failed to export redesign (${res.status})`);
    }
    return res.blob();
  },

  /** Persist an edited spec for a redesign. */
  async updateRedesign(
    redesignId: number,
    spec: ExamSpec,
    acknowledgeReview = false
  ): Promise<RedesignOutcome> {
    return requestJson<RedesignOutcome>(`/api/redesigns/${redesignId}`, {
      method: 'PATCH',
      body: JSON.stringify({ spec, acknowledgeReview }),
    });
  },

  /** Export a redesign from an (optionally edited) spec without persisting. */
  async exportWithSpec(
    redesignId: number,
    format: 'html' | 'json' | 'pdf' | 'docx',
    spec: ExamSpec,
    acknowledgeReview = false
  ): Promise<Blob | RedesignOutcome> {
    const res = await fetch(`/api/redesigns/${redesignId}/export?format=${format}`, {
      method: 'POST',
      credentials: 'include',
      headers: { ...getAuthHeaders('POST'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ spec, acknowledgeReview }),
    });
    if (!res.ok) {
      throw new Error(`Failed to export redesign (${res.status})`);
    }
    if (format === 'json') {
      return res.json() as Promise<RedesignOutcome>;
    }
    return res.blob();
  },
};