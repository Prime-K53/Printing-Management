import { Router, Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { Transaction } from '@electric-sql/pglite';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { writeAuditLog } from '../audit.ts';
import { assertCanAddWarehouse, createEntitlementMiddleware } from '../services/entitlements.ts';
import { AccountingError, ActorContext } from '../services/accountingEngine.ts';
import {
  listDomainTables,
  MasterSettingsPayload,
  readMasterSettingsBundle,
  updateSettingsSection,
} from '../services/settingsService.ts';
import { MasterSettingsSectionKey } from '../../shared/settingsSchema.ts';
import { parsePositiveIntParam } from '../lib/params.ts';
import { formatDecimal4, parseDecimal4 } from '../lib/decimal.ts';
import {
  computeRulePrice4,
  inferRuleClass,
  listCustomerSegments,
  listPriceLists,
  upsertCustomerSegment,
  upsertPriceList,
  VALID_PRICE_MODES,
} from '../services/pricingEngineService.ts';
import { detectPricingRuleConflicts, recordPricingAudit } from '../services/advancedPricingService.ts';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const pgCode = (err as any)?.code;
  const msg = (err as any)?.message || 'Settings operation failed';
  if (pgCode === '23505') return res.status(409).json({ error: 'A record with this code already exists', code: 'DUPLICATE_RECORD' });
  if (pgCode === '23503') return res.status(409).json({ error: 'Referenced record does not exist or is in use', code: 'FK_CONSTRAINT' });
  if (pgCode === '23514') return res.status(400).json({ error: msg, code: 'CHECK_CONSTRAINT' });
  console.error('[Settings Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

function readAppVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const pkg = JSON.parse(raw);
    return String(pkg?.version || '1.0.0');
  } catch {
    return '1.0.0';
  }
}

export function createSettingsRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  router.use('/settings', requireAuth, csrfProtection, rejectCrossCompanyParams);
  router.use('/settings/customer-segments', requireEntitlement('sales.crm'));
  router.use('/settings/price-lists', requireEntitlement('sales.catalogue'));
  router.use('/settings/pricing-rules', requireEntitlement('pricing.advanced'));

  // GET /api/settings — authoritative company-scoped settings payload
  router.get('/settings', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const payload = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
        const [{ companyRow, settings }, tables] = await Promise.all([
          readMasterSettingsBundle(tx, auth.companyId),
          listDomainTables(tx, auth.companyId),
        ]);

        const out: MasterSettingsPayload = {
          companyId: auth.companyId,
          slug: companyRow.slug,
          role: auth.role,
          settings,
          tables,
          environmentStatus: {
            geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
            twilioConfigured: Boolean(db.config.twilioAccountSid && db.config.twilioAuthToken),
            smtpConfigured: Boolean(process.env.SMTP_HOST || settings.integrations.smtpHost),
            simplefinConfigured: Boolean(process.env.SIMPLEFIN_ACCESS_URL),
            rlsActive: true,
            appVersion: readAppVersion(),
          },
        };
        return out;
      });
      return res.json(payload);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // PUT /api/settings/sections/:section — validated section update
  router.put(
    '/settings/sections/:section',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const section = req.params.section as MasterSettingsSectionKey;
        const body = req.body ?? {};
        const settings = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          updateSettingsSection(tx, auth.companyId, toActor(req), section, body)
        );
        return res.json({ companyId: auth.companyId, section, settings });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Payment Accounts (02.7 Payment Details) ────────────────────────────
  router.post(
    '/settings/payment-accounts',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const b = req.body ?? {};
        const accountKind = ['bank', 'mobile_money', 'cash_desk', 'card_merchant'].includes(b.accountKind)
          ? b.accountKind
          : 'bank';
        const providerName = String(b.providerName || '').trim();
        const accountName = String(b.accountName || '').trim();
        const accountNumber = String(b.accountNumber || '').trim();
        if (!providerName || !accountName || !accountNumber) {
          return res.status(400).json({ error: 'providerName, accountName, and accountNumber are required' });
        }
        const row = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          if (b.isDefault) {
            await tx.query(`UPDATE payment_accounts_config SET is_default = FALSE WHERE company_id = $1`, [auth.companyId]);
          }
          const r = await tx.query<any>(
            `INSERT INTO payment_accounts_config (
               company_id, account_kind, provider_name, account_name, account_number,
               branch_or_code, currency_code, reference_prefix, payment_instructions,
               gl_account_id, show_on_invoices, is_default, is_active
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
             RETURNING *`,
            [
              auth.companyId,
              accountKind,
              providerName,
              accountName,
              accountNumber,
              b.branchOrCode ? String(b.branchOrCode).trim() : null,
              String(b.currencyCode || 'MWK').trim().toUpperCase().slice(0, 3) || 'MWK',
              b.referencePrefix ? String(b.referencePrefix).trim() : null,
              b.paymentInstructions ? String(b.paymentInstructions).trim() : null,
              b.glAccountId ? Number(b.glAccountId) : null,
              b.showOnInvoices !== false,
              Boolean(b.isDefault),
              b.isActive !== false,
            ]
          );
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'PAYMENT_ACCOUNT_CONFIG_CREATED',
            tableName: 'payment_accounts_config',
            recordId: Number(r.rows[0].id),
            newValues: r.rows[0],
          });
          return r.rows[0];
        });
        return res.status(201).json({ paymentAccount: row });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.patch(
    '/settings/payment-accounts/:id',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = parsePositiveIntParam(req.params.id, 'payment account id');
        const b = req.body ?? {};
        const row = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const existingRes = await tx.query<any>(
            `SELECT * FROM payment_accounts_config WHERE company_id = $1 AND id = $2`,
            [auth.companyId, id]
          );
          if (existingRes.rows.length === 0) throw new AccountingError(404, 'Payment account config not found');
          const existing = existingRes.rows[0];

          const nextIsActive = b.isActive !== undefined ? Boolean(b.isActive) : Boolean(existing.is_active);
          const nextIsDefault = b.isDefault !== undefined ? Boolean(b.isDefault) : Boolean(existing.is_default);
          if (nextIsDefault && !nextIsActive) {
            throw new AccountingError(400, 'Cannot deactivate or set an inactive payment account as default');
          }

          if (b.isDefault === true) {
            await tx.query(`UPDATE payment_accounts_config SET is_default = FALSE WHERE company_id = $1`, [auth.companyId]);
          }
          const validKind =
            b.accountKind !== undefined &&
            ['bank', 'mobile_money', 'cash_desk', 'card_merchant'].includes(b.accountKind)
              ? b.accountKind
              : null;
          const r = await tx.query<any>(
            `UPDATE payment_accounts_config
                SET account_kind = COALESCE($3, account_kind),
                    provider_name = COALESCE($4, provider_name),
                    account_name = COALESCE($5, account_name),
                    account_number = COALESCE($6, account_number),
                    branch_or_code = COALESCE($7, branch_or_code),
                    currency_code = COALESCE($8, currency_code),
                    reference_prefix = COALESCE($9, reference_prefix),
                    payment_instructions = COALESCE($10, payment_instructions),
                    gl_account_id = COALESCE($11, gl_account_id),
                    show_on_invoices = COALESCE($12, show_on_invoices),
                    is_default = COALESCE($13, is_default),
                    is_active = COALESCE($14, is_active)
              WHERE company_id = $1 AND id = $2
              RETURNING *`,
            [
              auth.companyId,
              id,
              validKind,
              b.providerName !== undefined ? String(b.providerName).trim() || null : null,
              b.accountName !== undefined ? String(b.accountName).trim() || null : null,
              b.accountNumber !== undefined ? String(b.accountNumber).trim() || null : null,
              b.branchOrCode !== undefined ? b.branchOrCode : null,
              b.currencyCode ? String(b.currencyCode).toUpperCase().slice(0, 3) : null,
              b.referencePrefix !== undefined ? b.referencePrefix : null,
              b.paymentInstructions !== undefined ? b.paymentInstructions : null,
              b.glAccountId !== undefined ? (b.glAccountId ? Number(b.glAccountId) : null) : null,
              b.showOnInvoices !== undefined ? Boolean(b.showOnInvoices) : null,
              b.isDefault !== undefined ? Boolean(b.isDefault) : null,
              b.isActive !== undefined ? Boolean(b.isActive) : null,
            ]
          );
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'PAYMENT_ACCOUNT_CONFIG_UPDATED',
            tableName: 'payment_accounts_config',
            recordId: id,
            oldValues: existing,
            newValues: r.rows[0],
          });
          return r.rows[0];
        });
        return res.json({ paymentAccount: row });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.delete(
    '/settings/payment-accounts/:id',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = parsePositiveIntParam(req.params.id, 'payment account id');
        await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const r = await tx.query<any>(
            `DELETE FROM payment_accounts_config WHERE company_id = $1 AND id = $2 RETURNING *`,
            [auth.companyId, id]
          );
          if (r.rows.length === 0) throw new AccountingError(404, 'Payment account config not found');
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'PAYMENT_ACCOUNT_CONFIG_DELETED',
            tableName: 'payment_accounts_config',
            recordId: id,
            oldValues: r.rows[0],
          });
        });
        return res.json({ deleted: true });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Warehouses & Locations (04.13) ─────────────────────────────────────
  router.post(
    '/settings/warehouses',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const b = req.body ?? {};
        const code = String(b.code || '').trim().toUpperCase();
        const name = String(b.name || '').trim();
        if (!code || !name) return res.status(400).json({ error: 'code and name are required' });
        const locationType = ['warehouse', 'press_floor', 'retail_counter', 'dispatch_bay', 'store_room'].includes(b.locationType)
          ? b.locationType
          : 'warehouse';
        const row = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          if (b.isActive !== false) {
            await assertCanAddWarehouse(tx, auth.companyId);
          }
          if (b.isDefault) {
            await tx.query(`UPDATE warehouses SET is_default = FALSE WHERE company_id = $1`, [auth.companyId]);
          }
          const r = await tx.query<any>(
            `INSERT INTO warehouses (company_id, code, name, site_code, location_type, address, manager_name, allow_negative_stock, is_default, is_active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
             RETURNING *`,
            [
              auth.companyId,
              code,
              name,
              b.siteCode ? String(b.siteCode).trim() : 'HQ',
              locationType,
              b.address ? String(b.address).trim() : null,
              b.managerName ? String(b.managerName).trim() : null,
              Boolean(b.allowNegativeStock),
              Boolean(b.isDefault),
              b.isActive !== false,
            ]
          );
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'WAREHOUSE_CREATED',
            tableName: 'warehouses',
            recordId: Number(r.rows[0].id),
            newValues: r.rows[0],
          });
          return r.rows[0];
        });
        return res.status(201).json({ warehouse: row });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.patch(
    '/settings/warehouses/:id',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = parsePositiveIntParam(req.params.id, 'warehouse id');
        const b = req.body ?? {};
        const row = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const existingRes = await tx.query<any>(
            `SELECT * FROM warehouses WHERE company_id = $1 AND id = $2`,
            [auth.companyId, id]
          );
          if (existingRes.rows.length === 0) throw new AccountingError(404, 'Warehouse not found');
          const existing = existingRes.rows[0];
          const nextIsActive = b.isActive !== undefined ? Boolean(b.isActive) : Boolean(existing.is_active);
          const nextIsDefault = b.isDefault !== undefined ? Boolean(b.isDefault) : Boolean(existing.is_default);
          if (nextIsDefault && !nextIsActive) {
            throw new AccountingError(400, 'Cannot deactivate or set an inactive warehouse as default');
          }
          if (b.isDefault === true) {
            await tx.query(`UPDATE warehouses SET is_default = FALSE WHERE company_id = $1`, [auth.companyId]);
          }
          const validType =
            b.locationType !== undefined &&
            ['warehouse', 'press_floor', 'retail_counter', 'dispatch_bay', 'store_room'].includes(b.locationType)
              ? b.locationType
              : null;
          const r = await tx.query<any>(
            `UPDATE warehouses
                SET name = COALESCE($3, name),
                    site_code = COALESCE($4, site_code),
                    location_type = COALESCE($5, location_type),
                    address = COALESCE($6, address),
                    manager_name = COALESCE($7, manager_name),
                    allow_negative_stock = COALESCE($8, allow_negative_stock),
                    is_default = COALESCE($9, is_default),
                    is_active = COALESCE($10, is_active)
              WHERE company_id = $1 AND id = $2
              RETURNING *`,
            [
              auth.companyId,
              id,
              b.name !== undefined ? String(b.name).trim() || null : null,
              b.siteCode !== undefined ? String(b.siteCode).trim() || null : null,
              validType,
              b.address !== undefined ? b.address : null,
              b.managerName !== undefined ? b.managerName : null,
              b.allowNegativeStock !== undefined ? Boolean(b.allowNegativeStock) : null,
              b.isDefault !== undefined ? Boolean(b.isDefault) : null,
              b.isActive !== undefined ? Boolean(b.isActive) : null,
            ]
          );
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'WAREHOUSE_UPDATED',
            tableName: 'warehouses',
            recordId: id,
            oldValues: existing,
            newValues: r.rows[0],
          });
          return r.rows[0];
        });
        return res.json({ warehouse: row });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Units of Measure (04.12) ───────────────────────────────────────────
  router.post(
    '/settings/uoms',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const b = req.body ?? {};
        const code = String(b.code || '').trim().toUpperCase();
        const name = String(b.name || '').trim();
        if (!code || !name) return res.status(400).json({ error: 'code and name are required' });
        const category = ['quantity', 'sheet', 'weight', 'length', 'area', 'volume', 'time'].includes(b.category)
          ? b.category
          : 'quantity';
        const factor = Math.max(0.000001, Number(b.conversionFactor) || 1);
        const row = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const r = await tx.query<any>(
            `INSERT INTO units_of_measure (company_id, code, name, category, base_unit_code, conversion_factor, is_default, is_active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             RETURNING *`,
            [
              auth.companyId,
              code,
              name,
              category,
              b.baseUnitCode ? String(b.baseUnitCode).trim().toUpperCase() : code,
              factor,
              Boolean(b.isDefault),
              b.isActive !== false,
            ]
          );
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'UOM_CREATED',
            tableName: 'units_of_measure',
            recordId: Number(r.rows[0].id),
            newValues: r.rows[0],
          });
          return r.rows[0];
        });
        return res.status(201).json({ uom: row });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.patch(
    '/settings/uoms/:id',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = parsePositiveIntParam(req.params.id, 'UOM id');
        const b = req.body ?? {};
        const row = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const existingRes = await tx.query<any>(
            `SELECT * FROM units_of_measure WHERE company_id = $1 AND id = $2`,
            [auth.companyId, id]
          );
          if (existingRes.rows.length === 0) throw new AccountingError(404, 'Unit of measure not found');
          const existing = existingRes.rows[0];
          const nextIsActive = b.isActive !== undefined ? Boolean(b.isActive) : Boolean(existing.is_active);
          if (existing.is_default && !nextIsActive) {
            throw new AccountingError(400, 'Cannot deactivate the default unit of measure');
          }
          const validCat =
            b.category !== undefined &&
            ['quantity', 'sheet', 'weight', 'length', 'area', 'volume', 'time'].includes(b.category)
              ? b.category
              : null;
          const r = await tx.query<any>(
            `UPDATE units_of_measure
                SET name = COALESCE($3, name),
                    category = COALESCE($4, category),
                    base_unit_code = COALESCE($5, base_unit_code),
                    conversion_factor = COALESCE($6, conversion_factor),
                    is_active = COALESCE($7, is_active)
              WHERE company_id = $1 AND id = $2
              RETURNING *`,
            [
              auth.companyId,
              id,
              b.name !== undefined ? String(b.name).trim() || null : null,
              validCat,
              b.baseUnitCode !== undefined ? String(b.baseUnitCode).trim().toUpperCase() || null : null,
              b.conversionFactor !== undefined ? Math.max(0.000001, Number(b.conversionFactor) || 1) : null,
              b.isActive !== undefined ? Boolean(b.isActive) : null,
            ]
          );
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'UOM_UPDATED',
            tableName: 'units_of_measure',
            recordId: id,
            oldValues: existing,
            newValues: r.rows[0],
          });
          return r.rows[0];
        });
        return res.json({ uom: row });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.delete(
    '/settings/uoms/:id',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = parsePositiveIntParam(req.params.id, 'UOM id');
        await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const existingRes = await tx.query<any>(
            `SELECT * FROM units_of_measure WHERE company_id = $1 AND id = $2`,
            [auth.companyId, id]
          );
          if (existingRes.rows.length === 0) throw new AccountingError(404, 'Unit of measure not found');
          const existing = existingRes.rows[0];
          if (existing.is_default) {
            throw new AccountingError(409, 'Default unit of measure cannot be removed. Deactivate or reassign it first.');
          }
          const refRes = await tx.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt
               FROM inventory_items
              WHERE company_id = $1
                AND (UPPER(purchase_unit) = UPPER($2) OR UPPER(usage_unit) = UPPER($2)
                     OR UPPER(purchase_unit) = UPPER($3) OR UPPER(usage_unit) = UPPER($3))`,
            [auth.companyId, existing.code, existing.name]
          );
          if (Number(refRes.rows[0]?.cnt || 0) > 0) {
            throw new AccountingError(
              409,
              `Unit "${existing.code}" is referenced by existing inventory items. Deactivate it instead of deleting.`
            );
          }
          await tx.query(`DELETE FROM units_of_measure WHERE company_id = $1 AND id = $2`, [auth.companyId, id]);
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'UOM_DELETED',
            tableName: 'units_of_measure',
            recordId: id,
            oldValues: existing,
          });
        });
        return res.json({ deleted: true });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Finishing Options (04.15) ──────────────────────────────────────────
  router.post(
    '/settings/finishing-options',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const b = req.body ?? {};
        const code = String(b.code || '').trim().toUpperCase();
        const name = String(b.name || '').trim();
        if (!code || !name) return res.status(400).json({ error: 'code and name are required' });
        const category = ['binding', 'cutting', 'laminating', 'folding', 'collating', 'stapling', 'packaging', 'other'].includes(b.category)
          ? b.category
          : 'other';
        const pricingBasis = ['per_unit', 'per_page', 'per_sheet', 'flat_job'].includes(b.pricingBasis)
          ? b.pricingBasis
          : 'per_unit';
        const row = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const r = await tx.query<any>(
            `INSERT INTO finishing_options (company_id, code, name, category, pricing_basis, default_price, min_charge, default_waste_pct, requires_qc, description, is_active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
             RETURNING *`,
            [
              auth.companyId,
              code,
              name,
              category,
              pricingBasis,
              Math.max(0, Number(b.defaultPrice) || 0),
              Math.max(0, Number(b.minCharge) || 0),
              Math.min(100, Math.max(0, Number(b.defaultWastePct) || 0)),
              Boolean(b.requiresQc),
              b.description ? String(b.description).trim() : null,
              b.isActive !== false,
            ]
          );
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'FINISHING_OPTION_CREATED',
            tableName: 'finishing_options',
            recordId: Number(r.rows[0].id),
            newValues: r.rows[0],
          });
          return r.rows[0];
        });
        return res.status(201).json({ finishingOption: row });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.patch(
    '/settings/finishing-options/:id',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = parsePositiveIntParam(req.params.id, 'finishing option id');
        const b = req.body ?? {};
        const row = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const existingRes = await tx.query<any>(
            `SELECT * FROM finishing_options WHERE company_id = $1 AND id = $2`,
            [auth.companyId, id]
          );
          if (existingRes.rows.length === 0) throw new AccountingError(404, 'Finishing option not found');
          const validCat =
            b.category !== undefined &&
            ['binding', 'cutting', 'laminating', 'folding', 'collating', 'stapling', 'packaging', 'other'].includes(b.category)
              ? b.category
              : null;
          const validBasis =
            b.pricingBasis !== undefined &&
            ['per_unit', 'per_page', 'per_sheet', 'flat_job'].includes(b.pricingBasis)
              ? b.pricingBasis
              : null;
          const r = await tx.query<any>(
            `UPDATE finishing_options
                SET name = COALESCE($3, name),
                    category = COALESCE($4, category),
                    pricing_basis = COALESCE($5, pricing_basis),
                    default_price = COALESCE($6, default_price),
                    min_charge = COALESCE($7, min_charge),
                    default_waste_pct = COALESCE($8, default_waste_pct),
                    requires_qc = COALESCE($9, requires_qc),
                    description = COALESCE($10, description),
                    is_active = COALESCE($11, is_active)
              WHERE company_id = $1 AND id = $2
              RETURNING *`,
            [
              auth.companyId,
              id,
              b.name !== undefined ? String(b.name).trim() || null : null,
              validCat,
              validBasis,
              b.defaultPrice !== undefined ? Math.max(0, Number(b.defaultPrice) || 0) : null,
              b.minCharge !== undefined ? Math.max(0, Number(b.minCharge) || 0) : null,
              b.defaultWastePct !== undefined ? Math.min(100, Math.max(0, Number(b.defaultWastePct) || 0)) : null,
              b.requiresQc !== undefined ? Boolean(b.requiresQc) : null,
              b.description !== undefined ? b.description : null,
              b.isActive !== undefined ? Boolean(b.isActive) : null,
            ]
          );
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'FINISHING_OPTION_UPDATED',
            tableName: 'finishing_options',
            recordId: id,
            oldValues: existingRes.rows[0],
            newValues: r.rows[0],
          });
          return r.rows[0];
        });
        return res.json({ finishingOption: row });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Profit Markup Rules (05.16) ────────────────────────────────────────
  router.post(
    '/settings/profit-markups',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const b = req.body ?? {};
        const name = String(b.name || '').trim();
        if (!name) return res.status(400).json({ error: 'name is required' });
        const scope = ['global', 'category', 'product', 'service'].includes(b.scope) ? b.scope : 'global';
        const calculationMethod = b.calculationMethod === 'gross_margin' ? 'gross_margin' : 'cost_plus';
        const row = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const r = await tx.query<any>(
            `INSERT INTO profit_markup_rules (company_id, name, scope, item_type, item_id, category_name, calculation_method, markup_percent, min_margin_percent, allow_line_override, priority, is_active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
             RETURNING *`,
            [
              auth.companyId,
              name,
              scope,
              b.itemType ? String(b.itemType) : null,
              b.itemId ? Number(b.itemId) : null,
              b.categoryName ? String(b.categoryName) : null,
              calculationMethod,
              Math.min(1000, Math.max(0, Number(b.markupPercent) || 0)),
              Math.min(100, Math.max(0, Number(b.minMarginPercent) || 0)),
              b.allowLineOverride !== false,
              Math.trunc(Number(b.priority) || 100),
              b.isActive !== false,
            ]
          );
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'PROFIT_MARKUP_RULE_CREATED',
            tableName: 'profit_markup_rules',
            recordId: Number(r.rows[0].id),
            newValues: r.rows[0],
          });
          return r.rows[0];
        });
        return res.status(201).json({ markupRule: row });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.patch(
    '/settings/profit-markups/:id',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = parsePositiveIntParam(req.params.id, 'markup rule id');
        const b = req.body ?? {};
        const row = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const existingRes = await tx.query<any>(
            `SELECT * FROM profit_markup_rules WHERE company_id = $1 AND id = $2`,
            [auth.companyId, id]
          );
          if (existingRes.rows.length === 0) throw new AccountingError(404, 'Profit markup rule not found');
          const validScope =
            b.scope !== undefined && ['global', 'category', 'product', 'service'].includes(b.scope)
              ? b.scope
              : null;
          const validMethod =
            b.calculationMethod !== undefined && ['cost_plus', 'gross_margin'].includes(b.calculationMethod)
              ? b.calculationMethod
              : null;
          const r = await tx.query<any>(
            `UPDATE profit_markup_rules
                SET name = COALESCE($3, name),
                    scope = COALESCE($4, scope),
                    category_name = COALESCE($5, category_name),
                    calculation_method = COALESCE($6, calculation_method),
                    markup_percent = COALESCE($7, markup_percent),
                    min_margin_percent = COALESCE($8, min_margin_percent),
                    allow_line_override = COALESCE($9, allow_line_override),
                    priority = COALESCE($10, priority),
                    is_active = COALESCE($11, is_active)
              WHERE company_id = $1 AND id = $2
              RETURNING *`,
            [
              auth.companyId,
              id,
              b.name !== undefined ? String(b.name).trim() || null : null,
              validScope,
              b.categoryName !== undefined ? b.categoryName : null,
              validMethod,
              b.markupPercent !== undefined ? Math.min(1000, Math.max(0, Number(b.markupPercent) || 0)) : null,
              b.minMarginPercent !== undefined ? Math.min(100, Math.max(0, Number(b.minMarginPercent) || 0)) : null,
              b.allowLineOverride !== undefined ? Boolean(b.allowLineOverride) : null,
              b.priority !== undefined ? Math.trunc(Number(b.priority) || 100) : null,
              b.isActive !== undefined ? Boolean(b.isActive) : null,
            ]
          );
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'PROFIT_MARKUP_RULE_UPDATED',
            tableName: 'profit_markup_rules',
            recordId: id,
            oldValues: existingRes.rows[0],
            newValues: r.rows[0],
          });
          return r.rows[0];
        });
        return res.json({ markupRule: row });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.delete(
    '/settings/profit-markups/:id',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = parsePositiveIntParam(req.params.id, 'markup rule id');
        await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const r = await tx.query<any>(
            `DELETE FROM profit_markup_rules WHERE company_id = $1 AND id = $2 RETURNING *`,
            [auth.companyId, id]
          );
          if (r.rows.length === 0) throw new AccountingError(404, 'Profit markup rule not found');
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'PROFIT_MARKUP_RULE_DELETED',
            tableName: 'profit_markup_rules',
            recordId: id,
            oldValues: r.rows[0],
          });
        });
        return res.json({ deleted: true });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Pricing Rules (05.17) ──────────────────────────────────────────────
  router.post(
    '/settings/pricing-rules',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const b = req.body ?? {};
        const name = String(b.name || '').trim();
        if (!name) return res.status(400).json({ error: 'name is required' });
        const allowedRuleTypes = [
          'contract_specific',
          'customer_specific',
          'customer_promotional',
          'customer_tier',
          'volume_discount',
          'product_pricing',
          'service_pricing',
          'promotional',
        ];
        const ruleType = allowedRuleTypes.includes(b.ruleType) ? b.ruleType : 'customer_tier';
        const priceMode = VALID_PRICE_MODES.has(String(b.priceMode || ''))
          ? String(b.priceMode)
          : 'percent_discount';
        const ruleClass = inferRuleClass(priceMode, ruleType, b.ruleClass);
        const ruleValue = Number(b.ruleValue ?? 0);
        if (
          !Number.isFinite(ruleValue) ||
          ruleValue < 0 ||
          ((priceMode === 'percent_discount' || priceMode === 'percent_decrease') && ruleValue > 100)
        ) {
          return res.status(400).json({ error: 'Invalid ruleValue for selected priceMode' });
        }
        const row = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const { settings } = await readMasterSettingsBundle(tx, auth.companyId);
          const policy = settings.pricingRules;
          if (b.itemId) {
            const iRes = await tx.query<any>(
              `SELECT sales_price::text, COALESCE(avg_cost, unit_cost, 0)::text AS cost
                 FROM inventory_items WHERE company_id = $1 AND id = $2 LIMIT 1`,
              [auth.companyId, Number(b.itemId)]
            );
            if (iRes.rows.length > 0) {
              const base4 = parseDecimal4(iRes.rows[0].sales_price ?? 0);
              const cost4 = parseDecimal4(iRes.rows[0].cost ?? 0);
              const eval4 = computeRulePrice4({ price_mode: priceMode, rule_value: ruleValue }, base4, cost4);
              if (cost4 > 0n && eval4 < cost4 && policy.blockBelowCostSales && !policy.allowBelowCostWithApproval) {
                throw new AccountingError(
                  422,
                  'Rule price is below item cost and blocked by global pricing policy',
                  'BELOW_COST_BLOCKED'
                );
              }
            }
          }
          const minQty = Math.max(0.0001, Number(b.minQty) || 1);
          const maxQty = b.maxQty !== undefined && b.maxQty !== '' && b.maxQty !== null ? Math.max(0, Number(b.maxQty)) : null;
          if (maxQty !== null && maxQty < minQty) {
            throw new AccountingError(400, 'maxQty cannot be less than minQty', 'INVALID_QTY_RANGE');
          }
          const conflicts = await detectPricingRuleConflicts(tx, auth.companyId, {
            ruleType,
            customerId: b.customerId ? Number(b.customerId) : null,
            priceListId: b.priceListId ? Number(b.priceListId) : null,
            customerTier: b.customerTier || null,
            itemId: b.itemId ? Number(b.itemId) : null,
            itemType: b.itemType || null,
            minQty,
            maxQty,
            effectiveFrom: b.effectiveFrom || null,
            effectiveTo: b.effectiveTo || null,
            isPromotional: Boolean(b.isPromotional) || ruleType === 'promotional' || ruleType === 'customer_promotional',
          });
          const blocking = conflicts.find(c => c.severity === 'error');
          if (blocking && !b.allowOverlap) {
            throw new AccountingError(409, blocking.message, 'PRICING_RULE_OVERLAP');
          }

          const r = await tx.query<any>(
            `INSERT INTO pricing_rules (
               company_id, name, rule_type, customer_id, customer_tier, price_list_id,
               item_id, item_type, min_qty, max_qty, price_mode, rule_class, rule_value, min_selling_price,
               priority, is_promotional, description, effective_from, effective_to, is_active, created_by, updated_by
             )
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$21)
             RETURNING *`,
            [
              auth.companyId,
              name,
              ruleType,
              b.customerId ? Number(b.customerId) : null,
              b.customerTier ? String(b.customerTier).trim() : null,
              b.priceListId ? Number(b.priceListId) : null,
              b.itemId ? Number(b.itemId) : null,
              b.itemType ? String(b.itemType).trim() : null,
              minQty,
              maxQty,
              priceMode,
              ruleClass,
              formatDecimal4(parseDecimal4(ruleValue)),
              b.minSellingPrice !== undefined && b.minSellingPrice !== '' && b.minSellingPrice !== null
                ? formatDecimal4(parseDecimal4(Math.max(0, Number(b.minSellingPrice))))
                : null,
              Math.trunc(Number(b.priority) || 100),
              Boolean(b.isPromotional) || ruleType === 'promotional' || ruleType === 'customer_promotional',
              b.description ? String(b.description).trim() : null,
              b.effectiveFrom || null,
              b.effectiveTo || null,
              b.isActive !== false,
              auth.userId,
            ]
          );
          const created = r.rows[0];
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'PRICING_RULE_CREATED',
            tableName: 'pricing_rules',
            recordId: Number(created.id),
            newValues: { name, ruleType, priceMode, ruleClass, ruleValue },
          });
          await recordPricingAudit(tx, auth.companyId, {
            eventType: 'PRICING_RULE_CREATED',
            entityType: 'pricing_rule',
            entityId: Number(created.id),
            ruleId: Number(created.id),
            customerId: b.customerId ? Number(b.customerId) : null,
            itemId: b.itemId ? Number(b.itemId) : null,
            priceListId: b.priceListId ? Number(b.priceListId) : null,
            newPrice: ruleValue,
            initiatedBy: auth.userId,
            initiatedByName: auth.username,
            reason: b.reason || `Created ${ruleType} rule "${name}" via Settings`,
            status: 'approved',
          });
          return created;
        });
        return res.status(201).json({ pricingRule: row });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.patch(
    '/settings/pricing-rules/:id',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = parsePositiveIntParam(req.params.id, 'pricing rule id');
        const b = req.body ?? {};
        const row = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const prevRes = await tx.query<any>(
            `SELECT * FROM pricing_rules WHERE company_id = $1 AND id = $2 LIMIT 1`,
            [auth.companyId, id]
          );
          if (prevRes.rows.length === 0) throw new AccountingError(404, 'Pricing rule not found');
          const prev = prevRes.rows[0];
          const allowedRuleTypes = [
            'contract_specific',
            'customer_specific',
            'customer_promotional',
            'customer_tier',
            'volume_discount',
            'product_pricing',
            'service_pricing',
            'promotional',
          ];
          const ruleType =
            b.ruleType && allowedRuleTypes.includes(b.ruleType) ? b.ruleType : prev.rule_type;
          const priceMode =
            b.priceMode && VALID_PRICE_MODES.has(String(b.priceMode)) ? String(b.priceMode) : String(prev.price_mode);
          const ruleClass = inferRuleClass(priceMode, ruleType, b.ruleClass ?? prev.rule_class);
          const nextValue = b.ruleValue !== undefined ? Number(b.ruleValue) : Number(prev.rule_value);
          if (
            !Number.isFinite(nextValue) ||
            nextValue < 0 ||
            ((priceMode === 'percent_discount' || priceMode === 'percent_decrease') && nextValue > 100)
          ) {
            throw new AccountingError(400, 'Invalid ruleValue for selected priceMode');
          }
          const nextItemId = b.itemId !== undefined ? (b.itemId ? Number(b.itemId) : null) : prev.item_id;
          if (nextItemId) {
            const { settings } = await readMasterSettingsBundle(tx, auth.companyId);
            const policy = settings.pricingRules;
            const iRes = await tx.query<any>(
              `SELECT sales_price::text, COALESCE(avg_cost, unit_cost, 0)::text AS cost
                 FROM inventory_items WHERE company_id = $1 AND id = $2 LIMIT 1`,
              [auth.companyId, Number(nextItemId)]
            );
            if (iRes.rows.length > 0) {
              const base4 = parseDecimal4(iRes.rows[0].sales_price ?? 0);
              const cost4 = parseDecimal4(iRes.rows[0].cost ?? 0);
              const eval4 = computeRulePrice4({ price_mode: priceMode, rule_value: nextValue }, base4, cost4);
              if (cost4 > 0n && eval4 < cost4 && policy.blockBelowCostSales && !policy.allowBelowCostWithApproval) {
                throw new AccountingError(
                  422,
                  'Updated rule price is below item cost and blocked by global pricing policy',
                  'BELOW_COST_BLOCKED'
                );
              }
            }
          }
          const nextMinQty = b.minQty !== undefined ? Math.max(0.0001, Number(b.minQty) || 1) : Number(prev.min_qty);
          const nextMaxQty =
            b.maxQty !== undefined
              ? b.maxQty !== '' && b.maxQty !== null
                ? Math.max(0, Number(b.maxQty))
                : null
              : prev.max_qty;
          if (nextMaxQty !== null && nextMaxQty < nextMinQty) {
            throw new AccountingError(400, 'maxQty cannot be less than minQty', 'INVALID_QTY_RANGE');
          }
          const conflicts = await detectPricingRuleConflicts(tx, auth.companyId, {
            id,
            ruleType,
            customerId: b.customerId !== undefined ? (b.customerId ? Number(b.customerId) : null) : prev.customer_id,
            priceListId: b.priceListId !== undefined ? (b.priceListId ? Number(b.priceListId) : null) : prev.price_list_id,
            customerTier: b.customerTier !== undefined ? (b.customerTier ? String(b.customerTier).trim() : null) : prev.customer_tier,
            itemId: nextItemId,
            itemType: b.itemType !== undefined ? (b.itemType ? String(b.itemType).trim() : null) : prev.item_type,
            minQty: nextMinQty,
            maxQty: nextMaxQty,
            effectiveFrom: b.effectiveFrom !== undefined ? b.effectiveFrom || null : prev.effective_from,
            effectiveTo: b.effectiveTo !== undefined ? b.effectiveTo || null : prev.effective_to,
            isPromotional:
              b.isPromotional !== undefined
                ? Boolean(b.isPromotional) || ruleType === 'promotional' || ruleType === 'customer_promotional'
                : Boolean(prev.is_promotional),
          });
          const blocking = conflicts.find(c => c.severity === 'error');
          if (blocking && !b.allowOverlap) {
            throw new AccountingError(409, blocking.message, 'PRICING_RULE_OVERLAP');
          }

          const r = await tx.query<any>(
            `UPDATE pricing_rules
                SET name = $3,
                    rule_type = $4,
                    customer_id = $5,
                    customer_tier = $6,
                    price_list_id = $7,
                    item_id = $8,
                    item_type = $9,
                    min_qty = $10,
                    max_qty = $11,
                    price_mode = $12,
                    rule_class = $13,
                    rule_value = $14,
                    min_selling_price = $15,
                    priority = $16,
                    is_promotional = $17,
                    description = $18,
                    effective_from = $19,
                    effective_to = $20,
                    is_active = $21,
                    updated_by = $22,
                    updated_at = NOW()
              WHERE company_id = $1 AND id = $2
              RETURNING *`,
            [
              auth.companyId,
              id,
              b.name !== undefined ? String(b.name).trim() || prev.name : prev.name,
              ruleType,
              b.customerId !== undefined ? (b.customerId ? Number(b.customerId) : null) : prev.customer_id,
              b.customerTier !== undefined ? (b.customerTier ? String(b.customerTier).trim() : null) : prev.customer_tier,
              b.priceListId !== undefined ? (b.priceListId ? Number(b.priceListId) : null) : prev.price_list_id,
              nextItemId,
              b.itemType !== undefined ? (b.itemType ? String(b.itemType).trim() : null) : prev.item_type,
              nextMinQty,
              nextMaxQty,
              priceMode,
              ruleClass,
              formatDecimal4(parseDecimal4(nextValue)),
              b.minSellingPrice !== undefined
                ? b.minSellingPrice !== '' && b.minSellingPrice !== null
                  ? formatDecimal4(parseDecimal4(Math.max(0, Number(b.minSellingPrice))))
                  : null
                : prev.min_selling_price,
              b.priority !== undefined ? Math.trunc(Number(b.priority) || 100) : Number(prev.priority),
              b.isPromotional !== undefined
                ? Boolean(b.isPromotional) || ruleType === 'promotional' || ruleType === 'customer_promotional'
                : Boolean(prev.is_promotional),
              b.description !== undefined ? (b.description ? String(b.description).trim() : null) : prev.description,
              b.effectiveFrom !== undefined ? b.effectiveFrom || null : prev.effective_from,
              b.effectiveTo !== undefined ? b.effectiveTo || null : prev.effective_to,
              b.isActive !== undefined ? Boolean(b.isActive) : Boolean(prev.is_active),
              auth.userId,
            ]
          );
          await recordPricingAudit(tx, auth.companyId, {
            eventType: 'PRICING_RULE_UPDATED',
            entityType: 'pricing_rule',
            entityId: id,
            ruleId: id,
            customerId: prev.customer_id != null ? Number(prev.customer_id) : null,
            itemId: nextItemId != null ? Number(nextItemId) : null,
            priceListId: prev.price_list_id != null ? Number(prev.price_list_id) : null,
            previousPrice: Number(prev.rule_value ?? 0),
            newPrice: nextValue,
            initiatedBy: auth.userId,
            initiatedByName: auth.username,
            reason: b.reason || `Updated pricing rule "${prev.name}" via Settings`,
            status: 'approved',
          });
          return r.rows[0];
        });
        return res.json({ pricingRule: row });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.delete(
    '/settings/pricing-rules/:id',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = parsePositiveIntParam(req.params.id, 'pricing rule id');
        await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const prevRes = await tx.query<any>(
            `SELECT id, name, customer_id, item_id, price_list_id, rule_value::text
               FROM pricing_rules WHERE company_id = $1 AND id = $2 LIMIT 1`,
            [auth.companyId, id]
          );
          if (prevRes.rows.length === 0) throw new AccountingError(404, 'Pricing rule not found');
          const prev = prevRes.rows[0];
          // Soft-archive to preserve historical pricing audit integrity
          await tx.query(
            `UPDATE pricing_rules
                SET status = 'archived', is_active = FALSE, updated_by = $3, updated_at = NOW()
              WHERE company_id = $1 AND id = $2`,
            [auth.companyId, id, auth.userId]
          );
          await recordPricingAudit(tx, auth.companyId, {
            eventType: 'PRICING_RULE_ARCHIVED',
            entityType: 'pricing_rule',
            entityId: id,
            ruleId: id,
            customerId: prev.customer_id != null ? Number(prev.customer_id) : null,
            itemId: prev.item_id != null ? Number(prev.item_id) : null,
            priceListId: prev.price_list_id != null ? Number(prev.price_list_id) : null,
            previousPrice: Number(prev.rule_value ?? 0),
            initiatedBy: auth.userId,
            initiatedByName: auth.username,
            reason: req.body?.reason || `Archived pricing rule "${prev.name}" via Settings`,
            status: 'archived',
          });
        });
        return res.json({ deleted: true, archived: true });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── Customer Segments & Price Lists (under Settings 05.17 Pricing Rules) ─
  router.get('/settings/customer-segments', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const customerSegments = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        listCustomerSegments(tx, auth.companyId, { includeInactive: true })
      );
      return res.json({ customerSegments });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post(
    '/settings/customer-segments',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const customerSegment = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          upsertCustomerSegment(tx, auth.companyId, toActor(req), null, req.body ?? {})
        );
        return res.status(201).json({ customerSegment });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.patch(
    '/settings/customer-segments/:id',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = parsePositiveIntParam(req.params.id, 'customer segment id');
        const customerSegment = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          upsertCustomerSegment(tx, auth.companyId, toActor(req), id, req.body ?? {})
        );
        return res.json({ customerSegment });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.get('/settings/price-lists', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const priceLists = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        listPriceLists(tx, auth.companyId, { includeInactive: true })
      );
      return res.json({ priceLists });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post(
    '/settings/price-lists',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const priceList = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          upsertPriceList(tx, auth.companyId, toActor(req), null, req.body ?? {})
        );
        return res.status(201).json({ priceList });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.patch(
    '/settings/price-lists/:id',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = parsePositiveIntParam(req.params.id, 'price list id');
        const priceList = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
          upsertPriceList(tx, auth.companyId, toActor(req), id, req.body ?? {})
        );
        return res.json({ priceList });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  // ─── @deprecated Legacy Transport Cost Rates (superseded by /api/transport-reserve/*) ───
  router.post(
    '/settings/transport-rates',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const b = req.body ?? {};
        const name = String(b.name || '').trim();
        if (!name) return res.status(400).json({ error: 'name is required' });
        const allocationMethod = ['flat_per_job', 'per_km', 'per_kg', 'percent_of_subtotal', 'zone'].includes(b.allocationMethod)
          ? b.allocationMethod
          : 'flat_per_job';
        const row = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const r = await tx.query<any>(
            `INSERT INTO transport_cost_rates (company_id, name, allocation_method, zone_name, rate_amount, min_charge, free_threshold, effective_from, effective_to, is_active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
             RETURNING *`,
            [
              auth.companyId,
              name,
              allocationMethod,
              b.zoneName ? String(b.zoneName).trim() : null,
              Math.max(0, Number(b.rateAmount) || 0),
              Math.max(0, Number(b.minCharge) || 0),
              b.freeThreshold !== undefined && b.freeThreshold !== '' && b.freeThreshold !== null
                ? Math.max(0, Number(b.freeThreshold))
                : null,
              b.effectiveFrom || new Date().toISOString().slice(0, 10),
              b.effectiveTo || null,
              b.isActive !== false,
            ]
          );
          return r.rows[0];
        });
        return res.status(201).json({ transportRate: row });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.delete(
    '/settings/transport-rates/:id',
    requirePermission('companies:settings:write'),
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const id = parsePositiveIntParam(req.params.id, 'transport rate id');
        await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const r = await tx.query(
            `DELETE FROM transport_cost_rates WHERE company_id = $1 AND id = $2 RETURNING id`,
            [auth.companyId, id]
          );
          if (r.rows.length === 0) throw new AccountingError(404, 'Transport rate not found');
        });
        return res.json({ deleted: true });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  return router;
}
