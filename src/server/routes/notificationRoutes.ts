import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import { notifyTenantScheduler } from '../scheduler.ts';
import * as notifService from '../services/notificationEngineService.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function parsePositiveInt(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  console.error('[Notification Route Error]', err);
  return res.status(500).json({ error: 'Notification service error' });
}

export function createNotificationRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);
  router.use(['/notifications/rules', '/notifications/reconcile'], requireAuth, requireEntitlement('notifications.rules'));
  router.use(
    [
      '/notifications/customers',
      '/notifications/deliveries',
      '/notifications/:id/retry',
      '/notifications/:id/cancel',
    ],
    requireAuth,
    requireEntitlement('communications.messaging')
  );

  // All notification endpoints require authentication; mutations also enforce CSRF.
  router.get(
    '/notifications/unread-count',
    requireAuth,
    requirePermission('notifications:read'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const userId = req.auth!.userId;
        const counts = await db.withCompanyDb(companyId, tx =>
          notifService.getUnreadNotificationCount(tx, companyId, userId)
        );
        return res.json(counts);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/notifications/rules',
    requireAuth,
    requirePermission('notifications:read'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const rules = await db.withCompanyDb(companyId, tx =>
          notifService.listNotificationRules(tx, companyId)
        );
        return res.json({ rules });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.patch(
    '/notifications/rules/:id',
    requireAuth,
    csrfProtection,
    requirePermission('notifications:manage_rules'),
    async (req: Request, res: Response) => {
      try {
        const ruleId = parsePositiveInt(req.params.id);
        if (!ruleId) return res.status(400).json({ error: 'Invalid rule ID' });
        const companyId = req.auth!.companyId;
        const actor = toActor(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const updated = await db.withCompanyDb(companyId, tx =>
          notifService.updateNotificationRule(tx, companyId, actor, ruleId, {
            name: body.name,
            description: body.description,
            priority: body.priority,
            channel: body.channel,
            offsetDays: body.offsetDays !== undefined ? Number(body.offsetDays) : undefined,
            sendTimeLocal: body.sendTimeLocal,
            isEnabled: body.isEnabled !== undefined ? Boolean(body.isEnabled) : undefined,
            recipientStrategy: body.recipientStrategy,
            targetRoles: Array.isArray(body.targetRoles) ? body.targetRoles.map(String) : undefined,
            templateTitle: body.templateTitle,
            templateBody: body.templateBody,
            confirmProtectedOverride: body.confirmProtectedOverride === true,
          })
        );
        notifyTenantScheduler(companyId);
        return res.json({ rule: updated });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/notifications/reconcile',
    requireAuth,
    csrfProtection,
    requirePermission('notifications:manage_rules'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const processDue = req.body?.processDue === true;
        if (processDue) {
          const summary = await notifService.processDueNotificationsForCompany(db, companyId);
          notifyTenantScheduler(companyId);
          return res.json({ summary });
        }
        const actor = toActor(req);
        const result = await db.withCompanyDb(companyId, tx =>
          notifService.reconcileAllContractAssessments(tx, companyId, { actor })
        );
        notifyTenantScheduler(companyId);
        return res.json({ result });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/notifications/mark-all-read',
    requireAuth,
    csrfProtection,
    requirePermission('notifications:read'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const userId = req.auth!.userId;
        const marked = await db.withCompanyDb(companyId, tx =>
          notifService.markAllNotificationsRead(tx, companyId, userId)
        );
        return res.json({ marked });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/notifications/customers/:customerId/history',
    requireAuth,
    requirePermission('customers:read'),
    async (req: Request, res: Response) => {
      try {
        const customerId = parsePositiveInt(req.params.customerId);
        if (!customerId) return res.status(400).json({ error: 'Invalid customer ID' });
        const companyId = req.auth!.companyId;
        const limit = req.query.limit ? Number(req.query.limit) : 100;
        const history = await db.withCompanyDb(companyId, tx =>
          notifService.getCustomerCommunicationHistory(tx, companyId, customerId, limit)
        );
        return res.json({ history });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/notifications/deliveries/:deliveryId/opened',
    requireAuth,
    csrfProtection,
    requirePermission('notifications:write'),
    async (req: Request, res: Response) => {
      try {
        const deliveryId = parsePositiveInt(req.params.deliveryId);
        if (!deliveryId) return res.status(400).json({ error: 'Invalid delivery ID' });
        const companyId = req.auth!.companyId;
        const actor = toActor(req);
        const delivery = await db.withCompanyDb(companyId, tx =>
          notifService.transitionDeliveryLifecycle(tx, companyId, actor, deliveryId, 'opened')
        );
        return res.json({ delivery });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/notifications/deliveries/:deliveryId/confirm-sent',
    requireAuth,
    csrfProtection,
    requirePermission('notifications:write'),
    async (req: Request, res: Response) => {
      try {
        const deliveryId = parsePositiveInt(req.params.deliveryId);
        if (!deliveryId) return res.status(400).json({ error: 'Invalid delivery ID' });
        const companyId = req.auth!.companyId;
        const actor = toActor(req);
        const delivery = await db.withCompanyDb(companyId, tx =>
          notifService.transitionDeliveryLifecycle(tx, companyId, actor, deliveryId, 'user_confirmed_sent')
        );
        return res.json({ delivery });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/notifications/deliveries/:deliveryId/confirm-delivered',
    requireAuth,
    csrfProtection,
    requirePermission('notifications:write'),
    async (req: Request, res: Response) => {
      try {
        const deliveryId = parsePositiveInt(req.params.deliveryId);
        if (!deliveryId) return res.status(400).json({ error: 'Invalid delivery ID' });
        const companyId = req.auth!.companyId;
        const actor = toActor(req);
        const providerRef = typeof req.body?.providerRef === 'string' ? req.body.providerRef.slice(0, 160) : null;
        const delivery = await db.withCompanyDb(companyId, tx =>
          notifService.transitionDeliveryLifecycle(
            tx,
            companyId,
            actor,
            deliveryId,
            'confirmed_delivered',
            providerRef
          )
        );
        return res.json({ delivery });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/notifications',
    requireAuth,
    requirePermission('notifications:read'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const userId = req.auth!.userId;
        const result = await db.withCompanyDb(companyId, tx =>
          notifService.listNotifications(tx, companyId, userId, {
            status: typeof req.query.status === 'string' ? req.query.status : undefined,
            category: typeof req.query.category === 'string' ? req.query.category : undefined,
            priority: typeof req.query.priority === 'string' ? req.query.priority : undefined,
            channel: typeof req.query.channel === 'string' ? req.query.channel : undefined,
            unreadOnly: req.query.unreadOnly === 'true',
            failedOnly: req.query.failedOnly === 'true',
            customerId: parsePositiveInt(req.query.customerId) ?? undefined,
            contractId: parsePositiveInt(req.query.contractId) ?? undefined,
            assessmentId: parsePositiveInt(req.query.assessmentId) ?? undefined,
            search: typeof req.query.search === 'string' ? req.query.search : undefined,
            limit: req.query.limit ? Number(req.query.limit) : 50,
            offset: req.query.offset ? Number(req.query.offset) : 0,
          })
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/notifications/:id',
    requireAuth,
    requirePermission('notifications:read'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveInt(req.params.id);
        if (!id) return res.status(400).json({ error: 'Invalid notification ID' });
        const companyId = req.auth!.companyId;
        const userId = req.auth!.userId;
        const notification = await db.withCompanyDb(companyId, tx =>
          notifService.getNotificationDetail(tx, companyId, userId, id)
        );
        return res.json({ notification });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/notifications/:id/read',
    requireAuth,
    csrfProtection,
    requirePermission('notifications:read'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveInt(req.params.id);
        if (!id) return res.status(400).json({ error: 'Invalid notification ID' });
        const companyId = req.auth!.companyId;
        const userId = req.auth!.userId;
        await db.withCompanyDb(companyId, tx =>
          notifService.markNotificationRead(tx, companyId, userId, id)
        );
        return res.json({ ok: true, id, isRead: true });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/notifications/:id/unread',
    requireAuth,
    csrfProtection,
    requirePermission('notifications:read'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveInt(req.params.id);
        if (!id) return res.status(400).json({ error: 'Invalid notification ID' });
        const companyId = req.auth!.companyId;
        const userId = req.auth!.userId;
        await db.withCompanyDb(companyId, tx =>
          notifService.markNotificationUnread(tx, companyId, userId, id)
        );
        return res.json({ ok: true, id, isRead: false });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/notifications/:id/retry',
    requireAuth,
    csrfProtection,
    requirePermission('notifications:write'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveInt(req.params.id);
        if (!id) return res.status(400).json({ error: 'Invalid notification ID' });
        const companyId = req.auth!.companyId;
        const actor = toActor(req);
        const notification = await notifService.retryNotification(db, companyId, actor, id);
        notifyTenantScheduler(companyId);
        return res.json({ notification });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/notifications/:id/cancel',
    requireAuth,
    csrfProtection,
    requirePermission('notifications:write'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveInt(req.params.id);
        if (!id) return res.status(400).json({ error: 'Invalid notification ID' });
        const companyId = req.auth!.companyId;
        const actor = toActor(req);
        const reason = typeof req.body?.reason === 'string' ? req.body.reason : 'cancelled_by_user';
        const notification = await db.withCompanyDb(companyId, tx =>
          notifService.cancelNotificationById(tx, companyId, actor, id, reason)
        );
        return res.json({ notification });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  return router;
}
