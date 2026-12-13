import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { processSyncOperationsBatch, SyncOperationRequest } from '../services/syncOpsService.ts';

export function createSyncRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);

  router.use('/sync', requireAuth, csrfProtection, rejectCrossCompanyParams);

  router.post('/sync/ops', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const body = req.body || {};
      const ops: SyncOperationRequest[] = Array.isArray(body.operations)
        ? body.operations
        : body.clientOpId && body.opType
        ? [body]
        : [];

      if (ops.length === 0) {
        return res.status(400).json({ error: 'operations array is required', code: 'EMPTY_SYNC_BATCH' });
      }
      if (ops.length > 50) {
        return res.status(400).json({ error: 'Maximum 50 operations allowed per sync batch', code: 'SYNC_BATCH_TOO_LARGE' });
      }

      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      const out = await processSyncOperationsBatch(db, auth.companyId, actor, ops);
      return res.json(out);
    } catch (err) {
      console.error('[Sync Route Error]', err);
      return res.status(500).json({ error: 'Internal server error' });
    }
  });

  return router;
}
