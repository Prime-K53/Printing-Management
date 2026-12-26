import { Router, Request, Response } from 'express';
import { writeAuditLog } from '../audit.ts';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { hasPermission } from '../permissions.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import { getInvoiceWorkspace } from '../services/invoiceDetailService.ts';
import { getReceiptWorkspace, getSalesOrderWorkspace } from '../services/documentWorkspaceService.ts';
import { getCreditMemoWorkspace, getWorkOrderWorkspace } from '../services/extendedDocumentWorkspaceService.ts';
import {
  parseDecimal6,
  parsePaginationParams,
  checkRouteIdempotency,
  saveRouteIdempotency,
  checkCustomerBalanceReconciliation,
  recalculateCustomerBalance,
} from '../services/commercialHelpers.ts';
import { getCommercialHealth } from '../services/commercialHealthService.ts';
import { computeDocumentDiscountsAndTotals } from '../services/discountMath.ts';
import { getCustomerReferralEligibility } from '../services/invoiceReferralService.ts';
import { parseDecimal4 } from '../lib/decimal.ts';
import { notifyTenantScheduler } from '../scheduler.ts';
import {
  listCustomerSegments,
  listPriceLists,
  previewReorderPriceChanges,
  resolveItemPrice,
} from '../services/pricingEngineService.ts';
import type { Transaction } from '@electric-sql/pglite';
import {
  consumeApprovalRequest,
  evaluateApprovalGate,
  sumLineAmounts4,
} from '../services/approvalService.ts';
import {
  cancelSalesOrder,
  cancelSalesOrderWithCreditAndReturn,
  completeAndInvoiceSalesOrder,
  completeSalesOrderFulfilment,
  confirmSalesOrder,
  getSalesOrderById,
  listFulfillmentInvoiceCandidates,
  listSalesOrders,
  listSalesOrdersPaginated,
  setSalesOrderLinePreDeliveryAllowed,
} from '../services/salesOrderService.ts';
import { completeWorkOrderFinishedGoods, listWorkOrders, updateWorkOrderStatus } from '../services/workOrderService.ts';
import {
  applyCreditMemoToInvoice,
  applyUnappliedPaymentToInvoice,
  approveEstimate,
  convertEstimateToInvoice,
  convertEstimateToSalesOrder,
  createCreditMemo,
  createCustomer,
  createEstimate,
  createInvoiceFromFulfillment,
  createInvoiceOrSalesReceipt,
  createRecurringInvoice,
  createResellerPermit,
  deleteRecurringInvoice,
  dispatchInvoiceReminder,
  processDueReminders,
  createReminderRule,
  deleteReminderRule,
  generateCustomerStatement,
  getArAgingReport,
  getCustomerCreditProfile,
  getInvoiceById,
  getInvoiceDefaults,
  listCommunicationsAndReminders,
  listCreditMemos,
  listCustomerStatements,
  listCustomers,
  listCustomersPaginated,
  listEstimates,
  listInvoices,
  listInvoicesPaginated,
  listPayments,
  listPaymentTerms,
  listRecurringInvoiceRuns,
  listRecurringInvoices,
  listResellerPermits,
  listUnappliedPayments,
  pauseRecurringInvoice,
  recordCustomerPayment,
  rejectEstimate,
  resumeRecurringInvoice,
  reverseCreditMemoApplication,
  runDueRecurringInvoices,
  sendCustomerStatement,
  updateCustomer,
  updateRecurringInvoice,
  voidCreditMemo,
  voidCustomerPayment,
  voidInvoice,
  applyDepositToInvoice,
  writeOffInvoiceBalance,
  toggleInvoiceDispute,
} from '../services/salesService.ts';
import {
  checkCustomerAccess,
  createDepartment,
  getSchoolConsolidated,
  getSchoolConsolidatedStatement,
  listDepartments,
} from '../services/customerCenterService.ts';
import {
  listFxRevaluationRuns,
  postFxRevaluation,
  previewFxRevaluation,
} from '../services/fxRevaluationService.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function handleSalesError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const pgCode = (err as any)?.code;
  const constraint = String((err as any)?.constraint || '');
  const msg = (err as any)?.message || 'Sales operation failed';
  if (pgCode === '23505' && (constraint === 'uq_payment_alloc_pair' || msg.includes('uq_payment_alloc_pair'))) {
    return res.status(409).json({
      error: 'An allocation already exists for this payment and invoice',
      code: 'ALLOCATION_ALREADY_EXISTS_FOR_INVOICE',
    });
  }
  if (pgCode === '23505' || pgCode === '23514' || pgCode === '23001') {
    return res.status(409).json({ error: msg, code: pgCode });
  }
  console.error('[Sales Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

export function createSalesRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  router.use(requireAuth, csrfProtection, rejectCrossCompanyParams);
  router.use(
    [
      '/customer-segments',
      '/invoices/:id/write-off',
      '/invoices/:id/apply-deposit',
      '/credit-memos',
      '/invoices/reminders/process-due',
      '/invoices/reminder-rules',
    ],
    requireEntitlement('sales.crm')
  );
  router.use(
    ['/price-lists', '/pricing/resolve', '/pricing/batch'],
    requireEntitlement('sales.catalogue')
  );
  router.use(
    [
      '/estimates/:id/convert-to-sales-order',
      '/sales-orders',
      '/sales-order-lines/:id/pre-delivery-override',
      '/fulfillment/invoice-candidates',
      '/invoices/from-fulfillment',
      '/work-orders',
    ],
    requireEntitlement('sales.orders_pod')
  );
  router.use('/recurring-invoices', requireEntitlement('sales.recurring_invoices'));
  router.use('/fx-revaluation', requireEntitlement('finance.fx_revalue'));
  router.use('/customers/:id/referral-eligibility', requireEntitlement('growth.referrals'));
  router.use(
    [
      '/customers/:id/departments',
      '/customers/:id/consolidated',
      '/customers/:id/consolidated-statement',
    ],
    requireEntitlement('customers.departments')
  );
  router.use('/reseller-permits', requireEntitlement('customers.reseller_permits'));

  // Runs a mutation under the company DB, enforcing an Idempotency-Key so a
  // retried request replays the original response instead of repeating the
  // (non-idempotent) side effect. Used by void/convert endpoints.
  const runIdempotent = async <T>(
    companyId: number,
    route: string,
    key: string | null | undefined,
    payload: unknown,
    actorUserId: number,
    fn: (tx: Transaction) => Promise<T>,
    successStatus = 200
  ): Promise<{ replay: boolean; status: number; body: T }> =>
    db.withCompanyDb(companyId, async tx => {
      const idem = await checkRouteIdempotency<T>(tx, companyId, route, key, payload);
      if (idem.hit) return { replay: true, status: idem.statusCode, body: idem.response };
      const body = await fn(tx);
      await saveRouteIdempotency(tx, companyId, route, key, idem.payloadHash, successStatus, body, actorUserId);
      return { replay: false, status: successStatus, body };
    });

  // Payment Terms
  router.get('/payment-terms', requirePermission('customers:read'), async (req: Request, res: Response) => {
    try {
      const terms = await db.withCompanyDb(req.auth!.companyId, tx => listPaymentTerms(tx, req.auth!.companyId));
      return res.json({ companyId: req.auth!.companyId, terms });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  // Customers & Reseller Permits
  // ─── Customer Segments, Price Lists & Server-Side Pricing Resolution ─────
  router.get('/customer-segments', async (req: Request, res: Response) => {
    try {
      const includeInactive = req.query.includeInactive === 'true';
      const customerSegments = await db.withCompanyDb(req.auth!.companyId, tx =>
        listCustomerSegments(tx, req.auth!.companyId, { includeInactive })
      );
      return res.json({ customerSegments });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/price-lists', async (req: Request, res: Response) => {
    try {
      const includeInactive = req.query.includeInactive === 'true';
      const priceLists = await db.withCompanyDb(req.auth!.companyId, tx =>
        listPriceLists(tx, req.auth!.companyId, { includeInactive })
      );
      return res.json({ priceLists });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/pricing/resolve', async (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      const itemId = Number(b.itemId);
      if (!Number.isInteger(itemId) || itemId <= 0) {
        return res.status(400).json({ error: 'Valid itemId is required' });
      }
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        resolveItemPrice(tx, req.auth!.companyId, {
          customerId: b.customerId ? Number(b.customerId) : null,
          branchId: b.branchId ? Number(b.branchId) : null,
          warehouseId: b.warehouseId ? Number(b.warehouseId) : null,
          segmentCode: b.segmentCode ? String(b.segmentCode) : null,
          priceListId: b.priceListId ? Number(b.priceListId) : null,
          itemId,
          variantId: b.variantId ? Number(b.variantId) : null,
          quantity: b.quantity ?? 1,
          asOfDate: b.asOfDate ? String(b.asOfDate) : null,
        })
      );
      return res.json({ pricing: result });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/pricing/batch', async (req: Request, res: Response) => {
    try {
      const b = req.body || {};
      const items = Array.isArray(b.lines) ? b.lines : [];
      const results = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const out = [];
        for (const line of items.slice(0, 200)) {
          const itemId = Number(line?.itemId);
          if (!Number.isInteger(itemId) || itemId <= 0) {
            out.push(null);
            continue;
          }
          out.push(
            await resolveItemPrice(tx, req.auth!.companyId, {
              customerId: b.customerId ? Number(b.customerId) : null,
              segmentCode: b.segmentCode ? String(b.segmentCode) : null,
              priceListId: b.priceListId ? Number(b.priceListId) : null,
              itemId,
              variantId: line?.variantId ? Number(line.variantId) : null,
              quantity: line?.quantity ?? 1,
              asOfDate: b.asOfDate ? String(b.asOfDate) : null,
            })
          );
        }
        return out;
      });
      return res.json({ lines: results });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/customers', requirePermission('customers:read'), async (req: Request, res: Response) => {
    try {
      const pagination = parsePaginationParams(req.query as Record<string, any>);
      const includeInactive = req.query.includeInactive === 'true' || req.query.includeInactive === '1';
      const status = req.query.status ? String(req.query.status) : undefined;
      if (pagination.enabled || pagination.search || status || includeInactive) {
        const result = await db.withCompanyDb(req.auth!.companyId, tx =>
          listCustomersPaginated(tx, req.auth!.companyId, {
            includeInactive,
            status,
            pagination,
          })
        );
        return res.json({
          companyId: req.auth!.companyId,
          customers: result.customers,
          pagination: result.pagination,
        });
      }
      const customers = await db.withCompanyDb(req.auth!.companyId, tx => listCustomers(tx, req.auth!.companyId));
      return res.json({ companyId: req.auth!.companyId, customers });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  // Customer AR balance reconciliation (stored balance vs normalized exposure).
  // Registered before /customers/:id/* routes so 'reconciliation' is never
  // captured as a customer id.
  router.get('/customers/reconciliation', requirePermission('customers:read'), async (req: Request, res: Response) => {
    try {
      const rawCustomerId = req.query.customerId;
      const customerId =
        rawCustomerId !== undefined && String(rawCustomerId).trim() !== '' ? Number(rawCustomerId) : undefined;
      if (customerId !== undefined && (!Number.isInteger(customerId) || customerId <= 0)) {
        return res.status(400).json({ error: 'Invalid customerId' });
      }
      const mismatches = await db.withCompanyDb(req.auth!.companyId, tx =>
        checkCustomerBalanceReconciliation(tx, req.auth!.companyId, customerId)
      );
      return res.json({ companyId: req.auth!.companyId, mismatches, ok: mismatches.length === 0 });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/customers/:id/recalculate-balance', requirePermission('customers:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid customer id' });
      const result = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const balance = await recalculateCustomerBalance(tx, req.auth!.companyId, id);
        await writeAuditLog(tx, {
          companyId: req.auth!.companyId,
          actorUserId: toActor(req).userId,
          actorUsername: toActor(req).username,
          action: 'CUSTOMER_BALANCE_RECALCULATED',
          tableName: 'customers',
          recordId: id,
          newValues: { balance },
        });
        return { customerId: id, balance };
      });
      return res.json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  // Commercial operational health: stock drift, AR variance, partially applied
  // credits, cancelled SOs with invoices, overdue-sent, recurring failures.
  router.get('/commercial-health', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const health = await db.withCompanyDb(req.auth!.companyId, tx =>
        getCommercialHealth(tx, req.auth!.companyId)
      );
      return res.json({ health });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/customers', requirePermission('customers:write'), async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || body.idempotencyKey || null;
      const gate = await db.withCompanyDb(req.auth!.companyId, tx =>
        evaluateApprovalGate(tx, req.auth!.companyId, toActor(req), {
          actionType: 'customer',
          entityType: 'customer',
          amount: 0n,
          businessDate: new Date().toISOString().slice(0, 10),
          payload: body,
          approvalRequestId: body.approvalRequestId ? Number(body.approvalRequestId) : null,
          idempotencyKey,
        })
      );
      if (gate.requiresApproval) {
        return res.status(202).json({
          approvalRequired: true,
          approvalRequest: gate.request,
          message: 'Customer master creation requires approval before it is committed.',
        });
      }

      const customer = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const created = await createCustomer(tx, req.auth!.companyId, toActor(req), body);
        if (gate.request) {
          await consumeApprovalRequest(
            tx,
            req.auth!.companyId,
            toActor(req),
            gate.request.id,
            'customer',
            created.id
          );
        }
        return created;
      });
      return res.status(201).json({ customer });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.patch('/customers/:id', requirePermission('customers:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid customer id' });
      const body = req.body || {};
      const actionType =
        body.creditLimit !== undefined
          ? 'credit_limit_change'
          : body.customerStatus === 'active'
          ? 'credit_hold_release'
          : 'customer';
      const gate = await db.withCompanyDb(req.auth!.companyId, tx =>
        evaluateApprovalGate(tx, req.auth!.companyId, toActor(req), {
          actionType,
          entityType: 'customer',
          amount: body.creditLimit !== undefined ? parseDecimal4(body.creditLimit ?? 0) : 0n,
          businessDate: new Date().toISOString().slice(0, 10),
          payload: body,
          approvalRequestId: body.approvalRequestId ? Number(body.approvalRequestId) : null,
          idempotencyKey: body.idempotencyKey || null,
        })
      );
      if (gate.requiresApproval) {
        return res.status(202).json({
          approvalRequired: true,
          approvalRequest: gate.request,
          message: 'Customer master change requires approval before it is committed.',
        });
      }

      const customer = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const updated = await updateCustomer(tx, req.auth!.companyId, toActor(req), id, body);
        if (gate.request) {
          await consumeApprovalRequest(
            tx,
            req.auth!.companyId,
            toActor(req),
            gate.request.id,
            'customer',
            id
          );
        }
        return updated;
      });
      return res.json({ customer });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/customers/:id/credit-profile', requirePermission('customers:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid customer id' });
      const profile = await db.withCompanyDb(req.auth!.companyId, async tx => {
        await checkCustomerAccess(tx, req.auth!.companyId, id, 'financial', toActor(req));
        return getCustomerCreditProfile(tx, req.auth!.companyId, id);
      });
      return res.json({ profile });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/customers/:id/referral-eligibility', requirePermission('customers:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid customer id' });
      const eligibility = await db.withCompanyDb(req.auth!.companyId, tx =>
        getCustomerReferralEligibility(tx, req.auth!.companyId, id)
      );
      return res.json({ eligibility });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/customers/:id/unapplied-payments', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid customer id' });
      const payments = await db.withCompanyDb(req.auth!.companyId, async tx => {
        await checkCustomerAccess(tx, req.auth!.companyId, id, 'financial', toActor(req));
        return listUnappliedPayments(tx, req.auth!.companyId, id);
      });
      return res.json({ payments });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/customers/:id/statements', requirePermission('customers:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid customer id' });
      const statements = await db.withCompanyDb(req.auth!.companyId, async tx => {
        await checkCustomerAccess(tx, req.auth!.companyId, id, 'financial', toActor(req));
        return listCustomerStatements(tx, req.auth!.companyId, id, Number(req.query.limit) || 25);
      });
      return res.json({ statements });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/customers/:id/statement/send', requirePermission('statements:send'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid customer id' });
      const body = req.body || {};
      const rawBranchId =
        body.branchId === undefined || body.branchId === null || body.branchId === '' || body.branchId === 'null'
          ? null
          : Number(body.branchId);
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        sendCustomerStatement(tx, req.auth!.companyId, toActor(req), {
          customerId: id,
          periodStart: body.periodStart || undefined,
          periodEnd: body.periodEnd || undefined,
          recipient: body.recipient || undefined,
          statementType: body.statementType || undefined,
          scope: body.scope || undefined,
          branchId: rawBranchId,
        })
      );
      return res.status(202).json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/customers/:id/statement', requirePermission('customers:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid customer id' });
      const branchParam = req.query.branchId;
      const rawBranchId =
        branchParam === undefined ||
        branchParam === null ||
        String(branchParam).trim() === '' ||
        String(branchParam).trim() === 'null' ||
        String(branchParam).trim() === 'head_office'
          ? null
          : Number(branchParam);
      const statement = await db.withCompanyDb(req.auth!.companyId, async tx => {
        await checkCustomerAccess(tx, req.auth!.companyId, id, 'financial', toActor(req));
        return generateCustomerStatement(tx, req.auth!.companyId, toActor(req), {
          customerId: id,
          periodStart: req.query.periodStart ? String(req.query.periodStart) : undefined,
          periodEnd: req.query.periodEnd ? String(req.query.periodEnd) : undefined,
          saveSnapshot: req.query.saveSnapshot === 'true',
          statementType: req.query.statementType ? String(req.query.statementType) : undefined,
          scope: req.query.scope ? String(req.query.scope) : undefined,
          branchId: rawBranchId,
        });
      });
      return res.json({ statement });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/customers/:id/departments', requirePermission('customers:consolidated'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid customer id' });
      const departments = await db.withCompanyDb(req.auth!.companyId, tx =>
        listDepartments(tx, req.auth!.companyId, id)
      );
      return res.json({ departments });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/customers/:id/departments', requirePermission('customers:manage_departments'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid customer id' });
      const body = req.body || {};
      const department = await db.withCompanyDb(req.auth!.companyId, tx =>
        createDepartment(tx, req.auth!.companyId, toActor(req), id, body)
      );
      return res.status(201).json({ department });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/customers/:id/consolidated', requirePermission('customers:consolidated'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid customer id' });
      const asOfDate = req.query.asOfDate ? String(req.query.asOfDate) : new Date().toISOString().slice(0, 10);
      const consolidated = await db.withCompanyDb(req.auth!.companyId, tx =>
        getSchoolConsolidated(tx, req.auth!.companyId, id, asOfDate)
      );
      return res.json({ consolidated });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/customers/:id/consolidated-statement', requirePermission('customers:consolidated'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid customer id' });
      const periodStart = req.query.periodStart ? String(req.query.periodStart) : `${new Date().getFullYear()}-01-01`;
      const periodEnd = req.query.periodEnd ? String(req.query.periodEnd) : new Date().toISOString().slice(0, 10);
      const statement = await db.withCompanyDb(req.auth!.companyId, tx =>
        getSchoolConsolidatedStatement(tx, req.auth!.companyId, toActor(req), id, periodStart, periodEnd)
      );
      return res.json({ statement });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/reseller-permits', requirePermission('customers:read'), async (req: Request, res: Response) => {
    try {
      const customerId = req.query.customerId ? Number(req.query.customerId) : undefined;
      const permits = await db.withCompanyDb(req.auth!.companyId, tx =>
        listResellerPermits(tx, req.auth!.companyId, customerId)
      );
      return res.json({ companyId: req.auth!.companyId, permits });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/reseller-permits', requirePermission('customers:write'), async (req: Request, res: Response) => {
    try {
      const permit = await db.withCompanyDb(req.auth!.companyId, tx =>
        createResellerPermit(tx, req.auth!.companyId, toActor(req), req.body || {})
      );
      return res.status(201).json({ permit });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  // Invoices & Sales Receipts
  router.get('/invoices/defaults', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const rawCustomerId = req.query.customerId;
      const customerId = rawCustomerId !== undefined && String(rawCustomerId).trim() !== ''
        ? Number(rawCustomerId)
        : undefined;
      if (customerId !== undefined && (!Number.isInteger(customerId) || customerId <= 0)) {
        return res.status(400).json({ error: 'Invalid customerId' });
      }
      const defaults = await db.withCompanyDb(req.auth!.companyId, tx =>
        getInvoiceDefaults(tx, req.auth!.companyId, customerId)
      );
      return res.json({ defaults });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/invoices', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const customerId = req.query.customerId ? Number(req.query.customerId) : undefined;
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const status = req.query.status ? String(req.query.status) : undefined;
      const isSalesReceipt =
        req.query.isSalesReceipt === 'true'
          ? true
          : req.query.includeSalesReceipts === 'false' || req.query.isSalesReceipt === 'false'
          ? false
          : undefined;
      const pagination = parsePaginationParams(req.query as Record<string, any>);
      if (pagination.enabled || pagination.search || status) {
        const result = await db.withCompanyDb(req.auth!.companyId, tx =>
          listInvoicesPaginated(tx, req.auth!.companyId, {
            customerId,
            status,
            isSalesReceipt,
            startDate,
            endDate,
            pagination,
          })
        );
        const invoices = result.invoices.map(inv => ({ ...inv, invoice_number: inv.invoiceNumber }));
        return res.json({ companyId: req.auth!.companyId, invoices, pagination: result.pagination });
      }
      const raw = await db.withCompanyDb(req.auth!.companyId, tx =>
        listInvoices(tx, req.auth!.companyId, { customerId, isSalesReceipt, startDate, endDate })
      );
      // Include snake_case alias invoice_number for security test backwards compatibility
      const invoices = raw.map(inv => ({ ...inv, invoice_number: inv.invoiceNumber }));
      return res.json({ companyId: req.auth!.companyId, invoices });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/invoices/:id/workspace', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const invoiceId = Number(req.params.id);
      if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
        return res.status(400).json({ error: 'Invalid invoice id' });
      }
      const role = req.auth!.role;
      const wantCosts = req.query.includeCosts === 'true' || req.query.includeCosts === '1';
      const wantProduction = req.query.includeProduction === 'true' || req.query.includeProduction === '1';
      const wantAudit = req.query.includeAudit === 'true' || req.query.includeAudit === '1';
      const wantDelivery = req.query.includeDelivery === 'true' || req.query.includeDelivery === '1';
      const includeCosts = wantCosts && (hasPermission(role, 'reports:read') || hasPermission(role, 'estimates:read_costs'));
      const includeProduction = wantProduction && hasPermission(role, 'printing:read');
      const includeAudit = wantAudit && hasPermission(role, 'audit:read');
      const includeDelivery = wantDelivery && hasPermission(role, 'delivery:read');
      const workspace = await db.withCompanyDb(req.auth!.companyId, tx =>
        getInvoiceWorkspace(tx, req.auth!.companyId, invoiceId, {
          includeCosts,
          includeProduction,
          includeAudit,
          includeDelivery,
        })
      );
      return res.json({ workspace });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/invoices/:id/reorder-preview', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const invoiceId = Number(req.params.id);
      if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
        return res.status(400).json({ error: 'Invalid invoice id' });
      }
      const preview = await db.withCompanyDb(req.auth!.companyId, tx =>
        previewReorderPriceChanges(tx, req.auth!.companyId, invoiceId)
      );
      return res.json(preview);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/invoices/:id', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const invoiceId = Number(req.params.id);
      if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
        return res.status(400).json({ error: 'Invalid invoice id' });
      }
      const found = await db.withCompanyDb(req.auth!.companyId, tx =>
        getInvoiceById(tx, req.auth!.companyId, invoiceId)
      );
      return res.json({ invoice: { ...found, invoice_number: found.invoiceNumber } });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/invoices', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const lines =
        Array.isArray(body.lines) && body.lines.length > 0
          ? body.lines
          : Number(body.total) > 0
          ? [
              {
                description: String(body.notes || 'Commercial Invoice Charge'),
                quantity: 1,
                rate: body.total,
                unitCost: 0,
                taxable: false,
              },
            ]
          : [];

      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || body.idempotencyKey || null;

      const gate = await db.withCompanyDb(req.auth!.companyId, async tx => {
        let effDiscountType = body.discountType ?? null;
        let effDiscountValue = body.discountValue ?? null;
        if (
          body.applyReferralDiscount &&
          (effDiscountValue === undefined || effDiscountValue === null || String(effDiscountValue).trim() === '') &&
          body.customerId
        ) {
          const elig = await getCustomerReferralEligibility(tx, req.auth!.companyId, Number(body.customerId));
          if (elig.eligible && elig.refereeDiscountPercent > 0) {
            effDiscountType = 'percent';
            effDiscountValue = elig.refereeDiscountPercent;
          }
        }
        const gateCalc = computeDocumentDiscountsAndTotals({
          lines: lines.map((l: any) => ({
            foreignAmount4: (parseDecimal4(l.quantity ?? 0) * parseDecimal4(l.rate ?? 0)) / 10000n,
            taxable: Boolean(l.taxable),
          })),
          discountType: effDiscountType,
          discountValue: effDiscountValue,
          discountAmount: body.discountAmount,
          otherCharges: body.otherCharges,
          isTaxExempt: Boolean(body.isTaxExempt),
          taxRatePct6: parseDecimal6(body.taxRate ?? 0),
          roundingMode: 'HALF_EVEN',
        });
        return evaluateApprovalGate(tx, req.auth!.companyId, toActor(req), {
          actionType: 'invoice',
          entityType: body.isSalesReceipt ? 'sales_receipt' : 'invoice',
          amount: gateCalc.total4,
          businessDate: body.invoiceDate,
          payload: { ...body, lines },
          approvalRequestId: body.approvalRequestId ? Number(body.approvalRequestId) : null,
          idempotencyKey,
        });
      });
      if (gate.requiresApproval) {
        return res.status(202).json({
          approvalRequired: true,
          approvalRequest: gate.request,
          message: 'Invoice requires maker-checker approval before it can be created.',
        });
      }

      const result = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const created = await createInvoiceOrSalesReceipt(tx, req.auth!.companyId, toActor(req), {
          ...body,
          systemAllowPreDelivery: false,
          systemPreserveAcceptedQuotePrices: false,
          lines,
          idempotencyKey,
        });
        if (gate.request) {
          await consumeApprovalRequest(
            tx,
            req.auth!.companyId,
            toActor(req),
            gate.request.id,
            body.isSalesReceipt ? 'sales_receipt' : 'invoice',
            created.invoice.id
          );
        }
        return created;
      });
      return res.status(result.idempotentReplay ? 200 : 201).json({
        invoice: { ...result.invoice, invoice_number: result.invoice.invoiceNumber },
        idempotentReplay: result.idempotentReplay,
      });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.patch('/invoices/:id/notes', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const invoiceId = Number(req.params.id);
      if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
        return res.status(400).json({ error: 'Invalid invoice id' });
      }
      const note = String(req.body?.note ?? req.body?.notes ?? '').trim();
      if (!note) return res.status(400).json({ error: 'Note is required' });
      const result = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const found = await tx.query<{ id: number; notes: string | null }>(
          `SELECT id, notes FROM invoices WHERE company_id = $1 AND id = $2`,
          [req.auth!.companyId, invoiceId]
        );
        if (found.rows.length === 0) return null;
        const existing = found.rows[0].notes || '';
        const updated = existing ? `${existing}\n[${new Date().toISOString()}] ${note}` : `[${new Date().toISOString()}] ${note}`;
        await tx.query(
          `UPDATE invoices SET notes = $1 WHERE company_id = $2 AND id = $3`,
          [updated, req.auth!.companyId, invoiceId]
        );
        await writeAuditLog(tx, {
          companyId: req.auth!.companyId,
          actorUserId: req.auth!.userId ?? null,
          actorUsername: req.auth!.username ?? null,
          action: 'invoice.note',
          tableName: 'invoices',
          recordId: invoiceId,
          newValues: { note },
          source: 'api',
        });
        return { ok: true };
      });
      if (!result) return res.status(404).json({ error: 'Invoice not found in active company' });
      return res.json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/invoices/:id/void', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid invoice id' });
      const key = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const r = await runIdempotent(
        req.auth!.companyId, 'invoice_void', key,
        { id, reason: req.body?.reason ?? null }, toActor(req).userId,
        tx => voidInvoice(tx, req.auth!.companyId, toActor(req), id, req.body?.reason)
      );
      return res.status(r.status).json(r.body);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/invoices/:id/apply-deposit', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid invoice id' });
      const amount = req.body?.amount;
      if (!amount) return res.status(400).json({ error: 'amount is required' });
      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        applyDepositToInvoice(tx, req.auth!.companyId, toActor(req), {
          invoiceId: id,
          amount,
          sourceType: req.body?.sourceType,
          idempotencyKey,
        })
      );
      return res.json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/invoices/:id/write-off', requirePermission('invoices:writeoff'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid invoice id' });
      const { amount, reason, expenseAccountId } = req.body || {};
      const cleanReason = String(reason || '').trim();
      if (!amount || !cleanReason) return res.status(400).json({ error: 'amount and reason are required' });
      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        writeOffInvoiceBalance(tx, req.auth!.companyId, toActor(req), {
          invoiceId: id,
          amount,
          reason: cleanReason,
          expenseAccountId: expenseAccountId ? Number(expenseAccountId) : undefined,
          idempotencyKey,
        })
      );
      return res.json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/invoices/:id/toggle-dispute', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid invoice id' });
      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const desiredDisputed = typeof req.body?.disputed === 'boolean'
        ? req.body.disputed
        : (typeof req.body?.desiredDisputed === 'boolean' ? req.body.desiredDisputed : undefined);
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        toggleInvoiceDispute(tx, req.auth!.companyId, toActor(req), id, req.body?.disputeReason, { desiredDisputed, idempotencyKey })
      );
      return res.json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  // Customer Payments
  router.get('/payments', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const customerId = req.query.customerId ? Number(req.query.customerId) : undefined;
      const payments = await db.withCompanyDb(req.auth!.companyId, tx =>
        listPayments(tx, req.auth!.companyId, customerId)
      );
      return res.json({ companyId: req.auth!.companyId, payments });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  // Incoming Customer Payment Receipt Details Workspace
  router.get('/payments/:id/workspace', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid payment receipt id' });
      }
      const role = auth.role;
      const workspace = await db.withCompanyDb(auth.companyId, tx =>
        getReceiptWorkspace(tx, auth.companyId, id, {
          canVoid: hasPermission(role, 'invoices:write'),
          canAllocate: hasPermission(role, 'payments:allocate'),
          canReadAudit: hasPermission(role, 'audit:read'),
        })
      );
      return res.json({ workspace });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/payments', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const body = req.body || {};
      const amount4 = parseDecimal4(body.amount ?? 0);
      const gate = await db.withCompanyDb(req.auth!.companyId, tx =>
        evaluateApprovalGate(tx, req.auth!.companyId, toActor(req), {
          actionType: 'customer_payment',
          entityType: 'customer_payment',
          amount: amount4,
          businessDate: body.paymentDate,
          payload: body,
          approvalRequestId: body.approvalRequestId ? Number(body.approvalRequestId) : null,
          idempotencyKey,
        })
      );
      if (gate.requiresApproval) {
        return res.status(202).json({
          approvalRequired: true,
          approvalRequest: gate.request,
          message: 'Customer payment requires maker-checker approval before posting.',
        });
      }

      const result = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const created = await recordCustomerPayment(tx, req.auth!.companyId, toActor(req), {
          ...body,
          idempotencyKey,
        });
        if (gate.request) {
          await consumeApprovalRequest(
            tx,
            req.auth!.companyId,
            toActor(req),
            gate.request.id,
            'customer_payment',
            created.payment.id
          );
        }
        return created;
      });
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/payments/:id/allocate', requirePermission('payments:allocate'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid payment id' });
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        applyUnappliedPaymentToInvoice(tx, req.auth!.companyId, toActor(req), id, req.body || {})
      );
      return res.status(201).json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/payments/:id/void', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid payment id' });
      // Server-side mandatory reason (never rely on the frontend). Reject
      // missing/null/empty/whitespace-only reasons before any financial mutation.
      const rawReason = req.body?.reason;
      const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
      if (!reason) {
        return res.status(400).json({ error: 'A non-empty reversal reason is required' });
      }
      const key = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const r = await runIdempotent(
        req.auth!.companyId, 'payment_void', key,
        { id, reason }, toActor(req).userId,
        tx => voidCustomerPayment(tx, req.auth!.companyId, toActor(req), id, reason)
      );
      return res.status(r.status).json(r.body);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  // Credit Memos
  router.get('/credit-memos', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const customerId = req.query.customerId ? Number(req.query.customerId) : undefined;
      const creditMemos = await db.withCompanyDb(req.auth!.companyId, tx =>
        listCreditMemos(tx, req.auth!.companyId, customerId)
      );
      return res.json({ companyId: req.auth!.companyId, creditMemos });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/credit-memos/:id/workspace', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid credit memo id' });
      }
      const workspace = await db.withCompanyDb(auth.companyId, tx =>
        getCreditMemoWorkspace(tx, auth.companyId, id, {
          canWrite: hasPermission(auth.role, 'invoices:write'),
          canReadAudit: hasPermission(auth.role, 'audit:read'),
        })
      );
      return res.json({ workspace });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/credit-memos', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const body = req.body || {};
      const amount4 = sumLineAmounts4(body.lines);
      const gate = await db.withCompanyDb(req.auth!.companyId, tx =>
        evaluateApprovalGate(tx, req.auth!.companyId, toActor(req), {
          actionType: 'credit_memo',
          entityType: 'credit_memo',
          amount: amount4,
          businessDate: body.creditDate,
          payload: body,
          approvalRequestId: body.approvalRequestId ? Number(body.approvalRequestId) : null,
          idempotencyKey,
        })
      );
      if (gate.requiresApproval) {
        return res.status(202).json({
          approvalRequired: true,
          approvalRequest: gate.request,
          message: 'Credit memo requires maker-checker approval before posting.',
        });
      }

      const result = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const created = await createCreditMemo(tx, req.auth!.companyId, toActor(req), {
          ...body,
          idempotencyKey,
        });
        if (gate.request) {
          await consumeApprovalRequest(
            tx,
            req.auth!.companyId,
            toActor(req),
            gate.request.id,
            'credit_memo',
            created.creditMemo.id
          );
        }
        return created;
      });
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/credit-memos/:id/apply', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid credit memo id' });
      const creditMemo = await db.withCompanyDb(req.auth!.companyId, tx =>
        applyCreditMemoToInvoice(tx, req.auth!.companyId, toActor(req), id, req.body || {})
      );
      return res.json({ creditMemo });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/credit-memos/:id/reverse-application', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid credit memo id' });
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        reverseCreditMemoApplication(tx, req.auth!.companyId, toActor(req), id, {
          applicationId: req.body?.applicationId ? Number(req.body.applicationId) : undefined,
          invoiceId: req.body?.invoiceId ? Number(req.body.invoiceId) : undefined,
          amount: req.body?.amount,
          reason: req.body?.reason,
        })
      );
      return res.json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/credit-memos/:id/void', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid credit memo id' });
      const key = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const r = await runIdempotent(
        req.auth!.companyId, 'credit_memo_void', key,
        { id, reason: req.body?.reason ?? null }, toActor(req).userId,
        tx => voidCreditMemo(tx, req.auth!.companyId, toActor(req), id, req.body?.reason)
      );
      return res.status(r.status).json(r.body);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  // AR Aging
  // FX Revaluation (D-8)
  router.get('/fx-revaluation/preview', requirePermission('fx:revalue'), async (req: Request, res: Response) => {
    try {
      const preview = await db.withCompanyDb(req.auth!.companyId, tx =>
        previewFxRevaluation(tx, req.auth!.companyId, toActor(req), {
          asOfDate: req.query.asOfDate ? String(req.query.asOfDate) : null,
          currencyCode: req.query.currencyCode ? String(req.query.currencyCode) : null,
        })
      );
      return res.json({ preview });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/fx-revaluation', requirePermission('fx:revalue'), async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        postFxRevaluation(tx, req.auth!.companyId, toActor(req), {
          asOfDate: body.asOfDate || null,
          currencyCode: body.currencyCode || null,
        })
      );
      return res.status(201).json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/fx-revaluation/runs', requirePermission('fx:revalue'), async (req: Request, res: Response) => {
    try {
      const runs = await db.withCompanyDb(req.auth!.companyId, tx =>
        listFxRevaluationRuns(tx, req.auth!.companyId, Number(req.query.limit) || 20)
      );
      return res.json({ runs });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/reports/ar-aging', requirePermission('reports:read'), async (req: Request, res: Response) => {
    try {
      const asOfDate = req.query.asOfDate ? String(req.query.asOfDate) : undefined;
      const report = await db.withCompanyDb(req.auth!.companyId, tx =>
        getArAgingReport(tx, req.auth!.companyId, asOfDate)
      );
      return res.json({ report });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  // Recurring Invoices
  router.get('/recurring-invoices', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const recurringInvoices = await db.withCompanyDb(req.auth!.companyId, tx =>
        listRecurringInvoices(tx, req.auth!.companyId)
      );
      return res.json({ companyId: req.auth!.companyId, recurringInvoices });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/recurring-invoices', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const recurringInvoice = await db.withCompanyDb(req.auth!.companyId, tx =>
        createRecurringInvoice(tx, req.auth!.companyId, toActor(req), req.body || {})
      );
      notifyTenantScheduler(req.auth!.companyId);
      return res.status(201).json({ recurringInvoice });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.patch('/recurring-invoices/:id', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid recurring invoice id' });
      const recurringInvoice = await db.withCompanyDb(req.auth!.companyId, tx =>
        updateRecurringInvoice(tx, req.auth!.companyId, toActor(req), id, req.body || {})
      );
      notifyTenantScheduler(req.auth!.companyId);
      return res.json({ recurringInvoice });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/recurring-invoices/:id/pause', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid recurring invoice id' });
      const recurringInvoice = await db.withCompanyDb(req.auth!.companyId, tx =>
        pauseRecurringInvoice(
          tx,
          req.auth!.companyId,
          toActor(req),
          id,
          req.body?.version !== undefined && req.body?.version !== null ? Number(req.body.version) : undefined,
          req.body?.reason ?? null
        )
      );
      notifyTenantScheduler(req.auth!.companyId);
      return res.json({ recurringInvoice });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/recurring-invoices/:id/resume', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid recurring invoice id' });
      const recurringInvoice = await db.withCompanyDb(req.auth!.companyId, tx =>
        resumeRecurringInvoice(
          tx,
          req.auth!.companyId,
          toActor(req),
          id,
          req.body?.version !== undefined && req.body?.version !== null ? Number(req.body.version) : undefined,
          req.body?.nextRunDate ?? null
        )
      );
      notifyTenantScheduler(req.auth!.companyId);
      return res.json({ recurringInvoice });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.delete('/recurring-invoices/:id', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid recurring invoice id' });
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        deleteRecurringInvoice(tx, req.auth!.companyId, toActor(req), id)
      );
      notifyTenantScheduler(req.auth!.companyId);
      return res.json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/recurring-invoices/:id/runs', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid recurring invoice id' });
      const limit = Number(req.query.limit) || 50;
      const runs = await db.withCompanyDb(req.auth!.companyId, tx =>
        listRecurringInvoiceRuns(tx, req.auth!.companyId, id, limit)
      );
      return res.json({ runs });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/recurring-invoices/run-due', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        runDueRecurringInvoices(tx, req.auth!.companyId, toActor(req), req.body?.asOfDate)
      );
      notifyTenantScheduler(req.auth!.companyId);
      return res.json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  // Collections / Reminders & Communications Log
  router.get('/communications', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const data = await db.withCompanyDb(req.auth!.companyId, tx =>
        listCommunicationsAndReminders(tx, req.auth!.companyId)
      );
      return res.json({ companyId: req.auth!.companyId, ...data });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/invoices/:id/remind', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const invoiceId = Number(req.params.id);
      if (!Number.isInteger(invoiceId) || invoiceId <= 0) return res.status(400).json({ error: 'Invalid invoice id' });
      const reminder = await db.withCompanyDb(req.auth!.companyId, tx =>
        dispatchInvoiceReminder(tx, req.auth!.companyId, toActor(req), {
          invoiceId,
          ruleId: req.body?.ruleId,
          recipient: req.body?.recipient,
          subject: req.body?.subject,
        })
      );
      return res.status(201).json({ reminder });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/invoices/reminders/process-due', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        processDueReminders(tx, req.auth!.companyId, toActor(req))
      );
      return res.json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/invoices/reminder-rules', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const rule = await db.withCompanyDb(req.auth!.companyId, tx =>
        createReminderRule(tx, req.auth!.companyId, toActor(req), {
          daysFromDue: req.body?.daysFromDue,
          subject: req.body?.subject,
          body: req.body?.body,
          enabled: req.body?.enabled,
          channel: req.body?.channel,
        })
      );
      return res.status(201).json({ rule });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.delete('/invoices/reminder-rules/:id', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const ruleId = Number(req.params.id);
      if (!Number.isInteger(ruleId) || ruleId <= 0) return res.status(400).json({ error: 'Invalid rule id' });
      await db.withCompanyDb(req.auth!.companyId, tx => deleteReminderRule(tx, req.auth!.companyId, toActor(req), ruleId));
      return res.json({ ok: true });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/invoices/reminders/:emailLogId/resend', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const emailLogId = Number(req.params.emailLogId);
      if (!Number.isInteger(emailLogId) || emailLogId <= 0) return res.status(400).json({ error: 'Invalid email log id' });
      const ok = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const r = await tx.query(
          `UPDATE email_log SET status = 'queued', attempts = 0, next_attempt_at = NOW()
            WHERE company_id = $1 AND id = $2 AND status IN ('failed','sent')`,
          [req.auth!.companyId, emailLogId]
        );
        return (r.rowCount ?? 0) > 0;
      });
      if (!ok) return res.status(404).json({ error: 'Email log entry not found or not re-queueable' });
      return res.json({ ok: true });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.post('/estimates/:id/convert-to-sales-order', requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const estimateId = Number(req.params.id);
      if (!Number.isInteger(estimateId) || estimateId <= 0) return res.status(400).json({ error: 'Invalid estimate id' });
      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey;
      const result = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
        convertEstimateToSalesOrder(tx, req.auth!.companyId, toActor(req), estimateId, { idempotencyKey })
      );
      return res.status((result as any).idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/sales-orders', requirePermission('estimates:read'), async (req: Request, res: Response) => {
    try {
      const pagination = parsePaginationParams(req.query as Record<string, any>);
      const status = req.query.status ? String(req.query.status) : undefined;
      const customerId = req.query.customerId ? Number(req.query.customerId) : undefined;
      if (pagination.enabled || pagination.search || status || customerId) {
        const result = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
          listSalesOrdersPaginated(tx, req.auth!.companyId, { status, customerId, pagination })
        );
        return res.json({ salesOrders: result.salesOrders, pagination: result.pagination });
      }
      const salesOrders = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) => listSalesOrders(tx, req.auth!.companyId));
      return res.json({ salesOrders });
    } catch (err) { return handleSalesError(res, err); }
  });

  // Sales Order Details Workspace (fulfilment, production, invoicing, related docs)
  router.get('/sales-orders/:id/workspace', requirePermission('estimates:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid sales order id' });
      }
      const role = auth.role;
      const includeCosts =
        hasPermission(role, 'reports:read') ||
        hasPermission(role, 'estimates:read_costs') ||
        hasPermission(role, 'inventory:write');
      const workspace = await db.withCompanyDb(auth.companyId, tx =>
        getSalesOrderWorkspace(tx, auth.companyId, id, {
          includeCosts,
          canWrite: hasPermission(role, 'estimates:write'),
          canInvoice: hasPermission(role, 'invoices:write'),
          canDeliver: hasPermission(role, 'printing:write') || hasPermission(role, 'invoices:write'),
          canReadAudit: hasPermission(role, 'audit:read'),
          canReadCustomerCredit: hasPermission(role, 'invoices:read'),
        })
      );
      return res.json({ workspace });
    } catch (err) {
      return handleSalesError(res, err);
    }
  });

  router.get('/sales-orders/:id', requirePermission('estimates:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid sales order id' });
      const salesOrder = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) => getSalesOrderById(tx, req.auth!.companyId, id));
      return res.json({ salesOrder });
    } catch (err) { return handleSalesError(res, err); }
  });

  router.post('/sales-orders/:id/confirm', requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid sales order id' });
      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey;
      const result = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
        confirmSalesOrder(tx, req.auth!.companyId, toActor(req), id, { idempotencyKey })
      );
      return res.json(result);
    } catch (err) { return handleSalesError(res, err); }
  });

  router.post('/sales-orders/:id/cancel', requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid sales order id' });
      const result = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
        cancelSalesOrder(tx, req.auth!.companyId, toActor(req), id, req.body?.reason || null)
      );
      return res.json(result);
    } catch (err) { return handleSalesError(res, err); }
  });

  router.post('/sales-orders/:id/cancel-with-credit', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid sales order id' });
      const result = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
        cancelSalesOrderWithCreditAndReturn(tx, req.auth!.companyId, toActor(req), id, {
          reason: req.body?.reason || null,
          restockReturnedGoods: req.body?.restockReturnedGoods,
        })
      );
      return res.json(result);
    } catch (err) { return handleSalesError(res, err); }
  });

  router.post('/sales-orders/:id/complete-and-invoice', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid sales order id' });
      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey;
      const result = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
        completeAndInvoiceSalesOrder(tx, req.auth!.companyId, toActor(req), id, {
          ...(req.body || {}),
          idempotencyKey,
        })
      );
      // An idempotent replay returns the same created resources with 201.
      return res.status(201).json(result);
    } catch (err) { return handleSalesError(res, err); }
  });

  router.post('/sales-orders/:id/complete-fulfilment', async (req: Request, res: Response) => {
    try {
      const role = req.auth!.role;
      if (!hasPermission(role, 'printing:write') && !hasPermission(role, 'invoices:write')) {
        return res.status(403).json({ error: `Role '${role}' lacks permission to complete fulfilment` });
      }
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid sales order id' });
      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey;
      const result = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
        completeSalesOrderFulfilment(tx, req.auth!.companyId, toActor(req), id, {
          ...(req.body || {}),
          idempotencyKey,
        })
      );
      return res.json(result);
    } catch (err) { return handleSalesError(res, err); }
  });

  router.post('/sales-order-lines/:id/pre-delivery-override', requirePermission('invoices:override_delivery_guard'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid sales order line id' });
      const allowed = Boolean(req.body?.allowed);
      const result = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) => setSalesOrderLinePreDeliveryAllowed(tx, req.auth!.companyId, toActor(req), id, allowed));
      return res.json(result);
    } catch (err) { return handleSalesError(res, err); }
  });

  router.get('/fulfillment/invoice-candidates', requirePermission('invoices:read'), async (req: Request, res: Response) => {
    try {
      const customerId = req.query.customerId ? Number(req.query.customerId) : undefined;
      const candidates = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) => listFulfillmentInvoiceCandidates(tx, req.auth!.companyId, customerId));
      return res.json({ candidates });
    } catch (err) { return handleSalesError(res, err); }
  });

  router.post('/invoices/from-fulfillment', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey;
      const result = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
        createInvoiceFromFulfillment(tx, req.auth!.companyId, toActor(req), { ...req.body, idempotencyKey })
      );
      return res.status((result as any).idempotentReplay ? 200 : 201).json(result);
    } catch (err) { return handleSalesError(res, err); }
  });

  router.get('/work-orders', requirePermission('work_orders:read'), async (req: Request, res: Response) => {
    try {
      const workOrders = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) => listWorkOrders(tx, req.auth!.companyId));
      return res.json({ workOrders });
    } catch (err) { return handleSalesError(res, err); }
  });

  router.get('/work-orders/:id/workspace', requirePermission('work_orders:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid work order id' });
      }
      const includeCosts =
        hasPermission(auth.role, 'estimates:read_costs') || hasPermission(auth.role, 'reports:read');
      const workspace = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        getWorkOrderWorkspace(tx, auth.companyId, id, {
          includeCosts,
          canWrite: hasPermission(auth.role, 'work_orders:write'),
          canReadAudit: hasPermission(auth.role, 'audit:read'),
        })
      );
      return res.json({ workspace });
    } catch (err) { return handleSalesError(res, err); }
  });

  router.post('/work-orders/:id/status', requirePermission('work_orders:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid work order id' });
      const status = String(req.body?.status || '');
      const result = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) => updateWorkOrderStatus(tx, req.auth!.companyId, toActor(req), id, status));
      return res.json(result);
    } catch (err) { return handleSalesError(res, err); }
  });

  router.post('/work-orders/:id/complete-stock', requirePermission('work_orders:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid work order id' });
      const result = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
        completeWorkOrderFinishedGoods(tx, req.auth!.companyId, toActor(req), id, req.body || {})
      );
      return res.status(201).json(result);
    } catch (err) { return handleSalesError(res, err); }
  });

  return router;
}
