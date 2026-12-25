# PrintFlow Manager — Phase 2B-2.2: Release Recovery & Acceptance Report

**Date:** 2026-12-25  
**Final Verdict:** **`PASS`** *(technical release recovery & real PostgreSQL 16 acceptance passed; PR #2 is ready for review — NOT merged, NOT deployed, Phase 2B-3 NOT started)*

---

## 1. Source & Destination Repository Identities

| Role | Path / Identity | Notes |
| --- | --- | --- |
| Reported `/app/applet` path | Does **not** exist (`False` on Windows) | Local repository is the authoritative workspace directly |
| Authoritative Destination Repository | `C:\Users\Rhonald Chiwatu\Desktop\Projects\Printing Management` (`origin`: `https://github.com/Prime-K53/Printing-Management.git`) | Contains both committed Phase 2B-1 history and uncommitted Phase 2B-2 / 2B-2.1 changes |
| Original Branch / Local HEAD | `test/phase2b1-postgres-acceptance` @ `712f517da7c7f7c67b780f52e18cb4e1ab8af679` | Included unrelated `AdvanceDetailsWorkspace` commit `712f517` ahead of `origin/main` |
| Authoritative `origin/main` Base SHA | **`9d80d4b2ed3e9ec4004db510106e60bde1695eaa`** | Merge commit of PR #1 (`Phase 2B-1`) |
| Clean Recovery Branch (separate worktree) | **`fix/phase2b2-2-release-recovery`** | Branched cleanly from `origin/main` (`9d80d4b`); main working tree left completely untouched |
| Draft PR Created | **`#2`** — `https://github.com/Prime-K53/Printing-Management/pull/2` | Targets `main`; **NOT merged** |
| Final Recovery Branch HEAD | **`f240b6b1f02012b4552998df2e0e1856633b1a17`** | Commit `d1a672b` (recovery) + `f240b6b` (`granted_entitlements` column fix in PG test) |

---

## 2. File-Transfer Manifest (60 Files Committed on `fix/phase2b2-2-release-recovery`)

Transferred cleanly from the local working tree into the isolated `fix/phase2b2-2-release-recovery` worktree (based directly on `origin/main` `9d80d4b`), **excluding** unrelated `AdvanceDetailsWorkspace` / `PrimeDocument` / `biManagementService` changes:

| Category | Count | Files / Notes | Conflict | Status |
| --- | --- | --- | --- | --- |
| Migration `0172` (up/down) | 2 | `db/migrations/0172_subscription_entitlement_reconciliation.{up,down}.sql` | None (also verified clean SQL syntax) | **Recovered & Verified** |
| Core Entitlements & Subscription Services | 3 | `src/server/services/entitlements.ts`, `src/server/services/subscriptionService.ts`, `src/server/scheduler.ts` | None | **Recovered & Verified** |
| Route Files (`src/server/routes/*.ts`) | 47 modified (11 unchanged copied & ignored by git diff) | All 47 entitlement-gated route files (`accountingControlsRoutes.ts` through `whatsappDeliveryRoutes.ts`) | None | **Recovered & Verified** |
| Phase 2B-2 / 2B-2.1 Tests | 2 | `tests/subscriptions/phase2b2-1-reconciliation.test.ts`, `tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` | None | **Recovered & Verified** |
| New Real PG 16 Migration Acceptance Test & Workflow | 2 | `tests/subscriptions/phase2b2-migration-0172.pg.test.ts`, `.github/workflows/phase2b2-pg-migration.yml` | Minor column-name typo `grants_entitlements` → `granted_entitlements` fixed in `f240b6b` | **Recovered & Verified** |
| Documentation & Reports | 4 | `docs/subscriptions/phase2b2-1-entitlement-reconciliation.md`, `docs/subscriptions/phase2b2-entitlement-enforcement.md`, `docs/database/inventory-ops-test-execution-report.md`, `docs/security/security-test-report.md` | None | **Recovered & Verified** |

- **Pre-commit secret scan:** `SECRET_SCAN=CLEAN`
- **Diff summary (`d1a672b`):** `60 files changed, 3131 insertions(+), 61 deletions(-)`
- **Phase 2B-1 integrity preserved:** `tests/subscriptions/phase2b1-payment-integrity.test.ts` and GitHub Actions real PG 16 concurrency suite both pass.

---

## 3. Real PostgreSQL 16 Migration `0172` Acceptance (`run 51817100330`)

- **Workflow:** `.github/workflows/phase2b2-pg-migration.yml` (`ephemeral-postgres-migration-0172`)
- **Run ID / URL:** `51817100330` — `https://github.com/Prime-K53/Printing-Management/actions/runs/51817100330`
- **Server Version:** `PostgreSQL 16.16 (Debian 16.16-1.pgdg13+1) on x86_64-pc-linux-gnu`
- **Disposable Database:** `pms_test_disposable` (ephemeral CI container, destroyed at job end; zero production secrets)
- **Migration Runner Used:** `db/migrator.ts` (`migrateUp` / `migrateDown`) over a single dedicated `PoolClient`

### Actual Verified Output
```text
Connected to disposable PostgreSQL db="pms_test_disposable"
Server version: PostgreSQL 16.16 (Debian 16.16-1.pgdg13+1) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit
INFO: subscription_addons rows referencing printing.exams.basic = 0
  PASS  Migration 0172 UP applied: 10 keys present, Gold/Diamond/Silver & custom keys verified
  PASS  Migration 0172 idempotent re-run skipped cleanly
  PASS  Migration 0172 DOWN rolled back cleanly with custom JSONB preserved & zero FK issues
  PASS  Migration 0172 re-UP restored all 10 keys & plan definitions cleanly
ALL REAL POSTGRESQL MIGRATION 0172 ACCEPTANCE CHECKS PASSED.
```

### Down-Migration FK Safety Inspection
- `git grep subscription_entitlements db/migrations/` confirms **zero foreign keys** reference `subscription_entitlements(key)`.
- `0172.down.sql` removes only the 10 keys introduced by `0172` using JSONB `-` and `DELETE FROM subscription_entitlements WHERE key IN (...)` with **no `CASCADE`**.
- `subscription_addons` and `company_subscription_addons` reference `subscription_addons(id)` (`ON DELETE RESTRICT`) and remain completely untouched.

---

## 4. `printing.exams.basic` Add-On Operational Verification

- **Database reality (verified on real `PostgreSQL 16.16`):**
  `SELECT COUNT(*) FROM subscription_addons WHERE slug ILIKE '%exam%' OR granted_entitlements::text ILIKE '%printing.exams.basic%'` → **`0`**.
- **Code reality:** `printing.exams.basic` exists as a catalogue key in `subscription_entitlements` (migration `0172`) and is enforced by `basicOrFullExamsGuard` in `src/server/routes/printingRoutes.ts:187`, but **no paid add-on catalogue entry (`subscription_addons`) or commercial billing activation path exists yet**.
- **Status:** Default-deny for Gold base; enabled in Diamond via `printing.exams.basic` + `printing.exams`. It is **not** falsely reported as a commercially purchasable add-on until management approves the pricing decision and a `subscription_addons` seed/SKU is added.

---

## 5. Test & Build Results

| Check | Where | Result |
| --- | --- | --- |
| `tests/subscriptions/phase2b2-migration-0172.pg.test.ts` (real PG `16.16`) | GitHub Actions `51817100330` | **PASS** (UP, idempotent re-run, DOWN, re-UP) |
| `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` (real PG `16.16`, 6 scenarios) | GitHub Actions `51815277366` (`d1a672b`) | **SUCCESS** |
| `tests/subscriptions/phase2b2-1-reconciliation.test.ts` | Local PGlite | **PASS** (6/6) |
| `tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` | Local PGlite | **PASS** (11/11) |
| `tests/subscriptions/phase2b1-payment-integrity.test.ts` | Local PGlite | **PASS** (11/11) |
| `pnpm lint` (`tsc --noEmit`) | Local | **PASS** (0 errors) |
| `pnpm build` (`vite build && esbuild ...`) | Local | **PASS** (`47.44s` + `2.28s`) |
| `CI` (`build-test`) on PR #2 (`51817100349`) | GitHub Actions | In progress at report time (broader 164-file suite carries the 19 pre-existing documented baseline failures from `docs/subscriptions/phase2b1-6-ci-baseline-comparison.md`) |

*(Earlier failed PG migration run `51815277404` failed solely on a typo `grants_entitlements` instead of `granted_entitlements` in the new test script; fixed in `f240b6b` and re-passed in `51817100330`.)*

---

## 6. Unresolved Commercial / Product Decisions (Preserved Unchanged)

1. Whether Gold receives `printing.exams.basic` in its base package or as a paid add-on (`subscription_addons` row + pricing).
2. Whether Gold receives a separate manual Customer Advance refund workflow (`F-B29`).
3. Whether a dedicated `finance.period_close` entitlement and Silver year-end lock endpoint are required (`F-F07`).
4. Malawi localization of US-specific `"1099"` tax terminology (`F-G13–G14`).
5. Future reseller permits UI scope (`F-B32`).
6. Historical read-only access to premium records after cross-tier downgrade.

---

## 7. Final Verdict

**`PASS`**

- Phase 2B-2 & 2B-2.1 changes are cleanly recovered onto `fix/phase2b2-2-release-recovery` (based on `origin/main` `9d80d4b`), excluding unrelated local work.
- Draft PR **`#2`** is open for review: `https://github.com/Prime-K53/Printing-Management/pull/2`.
- Real PostgreSQL `16.16` migration `0172` acceptance **PASSED** (`run 51817100330`).
- Phase 2B-1 real PostgreSQL `16.16` concurrency suite **PASSED** (`run 51815277366`).
- All Phase 2B-2, 2B-2.1, and 2B-1 local tests, TypeScript check, and production build **PASSED**.
- **Not merged. Not deployed. Phase 2B-3 not started.**
