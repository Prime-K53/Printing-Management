import { Router, Request, Response } from 'express';
import { Transaction } from '@electric-sql/pglite';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import * as adminService from '../services/adminService.ts';
import { getBackupStatus, resolveBackupDir } from '../services/backupService.ts';
import { checkStorageHealth, verifyLocalAttachmentsOnDisk } from '../services/fileVault.ts';
import { checkAllStorageDurability } from '../lib/storageProbe.ts';
import { verifyAuditChain, writeAuditLog } from '../audit.ts';
import { parsePositiveIntParam } from '../lib/params.ts';

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  console.error('[Admin Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

async function getActiveCompanyCount(db: ServerDatabase): Promise<number> {
  return db.withSystemDb(async tx => {
    const res = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM companies WHERE is_active = TRUE`
    );
    return Number(res.rows[0]?.cnt ?? 1);
  });
}

export function createAdminRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requireReadOrWrite } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);
  router.use('/admin', requireAuth, csrfProtection);
  router.use('/admin', requireReadOrWrite('admin:read', 'admin:write'));
  router.post('/admin/integrations/:id/rotate-secret', requireEntitlement('admin.enterprise_ops'));

  router.get('/admin/health', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const companyCount = await getActiveCompanyCount(db);
      const backup = getBackupStatus(resolveBackupDir(), 24, {
        isCloudPostgres: Boolean(db.config.databaseUrl),
        companyId: auth.companyId,
        includeFullArchives: companyCount <= 1,
      });

      const [auditChain, migrations, jobs, reconciliation] = await Promise.all([
        db.withCompanyDb(auth.companyId, (tx: Transaction) => verifyAuditChain(tx, auth.companyId)),
        db.withSystemDb((tx: Transaction) => adminService.getMigrationStatus(tx)),
        db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          adminService.getBackgroundJobsStatus(tx, auth.companyId)
        ),
        db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          adminService.getInventoryReconciliationHealth(tx, auth.companyId)
        ),
      ]);

      const baseStorage = checkStorageHealth(db.config);
      const attachmentPresence =
        baseStorage.mode === 'local'
          ? await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
              verifyLocalAttachmentsOnDisk(tx, auth.companyId, db.config.attachmentsDir)
            )
          : null;
      const storage =
        attachmentPresence && attachmentPresence.missingCount > 0
          ? {
              ...baseStorage,
              status: 'error' as const,
              detail: `${attachmentPresence.missingCount} of ${attachmentPresence.checkedCount} local attachment payload(s) missing from vault (${attachmentPresence.missingSamples.join(', ')}).`,
            }
          : baseStorage;
      const storageDurability = checkAllStorageDurability({
        dbDataDir: db.config.databaseUrl ? null : db.config.dbDataDir,
        attachmentsDir: db.config.attachmentsDir,
        backupDir: resolveBackupDir(),
        remoteBackupDir: (process.env.BACKUP_REMOTE_DIR || '').trim() || null,
        isProduction: db.config.isProduction,
      });
      const databaseLock = db.getLockStatus ? db.getLockStatus() : undefined;
      const health = await db.withSystemDb((tx: Transaction) =>
        adminService.getSystemHealth(tx, backup, {
          auditChain,
          migrations,
          jobs,
          reconciliation,
          storage,
          storageDurability,
          databaseLock,
        })
      );
      return res.status(health.status === 'ok' ? 200 : 503).json(health);
    } catch {
      return res.status(503).json({ status: 'degraded', database: 'error' });
    }
  });

  router.get('/admin/backup/status', async (req: Request, res: Response) => {
    try {
      const companyCount = await getActiveCompanyCount(db);
      const backupDir = resolveBackupDir();
      const backup = getBackupStatus(backupDir, 24, {
        isCloudPostgres: Boolean(db.config.databaseUrl),
        companyId: req.auth?.companyId,
        includeFullArchives: companyCount <= 1,
      });
      const storageDurability = checkAllStorageDurability({
        dbDataDir: db.config.databaseUrl ? null : db.config.dbDataDir,
        attachmentsDir: db.config.attachmentsDir,
        backupDir,
        remoteBackupDir: (process.env.BACKUP_REMOTE_DIR || '').trim() || null,
        isProduction: db.config.isProduction,
        skipWriteProbe: true,
      });
      const databaseLock = db.getLockStatus ? db.getLockStatus() : null;
      return res.json({ ...backup, storageDurability, databaseLock });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Restore readiness only — restoration is an operator runbook, never an
  // unauthenticated/ordinary HTTP restore endpoint.
  router.get('/admin/restore/readiness', async (req: Request, res: Response) => {
    const companyCount = await getActiveCompanyCount(db);
    const backupDir = resolveBackupDir();
    const backup = getBackupStatus(backupDir, 24, {
      isCloudPostgres: Boolean(db.config.databaseUrl),
      companyId: req.auth?.companyId,
      includeFullArchives: companyCount <= 1,
    });
    const storageDurability = checkAllStorageDurability({
      dbDataDir: db.config.databaseUrl ? null : db.config.dbDataDir,
      attachmentsDir: db.config.attachmentsDir,
      backupDir,
      remoteBackupDir: (process.env.BACKUP_REMOTE_DIR || '').trim() || null,
      isProduction: db.config.isProduction,
      skipWriteProbe: true,
    });
    return res.json({
      canRestore: backup.ok,
      backup,
      storageDurability,
      databaseLock: db.getLockStatus ? db.getLockStatus() : null,
      method: 'operator-runbook',
      runbook: 'docs/runbooks/incident-response.md',
      note: 'Production restoration is a privileged, audited operator procedure. Use POST /api/backups/:fileName/test-restore for isolated in-memory verification drills.',
    });
  });

  router.get('/admin/audit/verify', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const verification = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        verifyAuditChain(tx, auth.companyId)
      );
      return res.json(verification);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/admin/jobs/status', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const jobs = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        adminService.getBackgroundJobsStatus(tx, auth.companyId)
      );
      return res.json(jobs);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/admin/migrations/status', async (_req: Request, res: Response) => {
    try {
      const migrations = await db.withSystemDb((tx: Transaction) =>
        adminService.getMigrationStatus(tx)
      );
      return res.json(migrations);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/admin/security/overview', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const companyCount = await getActiveCompanyCount(db);
      const backup = getBackupStatus(resolveBackupDir(), 24, {
        isCloudPostgres: Boolean(db.config.databaseUrl),
        companyId: auth.companyId,
        includeFullArchives: companyCount <= 1,
      });

      const [auditChain, auditSummary, migrations, jobs, reconciliation] = await Promise.all([
        db.withCompanyDb(auth.companyId, (tx: Transaction) => verifyAuditChain(tx, auth.companyId)),
        db.withCompanyDb(auth.companyId, (tx: Transaction) => adminService.getAuditSummary(tx, auth.companyId)),
        db.withSystemDb((tx: Transaction) => adminService.getMigrationStatus(tx)),
        db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          adminService.getBackgroundJobsStatus(tx, auth.companyId)
        ),
        db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          adminService.getInventoryReconciliationHealth(tx, auth.companyId)
        ),
      ]);

      const baseStorage = checkStorageHealth(db.config);
      const attachmentPresence =
        baseStorage.mode === 'local'
          ? await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
              verifyLocalAttachmentsOnDisk(tx, auth.companyId, db.config.attachmentsDir)
            )
          : null;
      const storage =
        attachmentPresence && attachmentPresence.missingCount > 0
          ? {
              ...baseStorage,
              status: 'error' as const,
              detail: `${attachmentPresence.missingCount} of ${attachmentPresence.checkedCount} local attachment payload(s) missing from vault (${attachmentPresence.missingSamples.join(', ')}).`,
            }
          : baseStorage;
      const health = await db.withSystemDb((tx: Transaction) =>
        adminService.getSystemHealth(tx, backup, { auditChain, migrations, jobs, reconciliation, storage })
      );

      return res.json({
        generatedAt: new Date().toISOString(),
        health,
        backup,
        storage,
        auditChain,
        auditSummary,
        migrations,
        jobs,
        reconciliation,
        categories: {
          informational: health.checks.filter(c => c.severity === 'informational'),
          warning: health.checks.filter(c => c.severity === 'warning'),
          critical: health.checks.filter(c => c.severity === 'critical'),
          confirmedDiscrepancies:
            reconciliation.classification === 'discrepancy' ? [reconciliation] : [],
          unresolvedHistoricalExceptions:
            reconciliation.classification === 'historical_exception' ? [reconciliation] : [],
        },
        offlineCapabilities: {
          supported: [
            'View cached app shell & previously hydrated read snapshots',
            'Queue field delivery POD / dispatch / attempt updates in IndexedDB outbox',
          ],
          requiresConnection: [
            'Accounting journal postings & period locks',
            'Customer payments & vendor payments',
            'Stock counts, adjustments & FIFO cost writes',
            'User management, permissions & backups',
          ],
        },
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/admin/integrations', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      return res.json({
        integrations: await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          adminService.listIntegrations(tx, auth.companyId)
        ),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/admin/integrations', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      if (!req.body?.name || !req.body?.type) {
        return res.status(400).json({ error: 'name and type are required' });
      }
      return res.status(201).json({
        integration: await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const created = await adminService.createIntegration(tx, auth.companyId, req.body);
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'INTEGRATION_CREATED',
            tableName: 'integrations',
            recordId: created.id,
            newValues: { name: created.name, type: created.type },
          });
          return created;
        }),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/admin/subscriptions', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      return res.json({
        subscriptions: await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          adminService.listSubscriptions(tx, auth.companyId)
        ),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/admin/releases', async (_req: Request, res: Response) => {
    try {
      const releases = await db.withSystemDb((tx: Transaction) => adminService.listReleases(tx));
      return res.json({ releases });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/admin/metrics', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      return res.json({
        metrics: await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          adminService.getMetrics(tx, auth.companyId)
        ),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Secret rotation + audit record MUST commit atomically in the same transaction.
  router.post('/admin/integrations/:id/rotate-secret', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const integrationId = parsePositiveIntParam(req.params.id, 'integration id');
      if (!req.body?.secret) {
        return res.status(400).json({ error: 'secret is required' });
      }
      const integration = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
        const rotated = await adminService.rotateIntegrationSecret(
          tx,
          auth.companyId,
          integrationId,
          String(req.body.secret)
        );
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'INTEGRATION_SECRET_ROTATED',
          tableName: 'integrations',
          recordId: integrationId,
          newValues: { integrationId },
        });
        return rotated;
      });
      return res.json({ integration });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/admin/audit/summary', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const summary = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        adminService.getAuditSummary(tx, auth.companyId)
      );
      return res.json(summary);
    } catch (err) {
      return handleError(res, err);
    }
  });

  return router;
}