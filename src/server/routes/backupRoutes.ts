import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createDatabaseBackup, listBackups } from '../services/backupService.ts';
import { logger } from '../logger.ts';
import fs from 'node:fs';
import path from 'node:path';

export function createBackupRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requirePermission } = createAuthMiddleware(db);
  router.use(requireAuth, csrfProtection);

  // Backups are an administrative operation — never a read-only one. The
  // backup directory is fixed server-side and never taken from the client.
  const backupDir = path.resolve(process.cwd(), '.data', 'backups');

  router.post('/backup', requirePermission('admin:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const result = await createDatabaseBackup(
        db,
        backupDir,
        Number(req.body?.retention || 10),
        auth.companyId
      );
      logger.info('backup_created', {
        fileName: result.fileName,
        sizeBytes: result.sizeBytes,
        companyId: auth.companyId,
      });
      return res.status(201).json(result);
    } catch (err: any) {
      logger.error('backup_failed', { error: err?.message || String(err) });
      return res.status(500).json({ error: 'Backup failed' });
    }
  });

  router.get('/backups', requirePermission('admin:write'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    return res.json({ backups: listBackups(backupDir, auth.companyId) });
  });

  router.get('/backups/:fileName/download', requirePermission('admin:write'), async (req: Request, res: Response) => {
    const auth = req.auth!;
    const rawName = path.basename(String(req.params.fileName || ''));
    const isPgliteTar = /^pms-backup-[A-Za-z0-9._-]+\.tar$/.test(rawName);
    const tenantJsonPattern = new RegExp(
      `^pms-backup-company-${auth.companyId}-[A-Za-z0-9._-]+\\.json$`
    );
    const isOwnTenantJson = tenantJsonPattern.test(rawName);
    if (!isPgliteTar && !isOwnTenantJson) {
      return res.status(400).json({ error: 'Invalid backup filename' });
    }
    const targetPath = path.resolve(backupDir, rawName);
    if (!targetPath.startsWith(backupDir + path.sep) || !fs.existsSync(targetPath)) {
      return res.status(404).json({ error: 'Backup file not found' });
    }
    return res.download(targetPath, rawName);
  });

  return router;
}