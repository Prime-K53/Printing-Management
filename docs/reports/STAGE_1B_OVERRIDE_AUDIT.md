# Stage 1B — Read-Only Override Audit

**Status:** audit complete, **no stylesheet modified**.
**Scope:** `src/styles/overrides.css` only (152 lines, 25 rulesets).
**Authorization boundary:** this document is a removal *plan*. Nothing in it has been
applied. Stage 1B implementation requires separate approval.

---

## 1. Ground state

`src/styles/` is untracked in Git (`?? src/styles/`), so **Git provides no rollback
for these files**. Snapshot by copy + hash before any batch.

| File | Lines | Bytes | SHA-256 |
|---|---|---|---|
| `overrides.css` | 152 | 4,383 | `15e38c13769f192bae1d35a2b1a671b362d34fe2b3969629b52a8e99fc08fece` |
| `tokens.css` | — | 3,559 | `ff7d56000dc46a2351b1d3e7c165911848dc030bcdca4477f1c237f3ddb3de3a` |
| `primitives.css` | — | 9,609 | `85a3ad2a01f4ba160e471c156d2b394ea308d76e2fe06babd72601b956a15c0d` |
| `base.css` | — | 6,676 | `f1a107f4fb178d92c7773b6aee69f8221d3810a5113e615e09f55966b171b993` |
| `shell.css` | — | 28,335 | `10d90c3960a4dda003be514afee7fd90690f7d2be027c02b831071ecce763efb` |
| `modals.css` | — | 8,201 | `c2c90308f0afbe3e887f5e75c404cc4bb034d69d18b399433c1cf03f3b041511` |
| `views.css` | — | 2,005 | `d80e51ce48b4940063a201c1a92cddc84e83f17064c70f9f3b6ed37de84d652f` |

`!important` counts (unchanged from Stage 1A): `overrides.css` **0**, `base.css` 21,
`primitives.css` 2, `modals.css` 1, `index.css` 1. **Total 25.**

---

## 2. Method (read-only, reproducible)

Consumer counts are static analysis of `className` string literals across
`src/**/*.ts(x)` (9,881 class strings scanned; 314 raw `bg-slate-50` occurrences in
59 files). Multi-element or dynamically composed class names (`.join(' ')`,
CSS-in-strings) are counted as written, so counts are **class-string counts, not
element counts**. Ranges below are stated as `≤n` where a selector requires a
compound Tailwind combination.

No browser rendering was performed in this stage. Every classification below is a
statement about the cascade and the source, not about pixels; pixel claims require
the before/after evidence in §7.

---

## 3. Cascade finding — the sheet is not "last"

`overrides.css`'s own header says *"Placed last so these win the cascade."*
`src/index.css` imports it **fourth**, before `primitives`, `shell`, `modals`,
`views`:

```
base → tokens → overrides → primitives → shell → modals → views
```

`overrides.css`, `shell.css`, `primitives.css` etc. are all unlayered. At **equal
specificity, the later file wins**. So the override sheet outranks Tailwind
utilities (which live in `@layer`), but is itself outranked by any later unlayered
component rule. `shell.css` states this is deliberate ("Unlayered so these rules win
over the temporary legacy sheet").

Consequences already observed:

- `@media print { .app-canvas { background:#ffffff } }` (l.146) is **ineffective**:
  `shell.css:39 .app-canvas` declares `background` later at the same specificity.
- Any future rule added in `views.css`/`primitives.css` silently beats an override.

The header comment is also internally inconsistent: it claims "each rule uses … on
the property it overrides" but the sheet contains zero `!important`. Documentation
in that file cannot be trusted as a specification.

---

## 4. Rule inventory and classification

25 rulesets, grouped into 15 families. "Consumers" = class strings matching the
selector's required classes.

| # | Lines | Family | Consumers | Classification | Evidence |
|---|---|---|---|---|---|
| R1 | 10–18 | Card surface (light) | ≤91 / 26 files | **Necessary** | Adds `--shadow-card` + `border-color: rgb(226 232 240/.8)`; `border-radius:.75rem` duplicates `rounded-xl`, so that one declaration is a no-op |
| R2 | 19–23 | Card surface (dark) | ≤91 | **Necessary** | Sets `rgba(255,255,255,.07)` hairline; utility would give `slate-800` |
| R3 | 26–31 | Primary button → brand | 18 (`bg-blue-600`) + 13 (`bg-brand-600`) | **Necessary**, 1 dead selector | `.bg-blue-500.text-white` has **0** consumers. `.bg-brand-600.text-white` is a **no-op** (`background` is already `--color-brand-600`). Real effect = `blue-600 → brand-600` + shadow |
| R4 | 32–36 | Primary button hover | same as R3 | **Necessary**, 1 dead selector | `hover:bg-blue-500` → brand-700; `.bg-blue-500` selector dead |
| R5 | 39–44 | Dark/secondary button | 15 + 2 = 17 | **Conflicting — defect** | Hardcoded gradient `#1e293b→#0f172a`. Defeats `dark:bg-slate-100` on **10 buttons** → see §6 |
| R6 | 47–53 | Legacy navy `#0f3d63` | **0** | **Obsolete** | Zero occurrences of `0f3d63` anywhere in `src/**` |
| R7 | 56–59 | Blue text (light) | 84 / 22 files | **Necessary** | `blue-600 → brand-600`; 55 consumers have no dark variant, 24 pair `dark:text-blue-400` |
| R8 | 60–63 | Blue text (dark) | 84 | **Necessary** | `→ brand-400` |
| R9 | 66–69 | Blue hover background | 14 / 9 files | **Necessary** | No dark variant present on these |
| R10 | 72–75 | Standalone blue badge | 2 | **Necessary**, redundant selector | `:not(.text-white)` is redundant — the bare `.bg-blue-600` on l.73 already matches everything |
| R11 | 78–81 | Blue tint (light) | 13 / 9 files | **Conflicting** | 11 of 13 pair `dark:bg-blue-950/*`, all defeated (see §5.3) |
| R12 | 82–85 | Blue tint (dark) | **0** | **Obsolete (dead)** | Selectors `.bg-blue-950\/50`/`\/60` require a *bare* class; markup only ever has `dark:bg-blue-950/…`. Zero bare tokens |
| R13 | 88–92 | Blue borders | 5 / 4 files | **Conflicting** | 3 pair `dark:border-blue-800`/`900` and are defeated |
| R14 | 93–96 | Hover blue borders | 2 | **Necessary** | No dark variant |
| R15 | 99–102 | Table header / `bg-slate-50` | **207 strings / 47 files** | **Conflicting — highest impact** | See §5 |
| R16 | 103–105 | `bg-slate-50` dark | 37 only | **Necessary but too narrow** | Only protects the `dark:bg-slate-800/60` pairs |
| R17 | 108–111 | Row hover (light) | 64 / 29 files | **Conflicting** | 58 of 64 also carry `dark:hover:bg-*` which R18 defeats |
| R18 | 112–115 | Row hover (dark) | 64 | **Conflicting** | Specificity 0,3,0 beats every `dark:hover:bg-*` (0,2,0) |
| R19 | 118–120 | Workbench grid | 1 (`HomeWorkflowView:135`) | **Necessary** | Adds `background-color` on top of `base.css`'s `background-image`; not a duplicate |
| R20 | 121–123 | Workbench grid dark | 1 | **Necessary** | Paired dark value |
| R21 | 126–128 | Section heading (light) | 277 / 64 files | **Retained — not a no-op** | `var(--color-slate-900)` matches `text-slate-900`, but the rule compensates for a later unlayered rule; deleting it changes table text to `--text` (see §11) |
| R22 | 129–131 | Section heading (dark) | 277 | **Retained — not a no-op** | `#fff` matches `dark:text-white`, but deleting it renders table text `#e6e9ef` in dark mode (see §11) |
| R23 | 134–138 | ≥1600px page measure | 1 shell + 1 file | **Necessary** | Actively widens `page-shell` past its `max-w-[1440px]` utility to 1560px — intentional, but is it desired? |
| R24 | 146–148 | Print `.app-canvas` white | 1 | **Obsolete (ineffective)** | Superseded by `shell.css:39` (see §3) |
| R25 | 150–153 | Print hide chrome | 2 | **Obsolete (redundant)** | Both `.app-sidebar` and `.statusbar` carry `no-print`, and `base.css:270` does `.no-print{display:none!important}` inside `@media print` |

Summary at audit time: 6 rulesets predicted obsolete (R6, R12, R21, R22, R24, R25), 9
necessary, 5 conflicting (R5, R11, R13, R15/R16, R17/R18), 0 uncertain.
**After rendering (§11): 4 are proven zero-diff (R6, R12, R24, R25) and were retired;
R21/R22 are load-bearing and were retained.**

---

## 5. The `bg-slate-50` rule in detail (R15/R16)

314 raw occurrences, 207 class strings, 47 files — far beyond the stated intent
("Table headers"). Breakdown of what those 207 elements *also* declare:

| Pairing | Count | Current dark-mode result |
|---|---|---|
| `+ dark:bg-slate-850` | 49 | **Forced `#f1f5f9` — broken** |
| `+ dark:bg-slate-800/60` | 37 | `rgba(255,255,255,.03)` — the only working pair (R16) |
| `+ dark:bg-white/[0.03]` | 25 | **Forced `#f1f5f9` — broken** |
| `+ dark:bg-slate-950/40` | 24 | **Forced `#f1f5f9` — broken** |
| `+ dark:bg-slate-900` | 12 | **Forced `#f1f5f9` — broken** |
| other `dark:bg-*` (17 values) | 35 | **Forced `#f1f5f9` — broken** |
| no `dark:bg-*` at all | 25 | Intentionally light (see below) |

Because R15 (`.bg-slate-50`, unlayered, 0,1,0) outranks Tailwind's
`dark:bg-*` in `@layer utilities`, **145 class strings are stuck on a light grey in
dark mode**. Confirmed example: `src/App.tsx:109`
`bg-slate-50 … dark:bg-slate-900` — the app's fatal-error screen renders light grey
behind dark-mode content.

The 25 light-only consumers are **intentional**: document/paper previews
(`DocumentPreviewModal` ×8), printable report and tax-form sheets
(`ReportsView` ×9, `TaxFormsView` ×5), plus statement/payroll summary panels. These
must *stay light* in dark mode; they are the reason a blanket delete is unsafe and
the reason a blanket "let Tailwind decide" fix is insufficient.

### Light-mode delta if the rule is simply deleted

`#f1f5f9` (override) vs `#f8fafc` (Tailwind `slate-50`) — contrast against white
1.10 vs 1.05. Subtle but visible on large table headers and page backgrounds.

### Recommended mechanism (no `!important`)

Move the value to the token layer: define `--color-slate-50: #f1f5f9` in the
`@theme` block of `tokens.css`, then delete R15 and R16.

- Every `bg-slate-50` family utility (`bg-`, `hover:`, `from-`, `ring-`…) resolves
  to the same value the override was forcing → **light appearance preserved exactly**.
- Tailwind's `dark:bg-*` utilities are no longer outranked → **145 strings fixed**.
- The 25 paper-sheet elements keep their light background (they have no `dark:`
  variant, and they sit on surfaces that are themselves light).
- Requires checking any `ring-slate-50`/`from-slate-50`/`to-slate-50` consumers for
  unintended tint changes.
- The 37 `dark:bg-slate-800/60` headers change from `rgb(255 255 255/.03)` to
  slate-800 at 60% — **a real dark-mode appearance change that needs sign-off**.

Alternative if that dark delta is unacceptable: keep R16 scoped to exactly the 37
pairs and accept `#f8fafc` in light mode for everything else (smaller dark change,
larger light change). This is a design decision, not an audit conclusion.

---

## 6. Incidental defect: dark-mode inverse buttons (R5)

10 buttons use the inversion idiom `bg-slate-900 text-white dark:bg-slate-100
dark:text-slate-900`. R5 sets `background: linear-gradient(…)` unlayered, so
`dark:bg-slate-100` is defeated while `dark:text-slate-900` still applies:

**dark slate-900 text on `#1e293b` gradient = 1.22:1** (needs 4.5:1).

Affected: `AccessControlView:571`, `FinanceControlsView:338,525,571,673,711`,
`QuickPrintView:824`, `VendorsView:626,776,1034`. The gradient is also forbidden by
the design spec (§2.4 "no gradients on cards or buttons"), so R5 conflicts with the
contract on two counts.

---

## 7. Proposed retirement plan

Five batches, each independently reversible (file copy + hash, since Git cannot
restore an untracked file). Batches are ordered by risk, not by line number.

### Batch A — provably zero-diff deletions

Delete R6, R12, R21, R22, R24, R25; drop the dead selector halves
(`.bg-blue-500.text-white` in R3/R4, `.bg-brand-600.text-white`, the duplicate
`.bg-brand-600.text-white:hover`, `.bg-slate-900.dark\:text-slate-900`, R10's
`:not(.bg-blue-600)` duplicate, R1's `border-radius` declaration).

Expected visual diff: **none** (values equal, or zero consumers, or rule already
loses/duplicates).
Verification: light + dark on Dashboard, Invoices, Reports, POS; **print preview**
(assert sidebar/statusbar hidden and body white), plus `pnpm test:unit`.
Risk: low. Only R25 removal deserves a second pair of eyes — it relies on
`no-print` (`!important`) continuing to hide the chrome.

### Batch B — `bg-slate-50` / table headers (R15, R16)

Apply §5 mechanism. Highest consumer count, single largest visual-improvement win.
Verification: 8 representative screens, light and dark; specifically
`App.tsx:109` error screen, a `dark:bg-slate-850` panel (49), a
`dark:bg-white/[0.03]` panel (25), a `DocumentPreviewModal` paper preview and
`TaxFormsView` sheet in dark mode (must stay light), and one table header (37).
Acceptance: no light-mode pixel change outside the intended `#f1f5f9` preservation;
all 145 dark-mode panels now match their intended `dark:bg-*`.

### Batch C — blue tint and border conflicts (R11, R13)

11 tint + 3 border elements have their `dark:` variants defeated. Options, to be
chosen with visual evidence: (a) delete R11 (blue-50 `#eff6ff` vs brand-50
`#ebf5ff` — a 4-unit tint change, effectively invisible) and scope R13 to elements
without a `dark:border-*`; or (b) migrate both to token-level mapping as in Batch B.
Verification: elements at `DeliveryNotesView:407`, `AllDocumentsView:882`,
`BankingRegisterView:454`, `PrintingContractsView:1090,1215,1402`,
`QuickPrintView:444` in both modes.

### Batch D — dark/secondary button (R5)

Remove the gradient; use a flat surface. Must stop defeating `dark:bg-slate-100`
on the 10 inverse buttons in §6. Verification: contrast measurement ≥4.5:1 in both
modes on all 10 call sites; visual check of Vendors, Finance Controls, Quick Print,
Access Control.

### Batch E — row hover (R17, R18)

58 of 64 hovers have explicit `dark:hover:bg-*` that R18 defeats. Deleting both
rules requires first adding a `dark:hover` fallback to the 6 consumers that have
none (`PosModal:775`, `ReceivePaymentModal:359,388,413,438`, `ReportsView:1043`) —
otherwise those rows hover light-grey in dark mode. This batch therefore includes
markup edits and must be split per file.

### Deferred, not retired

- R19/R20 workbench grid — 1 consumer, working in both modes. Keep.
- R23 wide measure — intentional but changes page width at ≥1600px; confirm it is
  still wanted before the Stage 7 cleanup deletes the sheet wholesale.

---

## 8. Stop conditions (unchanged, plus audit-specific)

1. Any rule whose purpose or impact cannot be established — none currently; all 25
   are classified.
2. Any batch that requires a new `!important` — no batch does; the §5 token
   mechanism and the Batch E markup fix both avoid it.
3. Do not reformat the stylesheet; delete rule-by-rule so the diff is readable.
4. Preserve intentional light-mode appearance — Batch B's acceptance criterion is
   explicitly "identical light pixels".
5. Verify dark mode independently of light.
6. Stop after Batch B if a dark-mode change is rejected: Batches C/D/E depend on
   the same cascade repairs but are not blocked by it.

## 9. Open questions requiring a decision

1. Batch B's intended dark value for the 37 table headers: `slate-800/60` (Tailwind
   default) or the current `rgba(255,255,255,.03)`?
2. Is R23's 1560px measure at ≥1600px still desired?
3. Batch C: delete the near-invisible blue-50 tint, or remap it to the brand token?
4. Should the batch work land on the untracked `src/styles/` tree, or should the
   stylesheet be committed first so each batch has a real Git rollback point?

---

## 10. Decisions recorded (2026-12-01)

| Question | Decision |
|---|---|
| Dark value for the 37 table headers | `dark:bg-slate-800/60` — the value those 37 components already declare. Batch B must still demonstrate acceptable contrast, header/row separation and readability before it is accepted. |
| R23 1560px measure | **Keep.** Reassess in the later layout stage with wide-screen evidence. |
| Batch C blue tint | Preserve the existing light value and restore the dark variants; prefer a token-level mechanism. |
| Commit `src/styles/` first | **No.** Use external snapshots + SHA-256 for rollback. |
| Batch order | A → B → D → C → E. Batch D (contrast) may be brought forward if the affected screens are in operational use. |
| Seven authentication sessions | Not revoked. |

Acceptance criteria were tightened for all batches: **source-proven zero-diff is not
zero-diff until rendered.** Each batch needs a hashed backup, the exact diff, light and
dark evidence, print verification, `pnpm test:unit` with failures classified, and a
production build. Stop on any supposedly obsolete rule with a visible or functional
consumer.

---

## 11. Batch A record — applied 2026-12-01

**Scope authorized:** obsolete rules and dead selector halves only.
**Files touched:** `src/styles/overrides.css` **only** (all six other stylesheets still
match their §1 hashes; no TSX changed).

| | Lines | Bytes | SHA-256 |
|---|---|---|---|
| before | 153 | 4,383 | `15e38c13769f192bae1d35a2b1a671b362d34fe2b3969629b52a8e99fc08fece` |
| after | 121 | 3,688 | `069945f1e26e726faf4d704cb021de055194cb834a1c45feab6d347d36336770` |

Backups (byte-identical copy, hash-verified before any edit):
`/tmp/overrides.css.batchA-before.css` (external) and
`.stage1b-backups/overrides.css.batchA-before.css`; the applied file is
`.stage1b-backups/overrides.css.batchA-after.css`; the full unified diff is
`.stage1b-backups/batchA.diff`. `!important` count unchanged at **0**.

### Deleted

- **R6** legacy navy `#0f3d63` ruleset — zero occurrences in `src/**`.
- **R12** `.dark .bg-blue-950\/50|\/60` — requires a bare class token; zero exist.
- **R24** print `.app-canvas { background:#ffffff }` — superseded by `shell.css:39`.
- **R25** print `.app-sidebar, .statusbar { display:none }` — both elements carry
  `no-print`; `base.css:270` applies `display:none!important`.
- Dead selector halves: `.bg-blue-500.text-white` and its `:hover` (0 consumers),
  `.bg-blue-600:not(.text-white)` (redundant with the bare `.bg-blue-600`), and R1's
  `border-radius: 0.75rem` (identical to `rounded-xl`).

### Audit corrections — claims in §4 that did not survive rendering

1. **R21/R22 are not no-ops.** Deleting them moved 66 table-cell declarations per
   screen from slate-900 to `--text`: light `#0f172a → #101828`, dark
   `#fff → #e6e9ef`. In the POS table this produced a visible pixel change
   (1,833 px). They compensate for a later unlayered `shell.css`/`views.css` rule at
   equal-or-higher specificity, so they cannot be retired without repairing that
   rule first. **Both were restored; they remain in the sheet.**
2. **`.bg-brand-600.text-white` is not a dead half.** Its `background` is a no-op but
   the rule also carries `box-shadow` for 13 consumers, and the `:hover` half
   genuinely maps to brand-700. **Neither was touched.**
3. **`.bg-slate-900.dark\:text-slate-900` is not a dead half.** It matches the 10
   inverse buttons; removing it now would change dark-mode appearance. Deferred to
   Batch D.

### Verification actually performed

- **Production build:** `pnpm build` → pass (`built in 3.93s`). One intermediate build
  failed and was fixed: dropping a last-entry selector must move the `{` onto the
  preceding line.
- **Unit suite:** `pnpm test:unit` → 165 passed, 30 files, **2 failed**, both in
  `IifImportModal.test.tsx` (`classifies created / pending / skipped / failed`,
  `does not call global adders`). Re-run against the *original* stylesheet reproduced
  the identical 2 failures, so they are **pre-existing** and unrelated.
- **Rendered A/B:** 10 screens (Dashboard, Invoices, Reports, Smart Operations, POS ×
  light/dark, 1600×1000, system Chrome) captured before and after, comparing
  `backgroundColor`, `backgroundImage`, `color`, all four border colours, corner
  radius, `boxShadow`, `display`, `opacity` for every element.
  **Result: 0 computed-style differences across all 10 screens** (916/885/632/772/984
  elements per screen, identical counts).
- **Pixels:** 9 of 10 screens are byte-identical. The single remaining Dashboard
  difference is a 32×9 box containing the “Updated HH:MM:SS” freshness timestamp —
  dynamic content, confirmed by crop, not styling
  (`.stage1b-backups/crop-before.png` / `crop-after.png`).
- **Print (`emulateMedia('print')`, both themes):** computed state **identical**
  before and after. `.app-sidebar`, `.statusbar`, `.app-topbar` → `display:none`;
  `body` → `rgb(255,255,255)`.

### New finding: the print canvas was never white

With the original sheet still in place, the print canvas computes to `#f6f7f9`
(light) and `#0b0f16` (dark) — R24 never took effect. Removing R24 therefore changes
nothing, but **R24's stated intent is still unmet**. Print output currently relies on
`base.css` (`body` white) and the white document sheets; the canvas surrounding them
still paints its theme colour. Restoring a genuinely white print canvas requires a
rule authored *after* `shell.css` (or scoped in it), which is a behaviour change, not
retirement — recommend its own batch after B/D.

### State

Batch A is complete and reversible: restore
`.stage1b-backups/overrides.css.batchA-before.css` over
`src/styles/overrides.css`. Nothing else in the repository was modified by this batch.
Batches B–E are **not** authorized.
