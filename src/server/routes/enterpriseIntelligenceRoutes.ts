import { Router, Request, Response } from 'express';
import { Transaction } from '@electric-sql/pglite';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import { parsePositiveIntParam } from '../lib/params.ts';
import {
  AUTHORITY_POLICY,
  HIGH_IMPACT_HUMAN_ONLY_ACTIONS,
  getCashFlowOutlook,
  getEnterpriseDashboard,
  getFindingDetail,
  getForecastBacktest,
  getInventoryForecast,
  getMonitoringConfig,
  getOperationsHealth,
  getProductionIntelligence,
  getSupplierIntelligence,
  listActionCentre,
  prepareActionFromFinding,
  runEnterpriseMonitoringSweep,
  updateFindingLifecycle,
  upsertMonitoringConfig,
} from '../services/enterpriseIntelligenceService.ts';

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  console.error('[Enterprise Intelligence Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

export function createEnterpriseIntelligenceRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requireReadOrWrite, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  router.use('/enterprise-intelligence', requireAuth, csrfProtection, rejectCrossCompanyParams, requireEntitlement('ai.intelligence'));

  // Unified Enterprise Intelligence Dashboard
  router.get('/enterprise-intelligence/dashboard', requirePermission('bi:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const data = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        getEnterpriseDashboard(tx, auth.companyId, auth.role)
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Enterprise AI Action Centre
  router.get('/enterprise-intelligence/action-centre', requireReadOrWrite('ai:read', 'bi:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const data = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        listActionCentre(tx, auth.companyId, {
          hub: req.query.hub ? String(req.query.hub) : undefined,
          category: req.query.category ? String(req.query.category) : undefined,
          priority: req.query.priority ? String(req.query.priority) : undefined,
          severity: req.query.severity ? String(req.query.severity) : undefined,
          status: req.query.status ? String(req.query.status) : undefined,
          assignedToUserId: req.query.assignedToUserId ? Number(req.query.assignedToUserId) : undefined,
          fromDate: req.query.fromDate ? String(req.query.fromDate) : undefined,
          toDate: req.query.toDate ? String(req.query.toDate) : undefined,
          search: req.query.search ? String(req.query.search) : undefined,
          limit: req.query.limit ? Number(req.query.limit) : undefined,
        })
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Finding detail + append-only lifecycle history
  router.get('/enterprise-intelligence/findings/:id', requireReadOrWrite('ai:read', 'bi:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = parsePositiveIntParam(req.params.id, 'finding id');
      const data = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        getFindingDetail(tx, auth.companyId, id)
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Update finding lifecycle (acknowledge, investigate, assign, dismiss w/ reason, resolve)
  router.patch('/enterprise-intelligence/findings/:id', requirePermission('ai:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = parsePositiveIntParam(req.params.id, 'finding id');
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      const body = req.body || {};
      const finding = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        updateFindingLifecycle(tx, auth.companyId, actor, id, {
          status: body.status !== undefined ? String(body.status) : undefined,
          assignedToUserId: body.assignedToUserId === null ? null : body.assignedToUserId !== undefined ? Number(body.assignedToUserId) : undefined,
          note: body.note !== undefined ? String(body.note) : undefined,
          dismissalReason: body.dismissalReason !== undefined ? String(body.dismissalReason) : undefined,
          resolutionNote: body.resolutionNote !== undefined ? String(body.resolutionNote) : undefined,
        })
      );
      return res.json({ finding });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Prepare controlled draft/proposed action from a finding
  router.post('/enterprise-intelligence/findings/:id/prepare-action', requirePermission('ai:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = parsePositiveIntParam(req.params.id, 'finding id');
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      const body = req.body || {};
      if (!body.actionType) {
        return res.status(400).json({ error: 'actionType is required' });
      }
      const headerKey = req.header('idempotency-key') || undefined;
      const result = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        prepareActionFromFinding(tx, auth.companyId, actor, id, {
          actionType: String(body.actionType),
          description: body.description ? String(body.description) : undefined,
          parameters: body.parameters && typeof body.parameters === 'object' ? body.parameters : undefined,
          idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : headerKey,
        })
      );
      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Monitoring config & kill switch
  router.get('/enterprise-intelligence/monitoring/config', requireReadOrWrite('ai:read', 'bi:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const config = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        getMonitoringConfig(tx, auth.companyId)
      );
      return res.json({ config });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.put('/enterprise-intelligence/monitoring/config', requirePermission('ai:admin'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const actor = { userId: auth.userId, username: auth.username, role: auth.role };
      const config = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        upsertMonitoringConfig(tx, auth.companyId, actor, req.body || {})
      );
      return res.json({ config });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Manual monitoring sweep
  router.post('/enterprise-intelligence/monitoring/run', requirePermission('ai:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const force = Boolean(req.body?.force);
      const result = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        runEnterpriseMonitoringSweep(tx, auth.companyId, { force, triggerSource: 'manual' })
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Authority policy matrix (4-level model)
  router.get('/enterprise-intelligence/authority-policy', requireReadOrWrite('ai:read', 'bi:read'), (_req: Request, res: Response) => {
    return res.json({
      levels: [
        { level: 'observe', description: 'Monitor, analyse, detect, and explain. Zero changes to business records.' },
        { level: 'recommend', description: 'Suggest actions, explain impact, and rank priorities. No execution.' },
        { level: 'prepare', description: 'Create uncommitted drafts (requisitions, reminders, quotes) pending human approval.' },
        { level: 'execute', description: 'Execute only explicitly authorized, validated, idempotent, audited actions.' },
      ],
      highImpactHumanOnly: Array.from(HIGH_IMPACT_HUMAN_ONLY_ACTIONS),
      policies: Object.values(AUTHORITY_POLICY),
    });
  });

  // Domain-specific intelligence endpoints
  router.get('/enterprise-intelligence/cash-flow-outlook', requirePermission('bi:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const horizonDays = req.query.horizonDays ? Number(req.query.horizonDays) : 90;
      const data = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        getCashFlowOutlook(tx, auth.companyId, horizonDays)
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/enterprise-intelligence/inventory-forecast', requirePermission('inventory:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const horizonDays = req.query.horizonDays ? Number(req.query.horizonDays) : 30;
      const data = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        getInventoryForecast(tx, auth.companyId, horizonDays)
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/enterprise-intelligence/production-intelligence', requirePermission('printing:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const horizonDays = req.query.horizonDays ? Number(req.query.horizonDays) : 14;
      const data = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        getProductionIntelligence(tx, auth.companyId, { horizonDays })
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/enterprise-intelligence/supplier-intelligence', requirePermission('vendors:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const data = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        getSupplierIntelligence(tx, auth.companyId)
      );
      return res.json(data);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Forecast backtesting & accuracy evaluation (read-only)
  router.get('/enterprise-intelligence/forecast-backtest', requirePermission('bi:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const report = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        getForecastBacktest(tx, auth.companyId)
      );
      return res.json(report);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Admin-only operational health observability (zero secrets/PII)
  router.get('/enterprise-intelligence/operations-health', requirePermission('ai:admin'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const report = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        getOperationsHealth(tx, auth.companyId, {
          dbDriver: process.env.DATABASE_URL ? 'postgres' : 'pglite',
        })
      );
      return res.json(report);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Active company members for finding assignment
  router.get('/enterprise-intelligence/assignees', requireReadOrWrite('ai:read', 'bi:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const rows = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        tx.query<{ id: number; username: string; display_name: string; role: string }>(
          `SELECT u.id, u.username, u.display_name, cm.role
             FROM company_memberships cm
             JOIN users u ON u.id = cm.user_id
            WHERE cm.company_id = $1 AND cm.is_active = TRUE AND u.is_active = TRUE
            ORDER BY u.display_name ASC`,
          [auth.companyId]
        )
      );
      return res.json({
        assignees: rows.rows.map((r) => ({
          id: Number(r.id),
          username: r.username,
          displayName: r.display_name,
          role: r.role,
        })),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  return router;
}
