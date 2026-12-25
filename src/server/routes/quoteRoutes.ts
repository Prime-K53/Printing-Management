import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import { parsePositiveIntParam } from '../lib/params.ts';
import { hasPermission } from '../permissions.ts';
import { Transaction } from '@electric-sql/pglite';
import { parseDecimal4 } from '../lib/decimal.ts';
import { checkRouteIdempotency, parsePaginationParams, saveRouteIdempotency } from '../services/commercialHelpers.ts';
import { consumeApprovalRequest, evaluateApprovalGate } from '../services/approvalService.ts';
import * as quoteService from '../services/quoteService.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const pgCode = (err as any)?.code;
  if (pgCode === '23505') return res.status(409).json({ error: 'Duplicate record', code: 'DUPLICATE_KEY' });
  if (pgCode === '23503') return res.status(409).json({ error: 'Related record is required or in use', code: 'FOREIGN_KEY_CONSTRAINT' });
  const requestId = `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  console.error(`[Quote Route Error ${requestId}]`, err);
  return res.status(500).json({ error: 'Internal server error', code: 'INTERNAL_ERROR', requestId });
}

export function createQuoteRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);
  router.use(requireAuth, csrfProtection);
  const goldQuoteGuard = requireEntitlement('sales.crm');
  router.use('/quotes/pipeline', goldQuoteGuard);
  router.post('/quotes/:id/approve', goldQuoteGuard);
  router.post('/quotes/:id/reject', goldQuoteGuard);
  router.post('/quotes/:id/resend', goldQuoteGuard);
  router.post('/quotes/:id/renew', goldQuoteGuard);
  router.post('/quotes/:id/duplicate', goldQuoteGuard);
  router.patch('/quotes/:id/commercial', goldQuoteGuard);

  const runIdem = async <T>(
    companyId: number,
    route: string,
    key: string | null | undefined,
    payload: unknown,
    actorUserId: number,
    successStatus: number,
    fn: (tx: Transaction) => Promise<T>
  ): Promise<{ replay: boolean; status: number; body: T }> =>
    db.withCompanyDb(companyId, async tx => {
      const idem = await checkRouteIdempotency<T>(tx, companyId, route, key, payload);
      if (idem.hit) return { replay: true, status: idem.statusCode, body: idem.response };
      const body = await fn(tx);
      await saveRouteIdempotency(tx, companyId, route, key, idem.payloadHash, successStatus, body, actorUserId);
      return { replay: false, status: successStatus, body };
    });

  router.get('/quotes', requirePermission('estimates:read'), async (req: Request, res: Response) => {
    try {
      const includeCosts = hasPermission(req.auth!.role, 'estimates:read_costs');
      const pagination = parsePaginationParams(req.query as Record<string, any>);
      const status = req.query.status ? String(req.query.status) : undefined;
      const customerId = req.query.customerId ? Number(req.query.customerId) : undefined;
      if (pagination.enabled || pagination.search || status || customerId) {
        const result = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
          quoteService.listQuotesPaginated(tx, req.auth!.companyId, includeCosts, pagination, {
            status,
            customerId,
          })
        );
        return res.json({
          companyId: req.auth!.companyId,
          costDetailsIncluded: includeCosts,
          quotes: result.quotes,
          pagination: result.pagination,
        });
      }
      const quotes = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
        quoteService.listQuotes(tx, req.auth!.companyId, includeCosts)
      );
      return res.json({ companyId: req.auth!.companyId, costDetailsIncluded: includeCosts, quotes });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/quotes/pipeline', requirePermission('estimates:read'), async (req: Request, res: Response) => {
    try {
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const expiringSoonDays = req.query.expiringSoonDays ? Number(req.query.expiringSoonDays) : undefined;
      const pipeline = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
        quoteService.getQuotePipelineSummary(tx, req.auth!.companyId, {
          startDate,
          endDate,
          expiringSoonDays,
        })
      );
      return res.json(pipeline);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/quotes/:id', requirePermission('estimates:read'), async (req: Request, res: Response) => {
    try {
      const id = parsePositiveIntParam(req.params.id, 'quote id');
      const includeCosts = hasPermission(req.auth!.role, 'estimates:read_costs');
      // Internal notes are stripped server-side without estimates:write.
      const includeInternal = hasPermission(req.auth!.role, 'estimates:write');
      const includeTransportReserve = hasPermission(req.auth!.role, 'transport_reserve:read');
      const quote = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
        quoteService.getQuote(
          tx,
          req.auth!.companyId,
          id,
          includeCosts,
          includeInternal,
          includeTransportReserve
        )
      );
      return res.json({ ...quote, costDetailsIncluded: includeCosts });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/quotes', requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const includeCosts = hasPermission(req.auth!.role, 'estimates:read_costs');
      const includeTransportReserve = hasPermission(req.auth!.role, 'transport_reserve:read');
      const quote = await db.withCompanyDb(req.auth!.companyId, async (tx: Transaction) => {
        const created = await quoteService.createQuote(tx, req.auth!.companyId, toActor(req), req.body || {});
        return quoteService.getQuote(
          tx,
          req.auth!.companyId,
          Number(created.quote.id),
          includeCosts,
          true,
          includeTransportReserve
        );
      });
      return res.status(201).json(quote);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/quotes/:id/versions', requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const id = parsePositiveIntParam(req.params.id, 'quote id');
      const includeCosts = hasPermission(req.auth!.role, 'estimates:read_costs');
      const includeTransportReserve = hasPermission(req.auth!.role, 'transport_reserve:read');
      const quote = await db.withCompanyDb(req.auth!.companyId, async (tx: Transaction) => {
        await quoteService.addQuoteVersion(tx, req.auth!.companyId, toActor(req), id, req.body || {});
        return quoteService.getQuote(
          tx,
          req.auth!.companyId,
          id,
          includeCosts,
          true,
          includeTransportReserve
        );
      });
      return res.status(201).json(quote);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/quotes/:id/status', requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const id = parsePositiveIntParam(req.params.id, 'quote id');
      const includeCosts = hasPermission(req.auth!.role, 'estimates:read_costs');
      const includeTransportReserve = hasPermission(req.auth!.role, 'transport_reserve:read');
      const quote = await db.withCompanyDb(req.auth!.companyId, async (tx: Transaction) => {
        await quoteService.setQuoteStatus(tx, req.auth!.companyId, toActor(req), id, req.body?.status);
        return quoteService.getQuote(
          tx,
          req.auth!.companyId,
          id,
          includeCosts,
          true,
          includeTransportReserve
        );
      });
      return res.json(quote);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/quotes/:id/approve', requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid quote id' });
      const key = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const r = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const idem = await checkRouteIdempotency(tx, req.auth!.companyId, 'quote_approve', key, { id });
        if (idem.hit) return { replay: true, status: idem.statusCode, body: idem.response };
        const body = await quoteService.approveQuote(tx, req.auth!.companyId, toActor(req), id, req.body?.note);
        await saveRouteIdempotency(tx, req.auth!.companyId, 'quote_approve', key, idem.payloadHash, 200, body, toActor(req).userId);
        return { replay: false, status: 200, body };
      });
      return res.status(r.status).json({ quote: (r.body as any)?.quote ?? r.body });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/quotes/:id/reject', requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid quote id' });
      const key = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const r = await db.withCompanyDb(req.auth!.companyId, async tx => {
        const idem = await checkRouteIdempotency(tx, req.auth!.companyId, 'quote_reject', key, { id });
        if (idem.hit) return { replay: true, status: idem.statusCode, body: idem.response };
        const body = await quoteService.rejectQuote(tx, req.auth!.companyId, toActor(req), id, req.body?.reason);
        await saveRouteIdempotency(tx, req.auth!.companyId, 'quote_reject', key, idem.payloadHash, 200, body, toActor(req).userId);
        return { replay: false, status: 200, body };
      });
      return res.status(r.status).json({ quote: (r.body as any)?.quote ?? r.body });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/quotes/:id/convert', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = parsePositiveIntParam(req.params.id, 'quote id');
      const key = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const auth = req.auth!;
      const outcome = await db.withCompanyDb(auth.companyId, async tx => {
        const idem = await checkRouteIdempotency<any>(tx, auth.companyId, 'quote_convert', key, { id });
        if (idem.hit) return { status: idem.statusCode, body: idem.response };

        const qRes = await tx.query<{ total: string; created_at: string }>(
          `SELECT total::text, created_at::text FROM quotes WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [auth.companyId, id]
        );
        const amount4 = parseDecimal4(qRes.rows[0]?.total ?? 0);
        const gate = await evaluateApprovalGate(tx, auth.companyId, toActor(req), {
          actionType: 'estimate_conversion',
          entityType: 'estimate',
          amount: amount4,
          businessDate: req.body?.invoiceDate || qRes.rows[0]?.created_at?.slice(0, 10),
          payload: { quoteId: id, ...(req.body || {}) },
          approvalRequestId: req.body?.approvalRequestId ? Number(req.body.approvalRequestId) : null,
          idempotencyKey: key,
        });
        if (gate.requiresApproval) {
          return {
            status: 202,
            body: {
              approvalRequired: true,
              approvalRequest: gate.request,
              message: 'Quote/estimate conversion requires maker-checker approval before invoice creation.',
            },
          };
        }

        const body = await quoteService.convertQuoteToInvoice(tx, auth.companyId, toActor(req), id);
        if (gate.request) {
          await consumeApprovalRequest(
            tx,
            auth.companyId,
            toActor(req),
            gate.request.id,
            'invoice',
            Number((body as any)?.invoice?.id ?? 0)
          );
        }
        await saveRouteIdempotency(tx, auth.companyId, 'quote_convert', key, idem.payloadHash, 200, body, toActor(req).userId);
        return { status: 200, body };
      });
      return res.status(outcome.status).json(outcome.body);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/quotes/:id/convert-and-complete', requirePermission('invoices:write'), async (req: Request, res: Response) => {
    try {
      const id = parsePositiveIntParam(req.params.id, 'quote id');
      const key = (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const auth = req.auth!;
      const outcome = await db.withCompanyDb(auth.companyId, async tx => {
        const idem = await checkRouteIdempotency<any>(tx, auth.companyId, 'quote_convert_and_complete', key, {
          id,
          invoiceDate: req.body?.invoiceDate ?? null,
          dueDate: req.body?.dueDate ?? null,
          recipientName: req.body?.recipientName ?? null,
        });
        if (idem.hit) return { status: idem.statusCode, body: idem.response };

        const qRes = await tx.query<{ total: string; created_at: string }>(
          `SELECT total::text, created_at::text FROM quotes WHERE company_id = $1 AND id = $2 LIMIT 1`,
          [auth.companyId, id]
        );
        const amount4 = parseDecimal4(qRes.rows[0]?.total ?? 0);
        const gate = await evaluateApprovalGate(tx, auth.companyId, toActor(req), {
          actionType: 'estimate_conversion',
          entityType: 'estimate',
          amount: amount4,
          businessDate: req.body?.invoiceDate || qRes.rows[0]?.created_at?.slice(0, 10),
          payload: { quoteId: id, ...(req.body || {}) },
          approvalRequestId: req.body?.approvalRequestId ? Number(req.body.approvalRequestId) : null,
          idempotencyKey: key,
        });
        if (gate.requiresApproval) {
          return {
            status: 202,
            body: {
              approvalRequired: true,
              approvalRequest: gate.request,
              message: 'Quote conversion requires maker-checker approval before completion.',
            },
          };
        }

        const body = await quoteService.convertAndCompleteQuote(tx, auth.companyId, toActor(req), id, {
          ...(req.body || {}),
          idempotencyKey: key,
        });
        if (gate.request) {
          await consumeApprovalRequest(
            tx,
            auth.companyId,
            toActor(req),
            gate.request.id,
            'invoice',
            Number((body as any)?.invoice?.id ?? 0)
          );
        }
        await saveRouteIdempotency(tx, auth.companyId, 'quote_convert_and_complete', key, idem.payloadHash, 201, body, toActor(req).userId);
        return { status: 201, body };
      });
      return res.status(outcome.status).json(outcome.body);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/quotes/:id/resend', requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid quote id' });
      const includeCosts = hasPermission(req.auth!.role, 'estimates:read_costs');
      const includeTransportReserve = hasPermission(req.auth!.role, 'transport_reserve:read');
      const quote = await db.withCompanyDb(req.auth!.companyId, async (tx: Transaction) => {
        await quoteService.resendQuote(tx, req.auth!.companyId, toActor(req), id);
        return quoteService.getQuote(tx, req.auth!.companyId, id, includeCosts, true, includeTransportReserve);
      });
      return res.json(quote);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/quotes/:id/renew', requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid quote id' });
      const includeCosts = hasPermission(req.auth!.role, 'estimates:read_costs');
      const includeTransportReserve = hasPermission(req.auth!.role, 'transport_reserve:read');
      const quote = await db.withCompanyDb(req.auth!.companyId, async (tx: Transaction) => {
        await quoteService.renewQuote(tx, req.auth!.companyId, toActor(req), id, req.body?.validUntil);
        return quoteService.getQuote(tx, req.auth!.companyId, id, includeCosts, true, includeTransportReserve);
      });
      return res.json(quote);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/quotes/:id/duplicate', requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid quote id' });
      const includeCosts = hasPermission(req.auth!.role, 'estimates:read_costs');
      const includeTransportReserve = hasPermission(req.auth!.role, 'transport_reserve:read');
      const quote = await db.withCompanyDb(req.auth!.companyId, async (tx: Transaction) => {
        const dup = await quoteService.duplicateQuote(tx, req.auth!.companyId, toActor(req), id);
        return quoteService.getQuote(
          tx,
          req.auth!.companyId,
          Number(dup.quote.id),
          includeCosts,
          true,
          includeTransportReserve
        );
      });
      return res.status(201).json(quote);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.patch('/quotes/:id/commercial', requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid quote id' });
      const includeCosts = hasPermission(req.auth!.role, 'estimates:read_costs');
      const includeTransportReserve = hasPermission(req.auth!.role, 'transport_reserve:read');
      const quote = await db.withCompanyDb(req.auth!.companyId, async (tx: Transaction) => {
        await quoteService.updateQuoteCommercial(tx, req.auth!.companyId, toActor(req), id, req.body || {});
        return quoteService.getQuote(tx, req.auth!.companyId, id, includeCosts, true, includeTransportReserve);
      });
      return res.json(quote);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.delete('/quotes/:id', requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid quote id' });
      const result = await db.withCompanyDb(req.auth!.companyId, (tx: Transaction) =>
        quoteService.deleteQuote(tx, req.auth!.companyId, toActor(req), id)
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  return router;
}
