/**
 * Prime ERP — Subscription & Platform Administration Routes (Phase 1B)
 *
 * Tenant routes (/api/subscriptions/*):
 *   Strictly scoped to req.auth.companyId, separating Business Owner and
 *   delegated Billing Administrator authority from ordinary ERP Administrator.
 *
 * Platform routes (/api/platform/*):
 *   Strictly gated by requirePlatformAdmin (platform_admins table).
 *   Ordinary company Administrators ALWAYS receive 403 Forbidden.
 */
import crypto from 'node:crypto';
import { Router, Request, Response } from 'express';
import type { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import { parsePositiveIntParam } from '../lib/params.ts';
import {
  type BillingCycle,
  calculateUpgradeProration,
  createUpgradeProrationInvoice,
  createSubscriptionInvoice,
  formatMoneyCents,
  getCompanySubscription,
  getPlanById,
  getPlanBySlug,
  grantPlatformAdmin,
  isBillingAdmin,
  isPlatformAdmin,
  isSubscriptionOwner,
  listPlans,
  parseMoneyCents,
  requestCancellationAtPeriodEnd,
  revokePlatformAdmin,
  scheduleDowngrade,
  setBillingAdmin,
  setCompanyClassification,
  submitManualPayment,
  switchTrialPreviewPlan,
  verifyManualPayment,
  writeSubscriptionAuditEvent,
} from '../services/subscriptionService.ts';
import {
  countActiveSeats,
  assertStorageQuota,
  createEntitlementMiddleware,
  getCompanyStorageBytes,
  getPrimeAiMonthlyUsage,
  resolveCompanyEntitlements,
} from '../services/entitlements.ts';
import { deleteCompanyFile, loadCompanyFileBuffer, storeCompanyFile } from '../services/fileVault.ts';

function handleErr(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const pgErr = err as { code?: string; constraint?: string } | null;
  if (pgErr?.code === '23505') {
    const constraint = String(pgErr.constraint || '').toLowerCase();
    if (constraint === 'uq_sub_pay_normalized_ref') {
      return res.status(409).json({
        error: 'This payment reference has already been submitted.',
        code: 'DUPLICATE_PAYMENT_REFERENCE',
      });
    }
    if (constraint === 'uq_sub_pay_one_pending_per_invoice') {
      return res.status(409).json({
        error: 'A payment submission is already pending verification for this invoice.',
        code: 'PAYMENT_ALREADY_PENDING',
      });
    }
    if (constraint === 'uq_sub_pay_one_approved_per_invoice') {
      return res.status(409).json({
        error: 'This invoice has already been settled by an approved payment.',
        code: 'INVOICE_ALREADY_PAID',
      });
    }
    if (constraint === 'uq_sub_pay_company_idempotency') {
      return res.status(409).json({
        error: 'This idempotency key has already been used for a different payment submission.',
        code: 'IDEMPOTENCY_KEY_CONFLICT',
      });
    }
    return res.status(409).json({ error: 'Duplicate record conflict.', code: 'DUPLICATE_RECORD' });
  }
  if (pgErr?.code === '22003') {
    return res.status(400).json({ error: 'Amount exceeds supported numeric limit.', code: 'INVALID_MONEY_AMOUNT' });
  }
  if (pgErr?.code === '22P02' || pgErr?.code === '23503') {
    return res.status(400).json({ error: 'Invalid input or referenced record.', code: 'INVALID_INPUT' });
  }
  console.error('[Subscription Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

function utcPeriod(): string {
  return new Date().toISOString().slice(0, 7);
}

export function createSubscriptionRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams } = createAuthMiddleware(db);
  const { requirePlatformAdmin, requireBillingAuthority } = createEntitlementMiddleware(db);

  // ─── Public Plan Catalogue ─────────────────────────────────────────────────
  router.get('/subscriptions/plans', async (_req: Request, res: Response) => {
    try {
      const plans = await db.withSystemDb(tx => listPlans(tx, { publicOnly: true }));
      return res.json({ currency: 'MWK', currencySymbol: 'K', plans });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  // ─── Authenticated Tenant Subscription Summary & Live Usage ────────────────
  router.get(
    '/subscriptions/current',
    requireAuth,
    rejectCrossCompanyParams,
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const payload = await db.withSystemDb(async tx => {
          const [
            ent,
            sub,
            seats,
            presses,
            shifts,
            vehicles,
            warehouses,
            storageBytes,
            aiUsage,
            owner,
            billing,
            platform,
          ] = await Promise.all([
            resolveCompanyEntitlements(tx, auth.companyId),
            getCompanySubscription(tx, auth.companyId),
            countActiveSeats(tx, auth.companyId),
            tx.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM printing_machines
                WHERE company_id = $1 AND status <> 'retired'
                  AND machine_type IN ('digital_press', 'offset_press', 'photocopier')`,
              [auth.companyId]
            ),
            tx.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM pos_shifts WHERE company_id = $1 AND status = 'open'`,
              [auth.companyId]
            ),
            tx.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM vehicles WHERE company_id = $1 AND status <> 'retired'`,
              [auth.companyId]
            ),
            tx.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM warehouses WHERE company_id = $1 AND is_active = TRUE`,
              [auth.companyId]
            ),
            getCompanyStorageBytes(tx, auth.companyId),
            getPrimeAiMonthlyUsage(tx, auth.companyId, utcPeriod()),
            isSubscriptionOwner(tx, auth.companyId, auth.userId),
            isBillingAdmin(tx, auth.companyId, auth.userId),
            isPlatformAdmin(tx, auth.userId),
          ]);

          return {
            classification: ent.classification,
            isTestDemo: ent.isTestDemo,
            status: ent.status,
            isWritable: ent.isWritable,
            isReadOnly: ent.isReadOnly,
            planSlug: ent.planSlug,
            planDisplayName: ent.planDisplayName,
            trialEndsAt: ent.trialEndsAt,
            currentPeriodEnd: ent.currentPeriodEnd,
            graceEndsAt: ent.graceEndsAt,
            allowances: ent.allowances,
            features: Array.from(ent.features).sort(),
            activeAddons: ent.activeAddons,
            subscription: sub,
            authority: {
              isOwner: owner,
              isBillingAdmin: billing,
              isPlatformAdmin: platform,
              canManageBilling: owner || billing || platform,
              canCancelOrDelegate: owner || platform,
            },
            usage: {
              activeSeats: seats,
              presses: Number(presses.rows[0]?.cnt ?? 0),
              openPosShifts: Number(shifts.rows[0]?.cnt ?? 0),
              vehicles: Number(vehicles.rows[0]?.cnt ?? 0),
              warehouses: Number(warehouses.rows[0]?.cnt ?? 0),
              storageBytes,
              primeAiPeriod: utcPeriod(),
              primeAiUsedTokens: aiUsage.usedTokens,
              primeAiReservedTokens: aiUsage.reservedTokens,
              primeAiTotalTokens: aiUsage.totalTokens,
            },
          };
        });
        return res.json(payload);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Switch preview package during an active trial (does NOT reset trial clock)
  router.post(
    '/subscriptions/trial/switch-plan',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const planSlug = String(req.body?.planSlug || '').trim();
        if (!planSlug) return res.status(400).json({ error: 'planSlug is required' });
        const subscription = await db.withSystemDb(async tx => {
          const owner = await isSubscriptionOwner(tx, auth.companyId, auth.userId);
          const platform = await isPlatformAdmin(tx, auth.userId);
          return switchTrialPreviewPlan(
            tx,
            auth.companyId,
            {
              userId: auth.userId,
              username: auth.username,
              scope: platform ? 'platform_admin' : owner ? 'owner' : 'billing_admin',
            },
            planSlug
          );
        });
        return res.json({ subscription });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Upgrade proration quote
  router.post(
    '/subscriptions/upgrade-quote',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const targetPlanSlug = String(req.body?.planSlug || '').trim();
        const billingCycle = (req.body?.billingCycle === 'annual' ? 'annual' : 'monthly') as BillingCycle;
        const quote = await db.withSystemDb(async tx => {
          const sub = await getCompanySubscription(tx, auth.companyId);
          if (!sub) throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
          const [curPlan, targetPlan] = await Promise.all([
            getPlanById(tx, sub.planId),
            getPlanBySlug(tx, targetPlanSlug),
          ]);
          if (!curPlan || !targetPlan) {
            throw new AccountingError(404, 'Plan not found', 'PLAN_NOT_FOUND');
          }
          const curAmount = sub.billingCycle === 'annual' ? curPlan.annualPrice : curPlan.monthlyPrice;
          const targetAmount = billingCycle === 'annual' ? targetPlan.annualPrice : targetPlan.monthlyPrice;
          if (sub.status !== 'active' || !sub.currentPeriodStart || !sub.currentPeriodEnd) {
            return {
              currency: 'MWK',
              targetPlanSlug: targetPlan.slug,
              billingCycle,
              totalDays: 0,
              remainingDays: 0,
              unusedCredit: '0.00',
              targetCharge: targetAmount,
              amountDue: targetAmount,
            };
          }
          const proration = calculateUpgradeProration({
            currentPeriodAmount: curAmount,
            targetPeriodAmount: targetAmount,
            currentPeriodStart: new Date(sub.currentPeriodStart),
            currentPeriodEnd: new Date(sub.currentPeriodEnd),
          });
          return { currency: 'MWK', targetPlanSlug: targetPlan.slug, billingCycle, ...proration };
        });
        return res.json(quote);
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Schedule downgrade at next renewal
  router.post(
    '/subscriptions/downgrade',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const targetPlanSlug = String(req.body?.planSlug || '').trim();
        const billingCycle = req.body?.billingCycle === 'annual' ? 'annual' : 'monthly';
        const subscription = await db.withSystemDb(async tx => {
          const owner = await isSubscriptionOwner(tx, auth.companyId, auth.userId);
          const platform = await isPlatformAdmin(tx, auth.userId);
          return scheduleDowngrade(tx, {
            companyId: auth.companyId,
            targetPlanSlug,
            billingCycle,
            actor: {
              userId: auth.userId,
              username: auth.username,
              scope: platform ? 'platform_admin' : owner ? 'owner' : 'billing_admin',
            },
          });
        });
        return res.json({ subscription });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Cancel at end of paid period (Owner / Platform Admin only)
  router.post(
    '/subscriptions/cancel',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority({ ownerOnly: true }),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const subscription = await db.withSystemDb(async tx => {
          const platform = await isPlatformAdmin(tx, auth.userId);
          return requestCancellationAtPeriodEnd(tx, {
            companyId: auth.companyId,
            reason: req.body?.reason ? String(req.body.reason) : null,
            actor: {
              userId: auth.userId,
              username: auth.username,
              scope: platform ? 'platform_admin' : 'owner',
            },
          });
        });
        return res.json({ subscription });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Invoices (billing authority required)
  router.get(
    '/subscriptions/invoices',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const invoices = await db.withCompanyDb(auth.companyId, async tx => {
          const r = await tx.query<any>(
            `SELECT i.*, sp.slug AS plan_slug, sp.display_name AS plan_display_name
               FROM subscription_invoices i
               LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
              WHERE i.company_id = $1
              ORDER BY i.created_at DESC`,
            [auth.companyId]
          );
          return r.rows;
        });
        return res.json({ invoices });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/invoices',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const planSlug = String(req.body?.planSlug || '').trim();
        const billingCycle = (req.body?.billingCycle === 'annual' ? 'annual' : 'monthly') as BillingCycle;
        const invoiceType: 'new' | 'renewal' | 'upgrade_proration' = req.body?.invoiceType === 'renewal' ? 'renewal' : req.body?.invoiceType === 'upgrade_proration' ? 'upgrade_proration' : 'new';
        const idempotencyKey = String(req.header('idempotency-key') || '').trim();
        if (invoiceType === 'upgrade_proration') {
          if (!idempotencyKey) return res.status(400).json({ error: 'idempotency-key header is required for upgrade proration.', code: 'IDEMPOTENCY_KEY_REQUIRED' });
          const result = await db.withSystemDb(tx => createUpgradeProrationInvoice(tx, { companyId: auth.companyId, targetPlanSlug: planSlug, billingCycle, createdBy: auth.userId, idempotencyKey }));
          return res.status(result.idempotentReplay ? 200 : 201).json({ invoice: result.invoice, idempotentReplay: result.idempotentReplay });
        }
        const invoice = await db.withSystemDb(async tx => {
          const sub = await getCompanySubscription(tx, auth.companyId);
          if (!sub) throw new AccountingError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
          const plan = await getPlanBySlug(tx, planSlug || sub.planSlug);
          if (!plan) throw new AccountingError(404, 'Plan not found', 'PLAN_NOT_FOUND');
          const platform = await isPlatformAdmin(tx, auth.userId);
          if (plan.isQuoteOnly && !platform) {
            throw new AccountingError(
              409,
              'This plan requires a custom quotation and cannot be checked out directly.',
              'QUOTE_ONLY_PLAN'
            );
          }
          const targetPrice = billingCycle === 'annual' ? plan.annualPrice : plan.monthlyPrice;
          const targetCents = parseMoneyCents(targetPrice);
          const prorationCredit = '0.00';
          const creditCents = parseMoneyCents(prorationCredit);
          const totalCents = targetCents > creditCents ? targetCents - creditCents : 0n;
          if (!platform && (targetCents <= 0n || totalCents <= 0n)) {
            throw new AccountingError(
              409,
              'Self-service checkout requires a configured non-zero plan price.',
              'PLAN_PRICE_NOT_CONFIGURED'
            );
          }
          return createSubscriptionInvoice(tx, {
            companyId: auth.companyId,
            subscriptionId: sub.id,
            invoiceType,
            planId: plan.id,
            billingCycle,
            subtotal: targetPrice,
            prorationCredit,
            createdBy: auth.userId,
          });
        });
        return res.status(201).json({ invoice });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Manual payment submissions (billing authority required)
  router.get(
    '/subscriptions/payments',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const payments = await db.withCompanyDb(auth.companyId, async tx => {
          const r = await tx.query<any>(
            `SELECT * FROM subscription_payment_submissions WHERE company_id = $1 ORDER BY submitted_at DESC`,
            [auth.companyId]
          );
          return r.rows;
        });
        return res.json({ payments });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Read-only-safe billing payment evidence registration (does NOT open general /api/uploads).
  const ALLOWED_EVIDENCE_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
  const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
  router.post(
    '/subscriptions/payments/evidence',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const originalName = String(req.body?.originalName || '').trim();
        const contentType = String(req.body?.contentType || '').trim().toLowerCase();
        const contentBase64 = String(req.body?.contentBase64 || '').trim();
        if (!originalName || originalName.length > 200) {
          return res.status(400).json({ error: 'Valid originalName is required.', code: 'INVALID_EVIDENCE_NAME' });
        }
        if (!ALLOWED_EVIDENCE_TYPES.has(contentType)) {
          return res.status(400).json({
            error: 'Payment evidence must be a PDF, PNG, JPEG, or WebP file.',
            code: 'INVALID_EVIDENCE_TYPE',
          });
        }
        if (!contentBase64) {
          return res.status(400).json({ error: 'File contentBase64 is required.', code: 'EMPTY_EVIDENCE_FILE' });
        }
        const buf = Buffer.from(contentBase64, 'base64');
        if (buf.length === 0) {
          return res.status(400).json({ error: 'Payment evidence file cannot be empty.', code: 'EMPTY_EVIDENCE_FILE' });
        }
        if (buf.length > MAX_EVIDENCE_BYTES) {
          return res.status(413).json({
            error: 'Payment evidence file exceeds the 10 MB maximum size.',
            code: 'EVIDENCE_FILE_TOO_LARGE',
          });
        }
        const sha256Hex = crypto.createHash('sha256').update(buf).digest('hex');
        const safeName = originalName.replace(/[^a-zA-Z0-9._-]/g, '_');
        const storageKey = `subscription-evidence/${auth.companyId}/${crypto.randomUUID()}-${safeName}`;
        let vault: { storageKind: 'local' | 'supabase' } | null = null;
        try {
        vault = await storeCompanyFile({ config: db.config, companyId: auth.companyId, storageKey, buffer: buf, contentType });
        const stored = await db.withCompanyDb(auth.companyId, async tx => {
          await assertStorageQuota(tx, auth.companyId, buf.length);
          const [owner, platform] = await Promise.all([isSubscriptionOwner(tx, auth.companyId, auth.userId), isPlatformAdmin(tx, auth.userId)]);
          const actorScope = platform ? 'platform_admin' : owner ? 'owner' : 'billing_admin';
          const r = await tx.query<any>(
            `INSERT INTO stored_files (
               company_id, storage_kind, original_name, content_type, size_bytes, sha256_hex, storage_key, created_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id, company_id, original_name, content_type, size_bytes, sha256_hex, created_at`,
            [auth.companyId, vault!.storageKind, safeName, contentType, buf.length, sha256Hex, storageKey, auth.userId]
          );
          await writeSubscriptionAuditEvent(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            actorScope,
            eventType: 'PAYMENT_EVIDENCE_UPLOADED',
            entityType: 'stored_files',
            entityId: Number(r.rows[0].id),
            newState: { originalName: safeName, contentType, sizeBytes: buf.length, sha256Hex },
          });
          return r.rows[0];
        });
        return res.status(201).json({ evidence: stored });
        } catch (err) {
          if (vault) await deleteCompanyFile({ config: db.config, attachmentsDir: db.config.attachmentsDir, companyId: auth.companyId, storageKey, storageKind: vault.storageKind }).catch(() => undefined);
          throw err;
        }
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/payments',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const invoiceId = Number(req.body?.invoiceId);
        if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
          return res.status(400).json({ error: 'Valid invoiceId is required' });
        }
        const rawEvidenceId = req.body?.evidenceStoredFileId;
        const hasEvidence =
          rawEvidenceId !== undefined && rawEvidenceId !== null && String(rawEvidenceId).trim() !== '';
        const evidenceStoredFileId = hasEvidence ? Number(rawEvidenceId) : null;
        if (hasEvidence && (!Number.isInteger(evidenceStoredFileId) || (evidenceStoredFileId as number) <= 0)) {
          return res.status(400).json({ error: 'Invalid evidence file identifier.', code: 'INVALID_EVIDENCE_FILE' });
        }
        const hasIdempotencyHeader = req.headers['idempotency-key'] !== undefined;
        const rawIdempotencyHeader = Array.isArray(req.headers['idempotency-key'])
          ? req.headers['idempotency-key'][0]
          : req.headers['idempotency-key'];
        if (hasIdempotencyHeader && (!rawIdempotencyHeader || !String(rawIdempotencyHeader).trim())) {
          return res.status(400).json({
            error: 'Invalid idempotency-key header (must not be blank).',
            code: 'INVALID_IDEMPOTENCY_KEY',
          });
        }
        const idempotencyKey = hasIdempotencyHeader
          ? String(rawIdempotencyHeader).trim()
          : req.body?.idempotencyKey !== undefined && req.body?.idempotencyKey !== null
            ? String(req.body.idempotencyKey)
            : null;

        const payment = await db.withSystemDb(async tx => {
          const owner = await isSubscriptionOwner(tx, auth.companyId, auth.userId);
          const platform = await isPlatformAdmin(tx, auth.userId);
          return submitManualPayment(tx, {
            companyId: auth.companyId,
            invoiceId,
            paymentMethod: String(req.body?.paymentMethod || 'bank_transfer'),
            paymentReference: String(req.body?.paymentReference || ''),
            amountPaid: req.body?.amountPaid,
            paidOn: req.body?.paidOn !== undefined && req.body?.paidOn !== null ? String(req.body.paidOn) : null,
            evidenceStoredFileId,
            notes: req.body?.notes !== undefined && req.body?.notes !== null ? String(req.body.notes) : null,
            idempotencyKey,
            actor: {
              userId: auth.userId,
              username: auth.username,
              scope: platform ? 'platform_admin' : owner ? 'owner' : 'billing_admin',
            },
          });
        });
        const statusCode = payment?.idempotentReplay ? 200 : 201;
        return res.status(statusCode).json({ payment });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // Delegated Billing Administrators (Owner / Platform Admin only for write/delete; billing authority for read)
  router.get(
    '/subscriptions/billing-admins',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const billingAdmins = await db.withCompanyDb(auth.companyId, async tx => {
          const r = await tx.query<any>(
            `SELECT cba.*, u.username, u.display_name, u.email
               FROM company_billing_admins cba
               JOIN users u ON u.id = cba.user_id
              WHERE cba.company_id = $1 AND cba.is_active = TRUE
              ORDER BY cba.granted_at ASC`,
            [auth.companyId]
          );
          return r.rows;
        });
        return res.json({ billingAdmins });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.post(
    '/subscriptions/billing-admins',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority({ ownerOnly: true }),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const targetUserId = Number(req.body?.userId);
        if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
          return res.status(400).json({ error: 'Valid userId is required' });
        }
        const record = await db.withSystemDb(async tx => {
          const platform = await isPlatformAdmin(tx, auth.userId);
          return setBillingAdmin(tx, {
            companyId: auth.companyId,
            targetUserId,
            active: true,
            actor: { userId: auth.userId, username: auth.username, scope: platform ? 'platform_admin' : 'owner' },
          });
        });
        return res.status(201).json({ billingAdmin: record });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.delete(
    '/subscriptions/billing-admins/:userId',
    requireAuth,
    csrfProtection,
    rejectCrossCompanyParams,
    requireBillingAuthority({ ownerOnly: true }),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const targetUserId = parsePositiveIntParam(req.params.userId, 'userId');
        const record = await db.withSystemDb(async tx => {
          const platform = await isPlatformAdmin(tx, auth.userId);
          return setBillingAdmin(tx, {
            companyId: auth.companyId,
            targetUserId,
            active: false,
            actor: { userId: auth.userId, username: auth.username, scope: platform ? 'platform_admin' : 'owner' },
          });
        });
        return res.json({ billingAdmin: record });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  router.get(
    '/subscriptions/audit',
    requireAuth,
    rejectCrossCompanyParams,
    requireBillingAuthority(),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const limit = Math.min(200, Math.max(1, Number(req.query?.limit || 50)));
        const events = await db.withCompanyDb(auth.companyId, async tx => {
          const r = await tx.query<any>(
            `SELECT * FROM subscription_audit_events WHERE company_id = $1 ORDER BY id DESC LIMIT $2`,
            [auth.companyId, limit]
          );
          return r.rows;
        });
        return res.json({ events });
      } catch (err) {
        return handleErr(res, err);
      }
    }
  );

  // ─── Platform Super Administrator Routes (/api/platform/*) ─────────────────
  router.use('/platform', requireAuth, csrfProtection, requirePlatformAdmin);

  router.get('/platform/companies', async (_req: Request, res: Response) => {
    try {
      const companies = await db.withSystemDb(async tx => {
        const r = await tx.query<any>(
          `SELECT c.id, c.slug, c.name, c.account_classification, c.classification_reason,
                  c.is_active, c.created_at,
                  s.id AS subscription_id, s.status AS subscription_status,
                  s.billing_cycle, s.trial_ends_at, s.current_period_end, s.grace_ends_at,
                  sp.slug AS plan_slug, sp.display_name AS plan_display_name
             FROM companies c
             LEFT JOIN subscriptions s ON s.company_id = c.id
             LEFT JOIN subscription_plans sp ON sp.id = s.plan_id
            ORDER BY c.id ASC`
        );
        return r.rows;
      });
      return res.json({ companies });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.patch('/platform/companies/:companyId/classification', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const companyId = parsePositiveIntParam(req.params.companyId, 'companyId');
      const classification = String(req.body?.classification || '').trim() as 'test_demo' | 'production';
      const reason = String(req.body?.reason || '').trim();
      const result = await db.withSystemDb(tx =>
        setCompanyClassification(tx, { userId: auth.userId, username: auth.username }, companyId, classification, reason)
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/payments', async (req: Request, res: Response) => {
    try {
      const statusFilter = req.query?.status ? String(req.query.status).trim() : null;
      const payments = await db.withSystemDb(async tx => {
        const r = await tx.query<any>(
          `SELECT p.*, c.name AS company_name, i.invoice_number, i.total_amount AS invoice_total,
                  sp.slug AS plan_slug
             FROM subscription_payment_submissions p
             JOIN companies c ON c.id = p.company_id
             JOIN subscription_invoices i ON i.company_id = p.company_id AND i.id = p.invoice_id
             LEFT JOIN subscription_plans sp ON sp.id = i.plan_id
            ${statusFilter ? 'WHERE p.status = $1' : ''}
            ORDER BY p.submitted_at DESC
            LIMIT 200`,
          statusFilter ? [statusFilter] : []
        );
        return r.rows;
      });
      return res.json({ payments });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/payments/:submissionId/evidence', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const submissionId = parsePositiveIntParam(req.params.submissionId, 'submissionId');
      const evidence = await db.withSystemDb(async tx => {
        const r = await tx.query<any>(
          `SELECT p.id AS submission_id, p.company_id, p.evidence_stored_file_id,
                  f.original_name, f.content_type, f.size_bytes, f.sha256_hex, f.storage_key, f.storage_kind, f.created_at
             FROM subscription_payment_submissions p
             LEFT JOIN stored_files f ON f.company_id = p.company_id AND f.id = p.evidence_stored_file_id
            WHERE p.id = $1
            LIMIT 1`,
          [submissionId]
        );
        if (r.rows.length === 0) {
          throw new AccountingError(404, 'Payment submission not found', 'SUBMISSION_NOT_FOUND');
        }
        const row = r.rows[0];
        if (!row.evidence_stored_file_id || !row.storage_key) {
          throw new AccountingError(404, 'No payment evidence file attached to this submission', 'EVIDENCE_NOT_FOUND');
        }
        await writeSubscriptionAuditEvent(tx, {
          companyId: Number(row.company_id),
          actorUserId: auth.userId,
          actorUsername: auth.username,
          actorScope: 'platform_admin',
          eventType: 'PAYMENT_EVIDENCE_VIEWED',
          entityType: 'stored_files',
          entityId: Number(row.evidence_stored_file_id),
          newState: { submissionId, originalName: row.original_name },
        });
        return {
          submissionId: Number(row.submission_id),
          companyId: Number(row.company_id),
          fileId: Number(row.evidence_stored_file_id),
          originalName: row.original_name,
          contentType: row.content_type,
          sizeBytes: Number(row.size_bytes),
          sha256Hex: row.sha256_hex,
          storageKey: row.storage_key,
          storageKind: row.storage_kind,
          createdAt: row.created_at,
        };
      });
      const bytes = await loadCompanyFileBuffer({ config: db.config, companyId: evidence.companyId, storageKey: evidence.storageKey, storageKind: evidence.storageKind });
      if (!bytes || crypto.createHash('sha256').update(bytes).digest('hex') !== evidence.sha256Hex) {
        return res.status(409).json({ error: 'Payment evidence integrity check failed.', code: 'EVIDENCE_INTEGRITY_FAILURE' });
      }
      res.setHeader('Content-Type', evidence.contentType);
      res.setHeader('Content-Length', String(bytes.length));
      res.setHeader('Content-Disposition', `attachment; filename="${String(evidence.originalName).replace(/[\\\"]/g, '_')}"`);
      return res.send(bytes);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/payments/:submissionId/verify', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const submissionId = parsePositiveIntParam(req.params.submissionId, 'submissionId');
      const decision = String(req.body?.decision || '').trim();
      if (decision !== 'approve' && decision !== 'reject') {
        return res.status(400).json({ error: "decision must be 'approve' or 'reject'" });
      }
      const result = await db.withSystemDb(tx =>
        verifyManualPayment(tx, {
          submissionId,
          decision,
          rejectionReason: req.body?.rejectionReason ? String(req.body.rejectionReason) : null,
          actor: { userId: auth.userId, username: auth.username },
        })
      );
      return res.json(result);
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.patch('/platform/plans/:planId', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const planId = parsePositiveIntParam(req.params.planId, 'planId');
      const updated = await db.withSystemDb(async tx => {
        const prev = await getPlanById(tx, planId);
        if (!prev) throw new AccountingError(404, 'Plan not found', 'PLAN_NOT_FOUND');

        const rawMonthly = req.body?.monthlyPrice !== undefined ? req.body.monthlyPrice : prev.monthlyPrice;
        const rawAnnual = req.body?.annualPrice !== undefined ? req.body.annualPrice : prev.annualPrice;
        const monthlyCents = parseMoneyCents(rawMonthly);
        const annualCents = parseMoneyCents(rawAnnual);
        if (monthlyCents < 0n || annualCents < 0n) {
          throw new AccountingError(400, 'Plan prices cannot be negative', 'INVALID_PLAN_PRICE');
        }
        // Approved annual pricing rule: annual_price = 10 x monthly_price unless explicitly overridden & audited.
        const annualPriceOverride = req.body?.annualPriceOverride === true;
        const overrideReason = String(req.body?.overrideReason || '').trim();
        if (monthlyCents > 0n && annualCents !== monthlyCents * 10n) {
          if (!annualPriceOverride || !overrideReason) {
            throw new AccountingError(
              400,
              `Annual price must equal 10x monthly price (${formatMoneyCents(monthlyCents * 10n)}) unless annualPriceOverride=true with an overrideReason is supplied.`,
              'ANNUAL_PRICING_RULE_VIOLATION'
            );
          }
        }
        const monthlyPrice = formatMoneyCents(monthlyCents);
        const annualPrice = formatMoneyCents(annualCents);
        const allowances =
          req.body?.allowances && typeof req.body.allowances === 'object' ? req.body.allowances : prev.allowances;
        const features =
          req.body?.features && typeof req.body.features === 'object' ? req.body.features : prev.features;
        const maxUsers =
          allowances.maxUsers !== undefined && allowances.maxUsers !== null
            ? Number(allowances.maxUsers)
            : prev.maxUsers;

        const r = await tx.query<any>(
          `UPDATE subscription_plans
              SET monthly_price = $2::NUMERIC(14,2),
                  annual_price = $3::NUMERIC(14,2),
                  price = $2::NUMERIC(12,2),
                  max_users = $4,
                  allowances = $5::jsonb,
                  features = $6::jsonb
            WHERE id = $1
            RETURNING *`,
          [planId, monthlyPrice, annualPrice, maxUsers, JSON.stringify(allowances), JSON.stringify(features)]
        );
        await writeSubscriptionAuditEvent(tx, {
          companyId: null,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          actorScope: 'platform_admin',
          eventType: 'PLAN_UPDATED',
          entityType: 'subscription_plans',
          entityId: planId,
          previousState: { planId, planSlug: prev.slug, monthlyPrice: prev.monthlyPrice, annualPrice: prev.annualPrice, allowances: prev.allowances },
          newState: { planId, planSlug: prev.slug, monthlyPrice, annualPrice, allowances, annualPriceOverride },
          reason: annualPriceOverride ? overrideReason : null,
        });
        return r.rows[0];
      });
      return res.json({ plan: updated });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/admins', async (_req: Request, res: Response) => {
    try {
      const admins = await db.withSystemDb(async tx => {
        const r = await tx.query<any>(
          `SELECT pa.*, u.username, u.display_name
             FROM platform_admins pa
             JOIN users u ON u.id = pa.user_id
            ORDER BY pa.granted_at ASC`
        );
        return r.rows;
      });
      return res.json({ admins });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.post('/platform/admins', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const targetUserId = Number(req.body?.userId);
      if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
        return res.status(400).json({ error: 'Valid userId is required' });
      }
      const admin = await db.withSystemDb(tx =>
        grantPlatformAdmin(tx, { userId: auth.userId, username: auth.username }, targetUserId, req.body?.notes)
      );
      return res.status(201).json({ admin });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.delete('/platform/admins/:userId', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const targetUserId = parsePositiveIntParam(req.params.userId, 'userId');
      const reason = String(req.body?.reason || req.query?.reason || '').trim();
      const admin = await db.withSystemDb(tx =>
        revokePlatformAdmin(tx, { userId: auth.userId, username: auth.username }, targetUserId, reason)
      );
      return res.json({ admin });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  router.get('/platform/audit', async (req: Request, res: Response) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query?.limit || 100)));
      const events = await db.withSystemDb(async tx => {
        const r = await tx.query<any>(
          `SELECT * FROM subscription_audit_events ORDER BY id DESC LIMIT $1`,
          [limit]
        );
        return r.rows;
      });
      return res.json({ events });
    } catch (err) {
      return handleErr(res, err);
    }
  });

  return router;
}
