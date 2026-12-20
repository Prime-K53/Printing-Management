import { Transaction } from '@electric-sql/pglite';
import { ServerDatabase } from '../db.ts';
import { hasPermission } from '../permissions.ts';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import * as salesService from './salesService.ts';
import * as customerService from './customerService.ts';
import * as purchasingService from './purchasingService.ts';
import { processSyncOperationsBatch } from './syncOpsService.ts';
import {
  applyIdMapToPayload,
  mergeRecordChanges,
} from '../../services/offlineSyncCore.ts';

export interface OfflineBatchOperation {
  clientOpId: string;
  entityType: string;
  opType: string;
  localId?: string | null;
  entityId?: number | string | null;
  baseVersion?: string | null;
  baseSnapshot?: Record<string, any> | null;
  capturedAt?: string | null;
  payload?: Record<string, any>;
}

export interface OfflineBatchOpResult {
  clientOpId: string;
  entityType: string;
  opType: string;
  localId?: string | null;
  entityId?: number | string | null;
  serverId?: number | null;
  serverVersion?: string | null;
  status: 'applied' | 'duplicate_replayed' | 'conflict' | 'rejected';
  autoMergedFields?: string[];
  conflictingFields?: string[];
  serverRecord?: Record<string, any> | null;
  code?: string;
  error?: string;
  processedAt: string;
}

const DELIVERY_OPS = new Set([
  'delivery.assign',
  'delivery.dispatch',
  'delivery.record_attempt',
  'delivery.transit_gps',
  'delivery.confirm_pod',
  'delivery.cancel',
]);

function safeIso(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function normalizeSince(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const d = new Date(raw.trim());
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

/**
 * Incremental, RLS-scoped, RBAC-filtered tenant snapshot for IndexedDB hydration.
 * Never returns data outside `companyId` or beyond the caller's role permissions.
 */
export async function buildOfflineSnapshot(
  db: ServerDatabase,
  companyId: number,
  actor: ActorContext,
  sinceRaw?: string | null
): Promise<{
  companyId: number;
  serverTime: string;
  incremental: boolean;
  since: string | null;
  domains: Record<string, Array<Record<string, any>>>;
}> {
  const since = normalizeSince(sinceRaw);
  const domains: Record<string, Array<Record<string, any>>> = {};
  const maxRows = 500;

  await db.withCompanyDb(companyId, async (tx: Transaction) => {
    const canCustomers = hasPermission(actor.role, 'customers:read');
    const canVendors = hasPermission(actor.role, 'vendors:read');
    const canInventory = hasPermission(actor.role, 'inventory:read');
    const canInvoices = hasPermission(actor.role, 'invoices:read');
    const canBills = hasPermission(actor.role, 'bills:read');
    const canDelivery = hasPermission(actor.role, 'delivery:read');
    const canPayroll = hasPermission(actor.role, 'payroll:read');
    const canReports = hasPermission(actor.role, 'reports:read') || canInvoices;
    const canPrinting = hasPermission(actor.role, 'printing:read') || canInvoices;

    if (canCustomers) {
      const custRes = await tx.query<any>(
        since
          ? `SELECT id, name, company_name, customer_type, email, phone, billing_address, shipping_address,
                    terms_label, credit_limit, is_active, updated_at
               FROM customers
              WHERE company_id = $1 AND updated_at > $2::timestamptz
              ORDER BY updated_at ASC LIMIT $3`
          : `SELECT id, name, company_name, customer_type, email, phone, billing_address, shipping_address,
                    terms_label, credit_limit, is_active, updated_at
               FROM customers
              WHERE company_id = $1
              ORDER BY updated_at DESC LIMIT $2`,
        since ? [companyId, since, maxRows] : [companyId, maxRows]
      );
      domains.customer = custRes.rows.map(r => ({
        id: Number(r.id),
        name: r.name,
        companyName: r.company_name,
        customerType: r.customer_type,
        email: r.email,
        phone: r.phone,
        billingAddress: r.billing_address,
        shippingAddress: r.shipping_address,
        terms: r.terms_label,
        creditLimit: Number(r.credit_limit ?? 0),
        isActive: Boolean(r.is_active),
        updatedAt: safeIso(r.updated_at),
      }));

      const ctRes = await tx.query<any>(
        since
          ? `SELECT id, customer_id, contact_name, role, email, phone, is_primary, updated_at
               FROM customer_contacts
              WHERE company_id = $1 AND updated_at > $2::timestamptz
              ORDER BY updated_at ASC LIMIT $3`
          : `SELECT id, customer_id, contact_name, role, email, phone, is_primary, updated_at
               FROM customer_contacts
              WHERE company_id = $1
              ORDER BY updated_at DESC LIMIT $2`,
        since ? [companyId, since, maxRows] : [companyId, maxRows]
      );
      domains.customer_contact = ctRes.rows.map(r => ({
        id: Number(r.id),
        customerId: Number(r.customer_id),
        contactName: r.contact_name,
        role: r.role,
        email: r.email,
        phone: r.phone,
        isPrimary: Boolean(r.is_primary),
        updatedAt: safeIso(r.updated_at),
      }));
    }

    if (canVendors) {
      const vRes = await tx.query<any>(
        since
          ? `SELECT id, name, company_name, email, phone, address, terms_label, is_active, updated_at
               FROM vendors
              WHERE company_id = $1 AND updated_at > $2::timestamptz
              ORDER BY updated_at ASC LIMIT $3`
          : `SELECT id, name, company_name, email, phone, address, terms_label, is_active, updated_at
               FROM vendors
              WHERE company_id = $1
              ORDER BY updated_at DESC LIMIT $2`,
        since ? [companyId, since, maxRows] : [companyId, maxRows]
      );
      domains.vendor = vRes.rows.map(r => ({
        id: Number(r.id),
        name: r.name,
        companyName: r.company_name,
        email: r.email,
        phone: r.phone,
        address: r.address,
        terms: r.terms_label,
        isActive: Boolean(r.is_active),
        updatedAt: safeIso(r.updated_at),
      }));
    }

    if (canInventory) {
      const iRes = await tx.query<any>(
        since
          ? `SELECT id, sku, name, item_type, description, usage_unit, purchase_unit, sales_price, unit_cost,
                    avg_cost, on_hand, reorder_point, is_active, updated_at
               FROM inventory_items
              WHERE company_id = $1 AND updated_at > $2::timestamptz
              ORDER BY updated_at ASC LIMIT $3`
          : `SELECT id, sku, name, item_type, description, usage_unit, purchase_unit, sales_price, unit_cost,
                    avg_cost, on_hand, reorder_point, is_active, updated_at
               FROM inventory_items
              WHERE company_id = $1
              ORDER BY updated_at DESC LIMIT $2`,
        since ? [companyId, since, maxRows] : [companyId, maxRows]
      );
      domains.inventory_item = iRes.rows.map(r => ({
        id: Number(r.id),
        sku: r.sku,
        name: r.name,
        itemType: r.item_type,
        description: r.description,
        unitOfMeasure: r.usage_unit || r.purchase_unit,
        salesPrice: Number(r.sales_price ?? 0),
        purchaseCost: Number(r.unit_cost ?? r.avg_cost ?? 0),
        qtyOnHand: Number(r.on_hand ?? 0),
        reorderPoint: Number(r.reorder_point ?? 0),
        isActive: Boolean(r.is_active),
        updatedAt: safeIso(r.updated_at),
      }));
    }

    if (canInvoices) {
      const invRes = await tx.query<any>(
        since
          ? `SELECT id, invoice_number, customer_id, is_sales_receipt, invoice_date, due_date, status,
                    total, balance_due, notes, updated_at
               FROM invoices
              WHERE company_id = $1 AND updated_at > $2::timestamptz
              ORDER BY updated_at ASC LIMIT $3`
          : `SELECT id, invoice_number, customer_id, is_sales_receipt, invoice_date, due_date, status,
                    total, balance_due, notes, updated_at
               FROM invoices
              WHERE company_id = $1
              ORDER BY updated_at DESC LIMIT $2`,
        since ? [companyId, since, maxRows] : [companyId, maxRows]
      );
      domains.invoice = invRes.rows.map(r => ({
        id: Number(r.id),
        invoiceNumber: r.invoice_number,
        customerId: Number(r.customer_id),
        docType: r.is_sales_receipt ? 'sales_receipt' : 'invoice',
        invoiceDate: r.invoice_date,
        dueDate: r.due_date,
        status: r.status,
        totalAmount: Number(r.total ?? 0),
        balanceDue: Number(r.balance_due ?? 0),
        notes: r.notes,
        updatedAt: safeIso(r.updated_at),
      }));
    }

    if (canBills) {
      const bRes = await tx.query<any>(
        since
          ? `SELECT id, bill_number, vendor_id, bill_date, due_date, status, total, balance_due, updated_at
               FROM bills
              WHERE company_id = $1 AND updated_at > $2::timestamptz
              ORDER BY updated_at ASC LIMIT $3`
          : `SELECT id, bill_number, vendor_id, bill_date, due_date, status, total, balance_due, updated_at
               FROM bills
              WHERE company_id = $1
              ORDER BY updated_at DESC LIMIT $2`,
        since ? [companyId, since, maxRows] : [companyId, maxRows]
      );
      domains.bill = bRes.rows.map(r => ({
        id: Number(r.id),
        billNumber: r.bill_number,
        vendorId: Number(r.vendor_id),
        billDate: r.bill_date,
        dueDate: r.due_date,
        status: r.status,
        totalAmount: Number(r.total ?? 0),
        balanceDue: Number(r.balance_due ?? 0),
        updatedAt: safeIso(r.updated_at),
      }));
    }

    if (canDelivery) {
      const dnRes = await tx.query<any>(
        `SELECT id, delivery_number, customer_id, status, dispatch_date, recipient_name, created_at
           FROM delivery_notes
          WHERE company_id = $1
          ORDER BY created_at DESC LIMIT $2`,
        [companyId, maxRows]
      );
      domains.delivery_note = dnRes.rows.map(r => ({
        id: Number(r.id),
        deliveryNumber: r.delivery_number,
        customerId: r.customer_id != null ? Number(r.customer_id) : null,
        status: r.status,
        dispatchDate: r.dispatch_date,
        recipientName: r.recipient_name,
        updatedAt: safeIso(r.created_at),
      }));
    }

    if (canPayroll) {
      const eRes = await tx.query<any>(
        since
          ? `SELECT id, first_name, last_name, job_title, department, email, is_active, updated_at
               FROM employees
              WHERE company_id = $1 AND updated_at > $2::timestamptz
              ORDER BY updated_at ASC LIMIT $3`
          : `SELECT id, first_name, last_name, job_title, department, email, is_active, updated_at
               FROM employees
              WHERE company_id = $1
              ORDER BY updated_at DESC LIMIT $2`,
        since ? [companyId, since, maxRows] : [companyId, maxRows]
      );
      // Intentionally excludes sensitive salary/bank/national-ID fields from offline browser storage.
      domains.employee = eRes.rows.map(r => ({
        id: Number(r.id),
        firstName: r.first_name,
        lastName: r.last_name,
        jobTitle: r.job_title,
        department: r.department,
        email: r.email,
        isActive: Boolean(r.is_active),
        updatedAt: safeIso(r.updated_at),
      }));
    }

    if (canReports) {
      const aRes = await tx.query<any>(
        `SELECT id, code, name, account_type, is_active
           FROM accounts
          WHERE company_id = $1
          ORDER BY code ASC LIMIT $2`,
        [companyId, maxRows]
      );
      domains.account = aRes.rows.map(r => ({
        id: Number(r.id),
        code: r.code,
        name: r.name,
        accountType: r.account_type,
        isActive: Boolean(r.is_active),
        updatedAt: null,
      }));
    }

    if (canPrinting) {
      const pcRes = await tx.query<any>(
        since
          ? `SELECT id, contract_number, school_customer_id, title, status, start_date, end_date, updated_at
               FROM printing_contracts
              WHERE company_id = $1 AND updated_at > $2::timestamptz
              ORDER BY updated_at ASC LIMIT $3`
          : `SELECT id, contract_number, school_customer_id, title, status, start_date, end_date, updated_at
               FROM printing_contracts
              WHERE company_id = $1
              ORDER BY updated_at DESC LIMIT $2`,
        since ? [companyId, since, maxRows] : [companyId, maxRows]
      );
      domains.printing_contract = pcRes.rows.map(r => ({
        id: Number(r.id),
        contractNumber: r.contract_number,
        customerId: Number(r.school_customer_id),
        title: r.title,
        status: r.status,
        startDate: r.start_date,
        endDate: r.end_date,
        updatedAt: safeIso(r.updated_at),
      }));
    }
  });

  return {
    companyId,
    serverTime: new Date().toISOString(),
    incremental: Boolean(since),
    since,
    domains,
  };
}

function checkPermissionForOp(actor: ActorContext, opType: string): void {
  if (opType.startsWith('customer.')) {
    if (!hasPermission(actor.role, 'customers:write')) {
      throw new AccountingError(403, 'Insufficient permissions to modify customers', 'FORBIDDEN');
    }
    return;
  }
  if (opType.startsWith('customer_contact.')) {
    if (!hasPermission(actor.role, 'customers:write')) {
      throw new AccountingError(403, 'Insufficient permissions to modify customer contacts', 'FORBIDDEN');
    }
    return;
  }
  if (opType.startsWith('vendor.')) {
    if (!hasPermission(actor.role, 'vendors:write')) {
      throw new AccountingError(403, 'Insufficient permissions to modify vendors', 'FORBIDDEN');
    }
    return;
  }
  if (opType.startsWith('invoice.')) {
    if (!hasPermission(actor.role, 'invoices:write')) {
      throw new AccountingError(403, 'Insufficient permissions to create invoices', 'FORBIDDEN');
    }
    return;
  }
  if (DELIVERY_OPS.has(opType)) {
    if (!hasPermission(actor.role, 'delivery:write')) {
      throw new AccountingError(403, 'Insufficient permissions for delivery operations', 'FORBIDDEN');
    }
    return;
  }
  throw new AccountingError(400, `Unsupported offline sync operation '${opType}'`, 'UNSUPPORTED_SYNC_OP');
}

async function recordSyncOp(
  tx: Transaction,
  params: {
    companyId: number;
    clientOpId: string;
    opType: string;
    entityType: string;
    entityId: number | null;
    status: 'applied' | 'rejected' | 'conflict';
    response?: Record<string, any> | null;
    errorMessage?: string | null;
    capturedAt?: string | null;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO sync_operations (
       company_id, client_op_id, op_type, entity_type, entity_id, status, response_json, error_message, captured_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, COALESCE($9::timestamptz, NOW()))
     ON CONFLICT (company_id, client_op_id) DO UPDATE
       SET status = EXCLUDED.status,
           entity_id = COALESCE(EXCLUDED.entity_id, sync_operations.entity_id),
           response_json = COALESCE(EXCLUDED.response_json, sync_operations.response_json),
           error_message = EXCLUDED.error_message,
           processed_at = NOW()`,
    [
      params.companyId,
      params.clientOpId,
      params.opType,
      params.entityType,
      params.entityId,
      params.status,
      params.response ? JSON.stringify(params.response) : null,
      params.errorMessage ?? null,
      params.capturedAt ?? null,
    ]
  );
}

/**
 * Processes an idempotent, tenant-isolated offline sync batch with optimistic
 * concurrency control, three-way field-level merging, and local-to-server ID mapping.
 */
export async function processOfflineSyncBatch(
  db: ServerDatabase,
  companyId: number,
  actor: ActorContext,
  operations: OfflineBatchOperation[]
): Promise<{
  results: OfflineBatchOpResult[];
  idMap: Record<string, number>;
  serverTime: string;
}> {
  const results: OfflineBatchOpResult[] = [];
  const batchIdMap = new Map<string, number>();

  for (const rawOp of operations) {
    const clientOpId = String(rawOp?.clientOpId || '').trim();
    const opType = String(rawOp?.opType || '').trim();
    const entityType = String(rawOp?.entityType || '').trim() || 'unknown';
    const localId = rawOp?.localId ? String(rawOp.localId) : null;
    const processedAt = new Date().toISOString();

    if (!clientOpId || clientOpId.length > 160) {
      results.push({
        clientOpId,
        entityType,
        opType,
        localId,
        status: 'rejected',
        code: 'INVALID_CLIENT_OP_ID',
        error: 'Valid clientOpId is required',
        processedAt,
      });
      continue;
    }

    // Delegate delivery.* ops to the proven delivery sync processor
    if (DELIVERY_OPS.has(opType)) {
      const delRes = await processSyncOperationsBatch(db, companyId, actor, [
        {
          clientOpId,
          opType,
          entityId: Number(rawOp.entityId || 0),
          capturedAt: rawOp.capturedAt ?? null,
          payload: rawOp.payload || {},
        },
      ]);
      const r = delRes.results[0];
      results.push({
        clientOpId: r.clientOpId,
        entityType: 'delivery_note',
        opType: r.opType,
        entityId: r.entityId,
        serverId: r.entityId,
        status: r.status,
        serverRecord: r.deliveryNote ? (r.deliveryNote as any) : null,
        code: r.code,
        error: r.error,
        processedAt: r.processedAt,
      });
      continue;
    }

    try {
      checkPermissionForOp(actor, opType);
      const resolvedPayload = applyIdMapToPayload(
        rawOp.payload && typeof rawOp.payload === 'object' ? rawOp.payload : {},
        batchIdMap
      );
      const rawEntityId = rawOp.entityId;
      const mappedEntityId =
        typeof rawEntityId === 'string' && batchIdMap.has(rawEntityId)
          ? batchIdMap.get(rawEntityId)!
          : Number(rawEntityId);

      const outcome = await db.withCompanyDb(companyId, async (tx: Transaction): Promise<OfflineBatchOpResult> => {
        // 1. Authoritative server idempotency replay check
        const existing = await tx.query<any>(
          `SELECT status, entity_id, response_json
             FROM sync_operations
            WHERE company_id = $1 AND client_op_id = $2
            LIMIT 1`,
          [companyId, clientOpId]
        );
        if (existing.rows.length > 0 && existing.rows[0].status === 'applied') {
          const serverId = existing.rows[0].entity_id ? Number(existing.rows[0].entity_id) : null;
          if (localId && serverId) batchIdMap.set(localId, serverId);
          return {
            clientOpId,
            entityType,
            opType,
            localId,
            entityId: rawEntityId ?? serverId,
            serverId,
            serverVersion: existing.rows[0].response_json?.serverVersion ?? null,
            status: 'duplicate_replayed',
            serverRecord: existing.rows[0].response_json?.record ?? null,
            processedAt,
          };
        }

        // 2. Execute domain-specific operation with conflict protection
        if (opType === 'customer.create') {
          const created = await salesService.createCustomer(tx, companyId, actor, resolvedPayload as any);
          const serverVersion = safeIso((created as any).updatedAt) || new Date().toISOString();
          if (localId) batchIdMap.set(localId, Number(created.id));
          await recordSyncOp(tx, {
            companyId,
            clientOpId,
            opType,
            entityType: 'customer',
            entityId: Number(created.id),
            status: 'applied',
            response: { serverVersion, record: { id: created.id, name: created.name, updatedAt: serverVersion } },
            capturedAt: rawOp.capturedAt,
          });
          return {
            clientOpId,
            entityType: 'customer',
            opType,
            localId,
            entityId: rawEntityId ?? created.id,
            serverId: Number(created.id),
            serverVersion,
            status: 'applied',
            serverRecord: { ...(created as any), updatedAt: serverVersion },
            processedAt,
          };
        }

        if (opType === 'customer.update') {
          if (!Number.isInteger(mappedEntityId) || mappedEntityId <= 0) {
            throw new AccountingError(400, 'Valid customer id is required', 'INVALID_ENTITY_ID');
          }
          const curRes = await tx.query<any>(
            `SELECT id, name, company_name, email, phone, billing_address, shipping_address, terms_label, updated_at
               FROM customers WHERE company_id = $1 AND id = $2 FOR UPDATE`,
            [companyId, mappedEntityId]
          );
          if (curRes.rows.length === 0) {
            throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
          }
          const cur = curRes.rows[0];
          const serverRecord = {
            id: Number(cur.id),
            name: cur.name,
            companyName: cur.company_name,
            email: cur.email,
            phone: cur.phone,
            billingAddress: cur.billing_address,
            shippingAddress: cur.shipping_address,
            terms: cur.terms_label,
            updatedAt: safeIso(cur.updated_at),
          };
          const merge = mergeRecordChanges({
            baseSnapshot: rawOp.baseSnapshot,
            localPatch: resolvedPayload,
            serverRecord,
            baseVersion: rawOp.baseVersion,
            serverVersion: serverRecord.updatedAt,
          });
          if (merge.kind === 'conflict') {
            await recordSyncOp(tx, {
              companyId,
              clientOpId,
              opType,
              entityType: 'customer',
              entityId: mappedEntityId,
              status: 'conflict',
              response: { conflictingFields: merge.conflictingFields, serverRecord },
              errorMessage: `Conflicting edits on: ${merge.conflictingFields.join(', ')}`,
              capturedAt: rawOp.capturedAt,
            });
            return {
              clientOpId,
              entityType: 'customer',
              opType,
              entityId: mappedEntityId,
              serverId: mappedEntityId,
              serverVersion: serverRecord.updatedAt,
              status: 'conflict',
              conflictingFields: merge.conflictingFields,
              serverRecord,
              error: `Conflict on fields: ${merge.conflictingFields.join(', ')}`,
              processedAt,
            };
          }
          const patchToApply = Object.keys(merge.mergedPayload).length > 0 ? merge.mergedPayload : {};
          const updated =
            Object.keys(patchToApply).length > 0
              ? await salesService.updateCustomer(tx, companyId, actor, mappedEntityId, patchToApply)
              : serverRecord;
          const afterRes = await tx.query<any>(
            `SELECT updated_at FROM customers WHERE company_id = $1 AND id = $2`,
            [companyId, mappedEntityId]
          );
          const serverVersion = safeIso(afterRes.rows[0]?.updated_at) || new Date().toISOString();
          await recordSyncOp(tx, {
            companyId,
            clientOpId,
            opType,
            entityType: 'customer',
            entityId: mappedEntityId,
            status: 'applied',
            response: { serverVersion, autoMergedFields: merge.autoMergedFields },
            capturedAt: rawOp.capturedAt,
          });
          return {
            clientOpId,
            entityType: 'customer',
            opType,
            entityId: mappedEntityId,
            serverId: mappedEntityId,
            serverVersion,
            status: 'applied',
            autoMergedFields: merge.autoMergedFields,
            serverRecord: { ...(updated as any), updatedAt: serverVersion },
            processedAt,
          };
        }

        if (opType === 'customer_contact.create') {
          const customerId = Number(resolvedPayload.customerId);
          if (!Number.isInteger(customerId) || customerId <= 0) {
            throw new AccountingError(400, 'Valid customerId is required for contact create', 'INVALID_CUSTOMER_ID');
          }
          const contactName = String(resolvedPayload.contactName || '').trim();
          if (!contactName) {
            throw new AccountingError(400, 'contactName is required', 'VALIDATION_ERROR');
          }
          const created = await customerService.createContact(tx, companyId, customerId, {
            contactName,
            role: resolvedPayload.role ? String(resolvedPayload.role) : undefined,
            email: resolvedPayload.email ? String(resolvedPayload.email) : undefined,
            phone: resolvedPayload.phone ? String(resolvedPayload.phone) : undefined,
            isPrimary: Boolean(resolvedPayload.isPrimary),
          });
          if (localId) batchIdMap.set(localId, Number(created.id));
          await recordSyncOp(tx, {
            companyId,
            clientOpId,
            opType,
            entityType: 'customer_contact',
            entityId: Number(created.id),
            status: 'applied',
            response: { serverVersion: created.updatedAt, record: created },
            capturedAt: rawOp.capturedAt,
          });
          return {
            clientOpId,
            entityType: 'customer_contact',
            opType,
            localId,
            entityId: rawEntityId ?? created.id,
            serverId: Number(created.id),
            serverVersion: created.updatedAt,
            status: 'applied',
            serverRecord: created as any,
            processedAt,
          };
        }

        if (opType === 'customer_contact.update') {
          if (!Number.isInteger(mappedEntityId) || mappedEntityId <= 0) {
            throw new AccountingError(400, 'Valid contact id is required', 'INVALID_ENTITY_ID');
          }
          const curRes = await tx.query<any>(
            `SELECT id, customer_id, contact_name, role, email, phone, is_primary, updated_at
               FROM customer_contacts WHERE company_id = $1 AND id = $2 FOR UPDATE`,
            [companyId, mappedEntityId]
          );
          if (curRes.rows.length === 0) {
            throw new AccountingError(404, 'Contact not found', 'CONTACT_NOT_FOUND');
          }
          const cur = curRes.rows[0];
          const serverRecord = {
            id: Number(cur.id),
            customerId: Number(cur.customer_id),
            contactName: cur.contact_name,
            role: cur.role,
            email: cur.email,
            phone: cur.phone,
            isPrimary: Boolean(cur.is_primary),
            updatedAt: safeIso(cur.updated_at),
          };
          const merge = mergeRecordChanges({
            baseSnapshot: rawOp.baseSnapshot,
            localPatch: resolvedPayload,
            serverRecord,
            baseVersion: rawOp.baseVersion,
            serverVersion: serverRecord.updatedAt,
          });
          if (merge.kind === 'conflict') {
            await recordSyncOp(tx, {
              companyId,
              clientOpId,
              opType,
              entityType: 'customer_contact',
              entityId: mappedEntityId,
              status: 'conflict',
              response: { conflictingFields: merge.conflictingFields, serverRecord },
              errorMessage: `Conflicting edits on: ${merge.conflictingFields.join(', ')}`,
              capturedAt: rawOp.capturedAt,
            });
            return {
              clientOpId,
              entityType: 'customer_contact',
              opType,
              entityId: mappedEntityId,
              serverId: mappedEntityId,
              serverVersion: serverRecord.updatedAt,
              status: 'conflict',
              conflictingFields: merge.conflictingFields,
              serverRecord,
              error: `Conflict on fields: ${merge.conflictingFields.join(', ')}`,
              processedAt,
            };
          }
          const updated =
            Object.keys(merge.mergedPayload).length > 0
              ? await customerService.updateContact(tx, companyId, mappedEntityId, merge.mergedPayload as any)
              : serverRecord;
          const serverVersion = safeIso((updated as any).updatedAt) || new Date().toISOString();
          await recordSyncOp(tx, {
            companyId,
            clientOpId,
            opType,
            entityType: 'customer_contact',
            entityId: mappedEntityId,
            status: 'applied',
            response: { serverVersion, autoMergedFields: merge.autoMergedFields },
            capturedAt: rawOp.capturedAt,
          });
          return {
            clientOpId,
            entityType: 'customer_contact',
            opType,
            entityId: mappedEntityId,
            serverId: mappedEntityId,
            serverVersion,
            status: 'applied',
            autoMergedFields: merge.autoMergedFields,
            serverRecord: updated as any,
            processedAt,
          };
        }

        if (opType === 'customer_contact.delete') {
          if (!Number.isInteger(mappedEntityId) || mappedEntityId <= 0) {
            throw new AccountingError(400, 'Valid contact id is required', 'INVALID_ENTITY_ID');
          }
          try {
            await customerService.deleteContact(tx, companyId, mappedEntityId);
          } catch (err) {
            // Safe tombstone convergence: if already deleted elsewhere, treat as applied.
            if (!(err instanceof AccountingError && err.statusCode === 404)) throw err;
          }
          await recordSyncOp(tx, {
            companyId,
            clientOpId,
            opType,
            entityType: 'customer_contact',
            entityId: mappedEntityId,
            status: 'applied',
            response: { deleted: true },
            capturedAt: rawOp.capturedAt,
          });
          return {
            clientOpId,
            entityType: 'customer_contact',
            opType,
            entityId: mappedEntityId,
            serverId: mappedEntityId,
            status: 'applied',
            processedAt,
          };
        }

        if (opType === 'vendor.create') {
          const created = await purchasingService.createVendor(tx, companyId, actor, resolvedPayload as any);
          if (localId) batchIdMap.set(localId, Number(created.id));
          const serverVersion = safeIso((created as any).updatedAt) || new Date().toISOString();
          await recordSyncOp(tx, {
            companyId,
            clientOpId,
            opType,
            entityType: 'vendor',
            entityId: Number(created.id),
            status: 'applied',
            response: { serverVersion, record: { id: created.id, companyName: (created as any).companyName } },
            capturedAt: rawOp.capturedAt,
          });
          return {
            clientOpId,
            entityType: 'vendor',
            opType,
            localId,
            entityId: rawEntityId ?? created.id,
            serverId: Number(created.id),
            serverVersion,
            status: 'applied',
            serverRecord: created as any,
            processedAt,
          };
        }

        if (opType === 'vendor.update') {
          if (!Number.isInteger(mappedEntityId) || mappedEntityId <= 0) {
            throw new AccountingError(400, 'Valid vendor id is required', 'INVALID_ENTITY_ID');
          }
          const curRes = await tx.query<any>(
            `SELECT id, name, company_name, email, phone, address, terms_label, updated_at
               FROM vendors WHERE company_id = $1 AND id = $2 FOR UPDATE`,
            [companyId, mappedEntityId]
          );
          if (curRes.rows.length === 0) {
            throw new AccountingError(404, 'Vendor not found', 'VENDOR_NOT_FOUND');
          }
          const cur = curRes.rows[0];
          const serverRecord = {
            id: Number(cur.id),
            name: cur.name,
            companyName: cur.company_name,
            email: cur.email,
            phone: cur.phone,
            address: cur.address,
            terms: cur.terms_label,
            updatedAt: safeIso(cur.updated_at),
          };
          const merge = mergeRecordChanges({
            baseSnapshot: rawOp.baseSnapshot,
            localPatch: resolvedPayload,
            serverRecord,
            baseVersion: rawOp.baseVersion,
            serverVersion: serverRecord.updatedAt,
          });
          if (merge.kind === 'conflict') {
            await recordSyncOp(tx, {
              companyId,
              clientOpId,
              opType,
              entityType: 'vendor',
              entityId: mappedEntityId,
              status: 'conflict',
              response: { conflictingFields: merge.conflictingFields, serverRecord },
              errorMessage: `Conflicting edits on: ${merge.conflictingFields.join(', ')}`,
              capturedAt: rawOp.capturedAt,
            });
            return {
              clientOpId,
              entityType: 'vendor',
              opType,
              entityId: mappedEntityId,
              serverId: mappedEntityId,
              serverVersion: serverRecord.updatedAt,
              status: 'conflict',
              conflictingFields: merge.conflictingFields,
              serverRecord,
              error: `Conflict on fields: ${merge.conflictingFields.join(', ')}`,
              processedAt,
            };
          }
          const updated =
            Object.keys(merge.mergedPayload).length > 0
              ? await purchasingService.updateVendor(tx, companyId, actor, mappedEntityId, merge.mergedPayload as any)
              : serverRecord;
          const afterRes = await tx.query<any>(
            `SELECT updated_at FROM vendors WHERE company_id = $1 AND id = $2`,
            [companyId, mappedEntityId]
          );
          const serverVersion = safeIso(afterRes.rows[0]?.updated_at) || new Date().toISOString();
          await recordSyncOp(tx, {
            companyId,
            clientOpId,
            opType,
            entityType: 'vendor',
            entityId: mappedEntityId,
            status: 'applied',
            response: { serverVersion, autoMergedFields: merge.autoMergedFields },
            capturedAt: rawOp.capturedAt,
          });
          return {
            clientOpId,
            entityType: 'vendor',
            opType,
            entityId: mappedEntityId,
            serverId: mappedEntityId,
            serverVersion,
            status: 'applied',
            autoMergedFields: merge.autoMergedFields,
            serverRecord: { ...(updated as any), updatedAt: serverVersion },
            processedAt,
          };
        }

        if (opType === 'invoice.draft.create') {
          const created = await salesService.createInvoiceOrSalesReceipt(tx, companyId, actor, {
            ...(resolvedPayload as any),
            isDraft: true,
            status: 'draft',
            idempotencyKey: clientOpId,
          });
          const serverId = Number((created as any).id);
          if (localId && serverId) batchIdMap.set(localId, serverId);
          const serverVersion = safeIso((created as any).updatedAt) || new Date().toISOString();
          await recordSyncOp(tx, {
            companyId,
            clientOpId,
            opType,
            entityType: 'invoice',
            entityId: serverId,
            status: 'applied',
            response: { serverVersion, record: { id: serverId, invoiceNumber: (created as any).invoiceNumber } },
            capturedAt: rawOp.capturedAt,
          });
          return {
            clientOpId,
            entityType: 'invoice',
            opType,
            localId,
            entityId: rawEntityId ?? serverId,
            serverId,
            serverVersion,
            status: 'applied',
            serverRecord: created as any,
            processedAt,
          };
        }

        throw new AccountingError(400, `Unsupported offline sync operation '${opType}'`, 'UNSUPPORTED_SYNC_OP');
      });

      results.push(outcome);
    } catch (err: any) {
      const code = err instanceof AccountingError ? err.code : 'SYNC_OP_FAILED';
      const message = err?.message || 'Offline sync operation failed';
      try {
        await db.withCompanyDb(companyId, async (tx: Transaction) => {
          await recordSyncOp(tx, {
            companyId,
            clientOpId,
            opType: opType || 'unknown',
            entityType: entityType || 'unknown',
            entityId: Number.isInteger(Number(rawOp.entityId)) && Number(rawOp.entityId) > 0 ? Number(rawOp.entityId) : null,
            status: 'rejected',
            errorMessage: message,
            capturedAt: rawOp.capturedAt,
          });
        });
      } catch {
        // non-fatal ledger record failure
      }
      results.push({
        clientOpId,
        entityType,
        opType,
        localId,
        entityId: rawOp.entityId ?? null,
        status: 'rejected',
        code,
        error: message,
        processedAt,
      });
    }
  }

  return {
    results,
    idMap: Object.fromEntries(batchIdMap.entries()),
    serverTime: new Date().toISOString(),
  };
}
