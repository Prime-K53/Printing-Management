import type { ExamSpec } from './redesignSchema.ts';

/** Escape a value for safe HTML text/attribute interpolation. */
function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string)
  );
}

function renderHeader(spec: ExamSpec): string {
  const h = spec.header;
  const parts: string[] = [];
  if (h.institution) parts.push(`<div class="institution">${esc(h.institution)}</div>`);
  if (h.examName) parts.push(`<div class="exam-name">${esc(h.examName)}</div>`);
  const meta: string[] = [];
  if (h.term) meta.push(`Term: ${esc(h.term)}`);
  if (h.year) meta.push(`Year: ${esc(h.year)}`);
  if (spec.subject) meta.push(`Subject: ${esc(spec.subject)}`);
  if (spec.grade) meta.push(`Grade: ${esc(spec.grade)}`);
  if (spec.durationMinutes) meta.push(`Time: ${esc(spec.durationMinutes)} minutes`);
  meta.push(`Total marks: ${esc(spec.totalMarks)}`);
  if (meta.length) parts.push(`<div class="meta">${meta.join(' &middot; ')}</div>`);

  const candidate: string[] = [];
  if (h.candidateName) candidate.push('<span class="field">Name: __________________________</span>');
  if (h.candidateNumber) candidate.push('<span class="field">No: ______________</span>');
  if (candidate.length) parts.push(`<div class="candidate">${candidate.join(' ')}</div>`);

  return `<div class="header">${parts.join('\n')}</div>`;
}

function renderInstructions(spec: ExamSpec): string {
  if (!spec.instructions.length) return '';
  const items = spec.instructions.map(i => `<li>${esc(i)}</li>`).join('');
  return `<div class="instructions"><strong>Instructions</strong><ul>${items}</ul></div>`;
}

function renderQuestion(q: ExamSpec['sections'][number]['questions'][number]): string {
  const lines: string[] = [];
  for (let i = 0; i < q.answerLines; i += 1) lines.push('<div class="line"></div>');
  const answer =
    q.answerLines > 0
      ? `<div class="lines">${lines.join('')}</div>`
      : `<div class="answer-space" style="height:${esc(q.answerSpaceMm)}mm"></div>`;
  return `<div class="question"><div class="qhead"><span class="qnum">${esc(q.number)}.</span> <span class="qtext">${esc(q.text)}</span><span class="marks">[${esc(q.marks)}]</span></div>${answer}</div>`;
}

function renderSection(spec: ExamSpec, section: ExamSpec['sections'][number], idx: number): string {
  const breakClass = spec.pageBreaks.beforeSections && idx > 0 ? ' page-break' : '';
  const instr = section.instructions
    ? `<div class="section-instr">${esc(section.instructions)}</div>`
    : '';
  const questions = section.questions.map(renderQuestion).join('\n');
  return `<div class="section${breakClass}"><div class="shead"><h2>${esc(section.number)}. ${esc(section.title)}</h2><span class="marks">[${esc(section.marks)}]</span></div>${instr}${questions}</div>`;
}

/**
 * Render a deterministic, escaped, print-friendly HTML document from the spec.
 * The model never supplies HTML — all text is escaped here.
 */
export function renderExamHtml(spec: ExamSpec): string {
  const t = spec.typography;
  const sections = spec.sections.map((s, i) => renderSection(spec, s, i)).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(spec.title)}</title>
<style>
  :root {
    --fs: ${esc(t.fontSizePt)}pt;
    --lh: ${esc(t.lineHeight)};
    --hfs: ${esc(t.headingSizePt)}pt;
    --qs: ${esc(t.questionSpacingPt)}pt;
    --ss: ${esc(t.sectionSpacingPt)}pt;
  }
  * { box-sizing: border-box; }
  @page { size: A4; margin: 18mm 16mm; }
  body { font-family: ${esc(t.fontFamily)}; font-size: var(--fs); line-height: var(--lh); color: #111; margin: 0; padding: 24px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .header { border-bottom: 2px solid #111; padding-bottom: 8px; margin-bottom: 12px; }
  .institution { font-weight: 700; font-size: calc(var(--hfs) - 2pt); }
  .exam-name { font-weight: 700; }
  .meta { margin-top: 6px; font-size: calc(var(--fs) - 1pt); }
  .candidate { margin-top: 8px; display: flex; gap: 24px; flex-wrap: wrap; }
  .candidate .field { white-space: nowrap; }
  .instructions { border: 1px solid #999; padding: 8px 12px; margin: 8px 0 12px; }
  .instructions ul { margin: 4px 0 0; padding-left: 18px; }
  .section { margin-top: var(--ss); }
  .shead { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #ccc; padding-bottom: 2px; }
  .shead h2 { font-size: calc(var(--hfs) - 3pt); margin: 0; }
  .section-instr { font-style: italic; margin: 4px 0; }
  .question { margin-top: var(--qs); }
  .qhead { display: block; }
  .qnum { font-weight: 700; }
  .marks { float: right; font-weight: 600; }
  .lines { margin-top: 4px; }
  .line { border-bottom: 1px solid #333; height: 18px; }
  .answer-space { border: 1px dashed #bbb; }
  .page-break { page-break-before: always; }
  @media print {
    body { padding: 0; }
    .page-break { page-break-before: always; }
    .question { break-inside: avoid; page-break-inside: avoid; }
    .shead { break-after: avoid; page-break-after: avoid; }
    .header, .instructions { break-inside: avoid; page-break-inside: avoid; }
    a[href]::after { content: ""; }
  }
</style>
</head>
<body>
${renderHeader(spec)}
${renderInstructions(spec)}
<main>
${sections}
</main>
</body>
</html>`;
}