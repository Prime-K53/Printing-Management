# Prime Printing ERP — Frontend Redesign Plan

**Direction:** Clean Light SaaS × Dense Pro-Tool
**Accent:** Prime Blue `#0068c9`, used sparingly
**Density:** Compact
**Themes:** Light (default) + derived Dark
**Rollout:** System first → pilot 3 screens → all modules in batches

---

## 1. Baseline (read-only audit, verified)

| Item | Value |
|---|---|
| Repository | `C:\Users\Rhonald Chiwatu\Desktop\Projects\Printing System` |
| Branch / HEAD | `main` / `3a9ac1f` |
| Uncommitted work | 9 files, +903 / −328 (`App.tsx`, `common/ui.tsx`, `layout/SidebarNavigator.tsx`, `modals/CommandPalette.tsx`, `modals/PosModal.tsx`, `views/AccessControlView.tsx`, `views/HomeWorkflowView.tsx`, `views/InventoryView.tsx`, `index.css`) |
| `src/index.css` | 2,834 lines, 132 `!important`, 3 styling generations (component layer → legacy override block → "Redesign 2026.2" unlayered block) |
| Themes | `slate` / `classic` / `midnight` + `.dark`; `theme-classic` / `theme-midnight` appear only in `App.tsx`, `SidebarNavigator.tsx`, `UserProfileMenu.tsx`, `index.css` |
| Hardcoded colours | 502 hex utilities (`bg-[#…]`, `text-[#…]`, …) across 42 `.tsx` files |
| Chrome height | 58px header + 44px toolbar + 32px status bar = 134px |
| Sidebar | 288px, 7 always-open groups, ~45 items |
| Primitives | `src/components/common/ui.tsx` (1,054 lines): Button, Input, Select, Tabs, PageShell, PageHeader, MetricTile, Panel, StatCard, DataTable, ModalShell… |
| Primitive reach | `btn-primary` 57 files · `app-input` 61 · `surface` 55 · `data-table` 32 · `modal-themed` 22 |

**Change control:** the working tree is the baseline. No reset, checkout, stash, commit, push or deploy without explicit authorisation. Uncommitted work is preserved and built upon.

---

## 2. Design specification (the contract)

### 2.1 Colour — `tokens.css`

| Token | Light | Dark |
|---|---|---|
| `--canvas` | `#f6f7f9` | `#0b0f16` |
| `--surface` | `#ffffff` | `#111722` |
| `--surface-subtle` | `#fafafa` | `#0e141d` |
| `--surface-inset` | `#f3f4f6` | `#161d29` |
| `--border` | `#e5e7eb` | `rgba(255,255,255,.08)` |
| `--border-strong` | `#d1d5db` | `rgba(255,255,255,.14)` |
| `--text` | `#101828` | `#e6e9ef` |
| `--text-2` | `#475467` | `#a3adbf` |
| `--text-3` | `#667085` | `#8b95a7` |
| `--text-4` | `#98a2b3` | `#6b7688` |
| `--brand` | `#0068c9` | `#4da3ff` |
| `--brand-hover` | `#0055a6` | `#7cc0ff` |
| `--brand-tint` | `#eff6ff` | `rgba(56,161,255,.12)` |
| `--focus` | `rgba(0,104,201,.35)` | `rgba(77,163,255,.45)` |
| `--success` / tint | `#067647` / `#ecfdf3` | `#4ade80` / `rgba(74,222,128,.12)` |
| `--warning` / tint | `#b54708` / `#fffaeb` | `#fbbf24` / `rgba(251,191,36,.12)` |
| `--danger` / tint | `#b42318` / `#fef3f2` | `#f87171` / `rgba(248,113,113,.12)` |

Rules: neutral slate/white carries ≥90% of the surface area; brand only for primary action, active nav, links, selection, focus; semantic colours only for real success/warning/error. All pairs verified ≥4.5:1 (text) and ≥3:1 (large text, borders, focus).

### 2.2 Density (compact)

| Token | Value |
|---|---|
| Control height | 32px (sm 28 / lg 40) |
| Input height | 32px · textarea min 56px |
| Table row | 36px (`py-2`, 12.5px text) |
| Table header | 32px, 10.5px / 700 / uppercase / `.06em` |
| Sidebar width | 248px (collapsed 56px) |
| Top bar / status bar | 52px / 28px |
| Page padding | 20px (16px < 768px) |
| Card padding / grid gap | 14–16px / 12–16px |
| Icon size | 16px (sm 14 / md 18) |

### 2.3 Typography

Plus Jakarta Sans (sans) + JetBrains Mono (figures). Display serif is retired.
Page title 20/700 `-0.02em` · section 14.5/700 · card title 13.5/650 · body 13/1.5 · table 12.5 · label 11/600 · caption 11.5 · KPI 22–24/700 `tabular-nums`.

### 2.4 Elevation & motion

`e1` hairline card · `e2` raised/hover · `e3` menus, modals, drawers. No glow, no gradients on cards or buttons.
Motion 120 / 160 / 220ms, `cubic-bezier(.16,1,.3,1)`; no hover translate on table rows; `prefers-reduced-motion` honoured.

### 2.5 Radius

Control 8 · surface/card 10 · modal 14 · badge 6 · pill 999.

---

## 3. Target stylesheet architecture

```
src/styles/
  tokens.css       @theme tokens + dark derivation
  primitives.css   .btn .app-input .surface .data-table .badge .tabs .page-head …
  shell.css        .app-topbar .app-sidebar .statusbar .app-canvas
  modals.css       single .modal-themed language (drawer + dialog)
  views.css        module presentation (KPI strips, registers, boards)
  _legacy.css      verbatim current index.css — temporary, deleted in Stage 7
src/index.css      thin entry: tailwind → tokens → primitives → shell → modals → views → _legacy
```

`_legacy.css` is a verbatim move, not a rewrite: nothing is deleted before its dependents are identified (audit requirement 3). Rules are removed from `_legacy.css` only in the stage that replaces them, and the `!important` count must trend down from 132 — no new `!important` is introduced.

---

## 4. Shell design

**Top bar (52px, white, hairline bottom):** nav toggle · brand mark (28px, radius 8) + name · primary nav menus · search trigger (`⌘K`) · user menu.
Quick actions collapse into one **New** split-button (Invoice, Receive Payment, Enter Bill, Write Check, Journal, Customer, Item…) + the command palette; company context moves to the sidebar footer. Removes ~44px of chrome and the heaviest dark surface.

**Sidebar (248px, white, hairline right):** filter box (28px) · 7 collapsible groups, one open at a time (state persisted) · item 30px, icon 16, label 12.5/500, count badge 10px mono · active = brand tint + brand text + 2px left marker (no solid fill).

**Status bar (28px):** company/period/freshness left, sync + version right.

**Responsive:** ≥1024 persistent sidebar · 768–1023 icon rail (56px) with flyout · <768 slide-over drawer with focus trap (existing behaviour preserved). Tablet and print layouts verified.

---

## 5. Primitive specification (`primitives.css` + `ui.tsx`)

| Primitive | Spec |
|---|---|
| Button | variants primary / secondary / ghost / danger-tint; 28–40px; radius 8; 12.5/600; hover brand-700; no gradient |
| Input / Select / Textarea | 32px, radius 8, focus ring 3px brand/15; label 11/600; hint 11 |
| Tabs | 32px, underline 2px brand, 12.5/600 |
| Panel / Card | surface, hairline, radius 10, e1, header 40px, title 13.5/650 |
| StatCard / MetricTile | label 11 uppercase, value 22–24/700 tabular, delta 11.5 |
| DataTable | header 32px `#fafafa`, row 36px, hover brand-tint, selected brand-tint, numeric right-aligned tabular |
| Badge | radius 6, 10.5/700, tinted background + darker text |
| Modal / Drawer | radius 14, header 52px (15/700 + 11.5 subtitle), body 16px, footer 52px on subtle surface |
| Empty / Loading / Error | neutral icon tile, 13px copy, single primary action |

---

## 6. Migration stages

Each stage: implement → `pnpm lint` → `pnpm test:unit` → visual check → report changed files. No stage begins before the previous one is verified.

| Stage | Scope | Key files | Exit criteria |
|---|---|---|---|
| 0 | Read-only audit + baseline capture (screenshots of 8 representative screens, light + dark) | — | Audit table above signed off |
| 1 | Token layer + entry point; `_legacy.css` created verbatim; zero visual change intended | `src/styles/*`, `src/index.css` | `!important` count unchanged (132); no visual diff |
| 2 | Shell: 52px light bar, New split-button, collapsible sidebar + filter, 28px status bar, light/dark toggle, `classic`/`midnight` coerced to `light`/`dark` | `App.tsx`, `layout/AppHeader.tsx`, `layout/header/*`, `layout/SidebarNavigator.tsx`, `layout/StatusBar.tsx`, `hooks/useResponsiveHeader.ts` | Shell matches spec at 1440/1280/1024/768/390; drawer + print intact |
| 3 | Primitives restyled to compact spec; corresponding legacy rules deleted | `common/ui.tsx`, `styles/primitives.css`, `_legacy.css` | `ui.a11y.test.tsx` green; no `!important` added |
| 4 | Modal consolidation: one language, second-generation block removed | `styles/modals.css`, `common/ui.tsx` (ModalShell), 22 `modal-themed` consumers | All modals/drawers/POS visually consistent; no duplicate definitions |
| 5 | Pilot: data entry (Invoices), register (Banking/Contracts), KPIs (Dashboard) | 3 views + `styles/views.css` | Sign-off on density, hierarchy, table rhythm |
| 6 | Rollout in module-group batches (7 groups, ~55 views) | remaining `views/*`, `bi/*`, `payroll/*`, `pos/*`, `delivery/*`, `communications/*`, `admin/*` | Every module visually consistent; no legacy class left |
| 7 | Cleanup: delete `_legacy.css`, tokenise remaining hex (502 → ~0), update `AGENTS.md` | 42 `.tsx` files | `!important` count 0; hex sweep complete; docs updated |

Rollback: `_legacy.css` remains the safety net until Stage 7; any stage can be reverted by restoring the previous layer file.

---

## 7. Validation

- `pnpm lint` (`tsc --noEmit`) — note pre-existing `src/pdf/*` errors are unrelated.
- `pnpm test:unit` (Vitest + RTL, incl. `ui.a11y.test.tsx`).
- `pnpm test:e2e` (Playwright `tests/e2e/smoke.spec.ts`) + `@axe-core/playwright` a11y scan.
- Manual: `pnpm dev` → pilot screens, dark mode, 1440/1280/1024/768/390 widths, print preview, POS, document preview.
- Style rules: no new `!important`; `!important` count must decrease each stage; no hardcoded hex added.

## 8. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Uncommitted work in 9 files | Treated as baseline; no destructive Git; changes reported per stage |
| Legacy overrides mask raw inline styles | Removing a legacy rule may reveal unstyled markup → fixed in the owning rollout batch, never by re-adding `!important` |
| 502 hardcoded hex values | Tokenised progressively; Stage 7 sweep with visual diff per file |
| Theme removal changes a stored preference | Coerce `classic` → `light`, `midnight` → `dark` on read; switcher becomes light/dark |
| Density change breaks fixed-height UI (POS, drawers, preview) | Explicit checks in Stages 2–4; print stylesheet untouched |
| 55-view rollout drift | One batch per module group, each verified against the spec before the next |

## 9. Out of scope

Business logic, permissions, API/DB, workflows, PDF templates and money flow are unchanged. No new features; no screen redesigned in isolation.