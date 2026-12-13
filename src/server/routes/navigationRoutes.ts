import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import type { Transaction } from '@electric-sql/pglite';
import * as notifService from '../services/notificationEngineService.ts';

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  console.error('[Navigation Route Error]', err);
  return res.status(500).json({ error: 'Navigation badge service error' });
}

/** Run one badge count query; a failing source yields null (client keeps its local fallback). */
async function safeCount(
  tx: Transaction,
  sql: string,
  params: unknown[]
): Promise<number | null> {
  try {
    const res = await tx.query<{ cnt: number }>(sql, params);
    const n = Number(res.rows[0]?.cnt ?? 0);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export function createNavigationRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(db);

  // Aggregate sidebar badge counts in one round trip so the client does not
  // derive them from possibly-paginated in-memory lists. Any source that
  // fails (missing table/feature) returns null and the client falls back.
  router.get(
    '/navigation/badges',
    requireAuth,
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const userId = req.auth!.userId;
        const badges = await db.withCompanyDb(companyId, async tx => {
          const [
            openInvoices,
            overdueInvoices,
            openBills,
            lowStock,
            readyExams,
            activeContracts,
            activeQuickJobs,
            pendingApprovals,
            pendingDeliveries,
            pendingCommunications,
          ] = await Promise.all([
            safeCount(
              tx,
              `SELECT COUNT(*)::int AS cnt FROM invoices
                WHERE company_id = $1 AND status NOT IN ('paid', 'voided', 'cancelled', 'written_off')`,
              [companyId]
            ),
            safeCount(
              tx,
              `SELECT COUNT(*)::int AS cnt FROM invoices
                WHERE company_id = $1
                  AND status NOT IN ('paid', 'voided', 'cancelled', 'written_off')
                  AND (status = 'overdue' OR (due_date < CURRENT_DATE AND balance_due > 0))`,
              [companyId]
            ),
            safeCount(
              tx,
              `SELECT COUNT(*)::int AS cnt FROM bills WHERE company_id = $1 AND status = 'open'`,
              [companyId]
            ),
            safeCount(
              tx,
              `SELECT COUNT(*)::int AS cnt FROM inventory_items
                WHERE company_id = $1 AND item_type = ANY($2::VARCHAR[]) AND on_hand <= reorder_point`,
              [companyId, ['raw_material', 'stationery']]
            ),
            safeCount(
              tx,
              `SELECT COUNT(*)::int AS cnt FROM exam_papers WHERE company_id = $1 AND status = 'completed'`,
              [companyId]
            ),
            safeCount(
              tx,
              `SELECT COUNT(*)::int AS cnt FROM printing_contracts WHERE company_id = $1 AND status = 'active'`,
              [companyId]
            ),
            safeCount(
              tx,
              `SELECT COUNT(*)::int AS cnt FROM printing_jobs
                WHERE company_id = $1 AND status IN ('queued', 'in_production', 'finishing', 'qc_pending')`,
              [companyId]
            ),
            safeCount(
              tx,
              `SELECT COUNT(*)::int AS cnt FROM approval_requests
                WHERE company_id = $1 AND status = 'pending'`,
              [companyId]
            ),
            safeCount(
              tx,
              `SELECT COUNT(*)::int AS cnt FROM delivery_notes
                WHERE company_id = $1 AND status IN ('prepared', 'in_transit', 'partial')`,
              [companyId]
            ),
            safeCount(
              tx,
              `SELECT COUNT(*)::int AS cnt FROM communications_messages
                WHERE company_id = $1 AND status IN ('queued', 'failed', 'undelivered')`,
              [companyId]
            ),
          ]);

          let unreadNotifications: number | null = null;
          try {
            const counts = await notifService.getUnreadNotificationCount(tx, companyId, userId);
            unreadNotifications = counts.unread;
          } catch {
            unreadNotifications = null;
          }

          return {
            openInvoices,
            overdueInvoices,
            openBills,
            lowStock,
            readyExams,
            activeContracts,
            activeQuickJobs,
            pendingApprovals,
            pendingDeliveries,
            pendingCommunications,
            unreadNotifications,
          };
        });
        return res.json({ badges });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  return router;
}
