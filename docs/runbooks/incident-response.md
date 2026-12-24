# Incident Response Runbook — Prime Printing ERP

Use this runbook when monitoring (`/api/health`, `/api/admin/health`, `/api/admin/backup/status`, `/api/admin/security/overview`), audit alerts, or staff reports indicate a security or continuity incident.

**Never** destroy forensic logs, overwrite corrupted backups, delete an active `.pms-instance.lock` owned by a live process, run destructive SQL (`DROP`/`TRUNCATE`), or patch production data without an approved recovery ticket.

## Escalation & Ownership

Concrete named owners must be assigned before go-live. All slots below are placeholders (*Business to assign*).

| Severity | Examples | Initial Response | Owner Role |
| --- | --- | --- | --- |
| **SEV-1 (Critical)** | Database corruption, missing persistent volume, accidental second instance conflict, active cross-tenant leak, compromised admin account, audit chain tampering, failed migration halting writes | Immediate (< 15 min) | Incident Lead (*Business to assign*) + Technical Lead (*Business to assign*) + Executive Approver (*Business to assign*) |
| **SEV-2 (High)** | Failed scheduled backup, corrupted backup, failed restore drill, off-site replication failure, full disk, missing attachment files, unexplained GL/FIFO drift | < 1 hour | Technical Lead (*Business to assign*) + Finance Lead (*Business to assign*) |
| **SEV-3 (Medium)** | Elevated `FAILED_LOGIN`, transient outbound email failure, stale non-critical warning | Next business day | System Administrator (*Business to assign*) |

## Playbooks

### 1. Application Restart
1. Check `GET /api/health` to confirm whether the process is unreachable, hung, or reporting `database: error`.
2. Stop the single Node.js process cleanly so embedded PGlite runs `CHECKPOINT;`, closes cleanly, and releases `.pms-instance.lock`.
3. Confirm no stale process is still listening on port `3000` or holding `.pms-instance.lock`.
4. Start the server using the hosting platform's standard restart control.
5. Verify readiness: `GET /api/health` returns `200`, authenticated `GET /api/admin/health` reports `database: ok`, `storage: ok`, and `backups: ok` (or honest `remote_backup: not_configured` warning when off-site destination is unset).

### 2. Stale Same-Host Instance Lock & Accidental Second Instance
1. Symptom: startup exits immediately with `DB_INSTANCE_LOCKED` (`same_host_active`).
2. **Do not** delete `.pms-instance.lock` while the owning PID on the current host is alive.
3. Inspect the lock holder metadata (`pid`, `hostname`, `startedAt`, `heartbeatAt`) logged in the error message.
4. If the duplicate startup was launched accidentally, terminate the **duplicate** startup attempt only.
5. If the original process on the **same host** crashed without clean shutdown and `pid` is confirmed dead (e.g. `kill -0 <pid>` fails with `ESRCH`), the next startup automatically reclaims the stale lock atomically via rename-then-create.
6. *Authorized human operator required* only if manual PID inspection or stopping a stuck process is needed.

### 3. Foreign-Host or Corrupt Instance Lock Recovery (Fail-Closed)
1. Symptom: startup exits with `DB_INSTANCE_LOCKED` (`foreign_host_active`, `foreign_host_stale`, or `corrupt_metadata`).
2. **Policy:** The application **never** automatically steals a foreign-host lock (even if its heartbeat is expired) or overrides unreadable/corrupt lock metadata, because remote PID death cannot be verified from this host.
3. *Authorized human operator required:*
   - Verify in the hosting/container platform that the previous host/container named in `.pms-instance.lock` is **completely stopped/terminated** and no longer mounts the database volume.
   - Preserve a copy of `.pms-instance.lock` in the incident ticket for forensic audit.
   - Only after confirming zero active writers across all hosts, remove the orphaned `.pms-instance.lock` file manually and start the single replacement instance.
   - Immediately check `GET /api/admin/health` (`database: ok`, `database_lock: ok`) and create a verified backup.

### 4. Missing Persistent Volume
1. Symptom: startup fails with `PMS_REQUIRE_EXISTING_DB=1` (`missing: ...`), or `unavailable or not writable`, or `storage_durability: error` / `STORAGE_UNAVAILABLE` alert on `/api/admin/health`.
2. **Do not** disable `PMS_REQUIRE_EXISTING_DB=1` or let the server initialize an empty replacement database.
3. *Authorized human operator required:* Check volume mounts in the hosting console for `PMS_PG_DATA_DIR` (expects `PG_VERSION`, `base/`, `global/`), `PMS_ATTACHMENTS_DIR`, and `BACKUP_DIR`.
4. Re-attach the persistent volume with private ownership/permissions (`0700` dirs, `0600` files) and restart the single instance.
5. Verify record counts, attachment previews, and `audit_chain` integrity before reopening traffic.

### 5. Container or Host Replacement
1. *Authorized human operator required:* Stop the old container/host cleanly so PGlite runs `CHECKPOINT;` and releases `.pms-instance.lock`.
2. Detach/re-attach the durable persistent volumes (`PMS_PG_DATA_DIR`, `PMS_ATTACHMENTS_DIR`, `BACKUP_DIR`) to the replacement host — ensure the old host cannot remount them simultaneously.
3. Set `PMS_REQUIRE_EXISTING_DB=1` and verify all required secrets (`AUTH_SESSION_SECRET`, `TOTP_ENC_KEY`, `BACKUP_ENCRYPTION_KEY`) match the previous host.
4. Start the single replacement instance. If the previous host crashed abnormally and left a foreign-host `.pms-instance.lock`, follow **Playbook 3**.
5. Verify `/api/admin/health` reports `database: ok`, `storage_durability` status accurately, `database_lock: ok`, and run a fresh verified backup.

### 6. Full Disk
1. Check disk utilization on the volumes backing `PMS_PG_DATA_DIR`, `PMS_ATTACHMENTS_DIR`, and `BACKUP_DIR`.
2. **Do not** delete `.data/pms-pg` files or the most recent verified backup archive.
3. Free space safely by:
   - Removing verified-redundant temporary logs or confirmed orphaned `.tmp.*` / `.part.*` files.
   - Reviewing backup retention (`PMS_BACKUP_RETENTION`) only **after** confirming at least the latest verified archive and companion `.files` snapshot remain intact (and off-site copy is verified if configured).
   - Expanding the persistent volume size in the hosting platform (*Authorized human operator required*).
4. Run a fresh manual backup (`POST /api/backup`) and verify `/api/admin/health` returns cleanly.

### 7. Failed Scheduled Backup & Corrupted Backup State
1. Inspect `GET /api/admin/backup/status` (`scheduler.lastAttemptAt`, `scheduler.lastSuccessAt`, `scheduler.lastFailureAt`, `scheduler.lastFailureReason`, `scheduler.consecutiveFailures`, `scheduler.stateCorrupted`) and `audit_log` entries for `BACKUP_FAILED` / `BACKUP_VERIFY_FAILED`.
2. If `stateCorrupted: true`, inspect the preserved `.backup-state.json.corrupt.*.bak` forensic copy; never assume a corrupt state file indicates a healthy recent backup.
3. Common causes: full disk, unwritable `BACKUP_DIR`, concurrent backup conflict (`BACKUP_IN_PROGRESS`), missing attachment referenced by DB `stored_files`, or unreadable source attachment permissions.
4. Fix the underlying condition (note: scheduler applies exponential backoff up to 6 hours automatically and preserves older verified archives when a new backup fails verification).
5. Trigger a fresh backup via the Backup & Recovery UI (`Create Server Snapshot`) or `POST /api/backup`, confirm `verification.ok === true`, and verify `scheduler.consecutiveFailures` resets to `0`.

### 8. Corrupted Local Backup
1. Run `POST /api/backups/:fileName/verify` and `POST /api/backups/:fileName/test-restore`.
2. *Authorized human operator required:* Quarantine (do **not** delete) the failed archive, `.manifest.json` sidecar, and companion `.files` directory for root-cause inspection.
3. Verify the next most recent intact snapshot (both archive SHA-256 and companion attachment SHA-256 checksums).
4. Create a fresh backup immediately once the live DB is healthy, verify it, and replicate off-site if configured.

### 9. Failed Restore Drill
1. Keep the live database and original backup archive untouched; never restore over a non-empty directory.
2. Confirm the target restore directory is completely empty and writable with sufficient free disk space.
3. Review the restore error (`checksum mismatch`, `missing attachment`, `trialBalanceDiff != 0.0000`, or `negative FIFO lot`).
4. Try restoring the next most recent verified snapshot into a **new empty directory** and verify all business checks before switching traffic.
5. Escalate to SEV-1 if no verified snapshot passes isolated restore validation (*Authorized human operator + Business to assign owner*).

### 10. Off-Site Replication Failure & Off-Site Restoration
1. Symptom: `remote_backup: error` / `REMOTE_REPLICATION_FAILED` on `/api/admin/health` or `remote.status === 'failed'` in `/api/admin/backup/status`.
2. Confirm local backups remain **intact** — failed replication never deletes local verified backups.
3. Check `BACKUP_REMOTE_DIR` (or future cloud destination) reachability, disk space, permissions, and independent `BACKUP_ENCRYPTION_KEY` presence (must be >=32 chars and distinct from `AUTH_SESSION_SECRET` and `TOTP_ENC_KEY`).
4. Re-trigger backup/replication after restoring connectivity and confirm `remote.status === 'verified'`.
5. **Off-site restoration (*Authorized human operator required*):**
   - Fetch the `.enc` object and `.meta.json` sidecar from the remote vault/destination into an isolated staging directory.
   - Verify the `.enc` SHA-256 matches `meta.envelopeSha256` (e.g. `verifyRemoteObject`).
   - Decrypt with `decryptBackupPayload(buffer, BACKUP_ENCRYPTION_KEY)` (verifies ciphertext SHA-256, GCM auth tag, and plaintext SHA-256).
   - Restore the decrypted `pglite-tar` archive into a **new empty directory** via `restoreBackupToIsolatedDirectory()` and run full integrity checks before cutover.

### 11. Missing or Corrupted Attachments
1. Watch for `ATTACHMENT_PAYLOAD_MISSING` (`404`), `ATTACHMENT_CORRUPTED` (`500` SHA-256 mismatch) from `GET /api/attachments/:id/preview`, or `storage: error` in `/api/admin/health` (DB `stored_files` cross-check).
2. *Authorized human operator required:* Restore the missing file from the companion backup snapshot (`<backupDir>/attachments/<archive>.files/company_{companyId}/{storage_key}`), confirming SHA-256 matches `stored_files.sha256_hex`.
3. Write restored bytes atomically with private mode `0600` into `<attachmentsDir>/company_{companyId}/{storage_key}`.
4. Never replace a corrupted file with unverified bytes or disable the SHA-256 checksum check.

### 12. Database Storage Loss or Corruption
1. *Authorized human operator required:* Stop writes immediately and preserve a read-only forensic copy of `PMS_PG_DATA_DIR` and `PMS_ATTACHMENTS_DIR`.
2. **Do not** manually edit or delete individual files inside `pg_wal/`.
3. Restore the latest verified `pglite-tar` archive + companion `.files` snapshot (or decrypted off-site copy per Playbook 10) into a **new empty isolated directory** via `restoreBackupToIsolatedDirectory()` (automatically removes backed-up `.pms-instance.lock` and `postmaster.pid`).
4. Boot the app pointing at the restored directories and verify login, revoked session rejection, record totals, trial balance (`0.0000`), FIFO non-negative lots, attachment previews (`200`), and `audit_chain` (`ok: true`).
5. Cut over traffic only after sign-off by Technical Lead and Finance Lead (*Business to assign*).

### 13. Account Compromise & Cross-Tenant Exposure
1. *Authorized human operator required:* Deactivate compromised accounts / revoke memberships (`POST /api/users/:id/deactivate`) to bump `session_version` / `membership_version` immediately.
2. Inspect `audit_log` for `CROSS_COMPANY_ATTEMPT`, `PERMISSION_DENIED` (including `branch_access_denied`), and `BACKUP_ACCESS_DENIED`.
3. Preserve all audit records for investigation and rotate affected credentials / TOTP enrollment before re-enabling access.

### 14. Recovery Sign-Off Checklist
- [ ] Root cause documented and corrective ticket linked.
- [ ] `/api/admin/health` reports `database: ok`, `storage: ok`, `backups: ok`, `database_lock: ok`, `migrations: ok`, `audit_chain: ok`.
- [ ] `storage_durability` verified (or unverified mount explicitly logged as pending host action).
- [ ] Off-site replication status verified (or explicitly noted as unconfigured local-only pending provider selection).
- [ ] Trial balance difference = `0.0000` and FIFO lot quantities non-negative.
- [ ] Fresh verified backup created post-recovery.
- [ ] Post-incident review scheduled within 48 hours (*Business to assign owner*).
