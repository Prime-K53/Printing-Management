# PrintFlow Manager — Phase 2B Approved Commercial Decisions Register

**Approval Date:** 2026-12-26  
**Approved By:** Product / Business Owner (explicit approval of all six recommendations)  
**Scope:** Documentation & release governance only. Zero application code, migrations, entitlements, routes, services, tests, prices, or tax rules are modified here.  
**Canonical Package Matrix:** `docs/subscriptions/phase0-feature-package-matrix.md`

---

## 1. Approved Commercial Decisions

### Decision 1 — Basic Examinations (`printing.exams.basic`)
- **Silver:** Excluded.
- **Gold:** Excluded from base subscription; optional **paid add-on** *only after* SKU, billing, and activation workflows exist.
- **Diamond:** Included (with full `printing.exams`).
- **Operational Constraint:** Do **not** represent `printing.exams.basic` as an operational paid add-on until a `subscription_addons` catalogue entry, pricing, invoicing, and activation workflow exist (verified on real PostgreSQL 16 in PR #2: `subscription_addons` count = `0`).
- **Matrix Ref:** `F-E21–E23`.

### Decision 2 — Customer Advance Refunds (`customer_advances.enterprise`)
- **Gold:** No refund capability. Preserve existing Gold Customer Advance functionality (receipts, allocations, reversals, reallocations, contract funding, and `register` / `available` / `customer_balances` / `ageing` reports).
- **Diamond:** Full refunds and transfers, subject to permissions, maker-checker approval controls, and immutable audit trail.
- **Matrix Ref:** `F-B29`.

### Decision 3 — Accounting Period Close (`finance.period_close`)
- **Silver:** Year-end period lock only.
- **Gold:** Monthly soft close, hard close, and controlled reopening.
- **Diamond:** Advanced period-close approvals and checklists.
- **Invariant:** Universal GL integrity (double-entry balance, audit chain, core financial statements) must **never** be subscription-gated.
- **Entitlement Direction:** Introduce a dedicated `finance.period_close` entitlement in a future implementation PR (do not rely solely on `finance.budgets`).
- **Matrix Ref:** `F-F07`, `F-F08`.

### Decision 4 — Malawi Tax Terminology & Compliance Review (`tax.compliance`)
- Localize US-specific terminology — including `1099` references — for Malawi **before commercial launch**.
- **Compliance Constraint:** Do **not** claim Malawi tax compliance based on terminology changes alone. Actual tax calculations, forms, and filing outputs must be verified against applicable Malawi Revenue Authority (MRA) requirements.
- **Matrix Ref:** `F-G13–G14`.

### Decision 5 — Reseller Permits (`customers.reseller_permits`)
- **Entitlement:** Diamond only. Do not expose to Silver or Gold.
- **Launch Gate:** Complete the UI and operational workflow before marketing this capability.
- **Matrix Ref:** `F-B32`.

### Decision 6 — Historical Access After Cross-Tier Downgrade
- Preserve **scoped read-only access** to legitimate historical premium records created prior to downgrade.
- **Prohibit** premium create, edit, approve, reverse, and delete operations.
- Keep premium operational workflows, analytics, and reports gated.
- Apply existing data-retention, audit, and legal safeguards.
- **Matrix Ref:** Cross-cutting lifecycle policy.

---

## 2. Follow-Up Implementation Work (Separate PRs — Not Started Here)

| # | Work Item | Scope | Priority / Gate |
| --- | --- | --- | --- |
| 1 | `finance.period_close` entitlement & Silver year-end lock endpoint | Migration + `entitlements.ts` + accounting period routes + tests | Before Period Close launch |
| 2 | Historical read-only access after downgrade | Scoped read-only middleware/service policy for legacy premium records while blocking mutations & analytics | Before cross-tier downgrade GA |
| 3 | Examination basic add-on SKU, invoicing & activation | `subscription_addons` catalogue entry (pricing TBD by management), billing/activation path, UI purchase flow | Before marketing Gold exam add-on |
| 4 | Malawi tax terminology & compliance review | Rename US/1099 labels/endpoints cleanly + MRA compliance review | Before commercial launch |
| 5 | Reseller permits UI & operational completion | Complete frontend UI and operational workflow behind Diamond `customers.reseller_permits` | Before marketing reseller permits |

*(No prices, add-on charges, resource limits, or tax rules are invented or set in this document.)*

---

## 3. Contradictions Checked Against Current Code/Docs (Not Modified Here)

- `docs/subscriptions/phase0-feature-package-matrix.md` previously listed Gold Customer Advance refunds as `"manual refund"` (line 60) and Gold exams as `"Limited (basic exam orders — optional add-on)"` (line 108) — **reconciled in this PR**.
- `docs/subscriptions/phase0-feature-package-matrix.md` line 122 (`F-F07`) previously pointed to `/periods/*` without noting the dedicated `finance.period_close` entitlement — **updated in this PR**.
- Codebase note (for follow-up PR #1): on PR #2, period close/reopen currently remains gated on Gold `finance.budgets`, and `printing.exams.basic` has `0` rows in `subscription_addons`. Neither PR #2 nor any application code is modified by this docs-only PR.

---

## 4. Release Governance

- PR #2 (`fix/phase2b2-2-release-recovery` @ `68690d1`) remains **completely untouched**.
- This PR is **documentation-only** and targets `main` from `docs/phase2b-commercial-decisions`.
- Neither PR is merged here. **Phase 2B-3 is NOT started.**
