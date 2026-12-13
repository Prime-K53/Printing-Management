# Quotations Module — Rename + End-to-End Fix Plan

## Context (verified)
- Target view: `src/components/views/QuotesView.tsx` (nav id `quotes`, label "Quotes") — list + inline create form using `LineEditor` (manual description/qty/rate). `EstimatesView.tsx` is separate and stays untouched.
- API `src/services/quoteApi.ts`: `list/get/create/addVersion/setStatus/approve/convert`. Routes `src/server/routes/quoteRoutes.ts` (`/quotes`, perms `estimates:*`). DB table `quotes` — unchanged.
- Reuse `src/components/modals/NewInvoiceModal.tsx` (SearchDropdown inventory `itemCatalog` + services `serviceCatalog` + quick-print + AI + credit profile + `initialCustomerId`). It is context-bound (`isNewInvoiceOpen`); no `open`/`onClose`/`mode` props yet.

## Decisions
- Module name **Quotations**; DB `quotes`, API, permissions unchanged (display-only rename).
- One creation interface (`NewInvoiceModal`) with `mode: 'invoice'|'quote'`, `open`, `onClose`, `initialCustomerId`.
- Shared catalogs: inventory, services, **exam**, quick-print; custom lines retained.
- Quote submit → `quoteApi.create`; invoice submit → existing flow. No shared business logic.
- EstimatesView untouched.

## Safeguards
A. Modal isolation: quote open/close independent of global invoice modal; quote mode never triggers invoice creation; invoice behavior unchanged.
B. Separate submission pipelines (shared UI only).
C. Exam catalog: explicit mapping from `examPapers` → `{id,name,price,itemType}`; verify id/description/price/UoM/qty/totals/currency; exact money (no JS float authority).
D. Quote creation must NOT post accounting, reduce inventory, trigger production, change balances, or create an invoice.
E. Regression-test invoice modal (quick-print, AI draft, customer select, credit profile, submit).

## Tasks
1. `NewInvoiceModal.tsx`: add `open?`/`onClose?`/`mode?`; branch header, sections, submit; add shared `examCatalog` SearchDropdown.
2. `QuotesView.tsx`: rename to Quotations; replace inline form with isolated `<NewInvoiceModal mode="quote" open onClose initialCustomerId>`; keep table/detail/convert; add search + customer/status filters, version, total, number, open, convert, empty/loading/error/success.
3. Labels: `SidebarNavigator.tsx:198`, `AllDocumentsView.tsx:825`, breadcrumbs/toasts.
4. Tests: `QuotesView.test.tsx` (list, filters, open quote modal, isolation), `NewInvoiceModal` quote-mode submit + invoice-mode regression.
5. Validate: `pnpm lint`, `pnpm build`, `pnpm test:unit`, `pnpm test`.

## Change control
Preserve all dirty work; no reset/clean/stash/checkout/overwrite; no migrations/commits/pushes/deploys; no production DB.

## Out of scope
DB rename, new endpoints, approval/pricing changes, EstimatesView.

## Execution sequence (when authorized)
Read-only audit → document modal state ownership/submission contracts → modal reuse + isolated quote mode → shared exam catalog → replace inline form → rename labels → tests → full validation → report (repo state, files, tests, failures).