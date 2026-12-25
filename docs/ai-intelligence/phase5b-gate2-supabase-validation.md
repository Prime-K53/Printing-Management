# Prime ERP — Phase 5B Gate 2 Supabase Testing Validation Report

**Date:** 2026-12-25  
**Final Verdict:** **`BLOCKED`**  
**Stop Condition Triggered:** Section 1 (*"If the environment points to production or project identity cannot be established, STOP."*)

---

## Executive Summary

No Supabase testing credentials, connection URLs, project reference, or linked CLI session are configured in this runtime environment. Because the Supabase testing project identity and direct PostgreSQL connection cannot be verified, validation **stopped at Step 1** without making any database changes, without touching production, and without simulating Supabase or two-instance concurrency against embedded PGlite.

No application code defects were modified during this run, and Phase 6 was not started.

---

## 1. Confirmed Supabase Testing Project Identity & Environment Inspection

| Item | Result | Evidence (No Secret Values Printed) |
|---|---|---|
| Supabase testing project ref / identity | **BLOCKED** | Not configured. `supabase/config.jsonc` contains only local CLI default `"project_id": "printflow-manager"` (`major_version: 17`, local ports `54321`/`54322`); no `supabase/.temp/` link directory exists; no `~/.supabase` CLI auth directory exists. |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_JWKS_URL` | **BLOCKED** | All reported `missing` by `npm run supabase:check`. |
| `DATABASE_URL`, `DIRECT_URL`, `MIGRATION_DATABASE_URL`, `SUPABASE_DB_URL` | **BLOCKED** | None present in runtime environment (`env`) or dotenv files. Only `.env.example` exists on disk (lists `GEMINI_API_KEY`, `APP_URL`). |
| `SUPABASE_STORAGE_BUCKET`, `SUPABASE_PUBLIC_CATALOG_BUCKET` | **BLOCKED** | Both reported `missing` by `npm run supabase:check`. |
| `AUTH_SESSION_SECRET`, `TOTP_ENC_KEY`, `BACKUP_ENCRYPTION_KEY`, `BACKUP_REMOTE_DIR` | **BLOCKED** | Not set in runtime environment. `.data/backups/.backup-state.json` reports `"lastOffsiteStatus": "unconfigured"`. |
| `GEMINI_API_KEY` | **PASS** | Configured (reported `true` by `scripts/verify-staging.ts`). |
| `OPENAI_API_KEY`, `SMTP_*`, `TWILIO_*` | **BLOCKED** | Not set (not required for device-assisted messaging or core PostgreSQL testing). |
| Local PostgreSQL / Docker CLI tooling | **BLOCKED** | `psql`, `pg_dump`, `pg_restore`, `postgres`, `initdb`, `docker`, and global `supabase` are `MISSING`. Only local npm devDependency `node_modules/.bin/supabase` is present (unauthenticated). |

**Verification commands executed (read-only, zero secrets printed):**
- `env` key-name scan (values stripped)
- `.env*` key-name check (only `.env.example` exists)
- `supabase/` and `$HOME` config directory listing (no `.temp/` link, no `~/.supabase`)
- `npm run supabase:check` → all Supabase items `missing`, `poolMode: unknown`, `167 migrations` waiting in `db/migrations/`
- `npx --yes tsx scripts/verify-staging.ts` → `PostgreSQL DATABASE_URL: BLOCKED`, `Gemini primary AI key: PASS`, `SMTP`/`Twilio`/`OpenAI`: `BLOCKED`

---

## 2. Actual PostgreSQL Version

| Check | Status | Detail |
|---|---|---|
| Remote Supabase PostgreSQL version (`SELECT version()`) | **BLOCKED** | Cannot connect — no `DIRECT_URL` / `DATABASE_URL` configured. (`supabase/config.jsonc` lists local config `"major_version": 17`, which is **not** evidence of the remote testing project's actual version.) |

---

## 3. Existing Test Data Protection & Recovery Point

| Check | Status | Detail |
|---|---|---|
| Inspect existing remote schema & `schema_migrations` version | **BLOCKED** | Cannot connect to Supabase testing database. No tables, schemas, or rows were touched. |
| Establish verified Supabase recovery point / backup before migrating | **BLOCKED** | No Supabase API credentials, DB URL, or `pg_dump` binary available. |
| Record existing remote table counts & financial integrity baseline | **BLOCKED** | Cannot connect to Supabase testing database. |
| Local `.data/pms-pg` & backup archive integrity | **NOT TESTED** | Left unmodified (not substituted for the authorized Supabase testing database). Existing local archive on disk: `.data/backups/pms-backup-2026-12-25T10-36-56-652Z.tar` (`14,135,946` bytes; off-site replication `unconfigured`). |

---

## 4. PostgreSQL Migration Validation (`scripts/migrate-postgres.ts`)

| Check | Status | Detail |
|---|---|---|
| Migration ordering & count on disk (`0001`–`0169`) | **PASS** | `167` paired migrations verified present on disk (`0001_core_identity_and_companies.up.sql` through `0169_device_assisted_communications.up.sql`). |
| Live `scripts/migrate-postgres.ts` execution through `0169` on Supabase | **BLOCKED** | Stopped at Step 1 — no direct/session `:5432` URL or verified testing project identity. |
| Live advisory-lock acquisition/release (`pg_advisory_lock` / `pg_advisory_unlock`) | **BLOCKED** | Requires real PostgreSQL `:5432` connection. (Mocked-client unit tests previously passed `14/14` in `tests/db/postgres-guards.test.ts`.) |
| Live connection cleanup after migration failure | **BLOCKED** | Requires real PostgreSQL `:5432` connection. (Unit-tested only.) |
| Refusal of transaction-mode pooler (`:6543`) against real URL | **NOT TESTED** | Not tested against a live Supabase `:6543` URL. (Unit-tested against synthetic URLs in `tests/db/postgres-guards.test.ts`.) |
| Idempotent re-run on Supabase | **BLOCKED** | Requires live Supabase database. |
| Rollback and reapplication on Supabase | **BLOCKED** | Requires live Supabase database and verified pre-migration recovery point. |

---

## 5. PostgreSQL Security and RLS Evidence

| Check | Status | Detail |
|---|---|---|
| Inspect runtime role attributes (`rolsuper`, `rolbypassrls`) on Supabase | **BLOCKED** | Requires live Supabase connection. |
| Verify runtime role can assume `pms_app_role` | **BLOCKED** | Requires live Supabase connection. |
| Verify cross-company RLS isolation & unauthorized read/write rejection | **BLOCKED** | Requires live Supabase connection with `pms_runtime` role. |
| Verify production fail-closed startup when role assumption fails | **BLOCKED** | Requires live Supabase connection. (Mocked-client unit tests passed previously in `tests/db/postgres-guards.test.ts`.) |

---

## 6. Two Independent Backend Instances & Concurrency

| Check | Status | Detail |
|---|---|---|
| Start two separate backend processes on distinct ports sharing Supabase DB | **BLOCKED** | No Supabase testing `DATABASE_URL` configured. Per instructions, single-process simulation was **not** performed. |
| Concurrent maker-checker approvals & execution | **BLOCKED** | Requires two live instances sharing Supabase PostgreSQL. |
| Concurrent financial journal posting & reversal | **BLOCKED** | Requires two live instances sharing Supabase PostgreSQL. |
| Concurrent customer & supplier payments | **BLOCKED** | Requires two live instances sharing Supabase PostgreSQL. |
| Concurrent device-assisted send confirmation attribution | **BLOCKED** | Requires two live instances sharing Supabase PostgreSQL. |
| Concurrent idempotency & duplicate HTTP requests | **BLOCKED** | Requires two live instances sharing Supabase PostgreSQL. |
| Concurrent scheduler & automation leases | **BLOCKED** | Requires two live instances sharing Supabase PostgreSQL. |
| Concurrent startup & migration advisory lock contention | **BLOCKED** | Requires two live processes targeting the same direct `:5432` Supabase DB. |

---

## 7. Financial Integrity Validation (Real Supabase)

| Check | Status | Detail |
|---|---|---|
| Trial balance & debit/credit equality on Supabase | **BLOCKED** | Requires live Supabase connection. |
| Customer & supplier subledgers | **BLOCKED** | Requires live Supabase connection. |
| Payment posting & reversals | **BLOCKED** | Requires live Supabase connection. |
| Inventory valuation | **BLOCKED** | Requires live Supabase connection. |
| Audit-chain integrity | **BLOCKED** | Requires live Supabase connection. |
| Closed-period protections | **BLOCKED** | Requires live Supabase connection. |

*(Prior Gate 2 runs on isolated embedded PGlite passed these suites, but they do **not** count as Supabase PostgreSQL verification.)*

---

## 8. Backup and Restoration Evidence

| Check | Status | Detail |
|---|---|---|
| Inspect Supabase project backup/PITR capabilities | **BLOCKED** | No Supabase project access token, URL, or API credentials configured. |
| Independent restoration into disposable test DB/project | **BLOCKED** | No authorized restoration target or `pg_dump`/`pg_restore` tooling available. |
| Encrypted off-site backup replication (`BACKUP_REMOTE_DIR` + `BACKUP_ENCRYPTION_KEY`) | **BLOCKED** | Unconfigured (`lastOffsiteStatus: "unconfigured"`). |
| Post-restore schema, balances, referential integrity, audit chain & app connectivity | **BLOCKED** | Cannot execute without a restored Supabase/PostgreSQL target. |

---

## 9. Defects and Fixes

No new code defects were discovered or modified during this run because live Supabase execution stopped at Step 1. Prior Gate 2 remediation artifacts remain in place unchanged:
- `src/server/dbPostgres.ts` (G2-1 advisory lock & G2-2 RLS fail-closed checks)
- `scripts/migrate-postgres.ts` (pre-deployment direct-connection migration runner)
- `scripts/supabase-migrate.ts` (advisory-locked migration call)
- `tests/db/postgres-guards.test.ts` (14 mocked-client unit tests)

---

## 10. Required Inputs to Unblock Genuine Supabase Testing Execution

To proceed with Sections 1–7 against the authorized **testing** project (never production), configure the following in the environment/secrets manager (never commit values or paste them into chat):

1. `SUPABASE_URL` — Testing project URL (so project ref identity can be confirmed).
2. `DIRECT_URL` (or `MIGRATION_DATABASE_URL`) — Direct/session PostgreSQL connection on port `:5432` using the migration role.
3. `DATABASE_URL` — Runtime PostgreSQL connection using the non-superuser, `NOBYPASSRLS` runtime role (`pms_runtime`, member of `pms_app_role`).
4. `DATABASE_SSL=require` and `DATABASE_SSL_REJECT_UNAUTHORIZED=true`.
5. `AUTH_SESSION_SECRET` (CSPRNG, >=32 chars) and `TOTP_ENC_KEY` (independent CSPRNG, >=32 chars) for two-instance `NODE_ENV=production` startup.
6. Confirm explicitly which Supabase **project ref** is the authorized testing project (to verify against `SUPABASE_URL` and DB host before any write).
7. Optional (for backup/restore tests): an isolated disposable restore target DB URL and staging-only `BACKUP_REMOTE_DIR` + `BACKUP_ENCRYPTION_KEY`.
8. Optional (if testing Supabase Storage/Auth integration): `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_STORAGE_BUCKET`, `SUPABASE_PUBLIC_CATALOG_BUCKET`.

---

## Final Verdict

**`BLOCKED`** — No Supabase testing credentials or project identity exist in this runtime environment. Validation stopped safely at Step 1 with zero database changes. Production readiness is **not** claimed.
