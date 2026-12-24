import crypto from 'node:crypto';
import { Transaction } from '@electric-sql/pglite';
import { AccountingError, ActorContext } from './accountingEngine.ts';
import { writeAuditLog } from '../audit.ts';
import { formatDecimal2, parseDecimal4, toMoneyNumber } from '../../shared/decimal.ts';
import { approveQuote } from './quoteService.ts';
import { generateCustomerStatement } from './salesService.ts';

export const PORTAL_SESSION_COOKIE = 'pp_portal_session';
const SESSION_TTL_HOURS = 12;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;

export interface PortalAuthContext {
  portalUserId: number;
  sessionId: number;
  companyId: number;
  customerId: number;
  email: string;
  fullName: string;
  portalRole: 'customer_admin' | 'customer_member' | 'department_viewer';
  allowedCustomerIds: number[];
  canViewConsolidated: boolean;
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${key}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = parts[1];
  const expectedHex = parts[2];
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function hashPortalToken(rawToken: string): string {
  return crypto.createHash('sha256').update(`pp_portal:${rawToken}`).digest('hex');
}

export async function createPortalUser(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    customerId: number;
    email: string;
    fullName: string;
    phone?: string | null;
    password: string;
    portalRole?: 'customer_admin' | 'customer_member' | 'department_viewer';
    allowedDepartmentIds?: number[] | null;
    canViewConsolidated?: boolean;
  }
) {
  const customerId = Number(input.customerId);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    throw new AccountingError(400, 'Valid customerId is required', 'INVALID_CUSTOMER_ID');
  }
  const email = String(input.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new AccountingError(400, 'Valid email is required', 'INVALID_EMAIL');
  }
  const fullName = String(input.fullName || '').trim().slice(0, 160);
  if (!fullName) throw new AccountingError(400, 'Full name is required', 'INVALID_NAME');
  const password = String(input.password || '');
  if (password.length < 8) {
    throw new AccountingError(400, 'Portal password must be at least 8 characters', 'WEAK_PASSWORD');
  }
  const role =
    input.portalRole && ['customer_admin', 'customer_member', 'department_viewer'].includes(input.portalRole)
      ? input.portalRole
      : 'customer_member';

  const custRes = await tx.query<{ id: number; account_role: string }>(
    `SELECT id, account_role FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }

  let deptIds: number[] | null = null;
  if (Array.isArray(input.allowedDepartmentIds) && input.allowedDepartmentIds.length > 0) {
    const reqIds = input.allowedDepartmentIds.map(Number).filter(n => Number.isInteger(n) && n > 0);
    if (reqIds.length > 0) {
      // Strictly ensure every granted department belongs to this exact parent school in this company.
      const validDepts = await tx.query<{ id: number }>(
        `SELECT id FROM customers
          WHERE company_id = $1 AND school_parent_customer_id = $2
            AND account_role = 'department' AND id = ANY($3::BIGINT[])`,
        [companyId, customerId, reqIds]
      );
      if (validDepts.rows.length !== reqIds.length) {
        throw new AccountingError(
          400,
          'One or more department IDs do not belong to this customer account',
          'INVALID_DEPARTMENT_GRANT'
        );
      }
      deptIds = validDepts.rows.map(r => Number(r.id));
    }
  }

  const passwordHash = hashPassword(password);
  const ins = await tx.query<any>(
    `INSERT INTO customer_portal_users (
       company_id, customer_id, email, full_name, phone, password_hash,
       portal_role, allowed_department_ids, can_view_consolidated, created_by_user_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::BIGINT[],$9,$10)
     RETURNING id, company_id, customer_id, email, full_name, phone, portal_role,
               allowed_department_ids, can_view_consolidated, is_active, created_at::text AS created_at`,
    [
      companyId,
      customerId,
      email,
      fullName,
      input.phone?.trim() || null,
      passwordHash,
      role,
      deptIds,
      Boolean(input.canViewConsolidated),
      actor.userId ?? null,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PORTAL_USER_CREATED',
    tableName: 'customer_portal_users',
    recordId: Number(ins.rows[0].id),
    newValues: { customerId, email, portalRole: role, allowedDepartmentIds: deptIds },
  });

  return ins.rows[0];
}

export async function listPortalUsersForAdmin(tx: Transaction, companyId: number, customerId?: number) {
  const conds = ['pu.company_id = $1'];
  const params: unknown[] = [companyId];
  if (customerId) {
    params.push(customerId);
    conds.push(`pu.customer_id = $${params.length}`);
  }
  const res = await tx.query<any>(
    `SELECT pu.id, pu.customer_id, c.company_name AS customer_name, pu.email, pu.full_name,
            pu.phone, pu.portal_role, pu.allowed_department_ids, pu.can_view_consolidated,
            pu.is_active, pu.last_login_at::text AS last_login_at, pu.created_at::text AS created_at
       FROM customer_portal_users pu
       JOIN customers c ON c.company_id = pu.company_id AND c.id = pu.customer_id
      WHERE ${conds.join(' AND ')}
      ORDER BY pu.created_at DESC`,
    params
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    customerId: Number(r.customer_id),
    customerName: r.customer_name,
    email: r.email,
    fullName: r.full_name,
    phone: r.phone ?? null,
    portalRole: r.portal_role,
    allowedDepartmentIds: Array.isArray(r.allowed_department_ids) ? r.allowed_department_ids.map(Number) : [],
    canViewConsolidated: Boolean(r.can_view_consolidated),
    isActive: Boolean(r.is_active),
    lastLoginAt: r.last_login_at ?? null,
    createdAt: r.created_at,
  }));
}

export async function setPortalUserActive(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  portalUserId: number,
  isActive: boolean
) {
  const upd = await tx.query<any>(
    `UPDATE customer_portal_users SET is_active = $3, updated_at = NOW()
      WHERE company_id = $1 AND id = $2 RETURNING id, email, is_active`,
    [companyId, portalUserId, isActive]
  );
  if (upd.rows.length === 0) throw new AccountingError(404, 'Portal user not found', 'PORTAL_USER_NOT_FOUND');
  if (!isActive) {
    // Immediately revoke all active sessions when deactivated.
    await tx.query(
      `UPDATE customer_portal_sessions SET revoked_at = NOW()
        WHERE company_id = $1 AND portal_user_id = $2 AND revoked_at IS NULL`,
      [companyId, portalUserId]
    );
  }
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: isActive ? 'PORTAL_USER_ACTIVATED' : 'PORTAL_USER_DEACTIVATED',
    tableName: 'customer_portal_users',
    recordId: portalUserId,
    newValues: { isActive },
  });
  return upd.rows[0];
}

export async function authenticatePortalUser(
  tx: Transaction,
  input: { companyId?: number; email: string; password: string; ipAddress?: string | null; userAgent?: string | null }
): Promise<{ rawToken: string; expiresAt: string; context: PortalAuthContext }> {
  const email = String(input.email || '').trim().toLowerCase();
  const password = String(input.password || '');
  if (!email || !password) {
    throw new AccountingError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
  }

  const params: unknown[] = [email];
  let cond = 'LOWER(pu.email) = $1';
  if (input.companyId && Number.isInteger(input.companyId) && input.companyId > 0) {
    params.push(input.companyId);
    cond += ` AND pu.company_id = $2`;
  }
  const userRes = await tx.query<any>(
    `SELECT pu.*, c.company_name AS customer_name, c.is_active AS customer_active
       FROM customer_portal_users pu
       JOIN customers c ON c.company_id = pu.company_id AND c.id = pu.customer_id
      WHERE ${cond}
      ORDER BY pu.id ASC
      LIMIT 1`,
    params
  );
  if (userRes.rows.length === 0) {
    throw new AccountingError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
  }
  const pu = userRes.rows[0];
  if (!pu.is_active || !pu.customer_active) {
    throw new AccountingError(403, 'Portal account is inactive', 'ACCOUNT_INACTIVE');
  }
  if (pu.locked_until && new Date(pu.locked_until).getTime() > Date.now()) {
    throw new AccountingError(429, 'Account temporarily locked after failed login attempts', 'ACCOUNT_LOCKED');
  }

  if (!verifyPassword(password, pu.password_hash)) {
    const attempts = Number(pu.failed_login_attempts || 0) + 1;
    const lockUntil = attempts >= MAX_FAILED_ATTEMPTS ? new Date(Date.now() + LOCKOUT_MINUTES * 60_000).toISOString() : null;
    await tx.query(
      `UPDATE customer_portal_users
          SET failed_login_attempts = $2, locked_until = $3::TIMESTAMPTZ, updated_at = NOW()
        WHERE id = $1`,
      [pu.id, attempts, lockUntil]
    );
    throw new AccountingError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
  }

  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashPortalToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 3_600_000).toISOString();

  await tx.query(
    `UPDATE customer_portal_users
        SET failed_login_attempts = 0, locked_until = NULL, last_login_at = NOW(), updated_at = NOW()
      WHERE id = $1`,
    [pu.id]
  );

  const sessIns = await tx.query<{ id: number }>(
    `INSERT INTO customer_portal_sessions (
       company_id, portal_user_id, customer_id, session_token_hash, expires_at, ip_address, user_agent
     ) VALUES ($1,$2,$3,$4,$5::TIMESTAMPTZ,$6,$7) RETURNING id`,
    [
      pu.company_id,
      pu.id,
      pu.customer_id,
      tokenHash,
      expiresAt,
      input.ipAddress || null,
      input.userAgent ? String(input.userAgent).slice(0, 300) : null,
    ]
  );

  const allowedDepartmentIds = Array.isArray(pu.allowed_department_ids)
    ? pu.allowed_department_ids.map(Number)
    : [];
  return {
    rawToken,
    expiresAt,
    context: {
      portalUserId: Number(pu.id),
      sessionId: Number(sessIns.rows[0].id),
      companyId: Number(pu.company_id),
      customerId: Number(pu.customer_id),
      email: pu.email,
      fullName: pu.full_name,
      portalRole: pu.portal_role,
      allowedCustomerIds:
        pu.portal_role === 'department_viewer' && allowedDepartmentIds.length > 0
          ? allowedDepartmentIds
          : [Number(pu.customer_id), ...allowedDepartmentIds],
      canViewConsolidated: Boolean(pu.can_view_consolidated),
    },
  };
}

export async function resolvePortalSession(
  tx: Transaction,
  rawToken: string
): Promise<PortalAuthContext | null> {
  if (!rawToken) return null;
  const tokenHash = hashPortalToken(rawToken);
  const res = await tx.query<any>(
    `SELECT s.id AS session_id, s.company_id, s.portal_user_id, s.customer_id, s.expires_at, s.revoked_at,
            pu.email, pu.full_name, pu.portal_role, pu.allowed_department_ids, pu.can_view_consolidated,
            pu.is_active AS portal_active, c.is_active AS customer_active
       FROM customer_portal_sessions s
       JOIN customer_portal_users pu ON pu.id = s.portal_user_id
       JOIN customers c ON c.company_id = s.company_id AND c.id = s.customer_id
      WHERE s.session_token_hash = $1
      LIMIT 1`,
    [tokenHash]
  );
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  if (
    r.revoked_at ||
    !r.portal_active ||
    !r.customer_active ||
    new Date(r.expires_at).getTime() <= Date.now()
  ) {
    return null;
  }
  const allowedDepartmentIds = Array.isArray(r.allowed_department_ids)
    ? r.allowed_department_ids.map(Number)
    : [];
  const allowedCustomerIds =
    r.portal_role === 'department_viewer' && allowedDepartmentIds.length > 0
      ? allowedDepartmentIds
      : [Number(r.customer_id), ...allowedDepartmentIds];

  return {
    portalUserId: Number(r.portal_user_id),
    sessionId: Number(r.session_id),
    companyId: Number(r.company_id),
    customerId: Number(r.customer_id),
    email: r.email,
    fullName: r.full_name,
    portalRole: r.portal_role,
    allowedCustomerIds,
    canViewConsolidated: Boolean(r.can_view_consolidated),
  };
}

export async function revokePortalSession(tx: Transaction, sessionId: number) {
  await tx.query(
    `UPDATE customer_portal_sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL`,
    [sessionId]
  );
}

export function assertPortalCustomerScope(auth: PortalAuthContext, targetCustomerId: number) {
  if (!auth.allowedCustomerIds.includes(targetCustomerId)) {
    throw new AccountingError(403, 'Access denied to this customer account', 'PORTAL_FORBIDDEN');
  }
}

export async function getPortalOverview(tx: Transaction, auth: PortalAuthContext) {
  const custRes = await tx.query<any>(
    `SELECT id, company_name, name, customer_code, account_role, department_code,
            currency_code, balance::text AS balance, email, phone
       FROM customers
      WHERE company_id = $1 AND id = ANY($2::BIGINT[])
      ORDER BY id ASC`,
    [auth.companyId, auth.allowedCustomerIds]
  );

  const [quotes, orders, invoices, deliveries, claims] = await Promise.all([
    tx.query<any>(
      `SELECT q.id, q.quote_number, q.customer_id, q.title, q.status, q.current_version,
              q.total::text AS total, q.currency_code, q.valid_until::text AS valid_until,
              q.created_at::text AS created_at
         FROM quotes q
        WHERE q.company_id = $1 AND q.customer_id = ANY($2::BIGINT[])
        ORDER BY q.created_at DESC LIMIT 30`,
      [auth.companyId, auth.allowedCustomerIds]
    ),
    tx.query<any>(
      `SELECT id, sales_order_number, customer_id, status, total::text AS total,
              currency_code, order_date::text AS order_date, due_date::text AS due_date
         FROM sales_orders
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
        ORDER BY order_date DESC, id DESC LIMIT 30`,
      [auth.companyId, auth.allowedCustomerIds]
    ),
    tx.query<any>(
      `SELECT id, invoice_number, customer_id, is_sales_receipt, status,
              total::text AS total, amount_paid::text AS amount_paid,
              balance_due::text AS balance_due, currency_code,
              invoice_date::text AS invoice_date, due_date::text AS due_date
         FROM invoices
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[]) AND status <> 'draft'
        ORDER BY invoice_date DESC, id DESC LIMIT 40`,
      [auth.companyId, auth.allowedCustomerIds]
    ),
    tx.query<any>(
      `SELECT id, delivery_number, customer_id, status, dispatch_date::text AS dispatch_date,
              delivered_at::text AS delivered_at, recipient_name
         FROM delivery_notes
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
        ORDER BY dispatch_date DESC, id DESC LIMIT 25`,
      [auth.companyId, auth.allowedCustomerIds]
    ),
    tx.query<any>(
      `SELECT id, customer_id, invoice_id, payment_method, reference_number,
              amount_claimed::text AS amount_claimed, currency_code,
              payment_date::text AS payment_date, status, review_note,
              created_at::text AS created_at
         FROM customer_payment_notifications
        WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
        ORDER BY created_at DESC LIMIT 25`,
      [auth.companyId, auth.allowedCustomerIds]
    ),
  ]);

  let totalBalanceDue4 = 0n;
  for (const inv of invoices.rows) {
    if (inv.status !== 'voided' && !inv.is_sales_receipt) {
      totalBalanceDue4 += parseDecimal4(inv.balance_due || 0);
    }
  }

  return {
    user: {
      id: auth.portalUserId,
      fullName: auth.fullName,
      email: auth.email,
      portalRole: auth.portalRole,
      canViewConsolidated: auth.canViewConsolidated,
    },
    accounts: custRes.rows.map(c => ({
      id: Number(c.id),
      companyName: c.company_name,
      customerCode: c.customer_code,
      accountRole: c.account_role,
      departmentCode: c.department_code ?? null,
      currencyCode: c.currency_code || 'MWK',
      balance: toMoneyNumber(parseDecimal4(c.balance || 0)),
    })),
    summary: {
      balanceDue: toMoneyNumber(totalBalanceDue4, 'HALF_UP'),
      balanceDueFormatted: formatDecimal2(totalBalanceDue4, 'HALF_UP'),
      openQuotes: quotes.rows.filter(q => ['draft', 'sent'].includes(q.status)).length,
      activeOrders: orders.rows.filter(o => !['cancelled', 'closed'].includes(o.status)).length,
      pendingPaymentClaims: claims.rows.filter(c => c.status === 'pending_verification').length,
    },
    quotes: quotes.rows.map(q => ({
      id: Number(q.id),
      quoteNumber: q.quote_number,
      customerId: Number(q.customer_id),
      title: q.title,
      status: q.status,
      version: Number(q.current_version || 1),
      total: toMoneyNumber(parseDecimal4(q.total || 0)),
      currencyCode: q.currency_code || 'MWK',
      validUntil: q.valid_until ? String(q.valid_until).slice(0, 10) : null,
      createdAt: String(q.created_at),
    })),
    orders: orders.rows.map(o => ({
      id: Number(o.id),
      salesOrderNumber: o.sales_order_number,
      customerId: Number(o.customer_id),
      status: o.status,
      total: toMoneyNumber(parseDecimal4(o.total || 0)),
      currencyCode: o.currency_code || 'MWK',
      orderDate: String(o.order_date || '').slice(0, 10),
      dueDate: o.due_date ? String(o.due_date).slice(0, 10) : null,
    })),
    invoices: invoices.rows.map(i => ({
      id: Number(i.id),
      invoiceNumber: i.invoice_number,
      customerId: Number(i.customer_id),
      isSalesReceipt: Boolean(i.is_sales_receipt),
      status: i.status,
      total: toMoneyNumber(parseDecimal4(i.total || 0)),
      amountPaid: toMoneyNumber(parseDecimal4(i.amount_paid || 0)),
      balanceDue: toMoneyNumber(parseDecimal4(i.balance_due || 0)),
      currencyCode: i.currency_code || 'MWK',
      invoiceDate: String(i.invoice_date || '').slice(0, 10),
      dueDate: String(i.due_date || '').slice(0, 10),
    })),
    deliveries: deliveries.rows.map(d => ({
      id: Number(d.id),
      deliveryNumber: d.delivery_number,
      customerId: Number(d.customer_id),
      status: d.status,
      dispatchDate: String(d.dispatch_date || '').slice(0, 10),
      deliveredAt: d.delivered_at ? String(d.delivered_at) : null,
      recipientName: d.recipient_name ?? null,
    })),
    paymentNotifications: claims.rows.map(c => ({
      id: Number(c.id),
      customerId: Number(c.customer_id),
      invoiceId: c.invoice_id != null ? Number(c.invoice_id) : null,
      paymentMethod: c.payment_method,
      referenceNumber: c.reference_number,
      amountClaimed: toMoneyNumber(parseDecimal4(c.amount_claimed || 0)),
      currencyCode: c.currency_code || 'MWK',
      paymentDate: String(c.payment_date || '').slice(0, 10),
      status: c.status,
      reviewNote: c.review_note ?? null,
      createdAt: String(c.created_at),
    })),
  };
}

export async function acceptQuoteViaPortal(
  tx: Transaction,
  auth: PortalAuthContext,
  quoteId: number,
  note?: string
) {
  if (auth.portalRole === 'department_viewer') {
    throw new AccountingError(
      403,
      'Department viewers cannot formally accept quotations. Contact your account administrator.',
      'PORTAL_ROLE_FORBIDDEN'
    );
  }
  const qRes = await tx.query<{ customer_id: number; status: string }>(
    `SELECT customer_id, status FROM quotes WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [auth.companyId, quoteId]
  );
  if (qRes.rows.length === 0) throw new AccountingError(404, 'Quotation not found', 'QUOTE_NOT_FOUND');
  assertPortalCustomerScope(auth, Number(qRes.rows[0].customer_id));
  if (qRes.rows[0].status !== 'sent') {
    throw new AccountingError(
      409,
      'Only sent quotations can be formally accepted from the customer portal.',
      'QUOTE_NOT_SENT'
    );
  }
  const actor: ActorContext = {
    userId: 0,
    username: `portal:${auth.email}`,
    role: 'Read-Only',
  };
  return approveQuote(tx, auth.companyId, actor, quoteId, note || `Accepted via customer portal by ${auth.fullName}`, {
    acceptanceSource: 'customer_portal',
    requireSentStatus: true,
  });
}

export async function listPortalEnquiries(tx: Transaction, auth: PortalAuthContext) {
  const res = await tx.query<any>(
    `SELECT id, enquiry_number, enquiry_type, source_channel, status, message,
            requested_items_json, converted_quote_id, created_at::text AS created_at, updated_at::text AS updated_at
       FROM public_enquiries
      WHERE company_id = $1 AND customer_id = ANY($2::BIGINT[])
      ORDER BY created_at DESC, id DESC
      LIMIT 40`,
    [auth.companyId, auth.allowedCustomerIds]
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    enquiryNumber: r.enquiry_number,
    enquiryType: r.enquiry_type,
    sourceChannel: r.source_channel,
    status: r.status,
    message: r.message ?? null,
    requestedItems: Array.isArray(r.requested_items_json) ? r.requested_items_json : [],
    convertedQuoteId: r.converted_quote_id != null ? Number(r.converted_quote_id) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
}

/**
 * Payment Notification (MANUAL VERIFICATION ONLY).
 * Strictly records a customer claim for finance review.
 * NEVER creates a payment, journal entry, receipt, or reduces invoice balance_due.
 */
export async function submitPortalPaymentNotification(
  tx: Transaction,
  auth: PortalAuthContext,
  input: {
    customerId?: number;
    invoiceId?: number | null;
    paymentMethod: string;
    referenceNumber: string;
    amountClaimed: number | string;
    currencyCode?: string;
    paymentDate: string;
    notes?: string | null;
    idempotencyKey?: string | null;
  }
) {
  const targetCustomerId = input.customerId ? Number(input.customerId) : auth.customerId;
  assertPortalCustomerScope(auth, targetCustomerId);

  const method = String(input.paymentMethod || '').trim().toLowerCase();
  if (!['bank_transfer', 'mobile_money', 'cheque', 'cash_deposit', 'other'].includes(method)) {
    throw new AccountingError(400, 'Invalid paymentMethod', 'INVALID_PAYMENT_METHOD');
  }
  const ref = String(input.referenceNumber || '').trim().slice(0, 120);
  if (!ref) throw new AccountingError(400, 'Payment reference number is required', 'REFERENCE_REQUIRED');
  const amt4 = parseDecimal4(input.amountClaimed);
  if (amt4 <= 0n) throw new AccountingError(400, 'Amount claimed must be greater than zero', 'INVALID_AMOUNT');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.paymentDate || ''))) {
    throw new AccountingError(400, 'paymentDate must be YYYY-MM-DD', 'INVALID_DATE');
  }

  let invoiceId: number | null = null;
  if (input.invoiceId != null) {
    invoiceId = Number(input.invoiceId);
    const invCheck = await tx.query<{ id: number }>(
      `SELECT id FROM invoices WHERE company_id = $1 AND id = $2 AND customer_id = $3 LIMIT 1`,
      [auth.companyId, invoiceId, targetCustomerId]
    );
    if (invCheck.rows.length === 0) {
      throw new AccountingError(404, 'Referenced invoice not found for this customer', 'INVOICE_NOT_FOUND');
    }
  }

  const idemKey = input.idempotencyKey ? String(input.idempotencyKey).trim().slice(0, 120) : null;
  if (idemKey) {
    const existing = await tx.query<any>(
      `SELECT * FROM customer_payment_notifications
        WHERE company_id = $1 AND customer_id = $2 AND idempotency_key = $3 LIMIT 1`,
      [auth.companyId, targetCustomerId, idemKey]
    );
    if (existing.rows.length > 0) {
      return { notification: existing.rows[0], idempotentReplay: true };
    }
  }

  const ins = await tx.query<any>(
    `INSERT INTO customer_payment_notifications (
       company_id, customer_id, portal_user_id, invoice_id, payment_method,
       reference_number, amount_claimed, currency_code, payment_date, notes,
       status, idempotency_key
     ) VALUES ($1,$2,$3,$4,$5,$6,$7::NUMERIC(19,4),$8,$9::DATE,$10,'pending_verification',$11)
     RETURNING *`,
    [
      auth.companyId,
      targetCustomerId,
      auth.portalUserId,
      invoiceId,
      method,
      ref,
      (Number(amt4) / 10000).toFixed(4),
      String(input.currencyCode || 'MWK').trim().toUpperCase().slice(0, 3),
      input.paymentDate,
      input.notes ? String(input.notes).trim().slice(0, 1000) : null,
      idemKey,
    ]
  );

  await writeAuditLog(tx, {
    companyId: auth.companyId,
    actorUsername: `portal:${auth.email}`,
    action: 'PORTAL_PAYMENT_NOTIFICATION_SUBMITTED',
    tableName: 'customer_payment_notifications',
    recordId: Number(ins.rows[0].id),
    newValues: { customerId: targetCustomerId, invoiceId, referenceNumber: ref, amountClaimed: (Number(amt4) / 10000).toFixed(4), autoPosted: false },
  });

  return { notification: ins.rows[0], idempotentReplay: false };
}

export async function listPaymentNotificationsForAdmin(
  tx: Transaction,
  companyId: number,
  status?: string
) {
  const conds = ['pn.company_id = $1'];
  const params: unknown[] = [companyId];
  if (status && ['pending_verification', 'verified', 'rejected'].includes(status)) {
    params.push(status);
    conds.push(`pn.status = $${params.length}`);
  }
  const res = await tx.query<any>(
    `SELECT pn.*, c.company_name AS customer_name, i.invoice_number, u.username AS reviewed_by_username
       FROM customer_payment_notifications pn
       JOIN customers c ON c.company_id = pn.company_id AND c.id = pn.customer_id
       LEFT JOIN invoices i ON i.company_id = pn.company_id AND i.id = pn.invoice_id
       LEFT JOIN users u ON u.id = pn.reviewed_by_user_id
      WHERE ${conds.join(' AND ')}
      ORDER BY pn.created_at DESC LIMIT 100`,
    params
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    customerId: Number(r.customer_id),
    customerName: r.customer_name,
    invoiceId: r.invoice_id != null ? Number(r.invoice_id) : null,
    invoiceNumber: r.invoice_number ?? null,
    paymentMethod: r.payment_method,
    referenceNumber: r.reference_number,
    amountClaimed: toMoneyNumber(parseDecimal4(r.amount_claimed || 0)),
    currencyCode: r.currency_code || 'MWK',
    paymentDate: String(r.payment_date || '').slice(0, 10),
    notes: r.notes ?? null,
    status: r.status,
    reviewNote: r.review_note ?? null,
    reviewedByUsername: r.reviewed_by_username ?? null,
    reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
    createdAt: String(r.created_at),
  }));
}

export async function reviewPaymentNotification(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  notificationId: number,
  input: { decision: 'verified' | 'rejected'; reviewNote?: string | null }
) {
  if (input.decision !== 'verified' && input.decision !== 'rejected') {
    throw new AccountingError(400, "decision must be 'verified' or 'rejected'", 'INVALID_DECISION');
  }
  const curRes = await tx.query<any>(
    `SELECT * FROM customer_payment_notifications WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, notificationId]
  );
  if (curRes.rows.length === 0) throw new AccountingError(404, 'Payment notification not found', 'NOT_FOUND');
  const cur = curRes.rows[0];
  if (cur.status !== 'pending_verification') {
    throw new AccountingError(409, 'Payment notification has already been reviewed', 'ALREADY_REVIEWED');
  }

  const upd = await tx.query<any>(
    `UPDATE customer_payment_notifications
        SET status = $3,
            reviewed_by_user_id = $4,
            reviewed_at = NOW(),
            review_note = $5,
            updated_at = NOW()
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    [companyId, notificationId, input.decision, actor.userId ?? null, input.reviewNote?.trim() || null]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'PORTAL_PAYMENT_NOTIFICATION_REVIEWED',
    tableName: 'customer_payment_notifications',
    recordId: notificationId,
    oldValues: { status: cur.status },
    newValues: { status: input.decision, reviewNote: input.reviewNote?.trim() || null, autoPosted: false },
  });

  return {
    notification: upd.rows[0],
    financialPostingNote: 'Review status updated only. Post any actual receipt through the authoritative Payments workflow.',
  };
}

export async function getPortalCustomerStatement(
  tx: Transaction,
  auth: PortalAuthContext,
  targetCustomerId: number,
  periodStart: string,
  periodEnd: string
) {
  assertPortalCustomerScope(auth, targetCustomerId);
  const actor: ActorContext = {
    userId: 0,
    username: `portal:${auth.email}`,
    role: 'Read-Only',
  };
  const stmt = await generateCustomerStatement(tx, auth.companyId, actor, {
    customerId: targetCustomerId,
    periodStart,
    periodEnd,
    saveSnapshot: false,
  });
  await writeAuditLog(tx, {
    companyId: auth.companyId,
    actorUsername: `portal:${auth.email}`,
    action: 'PORTAL_STATEMENT_VIEWED',
    tableName: 'customers',
    recordId: targetCustomerId,
    source: 'customer_portal',
    newValues: { periodStart, periodEnd },
  });
  return stmt;
}
