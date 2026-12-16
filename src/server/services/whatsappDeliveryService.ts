import crypto from 'node:crypto';
import { Transaction } from '@electric-sql/pglite';
import { writeAuditLog } from '../audit.ts';
import { hasPermission, Permission, CompanyRole } from '../permissions.ts';
import { AccountingError, ActorContext } from './accountingEngine.ts';
import { getDocumentPreviewPayload, UnifiedDocumentKind } from './documentsService.ts';
import { generateCustomerStatement } from './salesService.ts';
import { generateSupplierStatement } from './purchasingService.ts';
import {
  CountryPhoneContext,
  maskPhoneForAudit,
  normalizePhoneToInternational,
  WhatsAppDeliveryMode,
  WhatsAppDeliveryState,
} from '../../shared/whatsapp.ts';

export type ShareLinkAccessPolicy = 'authenticated_only' | 'recipient_verified';

export interface ShareSnapshot {
  company: {
    name: string;
    address?: string;
    cityStateZip?: string;
    phone?: string;
    email?: string;
    currency?: string;
  };
  documentKind: string;
  documentId: number | null;
  documentNumber: string;
  title: string;
  documentDate: string;
  dueDate?: string | null;
  status: string;
  currencyCode: string;
  counterpartyName: string;
  lines: Array<{
    description: string;
    quantity: number;
    rate: number;
    amount: number;
  }>;
  totals: {
    subtotal: number;
    taxAmount: number;
    total: number;
    amountPaid?: number;
    balanceDue?: number;
  };
  notes?: string;
}

export interface WhatsAppDeliveryRecord {
  id: number;
  companyId: number;
  clientRequestId: string;
  sourceModule: string;
  documentKind: string | null;
  documentId: number | null;
  documentNumber: string | null;
  recipientName: string | null;
  recipientPhone: string;
  deliveryMode: WhatsAppDeliveryMode;
  state: WhatsAppDeliveryState;
  shareLinkId: number | null;
  shareUrl: string | null;
  shareExpiresAt: string | null;
  shareAccessPolicy: ShareLinkAccessPolicy | null;
  shareVerificationHint: string | null;
  communicationMessageId: number | null;
  failureReason: string | null;
  preparedAt: string;
  openedAt: string | null;
  confirmedSentAt: string | null;
  failedAt: string | null;
  cancelledAt: string | null;
}

let shareKeyFallback: string | null = null;
function getShareHmacKey(): string {
  return (
    process.env.DOCUMENT_SHARE_SECRET ||
    process.env.QR_TOKEN_KEY ||
    process.env.AUTH_SESSION_SECRET ||
    (shareKeyFallback ??= crypto.randomBytes(32).toString('hex'))
  );
}

function tokenLookupHmac(rawToken: string): string {
  return crypto.createHmac('sha256', getShareHmacKey()).update(rawToken).digest('hex');
}

function hashWithSalt(value: string, salt: string): string {
  return crypto.createHash('sha256').update(`${value}:${salt}`).digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function signShareVerificationCookie(linkId: number, expiresAtMs: number): string {
  const payload = `${linkId}.${expiresAtMs}`;
  const sig = crypto.createHmac('sha256', getShareHmacKey()).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export function verifyShareVerificationCookie(cookieValue: string | undefined, expectedLinkId: number): boolean {
  if (!cookieValue) return false;
  const parts = String(cookieValue).split('.');
  if (parts.length !== 3) return false;
  const linkId = Number(parts[0]);
  const expMs = Number(parts[1]);
  const sig = parts[2];
  if (!Number.isInteger(linkId) || linkId !== expectedLinkId) return false;
  if (!Number.isFinite(expMs) || expMs <= Date.now()) return false;
  const expected = crypto.createHmac('sha256', getShareHmacKey()).update(`${linkId}.${expMs}`).digest('hex');
  return timingSafeHexEqual(sig, expected);
}

const UNIFIED_DOC_KINDS = new Set<string>([
  'invoice',
  'sales_receipt',
  'estimate',
  'quote',
  'credit_memo',
  'payment_receipt',
  'bill',
  'purchase_order',
  'contract',
  'exam_batch',
  'printing_job',
  'attachment',
]);

export function requiredPermissionForDocumentKind(kind: string | null | undefined): Permission {
  switch (String(kind || '').toLowerCase()) {
    case 'bill':
    case 'purchase_order':
      return 'bills:read';
    case 'quote':
    case 'estimate':
      return 'estimates:read';
    case 'delivery_note':
      return 'delivery:read';
    case 'customer_statement':
      return 'customers:read';
    case 'vendor_statement':
      return 'vendors:read';
    case 'pos_receipt':
    case 'sales_order':
    case 'invoice':
    case 'sales_receipt':
    case 'credit_memo':
    case 'payment_receipt':
    case 'contract':
    case 'exam_batch':
    case 'printing_job':
      return 'invoices:read';
    case 'attachment':
    default:
      return 'attachments:read';
  }
}

export async function getCompanyCountryContext(
  tx: Transaction,
  companyId: number
): Promise<CountryPhoneContext & { companyName: string; currencySymbol: string }> {
  const compRes = await tx.query<{
    name: string;
    base_currency: string | null;
    currency_symbol: string | null;
    phone: string | null;
  }>(
    `SELECT name, base_currency, currency_symbol, phone FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const comp = compRes.rows[0];
  const settingsRes = await tx.query<{ setting_key: string; setting_value: string }>(
    `SELECT setting_key, setting_value
       FROM company_settings
      WHERE company_id = $1
        AND setting_key IN ('master_settings.organization', 'master_settings.notifications')`,
    [companyId]
  );

  let orgSettings: any = null;
  let notifSettings: any = null;
  for (const row of settingsRes.rows) {
    try {
      const parsed = JSON.parse(row.setting_value);
      if (row.setting_key === 'master_settings.organization') orgSettings = parsed;
      if (row.setting_key === 'master_settings.notifications') notifSettings = parsed;
    } catch {
      // ignore invalid JSON
    }
  }

  return {
    companyName: comp?.name || 'Prime Printing',
    currencySymbol: comp?.currency_symbol || 'K',
    baseCurrency: comp?.base_currency || 'MWK',
    companyPhone: comp?.phone || orgSettings?.phone || null,
    locale: orgSettings?.locale || null,
    timezone: orgSettings?.timezone || null,
    whatsappBusinessNumber: notifSettings?.whatsappBusinessNumber || null,
  };
}

async function resolvePartyPhoneAndCheckConsent(
  tx: Transaction,
  companyId: number,
  input: {
    customerId?: number | null;
    vendorId?: number | null;
    recipientPhone?: string | null;
  }
): Promise<{ phone: string | null; customerId: number | null }> {
  let resolvedPhone = input.recipientPhone?.trim() || null;
  let customerId = input.customerId && input.customerId > 0 ? Number(input.customerId) : null;

  if (customerId) {
    const cRes = await tx.query<{ phone: string | null; do_not_contact: boolean }>(
      `SELECT phone, do_not_contact FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, customerId]
    );
    const cust = cRes.rows[0];
    if (cust) {
      if (cust.do_not_contact) {
        throw new AccountingError(
          422,
          'Customer has opted out of outbound messages (do not contact).',
          'CUSTOMER_DO_NOT_CONTACT'
        );
      }
      if (!resolvedPhone && cust.phone) resolvedPhone = cust.phone;
    }
  } else if (input.vendorId && input.vendorId > 0) {
    const vRes = await tx.query<{ phone: string | null }>(
      `SELECT phone FROM vendors WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, Number(input.vendorId)]
    );
    if (!resolvedPhone && vRes.rows[0]?.phone) {
      resolvedPhone = vRes.rows[0].phone;
    }
  }

  if (customerId) {
    const consentRes = await tx.query<{ status: string }>(
      `SELECT status FROM communication_consents
        WHERE company_id = $1 AND customer_id = $2 AND channel = 'whatsapp'
        ORDER BY created_at DESC LIMIT 1`,
      [companyId, customerId]
    );
    if (consentRes.rows[0]?.status === 'withdrawn') {
      throw new AccountingError(
        422,
        'Customer has withdrawn WhatsApp communication consent.',
        'WHATSAPP_CONSENT_WITHDRAWN'
      );
    }
  }

  return { phone: resolvedPhone, customerId };
}

async function checkWhatsAppSuppression(
  tx: Transaction,
  companyId: number,
  e164Phone: string,
  rawPhone?: string | null
): Promise<void> {
  const candidates = Array.from(
    new Set([e164Phone, String(rawPhone || '').trim()].filter(Boolean))
  );
  if (candidates.length === 0) return;
  const suppRes = await tx.query<{ reason: string | null }>(
    `SELECT reason FROM communication_suppressions
      WHERE company_id = $1 AND channel = 'whatsapp' AND recipient = ANY($2::text[])
      LIMIT 1`,
    [companyId, candidates]
  );
  if (suppRes.rows.length > 0) {
    throw new AccountingError(
      422,
      `Recipient is suppressed for WhatsApp (${suppRes.rows[0].reason || 'suppressed'}).`,
      'WHATSAPP_SUPPRESSED'
    );
  }
}

async function buildAuthoritativeShareSnapshot(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    documentKind: string;
    documentId?: number | null;
    documentNumber: string;
    periodStart?: string | null;
    periodEnd?: string | null;
    statementType?: string | null;
    scope?: string | null;
    branchId?: number | null;
    attachmentsDir: string;
  }
): Promise<ShareSnapshot> {
  const kind = String(input.documentKind).toLowerCase();
  const docId = input.documentId && input.documentId > 0 ? Number(input.documentId) : null;

  const compRes = await tx.query<{
    name: string;
    address: string | null;
    city_state_zip: string | null;
    phone: string | null;
    email: string | null;
    base_currency: string | null;
    currency_symbol: string | null;
  }>(
    `SELECT name, address, city_state_zip, phone, email, base_currency, currency_symbol
       FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const comp = compRes.rows[0];
  const companyInfo = {
    name: comp?.name || 'Prime Printing',
    address: comp?.address || undefined,
    cityStateZip: comp?.city_state_zip || undefined,
    phone: comp?.phone || undefined,
    email: comp?.email || undefined,
    currency: comp?.currency_symbol || 'K',
  };
  const fallbackCurrency = comp?.base_currency || 'MWK';

  if (UNIFIED_DOC_KINDS.has(kind) && docId) {
    const preview = await getDocumentPreviewPayload(tx, companyId, kind as UnifiedDocumentKind, docId, {
      includeCosts: false, // Never expose internal production costs in external share snapshots
      canReadBills: hasPermission(actor.role as CompanyRole, 'bills:read'),
      attachmentsDir: input.attachmentsDir,
    });
    return {
      company: {
        name: preview.company?.name || companyInfo.name,
        address: preview.company?.address,
        cityStateZip: preview.company?.cityStateZip,
        phone: preview.company?.phone,
        email: preview.company?.email,
        currency: preview.company?.currency || companyInfo.currency,
      },
      documentKind: kind,
      documentId: docId,
      documentNumber: preview.documentNumber || input.documentNumber,
      title: preview.title || kind.replace(/_/g, ' '),
      documentDate: preview.documentDate || new Date().toISOString().slice(0, 10),
      dueDate: preview.dueDate || null,
      status: preview.status || 'open',
      currencyCode: preview.currencyCode || fallbackCurrency,
      counterpartyName: preview.counterparty?.name || 'Customer',
      lines: (preview.lines || []).slice(0, 100).map((l: any) => ({
        description: String(l.description || ''),
        quantity: Number(l.quantity || 0),
        rate: Number(l.rate || 0),
        amount: Number(l.amount || 0),
      })),
      totals: {
        subtotal: Number(preview.totals?.subtotal || 0),
        taxAmount: Number(preview.totals?.taxAmount || 0),
        total: Number(preview.totals?.total || 0),
        amountPaid: preview.totals?.amountPaid != null ? Number(preview.totals.amountPaid) : undefined,
        balanceDue: preview.totals?.balanceDue != null ? Number(preview.totals.balanceDue) : undefined,
      },
      notes: preview.notes || undefined,
    };
  }

  if (kind === 'delivery_note' && docId) {
    const dnRes = await tx.query<any>(
      `SELECT dn.id, dn.delivery_number, dn.dispatch_date::text, dn.status, dn.notes,
              c.company_name AS customer_name
         FROM delivery_notes dn
         LEFT JOIN customers c ON c.company_id = dn.company_id AND c.id = dn.customer_id
        WHERE dn.company_id = $1 AND dn.id = $2 LIMIT 1`,
      [companyId, docId]
    );
    if (dnRes.rows.length === 0) {
      throw new AccountingError(404, 'Delivery note not found', 'DOCUMENT_NOT_FOUND');
    }
    const dn = dnRes.rows[0];
    const lineRes = await tx.query<any>(
      `SELECT description, quantity_dispatched FROM delivery_note_lines WHERE delivery_note_id = $1 ORDER BY id`,
      [docId]
    );
    return {
      company: companyInfo,
      documentKind: 'delivery_note',
      documentId: docId,
      documentNumber: dn.delivery_number || input.documentNumber,
      title: 'Delivery Note',
      documentDate: dn.dispatch_date || new Date().toISOString().slice(0, 10),
      status: dn.status || 'prepared',
      currencyCode: fallbackCurrency,
      counterpartyName: dn.customer_name || 'Customer',
      lines: lineRes.rows.map((r: any) => ({
        description: String(r.description || ''),
        quantity: Number(r.quantity_dispatched || 0),
        rate: 0,
        amount: 0,
      })),
      totals: { subtotal: 0, taxAmount: 0, total: 0 },
      notes: dn.notes || undefined,
    };
  }

  if (kind === 'pos_receipt' && docId) {
    const posRes = await tx.query<any>(
      `SELECT po.id, po.receipt_number,
              COALESCE(c.company_name, 'Walk-in Customer') AS customer_name,
              po.order_date::text AS sale_date,
              po.subtotal, po.tax_amount, po.total, po.status, po.notes
         FROM pos_orders po
         LEFT JOIN customers c ON c.company_id = po.company_id AND c.id = po.customer_id
        WHERE po.company_id = $1 AND po.id = $2 LIMIT 1`,
      [companyId, docId]
    );
    if (posRes.rows.length === 0) {
      throw new AccountingError(404, 'POS receipt not found', 'DOCUMENT_NOT_FOUND');
    }
    const po = posRes.rows[0];
    const lineRes = await tx.query<any>(
      `SELECT description, quantity, unit_price, line_total FROM pos_order_lines WHERE pos_order_id = $1 ORDER BY id`,
      [docId]
    );
    return {
      company: companyInfo,
      documentKind: 'pos_receipt',
      documentId: docId,
      documentNumber: po.receipt_number || input.documentNumber,
      title: 'POS Receipt',
      documentDate: po.sale_date || new Date().toISOString().slice(0, 10),
      status: po.status || 'completed',
      currencyCode: fallbackCurrency,
      counterpartyName: po.customer_name || 'Walk-in Customer',
      lines: lineRes.rows.map((r: any) => ({
        description: String(r.description || ''),
        quantity: Number(r.quantity || 0),
        rate: Number(r.unit_price || 0),
        amount: Number(r.line_total || 0),
      })),
      totals: {
        subtotal: Number(po.subtotal || 0),
        taxAmount: Number(po.tax_amount || 0),
        total: Number(po.total || 0),
        amountPaid: Number(po.total || 0),
        balanceDue: 0,
      },
      notes: po.notes || undefined,
    };
  }

  if (kind === 'customer_statement' && docId) {
    const stmt = await generateCustomerStatement(tx, companyId, actor, {
      customerId: docId,
      periodStart: input.periodStart || undefined,
      periodEnd: input.periodEnd || undefined,
      statementType: input.statementType || undefined,
      scope: input.scope || undefined,
      branchId: input.branchId ?? undefined,
      saveSnapshot: true,
    });
    const scopeLabel =
      stmt.statementType === 'consolidated'
        ? 'Consolidated Institution'
        : stmt.accountLabel && stmt.accountLabel !== stmt.customerName
          ? stmt.accountLabel
          : '';
    return {
      company: companyInfo,
      documentKind: 'customer_statement',
      documentId: stmt.statementId ?? docId,
      documentNumber: input.documentNumber || `STMT-${docId}`,
      title: `Customer Statement${scopeLabel ? ` · ${scopeLabel}` : ''} (${stmt.periodStart} to ${stmt.periodEnd})`,
      documentDate: stmt.periodEnd,
      status: 'issued',
      currencyCode: stmt.currencyCode || fallbackCurrency,
      counterpartyName: scopeLabel ? `${stmt.customerName} — ${scopeLabel}` : stmt.customerName,
      lines: (stmt.lines || []).slice(0, 120).map((l: any) => ({
        description: `${l.date} · ${stmt.statementType === 'consolidated' && l.accountLabel ? `[${l.accountLabel}] ` : ''}${l.type} ${l.number}`,
        quantity: 1,
        rate: Number(l.charge || l.credit || 0),
        amount: Number(l.runningBalance || 0),
      })),
      totals: {
        subtotal: Number(stmt.openingBalance || 0),
        taxAmount: 0,
        total: Number(stmt.closingBalance || 0),
        balanceDue: Number(stmt.closingBalance || 0),
      },
      notes: `${scopeLabel ? `Scope: ${scopeLabel} · ` : ''}Opening balance: ${Number(stmt.openingBalance || 0).toFixed(2)} ${stmt.currencyCode}`,
    };
  }

  if (kind === 'vendor_statement' && docId) {
    const stmt = await generateSupplierStatement(tx, companyId, actor, {
      vendorId: docId,
      periodStart: input.periodStart || undefined,
      periodEnd: input.periodEnd || undefined,
      saveSnapshot: true,
    });
    return {
      company: companyInfo,
      documentKind: 'vendor_statement',
      documentId: stmt.statementId ?? docId,
      documentNumber: input.documentNumber || `VSTMT-${docId}`,
      title: `Supplier Statement (${stmt.periodStart} to ${stmt.periodEnd})`,
      documentDate: stmt.periodEnd,
      status: 'issued',
      currencyCode: stmt.currencyCode || fallbackCurrency,
      counterpartyName: stmt.vendorName,
      lines: (stmt.lines || []).slice(0, 120).map(l => ({
        description: `${l.date} · ${l.type} ${l.number}`,
        quantity: 1,
        rate: Number(l.charge || l.credit || 0),
        amount: Number(l.runningBalance || 0),
      })),
      totals: {
        subtotal: Number(stmt.openingBalance || 0),
        taxAmount: 0,
        total: Number(stmt.closingBalance || 0),
        balanceDue: Number(stmt.closingBalance || 0),
      },
      notes: `Opening balance: ${Number(stmt.openingBalance || 0).toFixed(2)} ${stmt.currencyCode}`,
    };
  }

  if (kind === 'sales_order' && docId) {
    const soRes = await tx.query<any>(
      `SELECT so.id, so.sales_order_number, so.order_date::text, so.due_date::text,
              so.status, so.currency_code, so.subtotal, so.tax_amount, so.total, so.notes,
              c.company_name AS customer_name
         FROM sales_orders so
         LEFT JOIN customers c ON c.company_id = so.company_id AND c.id = so.customer_id
        WHERE so.company_id = $1 AND so.id = $2 LIMIT 1`,
      [companyId, docId]
    );
    if (soRes.rows.length === 0) {
      throw new AccountingError(404, 'Sales order not found', 'DOCUMENT_NOT_FOUND');
    }
    const so = soRes.rows[0];
    const lineRes = await tx.query<any>(
      `SELECT description, quantity, unit_price, amount
         FROM sales_order_lines
        WHERE company_id = $1 AND sales_order_id = $2
        ORDER BY line_no, id`,
      [companyId, docId]
    );
    return {
      company: companyInfo,
      documentKind: 'sales_order',
      documentId: docId,
      documentNumber: so.sales_order_number || input.documentNumber,
      title: `Sales Order ${so.sales_order_number || input.documentNumber}`,
      documentDate: so.order_date || new Date().toISOString().slice(0, 10),
      dueDate: so.due_date || null,
      status: so.status || 'confirmed',
      currencyCode: so.currency_code || fallbackCurrency,
      counterpartyName: so.customer_name || 'Customer',
      lines: lineRes.rows.map((r: any) => ({
        description: String(r.description || ''),
        quantity: Number(r.quantity || 0),
        rate: Number(r.unit_price || 0),
        amount: Number(r.amount || 0),
      })),
      totals: {
        subtotal: Number(so.subtotal || 0),
        taxAmount: Number(so.tax_amount || 0),
        total: Number(so.total || 0),
      },
      notes: so.notes || undefined,
    };
  }

  throw new AccountingError(
    400,
    `Secure document link is not supported for '${input.documentKind}' without a persisted document record.`,
    'UNSUPPORTED_DOCUMENT_LINK'
  );
}

function mapDeliveryRow(
  r: any,
  extras?: { shareUrl?: string | null; shareVerificationHint?: string | null; communicationMessageId?: number | null }
): WhatsAppDeliveryRecord {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    clientRequestId: r.client_request_id,
    sourceModule: r.source_module,
    documentKind: r.document_kind ?? null,
    documentId: r.document_id != null ? Number(r.document_id) : null,
    documentNumber: r.document_number ?? null,
    recipientName: r.recipient_name ?? null,
    recipientPhone: r.recipient_phone,
    deliveryMode: r.delivery_mode,
    state: r.state,
    shareLinkId: r.share_link_id != null ? Number(r.share_link_id) : null,
    shareUrl: extras?.shareUrl ?? null,
    shareExpiresAt: r.share_expires_at ?? null,
    shareAccessPolicy: r.share_access_policy ?? null,
    shareVerificationHint: extras?.shareVerificationHint ?? null,
    communicationMessageId: extras?.communicationMessageId ?? null,
    failureReason: r.failure_reason ?? null,
    preparedAt: r.prepared_at,
    openedAt: r.opened_at ?? null,
    confirmedSentAt: r.confirmed_sent_at ?? null,
    failedAt: r.failed_at ?? null,
    cancelledAt: r.cancelled_at ?? null,
  };
}

export async function prepareWhatsAppDelivery(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    clientRequestId: string;
    sourceModule: string;
    documentKind?: string | null;
    documentId?: number | null;
    documentNumber?: string | null;
    customerId?: number | null;
    vendorId?: number | null;
    recipientName?: string | null;
    recipientPhone?: string | null;
    deliveryMode: WhatsAppDeliveryMode;
    messageLength?: number;
    createShareLink?: boolean;
    accessPolicy?: ShareLinkAccessPolicy;
    expiresInHours?: number;
    periodStart?: string | null;
    periodEnd?: string | null;
    syncCommunicationsInbox?: boolean;
    messageBodyForInbox?: string | null;
    baseUrl?: string;
    attachmentsDir: string;
  }
): Promise<{ delivery: WhatsAppDeliveryRecord; idempotentReplay: boolean }> {
  const clientRequestId = String(input.clientRequestId || '').trim();
  if (!clientRequestId) {
    throw new AccountingError(400, 'clientRequestId is required', 'MISSING_CLIENT_REQUEST_ID');
  }

  // Idempotency / duplicate-click protection
  const existingRes = await tx.query<any>(
    `SELECT d.*, l.expires_at::text AS share_expires_at, l.access_policy AS share_access_policy
       FROM whatsapp_deliveries d
       LEFT JOIN document_share_links l ON l.company_id = d.company_id AND l.id = d.share_link_id
      WHERE d.company_id = $1 AND d.client_request_id = $2
      LIMIT 1`,
    [companyId, clientRequestId]
  );
  if (existingRes.rows.length > 0) {
    return { delivery: mapDeliveryRow(existingRes.rows[0]), idempotentReplay: true };
  }

  // Document permission check when referencing a document
  if (input.documentKind) {
    const reqPerm = requiredPermissionForDocumentKind(input.documentKind);
    if (!hasPermission(actor.role as CompanyRole, reqPerm)) {
      throw new AccountingError(
        403,
        `Missing required permission (${reqPerm}) to share this document.`,
        'FORBIDDEN'
      );
    }
  }

  const countryCtx = await getCompanyCountryContext(tx, companyId);
  const { phone: candidatePhone } = await resolvePartyPhoneAndCheckConsent(tx, companyId, {
    customerId: input.customerId,
    vendorId: input.vendorId,
    recipientPhone: input.recipientPhone,
  });

  const phoneNorm = normalizePhoneToInternational(candidatePhone, countryCtx);
  if (!phoneNorm.ok) {
    throw new AccountingError(422, phoneNorm.reason, phoneNorm.code);
  }

  await checkWhatsAppSuppression(tx, companyId, phoneNorm.e164, candidatePhone);

  let shareLinkId: number | null = null;
  let shareUrl: string | null = null;
  let shareExpiresAt: string | null = null;
  let shareAccessPolicy: ShareLinkAccessPolicy | null = null;
  let shareVerificationHint: string | null = null;

  if (input.createShareLink && input.documentKind && input.documentId && Number(input.documentId) > 0) {
    const docKind = String(input.documentKind).toLowerCase();
    const docId = Number(input.documentId);
    const docNumber = String(input.documentNumber || `${docKind.toUpperCase()}-${docId}`).trim();

    const snapshot = await buildAuthoritativeShareSnapshot(tx, companyId, actor, {
      documentKind: docKind,
      documentId: docId,
      documentNumber: docNumber,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      attachmentsDir: input.attachmentsDir,
    });

    // Attachment files default to strict authenticated-only access
    const effectivePolicy: ShareLinkAccessPolicy =
      docKind === 'attachment'
        ? 'authenticated_only'
        : input.accessPolicy === 'authenticated_only'
          ? 'authenticated_only'
          : 'recipient_verified';

    const ttlHours = Math.min(24 * 30, Math.max(1, Number(input.expiresInHours || 72)));
    const expiresAtDate = new Date(Date.now() + ttlHours * 3600_000);
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenSalt = crypto.randomBytes(16).toString('hex');
    const tokenHash = hashWithSalt(rawToken, tokenSalt);
    const tokenLookup = tokenLookupHmac(rawToken);

    let accessCodeHash: string | null = null;
    let accessCodeSalt: string | null = null;
    if (effectivePolicy === 'recipient_verified') {
      const accessCode = String(crypto.randomInt(100000, 999999));
      accessCodeSalt = crypto.randomBytes(16).toString('hex');
      accessCodeHash = hashWithSalt(accessCode, accessCodeSalt);
      shareVerificationHint = `Verify with access code ${accessCode} or last 4 digits of recipient phone`;
    }

    const linkIns = await tx.query<{ id: number; expires_at: string }>(
      `INSERT INTO document_share_links (
         company_id, token_lookup, token_hash, token_salt,
         document_kind, document_id, document_number,
         recipient_name, recipient_phone, access_policy,
         access_code_hash, access_code_salt, expires_at,
         max_views, snapshot_json, created_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,25,$14::jsonb,$15)
       RETURNING id, expires_at::text`,
      [
        companyId,
        tokenLookup,
        tokenHash,
        tokenSalt,
        docKind,
        docId,
        docNumber,
        input.recipientName?.trim() || snapshot.counterpartyName || null,
        phoneNorm.e164,
        effectivePolicy,
        accessCodeHash,
        accessCodeSalt,
        expiresAtDate.toISOString(),
        JSON.stringify(snapshot),
        actor.userId,
      ]
    );
    shareLinkId = Number(linkIns.rows[0].id);
    shareExpiresAt = linkIns.rows[0].expires_at;
    shareAccessPolicy = effectivePolicy;
    const base = (input.baseUrl || '').replace(/\/+$/, '');
    shareUrl = `${base}/api/whatsapp/shared/${rawToken}`;
  }

  let communicationMessageId: number | null = null;
  if (input.syncCommunicationsInbox && input.messageBodyForInbox?.trim()) {
    const commIns = await tx.query<{ id: number }>(
      `INSERT INTO communications_messages (company_id, channel, recipient, body, provider, status)
       VALUES ($1, 'whatsapp', $2, $3, 'whatsapp_link', 'queued')
       RETURNING id`,
      [companyId, phoneNorm.e164, input.messageBodyForInbox.trim()]
    );
    communicationMessageId = Number(commIns.rows[0].id);
  }

  const ins = await tx.query<any>(
    `INSERT INTO whatsapp_deliveries (
       company_id, client_request_id, source_module,
       document_kind, document_id, document_number,
       recipient_name, recipient_phone, delivery_mode,
       state, share_link_id, message_length, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'prepared',$10,$11,$12)
     RETURNING *`,
    [
      companyId,
      clientRequestId,
      String(input.sourceModule || 'unknown').slice(0, 64),
      input.documentKind ? String(input.documentKind).toLowerCase() : null,
      input.documentId && Number(input.documentId) > 0 ? Number(input.documentId) : null,
      input.documentNumber?.trim() || null,
      input.recipientName?.trim() || null,
      phoneNorm.e164,
      input.deliveryMode,
      shareLinkId,
      Math.max(0, Number(input.messageLength || 0)),
      actor.userId,
    ]
  );

  const row = ins.rows[0];
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'WHATSAPP_DELIVERY_PREPARED',
    tableName: 'whatsapp_deliveries',
    recordId: Number(row.id),
    newValues: {
      sourceModule: row.source_module,
      documentKind: row.document_kind,
      documentNumber: row.document_number,
      deliveryMode: row.delivery_mode,
      recipientPhoneMasked: maskPhoneForAudit(phoneNorm.e164),
      messageLength: Number(row.message_length),
      hasShareLink: shareLinkId !== null,
      state: 'prepared',
    },
  });

  return {
    delivery: mapDeliveryRow(
      {
        ...row,
        share_expires_at: shareExpiresAt,
        share_access_policy: shareAccessPolicy,
      },
      { shareUrl, shareVerificationHint, communicationMessageId }
    ),
    idempotentReplay: false,
  };
}

export async function updateWhatsAppDeliveryState(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  deliveryId: number,
  input: {
    state: WhatsAppDeliveryState;
    failureReason?: string | null;
    communicationMessageId?: number | null;
  }
): Promise<WhatsAppDeliveryRecord> {
  const existingRes = await tx.query<any>(
    `SELECT * FROM whatsapp_deliveries WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, deliveryId]
  );
  if (existingRes.rows.length === 0) {
    throw new AccountingError(404, 'WhatsApp delivery record not found', 'DELIVERY_NOT_FOUND');
  }
  const existing = existingRes.rows[0];
  const currentState = existing.state as WhatsAppDeliveryState;
  const nextState = input.state;

  if (currentState === 'user_confirmed_sent' && nextState !== 'user_confirmed_sent') {
    throw new AccountingError(
      409,
      'Confirmed sent deliveries cannot transition backward.',
      'INVALID_STATE_TRANSITION'
    );
  }
  if (nextState === 'prepared' && currentState !== 'prepared') {
    throw new AccountingError(409, 'Cannot revert delivery back to prepared.', 'INVALID_STATE_TRANSITION');
  }

  const failureReason =
    nextState === 'failed' || nextState === 'cancelled'
      ? String(input.failureReason || (nextState === 'cancelled' ? 'User cancelled sharing' : 'Failed to open WhatsApp')).slice(0, 240)
      : null;

  const upd = await tx.query<any>(
    `UPDATE whatsapp_deliveries
        SET state = $3,
            failure_reason = COALESCE($4, failure_reason),
            opened_at = CASE WHEN $3 = 'whatsapp_opened' THEN COALESCE(opened_at, NOW()) ELSE opened_at END,
            confirmed_sent_at = CASE WHEN $3 = 'user_confirmed_sent' THEN COALESCE(confirmed_sent_at, NOW()) ELSE confirmed_sent_at END,
            failed_at = CASE WHEN $3 = 'failed' THEN COALESCE(failed_at, NOW()) ELSE failed_at END,
            cancelled_at = CASE WHEN $3 = 'cancelled' THEN COALESCE(cancelled_at, NOW()) ELSE cancelled_at END
      WHERE company_id = $1 AND id = $2
      RETURNING *`,
    [companyId, deliveryId, nextState, failureReason]
  );

  // Sync communications_messages if linked from Inbox
  if (input.communicationMessageId && Number(input.communicationMessageId) > 0) {
    const commStatus =
      nextState === 'user_confirmed_sent'
        ? 'sent'
        : nextState === 'whatsapp_opened'
          ? 'whatsapp_opened'
          : nextState === 'failed'
            ? 'failed'
            : nextState === 'cancelled'
              ? 'cancelled'
              : 'queued';
    await tx.query(
      `UPDATE communications_messages
          SET status = $3,
              error = $4,
              sent_at = CASE WHEN $3 = 'sent' THEN COALESCE(sent_at, NOW()) ELSE sent_at END,
              updated_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(input.communicationMessageId), commStatus, failureReason]
    );
  }

  const actionMap: Record<WhatsAppDeliveryState, string> = {
    prepared: 'WHATSAPP_DELIVERY_PREPARED',
    whatsapp_opened: 'WHATSAPP_DELIVERY_OPENED',
    user_confirmed_sent: 'WHATSAPP_DELIVERY_CONFIRMED_SENT',
    failed: 'WHATSAPP_DELIVERY_FAILED',
    cancelled: 'WHATSAPP_DELIVERY_CANCELLED',
  };

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: actionMap[nextState],
    tableName: 'whatsapp_deliveries',
    recordId: deliveryId,
    oldValues: { state: currentState },
    newValues: {
      state: nextState,
      sourceModule: existing.source_module,
      documentKind: existing.document_kind,
      documentNumber: existing.document_number,
      recipientPhoneMasked: maskPhoneForAudit(existing.recipient_phone),
      failureReason,
    },
  });

  return mapDeliveryRow(upd.rows[0]);
}

export async function listWhatsAppDeliveries(
  tx: Transaction,
  companyId: number,
  filters: { documentKind?: string; documentId?: number; limit?: number } = {}
): Promise<WhatsAppDeliveryRecord[]> {
  const conds = ['d.company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;
  if (filters.documentKind) {
    conds.push(`d.document_kind = $${idx++}`);
    params.push(filters.documentKind.toLowerCase());
  }
  if (filters.documentId && Number.isInteger(filters.documentId)) {
    conds.push(`d.document_id = $${idx++}`);
    params.push(filters.documentId);
  }
  const lim = Math.min(200, Math.max(1, Number(filters.limit || 50)));
  params.push(lim);

  const res = await tx.query<any>(
    `SELECT d.*, l.expires_at::text AS share_expires_at, l.access_policy AS share_access_policy
       FROM whatsapp_deliveries d
       LEFT JOIN document_share_links l ON l.company_id = d.company_id AND l.id = d.share_link_id
      WHERE ${conds.join(' AND ')}
      ORDER BY d.prepared_at DESC, d.id DESC
      LIMIT $${idx}`,
    params
  );
  return res.rows.map(r => mapDeliveryRow(r));
}

export async function revokeShareLink(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  shareLinkId: number
): Promise<{ revoked: boolean }> {
  const res = await tx.query<{ id: number }>(
    `UPDATE document_share_links
        SET revoked_at = NOW()
      WHERE company_id = $1 AND id = $2 AND revoked_at IS NULL
      RETURNING id`,
    [companyId, shareLinkId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Share link not found or already revoked', 'SHARE_LINK_NOT_FOUND');
  }
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'WHATSAPP_SHARE_LINK_REVOKED',
    tableName: 'document_share_links',
    recordId: shareLinkId,
  });
  return { revoked: true };
}

export interface ShareLinkRow {
  id: number;
  companyId: number;
  documentKind: string;
  documentId: number | null;
  documentNumber: string;
  recipientPhone: string | null;
  accessPolicy: ShareLinkAccessPolicy;
  accessCodeHash: string | null;
  accessCodeSalt: string | null;
  expiresAt: string;
  maxViews: number;
  viewCount: number;
  revokedAt: string | null;
  snapshot: ShareSnapshot | null;
  companyName: string;
}

export async function lookupShareLinkByToken(
  tx: Transaction,
  rawToken: string
): Promise<
  | { status: 'not_found' }
  | { status: 'revoked'; link: ShareLinkRow }
  | { status: 'expired'; link: ShareLinkRow }
  | { status: 'max_views_exceeded'; link: ShareLinkRow }
  | { status: 'active'; link: ShareLinkRow }
> {
  const clean = String(rawToken || '').trim();
  if (!clean || clean.length < 16) return { status: 'not_found' };

  const lookup = tokenLookupHmac(clean);
  const res = await tx.query<any>(
    `SELECT l.*, c.name AS company_name
       FROM document_share_links l
       JOIN companies c ON c.id = l.company_id
      WHERE l.token_lookup = $1
      LIMIT 1`,
    [lookup]
  );
  if (res.rows.length === 0) return { status: 'not_found' };

  const r = res.rows[0];
  const expectedHash = hashWithSalt(clean, r.token_salt);
  if (!timingSafeHexEqual(expectedHash, r.token_hash)) {
    return { status: 'not_found' };
  }

  const link: ShareLinkRow = {
    id: Number(r.id),
    companyId: Number(r.company_id),
    documentKind: r.document_kind,
    documentId: r.document_id != null ? Number(r.document_id) : null,
    documentNumber: r.document_number,
    recipientPhone: r.recipient_phone ?? null,
    accessPolicy: r.access_policy,
    accessCodeHash: r.access_code_hash ?? null,
    accessCodeSalt: r.access_code_salt ?? null,
    expiresAt: r.expires_at,
    maxViews: Number(r.max_views),
    viewCount: Number(r.view_count),
    revokedAt: r.revoked_at ?? null,
    snapshot: r.snapshot_json ?? null,
    companyName: r.company_name || 'Prime Printing',
  };

  if (link.revokedAt) return { status: 'revoked', link };
  if (new Date(link.expiresAt).getTime() <= Date.now()) return { status: 'expired', link };
  if (link.viewCount >= link.maxViews) return { status: 'max_views_exceeded', link };
  return { status: 'active', link };
}

export function verifyShareLinkPasscode(link: ShareLinkRow, candidate: string): boolean {
  const cleaned = String(candidate || '').trim();
  if (!cleaned) return false;

  // Match 6-digit access code
  if (link.accessCodeHash && link.accessCodeSalt) {
    const candidateHash = hashWithSalt(cleaned, link.accessCodeSalt);
    if (timingSafeHexEqual(candidateHash, link.accessCodeHash)) {
      return true;
    }
  }

  // Or match last 4 digits of recipient's normalized WhatsApp phone number
  if (link.recipientPhone) {
    const phoneDigits = link.recipientPhone.replace(/[^\d]/g, '');
    const candidateDigits = cleaned.replace(/[^\d]/g, '');
    if (candidateDigits.length === 4 && phoneDigits.length >= 4) {
      const actualLast4 = phoneDigits.slice(-4);
      if (timingSafeHexEqual(candidateDigits, actualLast4)) {
        return true;
      }
    }
  }

  return false;
}

export async function recordShareLinkAccess(
  tx: Transaction,
  link: ShareLinkRow,
  accessMode: 'authenticated_session' | 'recipient_verified'
): Promise<void> {
  await tx.query(
    `UPDATE document_share_links SET view_count = view_count + 1 WHERE company_id = $1 AND id = $2`,
    [link.companyId, link.id]
  );
  await writeAuditLog(tx, {
    companyId: link.companyId,
    actorUserId: null,
    actorUsername: accessMode === 'authenticated_session' ? 'authenticated_user' : 'whatsapp_recipient',
    action: 'WHATSAPP_SHARE_LINK_ACCESSED',
    tableName: 'document_share_links',
    recordId: link.id,
    newValues: {
      documentKind: link.documentKind,
      documentNumber: link.documentNumber,
      accessMode,
      viewCount: link.viewCount + 1,
    },
  });
}
