import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import { Transaction } from '@electric-sql/pglite';
import { hasPermission } from '../permissions.ts';
import { getDeliveryNoteWorkspace } from '../services/extendedDocumentWorkspaceService.ts';
import * as deliveryService from '../services/deliveryService.ts';

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
  const msg = (err as any)?.message || 'Delivery service error';
  console.error('[Delivery Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

export function createDeliveryRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requireReadOrWrite, requirePermission, rejectCrossCompanyParams } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);
  router.use('/delivery', requireAuth, csrfProtection, rejectCrossCompanyParams, requireEntitlement('sales.orders_pod'));
  router.use('/delivery', requireReadOrWrite('delivery:read', 'delivery:write'));
  router.use('/delivery/notes/:id/gps', requireEntitlement('delivery.gps'));

  router.get('/delivery/vehicles', async (req: Request, res: Response) => {
    try { const auth = req.auth!; return res.json({ vehicles: await db.withCompanyDb(auth.companyId, (tx: Transaction) => deliveryService.listVehicles(tx, auth.companyId)) }); }
    catch (err) { return handleError(res, err); }
  });

  router.post('/delivery/vehicles', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try { const auth = req.auth!; if (!req.body?.registration) return res.status(400).json({ error: 'registration is required' });
      return res.status(201).json({ vehicle: await db.withCompanyDb(auth.companyId, (tx: Transaction) => deliveryService.createVehicle(tx, auth.companyId, req.body)) }); }
    catch (err) { return handleError(res, err); }
  });

  router.get('/delivery/drivers', async (req: Request, res: Response) => {
    try { const auth = req.auth!; return res.json({ drivers: await db.withCompanyDb(auth.companyId, (tx: Transaction) => deliveryService.listDrivers(tx, auth.companyId)) }); }
    catch (err) { return handleError(res, err); }
  });

  router.post('/delivery/drivers', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try { const auth = req.auth!; if (!req.body?.name || !req.body?.licenseNumber) return res.status(400).json({ error: 'name and licenseNumber are required' });
      return res.status(201).json({ driver: await db.withCompanyDb(auth.companyId, (tx: Transaction) => deliveryService.createDriver(tx, auth.companyId, req.body)) }); }
    catch (err) { return handleError(res, err); }
  });

  router.get('/delivery/schedules', async (req: Request, res: Response) => {
    try { const auth = req.auth!; return res.json({ schedules: await db.withCompanyDb(auth.companyId, (tx: Transaction) => deliveryService.listSchedules(tx, auth.companyId)) }); }
    catch (err) { return handleError(res, err); }
  });

  router.post('/delivery/schedules', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try { const auth = req.auth!; if (!req.body?.deliveryNoteId || !req.body?.scheduledDate) return res.status(400).json({ error: 'deliveryNoteId and scheduledDate are required' });
      return res.status(201).json({ schedule: await db.withCompanyDb(auth.companyId, (tx: Transaction) => deliveryService.createSchedule(tx, auth.companyId, req.body)) }); }
    catch (err) { return handleError(res, err); }
  });

  // ─── Delivery Notes ────────────────────────────────────────────────────────

  router.get('/delivery/notes', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      return res.json({ deliveryNotes: await db.withCompanyDb(auth.companyId, (tx: Transaction) => deliveryService.listDeliveryNotes(tx, auth.companyId)) });
    } catch (err) { return handleError(res, err); }
  });

  router.post('/delivery/notes', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      if (!req.body?.customerId || !req.body?.dispatchDate) return res.status(400).json({ error: 'customerId and dispatchDate are required' });
      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey;
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      const deliveryNote = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        deliveryService.createDeliveryNote(tx, auth.companyId, { ...req.body, idempotencyKey }, actor)
      );
      return res.status((deliveryNote as any).idempotentReplay ? 200 : 201).json({ deliveryNote });
    } catch (err) { return handleError(res, err); }
  });

  router.post('/delivery/notes/from-invoice', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const invoiceId = Number(req.body?.invoiceId);
      if (!Number.isInteger(invoiceId) || invoiceId <= 0) return res.status(400).json({ error: 'Valid invoiceId is required' });
      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey;
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      const deliveryNote = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        deliveryService.createDeliveryNoteFromInvoice(tx, auth.companyId, invoiceId, req.body || {}, actor, idempotencyKey)
      );
      return res.status((deliveryNote as any).idempotentReplay ? 200 : 201).json({ deliveryNote });
    } catch (err) { return handleError(res, err); }
  });

  router.post('/delivery/notes/from-sales-order', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const salesOrderId = Number(req.body?.salesOrderId);
      if (!Number.isInteger(salesOrderId) || salesOrderId <= 0) return res.status(400).json({ error: 'Valid salesOrderId is required' });
      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey;
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      const deliveryNote = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        deliveryService.createDeliveryNoteFromSalesOrder(tx, auth.companyId, salesOrderId, req.body || {}, actor, idempotencyKey)
      );
      return res.status((deliveryNote as any).idempotentReplay ? 200 : 201).json({ deliveryNote });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/delivery/notes/:id/workspace', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid delivery note id' });
      const workspace = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        getDeliveryNoteWorkspace(tx, auth.companyId, id, {
          canWrite: hasPermission(auth.role, 'delivery:write'),
          canAssign: hasPermission(auth.role, 'delivery:assign'),
          canCancelInTransit: hasPermission(auth.role, 'delivery:cancel_in_transit'),
          canOverrideGps: hasPermission(auth.role, 'delivery:override_gps'),
          canReadAudit: hasPermission(auth.role, 'audit:read'),
        })
      );
      return res.json({ workspace });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/delivery/notes/:id', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
      return res.json({ deliveryNote: await db.withCompanyDb(auth.companyId, (tx: Transaction) => deliveryService.getDeliveryNote(tx, auth.companyId, id)) });
    } catch (err) { return handleError(res, err); }
  });

  router.post('/delivery/notes/:id/assign', requirePermission('delivery:assign'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      return res.json({
        deliveryNote: await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          deliveryService.assignDriverAndVehicle(tx, auth.companyId, id, req.body || {}, actor)
        ),
      });
    } catch (err) { return handleError(res, err); }
  });

  router.post('/delivery/notes/:id/dispatch', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      return res.json({
        deliveryNote: await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          deliveryService.dispatchDeliveryNote(tx, auth.companyId, id, req.body || {}, actor)
        ),
      });
    } catch (err) { return handleError(res, err); }
  });

  router.post('/delivery/notes/:id/attempts', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      return res.status(201).json({
        deliveryNote: await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          deliveryService.recordDeliveryAttempt(tx, auth.companyId, id, req.body || {}, actor)
        ),
      });
    } catch (err) { return handleError(res, err); }
  });

  router.post('/delivery/notes/:id/gps', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      return res.status(201).json({
        deliveryNote: await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          deliveryService.recordTransitGps(tx, auth.companyId, id, req.body || {}, actor)
        ),
      });
    } catch (err) { return handleError(res, err); }
  });

  router.post('/delivery/notes/:id/deliver', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      return res.json({ deliveryNote: await db.withCompanyDb(auth.companyId, (tx: Transaction) => deliveryService.markDelivered(tx, auth.companyId, id, req.body || {}, actor)) });
    } catch (err) { return handleError(res, err); }
  });

  router.post('/delivery/notes/:id/cancel', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      return res.json({ deliveryNote: await db.withCompanyDb(auth.companyId, (tx: Transaction) => deliveryService.cancelDeliveryNote(tx, auth.companyId, id, req.body || {}, actor)) });
    } catch (err) { return handleError(res, err); }
  });

  // ─── Delivery Disputes ─────────────────────────────────────────────────────

  router.get('/delivery/disputes', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const status = req.query.status ? String(req.query.status) : undefined;
      const deliveryNoteId = req.query.deliveryNoteId ? Number(req.query.deliveryNoteId) : undefined;
      const customerId = req.query.customerId ? Number(req.query.customerId) : undefined;
      const branchId = req.query.branchId ? Number(req.query.branchId) : undefined;
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const disputes = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        deliveryService.listDeliveryDisputes(tx, auth.companyId, {
          status,
          deliveryNoteId,
          customerId,
          branchId,
          startDate,
          endDate,
        })
      );
      return res.json({ disputes });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/delivery/disputes/:disputeId/history', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const disputeId = Number(req.params.disputeId);
      if (!Number.isInteger(disputeId) || disputeId <= 0) return res.status(400).json({ error: 'Invalid dispute id' });
      const history = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        deliveryService.listDeliveryDisputeHistory(tx, auth.companyId, disputeId)
      );
      return res.json({ history });
    } catch (err) { return handleError(res, err); }
  });

  router.post('/delivery/notes/:id/disputes', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid delivery note id' });
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      const dispute = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        deliveryService.createDeliveryDispute(tx, auth.companyId, id, req.body || {}, actor)
      );
      return res.status(201).json({ dispute });
    } catch (err) { return handleError(res, err); }
  });

  router.patch('/delivery/disputes/:disputeId', requirePermission('delivery:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const disputeId = Number(req.params.disputeId);
      if (!Number.isInteger(disputeId) || disputeId <= 0) return res.status(400).json({ error: 'Invalid dispute id' });
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      const dispute = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        deliveryService.resolveDeliveryDispute(tx, auth.companyId, disputeId, req.body || {}, actor)
      );
      return res.json({ dispute });
    } catch (err) { return handleError(res, err); }
  });

  return router;
}