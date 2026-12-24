# Phase 3 — Supabase PostgreSQL & Storage Migration, Cutover & Rollback Runbook

## 1. Current Verified State & Environment
- **Workspace:** `/app/applet` (Node `v22.24.0`, npm `10.9.9`; no `.git` metadata in workspace).
- **Live database:** Embedded, disk-backed PGlite (`.data/pms-pg`). **Not** switched to Supabase.
- **Schema inventory (`db/migrations/`):**
  - 159 paired `.up.sql` / `.down.sql` migrations (`0001_core_identity_and_companies` → `0161_phase2_growth_portal_crm`).
  - 312 `CREATE TABLE`, 420 `CREATE [UNIQUE] INDEX`, 126 `CREATE TRIGGER`, 42 `CREATE [OR REPLACE] FUNCTION`, 0 views/materialized views, 286 RLS `CREATE POLICY`, 9 `SECURITY DEFINER` references, 1 extension (`pgcrypto`).
  - 1 dynamic DDL statement in `src/server/db.ts:778` (`ALTER TABLE priv_capabilities OWNER TO pms_definer_role` during role repair).
- **External access required (not configured in this environment):**
  - Dedicated Supabase development project (`DATABASE_URL` / `SUPABASE_DB_URL`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_STORAGE_BUCKET`, optional `SUPABASE_PUBLIC_CATALOG_BUCKET`).

## 2. Authentication Decision (Option A — Preserved)
- **Decision:** Keep existing **application-managed authentication** (`users`, `auth_sessions`, salted `scrypt`, HMAC-SHA256 cookies, DB-backed lockouts, TOTP MFA, invitations, and isolated `customer_portal_users` / `customer_portal_sessions`) as the single authoritative auth system.
- **Rationale:** Zero forced password resets, intact MFA secrets, zero split-brain auth authority, and complete isolation between ERP users and customer portal accounts. `src/server/supabaseAuth.ts` remains available as an optional JWKS bridge (`POST /api/auth/supabase-session` mapped to `users.supabase_uid`).

## 3. Compatibility Risk Register
| Risk | Location | Severity | Mitigation |
| --- | --- | --- | --- |
| Stale fallback column-level `UPDATE` grant on `customers` | `src/server/dbPostgres.ts` | High | **Fixed:** synced with migration `0145` (restored 8 missing columns while keeping financial/protected columns restricted). |
| Running DDL migrations through PgBouncer transaction pooler (`:6543`) | `config.ts`, `dbPostgres.ts`, `supabase-migrate.ts` | High | **Fixed:** `detectSupabasePoolMode()` warns on `:6543`; use direct/session port `:5432` for migrations or set `SKIP_DB_MIGRATIONS=1` in runtime pods. |
| Mixing confidential ERP attachments with public catalogue images | `config.ts`, `supabaseCheck.ts`, `check-supabase.ts` | High | **Fixed:** added `SUPABASE_PUBLIC_CATALOG_BUCKET` validation requiring distinct names from private `SUPABASE_STORAGE_BUCKET`. |
| Unverified attachment migration or deleted source files | `fileVault.ts` | High | **Fixed:** `migrateLocalFilesToSupabase()` checks source size & SHA-256, uploads, re-downloads & verifies SHA-256, preserves local files, and only flips `storage_kind = 'supabase'` after verification. |
| Sequence collisions after ID-preserving data import | `supabaseMigrationService.ts` | High | **Fixed:** `syncPublicSequences()` advances every identity/serial sequence to `MAX(col)` inside the import transaction. |
| Cyclic foreign-key constraints across tables | `supabaseMigrationService.ts` | Medium | Detected explicitly via `computeTableMigrationOrder()`; uses transaction-local `session_replication_role = 'replica'` only when permitted and restores `'origin'` before commit. |
| Live Supabase PostgreSQL & Storage integration testing | Remote project | Open (Blocked on external credentials) | Must run `npm run supabase:check`, `npm run supabase:migrate -- --dry-run`, migration rehearsal, and regression suites against an isolated Supabase **development** project before any production cutover. |
| Backup capture on PostgreSQL vs PGlite | `backupService.ts` | Medium | PGlite `dumpDataDir()` is unavailable on Postgres; pair Supabase automated backups/PITR with tenant JSON exports + Storage object backups + restore drills. |

## 4. Storage Architecture
- **Private bucket (`SUPABASE_STORAGE_BUCKET`, `public = false`):** invoices, quotations, receipts, supplier documents, production documents, internal records, customer agreements, and attachments. Access via server-side RBAC/ownership checks and expiring signed URLs (`createSignedCompanyFileUrl`, TTL capped 30–3600s).
- **Public bucket (`SUPABASE_PUBLIC_CATALOG_BUCKET`, optional, distinct name):** intentionally public catalogue images only. Never store internal or customer documents here.

## 5. Production Cutover Procedure (Requires Explicit Authorization)
1. **Preconditions (must all pass in isolated Supabase staging first):**
   - `npm run supabase:check` passes (0 tenant tables missing RLS/FORCE RLS/policies, 0 `anon`/`authenticated` grants, private bucket `public=false`, distinct public bucket if used).
   - `AUTH_SESSION_SECRET`, `TOTP_ENC_KEY`, `DATABASE_SSL_REJECT_UNAUTHORIZED=true`, and `TRUST_PROXY=1` configured.
   - Fresh encrypted backup of PGlite `.data/pms-pg` and `.data/attachments` verified with checksums.
2. **Maintenance window & write freeze (prevent split-brain):**
   - Put reverse proxy / app into maintenance mode; stop background scheduler and active ERP/portal writers.
   - Confirm zero in-flight requests and checkpoint PGlite.
3. **Final migration & exact reconciliation:**
   - Run `npm run supabase:migrate -- --dry-run --target-url "$SESSION_DATABASE_URL"`.
   - Run `npm run supabase:migrate -- --confirm-target --target-url "$SESSION_DATABASE_URL"` against the **empty** target DB (port `5432` direct/session).
   - Require `reconciled: true` and `diffs: []` (exact BigInt `SCALE4` equality on GL debits/credits, invoices, payments, advances, bills, credit memos, FIFO `receipt_seq` order hash, and `stored_files` manifest hash).
   - Migrate private attachment payloads via `migrateLocalFilesToSupabase()` (dry-run → execute → verify `failed === 0`); **retain local source files**.
4. **Application switch & smoke verification:**
   - Set `DATABASE_URL` (and `SKIP_DB_MIGRATIONS=1` if using transaction pooler `:6543` at runtime), `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_STORAGE_BUCKET`.
   - Restart app, verify `/api/health`, `/api/public/catalogue/health`, login/MFA, Customer Center, quotation → invoice flow, FIFO balance spot-check, portal isolation, and signed file download.
   - Lift maintenance mode and monitor logs closely for 24h.

## 6. Rollback Procedure
- **Trigger conditions:** reconciliation mismatch, RLS/isolation failure, failed attachment checksums, broken login/session handling, or unexpected accounting/FIFO errors.
- **Steps (prevent split-brain):**
  1. Re-enter maintenance mode and stop writes to Supabase.
  2. Remove/unset `DATABASE_URL` (restore previous runtime env pointing to preserved `.data/pms-pg` and `.data/attachments`).
  3. Restart app against the preserved PGlite snapshot (if any post-cutover writes occurred on Supabase, export them for controlled reconciliation **before** resuming writes).
  4. Verify `/api/health`, login, trial balance, and attachment access.
  5. Keep Supabase DB untouched for root-cause forensics. Do not drop tables automatically.

## 7. Sign-Off Gate
- [ ] Technical Lead — schema, RLS, pool mode, and regression suites verified on Supabase staging
- [ ] Finance Owner — exact pre/post BigInt trial balance, AR/AP, advances, and FIFO valuation signed off
- [ ] Operations Owner — maintenance window, local backup preservation, and rollback trigger approved
