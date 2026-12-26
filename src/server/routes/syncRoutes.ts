import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { processSyncOperationsBatch, SyncOperationRequest } from '../services/syncOpsService.ts';
import {
  buildOfflineSnapshot,
  OfflineBatchOperation,
  processOfflineSyncBatch,
} from '../services/offlineSyncService.ts';

export function createSyncRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);
  router.use('/sync', requireAuth, csrfProtection, rejectCrossCompanyParams);
  router.use('/sync/snapshot', requireEntitlement('sales.orders_pod'));
  router.use(['/sync/batch', '/sync/ops'], requireEntitlement('delivery.gps'));

  // Lightweight reachability probe so clients never trust navigator.onLine alone.
  // Returns zero tenant or account information.
  router.get('/sync/ping', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, serverTime: new Date().toISOString() });
  });

  // Incremental, tenant-isolated, RBAC-scoped offline hydration snapshot.
  router.get('/sync/snapshot', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const since = typeof req.query.since === 'string' ? req.query.since : null;
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      const snapshot = await buildOfflineSnapshot(db, auth.companyId, actor, since);
      res.setHeader('Cache-Control', 'no-store');
      return res.json(snapshot);
    } catch (err) {
      console.error('[Sync Snapshot Error]', err);
      return res.status(500).json({ error: 'Internal server error' });
    }
  });

  // Generic offline-first batch sync with idempotency, temp ID resolution, and
  // optimistic concurrency / three-way field-level conflict handling.
  router.post('/sync/batch', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const body = req.body || {};
      const ops: OfflineBatchOperation[] = Array.isArray(body.operations) ? body.operations : [];
      if (ops.length === 0) {
        return res.status(400).json({ error: 'operations array is required', code: 'EMPTY_SYNC_BATCH' });
      }
      if (ops.length > 50) {
        return res.status(400).json({ error: 'Maximum 50 operations allowed per sync batch', code: 'SYNC_BATCH_TOO_LARGE' });
      }
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      const out = await processOfflineSyncBatch(db, auth.companyId, actor, ops);
      return res.json(out);
    } catch (err) {
      console.error('[Sync Batch Error]', err);
      return res.status(500).json({ error: 'Internal server error' });
    }
  });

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
