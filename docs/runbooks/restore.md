# Backup Policy & Restore Runbook

**Scope:** Prime Printing ERP database, financial records, inventory/FIFO history, attachments inventory, and schema migration state.
**Safety Rule:** Production restoration is a privileged, explicitly confirmed, audited operator procedure. No HTTP endpoint overwrites the live database. The `POST /api/backups/:fileName/test-restore` endpoint runs strictly inside an ephemeral in-memory database.

## Backup Policy

| Control | Standard |
| --- | --- |
| Frequency | Automated daily snapshot minimum (recommended every 6h for high-volume sites) |
| Retention | Clamped server-side to **3–100** archives (default **10** local archives; **30 days** recommended off-site) |
| RPO (Recovery Point Objective) | **≤ 24 hours** (≤ 5 min when managed PostgreSQL PITR is enabled) |
| RTO (Recovery Time Objective) | **≤ 60 minutes** |
| Integrity | Sidecar `.manifest.json` with SHA-256 checksum, byte size, `schema_migrations` version, key table row counts, and attachments inventory |
| Access Restrictions | Backup directory `0700`, archive/manifest files `0600`, `admin:write` permission + CSRF required; multi-tenant deployments strictly block cross-company full `.tar` downloads |
| Encryption & Off-Site Storage | Local files are restricted by POSIX mode; production deployments **must** replicate encrypted copies to independent off-site object storage / managed PostgreSQL PITR (KMS/SSE-AES-256) |
| Coverage | Core PostgreSQL business records, FIFO lots & movements, journals, customers/vendors, audit log, migration history, and attachment metadata inventory (uploaded documents, signatures, delivery proofs should be backed up via object-storage versioning / bucket replication alongside DB snapshots) |

## Preconditions Before Restore

- [ ] A verified backup exists (`GET /api/admin/backup/status` → `ok: true` and `POST /api/backups/:fileName/verify` → `ok: true`).
- [ ] An isolated restore drill has succeeded (`POST /api/backups/:fileName/test-restore` → `ok: true`, `trialBalanceDiffUnits: "0.0000"`).
- [ ] Operator holds database provider access (Supabase / managed PostgreSQL) or host filesystem access (embedded PGlite).
- [ ] A pre-restore snapshot has been taken immediately prior to restoration.
- [ ] Change approval and operator identity are recorded.

## Isolated Restore Drill (Non-Destructive)

1. List available archives: `GET /api/backups`.
2. Verify checksum & manifest: `POST /api/backups/:fileName/verify`.
3. Execute isolated test restore: `POST /api/backups/:fileName/test-restore`.
4. Confirm response reports:
   - `isolated: true`
   - `checks.checksumValid: true`
   - `checks.companyIsolationValid: true`
   - `checks.journalsBalanced: true` (`trialBalanceDiffUnits: "0.0000"`)
   - `checks.fifoQuantitiesNonNegative: true`
   - `checks.migrationsPresent: true`

## Production Restore Procedure

1. **Freeze writes** — stop the application process or enable maintenance mode at the load balancer.
2. **Capture a pre-restore snapshot** and record its ID, timestamp, and SHA-256 checksum.
3. **Select the restore point**:
   - **Managed PostgreSQL / Supabase:** use provider PITR / snapshot restore into a **new staging instance** first.
   - **Embedded PGlite (single-company):** extract verified `pms-backup-*.tar` into a new data directory and verify before swapping `PGLITE_DATA_DIR`.
4. **Verify restored data**:
   - Confirm `schema_migrations` matches the deployed release (`GET /api/admin/migrations/status`).
   - Run `GET /api/admin/health` and `GET /api/admin/audit/verify`.
   - Confirm trial balance difference is `0.0000` and review known unresolved historical exceptions (e.g., `INV-PEP-1001` `2,150.0000` opening-history gap).
   - Spot-check recent invoices, payments, FIFO inventory lots, delivery notes, and attachment accessibility.
5. **Cut over & resume writes**, monitoring error rates, auth failures, scheduled jobs, and email queue health.
6. **Record completion** in the change ticket / audit record: operator, timestamp, restore point, pre-restore snapshot ID, verification output.

## Migration Rollback Limits

- Migrations run inside explicit `BEGIN ... COMMIT` / `ROLLBACK` transactions in `db/migrator.ts`.
- Protected migrations (`0087`, `0088`) and irreversible data transformations **cannot** be automatically rolled back via `down` SQL; restore from the pre-deployment snapshot instead.

## Rollback

If post-restore verification fails, keep writes frozen, restore the pre-restore snapshot captured in Step 2, and re-run verification before reopening traffic.