import crypto from 'node:crypto';
import os from 'node:os';
import { ServerDatabase } from './db.ts';
import { getNextDueReportAt, runDueReportSchedules } from './services/reportSchedulingService.ts';
import { writeAuditLog } from './audit.ts';
import { recoverAllUnresolved, detectAnomalies } from './services/aiService.ts';
import { runPredictiveChecks } from './services/predictiveService.ts';
import { runDueAutomationsForCompany } from './services/aiAutomationService.ts';
import { runEnterpriseMonitoringSweep } from './services/enterpriseIntelligenceService.ts';
import {
  getNextDueNotificationAt,
  NotificationTickSummary,
  processDueNotificationsForCompany,
} from './services/notificationEngineService.ts';
import { runDueRecurringInvoices, syncOverdueInvoices } from './services/salesService.ts';
import { runContractRecoveryTickForCompany } from './services/contractRecoveryService.ts';
import { runPhase2FollowUpSweep } from './services/phase2AutomationService.ts';
import { runScheduledBackupTick, ScheduledBackupResult } from './services/backupService.ts';
import { hasEntitlement, resolveCompanyEntitlements } from './services/entitlements.ts';
import { syncSubscriptionLifecycleStatus } from './services/subscriptionService.ts';
import {
  expireStaleDeviceHandoffs,
  processDueCommunicationsForCompany,
} from './services/communicationsService.ts';

let nodemailer: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  nodemailer = require('nodemailer');
} catch {
  nodemailer = null;
}

const SCHEDULER_OWNER_ID = `${os.hostname().slice(0, 48)}:${process.pid}:${crypto
  .randomBytes(4)
  .toString('hex')}`;
const DEFAULT_LEASE_TTL_MS = Number(process.env.SCHEDULER_LEASE_TTL_MS || 120_000);
const DEFAULT_DISCOVERY_INTERVAL_MS = Number(process.env.SCHEDULER_DISCOVERY_INTERVAL_MS || 60_000);
const IDLE_RECHECK_MS = Number(process.env.SCHEDULER_IDLE_RECHECK_MS || 300_000);
const EMAIL_CLAIM_TTL_MS = Number(process.env.SMTP_CLAIM_TTL_MS || 300_000);
const MAX_EMAIL_ATTEMPTS = Math.max(1, Number(process.env.SMTP_MAX_ATTEMPTS || 5));
const EMAIL_RETRY_BASE_MS = Math.max(1_000, Number(process.env.SMTP_RETRY_BASE_MS || 60_000));
const MAX_EMAIL_BATCH = 50;
const MAX_TIMER_DELAY_MS = 6 * 60 * 60 * 1000;
const SMTP_NOT_CONFIGURED = 'SMTP transport not configured';

function createTransport() {
  const host = process.env.SMTP_HOST;
  if (!host || !nodemailer) return null;
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: user && pass ? { user, pass } : undefined,
  });
}

function senderAddress(): string {
  return process.env.SMTP_FROM || process.env.SMTP_USER || 'noreply@printing-system.local';
}

function retryDelayMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(attempts - 1, 6));
  return Math.min(EMAIL_RETRY_BASE_MS * 2 ** exponent, 24 * 60 * 60 * 1000);
}

interface EmailQueueRow {
  id: number;
  recipient: string;
  subject: string;
  body: string | null;
  entity_type: string | null;
  entity_id: number | null;
  attempts: number;
  status: string;
}

export interface EmailDeliverySummary {
  companyId: number;
  processed: number;
  sent: number;
  retried: number;
  failed: number;
  skipped: number;
}

/**
 * Delivers queued report mail for one tenant only.
 *
 * Rows are claimed by moving `next_attempt_at` forward, so a second process
 * (or a manual run racing the scheduler) cannot immediately pick the same row.
 */
export async function processQueuedEmailsForCompany(
  db: ServerDatabase,
  companyId: number
): Promise<EmailDeliverySummary> {
  const summary: EmailDeliverySummary = {
    companyId,
    processed: 0,
    sent: 0,
    retried: 0,
    failed: 0,
    skipped: 0,
  };
  const transport = createTransport();
  const from = senderAddress();
  const claimUntil = new Date(Date.now() + EMAIL_CLAIM_TTL_MS).toISOString();

  const claimed = await db.withCompanyDb(companyId, async (tx: any) => {
    const res = await tx.query(
      `SELECT id, recipient, subject, body, entity_type, entity_id, attempts, status
         FROM email_log
        WHERE company_id = $1
          AND next_attempt_at <= NOW()
          AND (
                status = 'queued'
             OR (status = 'skipped' AND last_error = $2)
          )
        ORDER BY id ASC
        LIMIT $3
        FOR UPDATE SKIP LOCKED`,
      [companyId, SMTP_NOT_CONFIGURED, MAX_EMAIL_BATCH]
    );
    const rows = res.rows as EmailQueueRow[];
    if (rows.length > 0) {
      await tx.query(
        `UPDATE email_log
            SET next_attempt_at = $3::TIMESTAMPTZ
          WHERE company_id = $1 AND id = ANY($2::BIGINT[])`,
        [companyId, rows.map(row => Number(row.id)), claimUntil]
      );
    }
    return rows;
  });

  for (const row of claimed) {
    summary.processed += 1;
    const attempts = Number(row.attempts || 0) + 1;

    if (!transport) {
      await db.withCompanyDb(companyId, async (tx: any) => {
        await tx.query(
          `UPDATE email_log
              SET status = 'skipped',
                  last_error = $3,
                  next_attempt_at = NOW() + INTERVAL '15 minutes'
            WHERE company_id = $1 AND id = $2`,
          [companyId, row.id, SMTP_NOT_CONFIGURED]
        );
      });
      summary.skipped += 1;
      continue;
    }

    const text =
      row.body ||
      `Scheduled report delivery. Reference: ${row.entity_type || 'report'} #${row.entity_id || ''}`;

    try {
      await transport.sendMail({
        from,
        to: row.recipient,
        subject: row.subject,
        text,
      });
      await db.withCompanyDb(companyId, async (tx: any) => {
        await tx.query(
          `UPDATE email_log
              SET status = 'sent',
                  attempts = $3,
                  last_error = NULL,
                  sent_at = NOW(),
                  next_attempt_at = NOW()
            WHERE company_id = $1 AND id = $2`,
          [companyId, row.id, attempts]
        );
      });
      summary.sent += 1;
    } catch (err: any) {
      const message = err?.message || String(err);
      const finalFailure = attempts >= MAX_EMAIL_ATTEMPTS;
      const delayMs = retryDelayMs(attempts);
      await db.withCompanyDb(companyId, async (tx: any) => {
        await tx.query(
          `UPDATE email_log
              SET status = $3,
                  attempts = $4,
                  last_error = $5,
                  next_attempt_at = NOW() + ($6::NUMERIC * INTERVAL '1 millisecond')
            WHERE company_id = $1 AND id = $2`,
          [companyId, row.id, finalFailure ? 'failed' : 'queued', attempts, message, delayMs]
        );
        await writeAuditLog(tx, {
          companyId,
          actorUsername: 'system',
          action: finalFailure ? 'EMAIL_DELIVERY_FAILED' : 'EMAIL_DELIVERY_RETRY_SCHEDULED',
          tableName: 'email_log',
          recordId: Number(row.id),
          newValues: {
            recipient: row.recipient,
            attempts,
            error: message,
            nextAttemptInMs: finalFailure ? null : delayMs,
          },
        });
      });
      if (finalFailure) summary.failed += 1;
      else summary.retried += 1;
      console.error(
        `[Scheduler] email delivery ${finalFailure ? 'failed permanently' : 'will retry'} ` +
          `for company ${companyId} (email_log #${row.id}): ${message}`
      );
    }
  }

  return summary;
}

/** Deliver queued mail for every active tenant (legacy/admin helper). */
export async function processQueuedEmails(db: ServerDatabase): Promise<number> {
  const companyIds = await listActiveCompanyIds(db);
  let sent = 0;
  for (const companyId of companyIds) {
    try {
      const summary = await processQueuedEmailsForCompany(db, companyId);
      sent += summary.sent;
    } catch (err) {
      console.error('[Scheduler] email processing failed for company', companyId, err);
    }
  }
  return sent;
}

async function listActiveCompanyIds(db: ServerDatabase): Promise<number[]> {
  return db.withSystemDb(async (tx: any) => {
    const res = await tx.query(`SELECT id FROM companies WHERE is_active = TRUE ORDER BY id ASC`);
    return res.rows.map((r: any) => Number(r.id));
  });
}

async function getTenantSchedulerActor(db: ServerDatabase, companyId: number) {
  return db.withCompanyDb(companyId, async (tx: any) => {
    const res = await tx.query(
      `SELECT u.id, u.username
         FROM company_memberships m
         JOIN users u ON u.id = m.user_id
        WHERE m.company_id = $1 AND m.role = 'Administrator' AND m.is_active = TRUE
        ORDER BY m.id ASC
        LIMIT 1`,
      [companyId]
    );
    return res.rows[0]
      ? {
          userId: Number(res.rows[0].id),
          username: String(res.rows[0].username),
          role: 'Administrator' as const,
        }
      : null;
  });
}

async function acquireTenantLease(
  db: ServerDatabase,
  companyId: number,
  ttlMs = DEFAULT_LEASE_TTL_MS,
  ownerId = SCHEDULER_OWNER_ID
): Promise<boolean> {
  return db.withSystemDb(async (tx: any) => {
    const res = await tx.query(
      `INSERT INTO scheduler_leases (company_id, lease_owner, lease_expires_at, updated_at)
       VALUES ($1, $2, NOW() + ($3::NUMERIC * INTERVAL '1 millisecond'), NOW())
       ON CONFLICT (company_id) DO UPDATE
          SET lease_owner = EXCLUDED.lease_owner,
              lease_expires_at = EXCLUDED.lease_expires_at,
              updated_at = NOW()
        WHERE scheduler_leases.lease_expires_at < NOW()
           OR scheduler_leases.lease_owner = EXCLUDED.lease_owner
       RETURNING company_id`,
      [companyId, ownerId, ttlMs]
    );
    return res.rows.length > 0;
  });
}

async function releaseTenantLease(
  db: ServerDatabase,
  companyId: number,
  lastError: string | null,
  ownerId = SCHEDULER_OWNER_ID
): Promise<void> {
  try {
    await db.withSystemDb(async (tx: any) => {
      await tx.query(
        `UPDATE scheduler_leases
            SET lease_expires_at = NOW(),
                last_tick_at = NOW(),
                last_error = $3,
                updated_at = NOW()
          WHERE company_id = $1 AND lease_owner = $2`,
        [companyId, ownerId, lastError]
      );
    });
  } catch (err) {
    console.error('[Scheduler] failed to release tenant lease', companyId, err);
  }
}

/** Earliest active recurring-invoice next_due for one tenant (scheduler arming). */
export async function getNextDueRecurringInvoiceAt(
  db: ServerDatabase,
  companyId: number
): Promise<Date | null> {
  return db.withCompanyDb(companyId, async (tx: any) => {
    const res = await tx.query(
      `SELECT MIN(next_due)::text AS next_due
         FROM recurring_invoices
        WHERE company_id = $1 AND is_active = TRUE AND paused_at IS NULL`,
      [companyId]
    ).catch(() => ({ rows: [] as any[] }));
    const value = res.rows[0]?.next_due;
    if (!value) return null;
    const at = new Date(`${String(value).slice(0, 10)}T00:00:00.000Z`);
    return Number.isNaN(at.getTime()) ? null : at;
  });
}

/** Earliest pending tenant work: next report schedule, recurring invoice, or next email retry. */
export async function getTenantNextWorkAt(
  db: ServerDatabase,
  companyId: number
): Promise<Date | null> {
  return db.withCompanyDb(companyId, async (tx: any) => {
    const reportAt = await getNextDueReportAt(tx, companyId);
    const emailRes = await tx.query(
      `SELECT MIN(next_attempt_at)::text AS next_attempt_at
         FROM email_log
        WHERE company_id = $1 AND status IN ('queued', 'skipped')`,
      [companyId]
    );
    const emailValue = emailRes.rows[0]?.next_attempt_at;
    const emailAt = emailValue ? new Date(emailValue) : null;
    const notifAt = await getNextDueNotificationAt(tx, companyId).catch(() => null);
    const recurringRes = await tx.query(
      `SELECT MIN(next_due)::text AS next_due
         FROM recurring_invoices
        WHERE company_id = $1 AND is_active = TRUE AND paused_at IS NULL`,
      [companyId]
    ).catch(() => ({ rows: [] as any[] }));
    const recurringValue = recurringRes.rows[0]?.next_due;
    const recurringAt = recurringValue
      ? new Date(`${String(recurringValue).slice(0, 10)}T00:00:00.000Z`)
      : null;
    const autoRes = await tx.query(
      `SELECT MIN(next_run_at)::text AS next_run_at
         FROM ai_automations
        WHERE company_id = $1 AND enabled = TRUE AND paused_at IS NULL AND next_run_at IS NOT NULL`,
      [companyId]
    ).catch(() => ({ rows: [] as any[] }));
    const autoValue = autoRes.rows[0]?.next_run_at;
    const autoAt = autoValue ? new Date(autoValue) : null;
    const commsRes = await tx.query(
      `SELECT MIN(COALESCE(scheduled_for, next_retry_at))::text AS next_comm_at
         FROM communications_messages
        WHERE company_id = $1
          AND direction = 'outbound'
          AND approval_status IN ('not_required', 'approved')
          AND (
            (status = 'queued' AND scheduled_for IS NOT NULL)
            OR (status = 'failed' AND next_retry_at IS NOT NULL AND retry_count <= max_retries)
          )`,
      [companyId]
    ).catch(() => ({ rows: [] as any[] }));
    const commsValue = commsRes.rows[0]?.next_comm_at;
    const commsAt = commsValue ? new Date(commsValue) : null;
    // Always keep proactive anomaly & predictive checks alive on a 6-hour cadence
    // even when a tenant has no reports, emails, notifications, or recurring invoices.
    const proactiveAt = new Date(Date.now() + 6 * 60 * 60 * 1000);
    const candidates = [reportAt, emailAt, notifAt, commsAt, recurringAt, autoAt, proactiveAt].filter(
      (value): value is Date => value instanceof Date && !Number.isNaN(value.getTime())
    );
    if (candidates.length === 0) return null;
    return candidates.reduce((earliest, value) => (value < earliest ? value : earliest));
  });
}

export interface RecurringTickSummary {
  runDate: string;
  generatedCount: number;
  skippedCount: number;
  failedCount: number;
  pendingApprovalCount: number;
}

export interface TenantTickResult {
  companyId: number;
  leased: boolean;
  reportRuns: Array<{ scheduleId: number; name: string; status: string; runId?: number }>;
  email: EmailDeliverySummary | null;
  notifications: NotificationTickSummary | null;
  recurring: RecurringTickSummary | null;
  overdueSynced: number;
  nextRunAt: string | null;
  error: string | null;
}

/**
 * Runs one tenant's due report schedules, mail queue, and notification engine
 * under a per-tenant lease. The lease makes the cron safe to run from more than one process.
 */
export async function runTenantTick(
  db: ServerDatabase,
  companyId: number,
  now = new Date()
): Promise<TenantTickResult> {
  const leased = await acquireTenantLease(db, companyId);
  if (!leased) {
    return {
      companyId,
      leased: false,
      reportRuns: [],
      email: null,
      notifications: null,
      recurring: null,
      overdueSynced: 0,
      nextRunAt: null,
      error: null,
    };
  }

  let error: string | null = null;
  let reportRuns: TenantTickResult['reportRuns'] = [];
  let email: EmailDeliverySummary | null = null;
  let notifications: NotificationTickSummary | null = null;
  let recurring: RecurringTickSummary | null = null;
  let overdueSynced = 0;
  try {
    // Essential platform check: synchronise derived expiry/grace status (never blocks backups/recovery).
    const ent = await db.withSystemDb(async (tx: any) => {
      await syncSubscriptionLifecycleStatus(tx, companyId, now);
      return resolveCompanyEntitlements(tx, companyId, now);
    });
    const allowScheduledReports = ent.isWritable && hasEntitlement(ent, 'bi.forecasting');
    const allowRecurringInvoices = ent.isWritable && hasEntitlement(ent, 'sales.recurring_invoices');
    const allowAnomalyDetection = ent.isWritable && hasEntitlement(ent, 'ai.intelligence');
    const allowPredictiveChecks = ent.isWritable && hasEntitlement(ent, 'ai.automations');
    const allowAiAutomations = ent.isWritable && hasEntitlement(ent, 'ai.automations');
    const allowContractRecovery = ent.isWritable && hasEntitlement(ent, 'printing.contracts.enterprise');
    const allowCrmFollowUp = ent.isWritable && hasEntitlement(ent, 'sales.crm');
    const allowNotifications =
      ent.isWritable &&
      (hasEntitlement(ent, 'printing.contracts.enterprise') ||
        hasEntitlement(ent, 'communications.messaging') ||
        hasEntitlement(ent, 'notifications.rules'));

    const actor = await getTenantSchedulerActor(db, companyId);
    if (actor) {
      // Subscription-dependent (Diamond): Scheduled reports & snapshots.
      if (allowScheduledReports) {
        reportRuns = await db.withCompanyDb(companyId, (tx: any) =>
          runDueReportSchedules(tx, companyId, actor, now)
        );
      }
      // Essential platform integrity job: overdue invoice sync always runs so aged AR stays accurate.
      try {
        overdueSynced = await db.withCompanyDb(companyId, (tx: any) =>
          syncOverdueInvoices(tx, companyId)
        );
      } catch (err) {
        console.error('[Scheduler] overdue invoice sync failed for company', companyId, err);
      }
      // Subscription-dependent (Gold+): Due recurring invoices.
      if (allowRecurringInvoices) {
        try {
          const run = await db.withCompanyDb(companyId, (tx: any) =>
            runDueRecurringInvoices(tx, companyId, actor, now.toISOString().slice(0, 10), {
              skipAttemptedToday: true,
            })
          );
          recurring = {
            runDate: run.runDate,
            generatedCount: run.generatedCount,
            skippedCount: run.skippedCount,
            failedCount: run.failedCount,
            pendingApprovalCount: run.pendingApprovalCount,
          };
          if (run.failedCount > 0) {
            console.error(
              `[Scheduler] recurring invoices for company ${companyId}: ${run.failedCount} failed, ${run.skippedCount} skipped on ${run.runDate}`
            );
          }
        } catch (err) {
          console.error('[Scheduler] recurring invoice run failed for company', companyId, err);
        }
      }
    }
    // Subscription-dependent (Diamond): Operational anomaly detection.
    if (allowAnomalyDetection) {
      try {
        await db.withCompanyDb(companyId, (tx: any) => detectAnomalies(tx, companyId));
      } catch (err) {
        console.error('[Scheduler] anomaly detection failed for company', companyId, err);
      }
    }
    // Subscription-dependent (Diamond): Predictive signals.
    if (allowPredictiveChecks) {
      try {
        await db.withCompanyDb(companyId, (tx: any) => runPredictiveChecks(tx, companyId));
      } catch (err) {
        console.error('[Scheduler] predictive checks failed for company', companyId, err);
      }
      try {
        await db.withCompanyDb(companyId, (tx: any) =>
          runEnterpriseMonitoringSweep(tx, companyId, { triggerSource: 'scheduler' })
        );
      } catch (err) {
        console.error('[Scheduler] enterprise monitoring sweep failed for company', companyId, err);
      }
    }
    // Subscription-dependent (Diamond): Recurring Prime Intelligence automations.
    if (allowAiAutomations) {
      try {
        await db.withCompanyDb(companyId, (tx: any) => runDueAutomationsForCompany(tx, companyId, now));
      } catch (err) {
        console.error('[Scheduler] AI automations failed for company', companyId, err);
      }
    }
    // Subscription-dependent (Gold+): Centralized notification engine.
    if (allowNotifications) {
      try {
        notifications = await processDueNotificationsForCompany(db, companyId, {
          now,
          workerId: SCHEDULER_OWNER_ID,
        });
      } catch (err) {
        console.error('[Scheduler] notification processing failed for company', companyId, err);
      }
      try {
        await db.withCompanyDb(companyId, (tx: any) =>
          processDueCommunicationsForCompany(tx, companyId, db.config, 25)
        );
      } catch (err) {
        console.error('[Scheduler] communication queue processing failed for company', companyId, err);
      }
    }
    // Subscription-dependent (Diamond): Contract SIG 14-day recovery tick.
    if (allowContractRecovery) {
      try {
        await db.withCompanyDb(companyId, (tx: any) =>
          runContractRecoveryTickForCompany(tx, companyId, {
            asOfDate: now.toISOString().slice(0, 10),
            runSource: 'scheduler',
          })
        );
      } catch (err) {
        console.error('[Scheduler] contract SIG recovery tick failed for company', companyId, err);
      }
    }
    // Subscription-dependent (Gold+): Phase 2 CRM follow-up sweep.
    if (allowCrmFollowUp) {
      try {
        await db.withCompanyDb(companyId, (tx: any) =>
          runPhase2FollowUpSweep(tx, companyId, { queueExternalReminders: false })
        );
      } catch (err) {
        console.error('[Scheduler] Phase 2 follow-up sweep failed for company', companyId, err);
      }
    }
    // Mode A device-assisted hygiene: transition expired abandoned handoffs to `unknown` (never cancelled/sent).
    try {
      await db.withCompanyDb(companyId, (tx: any) =>
        expireStaleDeviceHandoffs(tx, companyId)
      );
    } catch (err) {
      console.error('[Scheduler] stale device handoff expiry failed for company', companyId, err);
    }
    // Essential platform delivery: queued system/billing/recovery mail continues delivering.
    email = await processQueuedEmailsForCompany(db, companyId);
  } catch (err: any) {
    error = err?.message || String(err);
    console.error('[Scheduler] tenant tick failed for company', companyId, err);
  } finally {
    await releaseTenantLease(db, companyId, error);
  }

  let nextRunAt: string | null = null;
  try {
    const next = await getTenantNextWorkAt(db, companyId);
    nextRunAt = next ? next.toISOString() : null;
  } catch (err) {
    console.error('[Scheduler] failed to compute next tenant wake-up', companyId, err);
  }

  return { companyId, leased: true, reportRuns, email, notifications, recurring, overdueSynced, nextRunAt, error };
}

/** Run every active tenant once (compatibility/admin entry point). */
export async function runSchedulerTick(db: ServerDatabase): Promise<void> {
  const companyIds = await listActiveCompanyIds(db);
  for (const companyId of companyIds) {
    try {
      await runTenantTick(db, companyId);
    } catch (err) {
      console.error('[Scheduler] tenant tick failed for company', companyId, err);
    }
  }
}

export interface SchedulerHandle {
  stop(): void;
  refresh(): Promise<void>;
  runTenantNow(companyId: number): Promise<TenantTickResult>;
  runBackupNow(options?: { force?: boolean }): Promise<ScheduledBackupResult>;
}

/**
 * Per-tenant scheduler: each company gets a timer armed at its own earliest
 * due report/email retry instead of a process-wide 60 second report sweep.
 * A lightweight discovery pass only registers newly created tenants.
 */
class TenantScheduler {
  private timers = new Map<number, NodeJS.Timeout>();
  private targets = new Map<number, number>();
  private tenants = new Set<number>();
  private idleCheckedAt = new Map<number, number>();
  private ticking = new Set<number>();
  private stopped = false;
  private discoveryTimer: NodeJS.Timeout | null = null;

  private readonly db: ServerDatabase;

  constructor(db: ServerDatabase) {
    this.db = db;
  }

  start(discoveryIntervalMs: number): void {
    this.stopped = false;
    void this.discoverTenants();
    this.discoveryTimer = setInterval(() => {
      void this.discoverTenants();
    }, Math.max(5_000, discoveryIntervalMs));
    this.discoveryTimer.unref?.();
  }

  async discoverTenants(): Promise<void> {
    if (this.stopped) return;
    try {
      const ids = await listActiveCompanyIds(this.db);
      const active = new Set(ids);
      for (const companyId of ids) {
        if (!this.tenants.has(companyId)) {
          this.tenants.add(companyId);
          this.idleCheckedAt.delete(companyId);
          await this.armTenant(companyId);
        } else if (!this.timers.has(companyId)) {
          // Idle tenants are re-checked occasionally so schedules created
          // out-of-process are still picked up without a 60 second sweep.
          const lastCheck = this.idleCheckedAt.get(companyId) ?? 0;
          if (Date.now() - lastCheck >= Math.max(5_000, IDLE_RECHECK_MS)) {
            await this.armTenant(companyId);
          }
        }
      }
      for (const companyId of Array.from(this.tenants)) {
        if (!active.has(companyId)) {
          this.clearTimer(companyId);
          this.tenants.delete(companyId);
          this.idleCheckedAt.delete(companyId);
        }
      }
    } catch (err) {
      console.error('[Scheduler] tenant discovery failed', err);
    }
  }

  async armTenant(companyId: number): Promise<void> {
    if (this.stopped || this.timers.has(companyId)) return;
    try {
      const next = await getTenantNextWorkAt(this.db, companyId);
      this.schedule(companyId, next);
    } catch (err) {
      console.error('[Scheduler] failed to arm tenant', companyId, err);
      this.schedule(companyId, new Date(Date.now() + DEFAULT_DISCOVERY_INTERVAL_MS));
    } finally {
      this.idleCheckedAt.set(companyId, Date.now());
    }
  }

  async rescheduleTenant(companyId: number): Promise<void> {
    if (this.stopped) return;
    this.tenants.add(companyId);
    this.clearTimer(companyId);
    await this.armTenant(companyId);
  }

  private schedule(companyId: number, next: Date | null): void {
    this.clearTimer(companyId);
    if (this.stopped || !next) return;
    const target = next.getTime();
    const delay = Math.max(0, Math.min(target - Date.now(), MAX_TIMER_DELAY_MS));
    const handle = setTimeout(() => {
      void this.fire(companyId);
    }, delay);
    handle.unref?.();
    this.timers.set(companyId, handle);
    this.targets.set(companyId, target);
  }

  private async fire(companyId: number): Promise<void> {
    if (this.stopped) return;
    const target = this.targets.get(companyId) ?? 0;
    this.clearTimer(companyId);

    // Timer was capped at MAX_TIMER_DELAY_MS and work is not actually due yet.
    if (target > Date.now() + 1_000) {
      this.schedule(companyId, new Date(target));
      return;
    }
    if (this.ticking.has(companyId)) {
      await this.armTenant(companyId);
      return;
    }

    this.ticking.add(companyId);
    try {
      const result = await runTenantTick(this.db, companyId);
      this.schedule(
        companyId,
        result.nextRunAt ? new Date(result.nextRunAt) : null
      );
    } catch (err) {
      console.error('[Scheduler] tenant timer failed', companyId, err);
      this.schedule(companyId, new Date(Date.now() + DEFAULT_DISCOVERY_INTERVAL_MS));
    } finally {
      this.ticking.delete(companyId);
    }
  }

  private clearTimer(companyId: number): void {
    const handle = this.timers.get(companyId);
    if (handle) {
      clearTimeout(handle);
      this.timers.delete(companyId);
    }
    this.targets.delete(companyId);
  }

  stop(): void {
    this.stopped = true;
    if (this.discoveryTimer) {
      clearInterval(this.discoveryTimer);
      this.discoveryTimer = null;
    }
    for (const companyId of Array.from(this.timers.keys())) {
      this.clearTimer(companyId);
    }
    this.tenants.clear();
  }
}

let activeScheduler: TenantScheduler | null = null;

/**
 * Re-arm a tenant's timer after a schedule is created/updated/removed or run
 * manually. No-op when the scheduler is not running (tests, CLI helpers).
 */
export function notifyTenantScheduler(companyId: number): void {
  if (!activeScheduler) return;
  void activeScheduler.rescheduleTenant(companyId);
}

export interface StartSchedulerOptions {
  backupDir?: string;
  backupStartupDelayMs?: number;
  backupCheckIntervalMs?: number;
  backupLeaseTtlMs?: number;
  backupEnabled?: boolean;
  backupIntervalHours?: number;
  backupOwnerId?: string;
}

export function startScheduler(
  db: ServerDatabase,
  discoveryIntervalMs = DEFAULT_DISCOVERY_INTERVAL_MS,
  options?: StartSchedulerOptions
): SchedulerHandle {
  if (activeScheduler) activeScheduler.stop();
  const scheduler = new TenantScheduler(db);
  activeScheduler = scheduler;
  scheduler.start(discoveryIntervalMs);

  // D-05/R2 operational recovery: detect stale reserved/invoking attempts at
  // startup and periodically. Never releases; failures are isolated/logged.
  const runRecovery = () => {
    void recoverAllUnresolved(db).catch((err) =>
      console.error('[AI Recovery] failed:', (err as any)?.message || err)
    );
  };
  runRecovery();
  const recoveryTimer = setInterval(runRecovery, 30 * 60 * 1000);
  if (typeof (recoveryTimer as any).unref === 'function') (recoveryTimer as any).unref();

  // Automated daily backup check reusing the existing scheduler_leases table
  // with a dedicated backup owner token and active lease renewal heartbeat so
  // backups lasting longer than the lease TTL never lose exclusivity.
  const backupOwnerId = options?.backupOwnerId || `${SCHEDULER_OWNER_ID}:backup`;
  const backupLeaseTtlMs = Math.max(
    1_000,
    options?.backupLeaseTtlMs ??
      Math.max(DEFAULT_LEASE_TTL_MS, Number(process.env.BACKUP_LEASE_TTL_MS || 5 * 60_000))
  );
  const backupRenewIntervalMs = Math.max(500, Math.floor(backupLeaseTtlMs / 3));

  const runBackupTick = async (force = false): Promise<ScheduledBackupResult> => {
    const companyIds = await listActiveCompanyIds(db).catch(() => [] as number[]);
    const leaseCompanyId = companyIds[0];
    if (!leaseCompanyId) {
      return {
        ran: false,
        skippedReason: 'disabled',
        ok: true,
        fileName: null,
        verified: false,
        offsiteStatus: 'unconfigured',
        error: null,
      };
    }
    const leased = await acquireTenantLease(db, leaseCompanyId, backupLeaseTtlMs, backupOwnerId);
    if (!leased) {
      return {
        ran: false,
        skippedReason: 'in_progress',
        ok: true,
        fileName: null,
        verified: false,
        offsiteStatus: 'unconfigured',
        error: null,
      };
    }
    const renewTimer = setInterval(() => {
      void acquireTenantLease(db, leaseCompanyId, backupLeaseTtlMs, backupOwnerId).catch(err =>
        console.error('[Scheduler] backup lease renewal failed:', (err as any)?.message || err)
      );
    }, backupRenewIntervalMs);
    renewTimer.unref?.();

    let lastError: string | null = null;
    try {
      const res = await runScheduledBackupTick(db, {
        backupDir: options?.backupDir,
        enabled: options?.backupEnabled,
        intervalHours: options?.backupIntervalHours,
        force,
        auditCompanyId: leaseCompanyId,
        attachmentsDir: db.config.attachmentsDir,
      });
      if (!res.ok) lastError = res.error || 'Scheduled backup failed';
      return res;
    } catch (err: any) {
      lastError = String(err?.message || err);
      throw err;
    } finally {
      clearInterval(renewTimer);
      await releaseTenantLease(db, leaseCompanyId, lastError, backupOwnerId);
    }
  };

  // Run an initial due-check shortly after startup (non-blocking) and check hourly.
  const backupStartupDelayMs = Math.max(
    100,
    options?.backupStartupDelayMs ?? Number(process.env.BACKUP_STARTUP_DELAY_MS || 15_000)
  );
  const backupStartupTimer = setTimeout(() => {
    void runBackupTick(false).catch(err =>
      console.error('[Scheduler] scheduled backup tick failed:', (err as any)?.message || err)
    );
  }, backupStartupDelayMs);
  backupStartupTimer.unref?.();

  const backupIntervalMs = Math.max(
    1_000,
    options?.backupCheckIntervalMs ?? Number(process.env.BACKUP_CHECK_INTERVAL_MS || 60 * 60 * 1000)
  );
  const backupTimer = setInterval(() => {
    void runBackupTick(false).catch(err =>
      console.error('[Scheduler] scheduled backup tick failed:', (err as any)?.message || err)
    );
  }, backupIntervalMs);
  backupTimer.unref?.();

  return {
    stop() {
      clearTimeout(backupStartupTimer);
      clearInterval(backupTimer);
      clearInterval(recoveryTimer);
      scheduler.stop();
      if (activeScheduler === scheduler) activeScheduler = null;
    },
    async refresh() {
      await scheduler.discoverTenants();
    },
    async runTenantNow(companyId: number) {
      return runTenantTick(db, companyId);
    },
    async runBackupNow(options?: { force?: boolean }) {
      return runBackupTick(Boolean(options?.force));
    },
  };
}
