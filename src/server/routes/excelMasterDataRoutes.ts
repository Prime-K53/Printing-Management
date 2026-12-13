import { Router, Request, Response } from 'express';
import type { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { hasPermission, type Permission } from '../permissions.ts';
import { AccountingError, type ActorContext } from '../services/accountingEngine.ts';
import {
  buildTemplateWorkbook,
  decodeBase64Workbook,
  exportMasterDataWorkbook,
  importMasterDataWorkbook,
  isImportableEntity,
  isValidEntity,
  previewMasterDataImport,
  type DuplicateMode,
  type ExcelMasterEntity,
} from '../services/excelMasterDataService.ts';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const ENTITY_PERMS: Record<ExcelMasterEntity, { read: Permission; write: Permission | null }> = {
  customers: { read: 'customers:read', write: 'customers:write' },
  vendors: { read: 'vendors:read', write: 'vendors:write' },
  inventory: { read: 'inventory:read', write: 'inventory:write' },
  accounts: { read: 'accounts:read', write: 'accounts:write' },
  journals: { read: 'journals:read', write: 'journals:write' },
  exams: { read: 'exams:view', write: 'exams:create' },
  invoices: { read: 'invoices:read', write: null },
  bills: { read: 'bills:read', write: null },
};

const VALID_ENTITIES_MSG =
  'Invalid Excel entity. Use customers, vendors, inventory, accounts, journals, exams, invoices, or bills.';

function toActor(req: Request): ActorContext {
  const auth = req.auth!;
  return { userId: auth.userId, username: auth.username, role: auth.role };
}

function parseDuplicateMode(raw: unknown): DuplicateMode {
  return raw === 'update' ? 'update' : 'skip';
}

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  console.error('[Excel Master Data Error]', err);
  return res.status(500).json({ error: 'Excel processing failed' });
}

export function createExcelMasterDataRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(db);

  router.get('/excel/:entity/export', requireAuth, async (req: Request, res: Response) => {
    try {
      const entity = req.params.entity;
      if (!isValidEntity(entity)) {
        return res.status(400).json({ error: VALID_ENTITIES_MSG });
      }
      if (!hasPermission(req.auth!.role, ENTITY_PERMS[entity].read)) {
        return res.status(403).json({ error: 'Insufficient permissions to export this list.' });
      }
      const companyId = req.auth!.companyId;
      const buf = await db.withCompanyDb(companyId, tx =>
        exportMasterDataWorkbook(tx, companyId, entity)
      );
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', XLSX_MIME);
      res.setHeader('Content-Disposition', `attachment; filename="prime-${entity}-${stamp}.xlsx"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(buf);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/excel/:entity/template', requireAuth, async (req: Request, res: Response) => {
    try {
      const entity = req.params.entity;
      if (!isValidEntity(entity)) {
        return res.status(400).json({ error: VALID_ENTITIES_MSG });
      }
      if (!isImportableEntity(entity)) {
        return res.status(400).json({
          error: `${entity} is an export-only financial register and does not have an import template.`,
        });
      }
      if (!hasPermission(req.auth!.role, ENTITY_PERMS[entity].read)) {
        return res.status(403).json({ error: 'Insufficient permissions to download this template.' });
      }
      const buf = await buildTemplateWorkbook(entity);
      res.setHeader('Content-Type', XLSX_MIME);
      res.setHeader('Content-Disposition', `attachment; filename="prime-${entity}-template.xlsx"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(buf);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post(
    '/excel/:entity/preview',
    requireAuth,
    csrfProtection,
    async (req: Request, res: Response) => {
      try {
        const entity = req.params.entity;
        if (!isValidEntity(entity)) {
          return res.status(400).json({ error: VALID_ENTITIES_MSG });
        }
        const writePerm = ENTITY_PERMS[entity].write;
        if (!isImportableEntity(entity) || !writePerm) {
          return res.status(400).json({
            error: `${entity} is an export-only financial register and cannot be imported via Excel.`,
          });
        }
        if (!hasPermission(req.auth!.role, writePerm)) {
          return res.status(403).json({ error: 'Insufficient permissions to import into this list.' });
        }
        const buf = decodeBase64Workbook(req.body?.base64);
        const duplicateMode = parseDuplicateMode(req.body?.duplicateMode);
        const companyId = req.auth!.companyId;
        const preview = await db.withCompanyDb(companyId, tx =>
          previewMasterDataImport(tx, companyId, entity, buf, duplicateMode)
        );
        return res.json({ preview });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  router.post(
    '/excel/:entity/import',
    requireAuth,
    csrfProtection,
    async (req: Request, res: Response) => {
      try {
        const entity = req.params.entity;
        if (!isValidEntity(entity)) {
          return res.status(400).json({ error: VALID_ENTITIES_MSG });
        }
        const writePerm = ENTITY_PERMS[entity].write;
        if (!isImportableEntity(entity) || !writePerm) {
          return res.status(400).json({
            error: `${entity} is an export-only financial register and cannot be imported via Excel.`,
          });
        }
        if (!hasPermission(req.auth!.role, writePerm)) {
          return res.status(403).json({ error: 'Insufficient permissions to import into this list.' });
        }
        const buf = decodeBase64Workbook(req.body?.base64);
        const duplicateMode = parseDuplicateMode(req.body?.duplicateMode);
        const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.slice(0, 160) : undefined;
        const companyId = req.auth!.companyId;
        const actor = toActor(req);
        const result = await db.withCompanyDb(companyId, tx =>
          importMasterDataWorkbook(tx, companyId, actor, entity, buf, duplicateMode, fileName)
        );
        return res.json({ result });
      } catch (err) {
        return handleError(res, err);
      }
    }
  );

  return router;
}
