# Numbering Gap-Closure Plan (auto-numbering, end to end)

Consolidates the numbering audit (invoices, receipts, PO/GRN, payments, quotes,
estimates, credit memos, jobs, contracts, exams, wallet, delivery, expense,
payroll, journal entries, SKU, fixed assets) and the new requirement:

> **Show the real auto-generated number in the UI (not the literal
> "Auto-generated" placeholder) everywhere, including SKU.**

Decision (confirmed): SKU becomes **auto-generated + preview** (server assigns
when blank, field prefilled with the real next value, still editable). Rollout:
**invoice + SKU now, behind one generic preview endpoint** other modals adopt later.

---

## Principles (the yardstick)

| # | Principle |
|---|---|
| P1 | Atomic, race-safe allocation (no two callers get the same number) |
| P2 | No reuse / controlled gaps (deleted rows never lower the sequence) |
| P3 | Single source of truth — server-authoritative; no client fabrication |
| P4 | Independent sequence per document type (invoice ≠ receipt ≠ PO) |
| P5 | Period scoping (year/fiscal) where meaningful |
| P6 | Tenant isolation (per-company sequences) |
| P7 | Configurable format (prefix/width per company & doc type) |
| P8 | Monotonic, sortable, human-readable |
| P9 | Auditable allocation (trace who/what/when; documented gap policy) |
| P10 | Performance (no `MAX()` table scans on hot paths) |

---

## Current state (summary)

Four competing mechanisms exist:

1. **Atomic counter** `next_printing_number()` (`db/migrations/0020…:33`) — gapless,
   race-safe, year-scoped. Used by **contract / exam_paper / wallet_txn only**.
2. **Locked MAX(id)+1000** `generateNextDocNumber` (`commercialHelpers.ts:441`) —
   race-safe via company `FOR UPDATE`, but table-scan, no year, `Date.now()` fallback.
   The de-facto workhorse (~15 doc types: INV/SR/PMT/PO/GR/BILL/BP/VC/APRUN/EST/CM/JOB/POS/bank refs).
3. **Locked COUNT(\*)+1** `generateEntryNumber` (`accountingEngine.ts:1249`) — can reuse after delete.
4. **Unlocked MAX(substring)+1** — delivery (`deliveryService.ts:117`), expense
   (`expenseService.ts:17`), payroll (`payrollService.ts:355`) — **race-prone, no retry.**

Plus: **SKU has no generator** (required free-text, `protectedRoutes.ts:80`); fixed
asset number caller-supplied; legacy client `length+1` fallbacks in
`AccountingContext.tsx`; assessment numbering `length+1` (G-26).

Overall rating ≈ **5.5/10 (C+)** — the right primitive exists but covers a minority of documents.

---

## WP-N1 — Generic read-only "next number" preview (foundation)

**Goal:** one server endpoint that returns the *next* number for a scope **without
consuming** it, so the UI can display it. Must exactly mirror the real allocator.

**Service (`commercialHelpers.ts`)**
- Add `previewNextDocNumber(tx, companyId, tableName, columnName, prefix)` — read-only
  mirror of `generateNextDocNumber` (same `MAX(id)+1+1000` math, no lock, no probe side effects).
- Add `SKU_PREFIX: Record<ItemType,string>` = `{ raw_material:'RAW', printed_product:'PRT',
  stationery:'STN', printing_service:'SRV' }`.
- Add `previewSkuCode(tx, companyId, itemType)` → `${prefix}-${LPAD(MAX(id)+1,4,'0')}` (read-only).

**Route (`protectedRoutes.ts`, mounted at `/api`, already auth+RBAC)**
- `GET /api/next-number?scope=invoice|sales_receipt|sku&itemType=<optional>`
  → `{ scope, number }`. Read-only via `db.withCompanyDb`.
  - `invoice` → `previewNextDocNumber(..., 'invoices','invoice_number','INV')`
  - `sales_receipt` → same with `'SR'`
  - `sku` → `previewSkuCode(...)`

**Client (`commercialApi.ts`)**
- `getNextNumber(scope, opts?)` → `requestJson('/api/next-number'+buildQuery(...))`.

**Acceptance**
- Preview never inserts/updates a counter or row (verified by counter `last_value` unchanged).
- Preview equals what the commit path would produce on an idle system.
- Unknown scope → 400.

**Tests:** `N-01` preview is non-consuming; `N-02` preview matches commit.

---

## WP-N2 — SKU auto-generation (server-authoritative)

**Service (`commercialHelpers.ts`)**
- `generateSkuCode(tx, companyId, itemType)`: lock company row `FOR UPDATE`, compute
  `MAX(id)+1` over `inventory_items`, format `${prefix}-${0001}`, 40-probe collision
  loop (case-insensitive), last-resort suffix. Mirrors `generateNextDocNumber` safety.

**Route (`protectedRoutes.ts` POST `/inventory`)**
- Make `sku` optional: `const sku = String(b.sku||'').trim();`
- Remove the `if (!sku || !name)` guard → require `name` only.
- Inside the tx, if `!sku` → `sku = await generateSkuCode(tx, companyId, itemType)`.
- Keep `23505 → 409` mapping; add `22001` (length) → 400.

**Acceptance**
- Blank SKU → server assigns `RAW-0001` / `PRT-0001` / etc., unique per company.
- Explicit SKU still honored; duplicate → 409.
- Concurrent creates → unique SKUs, zero unhandled 23505.

**Tests:** `N-03` blank SKU generates; `N-04` explicit duplicate 409; `N-05` concurrent unique.

---

## WP-N3 — Invoice / sales-receipt live preview (NewInvoiceModal)

**File:** `src/components/modals/NewInvoiceModal.tsx`
- Add `nextNumber` state; on modal open and whenever `isSalesReceipt` toggles, call
  `commercialApi.getNextNumber(isSalesReceipt ? 'sales_receipt' : 'invoice')` and
  `setInvoiceNumber(res.number)`.
- Field stays `disabled` (server still authoritative); remove reliance on the
  `"Auto-generated"` placeholder — show the fetched number; fall back to
  `"Auto-generated"` only if the preview call fails.
- Reset effect (`:255`) sets `invoiceNumber` from the preview instead of `''`.

**Acceptance**
- Opening the modal shows e.g. `INV-1001` (or `SR-1001`); toggling receipt updates the prefix.
- No counter consumed by opening/closing the modal.
- Save still succeeds and the created number matches the preview (idle system).

**Tests:** `N-06` invoice preview rendered; `N-07` receipt toggle switches prefix.

---

## WP-N4 — SKU live preview + optional field (NewItemModal)

**File:** `src/components/modals/NewItemModal.tsx`
- On open and on `type` change, fetch `getNextNumber('sku',{itemType:type})` and
  `setSku(prev => prev && prev !== lastPreview ? prev : res.number)` (don't clobber
  a user-typed value).
- Remove `required` from the SKU input; update placeholder to the live preview.
- Submit sends `sku` as-is (blank allowed → server generates).

**Acceptance**
- Opening shows a real `RAW-0001`-style SKU; changing category refreshes it.
- Clearing the field and saving still creates an item (server-assigned SKU).
- Typed SKU is preserved across category toggles.

**Tests:** `N-08` SKU preview rendered; `N-09` blank SKU save succeeds.

---

## WP-N5 — Migrate race-prone generators to the counter (P0 safety)

Extend `printing_number_counters.scope` CHECK (new migration) with
`delivery_note`, `expense_claim`, `payroll_run`; add `nextPrintingNumber` wrapper;
replace the unlocked `MAX(substring)+1` in `deliveryService.ts:117`,
`expenseService.ts:17`, `payrollService.ts:355`. Backfill counters from current max.

**Acceptance:** 20 concurrent creates per doc type → 20 unique numbers, zero 23505;
existing numbers unchanged.

**Tests:** `N-10` concurrent delivery/expense/payroll unique.

---

## WP-N6 — Unify on one allocator (P1/P4/P10)

- Reimplement `generateNextDocNumber` as a thin wrapper over `next_printing_number`
  (add scopes for each doc type), retiring the `+1000` offset and `Date.now()` fallback.
- Replace `generateEntryNumber` `COUNT(*)+1` with the counter (`JE/OB/REV/CLS` scopes).
- Update `previewNextDocNumber` to mirror the unified allocator.

**Acceptance:** all doc types draw from the counter; preview == commit for every scope;
no `MAX()`/`COUNT()` scans remain on number generation.

**Tests:** `N-11` preview==commit for all scopes; `N-12` JE no reuse after delete.

---

## WP-N7 — Period-scoped, split invoice/receipt sequences (P4/P5)

- Give invoices year-scoped numbers (`INV-YYYY-0001`) and **separate** invoice vs
  sales-receipt counters (today they share `MAX(id)` over `invoices`).
- Migrate `payments` to `PMT-YYYY-` similarly. Keep POS on its own `POS-` sequence.

**Acceptance:** INV and SR counters independent; year rollover resets; legacy numbers valid.

**Tests:** `N-13` INV/SR independent; `N-14` year rollover.

---

## WP-N8 — Remove client-side fabrication (P3)

- Delete/gate the `length+1` fallbacks in `AccountingContext.tsx`
  (INV `:1856`, EXM `:2202`, CTR `:2798`, JE `:3104`/`:4072`, PMT `:3742`,
  EST `:3815`, BILL `:3858`, BP `:3910`, PR `:4003`).
- Replace any UI that depended on them with the WP-N1 preview endpoint.

**Acceptance:** no client code path can emit a document number; grep clean.

---

## WP-N9 — Backfill, preflight, audit (P2/P9)

- Preflight/backfill report before enforcing `NOT VALID` unique triggers on legacy rows
  (pattern in `1786abcbf…` WP-D2).
- Add `number_allocations` audit (or rely on counter `updated_at`) and document the
  gap policy (reserve-at-commit ⇒ gaps on rollback are acceptable).

**Acceptance:** backfill idempotent; preflight lists any legacy collisions; audit row per allocation.

---

## Sequencing

1. **N1** (foundation) → **N2/N3/N4** (visible win: real numbers + SKU).
2. **N5** (P0 race fix) → **N6** (unify) → **N7** (period/split).
3. **N8** (remove fabrication) → **N9** (backfill/audit).

## Out of scope (this pass)
- Wiring PO/GRN/payment/quote/estimate/CM/job/contract/exam modals to the preview
  (endpoint is ready; adopt incrementally).
- Configurable per-company prefix/width settings UI (P7) — future.