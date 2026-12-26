import { Router, type Request, type Response } from 'express';
import type { Transaction } from '@electric-sql/pglite';
import type { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { hasPermission } from '../permissions.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import * as intelService from '../services/customerIntelligenceService.ts';
import * as aiIntelService from '../services/aiCustomerIntelligenceService.ts';
import * as commsService from '../services/communicationsService.ts';

function parsePositiveInt(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function handleError(res: Response, err: unknown) {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const status = (err as any)?.statusCode || (err as any)?.status;
  if (status && status >= 400 && status < 500) {
    return res.status(status).json({ error: (err as any)?.message || 'Request failed' });
  }
  return res.status(500).json({ error: (err as Error)?.message || 'Internal server error' });
}

export function createCustomerIntelligenceRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  router.use('/customer-intelligence', requireAuth, csrfProtection, rejectCrossCompanyParams, requireEntitlement('ai.intelligence'));

  // ─── Portfolio Customer Intelligence Dashboard ──────────────────────
  router.get(
    '/customer-intelligence/dashboard',
    requirePermission('bi:read'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const includeCosts = hasPermission(auth.role, 'estimates:read_costs');
        const dateFrom = req.query.dateFrom ? String(req.query.dateFrom) : undefined;
        const dateTo = req.query.dateTo ? String(req.query.dateTo) : undefined;
        const inactiveDays = req.query.inactiveDays ? Number(req.query.inactiveDays) : undefined;
        const limit = req.query.limit ? Number(req.query.limit) : undefined;
        const offset = req.query.offset ? Number(req.query.offset) : undefined;
        const dashboard = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          intelService.getPortfolioIntelligenceDashboard(tx, auth.companyId, {
            dateFrom,
            dateTo,
            inactiveDays,
            includeCosts,
            limit,
            offset,
          })
        );
        return res.json(dashboard);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Customer 360 Consolidated Profile ──────────────────────────────
  router.get(
    '/customer-intelligence/customers/:customerId/360',
    requirePermission('customers:read'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const customerId = parsePositiveInt(req.params.customerId);
        if (!customerId) return res.status(400).json({ error: 'Valid customerId is required' });
        const includeCosts = hasPermission(auth.role, 'estimates:read_costs');
        const profile = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          intelService.getCustomer360Intelligence(tx, auth.companyId, customerId, {
            dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
            dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
            inactiveDays: req.query.inactiveDays ? Number(req.query.inactiveDays) : undefined,
            includeCosts,
          })
        );
        return res.json(profile);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Reproducible Intelligence Snapshots ────────────────────────────
  router.post(
    '/customer-intelligence/customers/:customerId/snapshot',
    requirePermission('customers:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const customerId = parsePositiveInt(req.params.customerId);
        if (!customerId) return res.status(400).json({ error: 'Valid customerId is required' });
        const includeCosts = hasPermission(auth.role, 'estimates:read_costs');
        const snapshot = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const intel = await intelService.getCustomer360Intelligence(tx, auth.companyId, customerId, {
            dateFrom: req.body?.dateFrom ? String(req.body.dateFrom) : undefined,
            dateTo: req.body?.dateTo ? String(req.body.dateTo) : undefined,
            inactiveDays: req.body?.inactiveDays ? Number(req.body.inactiveDays) : undefined,
            includeCosts,
          });
          return intelService.saveCustomerIntelligenceSnapshot(
            tx,
            auth.companyId,
            customerId,
            intel,
            auth.userId
          );
        });
        return res.status(201).json({ snapshot });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/customer-intelligence/customers/:customerId/snapshots',
    requirePermission('customers:read'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const customerId = parsePositiveInt(req.params.customerId);
        if (!customerId) return res.status(400).json({ error: 'Valid customerId is required' });
        const snapshots = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          intelService.listCustomerIntelligenceSnapshots(
            tx,
            auth.companyId,
            customerId,
            req.query.limit ? Number(req.query.limit) : 20
          )
        );
        return res.json({ snapshots });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Prime Intelligence: Customer Assistant ─────────────────────────
  router.post(
    '/customer-intelligence/customers/:customerId/assistant',
    requirePermission('ai:read'),
    requirePermission('customers:read'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const customerId = parsePositiveInt(req.params.customerId);
        if (!customerId) return res.status(400).json({ error: 'Valid customerId is required' });
        const includeCosts = hasPermission(auth.role, 'estimates:read_costs');
        const question = String(req.body?.question || '').slice(0, 600);
        const result = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          aiIntelService.askCustomerIntelligenceAssistant(tx, auth.companyId, auth.userId, customerId, question, {
            dateFrom: req.body?.dateFrom ? String(req.body.dateFrom) : undefined,
            dateTo: req.body?.dateTo ? String(req.body.dateTo) : undefined,
            inactiveDays: req.body?.inactiveDays ? Number(req.body.inactiveDays) : undefined,
            includeCosts,
          })
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Prime Intelligence: Management Summary ─────────────────────────
  router.post(
    '/customer-intelligence/management-summary',
    requirePermission('ai:read'),
    requirePermission('bi:read'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const includeCosts = hasPermission(auth.role, 'estimates:read_costs');
        const result = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          aiIntelService.askPortfolioManagementIntelligence(tx, auth.companyId, auth.userId, {
            question: req.body?.question ? String(req.body.question).slice(0, 600) : undefined,
            dateFrom: req.body?.dateFrom ? String(req.body.dateFrom) : undefined,
            dateTo: req.body?.dateTo ? String(req.body.dateTo) : undefined,
            inactiveDays: req.body?.inactiveDays ? Number(req.body.inactiveDays) : undefined,
            includeCosts,
          })
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Prime Intelligence: Sales Assistant Brief ──────────────────────
  router.get(
    '/customer-intelligence/sales-brief',
    requirePermission('customers:read'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const includeCosts = hasPermission(auth.role, 'estimates:read_costs');
        const brief = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          aiIntelService.generateSalesAssistantBrief(tx, auth.companyId, {
            dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
            dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
            inactiveDays: req.query.inactiveDays ? Number(req.query.inactiveDays) : undefined,
            includeCosts,
          })
        );
        return res.json(brief);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Follow-up Staff Assignees (Company-Scoped) ─────────────────────
  router.get(
    '/customer-intelligence/assignees',
    requirePermission('communications:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const assignees = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const r = await tx.query<{
            id: number;
            username: string;
            display_name: string | null;
            role: string;
          }>(
            `SELECT u.id, u.username, u.display_name, m.role
               FROM company_memberships m
               JOIN users u ON u.id = m.user_id
              WHERE m.company_id = $1
                AND COALESCE(m.is_active, TRUE) = TRUE
                AND COALESCE(u.is_active, TRUE) = TRUE
              ORDER BY COALESCE(u.display_name, u.username) ASC
              LIMIT 100`,
            [auth.companyId]
          );
          return r.rows.map(row => ({
            id: Number(row.id),
            username: row.username,
            displayName: row.display_name || row.username,
            role: row.role,
          }));
        });
        return res.json({ assignees });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Follow-up Integration (Reminders + Draft Message ONLY) ─────────
  // Always creates messages as DRAFT for human review; never auto-sends
  // predictive or promotional messages.
  router.post(
    '/customer-intelligence/customers/:customerId/follow-up',
    requirePermission('communications:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const customerId = parsePositiveInt(req.params.customerId);
        if (!customerId) return res.status(400).json({ error: 'Valid customerId is required' });
        const body = req.body || {};
        const title = String(body.title || '').trim();
        if (!title) return res.status(400).json({ error: 'Follow-up title is required' });

        const outcome = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const custRes = await tx.query<any>(
            `SELECT id, email, phone, COALESCE(do_not_contact, FALSE) AS do_not_contact
               FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
            [auth.companyId, customerId]
          );
          if (custRes.rows.length === 0) {
            throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
          }
          const cust = custRes.rows[0];

          const reminder = await commsService.createReminder(
            tx,
            auth.companyId,
            {
              customerId,
              title,
              description: body.description ? String(body.description) : null,
              category: body.category || 'follow_up',
              priority: body.priority || 'normal',
              dueDate: body.dueDate || new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10),
              assignedToUserId: parsePositiveInt(body.assignedToUserId),
              relatedEntityType: body.relatedEntityType || null,
              relatedEntityId: parsePositiveInt(body.relatedEntityId),
            },
            auth.userId
          );

          let draftMessage: commsService.CommunicationMessage | null = null;
          let messageBlockedReason: string | null = null;

          if (body.prepareDraft && body.messageBody) {
            const requestedChannel = (body.channel === 'email' || body.channel === 'sms' || body.channel === 'whatsapp'
              ? body.channel
              : cust.phone
              ? 'whatsapp'
              : 'email') as commsService.CommunicationChannel;
            const recipient = String(
              body.recipient || (requestedChannel === 'email' ? cust.email : cust.phone) || ''
            ).trim();
            const category = (body.messageCategory === 'marketing' ? 'marketing' : 'operational') as commsService.CommunicationCategory;

            if (!recipient) {
              messageBlockedReason = `Customer has no ${requestedChannel} recipient address configured.`;
            } else {
              const eligibility = await commsService.checkRecipientEligibility(tx, auth.companyId, {
                channel: requestedChannel,
                recipient,
                customerId,
                category,
              });
              if (!eligibility.allowed) {
                messageBlockedReason = eligibility.reason || `Blocked by consent/suppression (${eligibility.code}).`;
              } else {
                draftMessage = await commsService.queueMessage(tx, auth.companyId, {
                  channel: requestedChannel,
                  recipient,
                  subject: body.messageSubject || title,
                  body: String(body.messageBody),
                  category,
                  purpose: category === 'marketing' ? 'promotion' : 'follow_up',
                  customerId,
                  relatedReminderId: reminder.id,
                  status: 'draft', // Never auto-send predictive/AI-assisted follow-ups
                  idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : undefined,
                  aiGenerated: Boolean(body.aiGenerated),
                  createdBy: auth.userId,
                });
              }
            }
          }

          return { reminder, draftMessage, messageBlockedReason };
        });

        return res.status(201).json(outcome);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  return router;
}
