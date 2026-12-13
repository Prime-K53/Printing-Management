# AGENTS.md

Agent guidance for this repository.

## Commands

- `pnpm dev` — run the app (Vite + Express via `tsx server.ts`).
- `pnpm build` — production build (`vite build`).
- `pnpm lint` — typecheck (`tsc --noEmit`). Note: there are pre-existing
  errors under `src/pdf/*` unrelated to most changes.
- `pnpm test` — backend tests (`node scripts/run-tests.mjs`, `node:test`).
- `pnpm test:unit` — frontend unit/component tests (Vitest + React Testing
  Library, jsdom). Config in `vitest.config.ts`; setup in `src/test/setup.ts`.
- `pnpm test:unit:watch` — Vitest watch mode.
- `pnpm test:e2e` — Playwright E2E.

## Frontend testing conventions

- Component/service tests live next to the code as `*.test.ts(x)` and are run
  by Vitest (`src/**/*.test.{ts,tsx}`).
- Build fixtures with `src/test/fixtures/contracts.ts` (`makeContract`,
  `makeActiveContract`, `makeCustomer`, `makeAssessment`).
- Mock contexts (`AccountingContext`, `AuthContext`) with `vi.mock` rather than
  spinning up providers.
- Backend tests remain on `node:test` via `pnpm test`; do not move them to
  Vitest.

## Frontend design system

- Stylesheet entry is `src/index.css`; it only imports layers, in cascade order:
  `base.css` → `tokens.css` → `overrides.css` → `primitives.css` → `shell.css`
  → `modals.css` → `views.css`.
- `tokens.css` is the single source of truth for colour, elevation, radius and
  motion. Use tokens/utilities, never hardcoded hex (`bg-[#…]` is banned).
- Density is compact: 32px controls, 36px table rows, 32px table headers, 248px
  sidebar, 52px top bar, 28px status bar.
- Accent is Prime forest teal (`--color-brand-*` in `tokens.css`, sidebar gold
  indicator `#d99a3f`), restricted to primary actions, active navigation,
  links, selection and focus. Semantic colours only for real
  success/warning/error.
- Themes are light (default) and dark; dark is a derived token set, not an
  inversion. `classic`/`midnight` are coerced to `light`/`dark` on read.
- Company and financial-period context live only in the top-bar context
  cluster (`CompanySwitcher` + `FinancialYearSwitcher` in `AppHeader`); the
  mobile drawer mirrors them while open because it occludes the top bar. The
  status bar and desktop sidebar footer carry no company/period data.
- Do not add `!important`. `overrides.css` holds the remaining inline-utility
  normalisation rules; it is unlayered, so it outranks Tailwind utilities
  without `!important`.

## Printing contracts domain

- Data flow is backend-authoritative: `src/services/printingApi.ts` calls the
  server and local state updates only after confirmation. Money mutations send
  an `idempotency-key` header.
- Lifecycle actions are defined as `AdvancedActionDefinition`s and resolved via
  `src/actions/evaluateActions` + `AdvancedActionsMenu`.
- Contract status: `draft → active ↔ suspended → completed/exhausted`, plus
  terminal `cancelled` and `voided` (compensating reversal; returns retainer to
  the wallet).
- Migrations are numbered SQL under `db/migrations/` (latest applies on boot).