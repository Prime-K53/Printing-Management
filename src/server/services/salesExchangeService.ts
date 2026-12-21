import { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { AccountingError, ActorContext } from './accountingEngine.ts';
import { emitNotificationEvent } from './notificationEngineService.ts';

export type ExchangeProductCategory = 'printed_product' | 'stationery';
export type ReturnPolicy = 'return_before_replacement' | 'replacement_before_return';
export type ExchangeOverallStatus =
  | 'draft'
  | 'submitted'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'awaiting_return'
  | 'return_received'
  | 'awaiting_inspection'
  | 'inspection_completed'
  | 'awaiting_destruction'
  | 'destruction_completed'
  | 'awaiting_production'
  | 'in_production'
  | 'replacement_ready'
  | 'awaiting_replacement_delivery'
  | 'partially_completed'
  | 'completed'
  | 'closed'
  | 'cancelled';

export type ExchangeReportType =
  | 'register'
  | 'details'
  | 'by-product'
  | 'reasons'
  | 'by-customer'
  | 'destructions'
  | 'inspections'
  | 'production'
  | 'deliveries'
  | 'transport-costs';

export const EXCHANGE_DEADLINE_DAYS = 14;

export interface ExchangeReasonRecord {
  id: number;
  code: string;
  label: string;
  description: string | null;
  appliesTo: 'all' | 'printed_product' | 'stationery';
  isSystem: boolean;
  isActive: boolean;
  sortOrder: number;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SalesExchangeSummary {
  id: number;
  exchangeNumber: string;
  customerId: number;
  customerName: string;
  invoiceId: number;
  invoiceNumber: string;
  invoiceLineId: number;
  deliveryNoteId: number;
  deliveryNumber: string;
  itemId: number;
  variantId: number | null;
  productName: string;
  productSku: string | null;
  productCategory: ExchangeProductCategory;
  originalDeliveredQty: number;
  previouslyExchangedQty: number;
  remainingEligibleQty: number;
  requestedQty: number;
  returnedQty: number;
  inspectedQty: number;
  inspectedReusableQty: number;
  inspectedDamagedQty: number;
  destroyedQty: number;
  producedQty: number;
  issuedQty: number;
  deliveredReplacementQty: number;
  originalDeliveryDate: string;
  deadlineDate: string;
  reportedDate: string;
  submittedAt: string | null;
  isLate: boolean;
  lateExceptionRequested: boolean;
  lateExceptionApproved: boolean;
  lateExceptionReason: string | null;
  lateExceptionApprovedByName: string | null;
  lateExceptionApprovedAt: string | null;
  reasonId: number;
  reasonCode: string;
  reasonLabel: string;
  problemDescription: string;
  internalNotes: string | null;
  approvalStatus: 'draft' | 'awaiting_approval' | 'approved' | 'rejected' | 'cancelled';
  approvedByName: string | null;
  approvedAt: string | null;
  rejectedByName: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  returnPolicy: ReturnPolicy | null;
  returnPolicyNote: string | null;
  isLocked: boolean;
  overallStatus: ExchangeOverallStatus;
  returnStatus: string;
  inspectionStatus: string;
  destructionStatus: string;
  productionStatus: string;
  replacementIssueStatus: string;
  replacementDeliveryStatus: string;
  internalTransportCostTotal: number;
  closedAt: string | null;
  closedByName: string | null;
  closureNotes: string | null;
  cancelledAt: string | null;
  cancelledByName: string | null;
  cancellationReason: string | null;
  createdBy: number | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SalesExchangeDetail {
  exchange: SalesExchangeSummary;
  invoice: {
    id: number;
    invoiceNumber: string;
    invoiceDate: string;
    status: string;
    total: number;
    balanceDue: number;
  };
  delivery: {
    id: number;
    deliveryNumber: string;
    dispatchDate: string;
    deliveredAt: string | null;
    status: string;
    recipientName: string | null;
  };
  currentStockOnHand: number | null;
  closureBlockers: string[];
  attachments: Array<{
    id: number;
    stage: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    dataUrl: string | null;
    caption: string | null;
    uploadedByName: string | null;
    createdAt: string;
  }>;
  returns: Array<{
    id: number;
    receivedQty: number;
    receivedDate: string;
    collectionMode: string;
    receivedByName: string | null;
    conditionNotes: string | null;
    createdAt: string;
  }>;
  inspections: Array<{
    id: number;
    inspectedQty: number;
    reusableQty: number;
    damagedQty: number;
    outcome: string;
    inspectionDate: string;
    inspectedByName: string | null;
    reusableMovementId: number | null;
    notes: string | null;
    createdAt: string;
  }>;
  destructions: Array<{
    id: number;
    destroyedQty: number;
    reason: string;
    destructionMethod: string;
    destructionDate: string;
    responsibleName: string;
    confirmed: boolean;
    notes: string | null;
    createdAt: string;
  }>;
  productionRun: {
    id: number;
    productionRef: string;
    quantity: number;
    printingJobId: number | null;
    status: string;
    startedAt: string | null;
    startedByName: string | null;
    completedAt: string | null;
    completedByName: string | null;
    notes: string | null;
  } | null;
  stockIssues: Array<{
    id: number;
    issuedQty: number;
    issueDate: string;
    stockMovementId: number | null;
    issuedByName: string | null;
    notes: string | null;
    createdAt: string;
  }>;
  deliveries: Array<{
    id: number;
    deliveryNoteId: number | null;
    deliveredQty: number;
    deliveredDate: string;
    deliveredAt: string;
    driverName: string | null;
    vehicleReg: string | null;
    recipientName: string;
    deliveryRef: string | null;
    notes: string | null;
    recordedByName: string | null;
    createdAt: string;
  }>;
  transportCosts: Array<{
    id: number;
    costType: string;
    amount: number;
    expenseDate: string;
    transporterName: string | null;
    referenceNumber: string | null;
    description: string;
    linkedTransportExpenseId: number | null;
    linkedExpenseClaimId: number | null;
    paidByCompany: boolean;
    createdByName: string | null;
    createdAt: string;
  }>;
  auditLog: Array<{
    id: number;
    action: string;
    actorUsername: string | null;
    notes: string | null;
    beforeJson: unknown;
    afterJson: unknown;
    createdAt: string;
  }>;
}

export interface ExchangeDashboardCounts {
  total: number;
  draft: number;
  awaitingApproval: number;
  approved: number;
  rejected: number;
  awaitingReturn: number;
  awaitingInspection: number;
  awaitingDestruction: number;
  awaitingProduction: number;
  inProduction: number;
  replacementReady: number;
  awaitingReplacementDelivery: number;
  partiallyCompleted: number;
  completed: number;
  closed: number;
  cancelled: number;
  lateRequests: number;
  totalInternalTransportCost: number;
}

// ─── Date & Number Helpers ──────────────────────────────────────────────

function toIsoDate(value: string | Date | null | undefined): string {
  if (!value) return new Date().toISOString().slice(0, 10);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const str = String(value).trim();
  const m = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString().slice(0, 10) : parsed.toISOString().slice(0, 10);
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function assertPositiveQty(value: unknown, label: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    throw new AccountingError(400, `${label} must be a positive number`, 'INVALID_QUANTITY');
  }
  return Math.round(n * 10000) / 10000;
}

function assertNonNegativeQty(value: unknown, label: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new AccountingError(400, `${label} must be zero or greater`, 'INVALID_QUANTITY');
  }
  return Math.round(n * 10000) / 10000;
}

function assertAdmin(actor: ActorContext, message = 'Only an Administrator can perform this action'): void {
  if (actor.role !== 'Administrator') {
    throw new AccountingError(403, message, 'ADMIN_REQUIRED');
  }
}

function mapNum(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function slugifyCode(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || `reason_${Date.now()}`;
}

async function generateExchangeNumber(tx: Transaction, companyId: number): Promise<string> {
  const year = new Date().toISOString().slice(0, 4);
  const res = await tx.query<{ seq: string }>(
    `SELECT COALESCE(MAX(
       CASE WHEN exchange_number ~ ('^EX-' || $2 || '-[0-9]+$')
            THEN SPLIT_PART(exchange_number, '-', 3)::int
            ELSE 0 END
     ), 0) + 1 AS seq
       FROM sales_exchanges
      WHERE company_id = $1`,
    [companyId, year]
  );
  const seq = Number(res.rows[0]?.seq ?? 1);
  return `EX-${year}-${String(seq).padStart(6, '0')}`;
}

async function generateProductionRef(tx: Transaction, companyId: number, exchangeNumber: string): Promise<string> {
  const base = `EXPROD-${exchangeNumber.replace(/^EX-/, '')}`;
  const res = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM sales_exchange_production_runs WHERE company_id = $1 AND production_ref = $2`,
    [companyId, base]
  );
  if (Number(res.rows[0]?.cnt ?? 0) === 0) return base;
  return `${base}-${Date.now().toString().slice(-4)}`;
}

async function recordExchangeAudit(
  tx: Transaction,
  companyId: number,
  exchangeId: number,
  actor: ActorContext,
  action: string,
  notes: string | null,
  beforeJson?: Record<string, unknown> | null,
  afterJson?: Record<string, unknown> | null
): Promise<void> {
  await tx.query(
    `INSERT INTO sales_exchange_audit_log
       (company_id, exchange_id, action, actor_user_id, actor_username, notes, before_json, after_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
    [
      companyId,
      exchangeId,
      action,
      actor.userId ?? null,
      actor.username || 'system',
      notes,
      beforeJson ? JSON.stringify(beforeJson) : null,
      afterJson ? JSON.stringify(afterJson) : null,
    ]
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: `sales_exchange.${action}`,
    tableName: 'sales_exchanges',
    recordId: exchangeId,
    oldValues: beforeJson ?? null,
    newValues: afterJson ?? (notes ? { notes } : null),
  });
}

async function safeEmitNotification(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  params: {
    eventType: string;
    category: 'delivery' | 'production' | 'inventory';
    priority?: 'low' | 'normal' | 'high' | 'urgent';
    title: string;
    message: string;
    exchangeId: number;
    customerId: number;
    recipientRole?: string;
    idempotencyKey: string;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  await emitNotificationEvent(tx, companyId, actor, {
    eventType: params.eventType,
    category: params.category,
    priority: params.priority ?? 'normal',
    channel: 'internal',
    title: params.title,
    message: params.message,
    recipientType: 'internal_role',
    recipientRole: params.recipientRole ?? 'Administrator',
    entityType: 'sales_exchange',
    entityId: params.exchangeId,
    customerId: params.customerId,
    idempotencyKey: params.idempotencyKey,
    metadata: params.metadata,
  });
}

// ─── Default Reasons & CRUD ─────────────────────────────────────────────

export async function ensureDefaultExchangeReasons(tx: Transaction, companyId: number): Promise<void> {
  const defaults: Array<[string, string, string, 'all' | 'printed_product' | 'stationery', number]> = [
    ['printing_error_content', 'Printing error / incorrect book content', 'Misprints, missing or duplicated text, or incorrect book content.', 'printed_product', 10],
    ['incorrect_cover_layout', 'Incorrect cover, pages, or formatting', 'Wrong cover design, misplaced/upside-down pages, or binding/formatting defects.', 'printed_product', 20],
    ['colour_mismatch', 'Colour mismatch', 'Printed colours materially differ from the approved proof or specification.', 'all', 30],
    ['wrong_product_supplied', 'Wrong product supplied', 'Item delivered does not match the product specified on the original invoice/delivery.', 'all', 40],
    ['damaged_product', 'Damaged product', 'Goods arrived torn, crushed, wet, bent, or otherwise physically damaged.', 'all', 50],
    ['defective_stationery', 'Defective stationery', 'Manufacturing or quality defect rendering stationery unusable.', 'stationery', 60],
  ];
  for (const [code, label, description, appliesTo, sortOrder] of defaults) {
    await tx.query(
      `INSERT INTO sales_exchange_reasons
         (company_id, code, label, description, applies_to, is_system, is_active, sort_order)
       VALUES ($1, $2, $3, $4, $5, TRUE, TRUE, $6)
       ON CONFLICT (company_id, code) DO NOTHING`,
      [companyId, code, label, description, appliesTo, sortOrder]
    );
  }
}

export async function listExchangeReasons(
  tx: Transaction,
  companyId: number,
  includeInactive = false
): Promise<ExchangeReasonRecord[]> {
  await ensureDefaultExchangeReasons(tx, companyId);
  const res = await tx.query<any>(
    `SELECT r.*,
            (SELECT COUNT(*)::int FROM sales_exchanges se
              WHERE se.company_id = r.company_id AND se.reason_id = r.id) AS usage_count
       FROM sales_exchange_reasons r
      WHERE r.company_id = $1
        AND ($2::boolean OR r.is_active = TRUE)
      ORDER BY r.sort_order ASC, r.label ASC`,
    [companyId, includeInactive]
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    code: r.code,
    label: r.label,
    description: r.description ?? null,
    appliesTo: r.applies_to,
    isSystem: Boolean(r.is_system),
    isActive: Boolean(r.is_active),
    sortOrder: Number(r.sort_order ?? 100),
    usageCount: Number(r.usage_count ?? 0),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
}

export async function createExchangeReason(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { label?: string; description?: string | null; appliesTo?: string; sortOrder?: number }
): Promise<ExchangeReasonRecord> {
  assertAdmin(actor, 'Only an Administrator can manage exchange reasons');
  const label = String(input.label || '').trim();
  if (!label) throw new AccountingError(400, 'Exchange reason label is required', 'REASON_LABEL_REQUIRED');
  if (/change[\s-]*of[\s-]*mind/i.test(label)) {
    throw new AccountingError(
      400,
      'Change-of-mind exchanges are not permitted. Only genuine product defects and supply errors are allowed.',
      'INELIGIBLE_REASON'
    );
  }
  const appliesTo = ['all', 'printed_product', 'stationery'].includes(String(input.appliesTo))
    ? String(input.appliesTo)
    : 'all';
  const code = slugifyCode(label);
  const sortOrder = Number.isFinite(Number(input.sortOrder)) ? Number(input.sortOrder) : 100;

  const ins = await tx.query<any>(
    `INSERT INTO sales_exchange_reasons
       (company_id, code, label, description, applies_to, is_system, is_active, sort_order, created_by)
     VALUES ($1, $2, $3, $4, $5, FALSE, TRUE, $6, $7)
     RETURNING *, 0 AS usage_count`,
    [companyId, code, label, input.description ? String(input.description).trim() : null, appliesTo, sortOrder, actor.userId ?? null]
  );
  const r = ins.rows[0];
  return {
    id: Number(r.id),
    code: r.code,
    label: r.label,
    description: r.description ?? null,
    appliesTo: r.applies_to,
    isSystem: false,
    isActive: true,
    sortOrder: Number(r.sort_order),
    usageCount: 0,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export async function updateExchangeReason(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  reasonId: number,
  input: { label?: string; description?: string | null; appliesTo?: string; isActive?: boolean; sortOrder?: number }
): Promise<ExchangeReasonRecord> {
  assertAdmin(actor, 'Only an Administrator can manage exchange reasons');
  const existing = await tx.query<any>(
    `SELECT * FROM sales_exchange_reasons WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, reasonId]
  );
  if (existing.rows.length === 0) {
    throw new AccountingError(404, 'Exchange reason not found', 'REASON_NOT_FOUND');
  }
  const cur = existing.rows[0];
  const label = input.label !== undefined ? String(input.label).trim() : cur.label;
  if (!label) throw new AccountingError(400, 'Exchange reason label cannot be empty', 'REASON_LABEL_REQUIRED');
  if (/change[\s-]*of[\s-]*mind/i.test(label)) {
    throw new AccountingError(
      400,
      'Change-of-mind exchanges are not permitted. Only genuine product defects and supply errors are allowed.',
      'INELIGIBLE_REASON'
    );
  }
  const appliesTo =
    input.appliesTo && ['all', 'printed_product', 'stationery'].includes(input.appliesTo)
      ? input.appliesTo
      : cur.applies_to;
  const description = input.description !== undefined ? (input.description ? String(input.description).trim() : null) : cur.description;
  const isActive = input.isActive !== undefined ? Boolean(input.isActive) : Boolean(cur.is_active);
  const sortOrder = input.sortOrder !== undefined && Number.isFinite(Number(input.sortOrder)) ? Number(input.sortOrder) : Number(cur.sort_order);

  const upd = await tx.query<any>(
    `UPDATE sales_exchange_reasons
        SET label = $3, description = $4, applies_to = $5, is_active = $6, sort_order = $7
      WHERE company_id = $1 AND id = $2
      RETURNING *, (SELECT COUNT(*)::int FROM sales_exchanges se WHERE se.company_id = $1 AND se.reason_id = $2) AS usage_count`,
    [companyId, reasonId, label, description, appliesTo, isActive, sortOrder]
  );
  const r = upd.rows[0];
  return {
    id: Number(r.id),
    code: r.code,
    label: r.label,
    description: r.description ?? null,
    appliesTo: r.applies_to,
    isSystem: Boolean(r.is_system),
    isActive: Boolean(r.is_active),
    sortOrder: Number(r.sort_order),
    usageCount: Number(r.usage_count ?? 0),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

// ─── Lookup Helpers for Request Creation ────────────────────────────────

export async function listExchangeLookupOptions(
  tx: Transaction,
  companyId: number,
  params: { customerId?: number; invoiceId?: number; deliveryNoteId?: number }
) {
  const customersRes = await tx.query<any>(
    `SELECT id, name, company_name, customer_type
       FROM customers
      WHERE company_id = $1 AND is_active = TRUE
      ORDER BY name ASC`,
    [companyId]
  );

  let invoices: any[] = [];
  if (params.customerId) {
    const invRes = await tx.query<any>(
      `SELECT id, invoice_number, invoice_date, status, total::text, balance_due::text
         FROM invoices
        WHERE company_id = $1 AND customer_id = $2 AND status <> 'voided'
        ORDER BY invoice_date DESC, id DESC`,
      [companyId, params.customerId]
    );
    invoices = invRes.rows.map(r => ({
      id: Number(r.id),
      invoiceNumber: r.invoice_number,
      invoiceDate: toIsoDate(r.invoice_date),
      status: r.status,
      total: mapNum(r.total),
      balanceDue: mapNum(r.balance_due),
    }));
  }

  let deliveries: any[] = [];
  if (params.invoiceId) {
    const invRow = await tx.query<{ customer_id: number }>(
      `SELECT customer_id FROM invoices WHERE company_id = $1 AND id = $2`,
      [companyId, params.invoiceId]
    );
    const cid = invRow.rows[0]?.customer_id;
    if (cid) {
      const delRes = await tx.query<any>(
        `SELECT id, delivery_number, dispatch_date, delivered_at, status, recipient_name, invoice_id
           FROM delivery_notes
          WHERE company_id = $1
            AND status <> 'cancelled'
            AND (invoice_id = $2 OR (invoice_id IS NULL AND customer_id = $3))
          ORDER BY (invoice_id = $2) DESC, COALESCE(delivered_at::date, dispatch_date) DESC, id DESC`,
        [companyId, params.invoiceId, cid]
      );
      const today = new Date().toISOString().slice(0, 10);
      deliveries = delRes.rows.map(r => {
        const origDate = toIsoDate(r.delivered_at ?? r.dispatch_date);
        const deadlineDate = addDaysIso(origDate, EXCHANGE_DEADLINE_DAYS);
        return {
          id: Number(r.id),
          deliveryNumber: r.delivery_number,
          dispatchDate: toIsoDate(r.dispatch_date),
          deliveredAt: r.delivered_at ? String(r.delivered_at) : null,
          originalDeliveryDate: origDate,
          deadlineDate,
          isWithinDeadline: today <= deadlineDate,
          status: r.status,
          recipientName: r.recipient_name ?? null,
          linkedDirectly: Number(r.invoice_id) === Number(params.invoiceId),
        };
      });
    }
  }

  let lines: any[] = [];
  if (params.invoiceId && params.deliveryNoteId) {
    const delRes = await tx.query<any>(
      `SELECT delivered_at, dispatch_date FROM delivery_notes WHERE company_id = $1 AND id = $2`,
      [companyId, params.deliveryNoteId]
    );
    if (delRes.rows.length > 0) {
      const origDate = toIsoDate(delRes.rows[0].delivered_at ?? delRes.rows[0].dispatch_date);
      const deadlineDate = addDaysIso(origDate, EXCHANGE_DEADLINE_DAYS);
      const today = new Date().toISOString().slice(0, 10);

      const lineRes = await tx.query<any>(
        `SELECT il.id AS invoice_line_id,
                il.item_id,
                il.variant_id,
                il.description,
                il.quantity::text AS invoice_qty,
                ii.name AS item_name,
                ii.sku AS item_sku,
                ii.item_type,
                ii.on_hand::text AS on_hand,
                COALESCE((
                  SELECT SUM(se.requested_qty)
                    FROM sales_exchanges se
                   WHERE se.company_id = il.company_id
                     AND se.invoice_line_id = il.id
                     AND se.delivery_note_id = $3
                     AND se.approval_status IN ('draft', 'awaiting_approval', 'approved')
                ), 0)::text AS committed_qty,
                COALESCE((
                  SELECT SUM(se.delivered_replacement_qty)
                    FROM sales_exchanges se
                   WHERE se.company_id = il.company_id
                     AND se.invoice_line_id = il.id
                     AND se.delivery_note_id = $3
                     AND se.overall_status IN ('completed', 'closed')
                ), 0)::text AS exchanged_qty
           FROM invoice_lines il
           JOIN inventory_items ii ON ii.company_id = il.company_id AND ii.id = il.item_id
          WHERE il.company_id = $1
            AND il.invoice_id = $2
            AND ii.item_type IN ('printed_product', 'stationery')
          ORDER BY il.line_order ASC, il.id ASC`,
        [companyId, params.invoiceId, params.deliveryNoteId]
      );
      lines = lineRes.rows.map(r => {
        const originalDeliveredQty = mapNum(r.invoice_qty);
        const committedQty = mapNum(r.committed_qty);
        const previouslyExchangedQty = mapNum(r.exchanged_qty);
        const remainingEligibleQty = Math.max(0, Math.round((originalDeliveredQty - committedQty) * 10000) / 10000);
        return {
          invoiceLineId: Number(r.invoice_line_id),
          itemId: Number(r.item_id),
          variantId: r.variant_id ? Number(r.variant_id) : null,
          productName: r.item_name || r.description,
          productSku: r.item_sku ?? null,
          description: r.description,
          productCategory: r.item_type as ExchangeProductCategory,
          currentStockOnHand: r.item_type === 'stationery' ? mapNum(r.on_hand) : null,
          originalDeliveredQty,
          previouslyExchangedQty,
          activeReservedQty: Math.max(0, Math.round((committedQty - previouslyExchangedQty) * 10000) / 10000),
          remainingEligibleQty,
          originalDeliveryDate: origDate,
          deadlineDate,
          isWithinDeadline: today <= deadlineDate,
        };
      });
    }
  }

  return {
    customers: customersRes.rows.map(c => ({
      id: Number(c.id),
      name: c.name,
      companyName: c.company_name,
      customerType: c.customer_type,
    })),
    invoices,
    deliveries,
    lines,
  };
}

// ─── Status Computation & Closure Validation ────────────────────────────

function computeClosureBlockers(ex: {
  approval_status: string;
  product_category: string;
  requested_qty: string | number;
  returned_qty: string | number;
  inspected_qty: string | number;
  destroyed_qty: string | number;
  produced_qty: string | number;
  issued_qty: string | number;
  delivered_replacement_qty: string | number;
}): string[] {
  const blockers: string[] = [];
  if (ex.approval_status !== 'approved') {
    blockers.push('Exchange request must be approved by an Administrator before closure.');
    return blockers;
  }
  const reqQty = mapNum(ex.requested_qty);
  const retQty = mapNum(ex.returned_qty);
  const inspQty = mapNum(ex.inspected_qty);
  const destQty = mapNum(ex.destroyed_qty);
  const prodQty = mapNum(ex.produced_qty);
  const issueQty = mapNum(ex.issued_qty);
  const delQty = mapNum(ex.delivered_replacement_qty);

  if (retQty < reqQty) {
    blockers.push(`Defective goods return incomplete (${retQty} of ${reqQty} returned).`);
  }
  if (ex.product_category === 'printed_product') {
    if (destQty < retQty || (retQty > 0 && destQty <= 0)) {
      blockers.push(`Formal destruction record incomplete for returned printed products (${destQty} of ${retQty} destroyed).`);
    }
    if (prodQty < reqQty) {
      blockers.push(`Replacement production incomplete (${prodQty} of ${reqQty} produced).`);
    }
  } else {
    if (inspQty < retQty) {
      blockers.push(`Stationery inspection incomplete (${inspQty} of ${retQty} inspected).`);
    }
    if (issueQty < reqQty) {
      blockers.push(`Replacement stationery stock issue incomplete (${issueQty} of ${reqQty} issued).`);
    }
  }
  if (delQty < reqQty) {
    blockers.push(`Replacement delivery incomplete (${delQty} of ${reqQty} delivered).`);
  }
  return blockers;
}

async function refreshExchangeMilestones(tx: Transaction, companyId: number, exchangeId: number): Promise<any> {
  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  const ex = res.rows[0];
  if (!ex) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');

  if (ex.approval_status !== 'approved' || ['closed', 'cancelled'].includes(ex.overall_status)) {
    return ex;
  }

  const reqQty = mapNum(ex.requested_qty);
  const retQty = mapNum(ex.returned_qty);
  const inspQty = mapNum(ex.inspected_qty);
  const destQty = mapNum(ex.destroyed_qty);
  const prodQty = mapNum(ex.produced_qty);
  const issueQty = mapNum(ex.issued_qty);
  const delQty = mapNum(ex.delivered_replacement_qty);

  const returnStatus =
    retQty <= 0 ? 'awaiting_return' : retQty < reqQty ? 'partially_returned' : 'return_received';

  let inspectionStatus = 'not_applicable';
  let destructionStatus = 'not_applicable';
  let productionStatus = ex.production_status;
  let replacementIssueStatus = 'not_applicable';

  if (ex.product_category === 'printed_product') {
    if (retQty <= 0) {
      destructionStatus = 'awaiting_destruction';
    } else if (destQty < retQty) {
      destructionStatus = destQty > 0 ? 'partially_destroyed' : 'awaiting_destruction';
    } else {
      destructionStatus = 'destruction_completed';
    }
    const prRes = await tx.query<{ status: string }>(
      `SELECT status FROM sales_exchange_production_runs WHERE company_id = $1 AND exchange_id = $2`,
      [companyId, exchangeId]
    );
    productionStatus = prRes.rows[0]?.status || (prodQty >= reqQty ? 'replacement_ready' : 'awaiting_production');
  } else {
    if (retQty <= 0) {
      inspectionStatus = 'awaiting_inspection';
    } else if (inspQty < retQty) {
      inspectionStatus = inspQty > 0 ? 'partially_inspected' : 'awaiting_inspection';
    } else {
      inspectionStatus = 'inspection_completed';
    }
    if (issueQty >= reqQty) {
      replacementIssueStatus = 'replacement_ready';
    } else if (issueQty > 0) {
      replacementIssueStatus = 'partially_issued';
    } else {
      replacementIssueStatus = ex.replacement_issue_status === 'insufficient_stock' ? 'insufficient_stock' : 'awaiting_issue';
    }
  }

  const readyQty = ex.product_category === 'printed_product' ? prodQty : issueQty;
  const replacementDeliveryStatus =
    delQty >= reqQty
      ? 'delivered'
      : delQty > 0
      ? 'partially_delivered'
      : readyQty > 0
      ? 'awaiting_replacement_delivery'
      : 'awaiting_replacement_delivery';

  const blockers = computeClosureBlockers(ex);
  let overallStatus: ExchangeOverallStatus;

  if (blockers.length === 0) {
    overallStatus = 'completed';
  } else if (delQty > 0 && delQty < reqQty) {
    overallStatus = 'partially_completed';
  } else if (delQty >= reqQty) {
    // Replacement delivered, but return/inspection/destruction still pending!
    overallStatus = 'partially_completed';
  } else if (ex.product_category === 'printed_product' && productionStatus === 'in_production') {
    overallStatus = 'in_production';
  } else if (ex.product_category === 'printed_product' && prodQty >= reqQty) {
    overallStatus = 'replacement_ready';
  } else if (ex.product_category === 'stationery' && issueQty >= reqQty) {
    overallStatus = 'replacement_ready';
  } else if (ex.return_policy === 'return_before_replacement' && retQty < reqQty) {
    overallStatus = 'awaiting_return';
  } else if (ex.product_category === 'stationery' && retQty >= reqQty && inspQty < retQty) {
    overallStatus = 'awaiting_inspection';
  } else if (ex.product_category === 'printed_product' && retQty >= reqQty && destQty < retQty) {
    overallStatus = 'awaiting_destruction';
  } else if (ex.product_category === 'printed_product' && productionStatus === 'awaiting_production') {
    overallStatus = 'awaiting_production';
  } else if (retQty >= reqQty) {
    overallStatus =
      ex.product_category === 'stationery' && inspQty >= retQty
        ? 'inspection_completed'
        : ex.product_category === 'printed_product' && destQty >= retQty
        ? 'destruction_completed'
        : 'return_received';
  } else {
    overallStatus = 'approved';
  }

  const upd = await tx.query<any>(
    `UPDATE sales_exchanges
        SET return_status = $3,
            inspection_status = $4,
            destruction_status = $5,
            production_status = $6,
            replacement_issue_status = $7,
            replacement_delivery_status = $8,
            overall_status = $9
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    [
      companyId,
      exchangeId,
      returnStatus,
      inspectionStatus,
      destructionStatus,
      productionStatus,
      replacementIssueStatus,
      replacementDeliveryStatus,
      overallStatus,
    ]
  );
  return upd.rows[0];
}

// ─── Mapping ────────────────────────────────────────────────────────────

function mapExchangeRow(r: any): SalesExchangeSummary {
  return {
    id: Number(r.id),
    exchangeNumber: r.exchange_number,
    customerId: Number(r.customer_id),
    customerName: r.customer_name || '',
    invoiceId: Number(r.invoice_id),
    invoiceNumber: r.invoice_number || '',
    invoiceLineId: Number(r.invoice_line_id),
    deliveryNoteId: Number(r.delivery_note_id),
    deliveryNumber: r.delivery_number || '',
    itemId: Number(r.item_id),
    variantId: r.variant_id ? Number(r.variant_id) : null,
    productName: r.product_name_snapshot,
    productSku: r.product_sku_snapshot ?? null,
    productCategory: r.product_category,
    originalDeliveredQty: mapNum(r.original_delivered_qty),
    previouslyExchangedQty: mapNum(r.previously_exchanged_qty),
    remainingEligibleQty: mapNum(r.remaining_eligible_qty),
    requestedQty: mapNum(r.requested_qty),
    returnedQty: mapNum(r.returned_qty),
    inspectedQty: mapNum(r.inspected_qty),
    inspectedReusableQty: mapNum(r.inspected_reusable_qty),
    inspectedDamagedQty: mapNum(r.inspected_damaged_qty),
    destroyedQty: mapNum(r.destroyed_qty),
    producedQty: mapNum(r.produced_qty),
    issuedQty: mapNum(r.issued_qty),
    deliveredReplacementQty: mapNum(r.delivered_replacement_qty),
    originalDeliveryDate: toIsoDate(r.original_delivery_date),
    deadlineDate: toIsoDate(r.deadline_date),
    reportedDate: toIsoDate(r.reported_date),
    submittedAt: r.submitted_at ? String(r.submitted_at) : null,
    isLate: Boolean(r.is_late),
    lateExceptionRequested: Boolean(r.late_exception_requested),
    lateExceptionApproved: Boolean(r.late_exception_approved),
    lateExceptionReason: r.late_exception_reason ?? null,
    lateExceptionApprovedByName: r.late_exception_approved_by_name ?? null,
    lateExceptionApprovedAt: r.late_exception_approved_at ? String(r.late_exception_approved_at) : null,
    reasonId: Number(r.reason_id),
    reasonCode: r.reason_code,
    reasonLabel: r.reason_label,
    problemDescription: r.problem_description,
    internalNotes: r.internal_notes ?? null,
    approvalStatus: r.approval_status,
    approvedByName: r.approved_by_name ?? null,
    approvedAt: r.approved_at ? String(r.approved_at) : null,
    rejectedByName: r.rejected_by_name ?? null,
    rejectedAt: r.rejected_at ? String(r.rejected_at) : null,
    rejectionReason: r.rejection_reason ?? null,
    returnPolicy: r.return_policy ?? null,
    returnPolicyNote: r.return_policy_note ?? null,
    isLocked: Boolean(r.is_locked),
    overallStatus: r.overall_status,
    returnStatus: r.return_status,
    inspectionStatus: r.inspection_status,
    destructionStatus: r.destruction_status,
    productionStatus: r.production_status,
    replacementIssueStatus: r.replacement_issue_status,
    replacementDeliveryStatus: r.replacement_delivery_status,
    internalTransportCostTotal: mapNum(r.transport_cost_total),
    closedAt: r.closed_at ? String(r.closed_at) : null,
    closedByName: r.closed_by_name ?? null,
    closureNotes: r.closure_notes ?? null,
    cancelledAt: r.cancelled_at ? String(r.cancelled_at) : null,
    cancelledByName: r.cancelled_by_name ?? null,
    cancellationReason: r.cancellation_reason ?? null,
    createdBy: r.created_by ? Number(r.created_by) : null,
    createdByName: r.created_by_name ?? null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

// ─── Dashboard & Register ───────────────────────────────────────────────

export async function getSalesExchangeDashboard(
  tx: Transaction,
  companyId: number
): Promise<ExchangeDashboardCounts> {
  const res = await tx.query<any>(
    `SELECT
       COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE overall_status = 'draft')::int AS draft,
       COUNT(*) FILTER (WHERE approval_status = 'awaiting_approval')::int AS awaiting_approval,
       COUNT(*) FILTER (WHERE approval_status = 'approved' AND overall_status NOT IN ('closed', 'cancelled'))::int AS approved,
       COUNT(*) FILTER (WHERE approval_status = 'rejected')::int AS rejected,
       COUNT(*) FILTER (WHERE approval_status = 'approved' AND overall_status NOT IN ('closed','cancelled') AND return_status IN ('awaiting_return', 'partially_returned'))::int AS awaiting_return,
       COUNT(*) FILTER (WHERE approval_status = 'approved' AND overall_status NOT IN ('closed','cancelled') AND product_category = 'stationery' AND inspection_status IN ('awaiting_inspection', 'partially_inspected'))::int AS awaiting_inspection,
       COUNT(*) FILTER (WHERE approval_status = 'approved' AND overall_status NOT IN ('closed','cancelled') AND product_category = 'printed_product' AND destruction_status IN ('awaiting_destruction', 'partially_destroyed'))::int AS awaiting_destruction,
       COUNT(*) FILTER (WHERE approval_status = 'approved' AND overall_status NOT IN ('closed','cancelled') AND product_category = 'printed_product' AND production_status = 'awaiting_production')::int AS awaiting_production,
       COUNT(*) FILTER (WHERE approval_status = 'approved' AND overall_status NOT IN ('closed','cancelled') AND product_category = 'printed_product' AND production_status = 'in_production')::int AS in_production,
       COUNT(*) FILTER (WHERE approval_status = 'approved' AND overall_status NOT IN ('closed','cancelled') AND overall_status = 'replacement_ready')::int AS replacement_ready,
       COUNT(*) FILTER (WHERE approval_status = 'approved' AND overall_status NOT IN ('closed','cancelled') AND replacement_delivery_status IN ('awaiting_replacement_delivery', 'partially_delivered'))::int AS awaiting_replacement_delivery,
       COUNT(*) FILTER (WHERE overall_status = 'partially_completed')::int AS partially_completed,
       COUNT(*) FILTER (WHERE overall_status = 'completed')::int AS completed,
       COUNT(*) FILTER (WHERE overall_status = 'closed')::int AS closed,
       COUNT(*) FILTER (WHERE overall_status = 'cancelled')::int AS cancelled,
       COUNT(*) FILTER (WHERE is_late = TRUE)::int AS late_requests
     FROM sales_exchanges
    WHERE company_id = $1`,
    [companyId]
  );
  const tcRes = await tx.query<{ total: string }>(
    `SELECT COALESCE(SUM(amount), 0)::text AS total FROM sales_exchange_transport_costs WHERE company_id = $1`,
    [companyId]
  );
  const r = res.rows[0] || {};
  return {
    total: Number(r.total ?? 0),
    draft: Number(r.draft ?? 0),
    awaitingApproval: Number(r.awaiting_approval ?? 0),
    approved: Number(r.approved ?? 0),
    rejected: Number(r.rejected ?? 0),
    awaitingReturn: Number(r.awaiting_return ?? 0),
    awaitingInspection: Number(r.awaiting_inspection ?? 0),
    awaitingDestruction: Number(r.awaiting_destruction ?? 0),
    awaitingProduction: Number(r.awaiting_production ?? 0),
    inProduction: Number(r.in_production ?? 0),
    replacementReady: Number(r.replacement_ready ?? 0),
    awaitingReplacementDelivery: Number(r.awaiting_replacement_delivery ?? 0),
    partiallyCompleted: Number(r.partially_completed ?? 0),
    completed: Number(r.completed ?? 0),
    closed: Number(r.closed ?? 0),
    cancelled: Number(r.cancelled ?? 0),
    lateRequests: Number(r.late_requests ?? 0),
    totalInternalTransportCost: mapNum(tcRes.rows[0]?.total),
  };
}

export async function listSalesExchanges(
  tx: Transaction,
  companyId: number,
  filters: {
    search?: string;
    status?: string;
    approvalStatus?: string;
    productCategory?: string;
    customerId?: number;
    isLate?: boolean;
    startDate?: string;
    endDate?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<{ exchanges: SalesExchangeSummary[]; total: number }> {
  const params: unknown[] = [companyId];
  const where: string[] = ['se.company_id = $1'];

  if (filters.status) {
    params.push(filters.status);
    where.push(`se.overall_status = $${params.length}`);
  }
  if (filters.approvalStatus) {
    params.push(filters.approvalStatus);
    where.push(`se.approval_status = $${params.length}`);
  }
  if (filters.productCategory) {
    params.push(filters.productCategory);
    where.push(`se.product_category = $${params.length}`);
  }
  if (filters.customerId) {
    params.push(filters.customerId);
    where.push(`se.customer_id = $${params.length}`);
  }
  if (filters.isLate !== undefined) {
    params.push(filters.isLate);
    where.push(`se.is_late = $${params.length}`);
  }
  if (filters.startDate) {
    params.push(filters.startDate);
    where.push(`se.reported_date >= $${params.length}::date`);
  }
  if (filters.endDate) {
    params.push(filters.endDate);
    where.push(`se.reported_date <= $${params.length}::date`);
  }
  if (filters.search?.trim()) {
    params.push(`%${filters.search.trim().toLowerCase()}%`);
    const p = `$${params.length}`;
    where.push(
      `(LOWER(se.exchange_number) LIKE ${p} OR LOWER(c.name) LIKE ${p} OR LOWER(i.invoice_number) LIKE ${p} OR LOWER(dn.delivery_number) LIKE ${p} OR LOWER(se.product_name_snapshot) LIKE ${p} OR LOWER(se.reason_label) LIKE ${p})`
    );
  }

  const countRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
       FROM sales_exchanges se
       JOIN customers c ON c.company_id = se.company_id AND c.id = se.customer_id
       JOIN invoices i ON i.company_id = se.company_id AND i.id = se.invoice_id
       JOIN delivery_notes dn ON dn.company_id = se.company_id AND dn.id = se.delivery_note_id
      WHERE ${where.join(' AND ')}`,
    params
  );

  const limit = Math.min(Math.max(Number(filters.limit || 100), 1), 500);
  const offset = Math.max(Number(filters.offset || 0), 0);
  params.push(limit, offset);

  const res = await tx.query<any>(
    `SELECT se.*,
            c.name AS customer_name,
            i.invoice_number,
            dn.delivery_number,
            COALESCE((SELECT SUM(tc.amount) FROM sales_exchange_transport_costs tc WHERE tc.company_id = se.company_id AND tc.exchange_id = se.id), 0)::text AS transport_cost_total
       FROM sales_exchanges se
       JOIN customers c ON c.company_id = se.company_id AND c.id = se.customer_id
       JOIN invoices i ON i.company_id = se.company_id AND i.id = se.invoice_id
       JOIN delivery_notes dn ON dn.company_id = se.company_id AND dn.id = se.delivery_note_id
      WHERE ${where.join(' AND ')}
      ORDER BY se.created_at DESC, se.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  return {
    exchanges: res.rows.map(mapExchangeRow),
    total: Number(countRes.rows[0]?.cnt ?? 0),
  };
}

export async function getSalesExchangeById(
  tx: Transaction,
  companyId: number,
  exchangeId: number
): Promise<SalesExchangeDetail> {
  const res = await tx.query<any>(
    `SELECT se.*,
            c.name AS customer_name,
            i.invoice_number,
            i.invoice_date,
            i.status AS invoice_status,
            i.total::text AS invoice_total,
            i.balance_due::text AS invoice_balance_due,
            dn.delivery_number,
            dn.dispatch_date,
            dn.delivered_at,
            dn.status AS delivery_status,
            dn.recipient_name,
            ii.on_hand::text AS current_stock_on_hand,
            COALESCE((SELECT SUM(tc.amount) FROM sales_exchange_transport_costs tc WHERE tc.company_id = se.company_id AND tc.exchange_id = se.id), 0)::text AS transport_cost_total
       FROM sales_exchanges se
       JOIN customers c ON c.company_id = se.company_id AND c.id = se.customer_id
       JOIN invoices i ON i.company_id = se.company_id AND i.id = se.invoice_id
       JOIN delivery_notes dn ON dn.company_id = se.company_id AND dn.id = se.delivery_note_id
       JOIN inventory_items ii ON ii.company_id = se.company_id AND ii.id = se.item_id
      WHERE se.company_id = $1 AND se.id = $2`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  }
  const row = res.rows[0];

  const [attRes, retRes, inspRes, destRes, prodRes, issueRes, delRes, tcRes, auditRes] = await Promise.all([
    tx.query<any>(
      `SELECT * FROM sales_exchange_attachments WHERE company_id = $1 AND exchange_id = $2 ORDER BY created_at DESC, id DESC`,
      [companyId, exchangeId]
    ),
    tx.query<any>(
      `SELECT * FROM sales_exchange_returns WHERE company_id = $1 AND exchange_id = $2 ORDER BY received_date DESC, id DESC`,
      [companyId, exchangeId]
    ),
    tx.query<any>(
      `SELECT * FROM sales_exchange_inspections WHERE company_id = $1 AND exchange_id = $2 ORDER BY inspection_date DESC, id DESC`,
      [companyId, exchangeId]
    ),
    tx.query<any>(
      `SELECT * FROM sales_exchange_destructions WHERE company_id = $1 AND exchange_id = $2 ORDER BY destruction_date DESC, id DESC`,
      [companyId, exchangeId]
    ),
    tx.query<any>(
      `SELECT * FROM sales_exchange_production_runs WHERE company_id = $1 AND exchange_id = $2 LIMIT 1`,
      [companyId, exchangeId]
    ),
    tx.query<any>(
      `SELECT * FROM sales_exchange_stock_issues WHERE company_id = $1 AND exchange_id = $2 ORDER BY issue_date DESC, id DESC`,
      [companyId, exchangeId]
    ),
    tx.query<any>(
      `SELECT * FROM sales_exchange_deliveries WHERE company_id = $1 AND exchange_id = $2 ORDER BY delivered_date DESC, id DESC`,
      [companyId, exchangeId]
    ),
    tx.query<any>(
      `SELECT * FROM sales_exchange_transport_costs WHERE company_id = $1 AND exchange_id = $2 ORDER BY expense_date DESC, id DESC`,
      [companyId, exchangeId]
    ),
    tx.query<any>(
      `SELECT * FROM sales_exchange_audit_log WHERE company_id = $1 AND exchange_id = $2 ORDER BY created_at DESC, id DESC`,
      [companyId, exchangeId]
    ),
  ]);

  const prod = prodRes.rows[0];
  return {
    exchange: mapExchangeRow(row),
    invoice: {
      id: Number(row.invoice_id),
      invoiceNumber: row.invoice_number,
      invoiceDate: toIsoDate(row.invoice_date),
      status: row.invoice_status,
      total: mapNum(row.invoice_total),
      balanceDue: mapNum(row.invoice_balance_due),
    },
    delivery: {
      id: Number(row.delivery_note_id),
      deliveryNumber: row.delivery_number,
      dispatchDate: toIsoDate(row.dispatch_date),
      deliveredAt: row.delivered_at ? String(row.delivered_at) : null,
      status: row.delivery_status,
      recipientName: row.recipient_name ?? null,
    },
    currentStockOnHand: row.product_category === 'stationery' ? mapNum(row.current_stock_on_hand) : null,
    closureBlockers: computeClosureBlockers(row),
    attachments: attRes.rows.map(a => ({
      id: Number(a.id),
      stage: a.stage,
      fileName: a.file_name,
      mimeType: a.mime_type,
      sizeBytes: Number(a.size_bytes ?? 0),
      dataUrl: a.data_url ?? null,
      caption: a.caption ?? null,
      uploadedByName: a.uploaded_by_name ?? null,
      createdAt: String(a.created_at),
    })),
    returns: retRes.rows.map(r => ({
      id: Number(r.id),
      receivedQty: mapNum(r.received_qty),
      receivedDate: toIsoDate(r.received_date),
      collectionMode: r.collection_mode,
      receivedByName: r.received_by_name ?? null,
      conditionNotes: r.condition_notes ?? null,
      createdAt: String(r.created_at),
    })),
    inspections: inspRes.rows.map(i => ({
      id: Number(i.id),
      inspectedQty: mapNum(i.inspected_qty),
      reusableQty: mapNum(i.reusable_qty),
      damagedQty: mapNum(i.damaged_qty),
      outcome: i.outcome,
      inspectionDate: toIsoDate(i.inspection_date),
      inspectedByName: i.inspected_by_name ?? null,
      reusableMovementId: i.reusable_movement_id ? Number(i.reusable_movement_id) : null,
      notes: i.notes ?? null,
      createdAt: String(i.created_at),
    })),
    destructions: destRes.rows.map(d => ({
      id: Number(d.id),
      destroyedQty: mapNum(d.destroyed_qty),
      reason: d.reason,
      destructionMethod: d.destruction_method,
      destructionDate: toIsoDate(d.destruction_date),
      responsibleName: d.responsible_name,
      confirmed: Boolean(d.confirmed),
      notes: d.notes ?? null,
      createdAt: String(d.created_at),
    })),
    productionRun: prod
      ? {
          id: Number(prod.id),
          productionRef: prod.production_ref,
          quantity: mapNum(prod.quantity),
          printingJobId: prod.printing_job_id ? Number(prod.printing_job_id) : null,
          status: prod.status,
          startedAt: prod.started_at ? String(prod.started_at) : null,
          startedByName: prod.started_by_name ?? null,
          completedAt: prod.completed_at ? String(prod.completed_at) : null,
          completedByName: prod.completed_by_name ?? null,
          notes: prod.notes ?? null,
        }
      : null,
    stockIssues: issueRes.rows.map(si => ({
      id: Number(si.id),
      issuedQty: mapNum(si.issued_qty),
      issueDate: toIsoDate(si.issue_date),
      stockMovementId: si.stock_movement_id ? Number(si.stock_movement_id) : null,
      issuedByName: si.issued_by_name ?? null,
      notes: si.notes ?? null,
      createdAt: String(si.created_at),
    })),
    deliveries: delRes.rows.map(d => ({
      id: Number(d.id),
      deliveryNoteId: d.delivery_note_id ? Number(d.delivery_note_id) : null,
      deliveredQty: mapNum(d.delivered_qty),
      deliveredDate: toIsoDate(d.delivered_date),
      deliveredAt: String(d.delivered_at),
      driverName: d.driver_name ?? null,
      vehicleReg: d.vehicle_reg ?? null,
      recipientName: d.recipient_name,
      deliveryRef: d.delivery_ref ?? null,
      notes: d.notes ?? null,
      recordedByName: d.recorded_by_name ?? null,
      createdAt: String(d.created_at),
    })),
    transportCosts: tcRes.rows.map(tc => ({
      id: Number(tc.id),
      costType: tc.cost_type,
      amount: mapNum(tc.amount),
      expenseDate: toIsoDate(tc.expense_date),
      transporterName: tc.transporter_name ?? null,
      referenceNumber: tc.reference_number ?? null,
      description: tc.description,
      linkedTransportExpenseId: tc.linked_transport_expense_id ? Number(tc.linked_transport_expense_id) : null,
      linkedExpenseClaimId: tc.linked_expense_claim_id ? Number(tc.linked_expense_claim_id) : null,
      paidByCompany: Boolean(tc.paid_by_company),
      createdByName: tc.created_by_name ?? null,
      createdAt: String(tc.created_at),
    })),
    auditLog: auditRes.rows.map(a => ({
      id: Number(a.id),
      action: a.action,
      actorUsername: a.actor_username ?? null,
      notes: a.notes ?? null,
      beforeJson: a.before_json ?? null,
      afterJson: a.after_json ?? null,
      createdAt: String(a.created_at),
    })),
  };
}

// ─── Create / Edit / Submit Request ─────────────────────────────────────

export interface CreateSalesExchangeInput {
  customerId: number;
  invoiceId: number;
  invoiceLineId: number;
  deliveryNoteId: number;
  requestedQty: number;
  reasonId: number;
  problemDescription: string;
  internalNotes?: string | null;
  reportedDate?: string;
  lateExceptionRequested?: boolean;
  submitNow?: boolean;
  attachments?: Array<{
    fileName: string;
    mimeType: string;
    sizeBytes?: number;
    dataUrl?: string | null;
    caption?: string | null;
  }>;
}

export async function createSalesExchange(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: CreateSalesExchangeInput
): Promise<SalesExchangeDetail> {
  await ensureDefaultExchangeReasons(tx, companyId);

  const requestedQty = assertPositiveQty(input.requestedQty, 'Requested exchange quantity');
  const problemDescription = String(input.problemDescription || '').trim();
  if (!problemDescription) {
    throw new AccountingError(400, 'Please describe the product defect or supply error', 'DESCRIPTION_REQUIRED');
  }

  // Lock invoice line to prevent concurrent over-exchanges / duplicate reservations
  const lineRes = await tx.query<any>(
    `SELECT il.id, il.invoice_id, il.item_id, il.variant_id, il.description, il.quantity::text AS qty,
            i.customer_id, i.invoice_number, i.status AS invoice_status,
            ii.name AS item_name, ii.sku AS item_sku, ii.item_type
       FROM invoice_lines il
       JOIN invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
       JOIN inventory_items ii ON ii.company_id = il.company_id AND ii.id = il.item_id
      WHERE il.company_id = $1 AND il.id = $2
      FOR UPDATE`,
    [companyId, input.invoiceLineId]
  );
  if (lineRes.rows.length === 0) {
    throw new AccountingError(404, 'Original invoice line not found', 'INVOICE_LINE_NOT_FOUND');
  }
  const line = lineRes.rows[0];
  if (Number(line.invoice_id) !== Number(input.invoiceId)) {
    throw new AccountingError(400, 'Invoice line does not belong to the selected invoice', 'INVOICE_LINE_MISMATCH');
  }
  if (Number(line.customer_id) !== Number(input.customerId)) {
    throw new AccountingError(400, 'Invoice does not belong to the selected customer/school', 'CUSTOMER_INVOICE_MISMATCH');
  }
  if (line.invoice_status === 'voided') {
    throw new AccountingError(400, 'Cannot create an exchange for a voided invoice', 'INVOICE_VOIDED');
  }
  if (!['printed_product', 'stationery'].includes(line.item_type)) {
    throw new AccountingError(
      400,
      'Only printed products and stationery are eligible for sales exchanges',
      'ITEM_TYPE_INELIGIBLE'
    );
  }

  // Verify delivery note & compute 14-day deadline strictly from ORIGINAL DELIVERY DATE (never invoice date!)
  const delRes = await tx.query<any>(
    `SELECT id, customer_id, invoice_id, delivery_number, dispatch_date, delivered_at, status
       FROM delivery_notes
      WHERE company_id = $1 AND id = $2`,
    [companyId, input.deliveryNoteId]
  );
  if (delRes.rows.length === 0) {
    throw new AccountingError(404, 'Original delivery record not found', 'DELIVERY_NOT_FOUND');
  }
  const del = delRes.rows[0];
  if (Number(del.customer_id) !== Number(input.customerId)) {
    throw new AccountingError(400, 'Delivery record does not belong to the selected customer/school', 'CUSTOMER_DELIVERY_MISMATCH');
  }
  if (del.status === 'cancelled') {
    throw new AccountingError(400, 'Cannot create an exchange against a cancelled delivery', 'DELIVERY_CANCELLED');
  }

  const originalDeliveryDate = toIsoDate(del.delivered_at ?? del.dispatch_date);
  const deadlineDate = addDaysIso(originalDeliveryDate, EXCHANGE_DEADLINE_DAYS);
  const reportedDate = toIsoDate(input.reportedDate);
  const isLate = reportedDate > deadlineDate;
  const submitNow = Boolean(input.submitNow);

  if (isLate && !input.lateExceptionRequested) {
    throw new AccountingError(
      400,
      `Exchange request is past the 14-day deadline (delivery: ${originalDeliveryDate}, deadline: ${deadlineDate}, reported: ${reportedDate}). Ordinary late requests are rejected; an Administrator may authorise a late exception if requested.`,
      'EXCHANGE_DEADLINE_EXCEEDED'
    );
  }

  // Validate reason
  const reasonRes = await tx.query<any>(
    `SELECT * FROM sales_exchange_reasons WHERE company_id = $1 AND id = $2`,
    [companyId, input.reasonId]
  );
  if (reasonRes.rows.length === 0 || !reasonRes.rows[0].is_active) {
    throw new AccountingError(400, 'Selected exchange reason is not active or does not exist', 'INVALID_REASON');
  }
  const reason = reasonRes.rows[0];
  if (reason.applies_to !== 'all' && reason.applies_to !== line.item_type) {
    throw new AccountingError(
      400,
      `Exchange reason "${reason.label}" does not apply to ${line.item_type === 'printed_product' ? 'printed products' : 'stationery'}`,
      'REASON_CATEGORY_MISMATCH'
    );
  }

  // Server-side eligible quantity check (prevents duplicates & overlapping requests)
  const usedRes = await tx.query<{ committed: string; exchanged: string }>(
    `SELECT
       COALESCE(SUM(requested_qty) FILTER (WHERE approval_status IN ('draft', 'awaiting_approval', 'approved')), 0)::text AS committed,
       COALESCE(SUM(delivered_replacement_qty) FILTER (WHERE overall_status IN ('completed', 'closed')), 0)::text AS exchanged
     FROM sales_exchanges
    WHERE company_id = $1 AND invoice_line_id = $2 AND delivery_note_id = $3`,
    [companyId, input.invoiceLineId, input.deliveryNoteId]
  );
  const originalDeliveredQty = mapNum(line.qty);
  const committedQty = mapNum(usedRes.rows[0]?.committed);
  const previouslyExchangedQty = mapNum(usedRes.rows[0]?.exchanged);
  const remainingEligibleQty = Math.max(0, Math.round((originalDeliveredQty - committedQty) * 10000) / 10000);

  if (requestedQty > remainingEligibleQty) {
    throw new AccountingError(
      409,
      `Requested quantity (${requestedQty}) exceeds remaining eligible quantity (${remainingEligibleQty} of ${originalDeliveredQty} delivered; ${committedQty} already exchanged or reserved).`,
      'QUANTITY_EXCEEDS_ELIGIBLE'
    );
  }

  const exchangeNumber = await generateExchangeNumber(tx, companyId);
  const approvalStatus = submitNow ? 'awaiting_approval' : 'draft';
  const overallStatus: ExchangeOverallStatus = submitNow ? 'awaiting_approval' : 'draft';

  const ins = await tx.query<any>(
    `INSERT INTO sales_exchanges (
       company_id, exchange_number,
       customer_id, invoice_id, invoice_line_id, delivery_note_id,
       item_id, variant_id, product_name_snapshot, product_sku_snapshot, product_category,
       original_delivered_qty, previously_exchanged_qty, remaining_eligible_qty, requested_qty,
       original_delivery_date, deadline_date, reported_date, submitted_at,
       is_late, late_exception_requested,
       reason_id, reason_code, reason_label, problem_description, internal_notes,
       approval_status, overall_status,
       destruction_status, inspection_status, production_status, replacement_issue_status, replacement_delivery_status,
       created_by, created_by_name, updated_by
     ) VALUES (
       $1,$2,
       $3,$4,$5,$6,
       $7,$8,$9,$10,$11,
       $12,$13,$14,$15,
       $16::date,$17::date,$18::date,$19::timestamptz,
       $20,$21,
       $22,$23,$24,$25,$26,
       $27,$28,
       'not_applicable','not_applicable','not_applicable','not_applicable','not_applicable',
       $29,$30,$29
     ) RETURNING id`,
    [
      companyId,
      exchangeNumber,
      input.customerId,
      input.invoiceId,
      input.invoiceLineId,
      input.deliveryNoteId,
      Number(line.item_id),
      line.variant_id ? Number(line.variant_id) : null,
      line.item_name || line.description,
      line.item_sku ?? null,
      line.item_type,
      originalDeliveredQty,
      previouslyExchangedQty,
      remainingEligibleQty,
      requestedQty,
      originalDeliveryDate,
      deadlineDate,
      reportedDate,
      submitNow ? new Date().toISOString() : null,
      isLate,
      Boolean(isLate && input.lateExceptionRequested),
      Number(reason.id),
      reason.code,
      reason.label,
      problemDescription,
      input.internalNotes ? String(input.internalNotes).trim() : null,
      approvalStatus,
      overallStatus,
      actor.userId ?? null,
      actor.username || 'system',
    ]
  );

  const exchangeId = Number(ins.rows[0].id);

  if (Array.isArray(input.attachments)) {
    for (const att of input.attachments.slice(0, 10)) {
      if (!att?.fileName) continue;
      await tx.query(
        `INSERT INTO sales_exchange_attachments
           (company_id, exchange_id, stage, file_name, mime_type, size_bytes, data_url, caption, uploaded_by, uploaded_by_name)
         VALUES ($1,$2,'request',$3,$4,$5,$6,$7,$8,$9)`,
        [
          companyId,
          exchangeId,
          String(att.fileName).slice(0, 255),
          String(att.mimeType || 'application/octet-stream').slice(0, 120),
          Math.max(0, Number(att.sizeBytes || 0)),
          att.dataUrl ? String(att.dataUrl) : null,
          att.caption ? String(att.caption) : null,
          actor.userId ?? null,
          actor.username || 'system',
        ]
      );
    }
  }

  await recordExchangeAudit(tx, companyId, exchangeId, actor, submitNow ? 'submitted' : 'created', problemDescription, null, {
    exchangeNumber,
    requestedQty,
    remainingEligibleQty,
    originalDeliveryDate,
    deadlineDate,
    isLate,
    lateExceptionRequested: Boolean(isLate && input.lateExceptionRequested),
  });

  if (submitNow) {
    await safeEmitNotification(tx, companyId, actor, {
      eventType: 'sales_exchange.submitted',
      category: 'delivery',
      priority: isLate ? 'high' : 'normal',
      title: `Sales Exchange ${exchangeNumber} submitted${isLate ? ' (Late exception requested)' : ''}`,
      message: `${requestedQty} x ${line.item_name || line.description} reported for ${reason.label}. Awaiting Administrator approval.`,
      exchangeId,
      customerId: Number(input.customerId),
      recipientRole: 'Administrator',
      idempotencyKey: `se:${exchangeId}:submitted`,
    });
  }

  return getSalesExchangeById(tx, companyId, exchangeId);
}

export async function updatePendingSalesExchange(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  input: {
    requestedQty?: number;
    reasonId?: number;
    problemDescription?: string;
    internalNotes?: string | null;
    reportedDate?: string;
    lateExceptionRequested?: boolean;
  }
): Promise<SalesExchangeDetail> {
  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];

  if (ex.is_locked || !['draft', 'awaiting_approval'].includes(ex.approval_status)) {
    throw new AccountingError(
      409,
      'Approved, rejected, or cancelled exchange requests are locked and cannot be edited',
      'EXCHANGE_LOCKED'
    );
  }
  const isCreator = ex.created_by !== null && Number(ex.created_by) === Number(actor.userId);
  if (!isCreator && actor.role !== 'Administrator') {
    throw new AccountingError(403, 'Only the creator or an Administrator can edit a pending request', 'FORBIDDEN');
  }

  // Re-lock invoice line to validate qty
  const usedRes = await tx.query<{ committed: string; orig: string }>(
    `SELECT
       (SELECT quantity::text FROM invoice_lines WHERE company_id = $1 AND id = $2 FOR UPDATE) AS orig,
       COALESCE((
         SELECT SUM(requested_qty)
           FROM sales_exchanges
          WHERE company_id = $1 AND invoice_line_id = $2 AND delivery_note_id = $3
            AND id <> $4
            AND approval_status IN ('draft', 'awaiting_approval', 'approved')
       ), 0)::text AS committed`,
    [companyId, ex.invoice_line_id, ex.delivery_note_id, exchangeId]
  );
  const originalDeliveredQty = mapNum(usedRes.rows[0]?.orig);
  const otherCommitted = mapNum(usedRes.rows[0]?.committed);
  const remainingEligibleQty = Math.max(0, Math.round((originalDeliveredQty - otherCommitted) * 10000) / 10000);

  const requestedQty = input.requestedQty !== undefined ? assertPositiveQty(input.requestedQty, 'Requested quantity') : mapNum(ex.requested_qty);
  if (requestedQty > remainingEligibleQty) {
    throw new AccountingError(
      409,
      `Requested quantity (${requestedQty}) exceeds remaining eligible quantity (${remainingEligibleQty}).`,
      'QUANTITY_EXCEEDS_ELIGIBLE'
    );
  }

  let reasonId = Number(ex.reason_id);
  let reasonCode = ex.reason_code;
  let reasonLabel = ex.reason_label;
  if (input.reasonId !== undefined) {
    const rRes = await tx.query<any>(
      `SELECT * FROM sales_exchange_reasons WHERE company_id = $1 AND id = $2`,
      [companyId, input.reasonId]
    );
    if (rRes.rows.length === 0 || !rRes.rows[0].is_active) {
      throw new AccountingError(400, 'Selected exchange reason is not active', 'INVALID_REASON');
    }
    const r = rRes.rows[0];
    if (r.applies_to !== 'all' && r.applies_to !== ex.product_category) {
      throw new AccountingError(400, 'Reason does not apply to this product category', 'REASON_CATEGORY_MISMATCH');
    }
    reasonId = Number(r.id);
    reasonCode = r.code;
    reasonLabel = r.label;
  }

  const problemDescription =
    input.problemDescription !== undefined ? String(input.problemDescription).trim() : ex.problem_description;
  if (!problemDescription) throw new AccountingError(400, 'Problem description cannot be empty', 'DESCRIPTION_REQUIRED');

  const reportedDate = input.reportedDate ? toIsoDate(input.reportedDate) : toIsoDate(ex.reported_date);
  const deadlineDate = toIsoDate(ex.deadline_date);
  const isLate = reportedDate > deadlineDate;
  const lateExceptionRequested =
    input.lateExceptionRequested !== undefined ? Boolean(input.lateExceptionRequested && isLate) : Boolean(ex.late_exception_requested && isLate);

  if (isLate && !lateExceptionRequested) {
    throw new AccountingError(
      400,
      `Reported date (${reportedDate}) exceeds the 14-day deadline (${deadlineDate}).`,
      'EXCHANGE_DEADLINE_EXCEEDED'
    );
  }

  await tx.query(
    `UPDATE sales_exchanges
        SET requested_qty = $3,
            remaining_eligible_qty = $4,
            reason_id = $5,
            reason_code = $6,
            reason_label = $7,
            problem_description = $8,
            internal_notes = $9,
            reported_date = $10::date,
            is_late = $11,
            late_exception_requested = $12,
            updated_by = $13
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      exchangeId,
      requestedQty,
      remainingEligibleQty,
      reasonId,
      reasonCode,
      reasonLabel,
      problemDescription,
      input.internalNotes !== undefined ? (input.internalNotes ? String(input.internalNotes).trim() : null) : ex.internal_notes,
      reportedDate,
      isLate,
      lateExceptionRequested,
      actor.userId ?? null,
    ]
  );

  await recordExchangeAudit(
    tx,
    companyId,
    exchangeId,
    actor,
    'updated',
    'Pending exchange request updated',
    { requestedQty: mapNum(ex.requested_qty), reasonLabel: ex.reason_label, problemDescription: ex.problem_description },
    { requestedQty, reasonLabel, problemDescription }
  );

  return getSalesExchangeById(tx, companyId, exchangeId);
}

export async function submitSalesExchange(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number
): Promise<SalesExchangeDetail> {
  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];
  if (ex.approval_status !== 'draft') {
    throw new AccountingError(409, 'Only draft exchange requests can be submitted', 'INVALID_STATE');
  }
  if (ex.is_late && !ex.late_exception_requested) {
    throw new AccountingError(400, 'Late requests require requesting an Administrator exception', 'EXCHANGE_DEADLINE_EXCEEDED');
  }

  await tx.query(
    `UPDATE sales_exchanges
        SET approval_status = 'awaiting_approval',
            overall_status = 'awaiting_approval',
            submitted_at = NOW(),
            updated_by = $3
      WHERE company_id = $1 AND id = $2`,
    [companyId, exchangeId, actor.userId ?? null]
  );

  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'submitted', 'Request submitted for Administrator approval');
  await safeEmitNotification(tx, companyId, actor, {
    eventType: 'sales_exchange.submitted',
    category: 'delivery',
    priority: ex.is_late ? 'high' : 'normal',
    title: `Sales Exchange ${ex.exchange_number} submitted`,
    message: `${mapNum(ex.requested_qty)} x ${ex.product_name_snapshot} (${ex.reason_label}) awaiting approval.`,
    exchangeId,
    customerId: Number(ex.customer_id),
    recipientRole: 'Administrator',
    idempotencyKey: `se:${exchangeId}:submitted`,
  });

  return getSalesExchangeById(tx, companyId, exchangeId);
}

// ─── Admin Late Exception, Approval & Rejection ─────────────────────────

export async function authorizeLateException(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  reason: string
): Promise<SalesExchangeDetail> {
  assertAdmin(actor, 'Only an Administrator can authorise a late exchange exception');
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'A reason is required to authorise a late exchange exception', 'EXCEPTION_REASON_REQUIRED');
  }
  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];
  if (!ex.is_late) {
    throw new AccountingError(400, 'This exchange request is within the 14-day deadline', 'NOT_LATE');
  }

  await tx.query(
    `UPDATE sales_exchanges
        SET late_exception_approved = TRUE,
            late_exception_reason = $3,
            late_exception_approved_by = $4,
            late_exception_approved_by_name = $5,
            late_exception_approved_at = NOW(),
            updated_by = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, exchangeId, cleanReason, actor.userId ?? null, actor.username || 'admin']
  );

  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'late_exception_authorized', cleanReason, null, {
    originalDeliveryDate: toIsoDate(ex.original_delivery_date),
    deadlineDate: toIsoDate(ex.deadline_date),
    reportedDate: toIsoDate(ex.reported_date),
    lateExceptionReason: cleanReason,
  });

  await safeEmitNotification(tx, companyId, actor, {
    eventType: 'sales_exchange.late_exception_authorized',
    category: 'delivery',
    priority: 'high',
    title: `Late exception authorised for ${ex.exchange_number}`,
    message: `Administrator ${actor.username} authorised a late exchange exception: ${cleanReason}`,
    exchangeId,
    customerId: Number(ex.customer_id),
    recipientRole: 'Administrator',
    idempotencyKey: `se:${exchangeId}:late_exception_authorized`,
  });

  return getSalesExchangeById(tx, companyId, exchangeId);
}

export async function approveSalesExchange(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  input: {
    returnPolicy: ReturnPolicy;
    returnPolicyNote: string;
    authorizeLateException?: boolean;
    lateExceptionReason?: string;
  }
): Promise<SalesExchangeDetail> {
  assertAdmin(actor, 'Only an Administrator can approve a sales exchange');

  if (!['return_before_replacement', 'replacement_before_return'].includes(input.returnPolicy)) {
    throw new AccountingError(
      400,
      'Administrator must decide whether defective goods must be returned before replacement or replacement is authorised before return.',
      'RETURN_POLICY_REQUIRED'
    );
  }
  const policyNote = String(input.returnPolicyNote || '').trim();
  if (!policyNote) {
    throw new AccountingError(400, 'Please explain the return-before-replacement decision', 'RETURN_POLICY_NOTE_REQUIRED');
  }

  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];
  if (ex.approval_status !== 'awaiting_approval') {
    throw new AccountingError(409, 'Only requests awaiting approval can be approved', 'INVALID_STATE');
  }

  let lateApproved = Boolean(ex.late_exception_approved);
  let lateReason = ex.late_exception_reason;
  if (ex.is_late && !lateApproved) {
    if (input.authorizeLateException && String(input.lateExceptionReason || '').trim()) {
      lateApproved = true;
      lateReason = String(input.lateExceptionReason).trim();
      await tx.query(
        `UPDATE sales_exchanges
            SET late_exception_approved = TRUE,
                late_exception_reason = $3,
                late_exception_approved_by = $4,
                late_exception_approved_by_name = $5,
                late_exception_approved_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, exchangeId, lateReason, actor.userId ?? null, actor.username || 'admin']
      );
      await recordExchangeAudit(tx, companyId, exchangeId, actor, 'late_exception_authorized', lateReason);
      await safeEmitNotification(tx, companyId, actor, {
        eventType: 'sales_exchange.late_exception_authorized',
        category: 'delivery',
        priority: 'high',
        title: `Late exception authorised for ${ex.exchange_number}`,
        message: `Late exchange authorised during approval: ${lateReason}`,
        exchangeId,
        customerId: Number(ex.customer_id),
        recipientRole: 'Administrator',
        idempotencyKey: `se:${exchangeId}:late_exception_authorized`,
      });
    } else {
      throw new AccountingError(
        400,
        'This request is past the 14-day deadline. Authorise a late exception with a reason before approving.',
        'LATE_EXCEPTION_REQUIRED'
      );
    }
  }

  // Re-verify remaining eligible quantity atomically on approval
  const usedRes = await tx.query<{ committed: string; orig: string }>(
    `SELECT
       (SELECT quantity::text FROM invoice_lines WHERE company_id = $1 AND id = $2 FOR UPDATE) AS orig,
       COALESCE((
         SELECT SUM(requested_qty)
           FROM sales_exchanges
          WHERE company_id = $1 AND invoice_line_id = $2 AND delivery_note_id = $3
            AND id <> $4
            AND approval_status IN ('approved')
       ), 0)::text AS committed`,
    [companyId, ex.invoice_line_id, ex.delivery_note_id, exchangeId]
  );
  const origQty = mapNum(usedRes.rows[0]?.orig);
  const otherApproved = mapNum(usedRes.rows[0]?.committed);
  if (mapNum(ex.requested_qty) > origQty - otherApproved) {
    throw new AccountingError(
      409,
      `Cannot approve: requested quantity exceeds remaining un-exchanged quantity (${origQty - otherApproved}).`,
      'QUANTITY_EXCEEDS_ELIGIBLE'
    );
  }

  const isPrinted = ex.product_category === 'printed_product';
  await tx.query(
    `UPDATE sales_exchanges
        SET approval_status = 'approved',
            overall_status = 'approved',
            approved_by = $3,
            approved_by_name = $4,
            approved_at = NOW(),
            return_policy = $5,
            return_policy_note = $6,
            is_locked = TRUE,
            return_status = 'awaiting_return',
            inspection_status = $7,
            destruction_status = $8,
            production_status = $9,
            replacement_issue_status = $10,
            replacement_delivery_status = 'awaiting_replacement_delivery',
            updated_by = $3
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      exchangeId,
      actor.userId ?? null,
      actor.username || 'admin',
      input.returnPolicy,
      policyNote,
      isPrinted ? 'not_applicable' : 'awaiting_inspection',
      isPrinted ? 'awaiting_destruction' : 'not_applicable',
      isPrinted ? 'awaiting_production' : 'not_applicable',
      isPrinted ? 'not_applicable' : 'awaiting_issue',
    ]
  );

  // For printed products, create the single linked replacement production run (idempotent — prevents duplicates)
  if (isPrinted) {
    const prodRef = await generateProductionRef(tx, companyId, ex.exchange_number);
    await tx.query(
      `INSERT INTO sales_exchange_production_runs
         (company_id, exchange_id, production_ref, item_id, quantity, status, notes)
       VALUES ($1, $2, $3, $4, $5, 'awaiting_production', $6)
       ON CONFLICT (company_id, exchange_id) DO NOTHING`,
      [
        companyId,
        exchangeId,
        prodRef,
        Number(ex.item_id),
        mapNum(ex.requested_qty),
        `Replacement production for ${ex.exchange_number} — no charge, no product substitution.`,
      ]
    );
  }

  await refreshExchangeMilestones(tx, companyId, exchangeId);
  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'approved', policyNote, null, {
    returnPolicy: input.returnPolicy,
    returnPolicyNote: policyNote,
    lateExceptionApproved: lateApproved,
  });

  await safeEmitNotification(tx, companyId, actor, {
    eventType: 'sales_exchange.approved',
    category: isPrinted ? 'production' : 'inventory',
    priority: 'normal',
    title: `Sales Exchange ${ex.exchange_number} approved`,
    message: `Approved (${input.returnPolicy === 'return_before_replacement' ? 'return required before replacement' : 'replacement authorised before return'}). ${policyNote}`,
    exchangeId,
    customerId: Number(ex.customer_id),
    recipientRole: isPrinted ? 'ProductionManager' : 'Bookkeeper',
    idempotencyKey: `se:${exchangeId}:approved`,
  });

  return getSalesExchangeById(tx, companyId, exchangeId);
}

export async function rejectSalesExchange(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  reason: string
): Promise<SalesExchangeDetail> {
  assertAdmin(actor, 'Only an Administrator can reject a sales exchange');
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'A rejection reason is required', 'REJECTION_REASON_REQUIRED');
  }
  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];
  if (ex.approval_status !== 'awaiting_approval') {
    throw new AccountingError(409, 'Only requests awaiting approval can be rejected', 'INVALID_STATE');
  }

  await tx.query(
    `UPDATE sales_exchanges
        SET approval_status = 'rejected',
            overall_status = 'rejected',
            rejected_by = $3,
            rejected_by_name = $4,
            rejected_at = NOW(),
            rejection_reason = $5,
            is_locked = TRUE,
            updated_by = $3
      WHERE company_id = $1 AND id = $2`,
    [companyId, exchangeId, actor.userId ?? null, actor.username || 'admin', cleanReason]
  );

  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'rejected', cleanReason);
  await safeEmitNotification(tx, companyId, actor, {
    eventType: 'sales_exchange.rejected',
    category: 'delivery',
    priority: 'normal',
    title: `Sales Exchange ${ex.exchange_number} rejected`,
    message: `Rejected by ${actor.username}: ${cleanReason}`,
    exchangeId,
    customerId: Number(ex.customer_id),
    recipientRole: 'Administrator',
    idempotencyKey: `se:${exchangeId}:rejected`,
  });

  return getSalesExchangeById(tx, companyId, exchangeId);
}

// ─── Defective Goods Return Receipt ─────────────────────────────────────

export async function recordExchangeReturn(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  input: {
    receivedQty: number;
    receivedDate?: string;
    collectionMode?: string;
    conditionNotes?: string | null;
  }
): Promise<SalesExchangeDetail> {
  const qty = assertPositiveQty(input.receivedQty, 'Received return quantity');
  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];
  if (ex.approval_status !== 'approved' || ['closed', 'cancelled'].includes(ex.overall_status)) {
    throw new AccountingError(409, 'Returns can only be recorded for open approved exchanges', 'INVALID_STATE');
  }

  const nextReturned = Math.round((mapNum(ex.returned_qty) + qty) * 10000) / 10000;
  if (nextReturned > mapNum(ex.requested_qty)) {
    throw new AccountingError(
      409,
      `Returned quantity (${nextReturned}) cannot exceed approved exchange quantity (${mapNum(ex.requested_qty)}).`,
      'RETURN_QTY_EXCEEDED'
    );
  }

  const collectionMode = ['company_vehicle', 'third_party', 'customer_dropoff', 'courier'].includes(String(input.collectionMode))
    ? String(input.collectionMode)
    : 'company_vehicle';
  const receivedDate = toIsoDate(input.receivedDate);

  // NOTE: Returned goods NEVER enter saleable inventory here.
  // - Printed products are NEVER restocked (must be destroyed).
  // - Stationery MUST be inspected before any stock adjustment.
  await tx.query(
    `INSERT INTO sales_exchange_returns
       (company_id, exchange_id, received_qty, received_date, collection_mode, received_by, received_by_name, condition_notes)
     VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8)`,
    [
      companyId,
      exchangeId,
      qty,
      receivedDate,
      collectionMode,
      actor.userId ?? null,
      actor.username || 'system',
      input.conditionNotes ? String(input.conditionNotes).trim() : null,
    ]
  );

  await tx.query(
    `UPDATE sales_exchanges SET returned_qty = $3, updated_by = $4 WHERE company_id = $1 AND id = $2`,
    [companyId, exchangeId, nextReturned, actor.userId ?? null]
  );

  await refreshExchangeMilestones(tx, companyId, exchangeId);
  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'return_received', input.conditionNotes || null, null, {
    receivedQty: qty,
    totalReturnedQty: nextReturned,
    receivedDate,
    collectionMode,
  });

  await safeEmitNotification(tx, companyId, actor, {
    eventType: 'sales_exchange.return_received',
    category: ex.product_category === 'printed_product' ? 'production' : 'inventory',
    title: `Defective goods received for ${ex.exchange_number}`,
    message: `${qty} x ${ex.product_name_snapshot} received (${nextReturned}/${mapNum(ex.requested_qty)}). ${ex.product_category === 'printed_product' ? 'Awaiting formal destruction (never restocked).' : 'Awaiting inspection before any stock adjustment.'}`,
    exchangeId,
    customerId: Number(ex.customer_id),
    recipientRole: 'Administrator',
    idempotencyKey: `se:${exchangeId}:return_received:${nextReturned}`,
  });

  return getSalesExchangeById(tx, companyId, exchangeId);
}

// ─── Stationery Inspection (Mandatory before any stock adjustment) ──────

export async function recordStationeryInspection(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  input: {
    reusableQty: number;
    damagedQty: number;
    inspectionDate?: string;
    notes?: string | null;
  }
): Promise<SalesExchangeDetail> {
  const reusableQty = assertNonNegativeQty(input.reusableQty, 'Reusable quantity');
  const damagedQty = assertNonNegativeQty(input.damagedQty, 'Damaged/quarantined quantity');
  const inspectedQty = Math.round((reusableQty + damagedQty) * 10000) / 10000;
  if (inspectedQty <= 0) {
    throw new AccountingError(400, 'Total inspected quantity must be greater than zero', 'INVALID_QUANTITY');
  }

  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];
  if (ex.product_category !== 'stationery') {
    throw new AccountingError(
      400,
      'Stationery inspection applies only to stationery exchanges. Printed products must be destroyed and never restocked.',
      'CATEGORY_MISMATCH'
    );
  }
  if (ex.approval_status !== 'approved' || ['closed', 'cancelled'].includes(ex.overall_status)) {
    throw new AccountingError(409, 'Inspection can only be recorded for open approved exchanges', 'INVALID_STATE');
  }

  const nextInspected = Math.round((mapNum(ex.inspected_qty) + inspectedQty) * 10000) / 10000;
  if (nextInspected > mapNum(ex.returned_qty)) {
    throw new AccountingError(
      409,
      `Inspected quantity (${nextInspected}) cannot exceed returned quantity (${mapNum(ex.returned_qty)}). Receive defective stationery first.`,
      'INSPECTION_EXCEEDS_RETURNED'
    );
  }

  const outcome =
    reusableQty > 0 && damagedQty > 0 ? 'mixed' : reusableQty > 0 ? 'reusable' : 'damaged';
  const inspectionDate = toIsoDate(input.inspectionDate);

  const insInsp = await tx.query<{ id: string }>(
    `INSERT INTO sales_exchange_inspections
       (company_id, exchange_id, item_id, inspected_qty, reusable_qty, damaged_qty, outcome, inspection_date, inspected_by, inspected_by_name, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10,$11)
     RETURNING id`,
    [
      companyId,
      exchangeId,
      Number(ex.item_id),
      inspectedQty,
      reusableQty,
      damagedQty,
      outcome,
      inspectionDate,
      actor.userId ?? null,
      actor.username || 'system',
      input.notes ? String(input.notes).trim() : null,
    ]
  );
  const inspectionId = Number(insInsp.rows[0].id);

  // ONLY reusable quantity is returned to available stock. Damaged quantity stays quarantined/excluded!
  let reusableMovementId: number | null = null;
  if (reusableQty > 0) {
    const itemRes = await tx.query<{ on_hand: string; avg_cost: string; unit_cost: string }>(
      `SELECT on_hand::text, avg_cost::text, unit_cost::text
         FROM inventory_items
        WHERE company_id = $1 AND id = $2
        FOR UPDATE`,
      [companyId, ex.item_id]
    );
    const curOnHand = mapNum(itemRes.rows[0]?.on_hand);
    const nextOnHand = Math.round((curOnHand + reusableQty) * 1000000) / 1000000;
    const unitCost = mapNum(itemRes.rows[0]?.avg_cost || itemRes.rows[0]?.unit_cost);

    await tx.query(
      `UPDATE inventory_items SET on_hand = $3 WHERE company_id = $1 AND id = $2`,
      [companyId, ex.item_id, nextOnHand]
    );

    const movRes = await tx.query<{ id: string }>(
      `INSERT INTO inventory_movements
         (company_id, item_id, variant_id, movement_type, quantity_delta, unit_cost, balance_qty, balance_avg_cost, source_type, source_id)
       VALUES ($1,$2,$3,'return_in',$4,$5,$6,$5,'sales_exchange_inspection',$7)
       RETURNING id`,
      [companyId, ex.item_id, ex.variant_id ?? null, reusableQty, unitCost, nextOnHand, inspectionId]
    );
    reusableMovementId = Number(movRes.rows[0].id);

    await tx.query(
      `UPDATE sales_exchange_inspections SET reusable_movement_id = $3 WHERE company_id = $1 AND id = $2`,
      [companyId, inspectionId, reusableMovementId]
    );
  }

  await tx.query(
    `UPDATE sales_exchanges
        SET inspected_qty = $3,
            inspected_reusable_qty = inspected_reusable_qty + $4,
            inspected_damaged_qty = inspected_damaged_qty + $5,
            updated_by = $6
      WHERE company_id = $1 AND id = $2`,
    [companyId, exchangeId, nextInspected, reusableQty, damagedQty, actor.userId ?? null]
  );

  await refreshExchangeMilestones(tx, companyId, exchangeId);
  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'inspection_completed', input.notes || null, null, {
    inspectedQty,
    reusableQty,
    damagedQty,
    outcome,
    reusableMovementId,
  });

  await safeEmitNotification(tx, companyId, actor, {
    eventType: 'sales_exchange.inspection_completed',
    category: 'inventory',
    title: `Stationery inspection completed for ${ex.exchange_number}`,
    message: `Inspected ${inspectedQty}: ${reusableQty} reusable (restocked), ${damagedQty} damaged/quarantined (excluded from stock).`,
    exchangeId,
    customerId: Number(ex.customer_id),
    recipientRole: 'Administrator',
    idempotencyKey: `se:${exchangeId}:inspection_completed:${nextInspected}`,
  });

  return getSalesExchangeById(tx, companyId, exchangeId);
}

// ─── Printed Product Destruction (Formal Record; Photos OPTIONAL) ───────

export async function recordPrintedDestruction(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  input: {
    destroyedQty: number;
    reason: string;
    destructionMethod?: string;
    destructionDate?: string;
    responsibleName?: string;
    confirmed: boolean;
    notes?: string | null;
    attachments?: Array<{ fileName: string; mimeType: string; sizeBytes?: number; dataUrl?: string | null; caption?: string | null }>;
  }
): Promise<SalesExchangeDetail> {
  const qty = assertPositiveQty(input.destroyedQty, 'Destroyed quantity');
  if (input.confirmed !== true) {
    throw new AccountingError(
      400,
      'You must tick the confirmation checkbox certifying that the defective printed products were destroyed.',
      'DESTRUCTION_CONFIRMATION_REQUIRED'
    );
  }
  const reason = String(input.reason || '').trim();
  if (!reason) {
    throw new AccountingError(400, 'Reason for destruction is required', 'DESTRUCTION_REASON_REQUIRED');
  }

  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];
  if (ex.product_category !== 'printed_product') {
    throw new AccountingError(
      400,
      'Destruction records apply only to printed products. Stationery must follow the inspection workflow.',
      'CATEGORY_MISMATCH'
    );
  }
  if (ex.approval_status !== 'approved' || ['closed', 'cancelled'].includes(ex.overall_status)) {
    throw new AccountingError(409, 'Destruction can only be recorded for open approved exchanges', 'INVALID_STATE');
  }

  const nextDestroyed = Math.round((mapNum(ex.destroyed_qty) + qty) * 10000) / 10000;
  if (nextDestroyed > mapNum(ex.returned_qty)) {
    throw new AccountingError(
      409,
      `Destroyed quantity (${nextDestroyed}) cannot exceed returned defective quantity (${mapNum(ex.returned_qty)}).`,
      'DESTRUCTION_EXCEEDS_RETURNED'
    );
  }

  const method = ['shredding', 'pulping', 'incineration', 'cutting_and_disposal', 'other'].includes(String(input.destructionMethod))
    ? String(input.destructionMethod)
    : 'shredding';
  const responsibleName = String(input.responsibleName || actor.username || 'Staff').trim();
  const destructionDate = toIsoDate(input.destructionDate);

  // NOTE: Defective printed products NEVER enter saleable inventory!
  await tx.query(
    `INSERT INTO sales_exchange_destructions
       (company_id, exchange_id, item_id, destroyed_qty, reason, destruction_method, destruction_date, responsible_user_id, responsible_name, confirmed, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,TRUE,$10,$8)`,
    [
      companyId,
      exchangeId,
      Number(ex.item_id),
      qty,
      reason,
      method,
      destructionDate,
      actor.userId ?? null,
      responsibleName,
      input.notes ? String(input.notes).trim() : null,
    ]
  );

  // Optional attachments (NEVER mandatory!)
  if (Array.isArray(input.attachments)) {
    for (const att of input.attachments.slice(0, 10)) {
      if (!att?.fileName) continue;
      await tx.query(
        `INSERT INTO sales_exchange_attachments
           (company_id, exchange_id, stage, file_name, mime_type, size_bytes, data_url, caption, uploaded_by, uploaded_by_name)
         VALUES ($1,$2,'destruction',$3,$4,$5,$6,$7,$8,$9)`,
        [
          companyId,
          exchangeId,
          String(att.fileName).slice(0, 255),
          String(att.mimeType || 'application/octet-stream').slice(0, 120),
          Math.max(0, Number(att.sizeBytes || 0)),
          att.dataUrl ? String(att.dataUrl) : null,
          att.caption ? String(att.caption) : null,
          actor.userId ?? null,
          actor.username || 'system',
        ]
      );
    }
  }

  await tx.query(
    `UPDATE sales_exchanges SET destroyed_qty = $3, updated_by = $4 WHERE company_id = $1 AND id = $2`,
    [companyId, exchangeId, nextDestroyed, actor.userId ?? null]
  );

  await refreshExchangeMilestones(tx, companyId, exchangeId);
  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'destruction_recorded', reason, null, {
    destroyedQty: qty,
    totalDestroyedQty: nextDestroyed,
    destructionMethod: method,
    destructionDate,
    responsibleName,
    confirmed: true,
  });

  await safeEmitNotification(tx, companyId, actor, {
    eventType: 'sales_exchange.destruction_recorded',
    category: 'production',
    title: `Destruction recorded for ${ex.exchange_number}`,
    message: `${qty} defective printed copies of ${ex.product_name_snapshot} destroyed via ${method} by ${responsibleName}.`,
    exchangeId,
    customerId: Number(ex.customer_id),
    recipientRole: 'Administrator',
    idempotencyKey: `se:${exchangeId}:destruction_recorded:${nextDestroyed}`,
  });

  return getSalesExchangeById(tx, companyId, exchangeId);
}

// ─── Printed Replacement Production (No duplicates, Same Product/Qty) ───

export async function startReplacementProduction(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  input: { printingJobId?: number | null; notes?: string | null } = {}
): Promise<SalesExchangeDetail> {
  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];
  if (ex.product_category !== 'printed_product') {
    throw new AccountingError(400, 'Replacement production applies only to printed products', 'CATEGORY_MISMATCH');
  }
  if (ex.approval_status !== 'approved' || ['closed', 'cancelled'].includes(ex.overall_status)) {
    throw new AccountingError(409, 'Production can only start for open approved exchanges', 'INVALID_STATE');
  }
  if (ex.return_policy === 'return_before_replacement' && mapNum(ex.returned_qty) < mapNum(ex.requested_qty)) {
    throw new AccountingError(
      409,
      'Return-before-replacement policy applies: defective goods must be returned before replacement production can start.',
      'RETURN_REQUIRED_FIRST'
    );
  }

  const prRes = await tx.query<any>(
    `SELECT * FROM sales_exchange_production_runs WHERE company_id = $1 AND exchange_id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (prRes.rows.length === 0) {
    const prodRef = await generateProductionRef(tx, companyId, ex.exchange_number);
    await tx.query(
      `INSERT INTO sales_exchange_production_runs
         (company_id, exchange_id, production_ref, item_id, quantity, status)
       VALUES ($1,$2,$3,$4,$5,'awaiting_production')
       ON CONFLICT (company_id, exchange_id) DO NOTHING`,
      [companyId, exchangeId, prodRef, Number(ex.item_id), mapNum(ex.requested_qty)]
    );
  }
  const curRun = (
    await tx.query<any>(
      `SELECT * FROM sales_exchange_production_runs WHERE company_id = $1 AND exchange_id = $2 FOR UPDATE`,
      [companyId, exchangeId]
    )
  ).rows[0];
  if (curRun.status !== 'awaiting_production') {
    throw new AccountingError(
      409,
      `Replacement production is already ${curRun.status.replace('_', ' ')}. Duplicate production runs are prevented.`,
      'PRODUCTION_ALREADY_STARTED'
    );
  }

  await tx.query(
    `UPDATE sales_exchange_production_runs
        SET status = 'in_production',
            started_at = NOW(),
            started_by = $3,
            started_by_name = $4,
            printing_job_id = COALESCE($5, printing_job_id),
            notes = COALESCE($6, notes)
      WHERE company_id = $1 AND exchange_id = $2`,
    [
      companyId,
      exchangeId,
      actor.userId ?? null,
      actor.username || 'system',
      input.printingJobId ?? null,
      input.notes ? String(input.notes).trim() : null,
    ]
  );

  await refreshExchangeMilestones(tx, companyId, exchangeId);
  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'production_started', input.notes || null, null, {
    productionRef: curRun.production_ref,
    quantity: mapNum(ex.requested_qty),
  });

  await safeEmitNotification(tx, companyId, actor, {
    eventType: 'sales_exchange.production_started',
    category: 'production',
    title: `Replacement production started for ${ex.exchange_number}`,
    message: `Production ${curRun.production_ref} started for ${mapNum(ex.requested_qty)} x ${ex.product_name_snapshot}.`,
    exchangeId,
    customerId: Number(ex.customer_id),
    recipientRole: 'Administrator',
    idempotencyKey: `se:${exchangeId}:production_started`,
  });

  return getSalesExchangeById(tx, companyId, exchangeId);
}

export async function completeReplacementProduction(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  input: { notes?: string | null } = {}
): Promise<SalesExchangeDetail> {
  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];
  if (ex.product_category !== 'printed_product') {
    throw new AccountingError(400, 'Replacement production applies only to printed products', 'CATEGORY_MISMATCH');
  }
  const prRes = await tx.query<any>(
    `SELECT * FROM sales_exchange_production_runs WHERE company_id = $1 AND exchange_id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (prRes.rows.length === 0 || prRes.rows[0].status !== 'in_production') {
    throw new AccountingError(409, 'Replacement production must be in production before marking ready', 'INVALID_STATE');
  }

  await tx.query(
    `UPDATE sales_exchange_production_runs
        SET status = 'replacement_ready',
            completed_at = NOW(),
            completed_by = $3,
            completed_by_name = $4,
            notes = COALESCE($5, notes)
      WHERE company_id = $1 AND exchange_id = $2`,
    [companyId, exchangeId, actor.userId ?? null, actor.username || 'system', input.notes ? String(input.notes).trim() : null]
  );

  await tx.query(
    `UPDATE sales_exchanges SET produced_qty = requested_qty, updated_by = $3 WHERE company_id = $1 AND id = $2`,
    [companyId, exchangeId, actor.userId ?? null]
  );

  await refreshExchangeMilestones(tx, companyId, exchangeId);
  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'replacement_ready', input.notes || null, null, {
    productionRef: prRes.rows[0].production_ref,
    producedQty: mapNum(ex.requested_qty),
  });

  await safeEmitNotification(tx, companyId, actor, {
    eventType: 'sales_exchange.replacement_ready',
    category: 'production',
    title: `Replacement ready for ${ex.exchange_number}`,
    message: `${mapNum(ex.requested_qty)} x ${ex.product_name_snapshot} is ready for replacement delivery.`,
    exchangeId,
    customerId: Number(ex.customer_id),
    recipientRole: 'Administrator',
    idempotencyKey: `se:${exchangeId}:replacement_ready`,
  });

  return getSalesExchangeById(tx, companyId, exchangeId);
}

// ─── Stationery Replacement Stock Issue ─────────────────────────────────

export async function issueStationeryReplacement(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  input: { issuedQty: number; issueDate?: string; notes?: string | null }
): Promise<SalesExchangeDetail> {
  const qty = assertPositiveQty(input.issuedQty, 'Replacement issue quantity');
  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];
  if (ex.product_category !== 'stationery') {
    throw new AccountingError(
      400,
      'Stock issue applies only to stationery exchanges. Printed products require replacement production.',
      'CATEGORY_MISMATCH'
    );
  }
  if (ex.approval_status !== 'approved' || ['closed', 'cancelled'].includes(ex.overall_status)) {
    throw new AccountingError(409, 'Replacement stock can only be issued for open approved exchanges', 'INVALID_STATE');
  }
  if (ex.return_policy === 'return_before_replacement' && mapNum(ex.returned_qty) < mapNum(ex.requested_qty)) {
    throw new AccountingError(
      409,
      'Return-before-replacement policy applies: defective stationery must be returned before issuing replacement stock.',
      'RETURN_REQUIRED_FIRST'
    );
  }

  const nextIssued = Math.round((mapNum(ex.issued_qty) + qty) * 10000) / 10000;
  if (nextIssued > mapNum(ex.requested_qty)) {
    throw new AccountingError(
      409,
      `Total issued quantity (${nextIssued}) cannot exceed approved exchange quantity (${mapNum(ex.requested_qty)}).`,
      'ISSUE_QTY_EXCEEDED'
    );
  }

  const itemRes = await tx.query<{ on_hand: string; avg_cost: string; unit_cost: string }>(
    `SELECT on_hand::text, avg_cost::text, unit_cost::text
       FROM inventory_items
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, ex.item_id]
  );
  const available = mapNum(itemRes.rows[0]?.on_hand);
  if (available < qty) {
    throw new AccountingError(
      409,
      `Insufficient available stock for ${ex.product_name_snapshot}: ${available} on hand, ${qty} required. Exchange remains open until stock is available.`,
      'INSUFFICIENT_STOCK'
    );
  }

  const nextOnHand = Math.round((available - qty) * 1000000) / 1000000;
  const unitCost = mapNum(itemRes.rows[0]?.avg_cost || itemRes.rows[0]?.unit_cost);
  const issueDate = toIsoDate(input.issueDate);

  const issueIns = await tx.query<{ id: string }>(
    `INSERT INTO sales_exchange_stock_issues
       (company_id, exchange_id, item_id, issued_qty, issue_date, issued_by, issued_by_name, notes)
     VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8)
     RETURNING id`,
    [companyId, exchangeId, Number(ex.item_id), qty, issueDate, actor.userId ?? null, actor.username || 'system', input.notes ? String(input.notes).trim() : null]
  );
  const issueId = Number(issueIns.rows[0].id);

  await tx.query(
    `UPDATE inventory_items SET on_hand = $3 WHERE company_id = $1 AND id = $2`,
    [companyId, ex.item_id, nextOnHand]
  );

  const movRes = await tx.query<{ id: string }>(
    `INSERT INTO inventory_movements
       (company_id, item_id, variant_id, movement_type, quantity_delta, unit_cost, balance_qty, balance_avg_cost, source_type, source_id)
     VALUES ($1,$2,$3,'adjustment',$4,$5,$6,$5,'sales_exchange_replacement',$7)
     RETURNING id`,
    [companyId, ex.item_id, ex.variant_id ?? null, -qty, unitCost, nextOnHand, issueId]
  );
  const movId = Number(movRes.rows[0].id);

  await tx.query(
    `UPDATE sales_exchange_stock_issues SET stock_movement_id = $3 WHERE company_id = $1 AND id = $2`,
    [companyId, issueId, movId]
  );
  await tx.query(
    `UPDATE sales_exchanges SET issued_qty = $3, updated_by = $4 WHERE company_id = $1 AND id = $2`,
    [companyId, exchangeId, nextIssued, actor.userId ?? null]
  );

  await refreshExchangeMilestones(tx, companyId, exchangeId);
  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'replacement_issued', input.notes || null, null, {
    issuedQty: qty,
    totalIssuedQty: nextIssued,
    stockMovementId: movId,
    remainingOnHand: nextOnHand,
  });

  if (nextIssued >= mapNum(ex.requested_qty)) {
    await safeEmitNotification(tx, companyId, actor, {
      eventType: 'sales_exchange.replacement_ready',
      category: 'inventory',
      title: `Replacement stationery ready for ${ex.exchange_number}`,
      message: `${nextIssued} x ${ex.product_name_snapshot} issued from stock and ready for replacement delivery.`,
      exchangeId,
      customerId: Number(ex.customer_id),
      recipientRole: 'Administrator',
      idempotencyKey: `se:${exchangeId}:replacement_ready`,
    });
  }

  return getSalesExchangeById(tx, companyId, exchangeId);
}

// ─── Replacement Delivery ───────────────────────────────────────────────

export async function recordReplacementDelivery(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  input: {
    deliveredQty: number;
    deliveredDate?: string;
    recipientName: string;
    driverName?: string | null;
    vehicleReg?: string | null;
    deliveryNoteId?: number | null;
    deliveryRef?: string | null;
    notes?: string | null;
  }
): Promise<SalesExchangeDetail> {
  const qty = assertPositiveQty(input.deliveredQty, 'Delivered quantity');
  const recipientName = String(input.recipientName || '').trim();
  if (!recipientName) throw new AccountingError(400, 'Recipient name is required for replacement delivery', 'RECIPIENT_REQUIRED');

  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];
  if (ex.approval_status !== 'approved' || ['closed', 'cancelled'].includes(ex.overall_status)) {
    throw new AccountingError(409, 'Replacement deliveries can only be recorded for open approved exchanges', 'INVALID_STATE');
  }

  const readyQty = ex.product_category === 'printed_product' ? mapNum(ex.produced_qty) : mapNum(ex.issued_qty);
  const nextDelivered = Math.round((mapNum(ex.delivered_replacement_qty) + qty) * 10000) / 10000;
  if (nextDelivered > readyQty) {
    throw new AccountingError(
      409,
      ex.product_category === 'printed_product'
        ? `Cannot deliver ${nextDelivered} copies before replacement production is completed (${readyQty} ready).`
        : `Cannot deliver ${nextDelivered} units before replacement stock is issued (${readyQty} issued).`,
      'REPLACEMENT_NOT_READY'
    );
  }
  if (nextDelivered > mapNum(ex.requested_qty)) {
    throw new AccountingError(409, 'Delivered quantity cannot exceed approved exchange quantity', 'DELIVERY_QTY_EXCEEDED');
  }

  const deliveredDate = toIsoDate(input.deliveredDate);
  await tx.query(
    `INSERT INTO sales_exchange_deliveries
       (company_id, exchange_id, delivery_note_id, delivered_qty, delivered_date, delivered_at, driver_name, vehicle_reg, recipient_name, delivery_ref, notes, recorded_by, recorded_by_name)
     VALUES ($1,$2,$3,$4,$5::date,NOW(),$6,$7,$8,$9,$10,$11,$12)`,
    [
      companyId,
      exchangeId,
      input.deliveryNoteId ?? null,
      qty,
      deliveredDate,
      input.driverName ? String(input.driverName).trim() : null,
      input.vehicleReg ? String(input.vehicleReg).trim() : null,
      recipientName,
      input.deliveryRef ? String(input.deliveryRef).trim() : null,
      input.notes ? String(input.notes).trim() : null,
      actor.userId ?? null,
      actor.username || 'system',
    ]
  );

  await tx.query(
    `UPDATE sales_exchanges SET delivered_replacement_qty = $3, updated_by = $4 WHERE company_id = $1 AND id = $2`,
    [companyId, exchangeId, nextDelivered, actor.userId ?? null]
  );

  const updated = await refreshExchangeMilestones(tx, companyId, exchangeId);
  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'replacement_delivered', input.notes || null, null, {
    deliveredQty: qty,
    totalDeliveredQty: nextDelivered,
    recipientName,
    deliveredDate,
    deliveryRef: input.deliveryRef ?? null,
  });

  await safeEmitNotification(tx, companyId, actor, {
    eventType: 'sales_exchange.replacement_delivered',
    category: 'delivery',
    title: `Replacement delivered for ${ex.exchange_number}`,
    message: `${qty} x ${ex.product_name_snapshot} delivered to ${recipientName} (${nextDelivered}/${mapNum(ex.requested_qty)}). Status: ${updated.overall_status}.`,
    exchangeId,
    customerId: Number(ex.customer_id),
    recipientRole: 'Administrator',
    idempotencyKey: `se:${exchangeId}:replacement_delivered:${nextDelivered}`,
  });

  return getSalesExchangeById(tx, companyId, exchangeId);
}

// ─── Strict Closure & Cancellation ──────────────────────────────────────

export async function closeSalesExchange(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  closureNotes?: string | null
): Promise<SalesExchangeDetail> {
  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];
  if (ex.overall_status === 'closed') {
    throw new AccountingError(409, 'This sales exchange is already closed', 'ALREADY_CLOSED');
  }

  const blockers = computeClosureBlockers(ex);
  if (blockers.length > 0) {
    throw new AccountingError(
      409,
      `Cannot close exchange yet: ${blockers.join(' ')}`,
      'CLOSURE_BLOCKED'
    );
  }

  await tx.query(
    `UPDATE sales_exchanges
        SET overall_status = 'closed',
            closed_at = NOW(),
            closed_by = $3,
            closed_by_name = $4,
            closure_notes = $5,
            updated_by = $3
      WHERE company_id = $1 AND id = $2`,
    [companyId, exchangeId, actor.userId ?? null, actor.username || 'system', closureNotes ? String(closureNotes).trim() : null]
  );

  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'closed', closureNotes || 'Exchange completed and closed');
  await safeEmitNotification(tx, companyId, actor, {
    eventType: 'sales_exchange.closed',
    category: 'delivery',
    title: `Sales Exchange ${ex.exchange_number} closed`,
    message: `All required return, ${ex.product_category === 'printed_product' ? 'destruction, production' : 'inspection, stock issue'}, and replacement delivery milestones are completed.`,
    exchangeId,
    customerId: Number(ex.customer_id),
    recipientRole: 'Administrator',
    idempotencyKey: `se:${exchangeId}:closed`,
  });

  return getSalesExchangeById(tx, companyId, exchangeId);
}

export async function cancelSalesExchange(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  reason: string
): Promise<SalesExchangeDetail> {
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw new AccountingError(400, 'A cancellation reason is required', 'CANCELLATION_REASON_REQUIRED');

  const res = await tx.query<any>(
    `SELECT * FROM sales_exchanges WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, exchangeId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');
  const ex = res.rows[0];
  if (['closed', 'cancelled'].includes(ex.overall_status)) {
    throw new AccountingError(409, 'Exchange is already closed or cancelled', 'INVALID_STATE');
  }
  if (ex.approval_status === 'approved' && actor.role !== 'Administrator') {
    throw new AccountingError(403, 'Only an Administrator can cancel an approved exchange', 'ADMIN_REQUIRED');
  }
  if (mapNum(ex.delivered_replacement_qty) > 0 || mapNum(ex.issued_qty) > 0 || mapNum(ex.destroyed_qty) > 0) {
    throw new AccountingError(
      409,
      'Cannot cancel an exchange after stock issues, destruction, or replacement deliveries have already been recorded.',
      'CANCEL_BLOCKED'
    );
  }

  await tx.query(
    `UPDATE sales_exchanges
        SET approval_status = 'cancelled',
            overall_status = 'cancelled',
            cancelled_at = NOW(),
            cancelled_by = $3,
            cancelled_by_name = $4,
            cancellation_reason = $5,
            is_locked = TRUE,
            updated_by = $3
      WHERE company_id = $1 AND id = $2`,
    [companyId, exchangeId, actor.userId ?? null, actor.username || 'system', cleanReason]
  );

  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'cancelled', cleanReason);
  return getSalesExchangeById(tx, companyId, exchangeId);
}

// ─── Internal Exchange Transport Costs (NO Transport Reserve contribution!) ─

export async function addExchangeTransportCost(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  input: {
    costType: string;
    amount: number;
    expenseDate?: string;
    transporterName?: string | null;
    referenceNumber?: string | null;
    description: string;
    linkedTransportExpenseId?: number | null;
    linkedExpenseClaimId?: number | null;
  }
): Promise<SalesExchangeDetail> {
  const amount = assertPositiveQty(input.amount, 'Transport cost amount');
  const description = String(input.description || '').trim();
  if (!description) throw new AccountingError(400, 'Transport expense description is required', 'DESCRIPTION_REQUIRED');

  const validTypes = ['defective_collection', 'replacement_delivery', 'third_party_transporter', 'fuel', 'loading_handling', 'other'];
  const costType = validTypes.includes(String(input.costType)) ? String(input.costType) : 'other';

  const exRes = await tx.query<{ id: number }>(
    `SELECT id FROM sales_exchanges WHERE company_id = $1 AND id = $2`,
    [companyId, exchangeId]
  );
  if (exRes.rows.length === 0) throw new AccountingError(404, 'Sales exchange not found', 'EXCHANGE_NOT_FOUND');

  // Strictly internal record: NEVER charges customer, NEVER creates invoice,
  // and NEVER creates a Transport Reserve contribution in transport_reserve_ledger!
  await tx.query(
    `INSERT INTO sales_exchange_transport_costs
       (company_id, exchange_id, cost_type, amount, expense_date, transporter_name, reference_number, description,
        linked_transport_expense_id, linked_expense_claim_id, paid_by_company, created_by, created_by_name)
     VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,TRUE,$11,$12)`,
    [
      companyId,
      exchangeId,
      costType,
      amount,
      toIsoDate(input.expenseDate),
      input.transporterName ? String(input.transporterName).trim() : null,
      input.referenceNumber ? String(input.referenceNumber).trim() : null,
      description,
      input.linkedTransportExpenseId ?? null,
      input.linkedExpenseClaimId ?? null,
      actor.userId ?? null,
      actor.username || 'system',
    ]
  );

  await recordExchangeAudit(tx, companyId, exchangeId, actor, 'transport_cost_recorded', description, null, {
    costType,
    amount,
    paidByCompany: true,
    internalOnly: true,
  });

  return getSalesExchangeById(tx, companyId, exchangeId);
}

export async function addExchangeAttachment(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  exchangeId: number,
  input: {
    stage?: string;
    fileName: string;
    mimeType?: string;
    sizeBytes?: number;
    dataUrl?: string | null;
    caption?: string | null;
  }
): Promise<SalesExchangeDetail> {
  const fileName = String(input.fileName || '').trim();
  if (!fileName) throw new AccountingError(400, 'File name is required', 'FILE_NAME_REQUIRED');
  const stage = ['request', 'return', 'inspection', 'destruction', 'production', 'delivery', 'transport'].includes(String(input.stage))
    ? String(input.stage)
    : 'request';

  await tx.query(
    `INSERT INTO sales_exchange_attachments
       (company_id, exchange_id, stage, file_name, mime_type, size_bytes, data_url, caption, uploaded_by, uploaded_by_name)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      companyId,
      exchangeId,
      stage,
      fileName.slice(0, 255),
      String(input.mimeType || 'application/octet-stream').slice(0, 120),
      Math.max(0, Number(input.sizeBytes || 0)),
      input.dataUrl ? String(input.dataUrl) : null,
      input.caption ? String(input.caption) : null,
      actor.userId ?? null,
      actor.username || 'system',
    ]
  );
  return getSalesExchangeById(tx, companyId, exchangeId);
}

// ─── All 10 Reports + Safe CSV Export ───────────────────────────────────

export interface ExchangeReportResult {
  reportType: ExchangeReportType;
  title: string;
  columns: Array<{ key: string; label: string }>;
  rows: Array<Record<string, unknown>>;
  totals?: Record<string, number>;
}

export async function getSalesExchangeReport(
  tx: Transaction,
  companyId: number,
  reportType: ExchangeReportType,
  filters: { startDate?: string; endDate?: string; customerId?: number; productCategory?: string } = {}
): Promise<ExchangeReportResult> {
  const params: unknown[] = [companyId];
  const dateWhere = (col: string): string => {
    const parts: string[] = [];
    if (filters.startDate) {
      params.push(filters.startDate);
      parts.push(`${col} >= $${params.length}::date`);
    }
    if (filters.endDate) {
      params.push(filters.endDate);
      parts.push(`${col} <= $${params.length}::date`);
    }
    return parts.length ? ` AND ${parts.join(' AND ')}` : '';
  };

  switch (reportType) {
    case 'register': {
      const df = dateWhere('se.reported_date');
      const res = await tx.query<any>(
        `SELECT se.exchange_number, se.reported_date, c.name AS customer_name, i.invoice_number,
                dn.delivery_number, se.product_name_snapshot AS product_name, se.product_category,
                se.requested_qty::text, se.approval_status, se.overall_status, se.is_late,
                se.deadline_date, se.reason_label
           FROM sales_exchanges se
           JOIN customers c ON c.company_id = se.company_id AND c.id = se.customer_id
           JOIN invoices i ON i.company_id = se.company_id AND i.id = se.invoice_id
           JOIN delivery_notes dn ON dn.company_id = se.company_id AND dn.id = se.delivery_note_id
          WHERE se.company_id = $1${df}
          ORDER BY se.reported_date DESC, se.id DESC`,
        params
      );
      return {
        reportType,
        title: 'Sales Exchange Register',
        columns: [
          { key: 'exchangeNumber', label: 'Exchange Ref' },
          { key: 'reportedDate', label: 'Reported Date' },
          { key: 'customerName', label: 'Customer / School' },
          { key: 'invoiceNumber', label: 'Original Invoice' },
          { key: 'deliveryNumber', label: 'Original Delivery' },
          { key: 'productName', label: 'Product' },
          { key: 'productCategory', label: 'Category' },
          { key: 'requestedQty', label: 'Requested Qty' },
          { key: 'reasonLabel', label: 'Reason' },
          { key: 'approvalStatus', label: 'Approval' },
          { key: 'overallStatus', label: 'Operational Status' },
          { key: 'deadlineStatus', label: 'Deadline' },
        ],
        rows: res.rows.map(r => ({
          exchangeNumber: r.exchange_number,
          reportedDate: toIsoDate(r.reported_date),
          customerName: r.customer_name,
          invoiceNumber: r.invoice_number,
          deliveryNumber: r.delivery_number,
          productName: r.product_name,
          productCategory: r.product_category,
          requestedQty: mapNum(r.requested_qty),
          reasonLabel: r.reason_label,
          approvalStatus: r.approval_status,
          overallStatus: r.overall_status,
          deadlineStatus: r.is_late ? `Late (due ${toIsoDate(r.deadline_date)})` : `Within 14d (due ${toIsoDate(r.deadline_date)})`,
        })),
      };
    }

    case 'details': {
      const df = dateWhere('se.reported_date');
      const res = await tx.query<any>(
        `SELECT se.*, c.name AS customer_name, i.invoice_number, dn.delivery_number,
                COALESCE((SELECT SUM(tc.amount) FROM sales_exchange_transport_costs tc WHERE tc.company_id = se.company_id AND tc.exchange_id = se.id), 0)::text AS transport_cost
           FROM sales_exchanges se
           JOIN customers c ON c.company_id = se.company_id AND c.id = se.customer_id
           JOIN invoices i ON i.company_id = se.company_id AND i.id = se.invoice_id
           JOIN delivery_notes dn ON dn.company_id = se.company_id AND dn.id = se.delivery_note_id
          WHERE se.company_id = $1${df}
          ORDER BY se.reported_date DESC, se.id DESC`,
        params
      );
      return {
        reportType,
        title: 'Exchange Details Report',
        columns: [
          { key: 'exchangeNumber', label: 'Exchange Ref' },
          { key: 'customerName', label: 'Customer / School' },
          { key: 'invoiceNumber', label: 'Invoice' },
          { key: 'productName', label: 'Product' },
          { key: 'requestedQty', label: 'Req Qty' },
          { key: 'returnedQty', label: 'Returned Qty' },
          { key: 'inspectedQty', label: 'Inspected Qty' },
          { key: 'destroyedQty', label: 'Destroyed Qty' },
          { key: 'producedQty', label: 'Produced Qty' },
          { key: 'issuedQty', label: 'Issued Qty' },
          { key: 'deliveredQty', label: 'Delivered Qty' },
          { key: 'returnPolicy', label: 'Return Policy' },
          { key: 'internalTransportCost', label: 'Internal Transport Cost' },
          { key: 'overallStatus', label: 'Status' },
        ],
        rows: res.rows.map(r => ({
          exchangeNumber: r.exchange_number,
          customerName: r.customer_name,
          invoiceNumber: r.invoice_number,
          productName: r.product_name_snapshot,
          requestedQty: mapNum(r.requested_qty),
          returnedQty: mapNum(r.returned_qty),
          inspectedQty: mapNum(r.inspected_qty),
          destroyedQty: mapNum(r.destroyed_qty),
          producedQty: mapNum(r.produced_qty),
          issuedQty: mapNum(r.issued_qty),
          deliveredQty: mapNum(r.delivered_replacement_qty),
          returnPolicy: r.return_policy || '—',
          internalTransportCost: mapNum(r.transport_cost),
          overallStatus: r.overall_status,
        })),
      };
    }

    case 'by-product': {
      const df = dateWhere('se.reported_date');
      const res = await tx.query<any>(
        `SELECT se.product_name_snapshot AS product_name, se.product_sku_snapshot AS sku, se.product_category,
                COUNT(*)::int AS exchange_count,
                SUM(se.requested_qty)::text AS total_requested_qty,
                SUM(se.returned_qty)::text AS total_returned_qty,
                SUM(se.destroyed_qty)::text AS total_destroyed_qty,
                SUM(se.inspected_reusable_qty)::text AS total_reusable_qty,
                SUM(se.inspected_damaged_qty)::text AS total_damaged_qty
           FROM sales_exchanges se
          WHERE se.company_id = $1 AND se.approval_status NOT IN ('rejected', 'cancelled')${df}
          GROUP BY se.product_name_snapshot, se.product_sku_snapshot, se.product_category
          ORDER BY SUM(se.requested_qty) DESC`,
        params
      );
      return {
        reportType,
        title: 'Defective Products by Product',
        columns: [
          { key: 'productName', label: 'Product' },
          { key: 'sku', label: 'SKU' },
          { key: 'productCategory', label: 'Category' },
          { key: 'exchangeCount', label: 'Exchanges' },
          { key: 'totalRequestedQty', label: 'Total Defect Qty' },
          { key: 'totalReturnedQty', label: 'Returned Qty' },
          { key: 'totalDestroyedQty', label: 'Destroyed Qty' },
          { key: 'totalReusableQty', label: 'Reusable Qty' },
          { key: 'totalDamagedQty', label: 'Damaged/Quarantined' },
        ],
        rows: res.rows.map(r => ({
          productName: r.product_name,
          sku: r.sku || '—',
          productCategory: r.product_category,
          exchangeCount: Number(r.exchange_count),
          totalRequestedQty: mapNum(r.total_requested_qty),
          totalReturnedQty: mapNum(r.total_returned_qty),
          totalDestroyedQty: mapNum(r.total_destroyed_qty),
          totalReusableQty: mapNum(r.total_reusable_qty),
          totalDamagedQty: mapNum(r.total_damaged_qty),
        })),
      };
    }

    case 'reasons': {
      const df = dateWhere('se.reported_date');
      const res = await tx.query<any>(
        `SELECT se.reason_label, se.product_category,
                COUNT(*)::int AS exchange_count,
                SUM(se.requested_qty)::text AS total_qty
           FROM sales_exchanges se
          WHERE se.company_id = $1${df}
          GROUP BY se.reason_label, se.product_category
          ORDER BY COUNT(*) DESC, SUM(se.requested_qty) DESC`,
        params
      );
      return {
        reportType,
        title: 'Exchange Reasons Analysis',
        columns: [
          { key: 'reasonLabel', label: 'Exchange Reason' },
          { key: 'productCategory', label: 'Product Category' },
          { key: 'exchangeCount', label: 'Number of Exchanges' },
          { key: 'totalQty', label: 'Total Units Affected' },
        ],
        rows: res.rows.map(r => ({
          reasonLabel: r.reason_label,
          productCategory: r.product_category,
          exchangeCount: Number(r.exchange_count),
          totalQty: mapNum(r.total_qty),
        })),
      };
    }

    case 'by-customer': {
      const df = dateWhere('se.reported_date');
      const res = await tx.query<any>(
        `SELECT c.name AS customer_name, c.customer_type,
                COUNT(*)::int AS exchange_count,
                SUM(se.requested_qty)::text AS total_qty,
                COUNT(*) FILTER (WHERE se.is_late = TRUE)::int AS late_count,
                COALESCE(SUM((SELECT SUM(tc.amount) FROM sales_exchange_transport_costs tc WHERE tc.company_id = se.company_id AND tc.exchange_id = se.id)), 0)::text AS transport_cost
           FROM sales_exchanges se
           JOIN customers c ON c.company_id = se.company_id AND c.id = se.customer_id
          WHERE se.company_id = $1${df}
          GROUP BY c.id, c.name, c.customer_type
          ORDER BY COUNT(*) DESC, SUM(se.requested_qty) DESC`,
        params
      );
      return {
        reportType,
        title: 'Exchanges by Customer / School',
        columns: [
          { key: 'customerName', label: 'Customer / School' },
          { key: 'customerType', label: 'Type' },
          { key: 'exchangeCount', label: 'Exchanges' },
          { key: 'totalQty', label: 'Total Qty' },
          { key: 'lateCount', label: 'Late Requests' },
          { key: 'internalTransportCost', label: 'Internal Transport Cost' },
        ],
        rows: res.rows.map(r => ({
          customerName: r.customer_name,
          customerType: r.customer_type,
          exchangeCount: Number(r.exchange_count),
          totalQty: mapNum(r.total_qty),
          lateCount: Number(r.late_count),
          internalTransportCost: mapNum(r.transport_cost),
        })),
      };
    }

    case 'destructions': {
      const df = dateWhere('d.destruction_date');
      const res = await tx.query<any>(
        `SELECT d.destruction_date, se.exchange_number, se.product_name_snapshot AS product_name,
                d.destroyed_qty::text, d.destruction_method, d.reason, d.responsible_name, d.confirmed
           FROM sales_exchange_destructions d
           JOIN sales_exchanges se ON se.company_id = d.company_id AND se.id = d.exchange_id
          WHERE d.company_id = $1${df}
          ORDER BY d.destruction_date DESC, d.id DESC`,
        params
      );
      return {
        reportType,
        title: 'Printed Product Destruction Register',
        columns: [
          { key: 'destructionDate', label: 'Destruction Date' },
          { key: 'exchangeNumber', label: 'Exchange Ref' },
          { key: 'productName', label: 'Printed Product' },
          { key: 'destroyedQty', label: 'Qty Destroyed' },
          { key: 'destructionMethod', label: 'Method' },
          { key: 'reason', label: 'Reason' },
          { key: 'responsibleName', label: 'Responsible Staff' },
          { key: 'confirmed', label: 'Confirmed' },
        ],
        rows: res.rows.map(r => ({
          destructionDate: toIsoDate(r.destruction_date),
          exchangeNumber: r.exchange_number,
          productName: r.product_name,
          destroyedQty: mapNum(r.destroyed_qty),
          destructionMethod: r.destruction_method,
          reason: r.reason,
          responsibleName: r.responsible_name,
          confirmed: r.confirmed ? 'Yes' : 'No',
        })),
      };
    }

    case 'inspections': {
      const df = dateWhere('ins.inspection_date');
      const res = await tx.query<any>(
        `SELECT ins.inspection_date, se.exchange_number, se.product_name_snapshot AS product_name,
                ins.inspected_qty::text, ins.reusable_qty::text, ins.damaged_qty::text,
                ins.outcome, ins.inspected_by_name, ins.notes
           FROM sales_exchange_inspections ins
           JOIN sales_exchanges se ON se.company_id = ins.company_id AND se.id = ins.exchange_id
          WHERE ins.company_id = $1${df}
          ORDER BY ins.inspection_date DESC, ins.id DESC`,
        params
      );
      return {
        reportType,
        title: 'Stationery Inspection and Stock Disposition Report',
        columns: [
          { key: 'inspectionDate', label: 'Inspection Date' },
          { key: 'exchangeNumber', label: 'Exchange Ref' },
          { key: 'productName', label: 'Stationery Item' },
          { key: 'inspectedQty', label: 'Inspected Qty' },
          { key: 'reusableQty', label: 'Reusable (Restocked)' },
          { key: 'damagedQty', label: 'Damaged / Quarantined' },
          { key: 'outcome', label: 'Outcome' },
          { key: 'inspectedByName', label: 'Inspected By' },
          { key: 'notes', label: 'Notes' },
        ],
        rows: res.rows.map(r => ({
          inspectionDate: toIsoDate(r.inspection_date),
          exchangeNumber: r.exchange_number,
          productName: r.product_name,
          inspectedQty: mapNum(r.inspected_qty),
          reusableQty: mapNum(r.reusable_qty),
          damagedQty: mapNum(r.damaged_qty),
          outcome: r.outcome,
          inspectedByName: r.inspected_by_name || '—',
          notes: r.notes || '',
        })),
      };
    }

    case 'production': {
      const df = dateWhere('COALESCE(pr.started_at::date, pr.created_at::date)');
      const res = await tx.query<any>(
        `SELECT pr.production_ref, se.exchange_number, se.product_name_snapshot AS product_name,
                pr.quantity::text, pr.status, pr.started_at, pr.completed_at, pr.started_by_name, pr.completed_by_name
           FROM sales_exchange_production_runs pr
           JOIN sales_exchanges se ON se.company_id = pr.company_id AND se.id = pr.exchange_id
          WHERE pr.company_id = $1${df}
          ORDER BY pr.created_at DESC, pr.id DESC`,
        params
      );
      return {
        reportType,
        title: 'Replacement Production Report',
        columns: [
          { key: 'productionRef', label: 'Production Ref' },
          { key: 'exchangeNumber', label: 'Exchange Ref' },
          { key: 'productName', label: 'Printed Product' },
          { key: 'quantity', label: 'Quantity' },
          { key: 'status', label: 'Production Status' },
          { key: 'startedDate', label: 'Started' },
          { key: 'completedDate', label: 'Completed' },
          { key: 'startedByName', label: 'Started By' },
        ],
        rows: res.rows.map(r => ({
          productionRef: r.production_ref,
          exchangeNumber: r.exchange_number,
          productName: r.product_name,
          quantity: mapNum(r.quantity),
          status: r.status,
          startedDate: r.started_at ? toIsoDate(r.started_at) : '—',
          completedDate: r.completed_at ? toIsoDate(r.completed_at) : '—',
          startedByName: r.started_by_name || '—',
        })),
      };
    }

    case 'deliveries': {
      const df = dateWhere('d.delivered_date');
      const res = await tx.query<any>(
        `SELECT d.delivered_date, se.exchange_number, c.name AS customer_name,
                se.product_name_snapshot AS product_name, d.delivered_qty::text,
                d.recipient_name, d.driver_name, d.vehicle_reg, d.delivery_ref
           FROM sales_exchange_deliveries d
           JOIN sales_exchanges se ON se.company_id = d.company_id AND se.id = d.exchange_id
           JOIN customers c ON c.company_id = se.company_id AND c.id = se.customer_id
          WHERE d.company_id = $1${df}
          ORDER BY d.delivered_date DESC, d.id DESC`,
        params
      );
      return {
        reportType,
        title: 'Replacement Delivery Report',
        columns: [
          { key: 'deliveredDate', label: 'Delivered Date' },
          { key: 'exchangeNumber', label: 'Exchange Ref' },
          { key: 'customerName', label: 'Customer / School' },
          { key: 'productName', label: 'Product' },
          { key: 'deliveredQty', label: 'Delivered Qty' },
          { key: 'recipientName', label: 'Recipient' },
          { key: 'driverName', label: 'Driver' },
          { key: 'vehicleReg', label: 'Vehicle' },
          { key: 'deliveryRef', label: 'Delivery Ref' },
        ],
        rows: res.rows.map(r => ({
          deliveredDate: toIsoDate(r.delivered_date),
          exchangeNumber: r.exchange_number,
          customerName: r.customer_name,
          productName: r.product_name,
          deliveredQty: mapNum(r.delivered_qty),
          recipientName: r.recipient_name,
          driverName: r.driver_name || '—',
          vehicleReg: r.vehicle_reg || '—',
          deliveryRef: r.delivery_ref || '—',
        })),
      };
    }

    case 'transport-costs': {
      const df = dateWhere('tc.expense_date');
      const res = await tx.query<any>(
        `SELECT tc.expense_date, se.exchange_number, c.name AS customer_name,
                tc.cost_type, tc.amount::text, tc.transporter_name, tc.reference_number,
                tc.description, tc.paid_by_company
           FROM sales_exchange_transport_costs tc
           JOIN sales_exchanges se ON se.company_id = tc.company_id AND se.id = tc.exchange_id
           JOIN customers c ON c.company_id = se.company_id AND c.id = se.customer_id
          WHERE tc.company_id = $1${df}
          ORDER BY tc.expense_date DESC, tc.id DESC`,
        params
      );
      const totalAmount = res.rows.reduce((acc, r) => acc + mapNum(r.amount), 0);
      return {
        reportType,
        title: 'Internal Exchange Transport Costs Report (Company Borne — No Transport Reserve Contribution)',
        columns: [
          { key: 'expenseDate', label: 'Date' },
          { key: 'exchangeNumber', label: 'Exchange Ref' },
          { key: 'customerName', label: 'Customer / School' },
          { key: 'costType', label: 'Cost Type' },
          { key: 'transporterName', label: 'Transporter' },
          { key: 'referenceNumber', label: 'Reference' },
          { key: 'description', label: 'Description' },
          { key: 'amount', label: 'Amount (Internal)' },
        ],
        rows: res.rows.map(r => ({
          expenseDate: toIsoDate(r.expense_date),
          exchangeNumber: r.exchange_number,
          customerName: r.customer_name,
          costType: r.cost_type,
          transporterName: r.transporter_name || '—',
          referenceNumber: r.reference_number || '—',
          description: r.description,
          amount: mapNum(r.amount),
        })),
        totals: { amount: Math.round(totalAmount * 100) / 100 },
      };
    }

    default:
      throw new AccountingError(400, `Unsupported sales exchange report type: ${reportType}`, 'INVALID_REPORT_TYPE');
  }
}

function csvCell(value: unknown): string {
  let str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatReportAsCsv(report: ExchangeReportResult): string {
  const header = report.columns.map(c => csvCell(c.label)).join(',');
  const lines = report.rows.map(row => report.columns.map(c => csvCell(row[c.key])).join(','));
  return [header, ...lines].join('\r\n');
}
