# PRIME PRINTING ERP — DASHBOARD VISUAL REDESIGN

## Read-Only Audit & Phased Implementation Proposal

| | |
|---|---|
| **Status** | **READ-ONLY AUDIT — NO IMPLEMENTATION AUTHORIZED YET** |
| **Design authority** | The supplied Prime Printing dashboard reference screenshot (visual direction owned by ChatGPT; the coding agent follows the approved specification) |
| **Scope** | Audit, design specification, and phased implementation proposal for the Dashboard/shell visual redesign |
| **Repository** | `C:\Users\Rhonald Chiwatu\Desktop\Projects\Printing System` |
| **Remote / branch / HEAD** | `https://github.com/Prime-K53/Pro-2026.git` · `main` · `3a9ac1f07bbda507b20520ef3620aad45b27b70b` |
| **Working tree** | 779 dirty/untracked entries at audit start — **all preserved untouched** |
| **Evidence** | `.stage1b-backups/design-audit/` (untracked): 12 baseline screenshots, `baseline-report.json`, `capture-baseline.mjs`, `probe-shell.mjs` |
| **Source changes made** | **None.** No reset, stash, checkout, commit, push, deploy, DB or migration change, CSS/component deletion |

> **How to read this document:** Sections 1–10 are the ten required audit deliverables. Section 11 lists open decisions that require explicit confirmation before any batch is authorized. No code should be written until the user authorizes implementation after reviewing this proposal.

---

## 0. Method & verification performed

1. **Repository identity** verified: path, remote, branch, HEAD, full dirty manifest (`git status --porcelain=v1 -uall`), stylesheet architecture, existing plan documents (`FRONTEND_REDESIGN_PLAN.md`, `.kilo/plans/FRONTEND_REDESIGN_PLAN.md`, `STAGE_1B_OVERRIDE_AUDIT.md`, `STAGE_1B_PRINT_AUDIT.md` — read only, not modified).
2. **Three read-only code explorations** completed: dashboard/data map, navigation/shell map, design-system/token inventory (file:line citations throughout).
3. **Baseline screenshots captured** at 1440×900, 1280×800, 768×1024 × light/dark for both the default landing view and the Executive Dashboard → `.stage1b-backups/design-audit/baseline/` (12 PNGs + JSON report).
4. **Live DOM measurements** taken at 1440px light (shell heights, canvas/surface colors, radii, shadows, typography).
5. **Behavioural probe** (`probe-shell.mjs`) run against the live app to verify sidebar active-state correctness and header navigation spacing at 1440 / 1280 / 1100px.

**Probe results (hard numbers used throughout this audit):**

| Check | Result |
|---|---|
| Sidebar active state after navigating to Executive Dashboard / Invoices / Flow Navigator | ✅ **Correct every time** — active item always matches `h1` and `location.hash`. The earlier visual impression of a stale highlight was a screenshot-timing artifact, **not a bug**. |
| Top menu gaps at 1440px | ❌ **2px between every menu** (File…Help) — confirmed cause of the visually crowded header |
| Top menu gaps at 1280px | ❌ 1–3px |
| Top bar row overflow at 1440/1280/1100 | 0px (no horizontal overflow) |
| Behaviour at 1100px | Menus collapse by design into `File · Lists · Reports · Banking · More` (`PRIORITY_MENU_IDS`, `src/config/navigation.ts:400`) |

---

## 1. Reference-vs-current comparison

### 1.1 Shell regions

| Region | Reference (target) | Current (evidence) | Delta |
|---|---|---|---|
| **Top bar** | Logo + "Prime Printing ERP" identity, horizontal **module tabs**, search with `Ctrl+K` hint, prominent **New ▾**, **bell with unread badge (3)**, avatar menu — compact, evenly spaced | 52px bar (`AppHeader.tsx:199` `.app-topbar`) with 8 legacy menus — File, Edit, Lists, Activities, Reports, Banking, AI Agent, Help — from `src/config/navigation.ts:103–394`; search `Ctrl+K`; `+ New` split button (`QuickActionsBar.tsx`); avatar. **No bell anywhere in the app.** Menu gaps **2px** (probe) → menus visually run together ("ActivitiesReports", "AI AgentHelp") | ❌ Missing notifications; ❌ crowded spacing; ⚠️ menu *model* differs (legacy menus vs module tabs — decision **D2**) |
| **Sidebar** | Module filter at top, grouped sections, small consistent icons, clearly highlighted active item, count badges, collapsible groups, **company + financial-period footer at bottom** | 248px (`SidebarNavigator.tsx`), filter field, 8 groups, 42 nav labels, badges (e.g. Invoices 1, Printing Contracts 1), collapse control, active item highlighted. **No company/period footer** (measured at 1440: `.app-sidebar` has no footer block) | ⚠️ Footer missing (conflicts with `AGENTS.md` "company context only in top bar" — decision **D3**); otherwise structurally close |
| **Status bar** | Ledger balance, Cash, A/R, A/P, **Sync status, Online/offline, Active company, Financial year** | 28px (`StatusBar.tsx`) — Ledger status (with `ΣD = ΣC` verification), Cash, A/R, A/P, financial **freshness** (`financialFreshness` :87, `refreshFinancialData` :21/:95). No sync/online/company/FY | ⚠️ Partially matches; add Online, Sync, Company, FY groups |

### 1.2 Dashboard body regions (default landing view = `workflow` → `HomeWorkflowView`)

| Region | Reference (target) | Current (evidence) | Delta |
|---|---|---|---|
| **Welcome header** | "Hi Chanda, here's what needs your attention." + short status line · right side: ● **Online**, current date/time, **⟳ Sync Now** | `PageHeader` with title "Flow Navigator" + subtitle + 3 action buttons (Receipt Scanner / Reports / New Invoice) — `HomeWorkflowView.tsx:289–306`. No welcome, no online/date/sync | ❌ Entire band missing |
| **KPI cards (4)** | Operating Cash · Open Receivables (A/R) · Open Payables (A/P) · Ready to Bill. Tinted icon tile, **neutral dark-navy value**, hint line, optional sparkline, card navigates to records | Exactly these 4 labels exist — `HomeWorkflowView.tsx:312–339`, `MetricTile`, cards are already clickable buttons navigating to `banking`/`invoices`/`bills`/`examinations` (:310, :319, :328, :337). **Values are colored** (emerald/blue/rose/amber tones :316/:325/:334/:343) instead of neutral; no sparkline; icon treatment differs from reference tinted tile | ⚠️ Data + navigation correct (real data: default bank account balance :284–285, unpaid invoices/bills, exam counts). ❌ Value coloring, icon-tile treatment, no trend slot |
| **Alerts & Attention** | Vertical row list: severity dot, description, amount/deadline, secondary context, chevron → navigates to record; empty state | "Needs attention" — **4 tiles** in a row (Overdue receivables, Overdue payables, Low stock, Ready to bill) `HomeWorkflowView.tsx:348–400`, tones at :266–282. A richer server-side feed exists: `GET /api/dashboard/alerts` (`src/server/routes/reportsRoutes.ts:103`, client `src/services/financeControlsApi.ts:151`, rendered in `DashboardView.tsx:232`) with overdue invoices / unreconciled bank items | ⚠️ Wrong composition (tiles vs rows); ⚠️ the *authoritative* alerts feed is only used on the Executive Dashboard, not the landing view |
| **Quick Actions** | 6 uniform tiles: New Invoice · New Quotation · Record Payment · New Purchase · New Expense · New Customer | **No panel on either dashboard.** The capability exists: `QUICK_ACTIONS` registry (`src/config/navigation.ts:416–493` — POS, Create Invoice, Receive Payment, Enter Bill, Write Check, Run Payroll, OCR, Reconcile, Journal Entry) drives the header `+ New ▾` split button (`QuickActionsBar.tsx`), dispatched through `executeAction.ts` with permissions | ❌ Panel missing; ⚠️ registry contents differ from the reference's six (decision **D8**) |
| **Business workflow panel** | Horizontal stepper: Quote → Invoice → Production Complete → Delivery → Invoice Posted with per-stage counts and completed/active/pending/blocked states | **No end-to-end stepper.** Instead, stage *chains* per process area: `HomeWorkflowView.tsx:402–611` (e.g. Quick Print Desk → Examination Print → Printing Contracts → Create Invoices → Receive Payments). Contract lifecycle exists in domain (`draft → active ↔ suspended → completed/exhausted`, `cancelled`, `voided`) | ❌ Single horizontal stepper missing (chains partially cover the intent) |
| **Business performance chart** | "Sales Overview" — 30-day bar chart, legend, period selector, restrained blue, empty/loading states, **accurate values** | **No chart on the landing view.** Executive Dashboard renders `MonthlyCashflowChart` (`src/components/charts/FinancialCharts.tsx:17`, used at `DashboardView.tsx:351`) whose **seasonality is fabricated**. Real sales-over-time data exists: `biApi.salesTrends` (`src/services/v2Api.ts:117`), used by `SalesTrendsView.tsx:44` | ❌ Missing on landing; ❌ existing chart is not authoritative (must be replaced, not copied) |
| **Overall visual character** | White surfaces on subtle blue-grey canvas, restrained blue accents, dark navy text, subtle borders/shadows, consistent radii, balanced density | Canvas `#f6f7f9`, white surfaces, radius 10px, shadow `0 1px 2px rgb(16 24 40/.04)` — **already very close** to the reference. Defects are crowding, colored KPI values, heavy icon-color variety, and panel composition | ⚠️ Small, targeted deltas — no foundation rewrite needed |

### 1.3 Cross-cutting observations

- **Two dashboards exist** (`workflow` landing + `dashboard` Executive): the reference implies *one* composed dashboard. Divergence risk — see decision **D1**.
- **Dark theme** already follows the same token system (`.dark` derived set in `tokens.css:79–92`) — no separate dark design work beyond parity verification.
- The reference's visual character is **already ~70% present** in the token foundation; the gap is composition, spacing discipline, and a few components — not a new design system.

---

## 2. Component-by-component gap analysis

| # | Component | State | Evidence | Work type |
|---|---|---|---|---|
| 1 | Top bar spacing | **Defect** | Probe: 2px gaps at 1440/1280 | Improve (CSS) |
| 2 | Notifications bell | **Missing** | No bell in `AppHeader.tsx` or anywhere (grep) | New component (data = **D4**) |
| 3 | Search control | ✅ Present | `header/GlobalSearch.tsx`, `Ctrl+K` (`HELP_SHORTCUTS` `navigation.ts:511`) | Retain |
| 4 | New split button | ✅ Present | `QuickActionsBar.tsx` + `QUICK_ACTIONS` | Retain (align styling) |
| 5 | User profile menu | ✅ Present | `header/UserProfileMenu.tsx` | Retain |
| 6 | Legacy menus (8) | ⚠️ Model differs | `navigation.ts:103–394`; ≥45 items (Appendix B) | Retain-or-restyle per **D2** (parity audit mandatory) |
| 7 | Sidebar filter/groups/badges/collapse | ✅ Present | `SidebarNavigator.tsx` | Retain (polish: icon size consistency, active style) |
| 8 | Sidebar company/FY footer | **Missing** | No footer block in `.app-sidebar` | New (conflicts with `AGENTS.md` — **D3**) |
| 9 | Welcome header band | **Missing** | `HomeWorkflowView.tsx:289–306` has PageHeader only | New |
| 10 | KPI cards | ⚠️ Partial | `HomeWorkflowView.tsx:308–346`; correct data + navigation; **colored values** | Improve (`MetricTile`) |
| 11 | Alerts rows | ⚠️ Wrong composition | Tiles :348–400 vs rows; real feed at `reportsRoutes.ts:103` | Improve/New (rows panel) |
| 12 | Quick Actions panel | **Missing** | Registry exists (`navigation.ts:416`) but no dashboard panel | New (reuse registry) |
| 13 | Horizontal workflow stepper | **Missing** | Only per-area chains :402–611 | New (derive from real records) |
| 14 | Sales-over-time chart | **Missing on landing / fabricated on Exec** | `FinancialCharts.tsx:17`; real source `v2Api.ts:117` | Replace data source (**D5**) |
| 15 | Status bar groups | ⚠️ Partial | `StatusBar.tsx` (ledger/cash/AR/AP/freshness) | Improve (add online/sync/company/FY) |
| 16 | Welcome "Sync Now" | **Missing** | `refreshFinancialData` exists (`StatusBar.tsx:21,95`); online pattern at `OnlineStatusBanner.tsx:19` | New (wire to existing actions) |
| 17 | Chart period selector | ⚠️ On Exec only | `DashboardView.tsx:351` | Improve with **D5** |
| 18 | Empty/loading states | ⚠️ Inconsistent | Alerts have none on landing; chart lacks authoritative empty state | Improve |
| 19 | Sidebar active state | ✅ Verified correct | Probe (3 view transitions) | Retain |
| 20 | Responsive tiers | ⚠️ Works, needs polish | 1100px `More` collapse (`navigation.ts:400`); 768px sidebar → `Menu` button; header company name truncates at 768 ("Prime Educational Pre…"); status bar truncates | Improve |
| 21 | `TopMenuToolbar.tsx` | Dead code | Unmounted; retained for rollback (`docs/header-redesign/README.md:131`) | Leave untouched |

**What can be solved with the existing design system vs what needs component changes:**

- **Existing system only (styles/tokens):** header menu spacing, sidebar active/icon polish, KPI value color neutralization, panel borders/radius/shadow consistency, status-bar grouping, tablet reflow, dark parity.
- **Genuinely new components:** notifications bell, welcome header band, alerts row-list panel (server-feed backed), Quick Actions tile panel, horizontal workflow stepper, sidebar company/FY footer, status-bar extension.
- **Component edits:** `MetricTile` (neutral-value + icon-tile variant), `StatusBar` (new groups), `SidebarNavigator` (footer), `AppHeader`/`PrimaryNavigation` (spacing + bell slot).

---

## 3. Proposed dashboard layout & component hierarchy

**Decision D1 (recommended):** the **default landing view (`workflow`, `HomeWorkflowView`)** becomes the reference-composed Dashboard, because it is what users see first and already carries the four reference KPI labels. The Executive Financial Dashboard (`dashboard`, `DashboardView`) is **retained** as a deep-dive financial report view and token-aligned in a later batch. *(Alternative: compose on `dashboard` and change the default view — see D1.)*

```
┌───────────────────────────────────────────────────────────────────────────────────┐
│ TOP BAR 52px  [☰] [▣ Prime Printing ERP] [module tabs / menus…]  [⌕ Search ⌘K]   │
│                   [+ New ▾]  [🔔 3]  [CM ▾]                                      │
├──────────┬────────────────────────────────────────────────────────────────────────┤
│ SIDEBAR  │ WELCOME BAND (compact, one row desktop / wrapped tablet)              │
│ 248 px   │  "Hi {name}, here's what needs your attention."  · status line        │
│          │                    ● Online · {Tue, 1 Dec 2026 · 04:23} · [⟳ Sync Now]│
│ [Filter…]├──────────┬──────────┬──────────┬──────────────────────────────────────┤
│ ▸ Workflow│ KPI 1   │ KPI 2   │ KPI 3   │ KPI 4                                 │
│ ▸ Customers│ icon   │ icon    │ icon    │ icon                                  │
│ ▸ Vendors  │ tint    │ tint    │ tint    │ tint                                  │
│ ▸ Banking  │ Operating│ Open A/R│ Open A/P│ Ready to Bill                         │
│ ▸ Printing │ Cash   │ K5,400.00│ K0.00  │ 0                                     │
│ ▸ Inventory│ K86,150│ hint    │ hint    │ hint                                  │
│ ▸ …groups  │ (neutral navy value · hint · optional sparkline · click → records) │
│            ├────────────────────────────┬───────────────────────────────────────┤
│            │ ALERTS & ATTENTION         │ QUICK ACTIONS                         │
│            │ • dot  description  amount │ ┌────┐┌────┐┌────┐                    │
│            │        · secondary  ›      │ │New ││New ││Record│                   │
│            │   (rows, severity-ordered, │ │Inv ││Quot││Pay  │                    │
│            │    empty state when clear) │ ├────┤├────┤├────┤                    │
│            │                            │ │New ││New ││New │                    │
│            │                            │ │Pur.││Exp.││Cust│                    │
│            ├────────────────────────────┴───────────────────────────────────────┤
│            │ BUSINESS WORKFLOW                                                   │
│            │  Quote ── Invoice ── Production Complete ── Delivery ── Invoice Posted│
│            │   (n)       (n)            (n)               (n)          (n)       │
│            │   states: completed / active / pending / blocked — from real records│
│            ├────────────────────────────────────────────────────────────────────┤
│            │ SALES OVERVIEW            [Last 30 days ▾]                         │
│            │  bar chart · legend · axes · empty/loading states · real data      │
├──────────┴───────────────────────────────────────────────────────────────────────┤
│ STATUS BAR 28px  ✓ Ledger balanced │ Cash │ A/R │ A/P │ ⟳ Synced │ ● Online │    │
│                  {Company} │ FY {2026}                                            │
└───────────────────────────────────────────────────────────────────────────────────┘
```

**Grid & hierarchy rules**

- Canvas width = 12-column grid, page padding 20px (desktop) / 16px (tablet), inter-panel gap 16px.
- **Row 1** — welcome band: single compact row; heading 18–20px/700; right cluster aligned to baseline; never wraps into the KPI row.
- **Row 2** — KPI: 4 equal cards (`xl:grid-cols-4` → `sm:grid-cols-2` → 1 col). Card = icon tile (36–40px, restrained tint of brand/semantic color) + label (12–13px muted, **not all-caps**) + value (20–24px/700, **`--color-fg` neutral navy**) + hint (12px `--color-fg-subtle`). Values stay real; green/red only where business meaning justifies (e.g. overdue amount).
- **Row 3** — Alerts (≈7 cols) + Quick Actions (≈5 cols); equal heights; alerts rows 40–44px, quick-action tiles uniform 2×3 (desktop) / 3×2 (tablet).
- **Row 4** — Workflow stepper, full width; 5 stages, icon + label + real count + status chip; connectors neutral; **no stage may display "completed" without record evidence**.
- **Row 5** — Sales Overview, full width, min-height ~280px, period selector top-right.
- Visual priority order enforced by weight and position (KPI values > panel titles > hints), not by color flooding.

---

## 4. Design-token & visual-standard specification

**Principle:** reuse the Stage 1A semantic token foundation (`src/styles/tokens.css`, `src/design-system/tokens.ts` `DESIGN_TOKENS` v2026.1). **No second design system, no hardcoded hex, no `!important`.**

### 4.1 Standards table

| Area | Standard (target) | Existing token / primitive | Gap |
|---|---|---|---|
| **Typography** | Plus Jakarta Sans throughout; scale 12/13/14/16/18/20/24px; weights 400/500/600/700 only; no all-caps labels; `font-variant-numeric: tabular-nums` for money | `--font-sans` (`tokens.css:7`), existing `text-body`/`text-caption` utilities | None (enforce in components) |
| **Page canvas** | Subtle blue-grey, light `#f6f7f9`, dark `#0b0f16` | `--color-canvas` (:62/:79) | None |
| **Surfaces** | White cards/panels, `--color-surface`; subtle inset for wells | `--color-surface`, `--color-surface-subtle`, `--color-surface-inset` (:63–65) | None |
| **Brand blue** | `#0068c9` (`--color-brand-primary`) restricted to primary actions, active nav, links, selection, focus; hover `#0055a6` | `--color-brand-primary/-hover/-tint`, brand ramp 50–950 (:16–25, :72–75) | None |
| **Text hierarchy** | Primary `#101828` → secondary `#475467` → muted `#667085` → disabled `#98a2b3` | `--color-fg`, `--color-fg-muted`, `--color-fg-subtle`, `--color-fg-disabled` (:68–71) | None |
| **Borders** | 1px `--color-line`; strong edges `--color-line-strong`; no heavy outlines | (:66–67) | None |
| **Shadows** | Restrained: resting cards `--shadow-card` only; hover `--shadow-card-hover`; popovers `--shadow-pop`; **never** `--shadow-glow` on dashboard | (:43–46) | None |
| **Radius** | Controls/inputs 8px (`rounded-lg`), cards/panels **10px** (current measured standard), modals 12px (`rounded-xl`), chips full | Measured 10px surfaces; Tailwind scale | One shared class or consistent utility usage |
| **Buttons** | 32px height (compact density); primary = brand-600 fill/white; secondary = surface + `--color-line` border; neutral; danger = `--color-danger`; focus ring `--color-focus-ring` | `ui.tsx` Button, `--color-*` | Align any stragglers |
| **Icons** | lucide-react only, stroke 1.75; sizes 16 (inline) / 18–20 (nav) / 20–24 (panel + KPI tile); single visual language | lucide-react (established) | Consistency pass |
| **Inputs** | 32px height, `--color-line` border, focus = brand ring, disabled = `--color-fg-disabled` | `ui.tsx` inputs + `--color-focus-ring` | None |
| **Tables** | Header 32px, rows 36px (AGENTS.md density), numeric right-aligned tabular | Existing table primitives | None |
| **Modals** | `AppDialog` / `ModalShell` sizing + actions placement standard | `src/design-system/AppDialog.tsx` | None |
| **Status indicators** | Semantic only for real meaning: success `#059669`, warning `#b45309`, danger `#e11d48`, info `#0068c9`; 8px dots; consistent severity mapping (critical/due-soon/info) | `--color-success/warning/danger/info` (:30–33) | Severity dot + tinted icon-tile tokens (small additive tokens if needed) |
| **Spacing** | 4px base scale; page pad 20/16; panel gap 16; panel pad 16–20; header band 12–16 vertical | Tailwind scale | None |

### 4.2 Dark theme

- Dark is the **derived token set** (`tokens.css:79–92`), never an inversion; all new components consume semantic variables only, so dark support is automatic.
- Acceptance: every new panel verified in both themes via baseline harness.

### 4.3 Explicit non-standards (guardrails)

- ❌ No `!important` added (24 exist today — 21 in `base.css`; **out of scope** for this redesign, flagged separately).
- ❌ No hardcoded hex in components (`bg-[#…]` banned by `AGENTS.md`).
- ❌ No gradients/decorative effects/pastel mega-cards.
- ❌ No second token family; new tokens (if any) go into `tokens.css` only, additive.

---

## 5. Retain / improve / replace inventory

| Component | Verdict | Reason |
|---|---|---|
| `ui.tsx` Button/Panel/StatusBadge/PageShell/PageHeader/inputs/table (41 exports) | **Retain** | Core primitives; already token-driven |
| `MetricTile` (`ui.tsx`) | **Improve** | Add neutral-value + tinted icon-tile + optional trend slot; keep API backward compatible |
| `Panel` | **Retain** | Standard card shell (radius 10 / `--shadow-card`) |
| `AppHeader` + `header/*` (GlobalSearch, QuickActionsBar, UserProfileMenu, DropdownPanel, HeaderMenuItems, CompanyContext) | **Improve** | Spacing, bell slot, tier behavior; no command removal |
| `PrimaryNavigation` menu items | **Improve or restyle** | Per **D2**; parity audit mandatory |
| `SidebarNavigator` | **Improve** | Add footer (per **D3**), icon/active polish |
| `StatusBar` | **Improve** | Add Online/Sync/Company/FY groups |
| `HomeWorkflowView` | **Improve (recompose)** | Becomes the reference Dashboard (per **D1**); keep data selectors |
| `DashboardView` (Executive) | **Retain** | Deep-dive view; later token alignment only |
| `MonthlyCashflowChart` | **Replace data source** | Fabricated seasonality → `biApi.salesTrends` (**D5**) |
| `SalesTrendsView` / `biApi` | **Retain (reuse)** | Authoritative sales-over-time already exists |
| Alerts feed (`/api/dashboard/alerts`) | **Retain (reuse)** | Authoritative; surface on landing via rows panel |
| `QUICK_ACTIONS` registry + `executeAction` | **Retain (reuse)** | Single source for header New + dashboard tiles |
| Flow chains (`HomeWorkflowView:402–611`) | **Retain** | Underlying process links; stepper is an additional summary layer |
| `TopMenuToolbar.tsx` (dead) | **Leave untouched** | Rollback artifact |
| `MonthlyCashflowChart`'s decorative corner blobs on KPI cards | **Replace** | Reference uses clean tinted icon tiles, not large corner blobs |

---

## 6. Exact files that would need modification

> Grouped by proposed batch (Section 9). **NEW** = new file. Nothing outside this list should change.

**Batch R0 — standards (additive tokens only, if needed)**
- `src/styles/tokens.css` — additive tokens only (icon-tint backgrounds, severity dot) *if* existing tokens prove insufficient
- `src/design-system/tokens.ts` — mirror additive tokens (keep `DESIGN_TOKENS` versioning)
- `src/styles/primitives.css` — shared dashboard panel/KPI classes (if a shared class beats repeated utilities)

**Batch R1 — shell: top bar, sidebar, status bar**
- `src/components/layout/AppHeader.tsx` — nav spacing, bell slot, tier alignment
- `src/components/layout/header/PrimaryNavigation.tsx` — menu gap/active styling
- `src/components/layout/header/HeaderMenuItems.tsx` — dropdown alignment on narrow widths
- `src/components/layout/header/DropdownPanel.tsx` — panel alignment (shared by New/menu/bell)
- `src/components/layout/SidebarNavigator.tsx` — company/FY footer, icon/active polish
- `src/components/layout/StatusBar.tsx` — Online/Sync/Company/FY groups
- `src/config/navigation.ts` — **additive only** if D2/D8 approved (new quick-action definitions)
- `src/styles/shell.css` — nav spacing, sidebar footer, status-bar groups, print-safety check (:1488–1498)
- **NEW** `src/components/layout/header/NotificationsBell.tsx` — bell + unread badge + dropdown (data per **D4**)

**Batch R2 — dashboard composition**
- `src/components/views/HomeWorkflowView.tsx` — recompose into reference layout (keep existing selectors)
- `src/components/common/ui.tsx` — `MetricTile` neutral-value/icon-tile variant
- **NEW** `src/components/dashboard/WelcomeBand.tsx` — welcome + online/date/sync (wires `refreshFinancialData`, `navigator.onLine`)
- **NEW** `src/components/dashboard/AlertsPanel.tsx` — row list from `financeControlsApi.getDashboardAlerts` (`financeControlsApi.ts:151`)
- **NEW** `src/components/dashboard/QuickActionsPanel.tsx` — tiles from `QUICK_ACTIONS` + permissions
- **NEW** `src/components/dashboard/WorkflowStepper.tsx` — 5-stage horizontal stepper from real records
- `src/styles/views.css` — dashboard section styles

**Batch R3 — chart integrity**
- `src/components/charts/FinancialCharts.tsx` — `MonthlyCashflowChart` consumes authoritative series (or new `SalesOverviewChart`)
- `src/components/views/DashboardView.tsx` — swap chart usage (:351) — *only if D5 applies to both views*

**Batch R4 — responsive + dark parity**
- `src/styles/shell.css` / `src/styles/views.css` — breakpoints (sidebar drawer, KPI reflow, welcome wrap, status-bar overflow)
- `src/hooks/useResponsiveHeader.ts` — tier thresholds if bell/identity affect fit
- `src/components/views/HomeWorkflowView.tsx` — grid reflow classes

**Batch R5 — verification (evidence only)**
- `.stage1b-backups/design-audit/` — capture scripts + before/after screenshots (untracked)

**Untouched by design:** all server routes, services, contexts, DB/migrations, PDF/print code, other views, `AGENTS.md`, existing plan docs.

---

## 7. Responsive recommendations (desktop & tablet)

**Measured current behavior:** 1440 — full shell (53/248/28px). 1280 — full shell, 1–3px menu gaps. 1100 — menus → `File·Lists·Reports·Banking·More` (by design, `navigation.ts:400`). 768 — sidebar hidden behind `Menu` button; header shows logo, Menu, company (truncated "Prime Educational Pre…"), `+ New`, search icon, avatar; KPI cards reflow 2-col; status bar truncates (only ledger + cash visible).

| Concern | Desktop ≥1280 | Laptop 1100–1279 | Tablet 768–1099 |
|---|---|---|---|
| Top bar | All menus visible with ≥16px gaps; identity + tabs + search + New + bell + avatar | Priority menus + `More` (existing); ensure gaps remain ≥12px | Icon buttons: Menu, search, New (icon+label), bell, avatar; company name **truncates with tooltip**, never wraps |
| Sidebar | 248px persistent, company/FY footer pinned bottom | 248px persistent | Off-canvas drawer via existing `Menu`; filter + groups reused; footer inside drawer |
| Welcome band | One row, status cluster right | One row, allow wrap of status cluster | Two rows: heading/description; status cluster wraps below with `gap-2`, no overlap |
| KPI | 4 across | 4 across (min-width guarded) | 2×2; values never below 20px; cards equal height |
| Alerts + Quick Actions | 7/5 split | 8/4 split | Stacked (alerts first), quick tiles 3×2 |
| Workflow stepper | 5 stages inline | 5 stages inline, reduced connector length | Horizontal scroll **or** vertical rail (choose one; no clipped labels) |
| Chart | Full width, ~280px | Full width | Full width, min 240px; y-axis labels never clipped (fix current `K15k/K11k/K7k/K4k/K0k` uneven ticks) |
| Status bar | All 8 groups | Drop Company/FY into `+` overflow if needed | Show ledger + cash + online first; rest overflow (never clip mid-value) |

Mobile: only preserve usable navigation + essential info (per brief); not a shrink-to-fit desktop.

---

## 8. Business & technical risks

### Business-integrity risks
| # | Risk | Mitigation |
|---|---|---|
| B1 | **Fabricated chart data** (`MonthlyCashflowChart` seasonality) presented as real | Replace with `biApi.salesTrends` (**D5**); acceptance check vs report figures |
| B2 | **False workflow completion** — stepper implies stages complete without evidence | Stage counts/status computed only from real records (quotes/invoices/production/delivery/posting); blocked states for approvals; no "100%" visuals |
| B3 | **KPI semantic drift** — colored values imply good/bad where meaning is neutral | Neutral navy values; green/red only for genuine polarity (e.g. overdue amounts) |
| B4 | **Permission leakage** — quick actions/bell showing unauthorized commands | Reuse `QUICK_ACTIONS` + `executeAction` gating; alerts already `reports:read` (`reportsRoutes.ts:103`) |
| B5 | **Company/period misstatement** — FY/company shown in wrong place or stale | Single source: `useCompanyIdentity` / `companyProfile`; status bar reads same source as top bar |
| B6 | **Offline/sync mistruth** — "Synced" shown while stale | Reuse `financialFreshness` truthfulness logic (`StatusBar.tsx:72–87`); online = `navigator.onLine` pattern |
| B7 | **Currency/formatting errors** in KPI values | Keep `formatCurrency` + existing selectors untouched |
| B8 | **Tenant/site leakage** in shared status bar | Status bar remains per-session company context only; no cross-tenant data |

### Technical risks
| # | Risk | Mitigation |
|---|---|---|
| T1 | **`src/styles/` is untracked** — git cannot roll back style changes | Every style batch snapshots touched files to `.stage1b-backups/design-audit/rollback/` **before** editing |
| T2 | **Header command regression** (8 menus, ≥45 items) | Command-parity audit (Appendix B) + no removals without separate authorization |
| T3 | **`overrides.css` unlayered precedence** — silent style fights | New styles live in `shell.css`/`views.css` layers; avoid `overrides.css` unless normalizing |
| T4 | **Dark-theme drift** in new components | Consume semantic tokens only; screenshot both themes per batch |
| T5 | **Print output regression** (`.no-print`, print block `shell.css:1488–1498`) | Keep chrome `.no-print`; run print spot-check (P1 lesson) |
| T6 | **Test baselines**: 2 pre-existing `IifImportModal.test.tsx` failures; `pnpm lint` known `src/pdf/*` errors | Compare against baseline, not zero |
| T7 | **Server/DB environment fragility** (PGlite, stale `postmaster.pid`) | Use fresh temp DB dir for verification runs; never touch `.data/pms-pg` |
| T8 | **Scope creep** into Batches B–E / print remediation | Explicitly out of scope; batches R0–R5 only |
| T9 | **Alert feed over-fetching** on landing | One fetch per mount, reuse `financeControlsApi`; loading/empty states required |
| T10 | **Dead code confusion** (`TopMenuToolbar.tsx`) | Leave untouched; do not resurrect |

---

## 9. Phased implementation plan (isolated batches)

> Each batch is independently reviewable, screenshot-verifiable, and revertible (with file snapshots for untracked styles). **Implementation begins only after explicit authorization.**

### Batch R0 — Standards lock-in (smallest, first)
- **Goal:** confirm/extend tokens; no visual change beyond what's needed later.
- **Files:** `tokens.css`, `tokens.ts`, `primitives.css` (additive only).
- **Verify:** `pnpm lint` (no new errors), both themes render identically to baseline.

### Batch R1 — Shell polish (top bar, sidebar, status bar)
- **Goal:** fix 2px menu gaps (target ≥16px desktop), add bell (D4), sidebar company/FY footer (D3), status-bar Online/Sync/Company/FY.
- **Files:** Section 6 R1 list.
- **Verify:** probe script (gaps, active states), command-parity checklist, screenshots 1440/1280/1100 × light/dark; no console errors.
- **Rollback:** snapshot + revert R1 files.

### Batch R2 — Dashboard composition (the reference)
- **Goal:** welcome band, KPI row (neutral values, tinted tiles), Alerts rows, Quick Actions tiles, horizontal workflow stepper — on the landing view (D1).
- **Files:** Section 6 R2 list.
- **Verify:** KPI values byte-identical to pre-change values (same selectors); every quick action opens the same handler as header; alerts navigate correctly; screenshots vs reference.

### Batch R3 — Chart integrity
- **Goal:** sales-over-time panel with real `biApi.salesTrends` data, period selector, empty/loading states; retire fabricated series.
- **Files:** Section 6 R3 list.
- **Verify:** chart totals reconcile with a report for the same period; no decorative data remains.

### Batch R4 — Responsive + dark parity
- **Goal:** implement Section 7 tablet behavior; fix truncations; dark-theme parity pass.
- **Files:** Section 6 R4 list.
- **Verify:** screenshots at 1440/1280/1100/768 × light/dark; zero overlap/clipping assertions via probe.

### Batch R5 — Acceptance run
- **Goal:** execute Section 10 criteria end-to-end; produce before/after evidence pack.
- **Files:** evidence only.
- **Verify:** `pnpm test` (backend), `pnpm test:unit` (vs 2-failure baseline), `pnpm lint` (vs `src/pdf` baseline), print spot-check.

**Sequencing:** R0 → R1 → R2 → R3 → R4 → R5. R1 before R2 (composition sits inside the polished shell). R3 can swap with R2 if preferred. No batch touches DB, migrations, other modules, or plan docs.

---

## 10. Objective screenshot-based acceptance criteria

Captured with the existing harness (`.stage1b-backups/design-audit/capture-baseline.mjs`) at 1440/1280/768 × light/dark; compared against reference + baseline.

1. **Header spacing:** ≥16px visual gap between adjacent top menus at 1440px (probe-measured, was 2px); zero text collisions ("ActivitiesReports" gone).
2. **Bell present:** notification bell with numeric badge visible at 1440 and 1280; dropdown opens, aligns under bell, contains only permission-allowed items.
3. **KPI row:** exactly 4 cards, equal width/height, tinted 36–40px icon tiles, **values in neutral navy** (`--color-fg`), labels not all-caps; each card click navigates to its existing target view.
4. **KPI correctness:** displayed values match pre-redesign values for the same data snapshot (Operating Cash = default bank account balance; A/R; A/P; Ready to Bill count).
5. **Welcome band:** heading + status line + Online dot + date/time + Sync Now in one row at 1440; wraps without overlap at 768.
6. **Alerts panel:** row list (not tiles); each row has severity dot, description, amount/context, chevron; clicking navigates; empty state renders when feed is empty.
7. **Quick Actions:** 6 uniform tiles, identical dimensions/gaps; each triggers an existing permission-gated handler; no duplicate/dead tiles.
8. **Workflow stepper:** 5 stages visible, counts derived from real records (spot-check: stage counts match list views); no stage labeled completed without record evidence.
9. **Sales chart:** real data — totals for a selected period equal the corresponding report; axis ticks evenly spaced; legend, period selector, empty and loading states present.
10. **Status bar:** ledger/cash/A/R/A/P/online/sync/company/FY groups present, separated, never clipped mid-value at 1440; graceful overflow at 768.
11. **Sidebar:** company + FY footer visible at 1440; active item matches current view on every navigation (probe); all 42 nav labels still reachable; no truncation of module names at 1440.
12. **Dark theme:** every R1–R4 element renders in dark with no washed-out borders/text (screenshot pair reviewed).
13. **Parity:** Appendix B checklist passes — every pre-existing top-bar command still reachable and dispatching identical handlers.
14. **Regressions:** `pnpm test:unit` ≤ baseline failures (2); `pnpm lint` no new errors; backend `pnpm test` green; print preview spot-check unchanged.
15. **Character match:** side-by-side with reference — same composition order, white-on-blue-grey surfaces, restrained blue accents, consistent radii/shadows, no gradients/glow/pastel blobs.

---

## 11. Open decisions requiring confirmation

| ID | Decision | Recommendation |
|---|---|---|
| **D1** | Which view becomes the reference Dashboard: `workflow` (default landing) vs `dashboard` (Executive)? | **Redesign `workflow` landing**; retain `dashboard` as deep-dive (both already share KPI vocabulary) |
| **D2** | Top nav: keep 8 legacy menus (spacing fixed) vs reference-style horizontal module tabs | **Phase 1: keep menus, fix spacing/alignment.** Module tabs only with a separate full command-parity audit + authorization |
| **D3** | Company + FY in sidebar footer and status bar conflicts with `AGENTS.md` "company context only in top bar" | Add sidebar footer + status-bar FY/company **as an approved exception** (reference direction) — needs your ruling; alternatively sidebar footer shows FY only |
| **D4** | Notifications bell data source | **`GET /api/dashboard/alerts`** (`reports:read`-gated) as unread count + list; no new backend required |
| **D5** | Replace fabricated `MonthlyCashflowChart` with `biApi.salesTrends` | **Yes** — mandatory for business integrity; applies to Executive Dashboard too |
| **D6** | "Sync Now" / Online semantics | Online = `navigator.onLine` (existing pattern); Sync Now = `refreshFinancialData()` + `financialFreshness` (existing truthfulness logic); show "Updated HH:MM" |
| **D7** | KPI values: neutral navy (reference) vs current colored | **Neutral navy**; green/red only for genuine polarity (e.g. overdue amount) |
| **D8** | Quick Actions set: reference's six (Invoice/Quotation/Record Payment/Purchase/Expense/Customer) vs existing `QUICK_ACTIONS` (POS/Invoice/Receive Payment/Enter Bill/Write Check/Payroll/OCR/Reconcile/Journal) | **Reuse existing registry** as source of truth; add missing definitions (New Quotation, New Customer, New Purchase, New Expense) additively after confirming their handlers exist — never remove existing ones |

---

## Appendix A — Evidence index (untracked, `.stage1b-backups/design-audit/`)

| Artifact | Contents |
|---|---|
| `baseline/landing-{desktop-1440,desktop-1280,tablet-768}-{light,dark}.png` | Default landing view (6) |
| `baseline/executive-dashboard-…` (same matrix) | Executive dashboard (6) |
| `baseline/baseline-report.json` | Shot list + structural DOM measurements |
| `capture-baseline.mjs` | Read-only capture harness (Playwright) |
| `probe-shell.mjs` | Active-state + header-spacing probe (results in §0) |
| *(reference screenshot)* | Supplied in the design brief (chat); not stored on disk |

## Appendix B — Top-nav command-parity checklist (for D2 / acceptance #13)

Inventory source: `src/config/navigation.ts:103–394` (menus), `:416–493` (quick actions), `:506–513` (help shortcuts).

| Menu | Verified item count | Line range |
|---|---|---|
| File | 5 (export/restore/import/print/reset) | 107–136 |
| Edit | 2 (settings/journal) | 149–156 |
| Lists | 8 | 169–211 |
| Activities | 9 | 223–279 |
| Reports | 8 | 294–327 |
| Banking | 4 | 339–353 |
| AI Agent | ≥3 (incl. Agent API) | ~360–386 |
| Help | 0 items + 6 shortcuts (`HELP_SHORTCUTS`) | 389–393, 506–513 |
| **Quick actions** | **9** (POS, invoice, receive-payment, enter-bill, write-check, payroll, ocr, reconcile, journal) | 416–493 |

**Parity rule:** any batch altering the top bar must (a) leave every row above reachable with an identical handler, (b) pass acceptance #13, and (c) receive separate authorization before any removal/relocation.

---

*End of read-only audit. No implementation has been performed. Implementation requires separate explicit authorization after review of this proposal — and, per §11, rulings on decisions D1–D8.*
