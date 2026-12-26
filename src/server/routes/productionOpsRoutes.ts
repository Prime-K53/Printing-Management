import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import {
  assignMachineToJob,
  listMachineDowntime,
  logMachineDowntime,
  moveJobStage,
} from '../services/productionOpsService.ts';
import {
  addMachineCalendarException,
  deleteMachineCalendarException,
  deleteScheduleSlot,
  getProductionPlanningOverview,
  runFiniteCapacityAutoSchedule,
  scheduleJobManually,
  updateJobPlanningMetadata,
  upsertMachineShiftCalendar,
} from '../services/productionPlanningService.ts';
import { parsePositiveIntParam } from '../lib/params.ts';

function toActor(req: Request): ActorContext {
  const a = req.auth!;
  return { userId: a.userId, username: a.username, role: a.role };
}
function handleErr(res: Response, err: unknown) {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  console.error('[ProductionOps Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

export function createProductionOpsRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);
  router.use(requireAuth, csrfProtection, rejectCrossCompanyParams);
  // Gold: stage routing & machine assignment.
  router.use(
    ['/production/jobs/:id/assign-machine', '/production/jobs/:id/move-stage'],
    requireEntitlement('printing.profitability')
  );
  // Gold: machine shift calendars & downtime tracking (Matrix F-E06).
  router.use(
    ['/production/machines/:id/downtime', '/production/machines/:id/shifts'],
    requireEntitlement('printing.shifts')
  );
  // Diamond: calendar exceptions, finite-capacity auto-scheduling & planning (Matrix F-E15–E17).
  router.use(
    [
      '/production/planning',
      '/production/machines/:id/calendar-exceptions',
      '/production/calendar-exceptions',
      '/production/jobs/:id/planning',
    ],
    requireEntitlement('printing.scheduling')
  );

  router.post('/production/jobs/:id/assign-machine', requirePermission('production:ops:write'), async (req, res) => {
    try {
      const jobId = parsePositiveIntParam(req.params.id, 'job id');
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        assignMachineToJob(tx, req.auth!.companyId, toActor(req), {
          jobId,
          machineId: Number(req.body?.machineId),
          notes: req.body?.notes || null,
        })
      );
      return res.status(201).json({ assignment: result });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/production/jobs/:id/move-stage', requirePermission('production:ops:write'), async (req, res) => {
    try {
      const jobId = parsePositiveIntParam(req.params.id, 'job id');
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        moveJobStage(tx, req.auth!.companyId, toActor(req), {
          jobId,
          toStatus: String(req.body?.toStatus || ''),
          reason: req.body?.reason || null,
        })
      );
      return res.json({ job: result });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/production/machines/:id/downtime', requirePermission('production:ops:write'), async (req, res) => {
    try {
      const machineId = parsePositiveIntParam(req.params.id, 'machine id');
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        logMachineDowntime(tx, req.auth!.companyId, toActor(req), { machineId, ...req.body })
      );
      return res.status(201).json({ downtime: result });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/production/machines/:id/downtime', requirePermission('production:ops:read'), async (req, res) => {
    try {
      const machineId = parsePositiveIntParam(req.params.id, 'machine id');
      const events = await db.withCompanyDb(req.auth!.companyId, tx =>
        listMachineDowntime(tx, req.auth!.companyId, machineId)
      );
      return res.json({ events });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // ── Finite-Capacity Production Planning & Scheduling Engine ────────────────

  router.get('/production/planning/overview', requirePermission('production:ops:read'), async (req, res) => {
    try {
      const horizonDays = req.query.horizonDays ? Number(req.query.horizonDays) : 14;
      const anchorAt = req.query.anchorAt ? String(req.query.anchorAt) : undefined;
      const overview = await db.withCompanyDb(req.auth!.companyId, tx =>
        getProductionPlanningOverview(tx, req.auth!.companyId, { horizonDays, anchorAt })
      );
      return res.json(overview);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/production/planning/conflicts', requirePermission('production:ops:read'), async (req, res) => {
    try {
      const overview = await db.withCompanyDb(req.auth!.companyId, tx =>
        getProductionPlanningOverview(tx, req.auth!.companyId)
      );
      return res.json({ conflicts: overview.conflicts });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/production/planning/bottlenecks', requirePermission('production:ops:read'), async (req, res) => {
    try {
      const horizonDays = req.query.horizonDays ? Number(req.query.horizonDays) : 14;
      const overview = await db.withCompanyDb(req.auth!.companyId, tx =>
        getProductionPlanningOverview(tx, req.auth!.companyId, { horizonDays })
      );
      return res.json({
        horizonDays: overview.horizonDays,
        bottlenecks: overview.bottlenecks,
        delayedJobs: overview.jobForecasts.filter(j => j.delayRisk === 'late' || j.delayRisk === 'at_risk'),
      });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.put('/production/machines/:id/shifts', requirePermission('production:ops:write'), async (req, res) => {
    try {
      const machineId = parsePositiveIntParam(req.params.id, 'machine id');
      const shifts = Array.isArray(req.body?.shifts) ? req.body.shifts : [];
      const saved = await db.withCompanyDb(req.auth!.companyId, tx =>
        upsertMachineShiftCalendar(tx, req.auth!.companyId, toActor(req), machineId, shifts)
      );
      return res.json({ machineId, shifts: saved });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post(
    '/production/machines/:id/calendar-exceptions',
    requirePermission('production:ops:write'),
    async (req, res) => {
      try {
        const rawParam = String(req.params.id || '');
        const machineId = rawParam === '0' || rawParam === 'all' ? null : parsePositiveIntParam(rawParam, 'machine id');
        const created = await db.withCompanyDb(req.auth!.companyId, tx =>
          addMachineCalendarException(tx, req.auth!.companyId, toActor(req), {
            machineId,
            exceptionType: req.body?.exceptionType,
            title: req.body?.title,
            startAt: req.body?.startAt,
            endAt: req.body?.endAt,
            notes: req.body?.notes,
          })
        );
        return res.status(201).json({ exception: created });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.delete(
    '/production/calendar-exceptions/:id',
    requirePermission('production:ops:write'),
    async (req, res) => {
      try {
        const exceptionId = parsePositiveIntParam(req.params.id, 'exception id');
        const out = await db.withCompanyDb(req.auth!.companyId, tx =>
          deleteMachineCalendarException(tx, req.auth!.companyId, toActor(req), exceptionId)
        );
        return res.json(out);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post('/production/planning/auto-schedule', requirePermission('production:ops:write'), async (req, res) => {
    try {
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        runFiniteCapacityAutoSchedule(tx, req.auth!.companyId, toActor(req), {
          startAt: req.body?.startAt,
          horizonDays: req.body?.horizonDays,
          respectLocked: req.body?.respectLocked,
          jobIds: req.body?.jobIds,
          dryRun: req.body?.dryRun,
        })
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/production/planning/schedule-job', requirePermission('production:ops:write'), async (req, res) => {
    try {
      const jobId = Number(req.body?.jobId);
      const machineId = Number(req.body?.machineId);
      if (!Number.isInteger(jobId) || jobId <= 0 || !Number.isInteger(machineId) || machineId <= 0) {
        return res.status(400).json({ error: 'Valid jobId and machineId are required' });
      }
      const result = await db.withCompanyDb(req.auth!.companyId, tx =>
        scheduleJobManually(tx, req.auth!.companyId, toActor(req), {
          jobId,
          machineId,
          scheduledStart: req.body?.scheduledStart,
          scheduledEnd: req.body?.scheduledEnd,
          setupMinutes: req.body?.setupMinutes,
          dueDate: req.body?.dueDate,
          priorityLevel: req.body?.priorityLevel,
          isLocked: req.body?.isLocked,
          notes: req.body?.notes,
          allowConflicts: req.body?.allowConflicts,
        })
      );
      return res.status(201).json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.delete('/production/planning/slots/:id', requirePermission('production:ops:write'), async (req, res) => {
    try {
      const slotId = parsePositiveIntParam(req.params.id, 'slot id');
      const out = await db.withCompanyDb(req.auth!.companyId, tx =>
        deleteScheduleSlot(tx, req.auth!.companyId, toActor(req), slotId)
      );
      return res.json(out);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.patch('/production/jobs/:id/planning', requirePermission('production:ops:write'), async (req, res) => {
    try {
      const jobId = parsePositiveIntParam(req.params.id, 'job id');
      const out = await db.withCompanyDb(req.auth!.companyId, tx =>
        updateJobPlanningMetadata(tx, req.auth!.companyId, toActor(req), jobId, {
          dueDate: req.body?.dueDate,
          priorityLevel: req.body?.priorityLevel,
          setupMinutes: req.body?.setupMinutes,
          scheduleLocked: req.body?.scheduleLocked,
        })
      );
      return res.json({ planning: out });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  return router;
}
