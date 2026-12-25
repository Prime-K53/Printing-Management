# Prime ERP — Phase 5B Gate 2: Real Infrastructure Validation and Production Readiness

**Date:** 2026-12-25  
**Environment inspected:** AI Studio Linux container (`/app/applet`, gVisor kernel `4.19.0`, `v22.24.0` Node.js, `4.0 GiB` RAM, `0B` swap)  
**Database runtime actually active:** Embedded single-process **PGlite** (`.data/pms-pg`) — **no** external PostgreSQL server or staging URL is available in this runtime.  
**Scope respected:** Zero secrets printed, zero destructive actions against `.data/pms-pg`, zero fabricated infrastructure passes, zero Phase 6 work started.

---

## Final Verdict: **BLOCKED**

The required external staging infrastructure for Gate 2 — a real PostgreSQL staging database, PostgreSQL CLI/server tooling, and two independent backend instances sharing a single PostgreSQL database — is **not available** in this runtime environment.

All application-level checks that *can* run without external PostgreSQL (migrations `0001 → 0169`, financial ledger integrity, commercial flows, finance controls, maker-checker, device-assisted communication hardening, live Gemini model listing, and an isolated restore of the real local PGlite backup tarball) **passed** on embedded PGlite, but unit/embedded-DB passes do **not** satisfy real-infrastructure Gate 2 validation.

---

## 1. Actual Environment Inventory

### Binaries & Tooling
| Tool | Status | Notes |
|---|---|---|
| `node` | FOUND | `v22.24.0` (`/usr/local/bin/node`) |
| `npm` | FOUND | `/usr/local/bin/npm` |
| `psql` | **MISSING** | Cannot run PostgreSQL CLI verification |
| `pg_dump` | **MISSING** | Cannot run PostgreSQL logical dump |
| `pg_restore` | **MISSING** | Cannot run PostgreSQL logical restore |
| `postgres` | **MISSING** | No local PostgreSQL server binary |
| `initdb` | **MISSING** | Cannot initialize local PostgreSQL cluster |
| `docker` | **MISSING** | Cannot start disposable PostgreSQL container |
| `supabase` | **MISSING** | Global CLI missing (`supabase` exists only as a `devDependency` in `package.json`) |

### Environment Variable Presence (Names Only — Zero Values Printed)
| Variable Group | Variables Checked | State |
|---|---|---|
| Runtime basics | `NODE_ENV`, `PORT`, `APP_URL` | **SET** |
| Host override | `HOST` | NOT SET |
| PostgreSQL / Supabase | `DATABASE_URL`, `DIRECT_URL`, `POSTGRES_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | **NOT SET** |
| Security secrets | `JWT_SECRET`, `SESSION_SECRET`, `ENCRYPTION_KEY`, `DATA_ENCRYPTION_KEY` | **NOT SET** |
| Communications (optional) | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM`, `TWILIO_FROM_NUMBER`, `TWILIO_MESSAGING_SERVICE_SID`, `TWILIO_WEBHOOK_URL` | **NOT SET** |
| AI Providers | `GEMINI_API_KEY` | **SET** |
| AI Providers (fallback) | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `AI_PROVIDER` | **NOT SET** |
| Backup & Migrations | `BACKUP_REMOTE_DIR`, `BACKUP_ENCRYPTION_KEY`, `BACKUP_AUTO_ENABLED`, `BACKUP_INTERVAL_HOURS`, `PMS_BACKUP_RETENTION`, `SKIP_DB_MIGRATIONS`, `ALLOW_DEMO_SEED` | **NOT SET** |

- **`.env*` files on disk:** Only `.env.example` (lists `GEMINI_API_KEY` and `APP_URL` only).
- **Multi-instance capability:** Application code supports real PostgreSQL via `src/server/dbPostgres.ts` (`pg.Pool`) when `DATABASE_URL` is set, and locks local PGlite directories exclusively via `acquireDatabaseInstanceLock` (`.pms-instance.lock`). With `DATABASE_URL` unset, two independent instances **cannot** share the embedded PGlite database.
- **Migration currency:** `db/migrations/` contains **167** migrations through **`0169`** (including `0169` Device-Assisted Communication Delivery). Local `.data/pms-pg` backup manifest confirms schema version **`0169`**.
- **Existing local backup:** `.data/backups/pms-backup-2026-12-25T10-36-56-652Z.tar` (`14,135,946` bytes, SHA-256 verified, schema `0169`, `lastOffsiteStatus: "unconfigured"`).
- **Pre-flight script executed:** `npx tsx scripts/verify-staging.ts` → exited `0` reporting `DATABASE_URL`, `SMTP_*`, `TWILIO_*`, `OPENAI_API_KEY` as `BLOCKED` and `GEMINI_API_KEY` as `PASS` (configured).

---

## 2. PostgreSQL Staging Validation

| Test | Environment | Evidence & Result | Status |
|---|---|---|---|
| Real PostgreSQL staging connection & pool | Real PG (`DATABASE_URL`) | `DATABASE_URL` not set; `psql` missing; `verify-staging.ts` reported `BLOCKED`. | **BLOCKED** |
| Real PostgreSQL RLS / role enforcement (`pms_app_role`) | Real PG | Cannot verify managed PG/Supabase role grants or `BYPASSRLS` status without live PG. | **BLOCKED** |
| Apply `0001 → 0169` migrations on empty DB | Isolated PGlite (`tests/db/migration-suite.ts`) | **PASS** — 329 tables created, 0 floating-point columns (`8,973ms`). | **PASS** *(PGlite only)* |
| Idempotent re-run, `0169` rollback/reapply, `0088` protected refusal, staged `0004 → 0169` upgrade | Isolated PGlite (`tests/db/migration-suite.ts`) | **PASS** — `6,574ms`. | **PASS** *(PGlite only)* |
| Decimal precision (`NUMERIC(19,4)/(19,6)`) | Isolated PGlite (`tests/db/migration-suite.ts`) | **PASS** — `Sheet=0.290000`, `Imp=0.096667`, `100s/200i=48.3333`. | **PASS** *(PGlite only)* |
| FK, domain & per-company unique constraints | Isolated PGlite (`tests/db/migration-suite.ts`) | **PASS** — `ON DELETE RESTRICT`, non-stocked `printed_product`, raw-material invoice guard, per-company unique SKU/account/invoice/exam constraints. | **PASS** *(PGlite only)* |
| Cross-company isolation (`pms_app_role` RLS + composite `(company_id, id)` FK) | Isolated PGlite (`tests/db/migration-suite.ts`) | **PASS** — RLS blocks cross-tenant reads/writes; composite FK blocks superuser cross-tenant links. | **PASS** *(PGlite only)* |
| Transaction rollback, unbalanced journal rejected at `COMMIT`, immutable posted entries, append-only `audit_log` | Isolated PGlite (`tests/db/migration-suite.ts`) | **PASS** — `19ms`. | **PASS** *(PGlite only)* |
| Historical pre-`0169` communication & provider delivery records intact across rollback/reapply | Isolated PGlite (verified in Gate 2 handover / acceptance) | **PASS** — Pre-`0169` delivered SMTP record kept `status='delivered'`, `delivery_mode='unspecified'`, `provider='smtp'`, `delivered_at` intact. | **PASS** *(PGlite only)* |
| Idempotency & duplicate-request protection | Isolated PGlite (`accounting-foundation.test.ts`, `device-assisted-delivery.test.ts`) | **PASS** — Identical journal retry returns `200` replay (no double post), modified payload returns `409`; device-assisted handoff idempotency key returns single record. | **PASS** *(PGlite only)* |

---

## 3. Two-Instance Concurrency Validation

**Two-instance validation against a shared PostgreSQL database is `BLOCKED`.** Embedded PGlite runs in-process with a single connection serialized through a JS promise queue (`txQueue` in `src/server/db.ts`) and an exclusive directory lock (`acquireDatabaseInstanceLock`). Single-process tests cannot reproduce multi-process TCP contention, deadlocks, lock timeouts, connection-pool exhaustion, or cross-instance scheduler lease races.

| Concurrent Scenario | Two Real Backend Instances (Shared PG) | Single-Process PGlite Suite (Reference Only) |
|---|---|---|
| Maker-checker approvals & executions | **BLOCKED** | **PASS** (`tests/ai/ai-maker-checker.test.ts`: 17/17 passed — concurrent approvals → at most 1 transition; concurrent executions → 1 journal; execute+reject consistent). |
| Financial posting & reversals | **BLOCKED** | **PASS** (`tests/accounting/accounting-foundation.test.ts`: 10/10 passed — 10/10 simultaneous journal posts succeeded, `+255.0000`, `rebuild-balances` 0 drift). |
| Customer & supplier payments | **BLOCKED** | **PASS** (`tests/commercial/commercial-financial.test.ts`: 8/8 passed — sequential/single-engine AR/AP/FX/subledger integrity). |
| Device-assisted communication confirmation | **BLOCKED** | **PASS** (`tests/communications/device-assisted-delivery.test.ts`: concurrent confirmation race produced strictly one `200` and one `409 CONFIRMATION_ALREADY_RECORDED`, 1 event, `deliveredAt === null`). |
| Idempotent operations & duplicate requests | **BLOCKED** | **PASS** (`accounting-foundation.test.ts` #9: `200` replay / `409` payload mismatch; `device-assisted-delivery.test.ts`: single canonical record). |
| Scheduled jobs & automation execution | **BLOCKED** | **PASS** (`tests/finance-controls/finance-controls.test.ts` #10: tenant scheduler lease observed in single process). |
| Startup migration race (`migrateUp`) | **BLOCKED** — see Defect #1 below | **NOT TESTED** (single process). |

---

## 4. Financial Integrity (Deterministic Engines — Isolated PGlite)

All financial suites executed sequentially against isolated in-memory PGlite databases using Prime's deterministic accounting engines (no estimated or fabricated figures):

| Suite | Result | Key Evidence |
|---|---|---|
| `tests/accounting/accounting-foundation.test.ts` | **PASS (10/10)** | Balanced GL, reversals, closed-period protection, concurrent overlapping posts (`+255.0000`, `0` drift), idempotency (`200` replay / `409` conflict), multi-company isolation (`404`), RBAC (`403`). |
| `tests/commercial/commercial-financial.test.ts` | **PASS (8/8)** | Invoices, bills, customer & supplier payments, realized FX gain/loss (`4900`/`6900`), budgets vs actual, tax summary/mappings, trial balance, balance sheet, RBAC (`403`), Company B isolation. |
| `tests/finance-controls/finance-controls.test.ts` | **PASS (11/11)** | Period-close checklist enforcement (`409` until complete), operational reports (profitability, WIP aging, spoilage, estimate-vs-actual, inventory valuation, COGS reconciliation), dedicated approval gates (`estimate_conversion`, `po_receive`), RBAC (`403`), scheduled reports under tenant lease. |
| `tests/ai/ai-maker-checker.test.ts` | **PASS (17/17)** | Creator cannot self-approve/execute, DB rejects nulling approver, failed journal post rolls back execution state completely, client-supplied approver ignored (`403`). |
| `tests/db/migration-suite.ts` | **PASS (9/9)** | `0` float columns, `NUMERIC(19,4)/(19,6)`, unbalanced `COMMIT` rejected, posted entries immutable, `audit_log` append-only, milestone & paper stock race guards (`1/2`, `6/8`). |
| Restored live snapshot GL check (Section 5) | **PASS** | `SUM(debit) = 324464.0000`, `SUM(credit) = 324464.0000`, `diff = 0.0000`, `0` orphan `journal_lines`, `0` orphan `invoices`. |

*Note:* These confirm engine logic and database invariants on embedded PGlite. Real PostgreSQL staging verification of these flows remains **BLOCKED**.

---

## 5. Backup and Recovery

### Local PGlite Snapshot & Isolated Restoration — **PASS WITH LIMITATIONS**
An actual existing backup archive (`.data/backups/pms-backup-2026-12-25T10-36-56-652Z.tar`, `14,135,946` bytes) was verified and restored into a brand-new isolated temporary directory (`/tmp/pms-g2-restore-*`, deleted unconditionally after verification). `.data/pms-pg` was never touched.

| Check | Result | Evidence |
|---|---|---|
| Archive checksum & manifest verification | **PASS** | `verifyBackupIntegrity` returned `ok: true`, format `pglite-tar`, schema `0169`, `sha256` matched manifest. |
| Isolated restore execution | **PASS** | `restoreBackupToIsolatedDirectory` completed in **`2,866ms`** (`filesRestored=0`, matching `attachmentsInventory.fileCount=0`). |
| Restored migration state | **PASS** | `MAX(version) = '0169'`, `COUNT(*) = 167` (matches manifest). |
| Table row counts vs manifest | **PASS** | All **11/11** manifest table row counts matched identically (`companies: 2`, `accounts: 58`, `journal_transactions: 8`, `journal_lines: 22`, `inventory_items: 6`, `inventory_lots: 0`, `customers: 2`, `vendors: 1`, `invoices: 2`, `delivery_notes: 0`, `audit_log: 20`). |
| Restored GL balance & referential integrity | **PASS** | `SUM(debit) = 324464.0000`, `SUM(credit) = 324464.0000`, `diff = 0.0000`; `0` orphan `journal_lines`; `0` orphan `invoices`. |
| Maker-checker constraints intact | **PASS** | Both `chk_ai_action_approved_identity` and `chk_ai_action_executed_identity` present on `ai_proposed_actions`. |
| Audit chain intact per company | **PASS** | Company 1: `ok: true` (`checkedCount=17`, `brokenLinkCount=0`). Company 2: `ok: true` (`checkedCount=3`, `brokenLinkCount=0`). |
| Live Express connectivity post-restore | **PASS** | `createServerDatabase` + `createApiExpressApp` booted against restored dir: `GET /api/health` → `200`, `POST /api/auth/login` → `200`, `GET /api/customers` → `200` (1), `GET /api/invoices` → `200` (1), `GET /api/reports/trial-balance` → `200`. |
| Off-site encrypted replication | **NOT CONFIGURED** | `BACKUP_REMOTE_DIR` and `BACKUP_ENCRYPTION_KEY` not set; `.backup-state.json` shows `lastOffsiteStatus: "unconfigured"`. Single-disk failure domain risk. |
| Real PostgreSQL `pg_dump` / `pg_restore` / PITR | **BLOCKED** | `DATABASE_URL`, `pg_dump`, and `pg_restore` are unavailable. |

---

## 6. Integration Readiness

| Integration | Classification | Evidence |
|---|---|---|
| **Google Gemini (`GEMINI_API_KEY`)** | **Configured and operational** | Key present (not printed). Non-destructive `listModels({ provider: 'gemini', ... })` returned HTTP OK in **`113ms`** (`modelCount: 50`, `hasGemini35FlashLite: true`, `hasGemini35Flash: true`). |
| **OpenAI (`OPENAI_API_KEY`)** | **Not configured** | Env var absent. |
| **Anthropic (`ANTHROPIC_API_KEY`)** | **Not configured** | Env var absent. |
| **SMTP (`SMTP_*`)** | **Not configured (optional)** | Optional for automated server-side email; **not required** for default `device_assisted` mode (`mailto:`). |
| **Twilio SMS (`TWILIO_*`)** | **Not configured (optional)** | Optional for automated server-side SMS; **not required** for default `device_assisted` mode (`sms:`). |
| **Twilio WhatsApp (`TWILIO_*`)** | **Not configured (optional)** | Optional for automated server-side WhatsApp; **not required** for default `device_assisted` mode (`wa.me`). |
| **Off-site Backup Replication (`BACKUP_REMOTE_DIR`, `BACKUP_ENCRYPTION_KEY`)** | **Not configured** | Required for production disaster recovery (off-host encrypted copy). |
| **PostgreSQL / Supabase (`DATABASE_URL`, `SUPABASE_*`)** | **Not configured** | Required to unblock Gate 2 real-infrastructure validation. |

---

## 7. Defects & Risks Discovered During Gate 2

Per Gate 2 instructions, no speculative unverified edits were made to the PostgreSQL driver without a real PostgreSQL server to test against.

| ID | Severity | Finding | Location | Remediation / Mitigation |
|---|---|---|---|---|
| **G2-1** | **High** (multi-instance PG) | Startup `migrateUp(pinnedExecutor)` runs without a PostgreSQL advisory lock (`pg_advisory_lock`). Two backend instances booting concurrently against a PG DB with pending migrations can race DDL execution. | `src/server/dbPostgres.ts:176-192`, `db/migrator.ts` | Add session-scoped `pg_advisory_lock` around `migrateUp` on direct/session `:5432` connections and test with 2 concurrent PG instances, **or** set `SKIP_DB_MIGRATIONS=1` on app instances and execute migrations once in a pre-deploy job. |
| **G2-2** | **High** (tenant isolation on PG) | If `ensurePostgresRuntimeRoles` cannot assume `pms_app_role`, `dbPostgres.ts` logs a warning and continues relying on `FORCE ROW LEVEL SECURITY` — which PostgreSQL bypasses for superuser/`BYPASSRLS` roles. | `src/server/dbPostgres.ts:193-198`, `270-272` | Verify in staging PG that the runtime DB role is non-superuser, `NOBYPASSRLS`, and able to `SET LOCAL ROLE pms_app_role` (or fail closed in production when `canSetAppRole === false`). |
| **G2-3** | **Medium** (DR) | Local backups exist and restore cleanly, but off-site encrypted replication is unconfigured (`lastOffsiteStatus: "unconfigured"`). | `.data/backups/.backup-state.json`, `src/server/services/backupReplication.ts` | Configure `BACKUP_REMOTE_DIR` (or cloud `BackupRemoteAdapter`) + `BACKUP_ENCRYPTION_KEY` (>=32 chars) and run a staging remote-restore drill, or confirm managed PostgreSQL PITR + automated snapshots. |
| **G2-4** | **Medium** (ops/security) | Production secret vars (`JWT_SECRET`, `SESSION_SECRET`, `ENCRYPTION_KEY`, `DATA_ENCRYPTION_KEY`) are not set in the current container environment, and `.env.example` documents only `GEMINI_API_KEY` and `APP_URL`. | Container env, `.env.example` | Provision dedicated secrets in the staging/production secret manager before cutover. |
| **G2-5** | **Low** (observability) | Prior Gate 1/acceptance notes remain open: physical-device native handoffs (`wa.me`, `sms:`, `mailto:`) and real OS clipboard UX remain untested in headless Linux; `gemini-4-carbon` returned `429` in Gate 1 (use `gemini-3.5-flash-lite` as primary). | Device QA / AI config | Execute physical Android/iOS/desktop device verification prior to staff rollout; keep `gemini-3.5-flash-lite` as default model. |

---

## 8. Unblocking Criteria to Exit Gate 2

To re-run Gate 2 and achieve **PASS** (or **PASS WITH LIMITATIONS**):
1. Provide a real **isolated PostgreSQL staging database** (`DATABASE_URL` on direct/session port `:5432` for migrations, non-superuser/`NOBYPASSRLS` runtime role) and `psql`/`pg_dump`/`pg_restore` tooling.
2. Run `scripts/verify-staging.ts`, apply migrations `0001 → 0169`, and verify RLS enforcement (`pms_app_role`), constraints, and historical data integrity on real PostgreSQL.
3. Boot **two independent backend instances** against the shared staging PostgreSQL DB and verify concurrent maker-checker approvals/executions, journal postings/reversals, customer/supplier payments, device-assisted send confirmation, idempotency, scheduler leases, and startup migration locking (**G2-1**).
4. Execute a real PostgreSQL backup/restore drill (`pg_dump` / `pg_restore` or managed PITR restore into a disposable DB) and verify record counts, GL balance, audit chain, and live app connectivity.
5. Configure off-site encrypted backup replication (**G2-3**) and production secrets (**G2-4**). Keep SMTP/Twilio optional unless automated server-side delivery is requested.
