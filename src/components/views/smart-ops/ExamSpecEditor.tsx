import React from 'react';
import { AlertTriangle, Plus, Trash2 } from 'lucide-react';
import { ExamQuestion, ExamSection, ExamSpec } from '../../../services/uploadApi';

export interface ExamSpecEditorProps {
  spec: ExamSpec;
  onChange: (spec: ExamSpec) => void;
  /** False while a needs_review warning still needs acknowledgement. */
  reviewAcknowledged: boolean;
  onAcknowledgeReview: () => void;
}

const QUESTION_TYPES = ['short', 'long', 'essay', 'numeric', 'true_false', 'fill_blank'];

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** Recompute section marks and total marks from question marks. */
function recalc(spec: ExamSpec): ExamSpec {
  const sections = spec.sections.map(s => ({
    ...s,
    marks: round2(s.questions.reduce((sum, q) => sum + (Number(q.marks) || 0), 0)),
  }));
  const totalMarks = round2(sections.reduce((sum, s) => sum + s.marks, 0));
  return { ...spec, sections, totalMarks };
}

/**
 * In-memory editor for an exam spec. Every change flows through `recalc` so
 * section marks and totalMarks stay consistent, and the parent re-renders the
 * live preview immediately.
 */
export const ExamSpecEditor: React.FC<ExamSpecEditorProps> = ({
  spec,
  onChange,
  reviewAcknowledged,
  onAcknowledgeReview,
}) => {
  const update = (patch: Partial<ExamSpec>) => onChange(recalc({ ...spec, ...patch }));

  const updateHeader = (patch: Partial<ExamSpec['header']>) =>
    update({ header: { ...spec.header, ...patch } });

  const updateSection = (si: number, patch: Partial<ExamSection>) =>
    update({ sections: spec.sections.map((s, i) => (i === si ? { ...s, ...patch } : s)) });

  const updateQuestion = (si: number, qi: number, patch: Partial<ExamQuestion>) =>
    update({
      sections: spec.sections.map((s, i) =>
        i === si
          ? { ...s, questions: s.questions.map((q, j) => (j === qi ? { ...q, ...patch } : q)) }
          : s
      ),
    });

  const addQuestion = (si: number) =>
    update({
      sections: spec.sections.map((s, i) =>
        i === si
          ? {
              ...s,
              questions: [
                ...s.questions,
                {
                  number: `${s.number}.${s.questions.length + 1}`,
                  text: '',
                  marks: 1,
                  type: 'short',
                  answerLines: 2,
                  answerSpaceMm: 20,
                },
              ],
            }
          : s
      ),
    });

  const removeQuestion = (si: number, qi: number) =>
    update({
      sections: spec.sections.map((s, i) =>
        i === si ? { ...s, questions: s.questions.filter((_, j) => j !== qi) } : s
      ),
    });

  const addSection = () => {
    const n = spec.sections.length + 1;
    update({
      sections: [
        ...spec.sections,
        {
          number: n,
          title: 'New section',
          instructions: null,
          marks: 0,
          questions: [
            { number: `${n}.1`, text: '', marks: 1, type: 'short', answerLines: 2, answerSpaceMm: 20 },
          ],
        },
      ],
    });
  };

  const removeSection = (si: number) =>
    update({
      sections: spec.sections
        .filter((_, i) => i !== si)
        .map((s, i) => ({ ...s, number: i + 1 })),
    });

  return (
    <div className="space-y-4 rounded-lg border border-brand-200 bg-brand-50/40 p-4 dark:border-brand-500/30 dark:bg-brand-500/5">
      {!reviewAcknowledged && spec.metadata.needsReview && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-2xs text-amber-800 dark:border-amber-700 dark:bg-amber-500/10 dark:text-amber-200">
          <span className="flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5" />
            This paper was flagged <strong>needs_review</strong> from the source transcription.
          </span>
          <button
            type="button"
            onClick={onAcknowledgeReview}
            className="rounded-md border border-amber-400 px-2 py-0.5 font-bold hover:bg-amber-100 dark:hover:bg-amber-500/20"
          >
            Acknowledge
          </button>
        </div>
      )}

      <div className="grid gap-3 md:grid-cols-2">
        <div className="md:col-span-2">
          <label className="app-label">Exam title</label>
          <input
            className="app-input"
            value={spec.title}
            onChange={e => update({ title: e.target.value })}
            aria-label="Exam title"
          />
        </div>
        <div>
          <label className="app-label">Subject</label>
          <input
            className="app-input"
            value={spec.subject ?? ''}
            onChange={e => update({ subject: e.target.value || null })}
            aria-label="Subject"
          />
        </div>
        <div>
          <label className="app-label">Grade</label>
          <input
            className="app-input"
            value={spec.grade ?? ''}
            onChange={e => update({ grade: e.target.value || null })}
            aria-label="Grade"
          />
        </div>
        <div>
          <label className="app-label">Duration (minutes)</label>
          <input
            type="number"
            min={0}
            className="app-input"
            value={spec.durationMinutes ?? ''}
            onChange={e =>
              update({ durationMinutes: e.target.value ? Number(e.target.value) : null })
            }
            aria-label="Duration (minutes)"
          />
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <label className="app-label">Institution</label>
          <input
            className="app-input"
            value={spec.header.institution ?? ''}
            onChange={e => updateHeader({ institution: e.target.value || null })}
            aria-label="Institution"
          />
        </div>
        <div>
          <label className="app-label">Exam name</label>
          <input
            className="app-input"
            value={spec.header.examName ?? ''}
            onChange={e => updateHeader({ examName: e.target.value || null })}
            aria-label="Exam name"
          />
        </div>
        <div>
          <label className="app-label">Term</label>
          <input
            className="app-input"
            value={spec.header.term ?? ''}
            onChange={e => updateHeader({ term: e.target.value || null })}
            aria-label="Term"
          />
        </div>
        <div>
          <label className="app-label">Year</label>
          <input
            className="app-input"
            value={spec.header.year ?? ''}
            onChange={e => updateHeader({ year: e.target.value || null })}
            aria-label="Year"
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-4">
        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={spec.header.candidateName}
            onChange={e => updateHeader({ candidateName: e.target.checked })}
            aria-label="Candidate name field"
          />
          Candidate name field
        </label>
        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            checked={spec.header.candidateNumber}
            onChange={e => updateHeader({ candidateNumber: e.target.checked })}
            aria-label="Candidate number field"
          />
          Candidate number field
        </label>
      </div>

      <div>
        <label className="app-label">General instructions (one per line)</label>
        <textarea
          className="app-input"
          rows={3}
          value={spec.instructions.join('\n')}
          onChange={e => update({ instructions: e.target.value.split('\n') })}
          aria-label="General instructions"
        />
      </div>

      <div className="space-y-4">
        {spec.sections.map((section, si) => (
          <div key={si} className="rounded-lg border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-slate-900">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div className="flex-1">
                <label className="app-label">Section {si + 1} title</label>
                <input
                  className="app-input"
                  value={section.title}
                  onChange={e => updateSection(si, { title: e.target.value })}
                  aria-label={`Section ${si + 1} title`}
                />
              </div>
              <div className="text-right">
                <span className="text-2xs text-slate-500">Marks</span>
                <div className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                  {section.marks}
                </div>
              </div>
              <button
                type="button"
                onClick={() => removeSection(si)}
                className="grid h-8 w-8 place-items-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10"
                aria-label={`Remove section ${si + 1}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="mt-2">
              <label className="app-label">Section instructions</label>
              <input
                className="app-input"
                value={section.instructions ?? ''}
                onChange={e => updateSection(si, { instructions: e.target.value || null })}
                aria-label={`Section ${si + 1} instructions`}
              />
            </div>

            <div className="mt-3 space-y-2">
              {section.questions.map((q, qi) => (
                <div key={qi} className="rounded-md border border-slate-200 p-2 dark:border-white/10">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-2xs font-bold text-slate-500">{q.number}</span>
                    <input
                      className="app-input flex-1"
                      value={q.text}
                      onChange={e => updateQuestion(si, qi, { text: e.target.value })}
                      aria-label={`Question ${q.number} text`}
                    />
                    <button
                      type="button"
                      onClick={() => removeQuestion(si, qi)}
                      className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10"
                      aria-label={`Remove question ${q.number}`}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
                    <div>
                      <label className="app-label">Marks</label>
                      <input
                        type="number"
                        min={0}
                        step="0.5"
                        className="app-input"
                        value={q.marks}
                        onChange={e => updateQuestion(si, qi, { marks: Number(e.target.value) })}
                        aria-label={`Question ${q.number} marks`}
                      />
                    </div>
                    <div>
                      <label className="app-label">Answer lines</label>
                      <input
                        type="number"
                        min={0}
                        className="app-input"
                        value={q.answerLines}
                        onChange={e =>
                          updateQuestion(si, qi, { answerLines: Math.max(0, Number(e.target.value)) })
                        }
                        aria-label={`Question ${q.number} answer lines`}
                      />
                    </div>
                    <div>
                      <label className="app-label">Space (mm)</label>
                      <input
                        type="number"
                        min={0}
                        className="app-input"
                        value={q.answerSpaceMm}
                        onChange={e =>
                          updateQuestion(si, qi, { answerSpaceMm: Math.max(0, Number(e.target.value)) })
                        }
                        aria-label={`Question ${q.number} answer space mm`}
                      />
                    </div>
                    <div>
                      <label className="app-label">Type</label>
                      <select
                        className="app-input"
                        value={q.type}
                        onChange={e => updateQuestion(si, qi, { type: e.target.value })}
                        aria-label={`Question ${q.number} type`}
                      >
                        {QUESTION_TYPES.map(t => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              ))}
              <button
                type="button"
                onClick={() => addQuestion(si)}
                className="inline-flex items-center gap-1 text-2xs font-bold text-brand-600 hover:underline dark:text-brand-400"
              >
                <Plus className="h-3 w-3" /> Add question
              </button>
            </div>
          </div>
        ))}
        <button
          type="button"
          onClick={addSection}
          className="inline-flex items-center gap-1 text-xs font-bold text-brand-600 hover:underline dark:text-brand-400"
        >
          <Plus className="h-3.5 w-3.5" /> Add section
        </button>
      </div>

      <div className="flex items-center justify-between border-t border-slate-200 pt-2 text-xs dark:border-white/10">
        <span className="text-slate-500 dark:text-slate-400">
          {spec.sections.length} sections · {spec.sections.reduce((n, s) => n + s.questions.length, 0)}{' '}
          questions
        </span>
        <span className="font-mono font-bold text-slate-900 dark:text-white">
          Total marks: {spec.totalMarks}
        </span>
      </div>
    </div>
  );
};