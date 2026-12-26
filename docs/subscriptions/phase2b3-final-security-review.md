# Phase 2B-3.1 Final Security Review

**Verdict:** **PASS WITH LIMITATIONS** — subscription hardening controls verified intact and all 5 PGlite subscription suites pass (`47/47`), but changes are not yet pushed to PR #4 and GitHub Actions PostgreSQL 16 workflows plus the full 168-file CI suite still need to run on the updated PR #4 commit before merge.

**Base / `main` commit:** `b2d8012f7a5a2a689cffe22f3c9ce68e94d407cf`  
**PR #4 HEAD (GitHub):** `67e1391a5cef22e24deb0d3d29b79de0b56e67ea`  
**Local remediation state:** Test-only & report updates verified locally (no production code, migration, or workflow files altered; not pushed from this container due to missing GitHub credentials / `.git`).

## Security Controls Confirmed Unchanged & Intact
- **Upgrade-proration idempotency & server pricing:** `POST /api/subscriptions/invoices` (`upgrade_proration`) continues to require `idempotency-key` (`400 IDEMPOTENCY_KEY_REQUIRED`), fingerprint normalized payload (`409 IDEMPOTENCY_KEY_REUSED`), replay identically (`200`), prevent duplicate open obligations (`409 UPGRADE_PRORATION_ALREADY_OPEN`), and reject downgrades (`409 DOWNGRADE_PRORATION_FORBIDDEN`). Verified end-to-end in `phase2b3-p0-hardening.test.ts` (including concurrent `Promise.all` requests leaving strictly one open obligation).
- **AI funding-source provenance:** `resolveAiFundingSource()` and `reserveAttempt()` derive `'byok'` vs `'prime_managed'` strictly from persisted `ai_config` encrypted credential rows (`api_key_encrypted` / `fallback_api_key_encrypted`). Forged runtime `fundingSource` values passed by callers are ignored in both directions.
- **Payment evidence access & auditability:** `GET /api/platform/payments/:submissionId/evidence` denies non-platform company users (`403`), streams SHA-256-verified raw binary bytes to Platform Super Admins (`200`), and records `PAYMENT_EVIDENCE_VIEWED` in `subscription_audit_events`.
- **PostgreSQL acceptance fail-closed guards:** Confirmed `phase2b2-migration-0172.pg.test.ts` and `phase2b1-payment-concurrency.pg.test.ts` skip when `TEST_POSTGRES_URL` is unset, and `REQUIRE_TEST_POSTGRES=1` exits `1` (`REQUIRED CHECK FAILED: TEST_POSTGRES_URL is not set`).

## Verification & Regression Summary
- **Subscription suites (all PASS):** `phase2b3-p0-hardening` (`6/6`), `subscription-phase1` (`13/13`), `phase2b1-payment-integrity` (`11/11`), `phase2b2-entitlement-enforcement` (`11/11`), `phase2b2-1-reconciliation` (`6/6`).
- **AI budget/reservation/OCR/provider suites (all PASS):** `ai-budget-accounting` (`11/11`), `ai-budget-r2` (`11/11`), `ai-budget-r4` (`5/5`), `ai-provider-isolation` (`3/3`), `ocr-eligibility-budget` (`18/18`), `ocr-transaction-budget` (`15/15`).
- **Typecheck & build:** `tsc --noEmit` (`0` errors) and `npm run build` (clean).
- **Baseline failure comparison vs exact `main` (`b2d8012`):** All `19` non-subscription failures reproduced with identical exit codes and error signatures on both PR #4 and `main` under identical Node `v22.24.0`, `node_modules`, env, and runner. **Zero new regressions identified.**

## Outstanding Limitations Before Merge
1. Container lacks `psql`/`postgres`/`docker`/`TEST_POSTGRES_URL` — PostgreSQL 16 migration and concurrency workflows could not be re-run locally.
2. Container lacks GitHub push credentials and `/app/applet/.git` — push the two test fixes and two updated reports to `fix/phase2b3-p0-hardening`, then re-run full CI and PostgreSQL 16 workflows on GitHub Actions.
3. PR #4 remains open, unmerged, and undeployed.
