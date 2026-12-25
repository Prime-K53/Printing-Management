import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { parsePositiveIntParam } from '../lib/params.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import {
  addExchangeAttachment,
  addExchangeTransportCost,
  approveSalesExchange,
  authorizeLateException,
  cancelSalesExchange,
  closeSalesExchange,
  completeReplacementProduction,
  createExchangeReason,
  createSalesExchange,
  ExchangeReportType,
  formatReportAsCsv,
  getSalesExchangeById,
  getSalesExchangeDashboard,
  getSalesExchangeReport,
  issueStationeryReplacement,
  listExchangeLookupOptions,
  listExchangeReasons,
  listSalesExchanges,
  recordExchangeReturn,
  recordPrintedDestruction,
  recordReplacementDelivery,
  recordStationeryInspection,
  rejectSalesExchange,
  startReplacementProduction,
  submitSalesExchange,
  updateExchangeReason,
  updatePendingSalesExchange,
} from '../services/salesExchangeService.ts';

const VALID_REPORT_TYPES = new Set<ExchangeReportType>([
  'register',
  'details',
  'by-product',
  'reasons',
  'by-customer',
  'destructions',
  'inspections',
  'production',
  'deliveries',
  'transport-costs',
]);

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const pgCode = (err as any)?.code;
  if (pgCode === '23505' || pgCode === '23514' || pgCode === '23001') {
    return res.status(409).json({ error: (err as any)?.message || 'Conflict', code: pgCode });
  }
  console.error('[Sales Exchange Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

export function createSalesExchangeRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  const requireOperational = (req: Request, res: Response, next: () => void) => {
    if (!req.auth || req.auth.role === 'Read-Only') {
      return res.status(403).json({ error: 'Read-only users cannot modify sales exchanges', code: 'FORBIDDEN' });
    }
    return next();
  };

  router.use(requireAuth, csrfProtection, rejectCrossCompanyParams);
  router.use('/sales-exchanges', requireEntitlement('sales.exchanges'));

  // Dashboard counts
  router.get('/sales-exchanges/dashboard', requirePermission('invoices:read'), async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const data = await db.withCompanyDb(companyId, tx => getSalesExchangeDashboard(tx, companyId), req.auth!.userId);
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Lookup options for cascading creation form
  router.get('/sales-exchanges/lookup', requirePermission('invoices:read'), async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const data = await db.withCompanyDb(
        companyId,
        tx =>
          listExchangeLookupOptions(tx, companyId, {
            customerId: req.query.customerId ? Number(req.query.customerId) : undefined,
            invoiceId: req.query.invoiceId ? Number(req.query.invoiceId) : undefined,
            deliveryNoteId: req.query.deliveryNoteId ? Number(req.query.deliveryNoteId) : undefined,
          }),
        req.auth!.userId
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Standard exchange reasons (admin-manageable)
  router.get('/sales-exchanges/reasons', requirePermission('invoices:read'), async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const includeInactive = req.query.includeInactive === 'true';
      const reasons = await db.withCompanyDb(
        companyId,
        tx => listExchangeReasons(tx, companyId, includeInactive),
        req.auth!.userId
      );
      return res.json({ reasons });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/sales-exchanges/reasons', requirePermission('companies:settings:write'), async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const reason = await db.withCompanyDb(
        companyId,
        tx => createExchangeReason(tx, companyId, toActor(req), req.body || {}),
        req.auth!.userId
      );
      return res.status(201).json({ reason });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.patch('/sales-exchanges/reasons/:id', requirePermission('companies:settings:write'), async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'reason id');
      const reason = await db.withCompanyDb(
        companyId,
        tx => updateExchangeReason(tx, companyId, toActor(req), id, req.body || {}),
        req.auth!.userId
      );
      return res.json({ reason });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Reports (10 reports + CSV export)
  router.get('/sales-exchanges/reports/:reportType', requirePermission('reports:read'), async (req, res) => {
    try {
      const reportType = String(req.params.reportType) as ExchangeReportType;
      if (!VALID_REPORT_TYPES.has(reportType)) {
        return res.status(400).json({ error: 'Invalid sales exchange report type' });
      }
      const companyId = req.auth!.companyId;
      const data = await db.withCompanyDb(
        companyId,
        tx =>
          getSalesExchangeReport(tx, companyId, reportType, {
            startDate: req.query.startDate ? String(req.query.startDate) : undefined,
            endDate: req.query.endDate ? String(req.query.endDate) : undefined,
            customerId: req.query.customerId ? Number(req.query.customerId) : undefined,
            productCategory: req.query.productCategory ? String(req.query.productCategory) : undefined,
          }),
        req.auth!.userId
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/sales-exchanges/reports/:reportType/export/csv', requirePermission('reports:export'), async (req, res) => {
    try {
      const reportType = String(req.params.reportType) as ExchangeReportType;
      if (!VALID_REPORT_TYPES.has(reportType)) {
        return res.status(400).json({ error: 'Invalid sales exchange report type' });
      }
      const companyId = req.auth!.companyId;
      const report = await db.withCompanyDb(
        companyId,
        tx =>
          getSalesExchangeReport(tx, companyId, reportType, {
            startDate: req.query.startDate ? String(req.query.startDate) : undefined,
            endDate: req.query.endDate ? String(req.query.endDate) : undefined,
          }),
        req.auth!.userId
      );
      const csv = formatReportAsCsv(report);
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="sales-exchange-${reportType}-${stamp}.csv"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(csv);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Register list
  router.get('/sales-exchanges', requirePermission('invoices:read'), async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const data = await db.withCompanyDb(
        companyId,
        tx =>
          listSalesExchanges(tx, companyId, {
            search: req.query.search ? String(req.query.search) : undefined,
            status: req.query.status ? String(req.query.status) : undefined,
            approvalStatus: req.query.approvalStatus ? String(req.query.approvalStatus) : undefined,
            productCategory: req.query.productCategory ? String(req.query.productCategory) : undefined,
            customerId: req.query.customerId ? Number(req.query.customerId) : undefined,
            isLate: req.query.isLate === 'true' ? true : req.query.isLate === 'false' ? false : undefined,
            startDate: req.query.startDate ? String(req.query.startDate) : undefined,
            endDate: req.query.endDate ? String(req.query.endDate) : undefined,
            limit: req.query.limit ? Number(req.query.limit) : undefined,
            offset: req.query.offset ? Number(req.query.offset) : undefined,
          }),
        req.auth!.userId
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Create exchange request
  router.post('/sales-exchanges', requirePermission('invoices:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const detail = await db.withCompanyDb(
        companyId,
        tx => createSalesExchange(tx, companyId, toActor(req), req.body || {}),
        req.auth!.userId
      );
      return res.status(201).json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Get single exchange detail
  router.get('/sales-exchanges/:id', requirePermission('invoices:read'), async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(companyId, tx => getSalesExchangeById(tx, companyId, id), req.auth!.userId);
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Edit pending request
  router.put('/sales-exchanges/:id', requirePermission('invoices:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => updatePendingSalesExchange(tx, companyId, toActor(req), id, req.body || {}),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Submit draft for approval
  router.post('/sales-exchanges/:id/submit', requirePermission('invoices:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => submitSalesExchange(tx, companyId, toActor(req), id),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Admin: Authorise late exception
  router.post('/sales-exchanges/:id/authorize-late', requirePermission('invoices:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => authorizeLateException(tx, companyId, toActor(req), id, String(req.body?.reason || '')),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Admin: Approve with mandatory return policy decision
  router.post('/sales-exchanges/:id/approve', requirePermission('invoices:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => approveSalesExchange(tx, companyId, toActor(req), id, req.body || {}),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Admin: Reject with mandatory reason
  router.post('/sales-exchanges/:id/reject', requirePermission('invoices:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => rejectSalesExchange(tx, companyId, toActor(req), id, String(req.body?.reason || '')),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Defective goods return receipt
  router.post('/sales-exchanges/:id/returns', requirePermission('delivery:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => recordExchangeReturn(tx, companyId, toActor(req), id, req.body || {}),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Stationery inspection
  router.post('/sales-exchanges/:id/inspections', requirePermission('inventory:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => recordStationeryInspection(tx, companyId, toActor(req), id, req.body || {}),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Printed product destruction (photos optional)
  router.post('/sales-exchanges/:id/destructions', requirePermission('printing:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => recordPrintedDestruction(tx, companyId, toActor(req), id, req.body || {}),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Printed replacement production start / complete
  router.post('/sales-exchanges/:id/production/start', requirePermission('printing:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => startReplacementProduction(tx, companyId, toActor(req), id, req.body || {}),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/sales-exchanges/:id/production/complete', requirePermission('printing:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => completeReplacementProduction(tx, companyId, toActor(req), id, req.body || {}),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Stationery replacement stock issue
  router.post('/sales-exchanges/:id/issue-stock', requirePermission('inventory:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => issueStationeryReplacement(tx, companyId, toActor(req), id, req.body || {}),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Replacement delivery
  router.post('/sales-exchanges/:id/deliveries', requirePermission('delivery:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => recordReplacementDelivery(tx, companyId, toActor(req), id, req.body || {}),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Internal exchange transport costs (NO Transport Reserve contribution)
  router.post('/sales-exchanges/:id/transport-costs', requirePermission('expenses:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => addExchangeTransportCost(tx, companyId, toActor(req), id, req.body || {}),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Optional attachments
  router.post('/sales-exchanges/:id/attachments', requirePermission('invoices:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => addExchangeAttachment(tx, companyId, toActor(req), id, req.body || {}),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Strict closure
  router.post('/sales-exchanges/:id/close', requirePermission('invoices:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => closeSalesExchange(tx, companyId, toActor(req), id, req.body?.closureNotes ?? null),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Cancellation
  router.post('/sales-exchanges/:id/cancel', requirePermission('invoices:read'), requireOperational, async (req, res) => {
    try {
      const companyId = req.auth!.companyId;
      const id = parsePositiveIntParam(req.params.id, 'exchange id');
      const detail = await db.withCompanyDb(
        companyId,
        tx => cancelSalesExchange(tx, companyId, toActor(req), id, String(req.body?.reason || '')),
        req.auth!.userId
      );
      return res.json(detail);
    } catch (err) {
      return handleError(res, err);
    }
  });

  return router;
}
