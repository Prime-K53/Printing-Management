import React from 'react';
import { ExamSpec } from '../../../services/uploadApi';

/** Visual, structured preview of the generated exam paper (safe React text). */
export const ExamPaperPreview: React.FC<{ spec: ExamSpec }> = ({ spec }) => {
  const meta = [
    spec.header.institution,
    spec.header.examName,
    spec.header.term ? `Term: ${spec.header.term}` : null,
    spec.header.year ? `Year: ${spec.header.year}` : null,
    spec.subject ? `Subject: ${spec.subject}` : null,
    spec.grade ? `Grade: ${spec.grade}` : null,
    spec.durationMinutes ? `Time: ${spec.durationMinutes} min` : null,
    `Total marks: ${spec.totalMarks}`,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="rounded-lg border border-slate-300 bg-white p-5 text-slate-900 shadow-sm dark:border-white/15 dark:bg-slate-800 dark:text-slate-100">
      <div className="border-b-2 border-slate-900 pb-2 dark:border-white/70">
        <h4 className="text-base font-bold leading-tight">{spec.title}</h4>
        {meta && <p className="text-2xs text-slate-600 dark:text-slate-300">{meta}</p>}
        {(spec.header.candidateName || spec.header.candidateNumber) && (
          <p className="mt-1 text-2xs text-slate-600 dark:text-slate-300">
            {spec.header.candidateName ? 'Name: ______________________' : ''}
            {spec.header.candidateName && spec.header.candidateNumber ? '    ' : ''}
            {spec.header.candidateNumber ? 'No: ____________' : ''}
          </p>
        )}
      </div>

      {spec.instructions.length > 0 && (
        <div className="mt-2 border border-slate-300 p-2 dark:border-white/20">
          <p className="text-2xs font-bold uppercase tracking-wide">Instructions</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-2xs">
            {spec.instructions.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-3 space-y-3">
        {spec.sections.map(section => (
          <div key={section.number}>
            <div className="flex items-center justify-between border-b border-slate-300 pb-0.5 dark:border-white/20">
              <h5 className="text-caption font-bold">
                {section.number}. {section.title}
              </h5>
              <span className="text-2xs text-slate-600 dark:text-slate-300">[{section.marks}]</span>
            </div>
            {section.instructions && (
              <p className="mt-0.5 text-2xs italic text-slate-600 dark:text-slate-300">
                {section.instructions}
              </p>
            )}
            <ol className="mt-1 space-y-1.5">
              {section.questions.map(q => (
                <li key={q.number}>
                  <div className="flex justify-between gap-2 text-xs">
                    <span>
                      <strong>{q.number}.</strong> {q.text}
                    </span>
                    <span className="shrink-0 text-slate-500">[{q.marks}]</span>
                  </div>
                  {q.answerLines > 0 ? (
                    <div className="mt-1 space-y-2">
                      {Array.from({ length: Math.min(q.answerLines, 10) }).map((_, i) => (
                        <div key={i} className="border-b border-slate-400 dark:border-white/30" />
                      ))}
                    </div>
                  ) : (
                    <div
                      className="mt-1 border border-dashed border-slate-300 dark:border-white/20"
                      style={{ height: `${Math.min(q.answerSpaceMm, 80)}mm` }}
                    />
                  )}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>

      {spec.warnings.length > 0 && (
        <div className="mt-3 rounded bg-amber-50 p-2 text-2xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
          {spec.warnings.map((w, i) => (
            <p key={i}>⚠ {w}</p>
          ))}
        </div>
      )}
      {spec.metadata.needsReview && (
        <p className="mt-2 text-2xs font-semibold text-amber-700 dark:text-amber-300">
          Needs review — verify content before printing.
        </p>
      )}
    </div>
  );
};