# Batch P — Print Output Audit (read-only)

**Status:** audit complete. **No project file was modified.** `src/styles/overrides.css`
still hashes `069945f1e26e726faf4d704cb021de055194cb834a1c45feab6d347d36336770`
(the accepted Batch A result); `base.css`, `tokens.css`, `primitives.css`, `shell.css`,
`modals.css`, `views.css` still match their §1 hashes in `STAGE_1B_OVERRIDE_AUDIT.md`.
No TSX, server or migration file was touched.

**Authorization:** Batch P is an audit. The candidate rule in §7 was applied **only**
as an in-browser injected stylesheet (`addStyleTag`) to measure its effect; it is not
in any file and disappears with the browser session.

**Evidence artifacts** (untracked, safe to delete): `.stage1b-backups/print-audit/*.pdf`,
`.stage1b-backups/print-audit.mjs`, `print-audit2.mjs`, `print-audit3.mjs`,
`print-candidate.mjs`, `print-minimal.mjs`, `pdf-colors.mjs`, `pdf-text-only.mjs`.

---

## 1. The question this audit had to answer

> A white print canvas is not proof of correct printing. Establish the exact print
> target, and whether the defect affects the printed page, the preview, or both.

Answer, in one paragraph: **the `.app-canvas` tint is not the defect that damages
print output.** With the browser default ("Background graphics" off) the canvas is not
printed at all. What actually damages output is that the whole application DOM is
locked to one viewport by `.app-root { height: 100vh; overflow: hidden }`, so every
`window.print()` silently drops everything below the fold — 1 page instead of 2 on a
representative view, verified in a real PDF. That defect reaches paper **regardless**
of the background setting. The canvas tint only matters when a user turns background
graphics on, and then it is a fidelity problem (a `#0b0f16` page in dark mode), not a
pagination problem.

---

## 2. What actually prints — three separate paths

| Path | Entry point | Rendering engine | App CSS involved? |
|---|---|---|---|
| **P1 — Generated documents** | `src/pdf/PreviewModal.tsx:365` → hidden `<iframe>` containing an `@react-pdf/renderer` blob, then `contentWindow.print()` | `src/pdf/*` templates; Print action re-renders with `colorMode: 'mono'` (`pdfPrintMode.ts`: text → `#000`, panels → true grayscale, near-white fills clamped to `#e0e0e0`, logos → grayscale) | **No.** The iframe document has its own stylesheet. |
| **P2 — Server-rendered print pages** | `GET /api/documents/:kind/:id/print` (`documentsRoutes.ts:117`), `GET /api/payroll/runs/:id/payslips/:employeeId/print` (`payrollRoutes.ts:355`) | Inline `<style>`: `body{margin:40px;color:#111}`, default white background, `@media print{button{display:none}}` | **No.** Separate document. No `@page` rule. |
| **P3 — Printing the live app DOM** | `AppHeader.tsx:80`, `TopMenuToolbar.tsx:114`, `DocumentPreviewModal.tsx:518`, `PayrollView.tsx:816`, `ReportsView.tsx:493`, `TaxFormsView.tsx:175` — all `window.print()` | The whole running SPA | **Yes.** Only `base.css:264 @media print` applies (chrome hiding + document-preview normalisation). |

The Batch P concern is **P3 only**. P1 is the intended document output path and it is
already deliberately print-safe: mono rendering exists precisely so documents do not
depend on theme or backgrounds.

### Print-aware CSS that exists today

- `base.css:264–291` — `body{background:#fff!important;color:#000!important}`,
  `.no-print{display:none!important}`, `.document-preview-backdrop` → `static`,
  `.document-preview-shell` → unboxed, `.document-print-sheet` → `overflow:visible`.
- Three `print:` utilities in all of `src/**/*.tsx`:
  `App.tsx:342` `.app-canvas … print:overflow-visible`, and
  `ReportsView.tsx:610` `print:border-none print:shadow-none`.
- **No `@page` rule anywhere in the project** (verified by grep across `src`, `db`,
  root scripts). No page size, no margin control, no page-break control, no
  `print-color-adjust`.
- `.app-sidebar`, `.statusbar`, `.app-topbar` all carry `no-print` (Batch A relied on
  this and it holds in print).

---

## 3. The DOM at print time (measured, 1600×1000, light)

| Element | Class evidence | Computed height | Overflow |
|---|---|---|---|
| `body` | — | 1000 | — |
| `.app-root` | `h-screen flex flex-col overflow-hidden` | **1000 (fixed to viewport)** | **hidden** |
| `.app-canvas` (`<main>`) | `flex-1 overflow-y-auto print:overflow-visible` | **919** (viewport minus chrome) | auto |
| `.page-shell` | `max-w-[1440px]` | 1068 on Reports | visible |

The `print:overflow-visible` utility on `<main>` is **ineffective in practice**: the
clipping ancestor is `.app-root`, which has no print override. `<main>`'s own content
height is 919 because its parent is capped.

Measured on "All Documents": `.app-canvas` **scrollHeight 1605 vs height 919** — 686px
of rows live below the fold and cannot reach the print engine.

---

## 4. Cascade: why the canvas stays tinted

```
src/index.css:  base → tokens → overrides → primitives → shell → modals → views
```

- Screen paint: `shell.css:39 .app-canvas { background: radial-gradient(…) , var(--canvas) }`,
  `.dark .app-canvas` → `shell.css:45`.
- Print rules: only `base.css:264 @media print` — imported **first**, so every later
  unlayered sheet beats it at equal specificity.
- Batch A removed `overrides.css`'s print block because it was superseded by
  `shell.css:39` (same specificity `.app-canvas` = 0,1,0, later file wins). Batch A's
  A/B measurement confirmed the print canvas was already theme-coloured before that
  removal, so Batch A changed nothing here.

**Consequence for placement:** any corrective print rule must be authored **at or
after `shell.css`** in cascade order. `overrides.css` (position 3) cannot express it
without `!important`, which the project forbids. The natural home is a `@media print`
block **inside `shell.css`, after the `.app-canvas` rule**, so the correction sits
next to the declaration it corrects and needs no `!important`.

---

## 5. What actually reaches paper (real PDFs, Chrome, A4)

Harness: `page.pdf()`, which is the same pipeline as `window.print()`. Page geometry
measured from the PDFs: **595.92 × 842.88 pt** (A4). In the harness margins were 0;
the print dialog's own margins are discussed in §8.

### 5.1 Canvas tint — only with background graphics enabled

Rectangles filled in each PDF (inflated content streams, `re f` + `rg`):

| PDF | Distinct rectangle fills | Canvas present? |
|---|---|---|
| `reports-light-bgoff.pdf` | `#fff`×4, `#f1f5f9`×3, `#90a1b9`×3, `#e5e7eb`, `#0f172b` | **No `#f6f7f9`** |
| `reports-light-bgon.pdf` | `#f1f5f9`×3, `#90a1b9`×3, **`#f6f7f9`×1**, `#e5e7eb`, `#0f172b`, `#ebf5ff` | **Yes, exactly one full-page rect** |
| `reports-dark-bgoff.pdf` | `#fff`×4, `#f1f5f9`×3, `#90a1b9`×3, `#0f172b` | **No `#0b0f16`** |
| `reports-dark-bgon.pdf` | `#f1f5f9`×3, `#90a1b9`×3, **`#0b0f16`×1**, `#070b12`×1, `#0f172b`, `#ebf5ff` | **Yes** |

So: background graphics **off** (Chrome's default, and the default in most print
dialogs) → the canvas colour never reaches paper. Background graphics **on** → the
theme canvas prints, once, behind the content.

### 5.2 Text colour in dark mode depends on Chrome, not on the app

Text-showing operators grouped by the fill colour in force:

| PDF | Text runs | Drawn in a light colour (luminance > 0.6) |
|---|---|---|
| `reports-light-bgoff.pdf` | 904 | 25 (3%) |
| `reports-dark-bgoff.pdf` | 938 | 38 (4%) |
| `reports-dark-bgon.pdf` | 938 | **298 (32%)** |

With backgrounds off, Chrome's colour adjustment darkens light text for paper — the
dark theme prints as dark text on white. With backgrounds on, the dark theme prints
**faithfully**: `#e6e9ef` text on a `#0b0f16` page, 32% of runs light. That is a
full-ink black page. The app currently makes no decision here; the browser does.

### 5.3 Pagination — the defect that hits every print, default settings

| View | Content | Pages as-is | Pages with injected candidate (§7) |
|---|---|---|---|
| Financial Reports | `.page-shell` 1068px | 1 | (fits) |
| Invoices & A/R | `.page-shell` 756px | 1 | 1 |
| **All Documents** | `.app-canvas` scrollHeight **1605px** | **1** (325,700 B) | **2** (416,725 B, +91 KB) |

The second page contains material that exists on screen and is silently absent from
the printed sheet. This is independent of theme, of backgrounds, and of the canvas
colour.

---

## 6. Scope verdict: printed page, preview, or both?

| Surface | Affected? | Evidence |
|---|---|---|
| **Printed page (P3, backgrounds off — default)** | **Yes — content loss.** Canvas tint absent, text auto-darkened, but pagination clipped to one viewport. | §5.3; §5.1/§5.2 |
| **Printed page (P3, backgrounds on)** | **Yes — tint + dark page.** Plus the same clipping. | §5.1 dark `#0b0f16` |
| **Browser print preview** | Mirrors the above — preview rendering is the print rendering. The app has no print-preview surface of its own for P3. | Chrome pipeline |
| **Generated documents (P1)** | **No.** Mono template in an iframe; app CSS never applies. | `pdfPrintMode.ts`, `src/pdf/PreviewModal.tsx:365` |
| **Server print pages (P2)** | **No.** Own inline styles, white body, `#111` text. | `documentsRoutes.ts:186-197` |
| **Document preview modal (P3 via `DocumentPreviewModal:518`)** | **Not exercised** — see §10. Its print CSS exists in `base.css:273-291`. | — |

---

## 7. Smallest proposed change (proposed, not implemented)

Insert into `src/styles/shell.css`, in a `@media print` block **after** the
`.app-canvas` rule at line 39:

```css
@media print {
  .app-root { height: auto; overflow: visible; }
  .app-canvas { background: #ffffff; }
}
```

Two rules, two declarations of real consequence, **zero `!important`**. Proven by
injected stylesheet on "All Documents", background graphics on:

| Variant | Pages | White page fill | Canvas tint |
|---|---|---|---|
| baseline | 1 | — | canvas colour present |
| `.app-root { height:auto; overflow:visible }` only | **2** | — | canvas colour present |
| above block | **2** | **yes** | **gone** |
| above block, backgrounds off | **2** | — | n/a |

Screen rendering is untouched by construction (the rules are inside `@media print`),
and was re-measured afterwards: `.app-root` 1000px / `overflow:hidden`, `.app-canvas`
919px with its radial gradient intact.

Why the rules work: both properties are currently set by Tailwind utilities
(`h-screen`, `overflow-hidden`) that live in `@layer utilities`; `shell.css` is
unlayered, so an unlayered print rule outranks them without `!important`. The
`.app-canvas` background override wins because it is authored later in the same sheet.

**This is not sufficient on its own.** See §8.

---

## 8. What stays broken even after the canvas is white

1. **No `@page` rule.** Page size, margins and orientation are entirely the browser's
   default (`~0.4in` in Chrome) — the app cannot control them. Adding `@page` is a
   separate decision because it changes output geometry for every user.
2. **Browser headers/footers** (date, document title, `localhost:3000/...`, page
   number) are ON by default in Chrome and are not suppressible by CSS. Any claim
   that printed output is "clean" must account for them.
3. **No print layout.** There is no page-break control (`break-inside`, `break-after`),
   no repeated table headers (`thead` display), no orphan/widow handling. Once
   pagination is unclipped, long tables will break mid-row and lose their column
   headers on page 2+. This is new exposure created by the fix, not by it alone.
4. **Tables/panels are not width-aware for print.** `.page-shell` is capped at
   1440px and the tables inside it are laid out for a 1600px viewport; A4 printable
   width at 96 dpi is ~723px. Column truncation/overflow on paper is likely and was
   **not measured** in this audit.
5. **Interactive chrome inside the page content** (row action buttons, sort headers,
   inline "Preview" buttons) is not marked `no-print`, so it will print as dead UI.
6. **Dark mode printing remains browser-dependent.** If backgrounds are on, dark pages
   print near-black. A deliberate `print-color-adjust` / print-theme decision is
   needed; it is not in scope here.

---

## 9. Verification required before Batch P implementation

- All six P3 call sites printed in both themes, backgrounds on **and** off.
- A multi-page view (All Documents, Invoices with >1 page of rows): no dropped rows,
  no duplicated header, no mid-row break, no cut-off columns.
- `DocumentPreviewModal` print path (§10 — never exercised here).
- P1 documents still mono-print correctly (iframe path must be untouched).
- P2 server print pages unchanged (they cannot be affected, but confirm).
- Print preview in the real Chrome print dialog, not only `page.pdf()`.
- `pnpm build` and `pnpm test:unit`; light/dark screen A/B to prove zero screen change
  (same method as Batch A: computed-style diff on the 10 screens).

**Stop condition:** the printed page must not gain new failures — in particular, a
white canvas must not be reported as success while pagination, headers or column
truncation remain wrong.

---

## 10. Limitations of this audit

- **PDF inspection was programmatic** (page count, MediaBox, inflated content-stream
  colour operators). No PDF page was rasterised to an image and visually inspected —
  no PDF rasteriser is available in this environment. Colour conclusions therefore
  describe *fills and text runs in the PDF stream*, not visual pages.
- **`page.pdf()` is not the print dialog.** It shares the rendering pipeline but the
  harness used fixed margins and its own `printBackground` flag.
- **The `DocumentPreviewModal` print path was not exercised.** Three automation
  attempts failed to open the modal (the "Preview" affordance did not open
  `.document-preview-shell` in this session). Its participation is inferred from
  `base.css:273-291` and `DocumentPreviewModal.tsx:518`, not observed.
- **One browser** (system Chrome, channel `chrome`), **A4 only**, 1600×1000 viewport.
- Measurements used the already-running dev server on `:3000` (HMR), which is serving
  the Batch A stylesheet — i.e. the measurements describe the current, accepted state.

---

## 11. Open questions for the decision

1. Is the correction "white canvas" or "white canvas **and** unclipped pagination"?
   §5.3 argues they are one defect from the user's point of view; §7 shows the single
   rule that fixes both.
2. Should the print pass control geometry with an `@page` rule (margins/page count) or
   leave it to the browser?
3. Is dark-mode printing expected to produce a readable paper document? If yes, a
   print colour policy is needed (e.g. `print-color-adjust: economy` semantics, or a
   forced light print theme) — a design decision, not a cascade repair.
4. Should interactive chrome inside page content (`<main>`) be marked `no-print`
   before or as part of Batch P?

---

## 12. Result

- Batch A verified untouched: `overrides.css` = `069945f1…`, 121 lines, 3,688 bytes,
  0 `!important`; no other file changed.
- Batch P audit complete and read-only: no stylesheet, TSX, server or migration edit.
- The canvas tint is a **fidelity** issue that only reaches paper with background
  graphics enabled; the **functional** print defect is viewport clipping, measured as
  a dropped page in a real PDF, and it is fixable with two declarations and no
  `!important`.
- Implementation remains **unauthorized** until §9 can be run and §11 decided.
