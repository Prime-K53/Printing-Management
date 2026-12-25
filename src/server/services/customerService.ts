import { Transaction } from '@electric-sql/pglite';
import { AccountingError } from './accountingEngine.ts';

export interface CustomerContact {
  id: number;
  companyId: number;
  customerId: number;
  contactName: string;
  role: string | null;
  email: string | null;
  phone: string | null;
  isPrimary: boolean;
  languagePref?: string | null;
  notifyTransactional?: boolean;
  notifyFinancial?: boolean;
  notifyProduction?: boolean;
  notifyMarketing?: boolean;
  isVerified?: boolean;
  verifiedAt?: string | null;
  preferredChannel?: 'whatsapp' | 'sms' | 'email' | null;
  contactCategory?: 'general' | 'billing' | 'production' | 'executive' | 'procurement' | 'marketing';
  phoneVerified?: boolean;
  emailVerified?: boolean;
  isActive?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerBranch {
  id: number;
  companyId: number;
  customerId: number;
  branchCode: string | null;
  branchName: string;
  address: string | null;
  phone: string | null;
  isBillingDefault: boolean;
  isShippingDefault: boolean;
  deliveryInstructions: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export function extractBranchNameFromNotes(notes?: string | null): string | null {
  if (!notes) return null;
  const match = String(notes).match(/\[Branch:\s*([^\]]+)\]/i);
  const name = match?.[1]?.trim();
  return name ? name : null;
}

export async function resolveCustomerBranchId(
  tx: Transaction,
  companyId: number,
  customerId: number,
  branchId?: number | string | null
): Promise<number | null> {
  if (branchId === null || branchId === undefined || String(branchId).trim() === '') {
    return null;
  }
  const id = Number(branchId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AccountingError(400, 'Invalid branchId', 'INVALID_BRANCH_ID');
  }
  const res = await tx.query<{ id: number }>(
    `SELECT id FROM customer_branches WHERE company_id = $1 AND customer_id = $2 AND id = $3 LIMIT 1`,
    [companyId, customerId, id]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(400, 'Selected branch does not belong to this customer', 'INVALID_BRANCH');
  }
  return id;
}

async function resolveBranchCodeForCreate(
  tx: Transaction,
  companyId: number,
  customerId: number,
  requestedCode?: string | null
): Promise<string> {
  const custRes = await tx.query<{ customer_type: string | null }>(
    `SELECT customer_type FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }
  const normalized = requestedCode?.trim().toUpperCase();
  if (normalized) {
    const dup = await tx.query<{ id: number }>(
      `SELECT id FROM customer_branches WHERE company_id = $1 AND LOWER(branch_code) = LOWER($2) LIMIT 1`,
      [companyId, normalized]
    );
    if (dup.rows.length > 0) {
      throw new AccountingError(409, `Branch code "${normalized}" is already in use`, 'BRANCH_CODE_DUPLICATE');
    }
    return normalized;
  }

  const prefix = custRes.rows[0].customer_type === 'school' ? 'SCH-BR-' : 'BR-';
  const existingRes = await tx.query<{ branch_code: string | null }>(
    `SELECT branch_code FROM customer_branches WHERE company_id = $1 AND branch_code IS NOT NULL`,
    [companyId]
  );
  const used = new Set<string>();
  let maxSeq = 0;
  for (const row of existingRes.rows) {
    const code = String(row.branch_code || '').trim().toUpperCase();
    if (!code) continue;
    used.add(code);
    if (code.startsWith(prefix)) {
      const tail = Number(code.slice(prefix.length));
      if (Number.isInteger(tail) && tail > maxSeq) maxSeq = tail;
    }
  }
  let nextSeq = maxSeq + 1;
  while (used.has(`${prefix}${String(nextSeq).padStart(3, '0')}`)) {
    nextSeq += 1;
  }
  return `${prefix}${String(nextSeq).padStart(3, '0')}`;
}

// ─── Customer Contacts ──────────────────────────────────────────────────

export async function createContact(
  tx: Transaction,
  companyId: number,
  customerId: number,
  input: {
    contactName: string;
    role?: string;
    email?: string;
    phone?: string;
    isPrimary?: boolean;
    languagePref?: string | null;
    notifyTransactional?: boolean;
    notifyFinancial?: boolean;
    notifyProduction?: boolean;
    notifyMarketing?: boolean;
    isVerified?: boolean;
    preferredChannel?: 'whatsapp' | 'sms' | 'email' | null;
    contactCategory?: 'general' | 'billing' | 'production' | 'executive' | 'procurement' | 'marketing';
    phoneVerified?: boolean;
    emailVerified?: boolean;
    isActive?: boolean;
  }
): Promise<CustomerContact> {
  // C3 — duplicate-contact detection (name + phone/email fuzzy match).
  const nameKey = (input.contactName || '').trim().toLowerCase();
  const phoneKey = (input.phone || '').trim();
  const emailKey = (input.email || '').trim().toLowerCase();
  const dup = await tx.query<any>(
    `SELECT id, contact_name, phone, email
       FROM customer_contacts
      WHERE company_id = $1 AND customer_id = $2
        AND (
          LOWER(contact_name) = $3
          OR ($4::TEXT <> '' AND phone = $4)
          OR ($5::TEXT <> '' AND LOWER(email) = $5)
        )
      LIMIT 1`,
    [companyId, customerId, nameKey, phoneKey, emailKey]
  );
  if (dup.rows.length > 0) {
    const d = dup.rows[0];
    throw new AccountingError(
      409,
      `A contact matching "${d.contact_name}" already exists for this customer`,
      'CONTACT_DUPLICATE'
    );
  }
  if (input.isPrimary) {
    await tx.query(
      `UPDATE customer_contacts SET is_primary = FALSE WHERE company_id = $1 AND customer_id = $2`,
      [companyId, customerId]
    );
  }
  const isVerified = Boolean(input.isVerified);
  const validPreferred = ['whatsapp', 'sms', 'email'].includes(String(input.preferredChannel || ''))
    ? String(input.preferredChannel)
    : null;
  const validCategory = ['general', 'billing', 'production', 'executive', 'procurement', 'marketing'].includes(
    String(input.contactCategory || '')
  )
    ? String(input.contactCategory)
    : 'general';
  const res = await tx.query<any>(
    `INSERT INTO customer_contacts (
       company_id, customer_id, contact_name, role, email, phone, is_primary,
       language_pref, notify_transactional, notify_financial, notify_production, notify_marketing,
       is_verified, verified_at, preferred_channel, contact_category, phone_verified, email_verified, is_active
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING *`,
    [
      companyId,
      customerId,
      input.contactName,
      input.role || null,
      input.email || null,
      input.phone || null,
      input.isPrimary || false,
      input.languagePref || 'en',
      input.notifyTransactional !== false,
      Boolean(input.notifyFinancial),
      input.notifyProduction !== false,
      Boolean(input.notifyMarketing),
      isVerified,
      isVerified ? new Date().toISOString() : null,
      validPreferred,
      validCategory,
      Boolean(input.phoneVerified),
      Boolean(input.emailVerified),
      input.isActive !== false,
    ]
  );
  return mapContact(res.rows[0]);
}

export async function listContacts(tx: Transaction, companyId: number, customerId: number): Promise<CustomerContact[]> {
  const res = await tx.query<any>(
    `SELECT * FROM customer_contacts WHERE company_id = $1 AND customer_id = $2 ORDER BY is_primary DESC, contact_name`,
    [companyId, customerId]
  );
  return res.rows.map(mapContact);
}

export async function updateContact(
  tx: Transaction,
  companyId: number,
  contactId: number,
  input: {
    contactName?: string;
    role?: string;
    email?: string;
    phone?: string;
    isPrimary?: boolean;
    languagePref?: string | null;
    notifyTransactional?: boolean;
    notifyFinancial?: boolean;
    notifyProduction?: boolean;
    notifyMarketing?: boolean;
    isVerified?: boolean;
    preferredChannel?: 'whatsapp' | 'sms' | 'email' | null;
    contactCategory?: 'general' | 'billing' | 'production' | 'executive' | 'procurement' | 'marketing';
    phoneVerified?: boolean;
    emailVerified?: boolean;
    isActive?: boolean;
  }
): Promise<CustomerContact> {
  const current = await tx.query<any>(
    `SELECT * FROM customer_contacts WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, contactId]
  );
  if (current.rows.length === 0) throw new AccountingError(404, 'Contact not found', 'CONTACT_NOT_FOUND');

  if (input.isPrimary) {
    await tx.query(
      `UPDATE customer_contacts SET is_primary = FALSE WHERE company_id = $1 AND customer_id = $2`,
      [companyId, current.rows[0].customer_id]
    );
  }

  const c = current.rows[0];
  const willBePrimary = input.isPrimary ?? c.is_primary;
  // C1 — exactly one primary contact per customer.
  if (willBePrimary) {
    await tx.query(
      `UPDATE customer_contacts SET is_primary = FALSE, updated_at = NOW()
        WHERE company_id = $1 AND customer_id = $2 AND id <> $3 AND is_primary = TRUE`,
      [companyId, c.customer_id, contactId]
    );
  }
  const nextVerified = input.isVerified !== undefined ? Boolean(input.isVerified) : Boolean(c.is_verified);
  const nextVerifiedAt =
    nextVerified && !c.verified_at ? new Date().toISOString() : !nextVerified ? null : c.verified_at;
  const nextPreferred =
    input.preferredChannel !== undefined
      ? ['whatsapp', 'sms', 'email'].includes(String(input.preferredChannel || ''))
        ? String(input.preferredChannel)
        : null
      : c.preferred_channel ?? null;
  const nextCategory =
    input.contactCategory !== undefined &&
    ['general', 'billing', 'production', 'executive', 'procurement', 'marketing'].includes(
      String(input.contactCategory || '')
    )
      ? String(input.contactCategory)
      : c.contact_category || 'general';
  const res = await tx.query<any>(
    `UPDATE customer_contacts SET
       contact_name = $3, role = $4, email = $5, phone = $6, is_primary = $7,
       language_pref = $8, notify_transactional = $9, notify_financial = $10,
       notify_production = $11, notify_marketing = $12, is_verified = $13, verified_at = $14,
       preferred_channel = $15, contact_category = $16, phone_verified = $17, email_verified = $18, is_active = $19,
       updated_at = NOW()
     WHERE company_id = $1 AND id = $2 RETURNING *`,
    [
      companyId,
      contactId,
      input.contactName ?? c.contact_name,
      input.role ?? c.role,
      input.email ?? c.email,
      input.phone ?? c.phone,
      willBePrimary,
      input.languagePref ?? c.language_pref ?? 'en',
      input.notifyTransactional !== undefined ? Boolean(input.notifyTransactional) : c.notify_transactional !== false,
      input.notifyFinancial !== undefined ? Boolean(input.notifyFinancial) : Boolean(c.notify_financial),
      input.notifyProduction !== undefined ? Boolean(input.notifyProduction) : c.notify_production !== false,
      input.notifyMarketing !== undefined ? Boolean(input.notifyMarketing) : Boolean(c.notify_marketing),
      nextVerified,
      nextVerifiedAt,
      nextPreferred,
      nextCategory,
      input.phoneVerified !== undefined ? Boolean(input.phoneVerified) : Boolean(c.phone_verified),
      input.emailVerified !== undefined ? Boolean(input.emailVerified) : Boolean(c.email_verified),
      input.isActive !== undefined ? Boolean(input.isActive) : c.is_active !== false,
    ]
  );
  return mapContact(res.rows[0]);
}

export async function deleteContact(tx: Transaction, companyId: number, contactId: number): Promise<void> {
  const res = await tx.query(
    `DELETE FROM customer_contacts WHERE company_id = $1 AND id = $2`,
    [companyId, contactId]
  );
  if (res.rowCount === 0) throw new AccountingError(404, 'Contact not found', 'CONTACT_NOT_FOUND');
}

// ─── Customer Branches ──────────────────────────────────────────────────

export async function createBranch(
  tx: Transaction,
  companyId: number,
  customerId: number,
  input: { branchCode?: string | null; branchName: string; address?: string; phone?: string; isBillingDefault?: boolean; isShippingDefault?: boolean; deliveryInstructions?: string }
): Promise<CustomerBranch> {
  const branchCode = await resolveBranchCodeForCreate(tx, companyId, customerId, input.branchCode);
  if (input.isBillingDefault) {
    await tx.query(
      `UPDATE customer_branches SET is_billing_default = FALSE WHERE company_id = $1 AND customer_id = $2`,
      [companyId, customerId]
    );
  }
  if (input.isShippingDefault) {
    await tx.query(
      `UPDATE customer_branches SET is_shipping_default = FALSE WHERE company_id = $1 AND customer_id = $2`,
      [companyId, customerId]
    );
  }
  const res = await tx.query<any>(
    `INSERT INTO customer_branches (company_id, customer_id, branch_code, branch_name, address, phone, is_billing_default, is_shipping_default, delivery_instructions)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [companyId, customerId, branchCode, input.branchName, input.address || null, input.phone || null, input.isBillingDefault || false, input.isShippingDefault || false, input.deliveryInstructions || null]
  );
  return mapBranch(res.rows[0]);
}

export async function listBranches(
  tx: Transaction,
  companyId: number,
  customerId: number,
  includeInactive = false
): Promise<CustomerBranch[]> {
  const res = await tx.query<any>(
    `SELECT * FROM customer_branches
      WHERE company_id = $1 AND customer_id = $2
        AND ($3::BOOLEAN OR is_active = TRUE)
      ORDER BY is_active DESC, is_billing_default DESC, branch_name`,
    [companyId, customerId, includeInactive]
  );
  return res.rows.map(mapBranch);
}

export async function updateBranch(
  tx: Transaction,
  companyId: number,
  branchId: number,
  input: { branchCode?: string | null; branchName?: string; address?: string; phone?: string; isBillingDefault?: boolean; isShippingDefault?: boolean; deliveryInstructions?: string }
): Promise<CustomerBranch> {
  const current = await tx.query<any>(
    `SELECT * FROM customer_branches WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, branchId]
  );
  if (current.rows.length === 0) throw new AccountingError(404, 'Branch not found', 'BRANCH_NOT_FOUND');

  const c = current.rows[0];
  let nextBranchCode = c.branch_code ?? null;
  if (input.branchCode !== undefined) {
    const trimmed = input.branchCode === null ? '' : String(input.branchCode).trim().toUpperCase();
    if (trimmed) {
      const dup = await tx.query<{ id: number }>(
        `SELECT id FROM customer_branches WHERE company_id = $1 AND id <> $2 AND LOWER(branch_code) = LOWER($3) LIMIT 1`,
        [companyId, branchId, trimmed]
      );
      if (dup.rows.length > 0) {
        throw new AccountingError(409, `Branch code "${trimmed}" is already in use`, 'BRANCH_CODE_DUPLICATE');
      }
      nextBranchCode = trimmed;
    } else {
      nextBranchCode = null;
    }
  }
  // C2 — branch defaults must belong to the customer.
  const res = await tx.query<any>(
    `UPDATE customer_branches SET
       branch_code = $3, branch_name = $4, address = $5, phone = $6, is_billing_default = $7, is_shipping_default = $8, delivery_instructions = $9, updated_at = NOW()
     WHERE company_id = $1 AND id = $2 RETURNING *`,
    [companyId, branchId, nextBranchCode, input.branchName ?? c.branch_name, input.address ?? c.address, input.phone ?? c.phone, input.isBillingDefault ?? c.is_billing_default, input.isShippingDefault ?? c.is_shipping_default, input.deliveryInstructions ?? c.delivery_instructions]
  );
  if (input.isBillingDefault || input.isShippingDefault) {
    await tx.query(
      `UPDATE customer_branches SET is_billing_default = FALSE
        WHERE company_id = $1 AND customer_id = $2 AND id <> $3 AND is_billing_default = TRUE`,
      [companyId, c.customer_id, branchId]
    );
    await tx.query(
      `UPDATE customer_branches SET is_shipping_default = FALSE
        WHERE company_id = $1 AND customer_id = $2 AND id <> $3 AND is_shipping_default = TRUE`,
      [companyId, c.customer_id, branchId]
    );
  }
  return mapBranch(res.rows[0]);
}

/**
 * WS-3 C5 — soft-deactivate. The row is kept so historical documents that
 * reference this branch stay intact; it is hidden from pickers by default.
 */
export async function deactivateBranch(
  tx: Transaction,
  companyId: number,
  branchId: number
): Promise<CustomerBranch> {
  const res = await tx.query<any>(
    `UPDATE customer_branches SET is_active = FALSE, updated_at = NOW()
      WHERE company_id = $1 AND id = $2 RETURNING *`,
    [companyId, branchId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Branch not found', 'BRANCH_NOT_FOUND');
  return mapBranch(res.rows[0]);
}

export async function reactivateBranch(
  tx: Transaction,
  companyId: number,
  branchId: number
): Promise<CustomerBranch> {
  const res = await tx.query<any>(
    `UPDATE customer_branches SET is_active = TRUE, updated_at = NOW()
      WHERE company_id = $1 AND id = $2 RETURNING *`,
    [companyId, branchId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Branch not found', 'BRANCH_NOT_FOUND');
  return mapBranch(res.rows[0]);
}

// ─── Mappers ────────────────────────────────────────────────────────────

function mapContact(r: any): CustomerContact {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    customerId: Number(r.customer_id),
    contactName: r.contact_name,
    role: r.role,
    email: r.email,
    phone: r.phone,
    isPrimary: r.is_primary,
    languagePref: r.language_pref || 'en',
    notifyTransactional: r.notify_transactional !== false,
    notifyFinancial: Boolean(r.notify_financial),
    notifyProduction: r.notify_production !== false,
    notifyMarketing: Boolean(r.notify_marketing),
    isVerified: Boolean(r.is_verified),
    verifiedAt: r.verified_at || null,
    preferredChannel: (r.preferred_channel as any) || null,
    contactCategory: r.contact_category || 'general',
    phoneVerified: Boolean(r.phone_verified),
    emailVerified: Boolean(r.email_verified),
    isActive: r.is_active !== false,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapBranch(r: any): CustomerBranch {
  return {
    id: Number(r.id),
    companyId: Number(r.company_id),
    customerId: Number(r.customer_id),
    branchCode: r.branch_code ?? null,
    branchName: r.branch_name,
    address: r.address,
    phone: r.phone,
    isBillingDefault: r.is_billing_default,
    isShippingDefault: r.is_shipping_default,
    deliveryInstructions: r.delivery_instructions,
    isActive: r.is_active !== false,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}