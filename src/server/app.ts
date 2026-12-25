import express, { Express, Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { ServerDatabase } from './db.ts';
import {
  detectSupabasePoolMode,
  evaluateSupabaseReadiness,
  validateDistinctBuckets,
} from './lib/supabaseCheck.ts';
import { loadMigrations } from '../../db/migrator.ts';
import { captureReconciliationSnapshot } from './services/supabaseMigrationService.ts';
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
import { createCustomerIntelligenceRoutes } from './routes/customerIntelligenceRoutes.ts';
import { createEnterpriseIntelligenceRoutes } from './routes/enterpriseIntelligenceRoutes.ts';
import { createTwoFactorRoutes } from './routes/twoFactorRoutes.ts';
import { createDeliveryRoutes } from './routes/deliveryRoutes.ts';
import { createSyncRoutes } from './routes/syncRoutes.ts';
import { createLeaveRoutes } from './routes/leaveRoutes.ts';
import { createSubscriptionRoutes } from './routes/subscriptionRoutes.ts';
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
      poolMode: detectSupabasePoolMode(db.config.databaseUrl),
      publicTablesCount,
      migrationsApplied,
      companiesCount,
      usersCount,
      storageBucketStatus,
      readiness,
    });
  });

  // Development-only, read-only, secret-free live verification audit for Supabase Postgres & Storage.
  app.get('/api/supabase/audit', async (_req: Request, res: Response) => {
    if (db.config.isProduction) {
      return res.status(404).json({ error: 'Not found' });
    }
    const readiness = evaluateSupabaseReadiness(db.config);
    const poolMode = detectSupabasePoolMode(db.config.databaseUrl);
    const bucketSeparation = validateDistinctBuckets(
      db.config.supabaseStorageBucket,
      db.config.supabasePublicCatalogBucket
    );

    const report: Record<string, unknown> = {
      databaseDriver: db.config.databaseUrl ? 'postgres' : 'pglite',
      poolMode,
      readiness,
      bucketSeparation,
    };

    try {
      await db.withSystemDb(async (tx: any) => {
        const meta = await tx.query(
          `SELECT current_user AS current_user,
                  current_database() AS current_database,
                  version() AS version,
                  (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS ssl_active`
        ).catch(async () =>
          tx.query(
            `SELECT current_user AS current_user,
                    current_database() AS current_database,
                    version() AS version,
                    NULL::boolean AS ssl_active`
          )
        );
        report.connection = meta.rows[0] ?? null;

        const exts = await tx.query(
          `SELECT extname, extversion FROM pg_extension ORDER BY extname ASC`
        );
        report.extensions = exts.rows;

        // Compare applied schema_migrations against all disk migrations
        const diskMigs = loadMigrations();
        const appMigs = await tx.query(
          `SELECT version, name, checksum_sha256 FROM schema_migrations ORDER BY version ASC`
        );
        const appMap = new Map<string, string>(
          appMigs.rows.map((r: any) => [String(r.version), String(r.checksum_sha256).trim()])
        );
        const missingOnTarget = diskMigs.filter(m => !appMap.has(m.version)).map(m => m.version);
        const checksumMismatches = diskMigs
          .filter(m => {
            const rec = appMap.get(m.version);
            return rec && rec !== m.checksumSha256 && rec !== m.checksumSha256Normalized;
          })
          .map(m => m.version);
        report.migrations = {
          diskCount: diskMigs.length,
          appliedCount: appMigs.rows.length,
          latestApplied: appMigs.rows.length ? appMigs.rows[appMigs.rows.length - 1].version : null,
          missingOnTarget,
          checksumMismatches,
        };

        // RLS audit across all public tenant tables
        const rlsAudit = await tx.query(`
          SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
                 EXISTS (
                   SELECT 1 FROM information_schema.columns col
                    WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'company_id'
                 ) AS has_company_id,
                 (SELECT COUNT(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policy_count
            FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r'
        `);
        const tenantNoRls = rlsAudit.rows
          .filter((r: any) => r.has_company_id && !r.relrowsecurity)
          .map((r: any) => r.relname);
        const tenantNoForce = rlsAudit.rows
          .filter((r: any) => r.has_company_id && !r.relforcerowsecurity)
          .map((r: any) => r.relname);
        const tenantNoPolicy = rlsAudit.rows
          .filter((r: any) => r.has_company_id && Number(r.policy_count) === 0)
          .map((r: any) => r.relname);

        const exposedGrants = await tx.query(`
          SELECT grantee, table_name, COUNT(*)::int AS privs
            FROM information_schema.role_table_grants
           WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')
           GROUP BY grantee, table_name
        `);
        const mbGrants = await tx.query(`
          SELECT grantee, privilege_type
            FROM information_schema.role_table_grants
           WHERE table_schema = 'public' AND table_name = 'migration_batches' AND grantee = 'pms_app_role'
        `);
        const custUpdateCols = await tx.query(`
          SELECT column_name
            FROM information_schema.column_privileges
           WHERE table_schema = 'public'
             AND table_name = 'customers'
             AND grantee = 'pms_app_role'
             AND privilege_type = 'UPDATE'
           ORDER BY column_name ASC
        `);

        // SECURITY DEFINER audit (ownership, search_path, and public/anon/authenticated execute)
        const secDefs = await tx.query(`
          SELECT p.proname,
                 pg_get_userbyid(p.proowner) AS owner,
                 p.proconfig,
                 has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
                 has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
                 has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
            FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.prosecdef = TRUE
           ORDER BY p.proname ASC
        `).catch(async () =>
          tx.query(`
            SELECT p.proname,
                   pg_get_userbyid(p.proowner) AS owner,
                   p.proconfig,
                   FALSE AS anon_exec,
                   FALSE AS auth_exec,
                   has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
              FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = 'public' AND p.prosecdef = TRUE
             ORDER BY p.proname ASC
          `)
        );

        const pmsAppRoleCheck = await tx.query(
          `SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
             FROM pg_roles
            WHERE rolname = 'pms_app_role'`
        );

        report.security = {
          tenantTablesTotal: rlsAudit.rows.filter((r: any) => r.has_company_id).length,
          tenantNoRls,
          tenantNoForce,
          tenantNoPolicy,
          exposedAnonAuthenticatedGrants: exposedGrants.rows,
          migrationBatchesAppRoleGrants: mbGrants.rows,
          pmsAppRole: pmsAppRoleCheck.rows[0] ?? null,
          customersUpdateColumnCount: custUpdateCols.rows.length,
          customersHasDoNotContactUpdate: custUpdateCols.rows.some(
            (r: any) => r.column_name === 'do_not_contact'
          ),
          securityDefinerFunctions: secDefs.rows.map((f: any) => ({
            name: f.proname,
            owner: f.owner,
            hasSearchPath:
              Array.isArray(f.proconfig) &&
              f.proconfig.some((c: string) => c.startsWith('search_path=')),
            searchPath: Array.isArray(f.proconfig)
              ? f.proconfig.find((c: string) => c.startsWith('search_path=')) ?? null
              : null,
            anonExec: Boolean(f.anon_exec),
            authExec: Boolean(f.auth_exec),
            publicExec: Boolean(f.public_exec),
          })),
        };

        // Snapshot (exact BigInt financial totals, object counts, FIFO & storage manifest)
        const snap = await captureReconciliationSnapshot(tx);
        report.reconciliationSnapshot = {
          schemaMigrationCount: snap.schemaMigrationCount,
          latestMigrationVersion: snap.latestMigrationVersion,
          objects: snap.objects,
          totalsScaled4: snap.totalsScaled4,
          fifo: snap.fifo,
          storedFiles: snap.storedFiles,
          populatedCoreTables: {
            companies: snap.tableRowCounts.companies ?? 0,
            users: snap.tableRowCounts.users ?? 0,
            customers: snap.tableRowCounts.customers ?? 0,
            invoices: snap.tableRowCounts.invoices ?? 0,
            journal_transactions: snap.tableRowCounts.journal_transactions ?? 0,
            journal_lines: snap.tableRowCounts.journal_lines ?? 0,
            customer_advances: snap.tableRowCounts.customer_advances ?? 0,
            audit_log: snap.tableRowCounts.audit_log ?? 0,
          },
        };
      });

      // Live RLS fail-closed & tenant isolation check (strictly read-only!)
      const isolation: Record<string, unknown> = {};
      const coIds = await db.withSystemDb(async (tx: any) => {
        const r = await tx.query(`SELECT id::int AS id FROM companies ORDER BY id ASC LIMIT 2`);
        return r.rows.map((x: any) => Number(x.id));
      });
      if (coIds.length >= 2) {
        const [coA, coB] = coIds;
        const seeA = await db.withCompanyDb(coA, async (tx: any) => {
          const r = await tx.query(
            `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE company_id = $1)::int AS own FROM customers`,
            [coA]
          );
          return r.rows[0];
        });
        const seeB = await db.withCompanyDb(coB, async (tx: any) => {
          const r = await tx.query(
            `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE company_id = $1)::int AS own FROM customers`,
            [coB]
          );
          return r.rows[0];
        });
        const crossCheck = await db.withCompanyDb(coA, async (tx: any) => {
          const r = await tx.query(
            `SELECT COUNT(*)::int AS leaked FROM customers WHERE company_id = $1`,
            [coB]
          );
          return Number(r.rows[0]?.leaked ?? 0);
        });
        const mbBlocked = await db.withCompanyDb(coA, async (tx: any) => {
          try {
            await tx.query(`SELECT COUNT(*) FROM migration_batches`);
            return false;
          } catch {
            return true;
          }
        });
        isolation.companyA = seeA;
        isolation.companyB = seeB;
        isolation.crossCompanyLeakedRows = crossCheck;
        isolation.migrationBatchesBlockedForAppRole = mbBlocked;
      } else {
        isolation.note = `Fewer than 2 companies (${coIds.length}) available for cross-tenant probe.`;
      }
      report.isolation = isolation;

      // Live Auth JWKS & Settings HTTP probe (no secrets returned)
      const authChecks: Record<string, unknown> = {};
      if (readiness.jwksUrl === 'ready') {
        const jwksRes = await fetch(db.config.supabaseJwksUrl).catch(() => null);
        authChecks.jwksHttpStatus = jwksRes?.status ?? null;
      }
      if (readiness.supabaseUrl === 'ready' && readiness.publishableKey === 'ready') {
        const settingsRes = await fetch(`${db.config.supabaseUrl}/auth/v1/settings`, {
          headers: { apikey: db.config.supabasePublishableKey },
        }).catch(() => null);
        authChecks.settingsHttpStatus = settingsRes?.status ?? null;
      }
      report.authChecks = authChecks;

      // Live Storage bucket inventory (names & public flag only — zero objects/secrets)
      if (readiness.supabaseUrl === 'ready' && readiness.secretKey === 'ready') {
        const { createSupabaseAdminClient } = await import('./supabaseAuth.ts');
        const admin = createSupabaseAdminClient(db.config);
        if (admin) {
          const { data: buckets, error } = await admin.storage.listBuckets();
          report.storageBuckets = error
            ? { error: error.message }
            : (buckets || []).map(b => ({ name: b.name, public: Boolean(b.public) }));
        }
      } else {
        report.storageBuckets = 'unconfigured';
      }
    } catch (err: any) {
      report.error = err?.message || String(err);
    }

    return res.json(report);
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
  app.use('/api', createSubscriptionRoutes(db));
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
  app.use('/api', createCustomerIntelligenceRoutes(db));
  app.use('/api', createEnterpriseIntelligenceRoutes(db));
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