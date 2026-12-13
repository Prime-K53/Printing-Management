import { z } from 'zod';
import { AccountingError } from './accountingEngine.ts';
import { renderExamHtml } from './redesignRender.ts';

/**
 * Structured exam paper specification + server-side consistency rules.
 *
 * The model returns ONLY the raw structured content (title, header, sections,
 * questions, marks, optional typography/page-break hints). The server:
 *  - validates it,
 *  - renumbers sections/questions and recomputes marks deterministically,
 *  - applies consistent typography/spacing/page-break defaults,
 *  - renders safe, escaped print HTML (never trusts model HTML),
 *  - flags low-confidence source transcriptions.
 */

export const REDESIGN_PROMPT_VERSION = 'v1';

export const REDESIGN_PRESETS = ['standard', 'compact', 'spacious', 'primary', 'secondary'] as const;
export type RedesignPreset = (typeof REDESIGN_PRESETS)[number];

export type QuestionType =
  | 'short'
  | 'long'
  | 'essay'
  | 'numeric'
  | 'true_false'
  | 'fill_blank';

export interface ExamQuestion {
  number: string;
  text: string;
  marks: number;
  type: QuestionType;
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
  /** 0 = auto (no forced question pagination). */
  questionsPerPage: number;
}

/** Deterministic layout cues inspected from a reference stored upload. */
export interface ReferenceStyleHints {
  sourceUploadId: number;
  format: 'pdf' | 'png' | 'jpeg' | 'doc' | 'docx';
  width: number | null;
  height: number | null;
  orientation: 'portrait' | 'landscape' | 'square' | 'unknown';
  aspectRatio: number | null;
  suggestedPageBreaks: { beforeSections: boolean };
  /** Field-level fallbacks applied only where the model omitted a value. */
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

export const DEFAULT_TYPOGRAPHY: ExamTypography = {
  fontFamily: 'Arial, Helvetica, sans-serif',
  fontSizePt: 11,
  lineHeight: 1.4,
  headingSizePt: 16,
  questionSpacingPt: 6,
  sectionSpacingPt: 12,
};

const QuestionSchema = z.object({
  text: z.string().min(1),
  marks: z.number().nonnegative(),
  type: z
    .enum(['short', 'long', 'essay', 'numeric', 'true_false', 'fill_blank'])
    .optional()
    .nullable(),
  answerLines: z.number().int().nonnegative().optional().nullable(),
  answerSpaceMm: z.number().positive().optional().nullable(),
});

const SectionSchema = z.object({
  title: z.string().min(1),
  instructions: z.string().optional().nullable(),
  questions: z.array(QuestionSchema).min(1),
});

const TypographyHintSchema = z.object({
  fontFamily: z.string().optional(),
  fontSizePt: z.number().positive().optional(),
  lineHeight: z.number().positive().optional(),
  headingSizePt: z.number().positive().optional(),
  questionSpacingPt: z.number().nonnegative().optional(),
  sectionSpacingPt: z.number().nonnegative().optional(),
});

const PageBreaksHintSchema = z.object({
  beforeSections: z.boolean().optional(),
  questionsPerPage: z.number().int().nonnegative().optional(),
});

/** Raw model output (no rendered HTML, no server-owned metadata). */
export const RawRedesignSchema = z.object({
  title: z.string().min(1),
  subject: z.string().optional().nullable(),
  grade: z.string().optional().nullable(),
  durationMinutes: z.number().int().positive().optional().nullable(),
  header: z
    .object({
      institution: z.string().optional().nullable(),
      examName: z.string().optional().nullable(),
      term: z.string().optional().nullable(),
      year: z.string().optional().nullable(),
      candidateName: z.boolean().optional(),
      candidateNumber: z.boolean().optional(),
    })
    .optional(),
  instructions: z.array(z.string()).optional(),
  sections: z.array(SectionSchema),
  typography: TypographyHintSchema.optional(),
  pageBreaks: PageBreaksHintSchema.optional(),
  warnings: z.array(z.string()).optional(),
});

/** Edited spec submitted from the client (adds review acknowledgement). */
export const EditedSpecSchema = RawRedesignSchema.extend({
  acknowledgeReview: z.boolean().optional(),
});

export interface RedesignContext {
  preset: string;
  model: string;
  sourceTranscriptionId: number;
  needsReview: boolean;
  promptVersion?: string;
  referenceHints?: ReferenceStyleHints | null;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function defaultAnswerLines(type: QuestionType, marks: number): number {
  const factor = type === 'essay' ? 3 : type === 'long' ? 2 : 1;
  return Math.max(1, Math.round(marks * factor));
}

function defaultAnswerSpaceMm(type: QuestionType): number {
  switch (type) {
    case 'essay':
      return 80;
    case 'long':
      return 50;
    case 'numeric':
      return 12;
    case 'true_false':
      return 8;
    case 'fill_blank':
      return 10;
    default:
      return 20;
  }
}

/** Validate raw model output and build a consistent, enriched ExamSpec. */
export function buildExamSpec(rawContent: string, ctx: RedesignContext): ExamSpec {
  let json: unknown;
  try {
    const cleaned = String(rawContent || '')
      .replace(/```json/gi, '')
      .replace(/```/g, '')
      .trim();
    json = JSON.parse(cleaned);
  } catch {
    throw new AccountingError(
      422,
      'The model returned an unreadable redesign. Please try again.',
      'REDESIGN_INVALID'
    );
  }

  const parsed = RawRedesignSchema.safeParse(json);
  if (!parsed.success) {
    throw new AccountingError(
      422,
      `The redesign was incomplete: ${parsed.error.issues[0]?.message || 'invalid'}`,
      'REDESIGN_INVALID'
    );
  }
  return assembleSpec(parsed.data, ctx);
}

/** Validate an edited spec and recompute derived fields, preserving trusted metadata. */
export function normalizeEditedSpec(input: unknown, base: ExamSpec): ExamSpec {
  const parsed = EditedSpecSchema.safeParse(input);
  if (!parsed.success) {
    throw new AccountingError(
      422,
      `The edited redesign is invalid: ${parsed.error.issues[0]?.message || 'invalid'}`,
      'REDESIGN_INVALID'
    );
  }
  const needsReview = parsed.data.acknowledgeReview ? false : base.metadata.needsReview;
  return assembleSpec(parsed.data, {
    preset: base.metadata.preset,
    model: base.metadata.model,
    sourceTranscriptionId: base.metadata.sourceTranscriptionId,
    needsReview,
    promptVersion: base.metadata.promptVersion,
    referenceHints: base.metadata.reference ?? null,
  });
}

function assembleSpec(raw: z.infer<typeof RawRedesignSchema>, ctx: RedesignContext): ExamSpec {
  if (raw.sections.length === 0) {
    throw new AccountingError(
      422,
      'The redesign contains no sections. Provide at least one section with questions.',
      'REDESIGN_EMPTY'
    );
  }

  const sections: ExamSection[] = raw.sections.map((section, sIdx) => {
    const sectionNumber = sIdx + 1;
    const questions: ExamQuestion[] = section.questions.map((q, qIdx) => {
      const type = (q.type || 'short') as QuestionType;
      const marks = Math.max(0, Number(q.marks) || 0);
      return {
        number: `${sectionNumber}.${qIdx + 1}`,
        text: q.text,
        marks,
        type,
        answerLines: q.answerLines != null ? Math.max(0, Math.floor(q.answerLines)) : defaultAnswerLines(type, marks),
        answerSpaceMm: q.answerSpaceMm != null ? q.answerSpaceMm : defaultAnswerSpaceMm(type),
      };
    });
    return {
      number: sectionNumber,
      title: section.title,
      instructions: section.instructions ?? null,
      marks: Math.round(questions.reduce((s, q) => s + q.marks, 0) * 100) / 100,
      questions,
    };
  });

  const totalMarks = Math.round(sections.reduce((s, sec) => s + sec.marks, 0) * 100) / 100;

  const refTyp = ctx.referenceHints?.suggestedTypography;
  const typography: ExamTypography = {
    fontFamily: raw.typography?.fontFamily || refTyp?.fontFamily || DEFAULT_TYPOGRAPHY.fontFamily,
    fontSizePt: clamp(raw.typography?.fontSizePt ?? refTyp?.fontSizePt ?? DEFAULT_TYPOGRAPHY.fontSizePt, 8, 18),
    lineHeight: clamp(raw.typography?.lineHeight ?? refTyp?.lineHeight ?? DEFAULT_TYPOGRAPHY.lineHeight, 1, 2.5),
    headingSizePt: clamp(raw.typography?.headingSizePt ?? refTyp?.headingSizePt ?? DEFAULT_TYPOGRAPHY.headingSizePt, 12, 32),
    questionSpacingPt: clamp(raw.typography?.questionSpacingPt ?? refTyp?.questionSpacingPt ?? DEFAULT_TYPOGRAPHY.questionSpacingPt, 0, 48),
    sectionSpacingPt: clamp(raw.typography?.sectionSpacingPt ?? refTyp?.sectionSpacingPt ?? DEFAULT_TYPOGRAPHY.sectionSpacingPt, 0, 72),
  };

  const pageBreaks: ExamPageBreaks = {
    beforeSections:
      raw.pageBreaks?.beforeSections ??
      ctx.referenceHints?.suggestedPageBreaks.beforeSections ??
      true,
    questionsPerPage: Math.max(0, Math.floor(raw.pageBreaks?.questionsPerPage ?? 0)),
  };

  const warnings = [...(raw.warnings || [])];
  if (ctx.needsReview && !warnings.some(w => /confidence|review/i.test(w))) {
    warnings.push('Source transcription is low confidence — please verify the content before printing.');
  }

  const spec: ExamSpec = {
    title: raw.title,
    subject: raw.subject ?? null,
    grade: raw.grade ?? null,
    durationMinutes: raw.durationMinutes ?? null,
    header: {
      institution: raw.header?.institution ?? null,
      examName: raw.header?.examName ?? null,
      term: raw.header?.term ?? null,
      year: raw.header?.year ?? null,
      candidateName: raw.header?.candidateName ?? true,
      candidateNumber: raw.header?.candidateNumber ?? true,
    },
    instructions: raw.instructions || [],
    sections,
    totalMarks,
    typography,
    pageBreaks,
    warnings,
    metadata: {
      preset: ctx.preset,
      model: ctx.model,
      promptVersion: ctx.promptVersion || REDESIGN_PROMPT_VERSION,
      sourceTranscriptionId: ctx.sourceTranscriptionId,
      needsReview: ctx.needsReview,
      reference: ctx.referenceHints ?? null,
    },
  };

  return spec;
}