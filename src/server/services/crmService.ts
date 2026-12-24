import { Transaction } from '@electric-sql/pglite';
import { AccountingError, ActorContext } from './accountingEngine.ts';
import { writeAuditLog } from '../audit.ts';
import {
  formatDecimal2,
  formatDecimal4,
  parseDecimal4,
  toMoneyNumber,
} from '../../shared/decimal.ts';
import { getCustomerCreditExposure } from './commercialHelpers.ts';

export type InteractionType =
  | 'call'
  | 'visit'
  | 'email'
  | 'whatsapp'
  | 'meeting'
  | 'note'
  | 'follow_up'
  | 'complaint'
  | 'enquiry';

export type InteractionStatus = 'open' | 'completed' | 'cancelled';

export interface CustomerInteraction {
  id: number;
  customerId: number;
  branchId: number | null;
  interactionType: InteractionType;
  direction: 'inbound' | 'outbound' | 'internal';
  subject: string;
  body: string | null;
  status: InteractionStatus;
  followUpDueAt: string | null;
  completedAt: string | null;
  assignedToUserId: number | null;
  assignedToUsername: string | null;
  createdByUserId: number | null;
  createdByUsername: string | null;
  relatedEntityType: string | null;
  relatedEntityId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface TimelineEntry {
  id: string;
  eventType:
    | 'customer_created'
    | 'quote'
    | 'sales_order'
    | 'invoice'
    | 'credit_memo'
    | 'payment'
    | 'advance'
    | 'delivery'
    | 'delivery_dispute'
    | 'whatsapp'
    | 'interaction'
    | 'payment_notification';
  timestamp: string;
  reference: string;
  title: string;
  status: string;
  amount: string | null;
  currencyCode: string | null;
  linkRoute: string;
  entityId: number;
}

export interface CustomerAttentionFlags {
  inactiveCustomer: boolean;
  daysSinceLastOrder: number | null;
  repeatCustomer: boolean;
  completedOrdersCount: number;
  hasOutstandingQuotes: boolean;
  openQuotesCount: number;
  expiringQuotesCount: number;
  hasOverdueInvoices: boolean;
  overdueInvoicesCount: number;
  overdueAmount: string;
  hasOpenFollowUps: boolean;
  openFollowUpsCount: number;
  overdueFollowUpsCount: number;
  openDisputesCount: number;
  pendingPaymentNotifications: number;
  doNotContact: boolean;
  needsAttention: boolean;
}

const VALID_INTERACTION_TYPES = new Set<string>([
  'call',
  'visit',
  'email',
  'whatsapp',
  'meeting',
  'note',
  'follow_up',
  'complaint',
  'enquiry',
]);

const VALID_DIRECTIONS = new Set<string>(['inbound', 'outbound', 'internal']);
const VALID_STATUSES = new Set<string>(['open', 'completed', 'cancelled']);

function mapInteraction(r: any): CustomerInteraction {
  return {
    id: Number(r.id),
    customerId: Number(r.customer_id),
    branchId: r.branch_id != null ? Number(r.branch_id) : null,
    interactionType: r.interaction_type,
    direction: r.direction,
    subject: r.subject,
    body: r.body ?? null,
    status: r.status,
    followUpDueAt: r.follow_up_due_at ? String(r.follow_up_due_at) : null,
    completedAt: r.completed_at ? String(r.completed_at) : null,
    assignedToUserId: r.assigned_to_user_id != null ? Number(r.assigned_to_user_id) : null,
    assignedToUsername: r.assigned_to_username ?? null,
    createdByUserId: r.created_by_user_id != null ? Number(r.created_by_user_id) : null,
    createdByUsername: r.created_by_username ?? null,
    relatedEntityType: r.related_entity_type ?? null,
    relatedEntityId: r.related_entity_id != null ? Number(r.related_entity_id) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

async function ensureCustomerExists(tx: Transaction, companyId: number, customerId: number) {
  const res = await tx.query<any>(
    `SELECT id, name, company_name, customer_code, customer_type, account_role,
            school_parent_customer_id, department_code, email, phone,
            billing_address, shipping_address, currency_code, credit_limit::text AS credit_limit,
            balance::text AS balance, customer_status, is_active, COALESCE(do_not_contact, FALSE) AS do_not_contact,
            notes, terms_label, created_at::text AS created_at
       FROM customers
      WHERE company_id = $1 AND id = $2
      LIMIT 1`,
    [companyId, customerId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }
  return res.rows[0];
}

export async function listCustomerInteractions(
  tx: Transaction,
  companyId: number,
  customerId: number,
  options: { status?: string; limit?: number } = {}
): Promise<CustomerInteraction[]> {
  await ensureCustomerExists(tx, companyId, customerId);
  const limit = Math.min(200, Math.max(1, Number(options.limit || 50)));
  const conds = ['ci.company_id = $1', 'ci.customer_id = $2'];
  const params: unknown[] = [companyId, customerId];
  if (options.status && VALID_STATUSES.has(options.status)) {
    params.push(options.status);
    conds.push(`ci.status = $${params.length}`);
  }
  params.push(limit);
  const res = await tx.query<any>(
    `SELECT ci.*,
            au.username AS assigned_to_username,
            cu.username AS created_by_username
       FROM customer_interactions ci
       LEFT JOIN users au ON au.id = ci.assigned_to_user_id
       LEFT JOIN users cu ON cu.id = ci.created_by_user_id
      WHERE ${conds.join(' AND ')}
      ORDER BY ci.created_at DESC, ci.id DESC
      LIMIT $${params.length}`,
    params
  );
  return res.rows.map(mapInteraction);
}

export async function createCustomerInteraction(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  customerId: number,
  input: {
    interactionType?: string;
    direction?: string;
    subject: string;
    body?: string | null;
    branchId?: number | null;
    followUpDueAt?: string | null;
    assignedToUserId?: number | null;
    status?: string;
    relatedEntityType?: string | null;
    relatedEntityId?: number | null;
  }
): Promise<CustomerInteraction> {
  await ensureCustomerExists(tx, companyId, customerId);
  const interactionType = String(input.interactionType || 'note').trim().toLowerCase();
  if (!VALID_INTERACTION_TYPES.has(interactionType)) {
    throw new AccountingError(400, `Invalid interactionType '${interactionType}'`, 'INVALID_INTERACTION_TYPE');
  }
  const direction = String(input.direction || 'outbound').trim().toLowerCase();
  if (!VALID_DIRECTIONS.has(direction)) {
    throw new AccountingError(400, `Invalid direction '${direction}'`, 'INVALID_DIRECTION');
  }
  const subject = String(input.subject || '').trim();
  if (!subject || subject.length > 200) {
    throw new AccountingError(400, 'Subject is required (max 200 characters)', 'INVALID_SUBJECT');
  }
  const status = input.status ? String(input.status).trim().toLowerCase() : (input.followUpDueAt ? 'open' : 'completed');
  if (!VALID_STATUSES.has(status)) {
    throw new AccountingError(400, `Invalid status '${status}'`, 'INVALID_STATUS');
  }

  let followUpDueAt: string | null = null;
  if (input.followUpDueAt) {
    const parsed = new Date(input.followUpDueAt);
    if (Number.isNaN(parsed.getTime())) {
      throw new AccountingError(400, 'Invalid followUpDueAt date/time', 'INVALID_FOLLOW_UP_DATE');
    }
    followUpDueAt = parsed.toISOString();
  }

  const assignedToUserId =
    input.assignedToUserId && Number.isInteger(Number(input.assignedToUserId)) && Number(input.assignedToUserId) > 0
      ? Number(input.assignedToUserId)
      : null;

  const ins = await tx.query<any>(
    `INSERT INTO customer_interactions (
       company_id, customer_id, branch_id, interaction_type, direction,
       subject, body, status, follow_up_due_at, completed_at,
       assigned_to_user_id, created_by_user_id, related_entity_type, related_entity_id
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8::varchar, $9::TIMESTAMPTZ, CASE WHEN $8::varchar = 'completed' THEN NOW() ELSE NULL END,
       $10, $11, $12, $13
     ) RETURNING *`,
    [
      companyId,
      customerId,
      input.branchId ? Number(input.branchId) : null,
      interactionType,
      direction,
      subject,
      input.body?.trim() || null,
      status,
      followUpDueAt,
      assignedToUserId,
      actor.userId ?? null,
      input.relatedEntityType?.trim() || null,
      input.relatedEntityId ? Number(input.relatedEntityId) : null,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CRM_INTERACTION_CREATED',
    tableName: 'customer_interactions',
    recordId: Number(ins.rows[0].id),
    newValues: { customerId, interactionType, status, followUpDueAt, assignedToUserId },
  });

  return mapInteraction({ ...ins.rows[0], created_by_username: actor.username });
}

export async function updateCustomerInteraction(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  customerId: number,
  interactionId: number,
  patch: {
    status?: string;
    followUpDueAt?: string | null;
    assignedToUserId?: number | null;
    subject?: string;
    body?: string | null;
  }
): Promise<CustomerInteraction> {
  const existingRes = await tx.query<any>(
    `SELECT * FROM customer_interactions WHERE company_id = $1 AND customer_id = $2 AND id = $3 FOR UPDATE`,
    [companyId, customerId, interactionId]
  );
  if (existingRes.rows.length === 0) {
    throw new AccountingError(404, 'Interaction not found', 'INTERACTION_NOT_FOUND');
  }
  const cur = existingRes.rows[0];
  const nextStatus = patch.status ? String(patch.status).trim().toLowerCase() : cur.status;
  if (!VALID_STATUSES.has(nextStatus)) {
    throw new AccountingError(400, `Invalid status '${nextStatus}'`, 'INVALID_STATUS');
  }
  let nextDue = cur.follow_up_due_at;
  if (patch.followUpDueAt !== undefined) {
    if (patch.followUpDueAt === null || patch.followUpDueAt === '') {
      nextDue = null;
    } else {
      const d = new Date(patch.followUpDueAt);
      if (Number.isNaN(d.getTime())) {
        throw new AccountingError(400, 'Invalid followUpDueAt date/time', 'INVALID_FOLLOW_UP_DATE');
      }
      nextDue = d.toISOString();
    }
  }
  const nextSubject = patch.subject !== undefined ? String(patch.subject).trim() : cur.subject;
  if (!nextSubject) {
    throw new AccountingError(400, 'Subject cannot be empty', 'INVALID_SUBJECT');
  }
  const nextBody = patch.body !== undefined ? (patch.body?.trim() || null) : cur.body;
  const nextAssigned =
    patch.assignedToUserId !== undefined
      ? patch.assignedToUserId && Number(patch.assignedToUserId) > 0
        ? Number(patch.assignedToUserId)
        : null
      : cur.assigned_to_user_id;

  const upd = await tx.query<any>(
    `UPDATE customer_interactions
        SET status = $4::varchar,
            follow_up_due_at = $5::TIMESTAMPTZ,
            assigned_to_user_id = $6,
            subject = $7,
            body = $8,
            completed_at = CASE WHEN $4::varchar = 'completed' AND completed_at IS NULL THEN NOW() ELSE completed_at END,
            updated_at = NOW()
      WHERE company_id = $1 AND customer_id = $2 AND id = $3
      RETURNING *`,
    [companyId, customerId, interactionId, nextStatus, nextDue, nextAssigned, nextSubject, nextBody]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'CRM_INTERACTION_UPDATED',
    tableName: 'customer_interactions',
    recordId: interactionId,
    oldValues: { status: cur.status, assignedToUserId: cur.assigned_to_user_id },
    newValues: { status: nextStatus, assignedToUserId: nextAssigned },
  });

  return mapInteraction(upd.rows[0]);
}

export async function getCustomerTimeline(
  tx: Transaction,
  companyId: number,
  customerId: number,
  limit = 60
): Promise<TimelineEntry[]> {
  const customer = await ensureCustomerExists(tx, companyId, customerId);
  const safeLimit = Math.min(200, Math.max(10, Number(limit || 60)));
  const perSource = Math.min(40, safeLimit);

  const [
    quotes,
    salesOrders,
    invoices,
    creditMemos,
    payments,
    advances,
    deliveries,
    disputes,
    whatsapp,
    interactions,
    payNotifs,
  ] = await Promise.all([
    tx.query<any>(
      `SELECT id, quote_number, title, status, total::text AS total, currency_code, created_at::text AS ts
         FROM quotes WHERE company_id = $1 AND customer_id = $2
        ORDER BY created_at DESC LIMIT $3`,
      [companyId, customerId, perSource]
    ),
    tx.query<any>(
      `SELECT id, sales_order_number, status, total::text AS total, currency_code, created_at::text AS ts
         FROM sales_orders WHERE company_id = $1 AND customer_id = $2
        ORDER BY created_at DESC LIMIT $3`,
      [companyId, customerId, perSource]
    ),
    tx.query<any>(
      `SELECT id, invoice_number, status, is_sales_receipt, total::text AS total, currency_code,
              COALESCE(invoice_date::text, created_at::text) AS ts, created_at::text AS created_ts
         FROM invoices WHERE company_id = $1 AND customer_id = $2
        ORDER BY created_at DESC LIMIT $3`,
      [companyId, customerId, perSource]
    ),
    tx.query<any>(
      `SELECT id, credit_number, status, total::text AS total, created_at::text AS ts
         FROM credit_memos WHERE company_id = $1 AND customer_id = $2
        ORDER BY created_at DESC LIMIT $3`,
      [companyId, customerId, perSource]
    ).catch(() => ({ rows: [] as any[] })),
    tx.query<any>(
      `SELECT id, payment_number, payment_method, amount::text AS amount, is_voided, created_at::text AS ts
         FROM payments WHERE company_id = $1 AND customer_id = $2
        ORDER BY created_at DESC LIMIT $3`,
      [companyId, customerId, perSource]
    ),
    tx.query<any>(
      `SELECT id, advance_number, status, amount::text AS amount, currency_code, created_at::text AS ts
         FROM customer_advances WHERE company_id = $1 AND customer_id = $2
        ORDER BY created_at DESC LIMIT $3`,
      [companyId, customerId, perSource]
    ),
    tx.query<any>(
      `SELECT id, delivery_number, status, recipient_name, created_at::text AS ts
         FROM delivery_notes WHERE company_id = $1 AND customer_id = $2
        ORDER BY created_at DESC LIMIT $3`,
      [companyId, customerId, perSource]
    ),
    tx.query<any>(
      `SELECT dd.id, dd.dispute_type, dd.status, dd.reason, dn.delivery_number, dd.created_at::text AS ts
         FROM delivery_disputes dd
         JOIN delivery_notes dn ON dn.company_id = dd.company_id AND dn.id = dd.delivery_note_id
        WHERE dd.company_id = $1 AND dn.customer_id = $2
        ORDER BY dd.created_at DESC LIMIT $3`,
      [companyId, customerId, perSource]
    ).catch(() => ({ rows: [] as any[] })),
    tx.query<any>(
      `SELECT id, document_kind, document_number, state, recipient_phone, prepared_at::text AS ts
         FROM whatsapp_deliveries
        WHERE company_id = $1
          AND (
            (document_kind = 'quote' AND document_id IN (SELECT id FROM quotes WHERE company_id = $1 AND customer_id = $2))
            OR (document_kind = 'sales_order' AND document_id IN (SELECT id FROM sales_orders WHERE company_id = $1 AND customer_id = $2))
            OR (document_kind = 'invoice' AND document_id IN (SELECT id FROM invoices WHERE company_id = $1 AND customer_id = $2))
            OR (document_kind = 'delivery_note' AND document_id IN (SELECT id FROM delivery_notes WHERE company_id = $1 AND customer_id = $2))
          )
        ORDER BY prepared_at DESC LIMIT $3`,
      [companyId, customerId, perSource]
    ),
    tx.query<any>(
      `SELECT id, interaction_type, direction, subject, status, created_at::text AS ts
         FROM customer_interactions WHERE company_id = $1 AND customer_id = $2
        ORDER BY created_at DESC LIMIT $3`,
      [companyId, customerId, perSource]
    ),
    tx.query<any>(
      `SELECT id, reference_number, payment_method, amount_claimed::text AS amount, currency_code, status, created_at::text AS ts
         FROM customer_payment_notifications WHERE company_id = $1 AND customer_id = $2
        ORDER BY created_at DESC LIMIT $3`,
      [companyId, customerId, perSource]
    ),
  ]);

  const entries: TimelineEntry[] = [];
  if (customer.created_at) {
    entries.push({
      id: `cust-created-${customerId}`,
      eventType: 'customer_created',
      timestamp: String(customer.created_at),
      reference: customer.customer_code || `CUST-${customerId}`,
      title: `Customer account created: ${customer.company_name || customer.name}`,
      status: customer.is_active ? 'active' : 'inactive',
      amount: null,
      currencyCode: null,
      linkRoute: '#/workspace/customers',
      entityId: customerId,
    });
  }
  for (const r of quotes.rows) {
    entries.push({
      id: `quote-${r.id}`,
      eventType: 'quote',
      timestamp: String(r.ts),
      reference: r.quote_number,
      title: `Quotation: ${r.title}`,
      status: r.status,
      amount: formatDecimal2(parseDecimal4(r.total || 0)),
      currencyCode: r.currency_code || 'MWK',
      linkRoute: '#/workspace/quotes',
      entityId: Number(r.id),
    });
  }
  for (const r of salesOrders.rows) {
    entries.push({
      id: `so-${r.id}`,
      eventType: 'sales_order',
      timestamp: String(r.ts),
      reference: r.sales_order_number,
      title: `Sales Order ${r.sales_order_number}`,
      status: r.status,
      amount: formatDecimal2(parseDecimal4(r.total || 0)),
      currencyCode: r.currency_code || 'MWK',
      linkRoute: '#/workspace/sales-orders',
      entityId: Number(r.id),
    });
  }
  for (const r of invoices.rows) {
    entries.push({
      id: `inv-${r.id}`,
      eventType: 'invoice',
      timestamp: String(r.created_ts || r.ts),
      reference: r.invoice_number,
      title: r.is_sales_receipt ? `Sales Receipt ${r.invoice_number}` : `Invoice ${r.invoice_number}`,
      status: r.status,
      amount: formatDecimal2(parseDecimal4(r.total || 0)),
      currencyCode: r.currency_code || 'MWK',
      linkRoute: '#/workspace/invoices',
      entityId: Number(r.id),
    });
  }
  for (const r of creditMemos.rows) {
    entries.push({
      id: `cm-${r.id}`,
      eventType: 'credit_memo',
      timestamp: String(r.ts),
      reference: r.credit_number,
      title: `Credit Memo ${r.credit_number}`,
      status: r.status,
      amount: formatDecimal2(parseDecimal4(r.total || 0), 'HALF_UP'),
      currencyCode: customer.currency_code || 'MWK',
      linkRoute: '#/workspace/credit-memos',
      entityId: Number(r.id),
    });
  }
  for (const r of payments.rows) {
    entries.push({
      id: `pay-${r.id}`,
      eventType: 'payment',
      timestamp: String(r.ts),
      reference: r.payment_number,
      title: `Payment (${r.payment_method})${r.is_voided ? ' — Voided' : ''}`,
      status: r.is_voided ? 'voided' : 'posted',
      amount: formatDecimal2(parseDecimal4(r.amount || 0), 'HALF_UP'),
      currencyCode: customer.currency_code || 'MWK',
      linkRoute: '#/workspace/payments',
      entityId: Number(r.id),
    });
  }
  for (const r of advances.rows) {
    entries.push({
      id: `adv-${r.id}`,
      eventType: 'advance',
      timestamp: String(r.ts),
      reference: r.advance_number,
      title: `Customer Advance ${r.advance_number}`,
      status: r.status,
      amount: formatDecimal2(parseDecimal4(r.amount || 0), 'HALF_UP'),
      currencyCode: r.currency_code || 'MWK',
      linkRoute: '#/workspace/customer-advances',
      entityId: Number(r.id),
    });
  }
  for (const r of deliveries.rows) {
    entries.push({
      id: `del-${r.id}`,
      eventType: 'delivery',
      timestamp: String(r.ts),
      reference: r.delivery_number,
      title: `Delivery ${r.delivery_number}${r.recipient_name ? ` to ${r.recipient_name}` : ''}`,
      status: r.status,
      amount: null,
      currencyCode: null,
      linkRoute: '#/workspace/delivery-notes',
      entityId: Number(r.id),
    });
  }
  for (const r of disputes.rows) {
    entries.push({
      id: `disp-${r.id}`,
      eventType: 'delivery_dispute',
      timestamp: String(r.ts),
      reference: r.delivery_number || `DISP-${r.id}`,
      title: `Dispute (${String(r.dispute_type).replace(/_/g, ' ')}): ${String(r.reason || '').slice(0, 80)}`,
      status: r.status,
      amount: null,
      currencyCode: null,
      linkRoute: '#/workspace/delivery-notes',
      entityId: Number(r.id),
    });
  }
  for (const r of whatsapp.rows) {
    entries.push({
      id: `wa-${r.id}`,
      eventType: 'whatsapp',
      timestamp: String(r.ts),
      reference: r.document_number || `WA-${r.id}`,
      title: `WhatsApp ${r.document_kind ? String(r.document_kind).replace(/_/g, ' ') : 'message'}`,
      status: r.state,
      amount: null,
      currencyCode: null,
      linkRoute: '#/workspace/notifications',
      entityId: Number(r.id),
    });
  }
  for (const r of interactions.rows) {
    entries.push({
      id: `crm-${r.id}`,
      eventType: 'interaction',
      timestamp: String(r.ts),
      reference: String(r.interaction_type).toUpperCase(),
      title: r.subject,
      status: r.status,
      amount: null,
      currencyCode: null,
      linkRoute: '#/workspace/customers',
      entityId: Number(r.id),
    });
  }
  for (const r of payNotifs.rows) {
    entries.push({
      id: `pnotif-${r.id}`,
      eventType: 'payment_notification',
      timestamp: String(r.ts),
      reference: r.reference_number,
      title: `Customer payment claim (${r.payment_method}) — manual verification`,
      status: r.status,
      amount: formatDecimal2(parseDecimal4(r.amount || 0)),
      currencyCode: r.currency_code || 'MWK',
      linkRoute: '#/workspace/customers',
      entityId: Number(r.id),
    });
  }

  entries.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  return entries.slice(0, safeLimit);
}

export async function getCustomerCenter360(
  tx: Transaction,
  companyId: number,
  customerId: number,
  options: { inactiveDays?: number } = {}
) {
  const customer = await ensureCustomerExists(tx, companyId, customerId);
  const inactiveThreshold = Math.max(15, Math.min(365, Number(options.inactiveDays || 90)));

  const [exposure, invStats, quoteStats, followUpStats, consents, timeline, interactions, pendingClaims, openDisputes] =
    await Promise.all([
      getCustomerCreditExposure(tx, companyId, customerId),
      tx.query<{
        total_orders: string;
        last_invoice_date: string | null;
        lifetime_billed: string;
        overdue_count: string;
        overdue_amount: string;
      }>(
        `SELECT COUNT(*) FILTER (WHERE status <> 'voided' AND status <> 'draft')::text AS total_orders,
                MAX(invoice_date) FILTER (WHERE status <> 'voided' AND status <> 'draft')::text AS last_invoice_date,
                COALESCE(SUM(total) FILTER (WHERE status <> 'voided' AND status <> 'draft'), 0)::text AS lifetime_billed,
                COUNT(*) FILTER (WHERE is_sales_receipt = FALSE AND status NOT IN ('voided','paid','draft') AND balance_due > 0 AND due_date < CURRENT_DATE)::text AS overdue_count,
                COALESCE(SUM(balance_due) FILTER (WHERE is_sales_receipt = FALSE AND status NOT IN ('voided','paid','draft') AND balance_due > 0 AND due_date < CURRENT_DATE), 0)::text AS overdue_amount
           FROM invoices
          WHERE company_id = $1 AND customer_id = $2`,
        [companyId, customerId]
      ),
      tx.query<{ open_count: string; expiring_count: string }>(
        `SELECT COUNT(*) FILTER (WHERE status IN ('draft','sent'))::text AS open_count,
                COUNT(*) FILTER (WHERE status IN ('draft','sent') AND valid_until IS NOT NULL AND valid_until <= CURRENT_DATE + 7)::text AS expiring_count
           FROM quotes
          WHERE company_id = $1 AND customer_id = $2`,
        [companyId, customerId]
      ),
      tx.query<{ open_count: string; overdue_count: string }>(
        `SELECT COUNT(*) FILTER (WHERE status = 'open')::text AS open_count,
                COUNT(*) FILTER (WHERE status = 'open' AND follow_up_due_at IS NOT NULL AND follow_up_due_at < NOW())::text AS overdue_count
           FROM customer_interactions
          WHERE company_id = $1 AND customer_id = $2`,
        [companyId, customerId]
      ),
      tx.query<{ channel: string; consent_type: string; status: string; created_at: string }>(
        `SELECT channel, consent_type, status, created_at::text AS created_at
           FROM communication_consents
          WHERE company_id = $1 AND customer_id = $2
          ORDER BY created_at DESC LIMIT 20`,
        [companyId, customerId]
      ),
      getCustomerTimeline(tx, companyId, customerId, 40),
      listCustomerInteractions(tx, companyId, customerId, { limit: 25 }),
      tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM customer_payment_notifications
          WHERE company_id = $1 AND customer_id = $2 AND status = 'pending_verification'`,
        [companyId, customerId]
      ),
      tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
           FROM delivery_disputes dd
           JOIN delivery_notes dn ON dn.company_id = dd.company_id AND dn.id = dd.delivery_note_id
          WHERE dd.company_id = $1 AND dn.customer_id = $2 AND dd.status IN ('open', 'investigating')`,
        [companyId, customerId]
      ).catch(() => ({ rows: [{ cnt: '0' }] })),
    ]);

  const inv = invStats.rows[0];
  const qs = quoteStats.rows[0];
  const fs = followUpStats.rows[0];
  const completedOrdersCount = Number(inv?.total_orders || 0);
  const lastDate = inv?.last_invoice_date ? String(inv.last_invoice_date).slice(0, 10) : null;
  let daysSinceLastOrder: number | null = null;
  if (lastDate) {
    const diffMs = Date.now() - new Date(`${lastDate}T00:00:00Z`).getTime();
    daysSinceLastOrder = Math.max(0, Math.floor(diffMs / 86_400_000));
  }

  const overdueInvoicesCount = Number(inv?.overdue_count || 0);
  const openQuotesCount = Number(qs?.open_count || 0);
  const expiringQuotesCount = Number(qs?.expiring_count || 0);
  const openFollowUpsCount = Number(fs?.open_count || 0);
  const overdueFollowUpsCount = Number(fs?.overdue_count || 0);
  const openDisputesCount = Number(openDisputes.rows[0]?.cnt || 0);
  const pendingPaymentNotifications = Number(pendingClaims.rows[0]?.cnt || 0);
  const inactiveCustomer = daysSinceLastOrder !== null ? daysSinceLastOrder >= inactiveThreshold : false;

  const creditNotesRes = await tx.query<{ total: string }>(
    `SELECT COALESCE(SUM(total), 0)::text AS total FROM credit_memos
      WHERE company_id = $1 AND customer_id = $2 AND status <> 'voided'`,
    [companyId, customerId]
  ).catch(() => ({ rows: [{ total: '0' }] }));
  const lifetimeNet4 = parseDecimal4(inv?.lifetime_billed || 0) - parseDecimal4(creditNotesRes.rows[0]?.total || 0);

  const flags: CustomerAttentionFlags = {
    inactiveCustomer,
    daysSinceLastOrder,
    repeatCustomer: completedOrdersCount >= 2,
    completedOrdersCount,
    hasOutstandingQuotes: openQuotesCount > 0,
    openQuotesCount,
    expiringQuotesCount,
    hasOverdueInvoices: overdueInvoicesCount > 0,
    overdueInvoicesCount,
    overdueAmount: formatDecimal4(parseDecimal4(inv?.overdue_amount || 0)),
    hasOpenFollowUps: openFollowUpsCount > 0,
    openFollowUpsCount,
    overdueFollowUpsCount,
    openDisputesCount,
    pendingPaymentNotifications,
    doNotContact: Boolean(customer.do_not_contact),
    needsAttention:
      overdueInvoicesCount > 0 ||
      overdueFollowUpsCount > 0 ||
      expiringQuotesCount > 0 ||
      openDisputesCount > 0 ||
      pendingPaymentNotifications > 0 ||
      inactiveCustomer,
  };

  return {
    customer: {
      id: Number(customer.id),
      name: customer.name,
      companyName: customer.company_name,
      customerCode: customer.customer_code,
      customerType: customer.customer_type,
      accountRole: customer.account_role || 'standalone',
      schoolParentCustomerId: customer.school_parent_customer_id ? Number(customer.school_parent_customer_id) : null,
      departmentCode: customer.department_code ?? null,
      email: customer.email ?? null,
      phone: customer.phone ?? null,
      billingAddress: customer.billing_address ?? null,
      shippingAddress: customer.shipping_address ?? null,
      currencyCode: customer.currency_code || 'MWK',
      creditLimit: customer.credit_limit,
      balance: formatDecimal4(parseDecimal4(customer.balance || 0)),
      exposure: formatDecimal4(exposure.exposure4),
      customerStatus: customer.customer_status,
      isActive: Boolean(customer.is_active),
      doNotContact: Boolean(customer.do_not_contact),
      termsLabel: customer.terms_label ?? null,
      notes: customer.notes ?? null,
      createdAt: customer.created_at,
    },
    lifetimeRevenue: {
      amount: toMoneyNumber(lifetimeNet4, 'HALF_UP'),
      formatted: formatDecimal2(lifetimeNet4, 'HALF_UP'),
      definition: 'Posted non-voided, non-draft invoices minus non-voided credit memos',
    },
    communicationPreferences: {
      doNotContact: Boolean(customer.do_not_contact),
      consents: consents.rows,
    },
    flags,
    interactions,
    timeline,
  };
}

export async function getCrmAttentionQueue(
  tx: Transaction,
  companyId: number,
  options: { inactiveDays?: number; limit?: number } = {}
) {
  const inactiveDays = Math.max(15, Math.min(365, Number(options.inactiveDays || 90)));
  const limit = Math.min(100, Math.max(10, Number(options.limit || 50)));

  const res = await tx.query<any>(
    `SELECT c.id, c.company_name, c.customer_type, c.phone, c.email, c.balance::text AS balance,
            c.currency_code, COALESCE(c.do_not_contact, FALSE) AS do_not_contact,
            (SELECT MAX(i.invoice_date)::text FROM invoices i
              WHERE i.company_id = c.company_id AND i.customer_id = c.id
                AND i.status NOT IN ('voided','draft')) AS last_invoice_date,
            (SELECT COUNT(*)::int FROM invoices i
              WHERE i.company_id = c.company_id AND i.customer_id = c.id
                AND i.status NOT IN ('voided','draft')) AS orders_count,
            (SELECT COUNT(*)::int FROM invoices i
              WHERE i.company_id = c.company_id AND i.customer_id = c.id
                AND i.is_sales_receipt = FALSE AND i.status NOT IN ('voided','paid','draft')
                AND i.balance_due > 0 AND i.due_date < CURRENT_DATE) AS overdue_invoices,
            (SELECT COUNT(*)::int FROM quotes q
              WHERE q.company_id = c.company_id AND q.customer_id = c.id
                AND q.status IN ('draft','sent')) AS open_quotes,
            (SELECT COUNT(*)::int FROM customer_interactions ci
              WHERE ci.company_id = c.company_id AND ci.customer_id = c.id
                AND ci.status = 'open' AND ci.follow_up_due_at IS NOT NULL AND ci.follow_up_due_at < NOW()) AS overdue_follow_ups,
            (SELECT COUNT(*)::int FROM customer_payment_notifications pn
              WHERE pn.company_id = c.company_id AND pn.customer_id = c.id
                AND pn.status = 'pending_verification') AS pending_claims,
            (SELECT COUNT(*)::int FROM delivery_disputes dd
               JOIN delivery_notes dn ON dn.company_id = dd.company_id AND dn.id = dd.delivery_note_id
              WHERE dd.company_id = c.company_id AND dn.customer_id = c.id
                AND dd.status IN ('open', 'investigating')) AS open_disputes
       FROM customers c
      WHERE c.company_id = $1 AND c.is_active = TRUE
      ORDER BY c.id ASC
      LIMIT $2`,
    [companyId, limit * 3]
  );

  const items: any[] = [];
  for (const r of res.rows) {
    const lastDate = r.last_invoice_date ? String(r.last_invoice_date).slice(0, 10) : null;
    const daysInactive = lastDate
      ? Math.max(0, Math.floor((Date.now() - new Date(`${lastDate}T00:00:00Z`).getTime()) / 86_400_000))
      : null;
    const isInactive = daysInactive !== null && daysInactive >= inactiveDays;
    const overdueInvoices = Number(r.overdue_invoices || 0);
    const openQuotes = Number(r.open_quotes || 0);
    const overdueFollowUps = Number(r.overdue_follow_ups || 0);
    const pendingClaims = Number(r.pending_claims || 0);
    const openDisputes = Number(r.open_disputes || 0);
    const ordersCount = Number(r.orders_count || 0);

    const reasons: string[] = [];
    if (pendingClaims > 0) reasons.push(`${pendingClaims} payment claim(s) pending manual verification`);
    if (openDisputes > 0) reasons.push(`${openDisputes} open delivery dispute(s)`);
    if (overdueInvoices > 0) reasons.push(`${overdueInvoices} overdue invoice(s)`);
    if (overdueFollowUps > 0) reasons.push(`${overdueFollowUps} overdue follow-up(s)`);
    if (openQuotes > 0) reasons.push(`${openQuotes} open quotation(s)`);
    if (isInactive) reasons.push(`Inactive for ${daysInactive} days`);
    if (reasons.length === 0) continue;

    items.push({
      customerId: Number(r.id),
      companyName: r.company_name,
      customerType: r.customer_type,
      phone: r.phone ?? null,
      email: r.email ?? null,
      currencyCode: r.currency_code || 'MWK',
      balance: formatDecimal2(parseDecimal4(r.balance || 0), 'HALF_UP'),
      repeatCustomer: ordersCount >= 2,
      ordersCount,
      lastInvoiceDate: lastDate,
      daysSinceLastOrder: daysInactive,
      overdueInvoices,
      openQuotes,
      overdueFollowUps,
      openDisputes,
      pendingClaims,
      doNotContact: Boolean(r.do_not_contact),
      reasons,
    });
  }

  return items.slice(0, limit);
}

/**
 * School & Institutional batch order summary — learner count × fixed fee = batch charge.
 * Read-only view over authoritative exam_assessment_batches & departmental accounts.
 */
export async function getSchoolInstitutionalSummary(
  tx: Transaction,
  companyId: number,
  schoolCustomerId: number
) {
  const school = await ensureCustomerExists(tx, companyId, schoolCustomerId);
  const depts = await tx.query<{ id: number; name: string; department_code: string; balance: string }>(
    `SELECT id, name, department_code, balance::text AS balance
       FROM customers
      WHERE company_id = $1 AND school_parent_customer_id = $2 AND account_role = 'department'
      ORDER BY department_code ASC`,
    [companyId, schoolCustomerId]
  );
  const ids = [schoolCustomerId, ...depts.rows.map(d => Number(d.id))];

  const batches = await tx.query<{
    id: number;
    assessment_number: string | null;
    assessment_name: string;
    class_name: string;
    school_customer_id: number;
    learners_count: number;
    price_per_learner: string;
    status: string;
    due_date: string | null;
  }>(
    `SELECT id, assessment_number, assessment_name, class_name, school_customer_id,
            learners_count, price_per_learner::text AS price_per_learner, status,
            due_date::text AS due_date
       FROM exam_assessment_batches
      WHERE company_id = $1 AND school_customer_id = ANY($2::BIGINT[])
      ORDER BY id DESC
      LIMIT 100`,
    [companyId, ids]
  ).catch(() => ({ rows: [] as any[] }));

  let totalLearners = 0;
  let totalBatchCharge4 = 0n;
  const formattedBatches = batches.rows.map((b: any) => {
    const learners = Math.max(0, Math.trunc(Number(b.learners_count || 0)));
    const fee4 = parseDecimal4(b.price_per_learner || 0);
    const charge4 = fee4 * BigInt(learners);
    totalLearners += learners;
    totalBatchCharge4 += charge4;
    return {
      id: Number(b.id),
      assessmentNumber: b.assessment_number,
      assessmentName: b.assessment_name,
      className: b.class_name,
      customerId: Number(b.school_customer_id),
      learnersCount: learners,
      pricePerLearner: formatDecimal2(fee4),
      batchCharge: formatDecimal2(charge4),
      status: b.status,
      dueDate: b.due_date ? String(b.due_date).slice(0, 10) : null,
    };
  });

  return {
    schoolCustomerId,
    schoolName: school.company_name || school.name,
    accountRole: school.account_role || 'standalone',
    departmentCount: depts.rows.length,
    departments: depts.rows.map(d => ({
      id: Number(d.id),
      name: d.name,
      departmentCode: d.department_code,
      balance: formatDecimal2(parseDecimal4(d.balance || 0)),
    })),
    examBatchSummary: {
      batchCount: formattedBatches.length,
      totalLearners,
      totalBatchCharge: formatDecimal2(totalBatchCharge4),
      formula: 'learners_count × fixed price_per_learner (exact BigInt SCALE4 arithmetic)',
    },
    batches: formattedBatches,
  };
}
