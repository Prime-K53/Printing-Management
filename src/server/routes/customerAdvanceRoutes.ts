import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware, hasEntitlement, resolveCompanyEntitlements } from '../services/entitlements.ts';
import { parsePositiveIntParam } from '../lib/params.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import {
  AdvanceAllocationDestinationType,
  AdvanceReportType,
  allocateCustomerAdvance,
  allocateCustomerAdvanceToContract,
  BranchAccessScope,
  createCustomerAdvanceReceipt,
  decideAdvanceRefund,
  decideAdvanceTransfer,
  disburseAdvanceRefund,
  getAllocationSuggestionsForInvoice,
  getCustomerAdvanceDetails,
  getCustomerAdvanceOptions,
  getCustomerAdvanceReport,
  getCustomerAdvanceSummaryForCustomer,
  getCustomerAdvancesOverview,
  getCustomerAdvancesReconciliation,
  listAdvanceAuditEvents,
  listAdvanceRefunds,
  listAdvanceTransfers,
  listAllAdvanceAllocations,
  listCustomerAdvances,
  reallocateCustomerAdvance,
  requestAdvanceRefund,
  requestAdvanceTransfer,
  reverseAdvanceAllocation,
  reverseCustomerAdvanceReceipt,
} from '../services/customerAdvanceService.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function toBranchScope(req: Request): BranchAccessScope {
  return { allowedBranchIds: req.auth!.allowedBranchIds ?? null };
}

function parseOptionalPositiveInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return undefined;
  return n;
}

function readIdempotencyKey(req: Request): string | null {
  const hdr = req.headers['idempotency-key'];
  if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
  if (typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey.trim()) {
    return req.body.idempotencyKey.trim();
  }
  return null;
}

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const pgCode = (err as any)?.code;
  const msg = String((err as any)?.message || '');
  if (
    pgCode === '23505' ||
    pgCode === '23514' ||
    pgCode === '23001' ||
    msg.includes('CROSS_DEPARTMENT_TRANSFER_PROHIBITED') ||
    msg.includes('CUSTOMER_ADVANCE_IMMUTABLE') ||
    msg.includes('BRANCH_OWNERSHIP_MISMATCH') ||
    msg.includes('TRANSFER_IMMUTABLE') ||
    msg.includes('REFUND_IMMUTABLE') ||
    msg.includes('APPEND_ONLY_RECORD')
  ) {
    const status = msg.includes('CROSS_DEPARTMENT_TRANSFER_PROHIBITED') || msg.includes('BRANCH_OWNERSHIP_MISMATCH') ? 403 : 409;
    return res.status(status).json({ error: msg || 'Constraint conflict', code: pgCode || 'CONSTRAINT_ERROR' });
  }
  console.error('[Customer Advances Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

export function createCustomerAdvanceRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);
  const coreAdvanceGuard = requireEntitlement('customer_advances.core');
  const enterpriseAdvanceGuard = requireEntitlement('customer_advances.enterprise');
  const enterpriseAdvanceReportsGuard = requireEntitlement('customer_advances.reports');
  const silverSalesGuard = requireEntitlement('sales.core');

  router.use(requireAuth, csrfProtection, rejectCrossCompanyParams);

  // Diamond: maker-checker transfers and SoD refunds.
  // Note: Matrix F-B29 mentions Gold "manual refund" vs Diamond "full SoD transfer/refund workflow".
  // Because no separate non-SoD manual refund endpoint exists, /refunds remains default-deny
  // behind Diamond customer_advances.enterprise pending commercial sign-off.
  router.use(['/customer-advances/transfers', '/customer-advances/refunds'], enterpriseAdvanceGuard);

  // Tiered 10-report suite (Matrix F-I11):
  //   Silver: register, available
  //   Gold:   + customer_balances, ageing
  //   Diamond: remaining 6 reports (and unknown report types fail closed to Diamond)
  const silverAdvanceReports = new Set(['register', 'available']);
  const goldAdvanceReports = new Set(['customer_balances', 'ageing']);
  router.use('/customer-advances/reports/:reportType', (req: Request, res: Response, next) => {
    const reportType = String(req.params.reportType || '').trim().toLowerCase();
    if (silverAdvanceReports.has(reportType)) {
      return silverSalesGuard(req, res, next);
    }
    if (goldAdvanceReports.has(reportType)) {
      return coreAdvanceGuard(req, res, next);
    }
    return enterpriseAdvanceReportsGuard(req, res, next);
  });

  // Gold-only advanced Customer Advances mutations (reversals, reallocations, contract funding).
  router.use(
    [
      '/customer-advances/:id/allocate-contract',
      '/customer-advances/:id/reallocate',
      '/customer-advances/:id/reverse',
      '/customer-advances/allocations/:allocationId/reverse',
    ],
    coreAdvanceGuard
  );

  // Silver limited Customer Advances reads & basic actions require sales.core;
  // Universal (deliberately NOT gated): GET /customer-advances/reconciliation (GL 2320 integrity)
  // and GET /customer-advances/:id/audit (immutable audit trail).
  router.use('/customer-advances', (req: Request, res: Response, next) => {
    const p = req.path.toLowerCase();
    if (p === '/reconciliation' || /^\/\d+\/audit$/.test(p) || p.startsWith('/reports/')) {
      return next();
    }
    return silverSalesGuard(req, res, next);
  });

  // ── Overview KPIs ──────────────────────────────────────────────────────────
  router.get(
    '/customer-advances/overview',
    requirePermission('customer_advances:view'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const data = await db.withCompanyDb(
          companyId,
          tx =>
            getCustomerAdvancesOverview(
              tx,
              companyId,
              {
                customerId: parseOptionalPositiveInt(req.query.customerId),
                branchId: parseOptionalPositiveInt(req.query.branchId),
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.json(data);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Form options (customers, branches, eligible quotes/SOs, open invoices, accounts)
  router.get(
    '/customer-advances/options',
    requirePermission('customer_advances:view'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const data = await db.withCompanyDb(
          companyId,
          tx =>
            getCustomerAdvanceOptions(
              tx,
              companyId,
              parseOptionalPositiveInt(req.query.customerId),
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.json(data);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Reconciliation (subledger vs GL liability) ─────────────────────────────
  router.get(
    '/customer-advances/reconciliation',
    requirePermission('customer_advances:reconcile'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const data = await db.withCompanyDb(
          companyId,
          tx => getCustomerAdvancesReconciliation(tx, companyId, toActor(req), toBranchScope(req)),
          req.auth!.userId
        );
        return res.json(data);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Allocations & Suggestions ──────────────────────────────────────────────
  router.get(
    '/customer-advances/allocations',
    requirePermission('customer_advances:view'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const rawDest = typeof req.query.destinationType === 'string' ? req.query.destinationType : undefined;
        const destinationType: AdvanceAllocationDestinationType | undefined =
          rawDest === 'invoice' || rawDest === 'printing_contract' ? rawDest : undefined;
        const allocations = await db.withCompanyDb(
          companyId,
          tx =>
            listAllAdvanceAllocations(
              tx,
              companyId,
              {
                customerId: parseOptionalPositiveInt(req.query.customerId),
                invoiceId: parseOptionalPositiveInt(req.query.invoiceId),
                contractId: parseOptionalPositiveInt(req.query.contractId),
                destinationType,
                advanceId: parseOptionalPositiveInt(req.query.advanceId),
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.json({ allocations });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/customer-advances/suggestions/:invoiceId',
    requirePermission('customer_advances:view'),
    async (req: Request, res: Response) => {
      try {
        const invoiceId = parsePositiveIntParam(req.params.invoiceId, 'invoiceId');
        const companyId = req.auth!.companyId;
        const data = await db.withCompanyDb(
          companyId,
          tx => getAllocationSuggestionsForInvoice(tx, companyId, invoiceId, toBranchScope(req)),
          req.auth!.userId
        );
        return res.json(data);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Transfers (same-department controlled transfers) ───────────────────────
  router.get(
    '/customer-advances/transfers',
    requirePermission('customer_advances:view'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const transfers = await db.withCompanyDb(
          companyId,
          tx =>
            listAdvanceTransfers(
              tx,
              companyId,
              {
                status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
                advanceId: parseOptionalPositiveInt(req.query.advanceId),
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.json({ transfers });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-advances/transfers',
    requirePermission('customer_advances:request_transfers'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const transfer = await db.withCompanyDb(
          companyId,
          tx =>
            requestAdvanceTransfer(
              tx,
              companyId,
              toActor(req),
              {
                advanceId: Number(req.body?.advanceId),
                sourceDocType: req.body?.sourceDocType,
                sourceDocId: req.body?.sourceDocId ?? null,
                destDocType: req.body?.destDocType,
                destDocId: Number(req.body?.destDocId),
                amount: req.body?.amount,
                reason: req.body?.reason,
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.status(201).json({ transfer });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-advances/transfers/:id/approve',
    requirePermission('customer_advances:approve_transfers'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveIntParam(req.params.id, 'transferId');
        const companyId = req.auth!.companyId;
        const transfer = await db.withCompanyDb(
          companyId,
          tx => decideAdvanceTransfer(tx, companyId, toActor(req), id, 'approve', req.body?.note, toBranchScope(req)),
          req.auth!.userId
        );
        return res.json({ transfer });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-advances/transfers/:id/reject',
    requirePermission('customer_advances:approve_transfers'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveIntParam(req.params.id, 'transferId');
        const companyId = req.auth!.companyId;
        const transfer = await db.withCompanyDb(
          companyId,
          tx => decideAdvanceTransfer(tx, companyId, toActor(req), id, 'reject', req.body?.note, toBranchScope(req)),
          req.auth!.userId
        );
        return res.json({ transfer });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Refunds (request -> approve -> disburse) ───────────────────────────────
  router.get(
    '/customer-advances/refunds',
    requirePermission('customer_advances:view'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const refunds = await db.withCompanyDb(
          companyId,
          tx =>
            listAdvanceRefunds(
              tx,
              companyId,
              {
                status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
                advanceId: parseOptionalPositiveInt(req.query.advanceId),
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.json({ refunds });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-advances/refunds',
    requirePermission('customer_advances:request_refunds'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const refund = await db.withCompanyDb(
          companyId,
          tx =>
            requestAdvanceRefund(
              tx,
              companyId,
              toActor(req),
              {
                advanceId: Number(req.body?.advanceId),
                amount: req.body?.amount,
                reason: req.body?.reason,
                paymentMethod: req.body?.paymentMethod ?? null,
                supportingEvidenceNote: req.body?.supportingEvidenceNote ?? null,
                supportingEvidenceUrl: req.body?.supportingEvidenceUrl ?? null,
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.status(201).json({ refund });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-advances/refunds/:id/approve',
    requirePermission('customer_advances:approve_refunds'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveIntParam(req.params.id, 'refundId');
        const companyId = req.auth!.companyId;
        const refund = await db.withCompanyDb(
          companyId,
          tx => decideAdvanceRefund(tx, companyId, toActor(req), id, 'approve', req.body?.note, toBranchScope(req)),
          req.auth!.userId
        );
        return res.json({ refund });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-advances/refunds/:id/reject',
    requirePermission('customer_advances:approve_refunds'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveIntParam(req.params.id, 'refundId');
        const companyId = req.auth!.companyId;
        const refund = await db.withCompanyDb(
          companyId,
          tx => decideAdvanceRefund(tx, companyId, toActor(req), id, 'reject', req.body?.note, toBranchScope(req)),
          req.auth!.userId
        );
        return res.json({ refund });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-advances/refunds/:id/disburse',
    requirePermission('customer_advances:disburse_refunds'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveIntParam(req.params.id, 'refundId');
        const companyId = req.auth!.companyId;
        const refund = await db.withCompanyDb(
          companyId,
          tx =>
            disburseAdvanceRefund(
              tx,
              companyId,
              toActor(req),
              id,
              {
                payoutAccountId: Number(req.body?.payoutAccountId),
                paymentMethod: req.body?.paymentMethod,
                disbursementDate: req.body?.disbursementDate,
                referenceNumber: req.body?.referenceNumber ?? null,
                supportingEvidenceNote: req.body?.supportingEvidenceNote ?? null,
                supportingEvidenceUrl: req.body?.supportingEvidenceUrl ?? null,
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.json({ refund });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Customer Account Summary (for Customer Center integration) ─────────────
  router.get(
    '/customer-advances/customer/:customerId/summary',
    requirePermission('customer_advances:view'),
    async (req: Request, res: Response) => {
      try {
        const customerId = parsePositiveIntParam(req.params.customerId, 'customerId');
        const companyId = req.auth!.companyId;
        const data = await db.withCompanyDb(
          companyId,
          tx => getCustomerAdvanceSummaryForCustomer(tx, companyId, customerId, toBranchScope(req)),
          req.auth!.userId
        );
        return res.json(data);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Reporting Suite (10 reconciled reports) ────────────────────────────────
  router.get(
    '/customer-advances/reports/:reportType',
    requirePermission('customer_advances:view_reports'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const reportType = String(req.params.reportType || '').trim() as AdvanceReportType;
        const data = await db.withCompanyDb(
          companyId,
          tx =>
            getCustomerAdvanceReport(
              tx,
              companyId,
              toActor(req),
              reportType,
              {
                startDate: typeof req.query.startDate === 'string' && req.query.startDate ? req.query.startDate : undefined,
                endDate: typeof req.query.endDate === 'string' && req.query.endDate ? req.query.endDate : undefined,
                customerId: parseOptionalPositiveInt(req.query.customerId),
                status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
                paymentMethod: typeof req.query.paymentMethod === 'string' && req.query.paymentMethod ? req.query.paymentMethod : undefined,
                depositToAccountId: parseOptionalPositiveInt(req.query.depositToAccountId),
                allocationStatus: typeof req.query.allocationStatus === 'string' && req.query.allocationStatus ? req.query.allocationStatus : undefined,
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.json(data);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Controlled Single Allocation Reversal ──────────────────────────────────
  router.post(
    '/customer-advances/allocations/:allocationId/reverse',
    requirePermission('customer_advances:reverse_allocations'),
    async (req: Request, res: Response) => {
      try {
        const allocationId = parsePositiveIntParam(req.params.allocationId, 'allocationId');
        const companyId = req.auth!.companyId;
        const result = await db.withCompanyDb(
          companyId,
          tx =>
            reverseAdvanceAllocation(
              tx,
              companyId,
              toActor(req),
              {
                allocationId,
                reason: req.body?.reason,
                idempotencyKey: readIdempotencyKey(req),
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ── Advance Receipts CRUD (create / list / detail / allocate / reverse) ────
  router.get(
    '/customer-advances',
    requirePermission('customer_advances:view'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const advances = await db.withCompanyDb(
          companyId,
          tx =>
            listCustomerAdvances(
              tx,
              companyId,
              {
                customerId: parseOptionalPositiveInt(req.query.customerId),
                branchId: parseOptionalPositiveInt(req.query.branchId),
                status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
                sourceType: typeof req.query.sourceType === 'string' && req.query.sourceType ? req.query.sourceType : undefined,
                search: typeof req.query.search === 'string' ? req.query.search : undefined,
                startDate: typeof req.query.startDate === 'string' && req.query.startDate ? req.query.startDate : undefined,
                endDate: typeof req.query.endDate === 'string' && req.query.endDate ? req.query.endDate : undefined,
                paymentMethod: typeof req.query.paymentMethod === 'string' && req.query.paymentMethod ? req.query.paymentMethod : undefined,
                depositToAccountId: parseOptionalPositiveInt(req.query.depositToAccountId),
                allocationStatus: typeof req.query.allocationStatus === 'string' && req.query.allocationStatus ? req.query.allocationStatus : undefined,
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.json({ advances });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-advances',
    requirePermission('customer_advances:create'),
    async (req: Request, res: Response) => {
      try {
        const companyId = req.auth!.companyId;
        const sourceType = req.body?.sourceType || 'unallocated';
        const relatedContractId = parseOptionalPositiveInt(req.body?.relatedContractId) ?? null;
        if (sourceType === 'printing_contract' || relatedContractId !== null) {
          const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, companyId));
          if (!hasEntitlement(ent, 'customer_advances.core')) {
            return res.status(403).json({
              error: 'Your current subscription plan does not include customer_advances.core.',
              code: 'ENTITLEMENT_REQUIRED',
              feature: 'customer_advances.core',
              planSlug: ent.planSlug,
            });
          }
        }
        const result = await db.withCompanyDb(
          companyId,
          tx =>
            createCustomerAdvanceReceipt(
              tx,
              companyId,
              toActor(req),
              {
                customerId: Number(req.body?.customerId),
                receivingBranchId: req.body?.receivingBranchId ? Number(req.body.receivingBranchId) : null,
                sourceType: req.body?.sourceType || 'unallocated',
                sourceId: req.body?.sourceId ? Number(req.body.sourceId) : null,
                paymentDate: req.body?.paymentDate,
                paymentMethod: req.body?.paymentMethod,
                referenceNumber: req.body?.referenceNumber ?? null,
                depositToAccountId: Number(req.body?.depositToAccountId),
                amount: req.body?.amount,
                supportingEvidenceNote: req.body?.supportingEvidenceNote ?? null,
                supportingEvidenceUrl: req.body?.supportingEvidenceUrl ?? null,
                externalPaymentReference: req.body?.externalPaymentReference ?? null,
                description: req.body?.description ?? null,
                relatedQuoteId: parseOptionalPositiveInt(req.body?.relatedQuoteId) ?? null,
                relatedSalesOrderId: parseOptionalPositiveInt(req.body?.relatedSalesOrderId) ?? null,
                relatedContractId: parseOptionalPositiveInt(req.body?.relatedContractId) ?? null,
                relatedPrintingJobId: parseOptionalPositiveInt(req.body?.relatedPrintingJobId) ?? null,
                relatedInvoiceId: parseOptionalPositiveInt(req.body?.relatedInvoiceId) ?? null,
                memo: req.body?.memo ?? null,
                idempotencyKey: readIdempotencyKey(req),
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.status(201).json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/customer-advances/:id',
    requirePermission('customer_advances:view'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveIntParam(req.params.id, 'advanceId');
        const companyId = req.auth!.companyId;
        const data = await db.withCompanyDb(
          companyId,
          tx => getCustomerAdvanceDetails(tx, companyId, id, toBranchScope(req)),
          req.auth!.userId
        );
        return res.json(data);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-advances/:id/allocate',
    requirePermission('customer_advances:allocate'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveIntParam(req.params.id, 'advanceId');
        const companyId = req.auth!.companyId;
        const allocations = Array.isArray(req.body?.allocations) ? req.body.allocations : [];
        if (allocations.length > 1) {
          const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, companyId));
          if (!hasEntitlement(ent, 'customer_advances.core')) {
            return res.status(403).json({
              error: 'Your current subscription plan does not include customer_advances.core.',
              code: 'ENTITLEMENT_REQUIRED',
              feature: 'customer_advances.core',
              planSlug: ent.planSlug,
            });
          }
        }
        const result = await db.withCompanyDb(
          companyId,
          tx =>
            allocateCustomerAdvance(
              tx,
              companyId,
              toActor(req),
              {
                advanceId: id,
                allocations: req.body?.allocations,
                reason: req.body?.reason ?? null,
                idempotencyKey: readIdempotencyKey(req),
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-advances/:id/allocate-contract',
    requirePermission('customer_advances:allocate'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveIntParam(req.params.id, 'advanceId');
        const companyId = req.auth!.companyId;
        const result = await db.withCompanyDb(
          companyId,
          tx =>
            allocateCustomerAdvanceToContract(
              tx,
              companyId,
              toActor(req),
              {
                advanceId: id,
                contractId: Number(req.body?.contractId),
                amount: req.body?.amount,
                purpose: req.body?.purpose === 'topup' ? 'topup' : 'funding',
                sourceDocType: req.body?.sourceDocType ?? null,
                sourceDocId: req.body?.sourceDocId != null ? Number(req.body.sourceDocId) : null,
                reason: req.body?.reason ?? null,
                idempotencyKey: readIdempotencyKey(req),
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.status(result.idempotentReplay ? 200 : 201).json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get(
    '/customer-advances/:id/audit',
    requirePermission('customer_advances:view_audit'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveIntParam(req.params.id, 'advanceId');
        const companyId = req.auth!.companyId;
        const events = await db.withCompanyDb(
          companyId,
          tx => listAdvanceAuditEvents(tx, companyId, id, toBranchScope(req)),
          req.auth!.userId
        );
        return res.json({ events });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-advances/:id/reallocate',
    requirePermission('customer_advances:reverse_allocations'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveIntParam(req.params.id, 'advanceId');
        const companyId = req.auth!.companyId;
        const result = await db.withCompanyDb(
          companyId,
          tx =>
            reallocateCustomerAdvance(
              tx,
              companyId,
              toActor(req),
              {
                advanceId: id,
                reverseAllocationId: Number(req.body?.reverseAllocationId),
                allocations: req.body?.allocations,
                reason: req.body?.reason,
                idempotencyKey: readIdempotencyKey(req),
              },
              toBranchScope(req)
            ),
          req.auth!.userId
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/customer-advances/:id/reverse',
    requirePermission('customer_advances:create'),
    async (req: Request, res: Response) => {
      try {
        const id = parsePositiveIntParam(req.params.id, 'advanceId');
        const companyId = req.auth!.companyId;
        const result = await db.withCompanyDb(
          companyId,
          tx => reverseCustomerAdvanceReceipt(tx, companyId, toActor(req), id, req.body?.reason, toBranchScope(req)),
          req.auth!.userId
        );
        return res.json(result);
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  return router;
}
