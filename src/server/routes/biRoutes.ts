import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import { Transaction } from '@electric-sql/pglite';
import * as biService from '../services/biService.ts';

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) return res.status(err.statusCode).json({ error: err.message, code: err.code });
  console.error('[BI Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

export function createBiRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requirePermission, requireReadOrWrite, rejectCrossCompanyParams } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);
  router.use('/bi', requireAuth, csrfProtection, rejectCrossCompanyParams, requireEntitlement('bi.core'));
  router.use('/bi', requireReadOrWrite('bi:read', 'bi:write'));
  // Diamond BI forecasting, profitability, scenario, and exception endpoints.
  router.use(
    [
      '/bi/cash-flow-forecast',
      '/bi/production-demand-forecast',
      '/bi/machine-efficiency',
      '/bi/pricing-scenario',
      '/bi/branch-comparison',
      '/bi/product-profitability',
      '/bi/customer-intelligence',
      '/bi/sales-forecast',
      '/bi/stock-intelligence',
      '/bi/production-wastage',
      '/bi/exceptions',
      '/bi/customer-retention',
    ],
    requireEntitlement('bi.forecasting')
  );

  router.get('/bi/sales-trends', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const period = String(req.query.period || 'monthly');
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const groupBy = req.query.groupBy ? String(req.query.groupBy) : null;
      if (groupBy && ['product', 'category', 'customer'].includes(groupBy)) {
        const trends = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          biService.getSalesTrendsGrouped(tx, auth.companyId, groupBy as any, period)
        );
        return res.json({ trends });
      }
      const trends = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getSalesTrends(tx, auth.companyId, period, { startDate, endDate })
      );
      return res.json({ trends });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/kpi-scorecard', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const kpis = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getKpiScorecard(tx, auth.companyId, { startDate, endDate })
      );
      return res.json({ kpis });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/inventory-turnover', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const items = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getInventoryTurnover(tx, auth.companyId)
      );
      return res.json({ items });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/pos-cashier-performance', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const cashiers = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getPosCashierPerformance(tx, auth.companyId)
      );
      return res.json({ cashiers });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/reconciliation', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const reconciliation = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getBiReconciliation(tx, auth.companyId)
      );
      return res.json(reconciliation);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/ar-ageing', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const scope = biService.resolveBranchScope({
        allowedBranchIds: auth.allowedBranchIds ?? null,
        branchIdParam: req.query.branchId ? String(req.query.branchId) : null,
      });
      const buckets = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getArAgeing(tx, auth.companyId, {
          allowedBranchIds: auth.allowedBranchIds ?? null,
          branchId: scope.selectedBranchId,
        })
      );
      return res.json({ buckets });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/kpi-targets', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const targets = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.listKpiTargets(tx, auth.companyId)
      );
      return res.json({ targets });
    } catch (err) { return handleError(res, err); }
  });

  router.put('/bi/kpi-targets', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      if (!req.body?.kpiKey || req.body?.targetValue === undefined) {
        return res.status(400).json({ error: 'kpiKey and targetValue are required' });
      }
      const target = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.upsertKpiTarget(tx, auth.companyId, req.body || {})
      );
      return res.status(201).json({ target });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/drilldown/revenue', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const limit = Number(req.query.limit || 50);
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const rows = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getRevenueDrilldown(tx, auth.companyId, limit, { startDate, endDate })
      );
      return res.json({ rows });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/sales-split', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const split = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getSalesSplit(tx, auth.companyId, { startDate, endDate })
      );
      return res.json(split);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/stock-valuation', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const items = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getStockValuation(tx, auth.companyId)
      );
      return res.json({ items });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/printing-job-efficiency', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const jobs = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getPrintingJobEfficiency(tx, auth.companyId)
      );
      return res.json({ jobs });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/payroll-cost-analysis', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const summary = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getPayrollCostAnalysis(tx, auth.companyId)
      );
      return res.json(summary);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/cash-flow-forecast', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const horizonDays = req.query.horizonDays ? Number(req.query.horizonDays) : 90;
      const collectionRatePct = req.query.collectionRatePct ? Number(req.query.collectionRatePct) : undefined;
      const forecast = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        collectionRatePct !== undefined
          ? biService.getEnhancedCashFlowForecast(tx, auth.companyId, { horizonDays, collectionRatePct })
          : biService.getEnhancedCashFlowForecast(tx, auth.companyId, { horizonDays, collectionRatePct: 100 })
      );
      return res.json(forecast);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/production-demand-forecast', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const horizonDays = req.query.horizonDays ? Number(req.query.horizonDays) : 60;
      const forecast = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getProductionDemandForecast(tx, auth.companyId, horizonDays)
      );
      return res.json(forecast);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/customer-trends', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const months = req.query.months ? Number(req.query.months) : 12;
      const analysis = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getCustomerPurchasingTrends(tx, auth.companyId, months)
      );
      return res.json(analysis);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/supplier-performance', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const performance = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getSupplierPerformance(tx, auth.companyId)
      );
      return res.json(performance);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/machine-efficiency', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const lookbackDays = req.query.lookbackDays ? Number(req.query.lookbackDays) : 30;
      const efficiency = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getMachineUtilisationAndEfficiency(tx, auth.companyId, lookbackDays)
      );
      return res.json(efficiency);
    } catch (err) { return handleError(res, err); }
  });

  router.post('/bi/pricing-scenario', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const scenario = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.runPricingProfitabilityScenario(tx, auth.companyId, req.body || {})
      );
      return res.json(scenario);
    } catch (err) { return handleError(res, err); }
  });

  // ─── Phase B–K Management Intelligence Endpoints ──────────────────────────

  router.get('/bi/branches', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const branches = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.listAccessibleBranches(tx, auth.companyId, auth.allowedBranchIds ?? null)
      );
      return res.json({
        branches,
        isRestricted: Array.isArray(auth.allowedBranchIds),
      });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/executive-summary', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const preset = req.query.preset ? String(req.query.preset) : undefined;
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const branchIdParam = req.query.branchId ? String(req.query.branchId) : null;
      const summary = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getExecutiveManagementSummary(tx, auth.companyId, {
          preset,
          startDate,
          endDate,
          allowedBranchIds: auth.allowedBranchIds ?? null,
          branchIdParam,
        })
      );
      return res.json(summary);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/branch-comparison', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const preset = req.query.preset ? String(req.query.preset) : undefined;
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const report = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getBranchPerformanceComparison(tx, auth.companyId, {
          preset,
          startDate,
          endDate,
          allowedBranchIds: auth.allowedBranchIds ?? null,
        })
      );
      return res.json(report);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/product-profitability', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const preset = req.query.preset ? String(req.query.preset) : undefined;
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const branchIdParam = req.query.branchId ? String(req.query.branchId) : null;
      const report = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getProductProfitability(tx, auth.companyId, {
          preset,
          startDate,
          endDate,
          allowedBranchIds: auth.allowedBranchIds ?? null,
          branchIdParam,
        })
      );
      return res.json(report);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/customer-intelligence', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const preset = req.query.preset ? String(req.query.preset) : undefined;
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const branchIdParam = req.query.branchId ? String(req.query.branchId) : null;
      const report = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getCustomerProfitabilityAndBehaviour(tx, auth.companyId, {
          preset,
          startDate,
          endDate,
          allowedBranchIds: auth.allowedBranchIds ?? null,
          branchIdParam,
        })
      );
      return res.json(report);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/sales-forecast', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const horizonMonths = req.query.horizonMonths ? Number(req.query.horizonMonths) : 3;
      const branchIdParam = req.query.branchId ? String(req.query.branchId) : null;
      const report = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getSalesForecastAndTrends(tx, auth.companyId, {
          horizonMonths,
          allowedBranchIds: auth.allowedBranchIds ?? null,
          branchIdParam,
        })
      );
      return res.json(report);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/stock-intelligence', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const report = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getStockInvestmentIntelligence(tx, auth.companyId)
      );
      return res.json(report);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/production-wastage', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const preset = req.query.preset ? String(req.query.preset) : undefined;
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const branchIdParam = req.query.branchId ? String(req.query.branchId) : null;
      const report = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getProductionWastageIntelligence(tx, auth.companyId, {
          preset,
          startDate,
          endDate,
          allowedBranchIds: auth.allowedBranchIds ?? null,
          branchIdParam,
        })
      );
      return res.json(report);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/budget-vs-actual', requirePermission('budgets:read'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const fiscalYear = req.query.fiscalYear ? Number(req.query.fiscalYear) : undefined;
      const startMonth = req.query.startMonth ? Number(req.query.startMonth) : undefined;
      const endMonth = req.query.endMonth ? Number(req.query.endMonth) : undefined;
      const report = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getBudgetVsActualIntelligence(tx, auth.companyId, {
          fiscalYear,
          startMonth,
          endMonth,
        })
      );
      return res.json(report);
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/exceptions', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const status = req.query.status ? String(req.query.status) : undefined;
      const category = req.query.category ? String(req.query.category) : undefined;
      const report = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getManagementExceptions(tx, auth.companyId, {
          status,
          category,
          allowedBranchIds: auth.allowedBranchIds ?? null,
        })
      );
      return res.json(report);
    } catch (err) { return handleError(res, err); }
  });

  router.post('/bi/exceptions/refresh', requirePermission('bi:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const result = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.refreshManagementExceptions(tx, auth.companyId, {
          userId: auth.userId,
          username: auth.username,
          role: auth.role,
        })
      );
      return res.json(result);
    } catch (err) { return handleError(res, err); }
  });

  router.patch('/bi/exceptions/:id', requirePermission('bi:write'), async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid exception alert id' });
      }
      const status = String(req.body?.status || '');
      const updated = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.updateManagementExceptionStatus(
          tx,
          auth.companyId,
          { userId: auth.userId, username: auth.username, role: auth.role },
          id,
          status
        )
      );
      return res.json({ alert: updated });
    } catch (err) { return handleError(res, err); }
  });

  router.get('/bi/customer-retention', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const inactiveDays = req.query.inactiveDays ? Number(req.query.inactiveDays) : undefined;
      const branchIdParam = req.query.branchId ? String(req.query.branchId) : null;
      const report = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        biService.getCustomerRetentionAndGrowthBI(tx, auth.companyId, {
          inactiveDays,
          allowedBranchIds: auth.allowedBranchIds ?? null,
          branchIdParam,
        })
      );
      return res.json(report);
    } catch (err) { return handleError(res, err); }
  });

  return router;
}