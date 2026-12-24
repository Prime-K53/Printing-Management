import express, { Express, Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { ServerDatabase } from './db.ts';
import { evaluateSupabaseReadiness } from './lib/supabaseCheck.ts';
import { logger, newCorrelationId } from './logger.ts';
import {
  publishTenantChange,
  resolveRealtimeScope,
  subscribeTenantEvents,
} from './realtimeHub.ts';
import { rateLimit } from './rateLimiter.ts';
import { createAuthRouter } from './routes/authRoutes.ts';
import { createCompanyRouter } from './routes/companyRoutes.ts';
import { createUserRouter } from './routes/userRoutes.ts';
import { createAccountingRouter } from './routes/accountingRoutes.ts';
import { createFixedAssetRouter } from './routes/fixedAssetRoutes.ts';
import { createComplianceRouter } from './routes/complianceRoutes.ts';
import { createTaxRouter } from './routes/taxRoutes.ts';
import { createQuoteRouter } from './routes/quoteRoutes.ts';
import { createOcrRouter } from './routes/ocrRoutes.ts';
import { createSalesRouter } from './routes/salesRoutes.ts';
import { createPricingRouter } from './routes/pricingRoutes.ts';
import { createPurchasingRouter } from './routes/purchasingRoutes.ts';
import { createBankingRouter } from './routes/bankingRoutes.ts';
import { createExpenseRouter } from './routes/expenseRoutes.ts';
import { createBankingControlsRouter } from './routes/bankingControlsRoutes.ts';
import { createTaxComplianceControlsRouter } from './routes/taxComplianceControlsRoutes.ts';
import { createReportingControlsRouter } from './routes/reportingControlsRoutes.ts';
import { createDocumentControlRouter } from './routes/documentControlRoutes.ts';
import { createAccountingControlsRouter } from './routes/accountingControlsRoutes.ts';
import { createFinancialManagementRouter } from './routes/financialManagementRoutes.ts';
import { createApprovalRouter } from './routes/approvalRoutes.ts';
import { createReportsRouter } from './routes/reportsRoutes.ts';
import { createBackupRouter } from './routes/backupRoutes.ts';
import { createReportSchedulingRouter } from './routes/reportSchedulingRoutes.ts';
import { createPrintingRouter } from './routes/printingRoutes.ts';
import { createProductionOpsRouter } from './routes/productionOpsRoutes.ts';
import { createWalletRouter } from './routes/walletRoutes.ts';
import { createCustomerAdvanceRouter } from './routes/customerAdvanceRoutes.ts';
import { createMigrationRouter } from './routes/migrationRoutes.ts';
import { createDocumentsRouter } from './routes/documentsRoutes.ts';
import { createUploadRouter } from './routes/uploadRoutes.ts';
import { createRedesignRouter } from './routes/redesignRoutes.ts';
import { createProtectedBusinessRouter } from './routes/protectedRoutes.ts';
import { createSmartOpsRouter } from './routes/smartOpsRoutes.ts';
import { createAiRoutes } from './routes/aiRoutes.ts';
import { createPayrollRoutes } from './routes/payrollRoutes.ts';
import { createDocumentQrRoutes, renderPublicVerifyPageHandler } from './routes/documentQrRoutes.ts';
import {
  createCustomerAgreementRoutes,
  createPublicCustomerAgreementRoutes,
  renderPublicContractVerifyPageHandler,
} from './routes/customerAgreementRoutes.ts';
import { createCustomerRoutes } from './routes/customerRoutes.ts';
import { createTwoFactorRoutes } from './routes/twoFactorRoutes.ts';
import { createDeliveryRoutes } from './routes/deliveryRoutes.ts';
import { createSyncRoutes } from './routes/syncRoutes.ts';
import { createLeaveRoutes } from './routes/leaveRoutes.ts';
import { createCommunicationsRoutes } from './routes/communicationsRoutes.ts';
import { createBiRoutes } from './routes/biRoutes.ts';
import { createAdminRoutes } from './routes/adminRoutes.ts';
import { createSettingsRouter } from './routes/settingsRoutes.ts';
import { createWhatsAppDeliveryRoutes } from './routes/whatsappDeliveryRoutes.ts';
import { createNotificationRoutes } from './routes/notificationRoutes.ts';
import { createNavigationRoutes } from './routes/navigationRoutes.ts';
import { createExcelMasterDataRoutes } from './routes/excelMasterDataRoutes.ts';
import { createTransportReserveRouter } from './routes/transportReserveRoutes.ts';
import { createSalesExchangeRouter } from './routes/salesExchangeRoutes.ts';
import {
  createPortalAndCatalogueAdminRoutes,
  createPublicCatalogueRoutes,
} from './routes/portalAndCatalogueRoutes.ts';
import { csrfProtection, generateCsrfToken } from './middleware/csrf.ts';
import { createAuthMiddleware } from './middleware/auth.ts';
import { validateTwilioSignature, twilioRequestUrl } from './services/twilioSignature.ts';

export function createApiExpressApp(db: ServerDatabase): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const isProduction = process.env.NODE_ENV === 'production';

  // Security headers (HSTS, nosniff, etc.). Frameguard/COOP/CORP are disabled
  // so the app can run embedded inside the AI Studio preview iframe. CSP is
  // enabled in production (bundled assets) and disabled in dev for Vite.
  app.use(
    helmet({
      contentSecurityPolicy: isProduction ? undefined : false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: false,
      frameguard: false,
    })
  );

  // CORS: allow all in dev; in production allow APP_URL + CORS_ALLOWED_ORIGINS.
  const allowedOrigins = [
    process.env.APP_URL,
    ...(process.env.CORS_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  ].filter(Boolean) as string[];
  app.use(
    cors({
      origin: (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) => {
        if (!origin || !isProduction) return cb(null, true);
        cb(null, allowedOrigins.includes(origin));
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '6mb' }));
  app.use(express.urlencoded({ extended: false, type: 'application/x-www-form-urlencoded' }));
  app.use((req: Request, res: Response, next: NextFunction) => {
    const cid = (req.headers['x-request-id'] as string) || newCorrelationId();
    (req as any).correlationId = cid;
    res.setHeader('x-request-id', cid);
    const start = Date.now();
    res.on('finish', () => {
      const reqPath = req.originalUrl || req.path || '';
      const isApi = reqPath.startsWith('/api/');
      if (isApi || res.statusCode >= 400) {
        logger.info('http_request', { method: req.method, path: req.path, status: res.statusCode, durationMs: Date.now() - start }, cid);
      }
      if (
        req.auth?.companyId &&
        res.statusCode >= 200 &&
        res.statusCode < 300 &&
        ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)
      ) {
        const scope = resolveRealtimeScope(req.originalUrl || req.path);
        if (scope) {
          publishTenantChange({
            companyId: req.auth.companyId,
            scope,
            actorUserId: req.auth.userId,
            method: req.method,
          });
        }
      }
    });
    next();
  });

  // Public routes (no auth required) — registered first

  // NOTE: document QR verification lives in documentQrRoutes (/api/qr-verify/:token) and /verify.
  const verifyPageLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: db.config.isProduction ? 90 : 2000,
  });
  app.get('/verify', verifyPageLimiter, renderPublicVerifyPageHandler(db));
  app.get('/verify/contract', verifyPageLimiter, renderPublicContractVerifyPageHandler(db));
  app.use('/api', createPublicCustomerAgreementRoutes(db));
  app.use('/api', createPublicCatalogueRoutes(db));

  app.post('/api/twilio-webhook', (req: Request, res: Response) => {
    const ok = validateTwilioSignature({
      url: twilioRequestUrl(req),
      form: (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>,
      signature: (req.get('x-twilio-signature') as string) || null,
      authToken: db.config.twilioAuthToken,
      isProduction: db.config.isProduction,
    });
    if (!ok) {
      return res.status(403).json({ error: 'Invalid Twilio signature' });
    }
    return res.status(200).json({ received: true });
  });

  app.get('/api/health', async (_req: Request, res: Response) => {
    try {
      await db.withSystemDb(async (tx: any) => {
        await tx.query('SELECT 1');
      });
      res.json({ status: 'ok', service: 'printing-management-system', database: 'ok' });
    } catch (err: any) {
      logger.error('health_db_failure', { error: err?.message || String(err) });
      res.status(503).json({ status: 'degraded', service: 'printing-management-system', database: 'error' });
    }
  });

  // Lightweight reachability probe for offline-first sync (returns no tenant data).
  app.get('/api/sync/ping', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, serverTime: new Date().toISOString() });
  });

  app.get('/api/auth/public-config', (_req: Request, res: Response) => {
    res.json({
      supabaseUrl: db.config.supabaseUrl || null,
      supabasePublishableKey: db.config.supabasePublishableKey || null,
    });
  });

  // Development-only, secret-free readiness probe so the live server can confirm
  // whether runtime secrets (like AI Studio Secrets) activated Supabase Postgres & Storage.
  app.get('/api/supabase/status', async (_req: Request, res: Response) => {
    if (db.config.isProduction) {
      return res.status(404).json({ error: 'Not found' });
    }
    const readiness = evaluateSupabaseReadiness(db.config);
    const databaseDriver = db.config.databaseUrl ? 'postgres' : 'pglite';
    let publicTablesCount: number | null = null;
    let migrationsApplied: number | null = null;
    let companiesCount: number | null = null;
    let usersCount: number | null = null;
    try {
      await db.withSystemDb(async (tx: any) => {
        const t = await tx.query(
          `SELECT COUNT(*)::int AS cnt FROM pg_tables WHERE schemaname = 'public'`
        );
        publicTablesCount = Number(t.rows[0]?.cnt ?? 0);
        const m = await tx.query(`SELECT COUNT(*)::int AS cnt FROM schema_migrations`);
        migrationsApplied = Number(m.rows[0]?.cnt ?? 0);
        const c = await tx.query(`SELECT COUNT(*)::int AS cnt FROM companies`);
        companiesCount = Number(c.rows[0]?.cnt ?? 0);
        const u = await tx.query(`SELECT COUNT(*)::int AS cnt FROM users`);
        usersCount = Number(u.rows[0]?.cnt ?? 0);
      });
    } catch {
      // leave counts null on transient query failure
    }

    let storageBucketStatus: 'found' | 'missing' | 'unconfigured' | 'error' = 'unconfigured';
    if (
      readiness.supabaseUrl === 'ready' &&
      readiness.secretKey === 'ready' &&
      readiness.storageBucket === 'ready' &&
      db.config.supabaseStorageBucket
    ) {
      try {
        const { createSupabaseAdminClient } = await import('./supabaseAuth.ts');
        const admin = createSupabaseAdminClient(db.config);
        if (admin) {
          const { data: buckets, error } = await admin.storage.listBuckets();
          if (error) {
            storageBucketStatus = 'error';
          } else {
            storageBucketStatus = (buckets || []).some(
              b => b.name === db.config.supabaseStorageBucket
            )
              ? 'found'
              : 'missing';
          }
        }
      } catch {
        storageBucketStatus = 'error';
      }
    }

    res.json({
      databaseDriver,
      publicTablesCount,
      migrationsApplied,
      companiesCount,
      usersCount,
      storageBucketStatus,
      readiness,
    });
  });

  // CSRF token endpoint — authenticated, bound to the caller's server session.
  const { requireAuth: requireAuthForCsrf } = createAuthMiddleware(db);
  app.get('/api/auth/csrf-token', requireAuthForCsrf, (req: Request, res: Response) => {
    const sessionId = String(req.auth?.sessionId ?? 'anon');
    const token = generateCsrfToken(sessionId);
    res.setHeader('X-CSRF-Token', token);
    return res.json({ csrfToken: token });
  });

  // Server-authenticated, strictly tenant-scoped real-time invalidation stream (SSE).
  // Carries metadata only ({ type, companyId, scope, timestamp }) — never row payloads.
  app.get('/api/realtime/events', requireAuthForCsrf, (req: Request, res: Response) => {
    const auth = req.auth;
    if (!auth || !auth.companyId) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const unsubscribe = subscribeTenantEvents(auth.companyId, auth.userId, res);
    res.write(
      `event: connected\ndata: ${JSON.stringify({ type: 'connected', companyId: auth.companyId })}\n\n`
    );

    const keepAlive = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': keepalive\n\n');
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  if (db.config.isProduction) {
    app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, max: 30 }), createAuthRouter(db));
    app.use('/api', rateLimit({ windowMs: 60 * 1000, max: 600 }));
  } else {
    app.use('/api/auth', createAuthRouter(db));
  }
  app.use('/api', createCommunicationsRoutes(db));
  app.use('/api', createWhatsAppDeliveryRoutes(db));
  app.use('/api', createNotificationRoutes(db));
  app.use('/api', createNavigationRoutes(db));
  app.use('/api', createExcelMasterDataRoutes(db));
  app.use('/api', createDocumentQrRoutes(db));
  app.use('/api', createUserRouter(db));
  app.use('/api', createDocumentsRouter(db));
  app.use('/api', createUploadRouter(db));
  app.use('/api', createRedesignRouter(db));
  app.use('/api', createProtectedBusinessRouter(db));
  app.use('/api', createSmartOpsRouter(db));
  app.use('/api', createAiRoutes(db));
  app.use('/api', createPayrollRoutes(db));
  app.use('/api', createCustomerRoutes(db));
  app.use('/api', createCustomerAgreementRoutes(db));
  app.use('/api', createTwoFactorRoutes(db));
  app.use('/api', createDeliveryRoutes(db));
  app.use('/api', createSyncRoutes(db));
  app.use('/api', createLeaveRoutes(db));
  app.use('/api', createBiRoutes(db));
  app.use('/api', createAdminRoutes(db));
  app.use('/api', createSettingsRouter(db));
  app.use('/api/companies', createCompanyRouter(db));
  app.use('/api', createAccountingRouter(db));
  app.use('/api', createFixedAssetRouter(db));
  app.use('/api', createTaxRouter(db));
  app.use('/api', createComplianceRouter(db));
  app.use('/api', createQuoteRouter(db));
  app.use('/api', createOcrRouter(db));
  app.use('/api', createSalesRouter(db));
  app.use('/api', createPricingRouter(db));
  app.use('/api', createPurchasingRouter(db));
  app.use('/api', createBankingRouter(db));
  app.use('/api', createExpenseRouter(db));
  app.use('/api', createBankingControlsRouter(db));
  app.use('/api', createTaxComplianceControlsRouter(db));
  app.use('/api', createReportingControlsRouter(db));
  app.use('/api', createDocumentControlRouter(db));
  app.use('/api', createAccountingControlsRouter(db));
  app.use('/api', createFinancialManagementRouter(db));
  app.use('/api', createApprovalRouter(db));
  app.use('/api', createReportsRouter(db));
  app.use('/api', createBackupRouter(db));
  app.use('/api', createReportSchedulingRouter(db));
  app.use('/api', createPrintingRouter(db));
  app.use('/api', createProductionOpsRouter(db));
  app.use('/api', createWalletRouter(db));
  app.use('/api', createCustomerAdvanceRouter(db));
  app.use('/api', createMigrationRouter(db));
  app.use('/api', createTransportReserveRouter(db));
  app.use('/api', createSalesExchangeRouter(db));
  app.use('/api', createPortalAndCatalogueAdminRoutes(db));

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API route not found' });
  });

  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    const cid = (req as any).correlationId;
    logger.error('unhandled_error', { path: req.path, method: req.method, error: err?.message || String(err) }, cid);
    res.status(500).json({ error: 'Internal server error', requestId: cid });
  });

  return app;
}