/**
 * Prime ERP — Subscription Domain Service (Phase 1B)
 *
 * Implements:
 *   - Exact-decimal MWK money math via BigInt minor units (NUMERIC(14,2), zero float)
 *   - Platform Super Administrator bootstrap & RBAC (separate from company Admin)
 *   - Company account classification ('test_demo' | 'production')
 *   - Atomic 14-day Gold trial creation with anti-abuse claims registry
 *   - Trial package preview switching without resetting trial_ends_at
 *   - Derived lifecycle status sync (trial -> grace -> read_only; active -> grace -> read_only)
 *   - Exact HALF_UP upgrade proration, scheduled downgrade, end-of-period cancellation
 *   - Subscription invoices, manual payment submission (normalized unique ref),
 *     Super Admin verification (mandatory rejection reason, atomic activation)
 *   - Delegated Billing Administrator management
 *   - Append-only subscription_audit_events logging
 */
import crypto from 'node:crypto';
import type { Transaction } from '@electric-sql/pglite';
import { AccountingError } from './accountingEngine.ts';

export type AccountClassification = 'test_demo' | 'production';
export type BillingCycle = 'monthly' | 'annual' | 'custom';
export type SubscriptionStatus =
  | 'trial'
  | 'active'
  | 'grace'
  | 'read_only'
  | 'suspended'
  | 'cancelled'
  | 'pending_payment';
export type ActorScope = 'platform_admin' | 'owner' | 'billing_admin' | 'company' | 'system';

export interface PlanAllowances {
  maxCompanies?: number | null;
  maxUsers?: number | null;
  maxPresses?: number | null;
  maxOpenPosShifts?: number | null;
  maxVehicles?: number | null;
  maxWarehouses?: number | null;
  maxStorageBytes?: number | null;
  monthlyPrimeAiTokens?: number | null;
}

export interface SubscriptionPlan {
  id: number;
  name: string;
  slug: string;
  displayName: string;
  description: string | null;
  currency: string;
  monthlyPrice: string;
  annualPrice: string;
  maxUsers: number;
  isQuoteOnly: boolean;
  isPublic: boolean;
  isActive: boolean;
  sortOrder: number;
  allowances: PlanAllowances;
  features: Record<string, boolean>;
  createdAt: string;
  updatedAt: string;
}

export interface CompanySubscriptionRecord {
  id: number;
  companyId: number;
  planId: number;
  planSlug: string;
  planDisplayName: string;
  ownerUserId: number | null;
  status: SubscriptionStatus;
  billingCycle: BillingCycle;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  trialPreviewPlanId: number | null;
  trialPreviewPlanSlug: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  graceEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  cancelledAt: string | null;
  pendingPlanId: number | null;
  pendingBillingCycle: BillingCycle | null;
  pendingChangeEffectiveAt: string | null;
  extraSeats: number;
  customAllowances: PlanAllowances;
  startedAt: string;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

type Queryable = Pick<Transaction, 'query'>;

export const TRIAL_DURATION_DAYS = 14;
export const GRACE_PERIOD_DAYS = 7;

// ─── Exact-Decimal MWK Helpers (NUMERIC(14,2) via BigInt minor units) ────────
export const MAX_MONEY_CENTS = 99999999999999n; // 999,999,999,999.99 (NUMERIC(14,2) max)

export function parseMoneyCents(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined || value === '') return 0n;
  if (typeof value === 'bigint') {
    const abs = value < 0n ? -value : value;
    if (abs > MAX_MONEY_CENTS) {
      throw new AccountingError(400, 'Monetary amount exceeds supported limit', 'INVALID_MONEY_AMOUNT');
    }
    return value;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new AccountingError(400, 'Invalid monetary amount', 'INVALID_MONEY_AMOUNT');
  }
  const s = String(value).trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) {
    throw new AccountingError(400, 'Invalid monetary amount format (max 2 decimal places)', 'INVALID_MONEY_AMOUNT');
  }
  const neg = s.startsWith('-');
  const unsigned = neg ? s.slice(1) : s;
  const [whole, frac = ''] = unsigned.split('.');
  const cents = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
  if (cents > MAX_MONEY_CENTS) {
    throw new AccountingError(400, 'Monetary amount exceeds supported limit', 'INVALID_MONEY_AMOUNT');
  }
  return neg ? -cents : cents;
}

export function parsePositivePaymentAmountCents(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined || String(value).trim() === '') {
    throw new AccountingError(400, 'Payment amount is required', 'INVALID_PAYMENT_AMOUNT');
  }
  let cents: bigint;
  try {
    cents = parseMoneyCents(value);
  } catch {
    throw new AccountingError(400, 'Payment amount must be a valid decimal with up to 2 decimal places and within supported limits', 'INVALID_PAYMENT_AMOUNT');
  }
  if (cents <= 0n) {
    throw new AccountingError(400, 'Payment amount must be greater than zero', 'INVALID_PAYMENT_AMOUNT');
  }
  return cents;
}

export function formatMoneyCents(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) return 0n;
  if (numerator <= 0n) return 0n;
  const q = numerator / denominator;
  const r = numerator % denominator;
  return r * 2n >= denominator ? q + 1n : q;
}

export function normalizePaymentReference(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function normalizeCompanyNameKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\b(ltd|limited|inc|plc|company|co|print|printers|printing|press)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function addDays(base: Date, days: number): Date {
  return new Date(base.getTime() + days * 24 * 60 * 60 * 1000);
}

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  const d = new Date(String(val));
  return Number.isNaN(d.getTime()) ? String(val) : d.toISOString();
}

function mapPlan(r: any): SubscriptionPlan {
  return {
    id: Number(r.id),
    name: String(r.name),
    slug: String(r.slug),
    displayName: String(r.display_name || r.name),
    description: r.description ?? null,
    currency: String(r.currency || 'MWK'),
    monthlyPrice: formatMoneyCents(parseMoneyCents(r.monthly_price)),
    annualPrice: formatMoneyCents(parseMoneyCents(r.annual_price)),
    maxUsers: Number(r.max_users ?? 0),
    isQuoteOnly: Boolean(r.is_quote_only),
    isPublic: Boolean(r.is_public),
    isActive: Boolean(r.is_active),
    sortOrder: Number(r.sort_order ?? 0),
    allowances: (r.allowances && typeof r.allowances === 'object' ? r.allowances : {}) as PlanAllowances,
    features: (r.features && typeof r.features === 'object' ? r.features : {}) as Record<string, boolean>,
    createdAt: toIsoOrNull(r.created_at) || new Date().toISOString(),
    updatedAt: toIsoOrNull(r.updated_at) || new Date().toISOString(),
  };
}

function mapSubscription(r: any): CompanySubscriptionRecord {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    planId: Number(r.plan_id),
    planSlug: String(r.plan_slug || ''),
    planDisplayName: String(r.plan_display_name || r.plan_name || ''),
    ownerUserId: r.owner_user_id ? Number(r.owner_user_id) : null,
    status: String(r.status) as SubscriptionStatus,
    billingCycle: String(r.billing_cycle || 'monthly') as BillingCycle,
    trialStartedAt: toIsoOrNull(r.trial_started_at),
    trialEndsAt: toIsoOrNull(r.trial_ends_at),
    trialPreviewPlanId: r.trial_preview_plan_id ? Number(r.trial_preview_plan_id) : null,
    trialPreviewPlanSlug: r.trial_preview_plan_slug ? String(r.trial_preview_plan_slug) : null,
    currentPeriodStart: toIsoOrNull(r.current_period_start),
    currentPeriodEnd: toIsoOrNull(r.current_period_end),
    graceEndsAt: toIsoOrNull(r.grace_ends_at),
    cancelAtPeriodEnd: Boolean(r.cancel_at_period_end),
    cancelledAt: toIsoOrNull(r.cancelled_at),
    pendingPlanId: r.pending_plan_id ? Number(r.pending_plan_id) : null,
    pendingBillingCycle: r.pending_billing_cycle ? (String(r.pending_billing_cycle) as BillingCycle) : null,
    pendingChangeEffectiveAt: toIsoOrNull(r.pending_change_effective_at),
    extraSeats: Number(r.extra_seats ?? 0),
    customAllowances: (r.custom_allowances && typeof r.custom_allowances === 'object'
      ? r.custom_allowances
      : {}) as PlanAllowances,
    startedAt: toIsoOrNull(r.started_at) || new Date().toISOString(),
    endsAt: toIsoOrNull(r.ends_at),
    createdAt: toIsoOrNull(r.created_at) || new Date().toISOString(),
    updatedAt: toIsoOrNull(r.updated_at) || new Date().toISOString(),
  };
}

// ─── Append-Only Audit Events ────────────────────────────────────────────────
export async function writeSubscriptionAuditEvent(
  tx: Queryable,
  event: {
    companyId: number | null;
    actorUserId: number | null;
    actorUsername: string | null;
    actorScope: ActorScope;
    eventType: string;
    entityType: string;
    entityId?: number | null;
    previousState?: unknown;
    newState?: unknown;
    reason?: string | null;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO subscription_audit_events (
       company_id, actor_user_id, actor_username, actor_scope,
       event_type, entity_type, entity_id, previous_state, new_state, reason
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10)`,
    [
      event.companyId,
      event.actorUserId,
      event.actorUsername,
      event.actorScope,
      event.eventType,
      event.entityType,
      event.entityId ?? null,
      event.previousState !== undefined ? JSON.stringify(event.previousState) : null,
      event.newState !== undefined ? JSON.stringify(event.newState) : null,
      event.reason ?? null,
    ]
  );
}

// ─── Plan Catalogue ──────────────────────────────────────────────────────────
export async function listPlans(
  tx: Queryable,
  opts: { publicOnly?: boolean; activeOnly?: boolean } = {}
): Promise<SubscriptionPlan[]> {
  const conds: string[] = [];
  if (opts.publicOnly) conds.push(`is_public = TRUE`);
  if (opts.activeOnly !== false) conds.push(`is_active = TRUE`);
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const res = await tx.query<any>(
    `SELECT * FROM subscription_plans ${where} ORDER BY sort_order ASC, id ASC`
  );
  return res.rows.map(mapPlan);
}

export async function getPlanBySlug(tx: Queryable, slug: string): Promise<SubscriptionPlan | null> {
  const res = await tx.query<any>(
    `SELECT * FROM subscription_plans WHERE LOWER(slug) = LOWER($1) LIMIT 1`,
    [slug.trim()]
  );
  return res.rows.length > 0 ? mapPlan(res.rows[0]) : null;
}

export async function getPlanById(tx: Queryable, id: number): Promise<SubscriptionPlan | null> {
  const res = await tx.query<any>(`SELECT * FROM subscription_plans WHERE id = $1 LIMIT 1`, [id]);
  return res.rows.length > 0 ? mapPlan(res.rows[0]) : null;
}

const VALID_SUBSCRIPTION_STATUSES = new Set<SubscriptionStatus>([
  'trial',
  'active',
  'grace',
  'read_only',
  'pending_payment',
  'suspended',
  'cancelled',
]);

// ─── Subscription Fetch & Lifecycle Derivation ───────────────────────────────
export function deriveEffectiveSubscriptionStatus(
  sub: Pick<
    CompanySubscriptionRecord,
    'status' | 'trialEndsAt' | 'currentPeriodEnd' | 'graceEndsAt' | 'cancelAtPeriodEnd'
  >,
  now: Date = new Date()
): { status: SubscriptionStatus; isWritable: boolean; isReadOnly: boolean; graceEndsAt: Date | null } {
  const nowMs = now.getTime();

  // Fail closed when status is missing, malformed, or unrecognized.
  if (!sub || !sub.status || !VALID_SUBSCRIPTION_STATUSES.has(sub.status)) {
    return { status: 'read_only', isWritable: false, isReadOnly: true, graceEndsAt: null };
  }

  if (sub.status === 'suspended' || sub.status === 'cancelled') {
    return { status: sub.status, isWritable: false, isReadOnly: true, graceEndsAt: null };
  }
  if (sub.status === 'read_only') {
    return {
      status: 'read_only',
      isWritable: false,
      isReadOnly: true,
      graceEndsAt: sub.graceEndsAt ? new Date(sub.graceEndsAt) : null,
    };
  }
  if (sub.status === 'pending_payment') {
    return { status: 'pending_payment', isWritable: false, isReadOnly: true, graceEndsAt: null };
  }

  const endRaw = sub.status === 'trial' ? sub.trialEndsAt : sub.currentPeriodEnd;
  if (!endRaw) {
    return { status: sub.status, isWritable: true, isReadOnly: false, graceEndsAt: null };
  }

  const endDate = new Date(endRaw);
  if (Number.isNaN(endDate.getTime())) {
    return { status: 'read_only', isWritable: false, isReadOnly: true, graceEndsAt: null };
  }
  if (nowMs <= endDate.getTime()) {
    return { status: sub.status, isWritable: true, isReadOnly: false, graceEndsAt: null };
  }

  if (sub.cancelAtPeriodEnd) {
    return { status: 'cancelled', isWritable: false, isReadOnly: true, graceEndsAt: null };
  }

  const graceEnd = sub.graceEndsAt ? new Date(sub.graceEndsAt) : addDays(endDate, GRACE_PERIOD_DAYS);
  if (Number.isNaN(graceEnd.getTime())) {
    return { status: 'read_only', isWritable: false, isReadOnly: true, graceEndsAt: null };
  }
  if (nowMs <= graceEnd.getTime()) {
    return { status: 'grace', isWritable: true, isReadOnly: false, graceEndsAt: graceEnd };
  }

  return { status: 'read_only', isWritable: false, isReadOnly: true, graceEndsAt: graceEnd };
}

export async function getCompanySubscription(
  tx: Queryable,
  companyId: number
): Promise<CompanySubscriptionRecord | null> {
  const res = await tx.query<any>(
    `SELECT s.*,
            sp.slug AS plan_slug,
            sp.display_name AS plan_display_name,
            sp.name AS plan_name,
            tp.slug AS trial_preview_plan_slug
       FROM subscriptions s
       JOIN subscription_plans sp ON sp.id = s.plan_id
       LEFT JOIN subscription_plans tp ON tp.id = s.trial_preview_plan_id
      WHERE s.company_id = $1
      LIMIT 1`,
    [companyId]
  );
  return res.rows.length > 0 ? mapSubscription(res.rows[0]) : null;
}

export async function syncSubscriptionLifecycleStatus(
  tx: Queryable,
  companyId: number,
  now: Date = new Date()
): Promise<CompanySubscriptionRecord | null> {
  const lockRes = await tx.query<{ id: number }>(
    `SELECT id FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [companyId]
  );
  if (lockRes.rows.length === 0) return null;

  let sub = await getCompanySubscription(tx, companyId);
  if (!sub) return null;

  // Apply a scheduled downgrade once its effective timestamp has arrived.
  if (sub.pendingPlanId && sub.pendingChangeEffectiveAt) {
    const effDate = new Date(sub.pendingChangeEffectiveAt);
    if (!Number.isNaN(effDate.getTime()) && now.getTime() >= effDate.getTime()) {
      const prevPlanId = sub.planId;
      const prevBillingCycle = sub.billingCycle;
      const nextBillingCycle = sub.pendingBillingCycle || sub.billingCycle;
      await tx.query(
        `UPDATE subscriptions
            SET plan_id = $2,
                billing_cycle = $3,
                pending_plan_id = NULL,
                pending_billing_cycle = NULL,
                pending_change_effective_at = NULL
          WHERE id = $1`,
        [sub.id, sub.pendingPlanId, nextBillingCycle]
      );
      await writeSubscriptionAuditEvent(tx, {
        companyId,
        actorUserId: null,
        actorUsername: 'system',
        actorScope: 'system',
        eventType: 'SUBSCRIPTION_DOWNGRADE_APPLIED',
        entityType: 'subscriptions',
        entityId: sub.id,
        previousState: { planId: prevPlanId, billingCycle: prevBillingCycle },
        newState: {
          planId: sub.pendingPlanId,
          billingCycle: nextBillingCycle,
          effectiveAt: sub.pendingChangeEffectiveAt,
        },
      });
      sub = (await getCompanySubscription(tx, companyId))!;
    }
  }

  const derived = deriveEffectiveSubscriptionStatus(sub, now);
  if (derived.status === sub.status) {
    return sub;
  }

  await tx.query(
    `UPDATE subscriptions
        SET status = $2,
            grace_ends_at = COALESCE(grace_ends_at, $3),
            cancelled_at = CASE WHEN $2 = 'cancelled' THEN COALESCE(cancelled_at, NOW()) ELSE cancelled_at END
      WHERE id = $1`,
    [sub.id, derived.status, derived.graceEndsAt ? derived.graceEndsAt.toISOString() : null]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: null,
    actorUsername: 'system',
    actorScope: 'system',
    eventType: 'SUBSCRIPTION_STATUS_SYNCED',
    entityType: 'subscriptions',
    entityId: sub.id,
    previousState: { status: sub.status },
    newState: { status: derived.status, graceEndsAt: derived.graceEndsAt?.toISOString() ?? null },
  });

  return getCompanySubscription(tx, companyId);
}

// ─── Platform Super Administrator RBAC ───────────────────────────────────────
export async function isPlatformAdmin(tx: Queryable, userId: number): Promise<boolean> {
  if (!userId || userId <= 0) return false;
  const res = await tx.query<{ id: number }>(
    `SELECT id FROM platform_admins
      WHERE user_id = $1 AND is_active = TRUE AND revoked_at IS NULL
      LIMIT 1`,
    [userId]
  );
  return res.rows.length > 0;
}

export async function bootstrapPlatformSuperAdmin(
  tx: Queryable,
  configuredEmailOverride?: string
): Promise<{
  bootstrapped: boolean;
  userId?: number;
  reason?: 'env_not_configured' | 'already_bootstrapped' | 'configured_user_not_found';
}> {
  const rawEmail =
    configuredEmailOverride !== undefined
      ? configuredEmailOverride
      : process.env.PLATFORM_SUPER_ADMIN_EMAIL || '';
  const email = rawEmail.trim().toLowerCase();
  if (!email) {
    return { bootstrapped: false, reason: 'env_not_configured' };
  }

  const existing = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM platform_admins WHERE is_active = TRUE`
  );
  if (Number(existing.rows[0]?.cnt ?? 0) > 0) {
    return { bootstrapped: false, reason: 'already_bootstrapped' };
  }

  const userRes = await tx.query<{ id: number; username: string; email: string }>(
    `SELECT id, username, email
       FROM users
      WHERE LOWER(email) = LOWER($1) AND is_active = TRUE
      LIMIT 1`,
    [email]
  );
  if (userRes.rows.length === 0) {
    return { bootstrapped: false, reason: 'configured_user_not_found' };
  }

  const u = userRes.rows[0];
  const userId = Number(u.id);
  const ins = await tx.query<{ id: number }>(
    `INSERT INTO platform_admins (user_id, email, is_active, granted_via, notes)
     VALUES ($1, $2, TRUE, 'env_bootstrap', 'One-time bootstrap via PLATFORM_SUPER_ADMIN_EMAIL')
     ON CONFLICT (user_id) DO NOTHING
     RETURNING id`,
    [userId, u.email]
  );
  if (ins.rows.length === 0) {
    return { bootstrapped: false, reason: 'already_bootstrapped' };
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: userId,
    actorUsername: u.username,
    actorScope: 'system',
    eventType: 'PLATFORM_ADMIN_BOOTSTRAPPED',
    entityType: 'platform_admins',
    entityId: Number(ins.rows[0].id),
    newState: { userId, email: u.email, grantedVia: 'env_bootstrap' },
  });

  return { bootstrapped: true, userId };
}

export async function grantPlatformAdmin(
  tx: Queryable,
  actor: { userId: number; username: string },
  targetUserId: number,
  notes?: string
) {
  const userRes = await tx.query<{ id: number; email: string; is_active: boolean }>(
    `SELECT id, email, is_active FROM users WHERE id = $1 LIMIT 1`,
    [targetUserId]
  );
  if (userRes.rows.length === 0 || !userRes.rows[0].is_active) {
    throw new AccountingError(404, 'Active target user not found', 'USER_NOT_FOUND');
  }
  const u = userRes.rows[0];
  const res = await tx.query<any>(
    `INSERT INTO platform_admins (user_id, email, is_active, granted_via, granted_by, notes)
     VALUES ($1, $2, TRUE, 'platform_admin', $3, $4)
     ON CONFLICT (user_id) DO UPDATE
       SET is_active = TRUE,
           revoked_at = NULL,
           revoked_by = NULL,
           revoke_reason = NULL,
           notes = COALESCE(EXCLUDED.notes, platform_admins.notes)
     RETURNING *`,
    [targetUserId, u.email, actor.userId, notes ?? null]
  );
  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    actorScope: 'platform_admin',
    eventType: 'PLATFORM_ADMIN_GRANTED',
    entityType: 'platform_admins',
    entityId: Number(res.rows[0].id),
    newState: { targetUserId, email: u.email },
  });
  return res.rows[0];
}

export async function revokePlatformAdmin(
  tx: Queryable,
  actor: { userId: number; username: string },
  targetUserId: number,
  reason: string
) {
  if (!reason || !reason.trim()) {
    throw new AccountingError(400, 'A reason is required to revoke a platform administrator', 'REASON_REQUIRED');
  }
  const activeCnt = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM platform_admins WHERE is_active = TRUE AND revoked_at IS NULL`
  );
  if (Number(activeCnt.rows[0]?.cnt ?? 0) <= 1) {
    throw new AccountingError(409, 'Cannot revoke the last active Platform Super Administrator', 'LAST_PLATFORM_ADMIN');
  }
  const res = await tx.query<any>(
    `UPDATE platform_admins
        SET is_active = FALSE,
            revoked_at = NOW(),
            revoked_by = $2,
            revoke_reason = $3
      WHERE user_id = $1 AND is_active = TRUE
      RETURNING *`,
    [targetUserId, actor.userId, reason.trim()]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Active platform administrator not found', 'PLATFORM_ADMIN_NOT_FOUND');
  }
  await writeSubscriptionAuditEvent(tx, {
    companyId: null,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    actorScope: 'platform_admin',
    eventType: 'PLATFORM_ADMIN_REVOKED',
    entityType: 'platform_admins',
    entityId: Number(res.rows[0].id),
    newState: { targetUserId, isActive: false },
    reason: reason.trim(),
  });
  return res.rows[0];
}

// ─── Company Classification ('test_demo' | 'production') ─────────────────────
export async function getCompanyClassification(
  tx: Queryable,
  companyId: number
): Promise<AccountClassification> {
  const res = await tx.query<{ account_classification: AccountClassification }>(
    `SELECT account_classification FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  return res.rows[0]?.account_classification === 'test_demo' ? 'test_demo' : 'production';
}

export async function setCompanyClassification(
  tx: Queryable,
  actor: { userId: number; username: string },
  companyId: number,
  classification: AccountClassification,
  reason: string
) {
  if (!['test_demo', 'production'].includes(classification)) {
    throw new AccountingError(400, 'Invalid account classification', 'INVALID_CLASSIFICATION');
  }
  if (!reason || !reason.trim()) {
    throw new AccountingError(400, 'A reason is required to change company classification', 'REASON_REQUIRED');
  }
  const prevRes = await tx.query<{ account_classification: AccountClassification }>(
    `SELECT account_classification FROM companies WHERE id = $1 FOR UPDATE`,
    [companyId]
  );
  if (prevRes.rows.length === 0) {
    throw new AccountingError(404, 'Company not found', 'COMPANY_NOT_FOUND');
  }
  const previous = prevRes.rows[0].account_classification;

  await tx.query(`SELECT set_config('app.platform_admin_op', 'on', true)`);
  await tx.query(
    `UPDATE companies
        SET account_classification = $2,
            classification_updated_at = NOW(),
            classification_updated_by = $3,
            classification_reason = $4
      WHERE id = $1`,
    [companyId, classification, actor.userId, reason.trim()]
  );
  await tx.query(`SELECT set_config('app.platform_admin_op', 'off', true)`);

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    actorScope: 'platform_admin',
    eventType: 'COMPANY_CLASSIFICATION_CHANGED',
    entityType: 'companies',
    entityId: companyId,
    previousState: { accountClassification: previous },
    newState: { accountClassification: classification },
    reason: reason.trim(),
  });

  return { companyId, previous, current: classification };
}

// ─── Atomic 14-Day Gold Trial Provisioning & Anti-Abuse ──────────────────────
export async function createTrialSubscriptionForNewCompany(
  tx: Queryable,
  params: {
    companyId: number;
    companyName: string;
    ownerUserId: number;
    ownerUsername: string;
    ownerEmail: string;
    now?: Date;
  }
): Promise<CompanySubscriptionRecord> {
  const now = params.now ?? new Date();
  const normalizedEmail = params.ownerEmail.trim().toLowerCase();
  const emailDomain = normalizedEmail.includes('@') ? normalizedEmail.split('@')[1] : null;
  const companyNameKey = normalizeCompanyNameKey(params.companyName);

  const dupEmail = await tx.query<{ id: number }>(
    `SELECT id FROM trial_claims WHERE normalized_email = $1 LIMIT 1`,
    [normalizedEmail]
  );
  if (dupEmail.rows.length > 0) {
    throw new AccountingError(
      409,
      'A free trial has already been claimed for this email address.',
      'TRIAL_DUPLICATE_EMAIL'
    );
  }

  if (companyNameKey.length >= 3) {
    const dupBiz = await tx.query<{ id: number }>(
      `SELECT id FROM trial_claims WHERE company_name_key = $1 LIMIT 1`,
      [companyNameKey]
    );
    if (dupBiz.rows.length > 0) {
      throw new AccountingError(
        409,
        'A free trial has already been claimed for this business.',
        'TRIAL_DUPLICATE_BUSINESS'
      );
    }
  }

  const gold = await getPlanBySlug(tx, 'gold');
  if (!gold) {
    throw new AccountingError(500, 'Default Gold subscription plan is missing', 'PLAN_NOT_CONFIGURED');
  }

  const trialEndsAt = addDays(now, TRIAL_DURATION_DAYS);
  const subRes = await tx.query<{ id: number }>(
    `INSERT INTO subscriptions (
       company_id, plan_id, owner_user_id, status, billing_cycle,
       trial_started_at, trial_ends_at, trial_preview_plan_id,
       started_at, ends_at
     ) VALUES ($1, $2, $3, 'trial', 'monthly', $4, $5, $2, $4, $5)
     RETURNING id`,
    [params.companyId, gold.id, params.ownerUserId, now.toISOString(), trialEndsAt.toISOString()]
  );
  const subId = Number(subRes.rows[0].id);

  await tx.query(
    `INSERT INTO trial_claims (normalized_email, email_domain, company_name_key, user_id, company_id, trial_ends_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      normalizedEmail,
      emailDomain,
      companyNameKey.length >= 3 ? companyNameKey : null,
      params.ownerUserId,
      params.companyId,
      trialEndsAt.toISOString(),
    ]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.ownerUserId,
    actorUsername: params.ownerUsername,
    actorScope: 'owner',
    eventType: 'TRIAL_CREATED',
    entityType: 'subscriptions',
    entityId: subId,
    newState: {
      planSlug: 'gold',
      status: 'trial',
      trialStartedAt: now.toISOString(),
      trialEndsAt: trialEndsAt.toISOString(),
    },
  });

  return (await getCompanySubscription(tx, params.companyId))!;
}

export async function switchTrialPreviewPlan(
  tx: Queryable,
  companyId: number,
  actor: { userId: number; username: string; scope: ActorScope },
  targetPlanSlug: string
): Promise<CompanySubscriptionRecord> {
  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  if (cur.status !== 'trial') {
    throw new AccountingError(409, 'Preview plan switching is only allowed during an active trial', 'NOT_IN_TRIAL');
  }
  const target = await getPlanBySlug(tx, targetPlanSlug);
  if (!target || !target.isActive) {
    throw new AccountingError(404, 'Target subscription plan not found', 'PLAN_NOT_FOUND');
  }

  // Strictly preserve trial_started_at and trial_ends_at (never reset trial clock)
  await tx.query(
    `UPDATE subscriptions SET trial_preview_plan_id = $2 WHERE id = $1`,
    [cur.id, target.id]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    actorScope: actor.scope,
    eventType: 'TRIAL_PREVIEW_SWITCHED',
    entityType: 'subscriptions',
    entityId: Number(cur.id),
    previousState: { trialPreviewPlanId: cur.trial_preview_plan_id ? Number(cur.trial_preview_plan_id) : null },
    newState: { trialPreviewPlanId: target.id, planSlug: target.slug, trialEndsAt: toIsoOrNull(cur.trial_ends_at) },
  });

  return (await getCompanySubscription(tx, companyId))!;
}

// ─── Exact-Decimal Proration & Lifecycle Actions ─────────────────────────────
export function calculateUpgradeProration(params: {
  currentPeriodAmount: string | number;
  targetPeriodAmount: string | number;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  now?: Date;
}): {
  totalDays: number;
  remainingDays: number;
  unusedCredit: string;
  targetCharge: string;
  amountDue: string;
} {
  const now = params.now ?? new Date();
  const msPerDay = 24 * 60 * 60 * 1000;
  const totalDays = Math.max(1, Math.round((params.currentPeriodEnd.getTime() - params.currentPeriodStart.getTime()) / msPerDay));
  const rawRemaining = Math.ceil((params.currentPeriodEnd.getTime() - now.getTime()) / msPerDay);
  const remainingDays = Math.max(0, Math.min(totalDays, rawRemaining));

  const currentCents = parseMoneyCents(params.currentPeriodAmount);
  const targetCents = parseMoneyCents(params.targetPeriodAmount);
  const unusedCreditCents = divRoundHalfUp(currentCents * BigInt(remainingDays), BigInt(totalDays));
  const amountDueCents = targetCents > unusedCreditCents ? targetCents - unusedCreditCents : 0n;

  return {
    totalDays,
    remainingDays,
    unusedCredit: formatMoneyCents(unusedCreditCents),
    targetCharge: formatMoneyCents(targetCents),
    amountDue: formatMoneyCents(amountDueCents),
  };
}

/**
 * Calendar-correct month addition in UTC (avoids fixed 30/365-day drift).
 * Clamps end-of-month dates cleanly (e.g., Jan 31 + 1 month -> Feb 28/29).
 */
export function addCalendarMonths(base: Date, months: number): Date {
  const year = base.getUTCFullYear();
  const month = base.getUTCMonth();
  const day = base.getUTCDate();
  const targetMonthIndex = month + months;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTargetMonth);
  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      clampedDay,
      base.getUTCHours(),
      base.getUTCMinutes(),
      base.getUTCSeconds(),
      base.getUTCMilliseconds()
    )
  );
}

export async function activateOrRenewSubscription(
  tx: Queryable,
  params: {
    companyId: number;
    planId: number;
    billingCycle: BillingCycle;
    invoiceType?: 'new' | 'renewal' | 'upgrade_proration' | 'addon' | 'top_up';
    actor: { userId: number | null; username: string; scope: ActorScope };
    now?: Date;
  }
): Promise<CompanySubscriptionRecord> {
  const now = params.now ?? new Date();
  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  // Upgrades start immediately at `now` so credited remaining days are never double-stacked.
  const isUpgrade = params.invoiceType === 'upgrade_proration';
  const periodStart =
    !isUpgrade &&
    cur.status === 'active' &&
    cur.current_period_end &&
    new Date(cur.current_period_end).getTime() > now.getTime()
      ? new Date(cur.current_period_end)
      : now;
  const monthsToAdd = params.billingCycle === 'annual' ? 12 : 1;
  const periodEnd = addCalendarMonths(periodStart, monthsToAdd);
  const graceEnd = addDays(periodEnd, GRACE_PERIOD_DAYS);

  await tx.query(
    `UPDATE subscriptions
        SET plan_id = $2,
            status = 'active',
            billing_cycle = $3,
            current_period_start = $4,
            current_period_end = $5,
            grace_ends_at = $6,
            ends_at = $5,
            cancel_at_period_end = FALSE,
            cancelled_at = NULL,
            pending_plan_id = NULL,
            pending_billing_cycle = NULL,
            pending_change_effective_at = NULL
      WHERE id = $1`,
    [cur.id, params.planId, params.billingCycle, periodStart.toISOString(), periodEnd.toISOString(), graceEnd.toISOString()]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'SUBSCRIPTION_ACTIVATED',
    entityType: 'subscriptions',
    entityId: Number(cur.id),
    previousState: { status: cur.status, planId: Number(cur.plan_id) },
    newState: {
      status: 'active',
      planId: params.planId,
      billingCycle: params.billingCycle,
      periodStart: periodStart.toISOString(),
      periodEnd: periodEnd.toISOString(),
    },
  });

  return (await getCompanySubscription(tx, params.companyId))!;
}

export async function scheduleDowngrade(
  tx: Queryable,
  params: {
    companyId: number;
    targetPlanSlug: string;
    billingCycle?: BillingCycle;
    actor: { userId: number; username: string; scope: ActorScope };
  }
): Promise<CompanySubscriptionRecord> {
  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  const target = await getPlanBySlug(tx, params.targetPlanSlug);
  if (!target || !target.isActive) {
    throw new AccountingError(404, 'Target plan not found', 'PLAN_NOT_FOUND');
  }
  const effectiveAt = cur.current_period_end || cur.trial_ends_at || new Date().toISOString();
  const nextCycle = params.billingCycle || (cur.billing_cycle as BillingCycle) || 'monthly';

  await tx.query(
    `UPDATE subscriptions
        SET pending_plan_id = $2,
            pending_billing_cycle = $3,
            pending_change_effective_at = $4
      WHERE id = $1`,
    [cur.id, target.id, nextCycle, effectiveAt]
  );

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'DOWNGRADE_SCHEDULED',
    entityType: 'subscriptions',
    entityId: Number(cur.id),
    previousState: { planId: Number(cur.plan_id), billingCycle: cur.billing_cycle },
    newState: { pendingPlanId: target.id, pendingPlanSlug: target.slug, pendingBillingCycle: nextCycle, effectiveAt },
  });

  return (await getCompanySubscription(tx, params.companyId))!;
}

export async function requestCancellationAtPeriodEnd(
  tx: Queryable,
  params: {
    companyId: number;
    reason?: string | null;
    actor: { userId: number; username: string; scope: ActorScope };
  }
): Promise<CompanySubscriptionRecord> {
  const curRes = await tx.query<any>(
    `SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`,
    [params.companyId]
  );
  if (curRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }
  const cur = curRes.rows[0];
  await tx.query(
    `UPDATE subscriptions SET cancel_at_period_end = TRUE WHERE id = $1`,
    [cur.id]
  );
  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'CANCELLATION_SCHEDULED',
    entityType: 'subscriptions',
    entityId: Number(cur.id),
    previousState: { cancelAtPeriodEnd: Boolean(cur.cancel_at_period_end) },
    newState: { cancelAtPeriodEnd: true },
    reason: params.reason ?? null,
  });
  return (await getCompanySubscription(tx, params.companyId))!;
}

// ─── Invoices & Manual Payment Submissions / Verification ────────────────────
function generateInvoiceNumber(): string {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `SUB-${stamp}-${rand}`;
}

export async function createSubscriptionInvoice(
  tx: Queryable,
  params: {
    companyId: number;
    subscriptionId: number;
    invoiceType: 'new' | 'renewal' | 'upgrade_proration' | 'addon' | 'top_up';
    planId?: number | null;
    billingCycle: BillingCycle;
    subtotal: string | number;
    prorationCredit?: string | number;
    notes?: string | null;
    metadata?: Record<string, unknown>;
    createdBy?: number | null;
  }
) {
  const subtotalCents = parseMoneyCents(params.subtotal);
  const creditCents = parseMoneyCents(params.prorationCredit ?? '0.00');
  if (subtotalCents < 0n || creditCents < 0n) {
    throw new AccountingError(400, 'Invoice amounts cannot be negative', 'INVALID_INVOICE_AMOUNT');
  }
  const totalCents = subtotalCents > creditCents ? subtotalCents - creditCents : 0n;
  const invNumber = generateInvoiceNumber();

  const res = await tx.query<any>(
    `INSERT INTO subscription_invoices (
       company_id, subscription_id, invoice_number, invoice_type, plan_id,
       billing_cycle, currency, subtotal, proration_credit, total_amount,
       status, due_at, notes, metadata, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, 'MWK', $7::NUMERIC(14,2), $8::NUMERIC(14,2), $9::NUMERIC(14,2), 'open', NOW() + INTERVAL '7 days', $10, $11::jsonb, $12)
     RETURNING *`,
    [
      params.companyId,
      params.subscriptionId,
      invNumber,
      params.invoiceType,
      params.planId ?? null,
      params.billingCycle,
      formatMoneyCents(subtotalCents),
      formatMoneyCents(creditCents),
      formatMoneyCents(totalCents),
      params.notes ?? null,
      params.metadata ? JSON.stringify(params.metadata) : JSON.stringify({}),
      params.createdBy ?? null,
    ]
  );
  const invoice = res.rows[0];
  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.createdBy ?? null,
    actorUsername: params.createdBy ? `user:${params.createdBy}` : 'system',
    actorScope: params.createdBy ? 'owner' : 'system',
    eventType: 'INVOICE_CREATED',
    entityType: 'subscription_invoices',
    entityId: Number(invoice.id),
    newState: {
      invoiceNumber: invNumber,
      invoiceType: params.invoiceType,
      planId: params.planId ?? null,
      billingCycle: params.billingCycle,
      subtotal: formatMoneyCents(subtotalCents),
      prorationCredit: formatMoneyCents(creditCents),
      totalAmount: formatMoneyCents(totalCents),
    },
  });
  return invoice;
}

/** Locks subscription state and derives all upgrade financials server-side. */
export async function createUpgradeProrationInvoice(
  tx: Queryable,
  params: { companyId: number; targetPlanSlug: string; billingCycle: BillingCycle; createdBy: number; idempotencyKey: string }
): Promise<{ invoice: any; idempotentReplay: boolean }> {
  const key = normalizeIdempotencyKey(params.idempotencyKey);
  if (!key) throw new AccountingError(400, 'idempotency-key header is required for upgrade proration.', 'IDEMPOTENCY_KEY_REQUIRED');
  const hash = crypto.createHash('sha256').update(JSON.stringify({ v: 1, planSlug: params.targetPlanSlug.trim().toLowerCase(), billingCycle: params.billingCycle })).digest('hex');
  const digest = crypto.createHash('sha256').update(`sub_upgrade_idem_v1:${params.companyId}:${key}`).digest();
  await tx.query(`SELECT pg_advisory_xact_lock($1::integer, $2::integer)`, [digest.readInt32BE(0), digest.readInt32BE(4)]);
  const replay = await tx.query<any>(`SELECT * FROM subscription_invoices WHERE company_id = $1 AND invoice_type = 'upgrade_proration' AND idempotency_key = $2`, [params.companyId, key]);
  if (replay.rows.length) {
    if (replay.rows[0].idempotency_request_hash !== hash) throw new AccountingError(409, 'Idempotency key was used with a different upgrade request.', 'IDEMPOTENCY_KEY_REUSED');
    return { invoice: replay.rows[0], idempotentReplay: true };
  }
  const locked = await tx.query<any>(`SELECT * FROM subscriptions WHERE company_id = $1 FOR UPDATE`, [params.companyId]);
  if (!locked.rows.length) throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  const sub = locked.rows[0];
  const pending = await tx.query<{ id: number }>(`SELECT id FROM subscription_invoices WHERE company_id = $1 AND subscription_id = $2 AND invoice_type = 'upgrade_proration' AND status IN ('open','pending_verification') FOR UPDATE`, [params.companyId, Number(sub.id)]);
  if (pending.rows.length) throw new AccountingError(409, 'An upgrade-proration invoice is already awaiting payment.', 'UPGRADE_PRORATION_ALREADY_OPEN');
  const [current, target] = await Promise.all([getPlanById(tx, Number(sub.plan_id)), getPlanBySlug(tx, params.targetPlanSlug)]);
  if (!current || !target || !target.isActive) throw new AccountingError(404, 'Plan not found', 'PLAN_NOT_FOUND');
  const currentPrice = sub.billing_cycle === 'annual' ? current.annualPrice : current.monthlyPrice;
  const targetPrice = params.billingCycle === 'annual' ? target.annualPrice : target.monthlyPrice;
  if (parseMoneyCents(targetPrice) <= parseMoneyCents(currentPrice)) throw new AccountingError(409, 'Downgrades cannot use upgrade proration.', 'DOWNGRADE_PRORATION_FORBIDDEN');
  const proration = sub.status === 'active' && sub.current_period_start && sub.current_period_end
    ? calculateUpgradeProration({ currentPeriodAmount: currentPrice, targetPeriodAmount: targetPrice, currentPeriodStart: new Date(sub.current_period_start), currentPeriodEnd: new Date(sub.current_period_end) })
    : { unusedCredit: '0.00', targetCharge: targetPrice };
  const invoice = await createSubscriptionInvoice(tx, { companyId: params.companyId, subscriptionId: Number(sub.id), invoiceType: 'upgrade_proration', planId: target.id, billingCycle: params.billingCycle, subtotal: proration.targetCharge, prorationCredit: proration.unusedCredit, metadata: { pricingSource: 'server', targetPlanSlug: target.slug }, createdBy: params.createdBy });
  await tx.query(`UPDATE subscription_invoices SET idempotency_key = $2, idempotency_request_hash = $3 WHERE company_id = $1 AND id = $4`, [params.companyId, key, hash, invoice.id]);
  return { invoice: { ...invoice, idempotency_key: key, idempotency_request_hash: hash }, idempotentReplay: false };
}

function mapPgPaymentError(err: unknown): AccountingError | null {
  const pgErr = err as { code?: string; constraint?: string; message?: string } | null;
  const pgCode = pgErr?.code;
  if (!pgCode) return null;
  const constraint = String(pgErr?.constraint || '').toLowerCase();
  const msg = String(pgErr?.message || '').toLowerCase();

  if (pgCode === '23505') {
    if (constraint === 'uq_sub_pay_normalized_ref' || msg.includes('uq_sub_pay_normalized_ref')) {
      return new AccountingError(
        409,
        'This payment reference has already been submitted.',
        'DUPLICATE_PAYMENT_REFERENCE'
      );
    }
    if (constraint === 'uq_sub_pay_one_pending_per_invoice' || msg.includes('uq_sub_pay_one_pending_per_invoice')) {
      return new AccountingError(
        409,
        'A payment submission is already pending verification for this invoice.',
        'PAYMENT_ALREADY_PENDING'
      );
    }
    if (constraint === 'uq_sub_pay_one_approved_per_invoice' || msg.includes('uq_sub_pay_one_approved_per_invoice')) {
      return new AccountingError(
        409,
        'This invoice has already been settled by an approved payment.',
        'INVOICE_ALREADY_PAID'
      );
    }
    if (constraint === 'uq_sub_pay_company_idempotency' || msg.includes('uq_sub_pay_company_idempotency')) {
      return new AccountingError(
        409,
        'This idempotency key has already been used for a different payment submission.',
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
    return new AccountingError(409, 'Duplicate payment submission conflict.', 'DUPLICATE_PAYMENT_SUBMISSION');
  }
  if (pgCode === '23503') {
    return new AccountingError(400, 'Referenced subscription, invoice, or evidence record is invalid.', 'INVALID_PAYMENT_REFERENCE_DATA');
  }
  if (pgCode === '22003') {
    return new AccountingError(400, 'Payment amount exceeds supported monetary precision.', 'INVALID_PAYMENT_AMOUNT');
  }
  if (pgCode === '22P02') {
    return new AccountingError(400, 'Invalid payment field format.', 'INVALID_PAYMENT_INPUT');
  }
  return null;
}

function normalizeIdempotencyKey(raw?: string | null): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (trimmed.length > 128 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new AccountingError(400, 'Invalid idempotency-key header (max 128 printable characters).', 'INVALID_IDEMPOTENCY_KEY');
  }
  return trimmed;
}

/**
 * Canonical notes normalization policy for payment submissions and idempotency:
 *   - null/undefined -> null
 *   - CRLF normalized to LF, leading/trailing whitespace trimmed
 *   - empty string after trim -> null
 */
export function normalizePaymentNotes(raw?: string | null): string | null {
  if (raw === null || raw === undefined) return null;
  const normalized = String(raw).replace(/\r\n/g, '\n').trim();
  return normalized.length > 0 ? normalized : null;
}

function normalizeOptionalEvidenceId(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const fileId = Number(raw);
  if (!Number.isInteger(fileId) || fileId <= 0) {
    throw new AccountingError(400, 'Invalid evidence file identifier.', 'INVALID_EVIDENCE_FILE');
  }
  return fileId;
}

function normalizeDbDateText(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return null;
    return raw.toISOString().slice(0, 10);
  }
  const s = String(raw).trim();
  return s ? s.slice(0, 10) : null;
}

export function computePaymentRequestFingerprint(input: {
  companyId: number;
  invoiceId: number;
  paymentMethod: string;
  normalizedReference: string;
  amountPaid: string;
  paidOn: string | null;
  evidenceStoredFileId: number | null;
  notes: string | null;
}): string {
  const canonical = JSON.stringify({
    v: 1,
    companyId: input.companyId,
    invoiceId: input.invoiceId,
    paymentMethod: input.paymentMethod.trim().toLowerCase(),
    normalizedReference: input.normalizedReference,
    amountPaid: input.amountPaid,
    paidOn: input.paidOn ?? null,
    evidenceStoredFileId: input.evidenceStoredFileId ?? null,
    notes: input.notes ?? null,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function deriveIdempotencyAdvisoryKeys(companyId: number, idempotencyKey: string): [number, number] {
  const digest = crypto
    .createHash('sha256')
    .update(`sub_pay_idem_v1:${companyId}:${idempotencyKey}`, 'utf8')
    .digest();
  // Two signed 32-bit integers for pg_advisory_xact_lock(int4, int4)
  return [digest.readInt32BE(0), digest.readInt32BE(4)];
}

function validatePaidOnDate(raw?: string | null): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new AccountingError(400, 'paidOn must be a valid YYYY-MM-DD date.', 'INVALID_PAID_ON_DATE');
  }
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new AccountingError(400, 'paidOn must be a valid calendar date.', 'INVALID_PAID_ON_DATE');
  }
  return s;
}

async function validateEvidenceFileOwnership(
  tx: Queryable,
  params: {
    companyId: number;
    evidenceStoredFileId: unknown;
    actor: { userId: number; scope: ActorScope };
  }
): Promise<number | null> {
  const fileId = normalizeOptionalEvidenceId(params.evidenceStoredFileId);
  if (fileId === null) {
    return null;
  }
  const fileRes = await tx.query<{ id: number; company_id: number; created_by: number | null }>(
    `SELECT id, company_id, created_by FROM stored_files WHERE id = $1 LIMIT 1`,
    [fileId]
  );
  if (fileRes.rows.length === 0) {
    throw new AccountingError(400, 'Evidence file not found.', 'EVIDENCE_FILE_NOT_FOUND');
  }
  const file = fileRes.rows[0];
  if (Number(file.company_id) !== params.companyId) {
    throw new AccountingError(403, 'Evidence file is not accessible for this company.', 'EVIDENCE_FILE_UNAUTHORIZED');
  }
  if (params.actor.scope !== 'platform_admin' && params.actor.scope !== 'system') {
    const isCreator = file.created_by !== null && Number(file.created_by) === params.actor.userId;
    if (!isCreator) {
      const [ownerOk, billingOk, membershipRes] = await Promise.all([
        isSubscriptionOwner(tx, params.companyId, params.actor.userId),
        isBillingAdmin(tx, params.companyId, params.actor.userId),
        tx.query<{ role: string }>(
          `SELECT role FROM company_memberships
            WHERE company_id = $1 AND user_id = $2 AND is_active = TRUE AND revoked_at IS NULL
            LIMIT 1`,
          [params.companyId, params.actor.userId]
        ),
      ]);
      const isCompanyAdmin = membershipRes.rows[0]?.role === 'Administrator';
      if (!ownerOk && !billingOk && !isCompanyAdmin) {
        throw new AccountingError(403, 'You are not authorized to attach this evidence file.', 'EVIDENCE_FILE_UNAUTHORIZED');
      }
    }
  }
  return fileId;
}

export async function submitManualPayment(
  tx: Queryable,
  params: {
    companyId: number;
    invoiceId: number;
    paymentMethod: string;
    paymentReference: string;
    amountPaid: string | number;
    paidOn?: string | null;
    evidenceStoredFileId?: number | null;
    notes?: string | null;
    idempotencyKey?: string | null;
    actor: { userId: number; username: string; scope: ActorScope };
  }
) {
  const paymentMethod = String(params.paymentMethod || '').trim();
  if (!paymentMethod || paymentMethod.length > 40) {
    throw new AccountingError(400, 'A valid payment method is required (max 40 characters).', 'INVALID_PAYMENT_METHOD');
  }
  const rawReference = String(params.paymentReference || '').trim();
  if (!rawReference || rawReference.length > 120) {
    throw new AccountingError(400, 'A valid payment reference is required (max 120 characters).', 'INVALID_PAYMENT_REFERENCE');
  }
  const normalizedRef = normalizePaymentReference(rawReference);
  if (normalizedRef.length < 4) {
    throw new AccountingError(400, 'A valid payment reference is required', 'INVALID_PAYMENT_REFERENCE');
  }
  const amountCents = parsePositivePaymentAmountCents(params.amountPaid);
  const formattedAmount = formatMoneyCents(amountCents);
  const paidOn = validatePaidOnDate(params.paidOn);
  const normalizedEvidenceFileId = normalizeOptionalEvidenceId(params.evidenceStoredFileId);
  const normalizedNotes = normalizePaymentNotes(params.notes);
  const idempotencyKey = normalizeIdempotencyKey(params.idempotencyKey);
  const requestFingerprint = idempotencyKey
    ? computePaymentRequestFingerprint({
        companyId: params.companyId,
        invoiceId: params.invoiceId,
        paymentMethod,
        normalizedReference: normalizedRef,
        amountPaid: formattedAmount,
        paidOn,
        evidenceStoredFileId: normalizedEvidenceFileId,
        notes: normalizedNotes,
      })
    : null;

  // Global lock order #0 (submitManualPayment only): transaction-scoped advisory lock
  // on (company_id, idempotency_key). Strictly precedes table row locks (#1 invoice ->
  // #2 submission -> #3 subscription), preventing deadlocks with verifyManualPayment and
  // ensuring concurrent same-key requests serialize cleanly with zero false 409 conflicts.
  if (idempotencyKey && requestFingerprint) {
    const [lockK1, lockK2] = deriveIdempotencyAdvisoryKeys(params.companyId, idempotencyKey);
    await tx.query(`SELECT pg_advisory_xact_lock($1::integer, $2::integer)`, [lockK1, lockK2]);

    const existingByKey = await tx.query<any>(
      `SELECT *, paid_on::text AS paid_on_text
         FROM subscription_payment_submissions
        WHERE company_id = $1 AND idempotency_key = $2
        LIMIT 1`,
      [params.companyId, idempotencyKey]
    );
    if (existingByKey.rows.length > 0) {
      const prev = existingByKey.rows[0];
      const storedHash =
        typeof prev.idempotency_request_hash === 'string' && prev.idempotency_request_hash.trim().length === 64
          ? prev.idempotency_request_hash.trim().toLowerCase()
          : computePaymentRequestFingerprint({
              companyId: Number(prev.company_id),
              invoiceId: Number(prev.invoice_id),
              paymentMethod: String(prev.payment_method || ''),
              normalizedReference: String(prev.normalized_reference || ''),
              amountPaid: formatMoneyCents(parseMoneyCents(prev.amount_paid)),
              paidOn: normalizeDbDateText(prev.paid_on_text ?? prev.paid_on),
              evidenceStoredFileId:
                prev.evidence_stored_file_id === null || prev.evidence_stored_file_id === undefined
                  ? null
                  : Number(prev.evidence_stored_file_id),
              notes: normalizePaymentNotes(prev.notes),
            });

      const hashA = Buffer.from(storedHash, 'hex');
      const hashB = Buffer.from(requestFingerprint, 'hex');
      if (hashA.length === hashB.length && crypto.timingSafeEqual(hashA, hashB)) {
        const { paid_on_text: _ignored, ...safePrev } = prev;
        return { ...safePrev, idempotentReplay: true };
      }
      throw new AccountingError(
        409,
        'This idempotency key has already been used for a different payment submission.',
        'IDEMPOTENCY_KEY_CONFLICT'
      );
    }
  }

  // Global lock order #1: lock subscription_invoices row FOR UPDATE.
  const invRes = await tx.query<any>(
    `SELECT * FROM subscription_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [params.companyId, params.invoiceId]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, 'Subscription invoice not found', 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];

  // Re-evaluate invoice terminal status after acquiring lock.
  if (inv.status === 'paid') {
    throw new AccountingError(409, 'This invoice has already been paid.', 'INVOICE_ALREADY_PAID');
  }
  if (inv.status === 'void' || inv.status === 'cancelled') {
    throw new AccountingError(409, `Invoice is not payable (${inv.status}).`, 'INVOICE_NOT_PAYABLE');
  }

  // Pre-check existing duplicate reference (DB unique index uq_sub_pay_normalized_ref guards races).
  // Checking reference before pending_verification surfaces the more specific DUPLICATE_PAYMENT_REFERENCE error.
  const dup = await tx.query<{ id: number }>(
    `SELECT id FROM subscription_payment_submissions WHERE normalized_reference = $1 LIMIT 1`,
    [normalizedRef]
  );
  if (dup.rows.length > 0) {
    throw new AccountingError(
      409,
      'This payment reference has already been submitted.',
      'DUPLICATE_PAYMENT_REFERENCE'
    );
  }

  if (inv.status === 'pending_verification') {
    throw new AccountingError(
      409,
      'A payment submission is already pending verification for this invoice.',
      'PAYMENT_ALREADY_PENDING'
    );
  }
  if (inv.status !== 'open' && inv.status !== 'rejected') {
    throw new AccountingError(409, `Invoice is not payable (${inv.status}).`, 'INVOICE_NOT_PAYABLE');
  }

  // Exact minor-unit comparison (BigInt cents, zero float): reject underpayment and overpayment.
  const invoiceTotalCents = parseMoneyCents(inv.total_amount);
  if (invoiceTotalCents <= 0n) {
    throw new AccountingError(
      409,
      'Invoice total must be greater than zero before manual payment can be submitted.',
      'INVOICE_NOT_PAYABLE'
    );
  }
  if (amountCents < invoiceTotalCents) {
    throw new AccountingError(
      400,
      `Submitted amount (${formattedAmount} ${inv.currency || 'MWK'}) is less than the exact invoice amount (${formatMoneyCents(invoiceTotalCents)} ${inv.currency || 'MWK'}). Partial payments are not supported.`,
      'PAYMENT_AMOUNT_UNDERPAID'
    );
  }
  if (amountCents > invoiceTotalCents) {
    throw new AccountingError(
      400,
      `Submitted amount (${formattedAmount} ${inv.currency || 'MWK'}) exceeds the exact invoice amount (${formatMoneyCents(invoiceTotalCents)} ${inv.currency || 'MWK'}).`,
      'PAYMENT_AMOUNT_OVERPAID'
    );
  }

  // Verify evidence file existence, company ownership, and submitting user authorization.
  const verifiedEvidenceFileId = await validateEvidenceFileOwnership(tx, {
    companyId: params.companyId,
    evidenceStoredFileId: normalizedEvidenceFileId,
    actor: params.actor,
  });

  // Pre-check existing pending or approved submissions for this invoice (DB partial unique indexes guard races).
  const existingForInv = await tx.query<{ status: string }>(
    `SELECT status FROM subscription_payment_submissions
      WHERE invoice_id = $1 AND status IN ('pending_verification', 'approved')
      LIMIT 1`,
    [params.invoiceId]
  );
  if (existingForInv.rows.length > 0) {
    if (existingForInv.rows[0].status === 'approved') {
      throw new AccountingError(409, 'This invoice has already been settled.', 'INVOICE_ALREADY_PAID');
    }
    throw new AccountingError(
      409,
      'A payment submission is already pending verification for this invoice.',
      'PAYMENT_ALREADY_PENDING'
    );
  }

  let inserted: any;
  try {
    const res = await tx.query<any>(
      `INSERT INTO subscription_payment_submissions (
         company_id, subscription_id, invoice_id, payment_method, payment_reference,
         normalized_reference, amount_paid, currency, paid_on, evidence_stored_file_id,
         status, submitted_by, notes, idempotency_key, idempotency_request_hash
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::NUMERIC(14,2), $8, $9::date, $10, 'pending_verification', $11, $12, $13, $14)
       RETURNING *`,
      [
        params.companyId,
        Number(inv.subscription_id),
        params.invoiceId,
        paymentMethod,
        rawReference,
        normalizedRef,
        formattedAmount,
        String(inv.currency || 'MWK'),
        paidOn,
        verifiedEvidenceFileId,
        params.actor.userId,
        normalizedNotes,
        idempotencyKey,
        requestFingerprint,
      ]
    );
    inserted = res.rows[0];
  } catch (err) {
    const mapped = mapPgPaymentError(err);
    if (mapped) throw mapped;
    throw err;
  }

  const invUpd = await tx.query(
    `UPDATE subscription_invoices
        SET status = 'pending_verification'
      WHERE company_id = $1 AND id = $2 AND status IN ('open', 'rejected')`,
    [params.companyId, params.invoiceId]
  );
  if (invUpd.rowCount !== 1) {
    throw new AccountingError(409, 'Invoice state changed concurrently; payment submission rolled back.', 'INVOICE_STATE_CONFLICT');
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: 'PAYMENT_SUBMITTED',
    entityType: 'subscription_payment_submissions',
    entityId: Number(inserted.id),
    newState: {
      invoiceId: params.invoiceId,
      subscriptionId: Number(inv.subscription_id),
      amountPaid: formattedAmount,
      invoiceTotal: formatMoneyCents(invoiceTotalCents),
      currency: String(inv.currency || 'MWK'),
      paymentMethod,
      normalizedReference: normalizedRef,
      evidenceStoredFileId: verifiedEvidenceFileId,
      status: 'pending_verification',
    },
  });

  return { ...inserted, idempotentReplay: false };
}

export async function verifyManualPayment(
  tx: Queryable,
  params: {
    submissionId: number;
    decision: 'approve' | 'reject';
    rejectionReason?: string | null;
    actor: { userId: number; username: string };
  }
) {
  // Non-locking lookup of immutable association keys so locks are always acquired
  // in strict global order: subscription_invoices -> subscription_payment_submissions -> subscriptions.
  const lookupRes = await tx.query<{ company_id: number; invoice_id: number }>(
    `SELECT company_id, invoice_id FROM subscription_payment_submissions WHERE id = $1 LIMIT 1`,
    [params.submissionId]
  );
  if (lookupRes.rows.length === 0) {
    throw new AccountingError(404, 'Payment submission not found', 'PAYMENT_SUBMISSION_NOT_FOUND');
  }
  const lookupCompanyId = Number(lookupRes.rows[0].company_id);
  const lookupInvoiceId = Number(lookupRes.rows[0].invoice_id);

  // Lock #1: invoice row FOR UPDATE.
  const invRes = await tx.query<any>(
    `SELECT * FROM subscription_invoices WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [lookupCompanyId, lookupInvoiceId]
  );
  if (invRes.rows.length === 0) {
    throw new AccountingError(404, 'Linked subscription invoice not found', 'INVOICE_NOT_FOUND');
  }
  const inv = invRes.rows[0];

  // Lock #2: payment submission row FOR UPDATE.
  const subRes = await tx.query<any>(
    `SELECT * FROM subscription_payment_submissions
      WHERE id = $1 AND company_id = $2 AND invoice_id = $3
      FOR UPDATE`,
    [params.submissionId, lookupCompanyId, lookupInvoiceId]
  );
  if (subRes.rows.length === 0) {
    throw new AccountingError(404, 'Payment submission not found', 'PAYMENT_SUBMISSION_NOT_FOUND');
  }
  const submission = subRes.rows[0];
  const companyId = Number(submission.company_id);
  const invoiceId = Number(submission.invoice_id);

  // Re-check submission status after acquiring locks (with safe idempotent replays).
  if (submission.status === 'approved' && params.decision === 'approve') {
    const subscription = await getCompanySubscription(tx, companyId);
    return {
      submissionId: params.submissionId,
      status: 'approved' as const,
      companyId,
      subscription,
      idempotentReplay: true,
    };
  }
  if (submission.status === 'rejected' && params.decision === 'reject') {
    return {
      submissionId: params.submissionId,
      status: 'rejected' as const,
      companyId,
      subscription: null,
      idempotentReplay: true,
    };
  }
  if (submission.status !== 'pending_verification') {
    throw new AccountingError(
      409,
      `Payment submission is already ${submission.status}`,
      'PAYMENT_ALREADY_DECIDED'
    );
  }

  if (params.decision === 'reject') {
    const reason = String(params.rejectionReason || '').trim();
    if (!reason) {
      throw new AccountingError(400, 'A rejection reason is required', 'REJECTION_REASON_REQUIRED');
    }
    if (inv.status === 'paid') {
      throw new AccountingError(409, 'Cannot reject a submission against an already-paid invoice.', 'INVOICE_ALREADY_PAID');
    }
    const updSub = await tx.query(
      `UPDATE subscription_payment_submissions
          SET status = 'rejected',
              verified_by = $2,
              verified_at = NOW(),
              rejection_reason = $3
        WHERE id = $1 AND status = 'pending_verification'`,
      [params.submissionId, params.actor.userId, reason]
    );
    if (updSub.rowCount !== 1) {
      throw new AccountingError(409, 'Payment submission state changed concurrently.', 'PAYMENT_ALREADY_DECIDED');
    }
    await tx.query(
      `UPDATE subscription_invoices
          SET status = 'rejected'
        WHERE company_id = $1 AND id = $2 AND status = 'pending_verification'`,
      [companyId, invoiceId]
    );
    await writeSubscriptionAuditEvent(tx, {
      companyId,
      actorUserId: params.actor.userId,
      actorUsername: params.actor.username,
      actorScope: 'platform_admin',
      eventType: 'PAYMENT_REJECTED',
      entityType: 'subscription_payment_submissions',
      entityId: params.submissionId,
      previousState: { status: 'pending_verification', invoiceStatus: inv.status },
      newState: { status: 'rejected', invoiceId, normalizedReference: submission.normalized_reference },
      reason,
    });
    return {
      submissionId: params.submissionId,
      status: 'rejected' as const,
      companyId,
      subscription: null,
      idempotentReplay: false,
    };
  }

  // Approval path: re-validate invoice status strictly after locking invoice row.
  if (inv.status === 'paid') {
    throw new AccountingError(409, 'This invoice has already been paid.', 'INVOICE_ALREADY_PAID');
  }
  if (inv.status === 'void' || inv.status === 'cancelled') {
    throw new AccountingError(
      409,
      `Cannot approve payment against a ${inv.status} invoice.`,
      'INVOICE_NOT_PAYABLE'
    );
  }
  if (inv.status !== 'pending_verification' && inv.status !== 'open') {
    throw new AccountingError(
      409,
      `Invoice cannot be settled from status '${inv.status}'.`,
      'INVOICE_NOT_PAYABLE'
    );
  }
  if (Number(inv.subscription_id) !== Number(submission.subscription_id)) {
    throw new AccountingError(409, 'Payment submission does not match the invoice subscription.', 'SUBSCRIPTION_MISMATCH');
  }

  // Belt-and-suspenders check alongside uq_sub_pay_one_approved_per_invoice.
  const otherApproved = await tx.query<{ id: number }>(
    `SELECT id FROM subscription_payment_submissions
      WHERE invoice_id = $1 AND status = 'approved' AND id <> $2
      LIMIT 1`,
    [invoiceId, params.submissionId]
  );
  if (otherApproved.rows.length > 0) {
    throw new AccountingError(409, 'This invoice has already been settled by another payment.', 'INVOICE_ALREADY_PAID');
  }

  // Independent exact amount & currency validation inside approval transaction (zero float).
  const paidCents = parsePositivePaymentAmountCents(submission.amount_paid);
  const invoiceTotalCents = parseMoneyCents(inv.total_amount);
  if (invoiceTotalCents <= 0n) {
    throw new AccountingError(409, 'Invoice total must be greater than zero to approve payment.', 'INVOICE_NOT_PAYABLE');
  }
  if (paidCents < invoiceTotalCents) {
    throw new AccountingError(
      400,
      `Submitted amount (${formatMoneyCents(paidCents)} ${submission.currency}) is less than invoice total (${formatMoneyCents(invoiceTotalCents)} ${inv.currency}).`,
      'PAYMENT_AMOUNT_UNDERPAID'
    );
  }
  if (paidCents > invoiceTotalCents) {
    throw new AccountingError(
      400,
      `Submitted amount (${formatMoneyCents(paidCents)} ${submission.currency}) exceeds invoice total (${formatMoneyCents(invoiceTotalCents)} ${inv.currency}).`,
      'PAYMENT_AMOUNT_OVERPAID'
    );
  }
  if (String(submission.currency || 'MWK').toUpperCase() !== String(inv.currency || 'MWK').toUpperCase()) {
    throw new AccountingError(400, 'Payment currency does not match invoice currency.', 'PAYMENT_CURRENCY_MISMATCH');
  }

  // Re-verify evidence file ownership if attached.
  if (submission.evidence_stored_file_id !== null && submission.evidence_stored_file_id !== undefined) {
    await validateEvidenceFileOwnership(tx, {
      companyId,
      evidenceStoredFileId: submission.evidence_stored_file_id,
      actor: { userId: params.actor.userId, scope: 'platform_admin' },
    });
  }

  // Lock #3: lock target subscription row FOR UPDATE before mutating payment/invoice.
  const targetSubRes = await tx.query<{ id: number }>(
    `SELECT id FROM subscriptions WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, Number(inv.subscription_id)]
  );
  if (targetSubRes.rows.length === 0) {
    throw new AccountingError(404, 'Linked subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }

  try {
    const updSub = await tx.query(
      `UPDATE subscription_payment_submissions
          SET status = 'approved', verified_by = $2, verified_at = NOW()
        WHERE id = $1 AND status = 'pending_verification'`,
      [params.submissionId, params.actor.userId]
    );
    if (updSub.rowCount !== 1) {
      throw new AccountingError(409, 'Payment submission state changed concurrently.', 'PAYMENT_ALREADY_DECIDED');
    }
  } catch (err) {
    const mapped = mapPgPaymentError(err);
    if (mapped) throw mapped;
    throw err;
  }

  const updInv = await tx.query(
    `UPDATE subscription_invoices
        SET status = 'paid', paid_at = NOW()
      WHERE company_id = $1 AND id = $2 AND status IN ('open', 'pending_verification')`,
    [companyId, invoiceId]
  );
  if (updInv.rowCount !== 1) {
    throw new AccountingError(409, 'Invoice state changed concurrently; approval rolled back.', 'INVOICE_STATE_CONFLICT');
  }

  let subscription: CompanySubscriptionRecord | null = null;
  if (inv.plan_id && ['new', 'renewal', 'upgrade_proration'].includes(inv.invoice_type)) {
    const targetPlan = await getPlanById(tx, Number(inv.plan_id));
    if (!targetPlan) {
      throw new AccountingError(404, 'Subscription plan linked to invoice not found', 'PLAN_NOT_FOUND');
    }
    subscription = await activateOrRenewSubscription(tx, {
      companyId,
      planId: Number(inv.plan_id),
      billingCycle: (inv.billing_cycle || 'monthly') as BillingCycle,
      invoiceType: inv.invoice_type as 'new' | 'renewal' | 'upgrade_proration',
      actor: { userId: params.actor.userId, username: params.actor.username, scope: 'platform_admin' },
    });
  } else {
    subscription = await getCompanySubscription(tx, companyId);
  }

  await writeSubscriptionAuditEvent(tx, {
    companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: 'platform_admin',
    eventType: 'PAYMENT_APPROVED',
    entityType: 'subscription_payment_submissions',
    entityId: params.submissionId,
    previousState: { status: 'pending_verification', invoiceStatus: inv.status },
    newState: {
      status: 'approved',
      invoiceId,
      subscriptionId: Number(inv.subscription_id),
      amountPaid: formatMoneyCents(paidCents),
      invoiceTotal: formatMoneyCents(invoiceTotalCents),
      currency: String(submission.currency || 'MWK'),
      normalizedReference: submission.normalized_reference,
      planId: inv.plan_id ? Number(inv.plan_id) : null,
    },
  });

  return {
    submissionId: params.submissionId,
    status: 'approved' as const,
    companyId,
    subscription,
    idempotentReplay: false,
  };
}

// ─── Delegated Billing Administrator Authority ───────────────────────────────
export async function isBillingAdmin(tx: Queryable, companyId: number, userId: number): Promise<boolean> {
  const res = await tx.query<{ id: number }>(
    `SELECT id FROM company_billing_admins
      WHERE company_id = $1 AND user_id = $2 AND is_active = TRUE AND revoked_at IS NULL
      LIMIT 1`,
    [companyId, userId]
  );
  return res.rows.length > 0;
}

export async function isSubscriptionOwner(tx: Queryable, companyId: number, userId: number): Promise<boolean> {
  const sub = await tx.query<{ owner_user_id: number | null }>(
    `SELECT owner_user_id FROM subscriptions WHERE company_id = $1 LIMIT 1`,
    [companyId]
  );
  return Boolean(sub.rows[0]?.owner_user_id && Number(sub.rows[0].owner_user_id) === userId);
}

export async function setBillingAdmin(
  tx: Queryable,
  params: {
    companyId: number;
    targetUserId: number;
    active: boolean;
    actor: { userId: number; username: string; scope: 'owner' | 'platform_admin' };
  }
) {
  if (params.active) {
    // Prevent cross-tenant delegation: target user must hold an active membership in this company.
    const memberRes = await tx.query<{ id: number }>(
      `SELECT id FROM company_memberships
        WHERE company_id = $1 AND user_id = $2
          AND is_active = TRUE AND revoked_at IS NULL
          AND (expires_on IS NULL OR expires_on >= CURRENT_DATE)
        LIMIT 1`,
      [params.companyId, params.targetUserId]
    );
    if (memberRes.rows.length === 0) {
      throw new AccountingError(
        400,
        'Target user must be an active member of this company before granting billing authority.',
        'TARGET_USER_NOT_MEMBER'
      );
    }
  }
  const res = await tx.query<any>(
    `INSERT INTO company_billing_admins (company_id, user_id, granted_by, is_active, revoked_at, revoked_by)
     VALUES ($1, $2, $3::BIGINT, $4::BOOLEAN, CASE WHEN $4::BOOLEAN = FALSE THEN NOW() ELSE NULL END, CASE WHEN $4::BOOLEAN = FALSE THEN $3::BIGINT ELSE NULL END)
     ON CONFLICT (company_id, user_id) DO UPDATE
       SET is_active = EXCLUDED.is_active,
           revoked_at = CASE WHEN EXCLUDED.is_active = FALSE THEN NOW() ELSE NULL END,
           revoked_by = CASE WHEN EXCLUDED.is_active = FALSE THEN EXCLUDED.granted_by ELSE NULL END
     RETURNING *`,
    [params.companyId, params.targetUserId, params.actor.userId, params.active]
  );
  await writeSubscriptionAuditEvent(tx, {
    companyId: params.companyId,
    actorUserId: params.actor.userId,
    actorUsername: params.actor.username,
    actorScope: params.actor.scope,
    eventType: params.active ? 'BILLING_ADMIN_GRANTED' : 'BILLING_ADMIN_REVOKED',
    entityType: 'company_billing_admins',
    entityId: Number(res.rows[0].id),
    newState: { targetUserId: params.targetUserId, isActive: params.active },
  });
  return res.rows[0];
}
