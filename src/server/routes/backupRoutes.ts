import fs from 'node:fs';
import path from 'node:path';
import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import {
  clampRetention,
  createDatabaseBackup,
  listBackups,
  listBackupSummaries,
  pruneVerifiedBackups,
  replicateBackupIfConfigured,
  resolveBackupDir,
  testRestoreBackupToIsolatedDb,
  verifyBackupIntegrity,
  writeBackupState,
} from '../services/backupService.ts';
import { writeAuditLog } from '../audit.ts';
import { logger } from '../logger.ts';

async function getActiveCompanyCount(db: ServerDatabase): Promise<number> {
  return db.withSystemDb(async tx => {
    const res = await tx.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM companies WHERE is_active = TRUE`
    );
    return Number(res.rows[0]?.cnt ?? 1);
  });
}

function isFileAllowedForCompany(
  rawName: string,
  companyId: number,
  allowFullArchives: boolean
): { allowed: boolean; isFullArchive: boolean; isOwnTenantJson: boolean; validSyntax: boolean } {
  const isPgliteTar = /^pms-backup-[A-Za-z0-9._-]+\.tar$/.test(rawName);
  const tenantJsonPattern = new RegExp(
    `^pms-backup-company-${companyId}-[A-Za-z0-9._-]+\\.json$`
  );
  const isOtherTenantJson = /^pms-backup-company-\d+-[A-Za-z0-9._-]+\.json$/.test(rawName);
  const isOwnTenantJson = tenantJsonPattern.test(rawName);

  if (!isPgliteTar && !isOtherTenantJson) {
    return { allowed: false, isFullArchive: false, isOwnTenantJson: false, validSyntax: false };
  }
  if (isOwnTenantJson) {
    return { allowed: true, isFullArchive: false, isOwnTenantJson: true, validSyntax: true };
  }
  if (isPgliteTar) {
    return {
      allowed: allowFullArchives,
      isFullArchive: true,
      isOwnTenantJson: false,
      validSyntax: true,
    };
  }
  return { allowed: false, isFullArchive: false, isOwnTenantJson: false, validSyntax: true };
}

export function createBackupRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requirePermission } = createAuthMiddleware(db);
  router.use(requireAuth, csrfProtection);

  // Backup directory is fixed server-side (never taken from client input).
  const backupDir = resolveBackupDir();

  router.post('/backup', requirePermission('admin:write'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    const retention = clampRetention(req.body?.retention);
    try {
      const companyCount = await getActiveCompanyCount(db);
      const requestedScope = req.body?.scope === 'full' ? 'full' : req.body?.scope === 'tenant' ? 'tenant' : undefined;

      if (requestedScope === 'full' && companyCount > 1) {
        await db.withCompanyDb(auth.companyId, tx =>
          writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'BACKUP_ACCESS_DENIED',
            tableName: 'backups',
            recordId: auth.companyId,
            newValues: { reason: 'full_archive_blocked_multi_tenant', activeCompanies: companyCount },
          })
        );
        return res.status(403).json({
          error: 'Full multi-company database archives are restricted in multi-tenant environments. Use scope="tenant".',
        });
      }

      // In multi-company deployments, always isolate backup snapshots to the caller's company.
      const effectiveScope: 'full' | 'tenant' =
        requestedScope === 'tenant' || companyCount > 1 || !db.pg.dumpDataDir
          ? 'tenant'
          : 'full';

      const result = await createDatabaseBackup(db, backupDir, retention, auth.companyId, {
        scope: effectiveScope,
        attachmentsDir: db.config.attachmentsDir,
        skipPrune: true,
      });

      const verification = verifyBackupIntegrity(
        backupDir,
        result.fileName,
        effectiveScope === 'tenant' ? auth.companyId : undefined
      );
      if (verification.ok) {
        pruneVerifiedBackups(backupDir, result.scope, retention, auth.companyId);
      }
      const replication = verification.ok
        ? await replicateBackupIfConfigured(backupDir, result)
        : { status: 'failed' as const, provider: 'unconfigured', remoteKey: null, error: 'Skipped replication due to failed verification' };

      writeBackupState(backupDir, {
        lastVerificationAt: new Date().toISOString(),
        lastVerificationOk: verification.ok,
        lastVerificationError: verification.ok ? null : verification.errors.join('; ').slice(0, 300),
        lastOffsiteStatus: replication.status === 'failed' && !verification.ok ? undefined : replication.status,
      });

      await db.withCompanyDb(auth.companyId, tx =>
        writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: verification.ok ? 'BACKUP_CREATED' : 'BACKUP_VERIFY_FAILED',
          tableName: 'backups',
          recordId: auth.companyId,
          newValues: {
            fileName: result.fileName,
            format: result.format,
            scope: result.scope,
            sizeBytes: result.sizeBytes,
            sha256: result.sha256,
            retention: result.retention,
            verified: verification.ok,
            offsiteStatus: replication.status,
            schemaMigrationVersion: result.schemaMigrationVersion,
            attachmentsFileCount: result.attachmentsInventory?.fileCount ?? null,
          },
        })
      );

      logger.info('backup_created', {
        fileName: result.fileName,
        sizeBytes: result.sizeBytes,
        sha256: result.sha256,
        scope: result.scope,
        verified: verification.ok,
        offsiteStatus: replication.status,
        companyId: auth.companyId,
      });
      return res.status(201).json({ ...result, verification, offsite: replication });
    } catch (err: any) {
      if (err?.code === 'BACKUP_IN_PROGRESS') {
        return res.status(409).json({ error: 'Another backup operation is already in progress.', code: 'BACKUP_IN_PROGRESS' });
      }
      logger.error('backup_failed', { companyId: auth.companyId, error: err?.message || String(err) });
      try {
        await db.withCompanyDb(auth.companyId, tx =>
          writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'BACKUP_FAILED',
            tableName: 'backups',
            recordId: auth.companyId,
            newValues: { retention, error: String(err?.message || 'Backup failed').slice(0, 240) },
          })
        );
      } catch {
        // Ignore secondary audit failure if DB itself is unavailable.
      }
      return res.status(500).json({ error: 'Backup failed' });
    }
  });

  router.get('/backups', requirePermission('admin:write'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    const companyCount = await getActiveCompanyCount(db);
    const includeFullArchives = companyCount <= 1;
    const backups = listBackups(backupDir, auth.companyId, { includeFullArchives });
    const summaries = listBackupSummaries(backupDir, auth.companyId, { includeFullArchives });
    return res.json({ backups, summaries, scopeMode: includeFullArchives ? 'single_company_full' : 'tenant_isolated' });
  });

  router.get('/backups/:fileName/download', requirePermission('admin:write'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    const rawName = path.basename(String(req.params.fileName || ''));
    const companyCount = await getActiveCompanyCount(db);
    const check = isFileAllowedForCompany(rawName, auth.companyId, companyCount <= 1);
    if (!check.validSyntax) {
      return res.status(400).json({ error: 'Invalid backup filename' });
    }
    if (!check.allowed) {
      await db.withCompanyDb(auth.companyId, tx =>
        writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'BACKUP_ACCESS_DENIED',
          tableName: 'backups',
          recordId: auth.companyId,
          newValues: { fileName: rawName, reason: 'cross_tenant_or_multi_company_archive' },
        })
      );
      return res.status(403).json({ error: 'Access denied to backup archive' });
    }
    const targetPath = path.resolve(backupDir, rawName);
    if (!targetPath.startsWith(backupDir + path.sep) || !fs.existsSync(targetPath)) {
      return res.status(404).json({ error: 'Backup file not found' });
    }
    await db.withCompanyDb(auth.companyId, tx =>
      writeAuditLog(tx, {
        companyId: auth.companyId,
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: 'BACKUP_DOWNLOADED',
        tableName: 'backups',
        recordId: auth.companyId,
        newValues: { fileName: rawName },
      })
    );
    return res.download(targetPath, rawName);
  });

  router.post('/backups/:fileName/verify', requirePermission('admin:write'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    const rawName = path.basename(String(req.params.fileName || ''));
    const companyCount = await getActiveCompanyCount(db);
    const check = isFileAllowedForCompany(rawName, auth.companyId, companyCount <= 1);
    if (!check.validSyntax) {
      return res.status(400).json({ error: 'Invalid backup filename' });
    }
    if (!check.allowed) {
      return res.status(403).json({ error: 'Access denied to backup archive' });
    }
    const result = verifyBackupIntegrity(backupDir, rawName, check.isOwnTenantJson ? auth.companyId : undefined);
    try {
      writeBackupState(backupDir, {
        lastVerificationAt: new Date().toISOString(),
        lastVerificationOk: result.ok,
        lastVerificationError: result.ok ? null : result.errors.join('; ').slice(0, 300),
      });
    } catch {}
    await db.withCompanyDb(auth.companyId, tx =>
      writeAuditLog(tx, {
        companyId: auth.companyId,
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: result.ok ? 'BACKUP_VERIFIED' : 'BACKUP_VERIFY_FAILED',
        tableName: 'backups',
        recordId: auth.companyId,
        newValues: { fileName: rawName, ok: result.ok, sha256: result.actualSha256, errors: result.errors },
      })
    );
    return res.status(result.ok ? 200 : 422).json(result);
  });

  router.post('/backups/:fileName/test-restore', requirePermission('admin:write'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    const rawName = path.basename(String(req.params.fileName || ''));
    const companyCount = await getActiveCompanyCount(db);
    const check = isFileAllowedForCompany(rawName, auth.companyId, companyCount <= 1);
    if (!check.validSyntax) {
      return res.status(400).json({ error: 'Invalid backup filename' });
    }
    if (!check.allowed) {
      return res.status(403).json({ error: 'Access denied to backup archive' });
    }
    const result = await testRestoreBackupToIsolatedDb(backupDir, rawName, {
      expectedCompanyId: check.isOwnTenantJson ? auth.companyId : undefined,
    });
    await db.withCompanyDb(auth.companyId, tx =>
      writeAuditLog(tx, {
        companyId: auth.companyId,
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: 'BACKUP_RESTORE_TESTED',
        tableName: 'backups',
        recordId: auth.companyId,
        newValues: {
          fileName: rawName,
          ok: result.ok,
          format: result.format,
          schemaMigrationVersion: result.schemaMigrationVersion,
          trialBalanceDiffUnits: result.trialBalanceDiffUnits,
          durationMs: result.durationMs,
        },
      })
    );
    return res.status(result.ok ? 200 : 422).json(result);
  });

  return router;
}