# Environment Reference — Prime Printing ERP

Never commit `.env` files or real credentials. Set production secrets exclusively in your hosting platform's secret manager.

## Current Deployment Architecture

The running application is a **single-instance** Node.js 22 + Express server using:
- **Database:** Embedded disk-backed **PGlite** (`@electric-sql/pglite`) at `.data/pms-pg` (`PMS_PG_DATA_DIR`), protected by an exclusive atomic ownership lock (`.pms-instance.lock` with metadata heartbeats) and serialized inside the server process.
- **Attachments:** Local filesystem vault at `.data/attachments/company_{id}/` (`PMS_ATTACHMENTS_DIR`) with private permissions (`0700` dirs / `0600` files) and SHA-256 verification.
- **Backups:** Private (`0700`) local directory at `.data/backups` (`BACKUP_DIR` / `PMS_BACKUP_DIR`) storing consistent `CHECKPOINT;` + DB archives, companion `.files` attachment snapshots, SHA-256 manifests, and `.backup-state.json` operational telemetry.

Because PGlite and the local filesystem vault are bound to a single host volume, **do not run multiple app instances against the same data directory**. A second process is blocked automatically by `.pms-instance.lock` before opening PGlite.

## Persistent Volume Requirements

Mount durable, non-web-served persistent volumes (never inside `dist/`, `public/`, `/tmp`, or `/var/tmp`) before production launch:

| Variable | Required in Prod | Default | Purpose |
| --- | --- | --- | --- |
| `PMS_PG_DATA_DIR` | **YES** (persistent volume) | `.data/pms-pg` | Exclusive embedded PGlite data directory. Production startup rejects web-served/temp paths and fails fast if unwritable. |
| `PMS_REQUIRE_EXISTING_DB` | Recommended after bootstrap | `0` | Set `1` after initial database creation so a missing/unmounted volume halts startup instead of initializing an empty database. |
| `PMS_ATTACHMENTS_DIR` | **YES** (persistent volume) | `.data/attachments` | Company-isolated local attachment vault (`company_{id}/{storageKey}`). |
| `BACKUP_DIR` (alias `PMS_BACKUP_DIR`) | **YES** (persistent volume) | `.data/backups` | Private (`0700`) local backup directory for DB archives, `.manifest.json`, `.files` attachment snapshots, and `.backup-state.json`. |

## Automated Backup & Off-Site Replication

| Variable | Required in Prod | Default | Purpose |
| --- | --- | --- | --- |
| `BACKUP_AUTO_ENABLED` | Optional | `true` (disabled in `test`) | Set `0`/`false` only if backups are orchestrated externally. Reuses the existing `scheduler_leases` framework with active lease renewal. |
| `BACKUP_INTERVAL_HOURS` | Optional | `24` | Automated full backup interval (`1`–`168` hours). |
| `BACKUP_STARTUP_DELAY_MS` | Optional | `15000` (15s) | Delay before initial non-blocking due-backup check on startup. |
| `BACKUP_CHECK_INTERVAL_MS` | Optional | `3600000` (1h) | Frequency of due-backup checks inside the scheduler. |
| `BACKUP_LEASE_TTL_MS` | Optional | `300000` (5m) | Lease TTL for scheduled backups (renewed every `TTL / 3` while executing). |
| `PMS_BACKUP_RETENTION` | Optional | `10` | Maximum local snapshots retained (`3`–`100`). Pruning runs only **after** SHA-256 verification succeeds. |
| `BACKUP_REMOTE_DIR` | Optional (external destination) | unset (`unconfigured`) | Separate mounted volume/directory for encrypted envelope replication via the provider-neutral `FilesystemVaultRemoteAdapter`. When unset, remote protection is honestly reported as `unconfigured`. |
| `BACKUP_ENCRYPTION_KEY` | **Required if `BACKUP_REMOTE_DIR` set** | unset | Independent >=32-char CSPRNG key used for AES-256-GCM envelope encryption before off-site transfer. Must **not** reuse `AUTH_SESSION_SECRET` or `TOTP_ENC_KEY`. |

**Storage Durability Classes** (reported via `/api/admin/health` → `storage_durability`):
- `verified_persistent_mount`: writable on a dedicated non-root persistent block/network filesystem mount (`ext4`, `xfs`, `nfs4`, etc.).
- `unverified_mount`: writable on root/container overlay or when OS mount metadata is unavailable — **host persistence must be confirmed by the operator**.
- `ephemeral`: `tmpfs`, `ramfs`, `overlay`, `/tmp`, `/var/tmp`, `dist/`, or `public/`.
- `read_only` / `missing`: directory is unwritable, mounted `ro`, or absent.

**Off-Site Replication Operator Checklist:**
1. Provision a separate durable destination outside the primary host (e.g., private object-storage bucket or independently backed-up NFS mount).
2. Store an independent `BACKUP_ENCRYPTION_KEY` (>=32 CSPRNG chars) separately from `AUTH_SESSION_SECRET`, `TOTP_ENC_KEY`, and backup archives.
3. Implement a cloud `BackupRemoteAdapter` (or configure `BACKUP_REMOTE_DIR`) with non-public access and post-transfer SHA-256 verification.
4. Perform and document an isolated decrypt + restore drill from the remote copy into a clean empty directory (`restoreBackupToIsolatedDirectory`).

## Core Runtime & Secrets

| Variable | Required in Prod | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | Yes | `development` | Set to `production` to enforce Helmet CSP, strict CORS, Secure cookies, rate limiting, and fail-fast config/storage checks. |
| `PORT` / `PMS_PORT` | Platform-set | `3000` | HTTP listen port. |
| `APP_URL` | Yes | `http://localhost:3000` | Canonical HTTPS origin used for CORS allow-list and QR/document verification links. |
| `CORS_ALLOWED_ORIGINS` | Optional | empty | Comma-separated extra browser origins allowed with credentials in production. |
| `TRUST_PROXY` | Behind proxy | unset | Set `1` or `true` when behind a reverse proxy so client IP extraction matches proxy headers. |
| `AUTH_SESSION_SECRET` | **Strongly recommended** | persisted `0600` file in DB dir | Independent >=32-char CSPRNG secret for HMAC-signed session cookies. |
| `TOTP_ENC_KEY` | Strongly recommended | falls back to session secret | Independent >=32-char AES-256-GCM key for TOTP & integration secrets at rest. |
| `AUTH_SESSION_TTL_SECONDS` | Optional | `43200` (12h) | Absolute session lifetime. |
| `AUTH_IDLE_TIMEOUT_SECONDS` | Optional | `7200` (2h) | Sliding idle timeout. |
| `PMS_CSRF` | Leave default | enabled | CSRF protection is enforced by default; never disable in production. |

## Optional External Integrations (Not Required for Core Operation)

- **Optional external PostgreSQL adapter:** `DATABASE_URL`, `DATABASE_SSL`, `DATABASE_SSL_REJECT_UNAUTHORIZED`, `DATABASE_POOL_MAX`.
- **Optional outbound email (SMTP):** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`.
- **Optional AI features:** `GEMINI_API_KEY` (server-side only; never exposed to browser bundles).
- **Optional SMS / WhatsApp (Twilio):** `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `TWILIO_MESSAGING_SERVICE_SID`, `TWILIO_WHATSAPP_FROM`.
