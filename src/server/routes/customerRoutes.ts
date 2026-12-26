import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import { Transaction } from '@electric-sql/pglite';
import * as customerService from '../services/customerService.ts';
import * as crmService from '../services/crmService.ts';
import { parsePositiveIntParam } from '../lib/params.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  console.error('[Customer Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

export function createCustomerRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requireReadOrWrite, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  router.use('/customers', requireAuth, csrfProtection);
  router.use('/customers', requireReadOrWrite('customers:read', 'customers:write'));
  router.use(
    [
      '/customers/crm',
      '/customers/:id/center',
      '/customers/:id/timeline',
      '/customers/:id/school-summary',
      '/customers/:id/interactions',
      '/customers/:id/branches',
    ],
    requireEntitlement('sales.crm')
  );

  // ─── CRM Attention Queue & Customer Center 360 ──────────────────────

  router.get('/customers/crm/attention-queue', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const inactiveDays = req.query.inactiveDays ? Number(req.query.inactiveDays) : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      const items = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        crmService.getCrmAttentionQueue(tx, auth.companyId, { inactiveDays, limit })
      );
      return res.json({ items });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/customers/:id/center', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveIntParam(req.params.id, 'customer id');
      const inactiveDays = req.query.inactiveDays ? Number(req.query.inactiveDays) : undefined;
      const profile = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        crmService.getCustomerCenter360(tx, auth.companyId, customerId, { inactiveDays })
      );
      return res.json(profile);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/customers/:id/timeline', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveIntParam(req.params.id, 'customer id');
      const limit = req.query.limit ? Number(req.query.limit) : 60;
      const timeline = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        crmService.getCustomerTimeline(tx, auth.companyId, customerId, limit)
      );
      return res.json({ timeline });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/customers/:id/school-summary', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveIntParam(req.params.id, 'customer id');
      const summary = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        crmService.getSchoolInstitutionalSummary(tx, auth.companyId, customerId)
      );
      return res.json(summary);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/customers/:id/interactions', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveIntParam(req.params.id, 'customer id');
      const status = req.query.status ? String(req.query.status) : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      const interactions = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        crmService.listCustomerInteractions(tx, auth.companyId, customerId, { status, limit })
      );
      return res.json({ interactions });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/customers/:id/interactions', requirePermission('customers:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveIntParam(req.params.id, 'customer id');
      const interaction = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        crmService.createCustomerInteraction(tx, auth.companyId, toActor(req), customerId, req.body || {})
      );
      return res.status(201).json({ interaction });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.patch('/customers/:id/interactions/:interactionId', requirePermission('customers:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveIntParam(req.params.id, 'customer id');
      const interactionId = parsePositiveIntParam(req.params.interactionId, 'interaction id');
      const interaction = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        crmService.updateCustomerInteraction(tx, auth.companyId, toActor(req), customerId, interactionId, req.body || {})
      );
      return res.json({ interaction });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Contacts ───────────────────────────────────────────────────────

  router.get('/customers/:id/contacts', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveIntParam(req.params.id, 'customer id');
      const contacts = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        customerService.listContacts(tx, auth.companyId, customerId)
      );
      return res.json({ contacts });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/customers/:id/contacts', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveIntParam(req.params.id, 'customer id');
      const contact = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        customerService.createContact(tx, auth.companyId, customerId, req.body || {})
      );
      return res.status(201).json({ contact });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.patch('/customers/:id/contacts/:contactId', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const contactId = parsePositiveIntParam(req.params.contactId, 'contact id');
      const contact = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        customerService.updateContact(tx, auth.companyId, contactId, req.body || {})
      );
      return res.json({ contact });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.delete('/customers/:id/contacts/:contactId', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const contactId = parsePositiveIntParam(req.params.contactId, 'contact id');
      await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        customerService.deleteContact(tx, auth.companyId, contactId)
      );
      return res.json({ deleted: true });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Branches ────────────────────────────────────────────────────────

  router.get('/customers/:id/branches', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveIntParam(req.params.id, 'customer id');
      const includeInactive = String(req.query.includeInactive || '') === 'true';
      const branches = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        customerService.listBranches(tx, auth.companyId, customerId, includeInactive)
      );
      return res.json({ branches });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/customers/:id/branches', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerId = parsePositiveIntParam(req.params.id, 'customer id');
      const branch = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        customerService.createBranch(tx, auth.companyId, customerId, req.body || {})
      );
      return res.status(201).json({ branch });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.patch('/customers/:id/branches/:branchId', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const branchId = parsePositiveIntParam(req.params.branchId, 'branch id');
      const branch = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        customerService.updateBranch(tx, auth.companyId, branchId, req.body || {})
      );
      return res.json({ branch });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.delete('/customers/:id/branches/:branchId', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const branchId = parsePositiveIntParam(req.params.branchId, 'branch id');
      // Soft deactivate — the row is kept so historical documents still resolve.
      const branch = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        customerService.deactivateBranch(tx, auth.companyId, branchId)
      );
      return res.json({ deactivated: true, branch });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/customers/:id/branches/:branchId/reactivate', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const branchId = parsePositiveIntParam(req.params.branchId, 'branch id');
      const branch = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        customerService.reactivateBranch(tx, auth.companyId, branchId)
      );
      return res.json({ branch });
    } catch (err) {
      return handleError(res, err);
    }
  });

  return router;
}