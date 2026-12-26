import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { hasPermission } from '../permissions.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import { getPurchaseOrderWorkspace } from '../services/documentWorkspaceService.ts';
import {
  getBillPaymentWorkspace,
  getBillWorkspace,
  getGoodsReceiptWorkspace,
  getPurchaseRequisitionWorkspace,
  getVendorCreditWorkspace,
} from '../services/extendedDocumentWorkspaceService.ts';
import { parseDecimal4 } from '../lib/decimal.ts';
import { consumeApprovalRequest, evaluateApprovalGate, sumLineAmounts4 } from '../services/approvalService.ts';
import {
  addVendorOpeningBalance,
  applyVendorCreditToBill,
  approveBillMatchOverride,
  createBill,
  createPurchaseOrder,
  createVendor,
  createVendorCredit,
  evaluateThreeWayMatch,
  executeBatchPaymentRun,
  generateSupplierStatement,
  getApAgingReport,
  getVendorApProfile,
  getVendorStatement,
  listBillPayments,
  listBills,
  listPurchaseOrders,
  listVendorCredits,
  listVendors,
  listVendorStatements,
  receivePurchaseOrderToBill,
  recordBillPayment,
  sendSupplierStatement,
  setBillPaymentHold,
  updateVendor,
  voidBill,
  voidBillPayment,
} from '../services/purchasingService.ts';
import {
  approvePurchaseRequisition,
  convertRequisitionToPurchaseOrder,
  createPurchaseRequisition,
  createSupplierBillFromPo,
  generateDemandRequisitions,
  listGoodsReceipts,
  listPurchaseRequisitions,
  recordGoodsReceipt,
} from '../services/procurementService.ts';
import {
  approveReplenishmentRun,
  executeAutomatedReplenishment,
  getReplenishmentPlan,
  listReplenishmentTracking,
  rejectReplenishmentRun,
  releaseDraftPurchaseOrder,
  updateItemReplenishmentPolicy,
} from '../services/autoProcurementService.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function handlePurchasingError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const pgCode = (err as any)?.code;
  const msg = (err as any)?.message || 'Purchasing operation failed';
  if (pgCode === '23505' || pgCode === '23514' || pgCode === '23001') {
    return res.status(409).json({ error: msg, code: pgCode });
  }
  console.error('[Purchasing Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

export function createPurchasingRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  router.use(requireAuth, csrfProtection, rejectCrossCompanyParams);
  // Gold: Purchase Requisitions, Goods Received Notes, Batch Bill Payment Runs, Vendor Credits.
  router.use(
    ['/requisitions', '/goods-receipts', '/vendor-credits'],
    requireEntitlement('purchasing.extended')
  );
  router.post('/bill-payments/batch-run', requireEntitlement('purchasing.extended'));
  // Diamond: Three-way matching & Automated Replenishment.
  router.use('/bills/:id/match', requireEntitlement('purchasing.three_way_match'));
  router.use('/procurement/replenishment', requireEntitlement('inventory.auto_replenish'));

  // Vendors
  router.get('/vendors', requirePermission('vendors:read'), async (req: Request, res: Response) => {
    try {
      const vendors = await db.withCompanyDb(req.auth!.companyId, tx => listVendors(tx, req.auth!.companyId));
      return res.json({ companyId: req.auth!.companyId, vendors });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/vendors', requirePermission('vendors:write'), async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || body.idempotencyKey || null;
      const gate = await db.withCompanyDb(req.auth!.companyId, tx =>
        evaluateApprovalGate(tx, req.auth!.companyId, toActor(req), {
          actionType: 'vendor',
          entityType: 'vendor',
          amount: parseDecimal4(body.openingBalance ?? 0),
          businessDate: body.openingBalanceDate || new Date().toISOString().slice(0, 10),
          payload: body,
          approvalRequestId: body.approvalRequestId ? Number(body.approvalRequestId) : null,
          idempotencyKey,
        })
      );
      if (gate.requiresApproval) {
        return res.status(202).json({
          approvalRequired: true,
          approvalRequest: gate.request,
          message: 'Supplier master creation requires approval before it is committed.',
        });
      }

      const vendor = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const created = await createVendor(tx, req.auth!.companyId, toActor(req), body);
        if (gate.request) {
          await consumeApprovalRequest(
            tx,
            req.auth!.companyId,
            toActor(req),
            gate.request.id,
            'vendor',
            created.id
          );
        }
        return created;
      });
      return res.status(201).json({ vendor });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.patch('/vendors/:id', requirePermission('vendors:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid vendor id' });
      const body = req.body || {};
      const bankChange = ['bankName', 'bankAccountName', 'bankAccountNumber', 'bankBranch'].some(
        k => body[k] !== undefined
      );
      const actionType = bankChange
        ? 'vendor_bank_change'
        : body.status === 'on_hold'
          ? 'vendor_payment_hold'
          : 'vendor';
      const gate = await db.withCompanyDb(req.auth!.companyId, tx =>
        evaluateApprovalGate(tx, req.auth!.companyId, toActor(req), {
          actionType,
          entityType: 'vendor',
          amount: 0n,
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
          message: 'Supplier master change requires approval before it is committed.',
        });
      }

      const vendor = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const updated = await updateVendor(tx, req.auth!.companyId, toActor(req), id, body);
        if (gate.request) {
          await consumeApprovalRequest(
            tx,
            req.auth!.companyId,
            toActor(req),
            gate.request.id,
            'vendor',
            id
          );
        }
        return updated;
      });
      return res.json({ vendor });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.get('/vendors/:id/ap-profile', requirePermission('vendors:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid vendor id' });
      const asOfDate = req.query.asOfDate ? String(req.query.asOfDate) : undefined;
      const profile = await db.withCompanyDb(req.auth!.companyId, tx =>
        getVendorApProfile(tx, req.auth!.companyId, id, asOfDate)
      );
      return res.json({ profile });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/vendors/:id/opening-balance', requirePermission('vendors:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid vendor id' });
      const body = req.body || {};
      const gate = await db.withCompanyDb(req.auth!.companyId, tx =>
        evaluateApprovalGate(tx, req.auth!.companyId, toActor(req), {
          actionType: 'vendor',
          entityType: 'vendor_opening_balance',
          amount: parseDecimal4(body.openingBalance ?? 0),
          businessDate: body.openingBalanceDate,
          payload: { vendorId: id, ...body },
          approvalRequestId: body.approvalRequestId ? Number(body.approvalRequestId) : null,
          idempotencyKey: body.idempotencyKey || null,
        })
      );
      if (gate.requiresApproval) {
        return res.status(202).json({
          approvalRequired: true,
          approvalRequest: gate.request,
          message: 'Supplier opening balance requires approval before posting.',
        });
      }

      const profile = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const result = await addVendorOpeningBalance(tx, req.auth!.companyId, toActor(req), id, body);
        if (gate.request) {
          await consumeApprovalRequest(
            tx,
            req.auth!.companyId,
            toActor(req),
            gate.request.id,
            'vendor',
            id
          );
        }
        return result;
      });
      return res.status(201).json({ profile });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.get('/vendors/:id/statement', requirePermission('vendors:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid vendor id' });
      const statement = await db.withCompanyDb(req.auth!.companyId, tx =>
        generateSupplierStatement(tx, req.auth!.companyId, toActor(req), {
          vendorId: id,
          periodStart: req.query.periodStart ? String(req.query.periodStart) : undefined,
          periodEnd: req.query.periodEnd ? String(req.query.periodEnd) : undefined,
          saveSnapshot: req.query.saveSnapshot === 'true',
        })
      );
      return res.json({ statement });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.get('/vendors/:id/statements', requirePermission('vendors:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid vendor id' });
      const statements = await db.withCompanyDb(req.auth!.companyId, tx =>
        listVendorStatements(tx, req.auth!.companyId, id, Number(req.query.limit) || 25)
      );
      return res.json({ statements });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.get('/vendors/:id/statements/:statementId', requirePermission('vendors:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const statementId = Number(req.params.statementId);
      if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(statementId) || statementId <= 0) {
        return res.status(400).json({ error: 'Invalid vendor or statement id' });
      }
      const statement = await db.withCompanyDb(req.auth!.companyId, tx =>
        getVendorStatement(tx, req.auth!.companyId, statementId)
      );
      if (Number(statement.vendorId) !== id) {
        return res.status(404).json({ error: 'Supplier statement not found' });
      }
      return res.json({ statement });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/vendors/:id/statement/send', requirePermission('statements:send'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid vendor id' });
      const body = req.body || {};
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        sendSupplierStatement(tx, req.auth!.companyId, toActor(req), {
          vendorId: id,
          periodStart: body.periodStart || undefined,
          periodEnd: body.periodEnd || undefined,
          recipient: body.recipient || undefined,
        })
      );
      return res.status(202).json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  // Purchase Orders
  router.get('/purchase-orders', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const purchaseOrders = await db.withCompanyDb(req.auth!.companyId, tx =>
        listPurchaseOrders(tx, req.auth!.companyId)
      );
      return res.json({ companyId: req.auth!.companyId, purchaseOrders });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  // Purchase Order Details Workspace (with authoritative 3-way matching)
  router.get('/purchase-orders/:id/workspace', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid purchase order id' });
      }
      const role = auth.role;
      const workspace = await db.withCompanyDb(auth.companyId, tx =>
        getPurchaseOrderWorkspace(tx, auth.companyId, id, {
          canWrite: hasPermission(role, 'bills:write'),
          canReadAudit: hasPermission(role, 'audit:read'),
          canReadPayables: hasPermission(role, 'bills:read'),
        })
      );
      return res.json({ workspace });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/purchase-orders', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const purchaseOrder = await db.withCompanyDb(req.auth!.companyId, tx =>
        createPurchaseOrder(tx, req.auth!.companyId, toActor(req), req.body || {})
      );
      return res.status(201).json({ purchaseOrder });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/purchase-orders/:id/receive', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid purchase order id' });
      const auth = req.auth!;
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;

      const result = await db.withCompanyDb(auth.companyId, async tx => {
        const poRes = await tx.query<{ total: string }>(
          `SELECT total::text FROM purchase_orders WHERE company_id = $1 AND id = $2`,
          [auth.companyId, id]
        );
        const amount4 = parseDecimal4(poRes.rows[0]?.total ?? 0);
        const gate = await evaluateApprovalGate(tx, auth.companyId, toActor(req), {
          actionType: 'po_receive',
          entityType: 'purchase_order',
          amount: amount4,
          businessDate: req.body?.billDate || req.body?.receiptDate,
          payload: { poId: id, ...(req.body || {}) },
          approvalRequestId: req.body?.approvalRequestId ? Number(req.body.approvalRequestId) : null,
          idempotencyKey,
        });
        if (gate.requiresApproval) {
          return { gate, received: null as any };
        }
        const received = await receivePurchaseOrderToBill(tx, auth.companyId, toActor(req), id, {
          ...(req.body || {}),
          idempotencyKey,
        });
        if (gate.request) {
          const receivedAny = received as any;
          await consumeApprovalRequest(
            tx,
            auth.companyId,
            toActor(req),
            gate.request.id,
            'bill',
            receivedAny?.bill?.id ?? 0
          );
        }
        return { gate, received };
      });

      if (result.gate.requiresApproval) {
        return res.status(202).json({
          approvalRequired: true,
          approvalRequest: result.gate.request,
          message: 'Purchase order receiving requires maker-checker approval before bill creation.',
        });
      }
      return res.status(201).json(result.received);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  // Purchase Requisitions & Demand Replenishment
  router.get('/requisitions', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const requisitions = await db.withCompanyDb(req.auth!.companyId, tx =>
        listPurchaseRequisitions(tx, req.auth!.companyId)
      );
      return res.json({ companyId: req.auth!.companyId, requisitions });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.get('/requisitions/:id/workspace', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid purchase requisition id' });
      }
      const workspace = await db.withCompanyDb(auth.companyId, tx =>
        getPurchaseRequisitionWorkspace(tx, auth.companyId, id, {
          canWrite: hasPermission(auth.role, 'bills:write'),
          canReadAudit: hasPermission(auth.role, 'audit:read'),
        })
      );
      return res.json({ workspace });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/requisitions', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const requisition = await db.withCompanyDb(req.auth!.companyId, tx =>
        createPurchaseRequisition(tx, req.auth!.companyId, toActor(req), req.body || {})
      );
      return res.status(201).json({ requisition });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/requisitions/demand', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        generateDemandRequisitions(tx, req.auth!.companyId, toActor(req), req.body || {})
      );
      return res.status(result.generated ? 201 : 200).json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/requisitions/:id/approve', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid requisition id' });
      const requisition = await db.withCompanyDb(req.auth!.companyId, tx =>
        approvePurchaseRequisition(tx, req.auth!.companyId, toActor(req), id, req.body?.note)
      );
      return res.json({ requisition });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/requisitions/:id/convert-po', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid requisition id' });
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        convertRequisitionToPurchaseOrder(tx, req.auth!.companyId, toActor(req), id, req.body || {})
      );
      return res.status(201).json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  // Supplier Bill from PO (Purchases In Transit / GRNI 3-Way Support)
  router.post('/purchase-orders/:id/bill', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid purchase order id' });
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        createSupplierBillFromPo(tx, req.auth!.companyId, toActor(req), id, {
          ...(req.body || {}),
          idempotencyKey,
        })
      );
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  // Physical Goods Receipts
  router.get('/goods-receipts', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const purchaseOrderId = req.query.purchaseOrderId ? Number(req.query.purchaseOrderId) : undefined;
      const goodsReceipts = await db.withCompanyDb(req.auth!.companyId, tx =>
        listGoodsReceipts(tx, req.auth!.companyId, purchaseOrderId)
      );
      return res.json({ companyId: req.auth!.companyId, goodsReceipts });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.get('/goods-receipts/:id/workspace', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid goods receipt id' });
      }
      const workspace = await db.withCompanyDb(auth.companyId, tx =>
        getGoodsReceiptWorkspace(tx, auth.companyId, id, {
          canReadAudit: hasPermission(auth.role, 'audit:read'),
        })
      );
      return res.json({ workspace });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/goods-receipts', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        recordGoodsReceipt(tx, req.auth!.companyId, toActor(req), {
          ...(req.body || {}),
          idempotencyKey,
        })
      );
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  // Draft PO Release -> Open
  router.post('/purchase-orders/:id/release', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid purchase order id' });
      const purchaseOrder = await db.withCompanyDb(req.auth!.companyId, tx =>
        releaseDraftPurchaseOrder(tx, req.auth!.companyId, toActor(req), id, req.body?.note ?? null)
      );
      return res.json({ purchaseOrder });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  // Automated Procurement & Replenishment Workflow
  router.get('/procurement/replenishment/plan', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const horizonDays = req.query.horizonDays ? Number(req.query.horizonDays) : undefined;
      const includeHealthy = req.query.includeHealthy === 'true';
      const plan = await db.withCompanyDb(req.auth!.companyId, tx =>
        getReplenishmentPlan(tx, req.auth!.companyId, { horizonDays, includeHealthy })
      );
      return res.json({ companyId: req.auth!.companyId, plan });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.get('/procurement/replenishment/tracking', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const runId = req.query.runId ? Number(req.query.runId) : undefined;
      if (runId !== undefined && (!Number.isInteger(runId) || runId <= 0)) {
        return res.status(400).json({ error: 'Invalid runId' });
      }
      const tracking = await db.withCompanyDb(req.auth!.companyId, tx =>
        listReplenishmentTracking(tx, req.auth!.companyId, { runId })
      );
      return res.json({ companyId: req.auth!.companyId, ...tracking });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/procurement/replenishment/execute', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const outputMode = body.outputMode === 'draft_po' ? 'draft_po' : 'requisition';
      const triggerMode = ['manual', 'scheduled', 'job_demand'].includes(body.triggerMode)
        ? body.triggerMode
        : 'manual';
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        executeAutomatedReplenishment(tx, req.auth!.companyId, toActor(req), {
          outputMode,
          triggerMode,
          requestApproval: body.requestApproval !== false,
          horizonDays: body.horizonDays ? Number(body.horizonDays) : undefined,
          forceDuplicate: Boolean(body.forceDuplicate),
          notes: body.notes ?? null,
          items: Array.isArray(body.items) ? body.items : undefined,
        })
      );
      return res.status(result.executed ? 201 : 200).json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/procurement/replenishment/runs/:id/approve', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid replenishment run id' });
      const body = req.body || {};
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        approveReplenishmentRun(tx, req.auth!.companyId, toActor(req), id, {
          note: body.note ?? null,
          convertToPo: body.convertToPo !== false,
        })
      );
      return res.json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/procurement/replenishment/runs/:id/reject', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid replenishment run id' });
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        rejectReplenishmentRun(tx, req.auth!.companyId, toActor(req), id, req.body?.reason ?? null)
      );
      return res.json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.patch('/procurement/replenishment/items/:itemId/policy', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const itemId = Number(req.params.itemId);
      if (!Number.isInteger(itemId) || itemId <= 0) return res.status(400).json({ error: 'Invalid item id' });
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        updateItemReplenishmentPolicy(tx, req.auth!.companyId, toActor(req), itemId, req.body || {})
      );
      return res.json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  // Bills
  router.get('/bills', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const vendorId = req.query.vendorId ? Number(req.query.vendorId) : undefined;
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const bills = await db.withCompanyDb(req.auth!.companyId, tx =>
        listBills(tx, req.auth!.companyId, vendorId, { startDate, endDate })
      );
      return res.json({ companyId: req.auth!.companyId, bills });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.get('/bills/:id/workspace', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid bill id' });
      }
      const workspace = await db.withCompanyDb(auth.companyId, tx =>
        getBillWorkspace(tx, auth.companyId, id, {
          canWrite: hasPermission(auth.role, 'bills:write'),
          canReadAudit: hasPermission(auth.role, 'audit:read'),
        })
      );
      return res.json({ workspace });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/bills', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const body = req.body || {};
      const amount4 = sumLineAmounts4(body.lines, 'quantity', 'unitCost');
      const gate = await db.withCompanyDb(req.auth!.companyId, tx =>
        evaluateApprovalGate(tx, req.auth!.companyId, toActor(req), {
          actionType: 'bill',
          entityType: 'bill',
          amount: amount4,
          businessDate: body.billDate,
          payload: body,
          approvalRequestId: body.approvalRequestId ? Number(body.approvalRequestId) : null,
          idempotencyKey,
        })
      );
      if (gate.requiresApproval) {
        return res.status(202).json({
          approvalRequired: true,
          approvalRequest: gate.request,
          message: 'Vendor bill requires maker-checker approval before posting.',
        });
      }

      const result = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const created = await createBill(tx, req.auth!.companyId, toActor(req), {
          ...body,
          idempotencyKey,
        });
        if (gate.request) {
          await consumeApprovalRequest(
            tx,
            req.auth!.companyId,
            toActor(req),
            gate.request.id,
            'bill',
            created.bill.id
          );
        }
        return created;
      });
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/bills/:id/void', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid bill id' });
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        voidBill(tx, req.auth!.companyId, toActor(req), id, req.body?.reason)
      );
      return res.json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/bills/:id/payment-hold', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid bill id' });
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        setBillPaymentHold(tx, req.auth!.companyId, toActor(req), {
          billId: id,
          hold: Boolean(req.body?.hold),
          reason: req.body?.reason ?? null,
        })
      );
      return res.json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/bills/:id/match/evaluate', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid bill id' });
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        evaluateThreeWayMatch(tx, req.auth!.companyId, toActor(req), id, {
          priceTolerance: req.body?.priceTolerance,
          qtyTolerance: req.body?.qtyTolerance,
        })
      );
      return res.json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/bills/:id/match/override', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid bill id' });
      const reason = String(req.body?.reason || '').trim();
      if (!reason) return res.status(400).json({ error: 'reason is required' });
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        approveBillMatchOverride(tx, req.auth!.companyId, toActor(req), { billId: id, reason })
      );
      return res.json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  // Bill Payments
  router.get('/bill-payments', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const vendorId = req.query.vendorId ? Number(req.query.vendorId) : undefined;
      const billPayments = await db.withCompanyDb(req.auth!.companyId, tx =>
        listBillPayments(tx, req.auth!.companyId, vendorId)
      );
      return res.json({ companyId: req.auth!.companyId, billPayments });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.get('/bill-payments/:id/workspace', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid supplier payment id' });
      }
      const workspace = await db.withCompanyDb(auth.companyId, tx =>
        getBillPaymentWorkspace(tx, auth.companyId, id, {
          canVoid: hasPermission(auth.role, 'bills:write'),
          canReadAudit: hasPermission(auth.role, 'audit:read'),
        })
      );
      return res.json({ workspace });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/bill-payments/batch-run', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const idempotencyKey = (req.headers['idempotency-key'] as string | undefined) || body.idempotencyKey || null;
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        executeBatchPaymentRun(tx, req.auth!.companyId, toActor(req), {
          bankAccountId: Number(body.bankAccountId),
          billIds: Array.isArray(body.billIds) ? body.billIds.map(Number) : [],
          paymentDate: body.paymentDate,
          memo: body.memo ?? null,
          idempotencyKey,
        })
      );
      return res.json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/bill-payments', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const body = req.body || {};
      const amount4 = parseDecimal4(body.amount ?? 0);
      const gate = await db.withCompanyDb(req.auth!.companyId, tx =>
        evaluateApprovalGate(tx, req.auth!.companyId, toActor(req), {
          actionType: 'bill_payment',
          entityType: 'bill_payment',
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
          message: 'Bill payment requires maker-checker approval before posting.',
        });
      }

      const result = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const created = await recordBillPayment(tx, req.auth!.companyId, toActor(req), {
          ...body,
          idempotencyKey,
        });
        if (gate.request) {
          await consumeApprovalRequest(
            tx,
            req.auth!.companyId,
            toActor(req),
            gate.request.id,
            'bill_payment',
            created.billPayment.id
          );
        }
        return created;
      });
      return res.status(result.idempotentReplay ? 200 : 201).json({
        ...result,
        payment: result.billPayment,
      });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/bill-payments/:id/void', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid bill payment id' });
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        voidBillPayment(tx, req.auth!.companyId, toActor(req), id, req.body?.reason)
      );
      return res.json(result);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  // Vendor Credits
  router.get('/vendor-credits', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const vendorId = req.query.vendorId ? Number(req.query.vendorId) : undefined;
      const vendorCredits = await db.withCompanyDb(req.auth!.companyId, tx =>
        listVendorCredits(tx, req.auth!.companyId, vendorId)
      );
      return res.json({ companyId: req.auth!.companyId, vendorCredits });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.get('/vendor-credits/:id/workspace', requirePermission('bills:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid vendor credit id' });
      }
      const workspace = await db.withCompanyDb(auth.companyId, tx =>
        getVendorCreditWorkspace(tx, auth.companyId, id, {
          canWrite: hasPermission(auth.role, 'bills:write'),
          canReadAudit: hasPermission(auth.role, 'audit:read'),
        })
      );
      return res.json({ workspace });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/vendor-credits', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const vendorCredit = await db.withCompanyDb(req.auth!.companyId, tx =>
        createVendorCredit(tx, req.auth!.companyId, toActor(req), req.body || {})
      );
      return res.status(201).json(vendorCredit);
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  router.post('/vendor-credits/:id/apply', requirePermission('bills:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid vendor credit id' });
      const vendorCredit = await db.withCompanyDb(req.auth!.companyId, tx =>
        applyVendorCreditToBill(tx, req.auth!.companyId, toActor(req), id, req.body || {})
      );
      return res.json({ vendorCredit });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  // AP Aging
  router.get('/reports/ap-aging', requirePermission('reports:read'), async (req: Request, res: Response) => {
    try {
      const asOfDate = req.query.asOfDate ? String(req.query.asOfDate) : undefined;
      const report = await db.withCompanyDb(req.auth!.companyId, tx =>
        getApAgingReport(tx, req.auth!.companyId, asOfDate)
      );
      return res.json({ report });
    } catch (err) {
      return handlePurchasingError(res, err);
    }
  });

  return router;
}
