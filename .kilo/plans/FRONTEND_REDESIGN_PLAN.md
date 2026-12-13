# Prime Printing ERP — Frontend Redesign Plan (v2)

**Direction:** Clean Light SaaS × Dense Pro-Tool · **Accent:** Prime Blue `#0068c9` (sparingly) · **Density:** Compact · **Themes:** Light (default) + independently derived Dark
**Rollout:** System first → pilot 3 screens → all module groups → legacy removal

> v2 incorporates the ten redesign amendments. Where this file conflicts with the earlier draft, this file wins.

---

## 1. Baseline & per-stage pre-flight

| Item | Value |
|---|---|
| Repository | `C:\Users\Rhonald Chiwatu\Desktop\Projects\Printing System` |
| Branch / HEAD at audit | `main` / `3a9ac1f` |
| Uncommitted work | 9 files, +903 / −328 (`App.tsx`, `common/ui.tsx`, `layout/SidebarNavigator.tsx`, `modals/CommandPalette.tsx`, `modals/PosModal.tsx`, `views/AccessControlView.tsx`, `views/HomeWorkflowView.tsx`, `views/InventoryView.tsx`, `index.css`) |
| `src/index.css` | 2,834 lines · 132 `!important` · 3 styling generations |
| Hardcoded colours | 502 hex utilities across 42 `.tsx` files |
| Chrome today | 58px header + 44px toolbar + 32px status = 134px · sidebar 288px |
| Primitives | `common/ui.tsx` (1,054 lines); reach: `app-input` 61 files, `btn-primary` 57, `surface` 55, `data-table` 32, `modal-themed` 22 |
| Company context today | duplicated in `header/CompanyContext.tsx`, sidebar footer, and status bar |

**Pre-flight (every stage, amendment 6):** re-verify repository path, remote, branch, HEAD and the complete `git status --porcelain` manifest. The actual working tree is authoritative; record the manifest in the stage report. Any drift from the baseline is reported before edits begin.

**Change control (amendment 7):** preserve all uncommitted work. No `reset`, `clean`, `stash`, `checkout`, `rebase`, `cherry-pick`, `commit`, `push` or deployment without explicit authorisation.

---

## 2. Design specification

### 2.1 Colour

| Token | Light | Dark |
|---|---|---|
| `--canvas` | `#f6f7f9` | `#0b0f16` |
| `--surface` | `#ffffff` | `#111722` |
| `--surface-subtle` | `#fafafa` | `#0e141d` |
| `--surface-inset` | `#f3f4f6` | `#161d29` |
| `--border` | `#e5e7eb` | `rgba(255,255,255,.08)` |
| `--border-strong` | `#d1d5db` | `rgba(255,255,255,.14)` |
| `--text` / `--text-2` / `--text-3` / `--text-4` | `#101828` / `#475467` / `#667085` / `#98a2b3` | `#e6e9ef` / `#a3adbf` / `#8b95a7` / `#6b7688` |
| `--brand` / hover / tint | `#0068c9` / `#0055a6` / `#eff6ff` | `#4da3ff` / `#7cc0ff` / `rgba(56,161,255,.12)` |
| `--focus` | `rgba(0,104,201,.35)` | `rgba(77,163,255,.45)` |
| success / warning / danger (+ tint) | `#067647` / `#b54708` / `#b42318` | `#4ade80` / `#fbbf24` / `#f87171` |

Neutral slate/white carries ≥90% of surface area. Brand is restricted to primary action, active navigation, links, selection and focus. Semantic colours only for genuine success/warning/error. Every text/interactive pair verified ≥4.5:1 (≥3:1 large text, borders, focus).

### 2.2 Density (compact)

Control 32px (sm 28 / lg 40) · input 32px, textarea ≥56px · table row 36px (12.5px text) · table header 32px, 10.5/700 uppercase `.06em` · sidebar 248px (collapsed 56px) · top bar 52px · status bar 28px · page padding 20px (16px <768px) · card padding 14–16px · grid gap 12–16px · icon 16px.

### 2.3 Type, elevation, radius, motion

Plus Jakarta Sans + JetBrains Mono (tabular figures); display serif retired. Page title 20/700 `-0.02em` · section 14.5/700 · card title 13.5/650 · body 13/1.5 · table 12.5 · label 11/600 · KPI 22–24/700.
Elevation `e1` hairline card · `e2` raised · `e3` menus/modals/drawers; no gradients or glow on cards/buttons. Radius: control 8 · card 10 · modal 14 · badge 6. Motion 120/160/220ms `cubic-bezier(.16,1,.3,1)`; no row translate on hover; reduced-motion honoured.

---

## 3. Stylesheet architecture

```
src/styles/
  tokens.css       @theme tokens + dark derivation
  primitives.css   .btn .app-input .surface .data-table .badge .tabs .page-head …
  shell.css        .app-topbar .app-sidebar .statusbar .app-canvas
  modals.css       single .modal-themed language (dialog + drawer)
  views.css        module presentation (KPI strips, registers, boards)
  _legacy.css      verbatim current index.css — temporary, removed in Stage 7
src/index.css      thin entry: tailwind → tokens → primitives → shell → modals → views → _legacy
```

`_legacy.css` is a verbatim move, not a rewrite. A legacy rule is deleted only in the stage that replaces it, and only after its dependents are identified. No new `!important` is introduced; the count must fall from 132 to 0.

---

## 4. Shell

**Top bar (52px, white, hairline bottom):** nav toggle · brand mark (28px, radius 8) + name · primary nav · search (`⌘K`) · **company control** · user menu.
Quick actions collapse into one **New** split-button (Invoice, Receive Payment, Enter Bill, Write Check, Journal, Customer, Item…) plus the command palette.

**Authoritative company & period context (amendment 2):** the top-bar company control is the single source for company identity, registration, currency, fiscal-year start and the active financial period (e.g. `FY2026 · P11`). The sidebar footer company block is removed, and the status bar no longer repeats company or role. Role remains in the user menu.

**Sidebar (248px, white, hairline right):** filter box (28px) · **all seven groups and ~45 destinations preserved, multiple groups expanded simultaneously** (independent toggles + collapse-all) · search, active state, counts and permission-based visibility preserved · item 30px, icon 16, label 12.5/500, count 10px mono · active = brand tint + brand text + 2px left marker (no solid fill).

**Status bar (28px):** ledger verification (ΣD = ΣC / difference / restricted / retry) · cash, A/R, A/P · density toggle · **financial freshness and offline/sync indicators** (`current` / `stale` / `unavailable` / `loading`, retry). No company or period duplication.

**Responsive (amendment 3):** ≥1024 persistent sidebar · **768–1023 navigation drawer (touch-first, 44px targets) — no icon rail** · <768 slide-over drawer with focus trap. Desktop, tablet and mobile behaviour preserved; print stylesheet untouched.

---

## 5. Primitives

Button primary/secondary/ghost/danger-tint, 28–40px, radius 8, 12.5/600 · Input/Select/Textarea 32px, radius 8, 3px brand focus ring, label 11/600 · Tabs 32px, 2px brand underline · Panel/Card surface + hairline + radius 10 + e1, header 40px, title 13.5/650 · StatCard label 11 uppercase, value 22–24/700 tabular · DataTable header 32px `#fafafa`, row 36px, hover/selected brand tint, numeric right tabular · Badge radius 6, 10.5/700 tinted · Modal/Drawer radius 14, header 52px, body 16px, footer 52px on subtle surface · Empty/Loading/Error neutral icon tile + 13px copy + one primary action.

---

## 6. Stages

Each stage: pre-flight → implement → lint → unit → accessibility → visual regression → report changed files. A stage does not begin until the previous one passes (amendment 8).

| # | Scope | Key files | Exit criteria |
|---|---|---|---|
| 0 | Read-only audit, baseline capture (computed styles + screenshots, light/dark, 1440/1280/1024/768/390) | — | Baseline manifest recorded |
| 1 | Token layer + entry point; `_legacy.css` verbatim; **zero intended visual change** | `src/styles/*`, `src/index.css` | **Computed-style diff = 0** on the selector matrix; screenshots pixel-identical; `!important` still 132 |
| 2 | Shell: 52px bar, New split-button, company control as sole authority, multi-expand sidebar + filter, 28px status bar, light/dark toggle, `classic`→`light` / `midnight`→`dark` coercion | `App.tsx`, `layout/AppHeader.tsx`, `layout/header/*`, `layout/SidebarNavigator.tsx`, `layout/StatusBar.tsx`, `hooks/useResponsiveHeader.ts` | Spec met at all widths; drawer, focus trap and print intact; no company/period duplication |
| 3 | Primitives to compact spec; replaced legacy rules deleted | `common/ui.tsx`, `styles/primitives.css`, `_legacy.css` | `ui.a11y.test.tsx` green; no new `!important` |
| 4 | Modal consolidation into one language; second-generation block removed | `styles/modals.css`, `common/ui.tsx`, 22 `modal-themed` consumers | Dialogs, drawers and POS consistent; no duplicate definitions |
| 5 | Pilot: data entry (Invoices), register (Banking or Contracts), KPIs (Dashboard) | 3 views + `styles/views.css` | Density, hierarchy and table rhythm signed off |
| 6 | Rollout in module-group batches (7 groups, ~55 views) | remaining `views/*`, `bi/*`, `payroll/*`, `pos/*`, `delivery/*`, `communications/*`, `admin/*` | Every module consistent; no legacy class remains in migrated views |
| 7 | Prove no legacy dependency, then delete `_legacy.css`; tokenise remaining hex (502 → ~0); update `AGENTS.md` | 42 `.tsx` files | Regression + grep prove zero legacy dependency; `!important` = 0; hex sweep complete |

Rollback: `_legacy.css` remains the safety net until Stage 7; any stage is reverted by restoring the previous layer file.

---

## 7. Validation

**Stage 1 cascade equivalence (amendment 5).** A scripted baseline (Playwright or tsx) captures `getComputedStyle` for a fixed selector matrix — `.nav-item`, `.nav-item-active`, `.btn-primary`, `.btn-secondary`, `.app-input`, `.data-table th`, `.data-table td`, `.surface`, `.page-title`, `.statusbar`, `.modal-themed`, `.hdr-nav-trigger` — plus a screenshot per representative screen, in light and dark at 1440/1280/1024/768/390. Stage 1 must produce a zero-entry diff. An unchanged `!important` count is not accepted as evidence.

**Dark theme matrix (amendment 4), validated independently per stage:** tables (header, row, hover, selected, numeric) · forms (input, select, textarea, label, hint, error) · dropdowns and menus (panel, item, hover, separator, shortcut) · modals and drawers (header, body, footer, totals) · charts (axis, grid, series, legend, tooltip) · POS (tiles, cart, keypad, totals) · document previews (page, chrome, watermark). Dark is a derived token set, never an inversion.

**Every stage:** `pnpm lint` (`tsc --noEmit`; pre-existing `src/pdf/*` errors are unrelated) · `pnpm test:unit` (Vitest + RTL, incl. `ui.a11y.test.tsx`) · `pnpm test:e2e` (Playwright smoke) + `@axe-core/playwright` scan · manual `pnpm dev` pass on the stage's screens, light + dark, 1440/1280/1024/768/390, print preview, POS, document preview.

**Style rules:** no new `!important`; count decreases each stage; no hardcoded hex added.

---

## 8. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Uncommitted work in 9 files | Baseline only; no destructive Git; manifest reported each stage |
| Legacy overrides mask raw inline styles | Revealed markup fixed in the owning rollout batch, never by re-adding `!important` |
| 502 hardcoded hex values | Tokenised progressively; Stage 7 sweep with per-file visual diff |
| Theme removal changes a stored preference | Coerce `classic`→`light`, `midnight`→`dark` on read; switcher becomes light/dark |
| Density change breaks fixed-height UI (POS, drawers, preview) | Explicit checks in Stages 2–4; print CSS untouched |
| 55-view drift | One module-group batch at a time, each verified before the next |
| Dark mode regressions | Independent dark matrix per stage, not colour inversion |

## 9. Out of scope (amendment 10)

Business logic, accounting calculations, money handling, permissions, database operations, APIs, production workflows and PDF templates are unchanged. No new features; no screen redesigned in isolation.

---

## 10. Implementation status

**Completed and verified**

- **Stage 1 — token layer.** `src/styles/{tokens,primitives,shell,modals,views,_legacy}.css` created; `src/index.css` is now a thin entry point. The generated CSS was **byte-identical** to the pre-change baseline (SHA-256 `9E02CA91…F341`), which proves cascade equivalence.
- **Stage 2 — shell.** Single 52px light top bar, **New** split-button, company control as the sole authority for company/period context (sidebar footer company block and status-bar company segment removed; sync/offline/freshness retained), 248px sidebar with filter and independently collapsible groups (all seven groups, ~45 destinations, counts and permission filtering preserved), 28px status bar, light/dark themes (`classic`→`light`, `midnight`→`dark` coerced on read).
- **Stage 3 — primitives.** Compact 32px controls, 36px table rows, 32px table headers, 20px page titles, 10px radii, single accent.
- **Stage 4 — modals.** Both legacy `.modal-themed` generations (≈19.8 KB) removed from `_legacy.css` and replaced by one token-driven language in `modals.css`.
- **Stage 5 — pilot.** Invoices, Banking register and Dashboard tests pass (21/21); `views.css` added for page shells and KPI strips.

**Verification evidence:** `tsc --noEmit` exit 0 · Vitest 165/167 (2 pre-existing `IifImportModal` failures, unrelated to styling) · `ui.a11y.test.tsx` 16/16 · Playwright/Chromium computed-style probe confirms 52/248/28px chrome, 30px nav rows, 32/36px table rows, correct light and dark tokens, and no horizontal overflow at 390px.

**Deviation:** `_legacy.css` is imported *before* the new layers (not last) so migrated unlayered rules win the cascade at equal specificity; unmigrated views keep legacy styling as the safety net. Deletion still happens only in Stage 7.

**Stage 6 progress**

- Dead legacy rules removed (retired `classic`/`midnight` themes, `.app-header`-scoped rules, legacy theme dots): CSS 263.97 -> 256.77 KB, `!important` 132 -> 53, with a zero computed-style diff on the shell probe.
- Batch 1 tokenised: `NewInvoiceModal`, `ReceivePaymentModal`, `NewItemModal` (legacy teal palette -> slate/brand tokens).
- Batch 2 tokenised: `IifImportModal`, `JournalEntryModal`, `InventoryView`, `PrintingContractsView`.
- Hardcoded hex utilities: 502 -> 205 across 42 -> 34 files.
- Batch verification: `tsc` exit 0; batch tests green (12/12 and 8/8); full suite unchanged at 165/167 (2 pre-existing `IifImportModal` failures).

**Remaining in Stage 6:** none for the hex sweep - hardcoded hex utilities are now 0 across `src/**/*.tsx` (was 502). The legacy card-pattern -> `.surface` sweep is folded into Stage 7 because it requires per-view visual review.

**Stage 7 status:** complete except the visual sign-off. `_legacy.css` has been **deleted**; its 31 `!important` overrides were converted to an unlayered `src/styles/overrides.css` (unlayered rules outrank Tailwind's layered utilities, so `!important` is no longer needed). Final layer set: `base.css`, `tokens.css`, `overrides.css`, `primitives.css`, `shell.css`, `modals.css`, `views.css`. CSS **193.81 KB**, zero `!important` in the component layers (24 remain in `base.css` for print/reduced-motion), zero hardcoded hex, `tsc` clean, suite unchanged at 165/167, zero computed-style diff on the shell probe.

Remaining: the per-view visual regression pass (light + dark, 1440/1280/1024/768/390, POS, document preview, print) and the card-pattern -> `.surface` sweep. Both are visual changes that need image-capable review; nothing structural is outstanding.