import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { hasPermission } from '../permissions.ts';
import { parsePositiveIntParam } from '../lib/params.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import { listAttachments } from '../services/documentsService.ts';
import {
  approveTransportExpense,
  createTransportExpense,
  createTransportExpenseCategory,
  exportTransportReserveReportExcel,
  getCustomerTransportReserveSummary,
  getTransportExpenseById,
  getTransportExpenseLinkOptions,
  getTransportReserveDashboard,
  getTransportReserveReconciliation,
  getTransportReserveReport,
  getTransportReserveSettings,
  listTransportExpenseCategories,
  listTransportExpenses,
  listTransportReserveLedger,
  recordManualFundEntry,
  rejectTransportExpense,
  TransportReserveReportType,
  updatePendingTransportExpense,
  updateTransportExpenseCategory,
  updateTransportReservePercentage,
} from '../services/transportReserveService.ts';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const VALID_REPORTS = new Set<TransportReserveReportType>([
  'fund-statement',
  'monthly-summary',
  'expense-details',
  'sales-contributions',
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
  console.error('[Transport Reserve Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

export function createTransportReserveRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  router.use(requireAuth, csrfProtection, rejectCrossCompanyParams);
  router.use('/transport-reserve', requireEntitlement('finance.transport_reserve'));

  // ── Dashboard & Summary ──────────────────────────────────────────────
  router.get(
    '/transport-reserve/dashboard',
    requirePermission('transport_reserve:read'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const data = await db.withCompanyDb(
          companyId,
          tx => getTransportReserveDashboard(tx, companyId),
          req.auth!.userId
        );
        return res.json(data);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Settings & Rate History ──────────────────────────────────────────
  router.get(
    '/transport-reserve/settings',
    requirePermission('transport_reserve:read'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const data = await db.withCompanyDb(
          companyId,
          tx => getTransportReserveSettings(tx, companyId),
          req.auth!.userId
        );
        return res.json(data);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.put(
    '/transport-reserve/settings',
    requirePermission('transport_reserve:manage'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const data = await db.withCompanyDb(
          companyId,
          tx => updateTransportReservePercentage(tx, companyId, toActor(req), req.body || {}),
          req.auth!.userId
        );
        return res.json(data);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Expense Categories ───────────────────────────────────────────────
  router.get(
    '/transport-reserve/categories',
    requirePermission('transport_reserve:read'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const includeInactive = req.query.includeInactive === 'true';
        const categories = await db.withCompanyDb(
          companyId,
          tx => listTransportExpenseCategories(tx, companyId, includeInactive),
          req.auth!.userId
        );
        return res.json({ categories });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/transport-reserve/categories',
    requirePermission('transport_reserve:manage'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const category = await db.withCompanyDb(
          companyId,
          tx => createTransportExpenseCategory(tx, companyId, toActor(req), req.body || {}),
          req.auth!.userId
        );
        return res.status(201).json({ category });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.patch(
    '/transport-reserve/categories/:id',
    requirePermission('transport_reserve:manage'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const id = parsePositiveIntParam(req.params.id, 'category id');
        const category = await db.withCompanyDb(
          companyId,
          tx => updateTransportExpenseCategory(tx, companyId, toActor(req), id, req.body || {}),
          req.auth!.userId
        );
        return res.json({ category });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Linkable ERP Entities for Transport Expenses ─────────────────────
  router.get(
    '/transport-reserve/expenses/link-options',
    requirePermission('transport_reserve:read'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const options = await db.withCompanyDb(
          companyId,
          tx => getTransportExpenseLinkOptions(tx, companyId),
          req.auth!.userId
        );
        return res.json(options);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Transport Expenses & Approval Workflow ───────────────────────────
  router.get(
    '/transport-reserve/expenses',
    requirePermission('transport_reserve:read'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const result = await db.withCompanyDb(
          companyId,
          tx =>
            listTransportExpenses(tx, companyId, {
              status: req.query.status ? String(req.query.status) : undefined,
              categoryId: req.query.categoryId ? Number(req.query.categoryId) : undefined,
              vendorId: req.query.vendorId ? Number(req.query.vendorId) : undefined,
              startDate: req.query.startDate ? String(req.query.startDate) : undefined,
              endDate: req.query.endDate ? String(req.query.endDate) : undefined,
              search: req.query.search ? String(req.query.search) : undefined,
              limit: req.query.limit ? Number(req.query.limit) : undefined,
              offset: req.query.offset ? Number(req.query.offset) : undefined,
            }),
          req.auth!.userId
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/transport-reserve/expenses/:id',
    requirePermission('transport_reserve:read'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const id = parsePositiveIntParam(req.params.id, 'expense id');
        const result = await db.withCompanyDb(
          companyId,
          async tx => {
            const expense = await getTransportExpenseById(tx, companyId, id);
            const attachments = await listAttachments(tx, companyId, {
              entityType: 'transport_expense',
              entityId: id,
            });
            return { expense, attachments };
          },
          req.auth!.userId
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/transport-reserve/expenses',
    requirePermission('transport_reserve:write'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const expense = await db.withCompanyDb(
          companyId,
          tx => createTransportExpense(tx, companyId, toActor(req), req.body || {}),
          req.auth!.userId
        );
        return res.status(201).json({ expense });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.put(
    '/transport-reserve/expenses/:id',
    requirePermission('transport_reserve:write'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const id = parsePositiveIntParam(req.params.id, 'expense id');
        const canManageAll = hasPermission(req.auth!.role, 'transport_reserve:manage');
        const expense = await db.withCompanyDb(
          companyId,
          tx =>
            updatePendingTransportExpense(tx, companyId, toActor(req), id, req.body || {}, {
              canManageAll,
            }),
          req.auth!.userId
        );
        return res.json({ expense });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/transport-reserve/expenses/:id/approve',
    requirePermission('transport_reserve:approve'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const id = parsePositiveIntParam(req.params.id, 'expense id');
        const result = await db.withCompanyDb(
          companyId,
          tx => approveTransportExpense(tx, companyId, toActor(req), id),
          req.auth!.userId
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/transport-reserve/expenses/:id/reject',
    requirePermission('transport_reserve:approve'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const id = parsePositiveIntParam(req.params.id, 'expense id');
        const expense = await db.withCompanyDb(
          companyId,
          tx => rejectTransportExpense(tx, companyId, toActor(req), id, req.body?.reason),
          req.auth!.userId
        );
        return res.json({ expense });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Fund Ledger & Manual Additions/Adjustments ───────────────────────
  router.get(
    '/transport-reserve/ledger',
    requirePermission('transport_reserve:read'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const result = await db.withCompanyDb(
          companyId,
          tx =>
            listTransportReserveLedger(tx, companyId, {
              startDate: req.query.startDate ? String(req.query.startDate) : undefined,
              endDate: req.query.endDate ? String(req.query.endDate) : undefined,
              txnType: req.query.txnType ? String(req.query.txnType) : undefined,
              direction: req.query.direction ? String(req.query.direction) : undefined,
              search: req.query.search ? String(req.query.search) : undefined,
              limit: req.query.limit ? Number(req.query.limit) : undefined,
              offset: req.query.offset ? Number(req.query.offset) : undefined,
            }),
          req.auth!.userId
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/transport-reserve/adjustments',
    requirePermission('transport_reserve:manage'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const result = await db.withCompanyDb(
          companyId,
          tx => recordManualFundEntry(tx, companyId, toActor(req), req.body || {}),
          req.auth!.userId
        );
        return res.status(201).json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Reports & Excel Exports ──────────────────────────────────────────
  router.get(
    '/transport-reserve/reports/:reportType',
    requirePermission('transport_reserve:read'),
    async (req: Request, res: Response) => {
      try {
        const reportType = String(req.params.reportType) as TransportReserveReportType;
        if (!VALID_REPORTS.has(reportType)) {
          return res.status(400).json({ error: 'Invalid transport reserve report type' });
        }
        const companyId = req.auth!.companyId;
        const data = await db.withCompanyDb(
          companyId,
          tx =>
            getTransportReserveReport(tx, companyId, reportType, {
              startDate: req.query.startDate ? String(req.query.startDate) : undefined,
              endDate: req.query.endDate ? String(req.query.endDate) : undefined,
              search: req.query.search ? String(req.query.search) : undefined,
              categoryId: req.query.categoryId ? Number(req.query.categoryId) : undefined,
              status: req.query.status ? String(req.query.status) : undefined,
              txnType: req.query.txnType ? String(req.query.txnType) : undefined,
              limit: req.query.limit ? Number(req.query.limit) : undefined,
              offset: req.query.offset ? Number(req.query.offset) : undefined,
            }),
          req.auth!.userId
        );
        return res.json(data);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/transport-reserve/reports/:reportType/export/excel',
    requirePermission('transport_reserve:read'),
    async (req: Request, res: Response) => {
      try {
        const reportType = String(req.params.reportType) as TransportReserveReportType;
        if (!VALID_REPORTS.has(reportType)) {
          return res.status(400).json({ error: 'Invalid transport reserve report type' });
        }
        const companyId = req.auth!.companyId;
        const buf = await db.withCompanyDb(
          companyId,
          tx =>
            exportTransportReserveReportExcel(tx, companyId, reportType, {
              startDate: req.query.startDate ? String(req.query.startDate) : undefined,
              endDate: req.query.endDate ? String(req.query.endDate) : undefined,
              search: req.query.search ? String(req.query.search) : undefined,
              categoryId: req.query.categoryId ? Number(req.query.categoryId) : undefined,
              status: req.query.status ? String(req.query.status) : undefined,
              txnType: req.query.txnType ? String(req.query.txnType) : undefined,
            }),
          req.auth!.userId
        );
        const stamp = new Date().toISOString().slice(0, 10);
        res.setHeader('Content-Type', XLSX_MIME);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="transport-reserve-${reportType}-${stamp}.xlsx"`
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        return res.send(buf);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Internal Customer Contribution Summary & Reconciliation ──────────
  router.get(
    '/transport-reserve/customers/:customerId/summary',
    requirePermission('transport_reserve:read'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const customerId = parsePositiveIntParam(req.params.customerId, 'customer id');
        const data = await db.withCompanyDb(
          companyId,
          tx => getCustomerTransportReserveSummary(tx, companyId, customerId),
          req.auth!.userId
        );
        return res.json(data);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/transport-reserve/reconciliation',
    requirePermission('transport_reserve:read'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const data = await db.withCompanyDb(
          companyId,
          tx =>
            getTransportReserveReconciliation(tx, companyId, {
              startDate: req.query.startDate ? String(req.query.startDate) : undefined,
              endDate: req.query.endDate ? String(req.query.endDate) : undefined,
              search: req.query.search ? String(req.query.search) : undefined,
              limit: req.query.limit ? Number(req.query.limit) : undefined,
              offset: req.query.offset ? Number(req.query.offset) : undefined,
            }),
          req.auth!.userId
        );
        return res.json(data);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  return router;
}
