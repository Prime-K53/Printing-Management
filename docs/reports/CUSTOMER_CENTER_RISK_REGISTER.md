# Customer Center — Risk Register

Read-only. Likelihood (L) / Impact (I): 1–5. Score = L×I. Severity: ≥15 Critical, 8–14 High, 4–7 Medium, ≤3 Low.

| ID | Risk | Evidence | L | I | Score | Sev | Mitigation |
|---|---|---|---|---|---|---|---|
| R-01 | **Customer merge mis-links financial records** (wrong invoices/payments reassigned) corrupting AR | G-01; no merge today `salesService.ts:229-248` | 3 | 5 | 15 | **Critical** | Maker-checker `customer_merge` approval + full `audit_log` + reversible; test reassign atomicity |
| R-02 | **Rounding mode wrong (HALF_EVEN default)** → financial totals off by cents | `src/shared/decimal.ts:57,77,90` | 4 | 4 | 16 | **Critical** | Pass `'HALF_UP'` at all display boundaries; test |
| R-03 | **Audit hash-chain fork** under concurrency weakens tamper-evidence | `src/server/audit.ts:32-61` | 3 | 5 | 15 | **Critical** | Per-company advisory lock / `SELECT … FOR UPDATE` on tail |
| R-04 | **Client-side AR roll-up** diverges from GL control | `CustomersView.tsx:169` | 3 | 3 | 9 | High | Server AR total endpoint; render server value |
| R-05 | **`customers.balance` drifts from GL** (missed recompute path) | `commercialHelpers.ts:669-682` | 3 | 4 | 12 | High | Reconciliation endpoint + assert; cover all mutation paths |
| R-06 | **Cross-ledger drift** (wallet vs contract prepaid) | G-14 | 3 | 4 | 12 | High | Show both + reconciliation status; no new ledger |
| R-07 | **Confidential cost leak** in Customer Center | `printingRoutes.ts:1325-1328` | 3 | 4 | 12 | High | Enforce `exams:view_confidential`; redaction test |
| R-08 | **Exam split-brain** (per-class vs group) | G-25 | 3 | 4 | 12 | High | Key off `exam_batch_group_id` |
| R-09 | **Credit limit not enforced** → overexposure | G-15 | 3 | 4 | 12 | High | Signed decision + enforcement + test |
| R-10 | **N+1 / slow 360** as data grows | G-10 | 4 | 3 | 12 | High | Server-side fan-out, pagination, indexes, caching |
| R-11 | **No customer portal** → manual statement delivery | G-42 | 4 | 3 | 12 | High | Stage 8 portal with ownership tokens |
| R-12 | **No offline sync** for low-connectivity sites | G-41 | 3 | 3 | 9 | High | Design conflict resolution + idempotency (if in scope) |
| R-13 | **Type drift** hides master fields from UI | G-07 | 4 | 2 | 8 | High | Extend `ApiCustomer` |
| R-14 | **Referral misconfiguration** (5% is data) | `smartOpsService.ts:1113-1139` | 2 | 4 | 8 | High | Show config snapshot; approval; no auto-award |
| R-15 | **Near-duplicate customers** pass exact-match | G-02 | 4 | 2 | 8 | High | Normalized/fuzzy candidates + review queue |
| R-16 | **Token/`!important` drift** degrades UI consistency | G-34 | 4 | 2 | 8 | High | Enforce tokens; remove `!important`/arbitrary |
| R-17 | **A11y gaps** block keyboard/AT users | G-35 | 3 | 2 | 6 | Medium | Labels, roles, `scope`, `aria-label` |
| R-18 | **CSRF single-process store** breaks multi-instance | G-43 | 2 | 3 | 6 | Medium | Redis-backed store |
| R-19 | **Taxonomy migration** backfill error | G-06 | 2 | 3 | 6 | Medium | Tested backfill; default mapping |
| R-20 | **Legacy exam cost** unreliable for profit display | G-24 | 3 | 2 | 6 | Medium | Flag `legacy_unverified`; exclude from KPIs |
| R-21 | **Negative wallet** after reward reversal | G-26 | 2 | 3 | 6 | Medium | Display recovery state |
| R-22 | **`customerRoutes` missing cross-company guard** | G-44 | 1 | 3 | 3 | Low | Add `rejectCrossCompanyParams` |
| R-23 | **Dev secrets/Helmet/CORS** relaxed | G-45 | 1 | 3 | 3 | Low | Prod hardening checklist |
| R-24 | **Contact hard-delete** loses history | G-08 | 2 | 1 | 2 | Low | Soft-delete contacts |

## Release-blocking (must be Critical→closed before 99.8)

R-01, R-02, R-03. High risks R-04…R-14 require documented mitigation or signed acceptance before their stage closes.

## Notes

- No risk in this register was created by the audit; all are pre-existing conditions observed in code.
- Residual risk after mitigation must be re-scored at each stage gate.