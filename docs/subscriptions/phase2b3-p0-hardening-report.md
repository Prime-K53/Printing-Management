# Phase 2B-3.1 P0 Hardening Report

**PR:** #4 (Draft)  
**Commit under acceptance:** `04c02a95a51ec1bd1a1dda0866f9c8b5387207ec`

## Implemented remediation

- Platform-plan annual-price exceptions require a trimmed reason and record the actor, platform authorization scope, plan identifier, prior and new prices, override decision, reason, and event timestamp in the append-only subscription audit chain.
- Payment evidence uses the established `fileVault` and `stored_files` architecture. Actual bytes are validated, hashed, quota-checked, stored before metadata commit, cleaned up on metadata failure, and retrieved only through the Platform Super Administrator route with digest verification.
- Upgrade-proration invoice creation is server-priced from locked subscription/plan state. It requires an idempotency key, fingerprints normalized request data, rejects mismatched reuse and downgrades, and allows only one open upgrade obligation.
- `reserveAttempt()` now derives Prime-managed/BYOK funding solely from encrypted server credential provenance. The test-only token-estimate override remains; no funding-source override is callable.

## Isolated PostgreSQL 16 acceptance

The GitHub Actions service uses an ephemeral `postgres:16` container and sets `TEST_POSTGRES_URL`, `TEST_POSTGRES_DISPOSABLE_CONFIRMED=true`, `TEST_POSTGRES_EXPECTED_DB=pms_test_disposable`, and `REQUIRE_TEST_POSTGRES=1` only in the job. The harness verifies database identity and distinct backend PIDs before migrations or writes. No Supabase database or secret was used.

- [Phase 2B-2 migration acceptance run 51915097163](https://github.com/Prime-K53/Printing-Management/actions/runs/51915097163): passed migration 0172 and 0173 UP, idempotent re-run, DOWN, and re-UP on PostgreSQL 16.16.
- [Phase 2B-1 concurrency run 51915097173](https://github.com/Prime-K53/Printing-Management/actions/runs/51915097173): passed seven genuine multi-connection scenarios, including six existing payment-integrity scenarios plus concurrent upgrade-proration idempotency, payload mismatch, open-obligation, and downgrade rejection.

## Current limitation

The full CI test run for this exact commit remains in progress at the time of this report update. PR #4 remains Draft; it has not been merged or deployed.
