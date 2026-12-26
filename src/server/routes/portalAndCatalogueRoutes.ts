import { Router, Request, Response, NextFunction } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import {
  createEntitlementMiddleware,
  hasEntitlement,
  resolveCompanyEntitlements,
} from '../services/entitlements.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { rateLimit } from '../rateLimiter.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import { parseCookies } from '../supabaseAuth.ts';
import { parsePositiveIntParam } from '../lib/params.ts';
import * as catalogService from '../services/publicCatalogueService.ts';
import * as portalService from '../services/customerPortalService.ts';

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
  console.error('[Portal/Catalogue Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

function extractPortalToken(req: Request): string {
  const cookies = parseCookies(req.headers.cookie);
  const fromCookie = cookies[portalService.PORTAL_SESSION_COOKIE];
  if (fromCookie) return fromCookie;
  const header = req.get('x-portal-token');
  if (header) return header.trim();
  return '';
}

function setPortalCookie(res: Response, token: string, maxAgeSec: number, isProduction: boolean) {
  const parts = [
    `${portalService.PORTAL_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
    isProduction ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax',
  ];
  res.setHeader('Set-Cookie', parts.join('; '));
}

function portalOriginGuard(req: Request, res: Response, next: NextFunction) {
  // Non-cookie bearer header (x-portal-token) is immune to CSRF.
  if (req.get('x-portal-token')) return next();
  const origin = req.get('origin');
  if (!origin) return next();
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const expectedHost = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim().toLowerCase();
    const appUrlHost = process.env.APP_URL ? new URL(process.env.APP_URL).host.toLowerCase() : '';
    if (originHost === expectedHost || (appUrlHost && originHost === appUrlHost)) {
      return next();
    }
    return res.status(403).json({ error: 'Cross-origin portal request blocked', code: 'PORTAL_CSRF_BLOCKED' });
  } catch {
    return res.status(403).json({ error: 'Invalid request origin', code: 'PORTAL_CSRF_BLOCKED' });
  }
}

async function resolveDefaultStoreCompanyId(db: ServerDatabase, requested?: string | number | null): Promise<number> {
  if (requested != null && String(requested).trim() !== '') {
    const n = Number(requested);
    if (Number.isInteger(n) && n > 0) return n;
  }
  const r = await db.withSystemDb(tx =>
    tx.query<{ id: number }>(`SELECT id FROM companies WHERE is_active = TRUE ORDER BY id ASC LIMIT 1`)
  );
  if (r.rows.length === 0) throw new AccountingError(404, 'No active storefront company found', 'COMPANY_NOT_FOUND');
  return Number(r.rows[0].id);
}

/**
 * Unauthenticated public catalogue & enquiry routes (registered BEFORE ERP auth walls).
 */
export function createPublicCatalogueRoutes(db: ServerDatabase): Router {
  const router = Router();
  const publicLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: db.config.isProduction ? 60 : 1000,
  });
  const submitLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: db.config.isProduction ? 15 : 500,
  });

  router.get('/public/catalogue/health', publicLimiter, async (_req: Request, res: Response) => {
    try {
      const ok = await db.withSystemDb(async tx => {
        const r = await tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM companies WHERE is_active = TRUE`);
        return Number(r.rows[0]?.cnt || 0) >= 0;
      });
      return res.json({
        status: ok ? 'ok' : 'degraded',
        service: 'public-catalogue-and-portal',
        catalogueAvailable: ok,
        portalEnabled: ok,
        database: ok ? 'ok' : 'error',
      });
    } catch {
      return res.status(503).json({ status: 'degraded', service: 'public-catalogue-and-portal', database: 'error' });
    }
  });

  router.get('/public/catalogue', publicLimiter, async (req: Request, res: Response) => {
    try {
      const companyId = await resolveDefaultStoreCompanyId(db, req.query.companyId as string | undefined);
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, companyId));
      if (!hasEntitlement(ent, 'sales.catalogue')) {
        return res.status(403).json({
          error: 'Public catalogue is not included in this organisation\'s subscription.',
          code: 'ENTITLEMENT_REQUIRED',
          feature: 'sales.catalogue',
          status: ent.status,
          planSlug: ent.planSlug,
        });
      }
      const data = await db.withCompanyDb(companyId, tx =>
        catalogService.listPublicCatalogue(tx, companyId, {
          category: req.query.category ? String(req.query.category) : undefined,
          itemType: req.query.itemType ? String(req.query.itemType) : undefined,
          search: req.query.search ? String(req.query.search) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
        })
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/public/companies/:companyId/catalogue', publicLimiter, async (req: Request, res: Response) => {
    try {
      const companyId = parsePositiveIntParam(req.params.companyId, 'company id');
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, companyId));
      if (!hasEntitlement(ent, 'sales.catalogue')) {
        return res.status(403).json({
          error: 'Public catalogue is not included in this organisation\'s subscription.',
          code: 'ENTITLEMENT_REQUIRED',
          feature: 'sales.catalogue',
          status: ent.status,
          planSlug: ent.planSlug,
        });
      }
      const data = await db.withCompanyDb(companyId, tx =>
        catalogService.listPublicCatalogue(tx, companyId, {
          category: req.query.category ? String(req.query.category) : undefined,
          itemType: req.query.itemType ? String(req.query.itemType) : undefined,
          search: req.query.search ? String(req.query.search) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
        })
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/public/enquiries', submitLimiter, async (req: Request, res: Response) => {
    try {
      const companyId = await resolveDefaultStoreCompanyId(db, req.body?.companyId);
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, companyId));
      if (!hasEntitlement(ent, 'sales.catalogue')) {
        return res.status(403).json({
          error: 'Online enquiries are not included in this organisation\'s subscription.',
          code: 'ENTITLEMENT_REQUIRED',
          feature: 'sales.catalogue',
          status: ent.status,
          planSlug: ent.planSlug,
        });
      }
      if (!ent.isWritable) {
        return res.status(403).json({
          error: 'This organisation\'s subscription is currently read-only.',
          code: 'SUBSCRIPTION_READ_ONLY',
          status: ent.status,
        });
      }
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const result = await db.withCompanyDb(companyId, tx =>
        catalogService.submitPublicEnquiry(tx, companyId, {
          ...(req.body || {}),
          sourceChannel: 'public_catalogue',
          idempotencyKey,
        })
      );
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ── Customer Self-Service Portal Authentication (strictly separate from ERP auth) ──
  const portalAuthLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: db.config.isProduction ? 20 : 500,
  });

  router.post('/portal/auth/login', portalAuthLimiter, async (req: Request, res: Response) => {
    try {
      const companyId = req.body?.companyId ? Number(req.body.companyId) : undefined;
      if (companyId && Number.isInteger(companyId) && companyId > 0) {
        const preEnt = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, companyId));
        if (!hasEntitlement(preEnt, 'sales.portal_esign')) {
          return res.status(403).json({
            error: 'Customer portal is not included in this organisation\'s subscription.',
            code: 'ENTITLEMENT_REQUIRED',
            feature: 'sales.portal_esign',
            status: preEnt.status,
            planSlug: preEnt.planSlug,
          });
        }
      }
      const result = await db.withSystemDb(tx =>
        portalService.authenticatePortalUser(tx, {
          companyId,
          email: String(req.body?.email || ''),
          password: String(req.body?.password || ''),
          ipAddress: req.ip || null,
          userAgent: req.get('user-agent') || null,
        })
      );
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, result.context.companyId));
      if (!hasEntitlement(ent, 'sales.portal_esign')) {
        await db.withCompanyDb(result.context.companyId, tx =>
          portalService.revokePortalSession(tx, result.context.sessionId)
        );
        return res.status(403).json({
          error: 'Customer portal is not included in this organisation\'s subscription.',
          code: 'ENTITLEMENT_REQUIRED',
          feature: 'sales.portal_esign',
          status: ent.status,
          planSlug: ent.planSlug,
        });
      }
      setPortalCookie(res, result.rawToken, 12 * 3600, db.config.isProduction);
      return res.json({
        authenticated: true,
        expiresAt: result.expiresAt,
        user: result.context,
        token: result.rawToken,
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/portal/auth/logout', portalOriginGuard, async (req: Request, res: Response) => {
    try {
      const token = extractPortalToken(req);
      if (token) {
        const ctx = await db.withSystemDb(tx => portalService.resolvePortalSession(tx, token));
        if (ctx) {
          await db.withCompanyDb(ctx.companyId, tx => portalService.revokePortalSession(tx, ctx.sessionId));
        }
      }
      setPortalCookie(res, '', 0, db.config.isProduction);
      return res.json({ loggedOut: true });
    } catch (err) {
      return handleError(res, err);
    }
  });

  const requirePortalAuth = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const token = extractPortalToken(req);
      if (!token) {
        return res.status(401).json({ error: 'Portal authentication required', code: 'PORTAL_AUTH_REQUIRED' });
      }
      const ctx = await db.withSystemDb(tx => portalService.resolvePortalSession(tx, token));
      if (!ctx) {
        return res.status(401).json({ error: 'Portal session expired or revoked', code: 'PORTAL_SESSION_INVALID' });
      }
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, ctx.companyId));
      if (!hasEntitlement(ent, 'sales.portal_esign')) {
        return res.status(403).json({
          error: 'Customer portal is not included in this organisation\'s subscription.',
          code: 'ENTITLEMENT_REQUIRED',
          feature: 'sales.portal_esign',
          status: ent.status,
          planSlug: ent.planSlug,
        });
      }
      if (req.method !== 'GET' && !ent.isWritable) {
        return res.status(403).json({
          error: 'This organisation\'s subscription is currently read-only.',
          code: 'SUBSCRIPTION_READ_ONLY',
          status: ent.status,
        });
      }
      (req as any).portalAuth = ctx;
      return next();
    } catch (err) {
      return handleError(res, err);
    }
  };

  router.get('/portal/me', requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const auth = (req as any).portalAuth as portalService.PortalAuthContext;
      const overview = await db.withCompanyDb(auth.companyId, tx => portalService.getPortalOverview(tx, auth));
      return res.json(overview);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/portal/quotes/:id/accept', portalOriginGuard, requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const auth = (req as any).portalAuth as portalService.PortalAuthContext;
      const quoteId = parsePositiveIntParam(req.params.id, 'quote id');
      const quote = await db.withCompanyDb(auth.companyId, tx =>
        portalService.acceptQuoteViaPortal(tx, auth, quoteId, req.body?.note)
      );
      return res.json(quote);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/portal/statement', requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const auth = (req as any).portalAuth as portalService.PortalAuthContext;
      const targetCustomerId = req.query.customerId
        ? parsePositiveIntParam(req.query.customerId, 'customer id')
        : auth.customerId;
      const today = new Date().toISOString().slice(0, 10);
      const start = String(req.query.periodStart || `${today.slice(0, 4)}-01-01`);
      const end = String(req.query.periodEnd || today);
      const statement = await db.withCompanyDb(auth.companyId, tx =>
        portalService.getPortalCustomerStatement(tx, auth, targetCustomerId, start, end)
      );
      return res.json({ statement });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/portal/enquiries', requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const auth = (req as any).portalAuth as portalService.PortalAuthContext;
      const enquiries = await db.withCompanyDb(auth.companyId, tx =>
        portalService.listPortalEnquiries(tx, auth)
      );
      return res.json({ enquiries });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/portal/enquiries', portalOriginGuard, requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const auth = (req as any).portalAuth as portalService.PortalAuthContext;
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const result = await db.withCompanyDb(auth.companyId, tx =>
        catalogService.submitPublicEnquiry(tx, auth.companyId, {
          ...(req.body || {}),
          customerId: auth.customerId,
          contactName: req.body?.contactName || auth.fullName,
          contactEmail: req.body?.contactEmail || auth.email,
          sourceChannel: 'customer_portal',
          idempotencyKey,
        })
      );
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/portal/payment-notifications', portalOriginGuard, requirePortalAuth, async (req: Request, res: Response) => {
    try {
      const auth = (req as any).portalAuth as portalService.PortalAuthContext;
      const idempotencyKey =
        (req.headers['idempotency-key'] as string | undefined) || req.body?.idempotencyKey || null;
      const result = await db.withCompanyDb(auth.companyId, tx =>
        portalService.submitPortalPaymentNotification(tx, auth, {
          ...(req.body || {}),
          idempotencyKey,
        })
      );
      return res.status(result.idempotentReplay ? 200 : 201).json({
        ...result,
        verificationNotice:
          'Payment notification submitted for manual finance verification. This does not automatically settle an invoice or issue a receipt.',
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  return router;
}

/**
 * Authenticated ERP admin routes for managing public catalogue, enquiries,
 * portal user accounts, and manual payment notification review.
 */
export function createPortalAndCatalogueAdminRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);
  router.use(['/catalogue/admin', '/enquiries'], requireAuth, requireEntitlement('sales.catalogue'));
  router.use('/portal/admin', requireAuth, requireEntitlement('sales.portal_esign'));

  router.get('/catalogue/admin/items', requireAuth, requirePermission('catalogue:manage'), async (req: Request, res: Response) => {
    try {
      const items = await db.withCompanyDb(req.auth!.companyId, tx =>
        catalogService.listCatalogItemsForAdmin(tx, req.auth!.companyId)
      );
      return res.json({ items });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.put('/catalogue/admin/items/:itemId', requireAuth, csrfProtection, requirePermission('catalogue:manage'), async (req: Request, res: Response) => {
    try {
      const itemId = parsePositiveIntParam(req.params.itemId, 'item id');
      const item = await db.withCompanyDb(req.auth!.companyId, tx =>
        catalogService.upsertPublicCatalogItem(tx, req.auth!.companyId, toActor(req), itemId, req.body || {})
      );
      return res.json({ item });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/enquiries', requireAuth, requirePermission('customers:read'), async (req: Request, res: Response) => {
    try {
      const enquiries = await db.withCompanyDb(req.auth!.companyId, tx =>
        catalogService.listPublicEnquiries(tx, req.auth!.companyId, {
          status: req.query.status ? String(req.query.status) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
        })
      );
      return res.json({ enquiries });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.patch('/enquiries/:id', requireAuth, csrfProtection, requirePermission('customers:write'), async (req: Request, res: Response) => {
    try {
      const id = parsePositiveIntParam(req.params.id, 'enquiry id');
      const enquiry = await db.withCompanyDb(req.auth!.companyId, tx =>
        catalogService.updateEnquiryStatus(tx, req.auth!.companyId, toActor(req), id, req.body || {})
      );
      return res.json({ enquiry });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/enquiries/:id/convert-to-quote', requireAuth, csrfProtection, requirePermission('estimates:write'), async (req: Request, res: Response) => {
    try {
      const id = parsePositiveIntParam(req.params.id, 'enquiry id');
      const quote = await db.withCompanyDb(req.auth!.companyId, tx =>
        catalogService.convertEnquiryToDraftQuote(tx, req.auth!.companyId, toActor(req), id, req.body || {})
      );
      return res.status(201).json(quote);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/portal/admin/users', requireAuth, requirePermission('portal:manage'), async (req: Request, res: Response) => {
    try {
      const customerId = req.query.customerId ? Number(req.query.customerId) : undefined;
      const users = await db.withCompanyDb(req.auth!.companyId, tx =>
        portalService.listPortalUsersForAdmin(tx, req.auth!.companyId, customerId)
      );
      return res.json({ users });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/portal/admin/users', requireAuth, csrfProtection, requirePermission('portal:manage'), async (req: Request, res: Response) => {
    try {
      const user = await db.withCompanyDb(req.auth!.companyId, tx =>
        portalService.createPortalUser(tx, req.auth!.companyId, toActor(req), req.body || {})
      );
      return res.status(201).json({ user });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.patch('/portal/admin/users/:id', requireAuth, csrfProtection, requirePermission('portal:manage'), async (req: Request, res: Response) => {
    try {
      const id = parsePositiveIntParam(req.params.id, 'portal user id');
      const user = await db.withCompanyDb(req.auth!.companyId, tx =>
        portalService.setPortalUserActive(tx, req.auth!.companyId, toActor(req), id, Boolean(req.body?.isActive))
      );
      return res.json({ user });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/portal/admin/payment-notifications', requireAuth, requirePermission('portal:manage'), async (req: Request, res: Response) => {
    try {
      const notifications = await db.withCompanyDb(req.auth!.companyId, tx =>
        portalService.listPaymentNotificationsForAdmin(
          tx,
          req.auth!.companyId,
          req.query.status ? String(req.query.status) : undefined
        )
      );
      return res.json({ notifications });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/portal/admin/payment-notifications/:id/review', requireAuth, csrfProtection, requirePermission('payments:allocate'), async (req: Request, res: Response) => {
    try {
      const id = parsePositiveIntParam(req.params.id, 'payment notification id');
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        portalService.reviewPaymentNotification(tx, req.auth!.companyId, toActor(req), id, {
          decision: req.body?.decision,
          reviewNote: req.body?.reviewNote ?? null,
        })
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  return router;
}
