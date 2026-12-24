import crypto from 'node:crypto';
import type { Transaction } from '@electric-sql/pglite';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import { loadServerConfig, type ServerConfig } from '../config.ts';
import { loadCompanyFileBuffer, storeCompanyFile } from './fileVault.ts';
import { sendTwilioMessage, twilioConfigFromEnv } from './twilioService.ts';
import {
  generateCustomerAgreementPdfBuffer,
  resolveSafePdfLogoDataUrl,
  type AgreementPdfRenderData,
  type AgreementPdfSignatory,
} from './customerAgreementPdfService.ts';
import {
  cleanAddressField,
  formatContactInline,
  formatContactLines,
  formatStructuredAddress,
  formatStructuredAddressLines,
} from '../../utils/addressFormatter.ts';
import {
  PAYMENT_AGREEMENT_DEFAULT_SUBTITLE,
  PAYMENT_AGREEMENT_DEFAULT_SUPPLIER_ADDRESS,
  PAYMENT_AGREEMENT_DEFAULT_SUPPLIER_CONTACT,
  PAYMENT_AGREEMENT_DEFAULT_TITLE,
  PAYMENT_AGREEMENT_FOOTER_CONTACT,
  PAYMENT_AGREEMENT_HEADER_TAGLINE,
  PAYMENT_AGREEMENT_TEMPLATE_CODE,
  PAYMENT_AGREEMENT_V2_DEFAULT_ANNUAL_INTEREST_PCT,
  PAYMENT_AGREEMENT_V2_SECTIONS,
  renderAgreementDocument,
  type ContractTemplateSection,
} from './paymentAgreementTemplate.ts';

export async function getCompanySigInterestRatePct(
  tx: Transaction,
  companyId: number
): Promise<number> {
  try {
    const res = await tx.query<{ setting_value: string }>(
      `SELECT setting_value FROM company_settings
        WHERE company_id = $1 AND setting_key = 'master_settings.customersSuppliers'
        LIMIT 1`,
      [companyId]
    );
    if (res.rows.length > 0 && res.rows[0].setting_value) {
      const parsed = JSON.parse(res.rows[0].setting_value);
      const val = Number(parsed?.sigDefaultAnnualInterestPct);
      if (Number.isFinite(val) && val >= 0 && val <= 100) return val;
    }
  } catch {
    // Fallback to default
  }
  return PAYMENT_AGREEMENT_V2_DEFAULT_ANNUAL_INTEREST_PCT;
}

export type AgreementStatus =
  | 'draft'
  | 'pending_signature'
  | 'partially_signed'
  | 'executed'
  | 'expired'
  | 'terminated'
  | 'superseded';

export type SupplyArrangement =
  | 'pay_forward_sig'
  | 'deferred_credit'
  | 'institutional_credit'
  | 'cash'
  | 'any';

export type GpsPolicy = 'required' | 'optional' | 'override_allowed';
export type GpsPermissionStatus =
  | 'granted'
  | 'denied'
  | 'unavailable'
  | 'inaccurate'
  | 'not_requested';

export type SignatoryRole =
  | 'Headteacher'
  | 'Deputy Headteacher'
  | 'Director'
  | 'Proprietor'
  | 'Other';

export const ALLOWED_SIGNATORY_ROLES: SignatoryRole[] = [
  'Headteacher',
  'Deputy Headteacher',
  'Director',
  'Proprietor',
  'Other',
];

export type OtpDispatcher = (payload: {
  phone: string;
  code: string;
  channel: 'sms' | 'whatsapp';
  contractReference: string;
}) => Promise<{ ok: boolean; status: string }>;

const SIGNING_OTP_TTL_MINUTES = 10;
const SIGNING_OTP_MAX_ATTEMPTS = 5;
const SIGNING_OTP_RATE_LIMIT_PER_HOUR = 5;
const MAX_SIGNATURE_BYTES = 500_000;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function getSigningSecretKey(): string {
  const envKey = (
    process.env.CONTRACT_SIGNING_SECRET ||
    process.env.QR_TOKEN_KEY ||
    process.env.AUTH_SESSION_SECRET ||
    ''
  ).trim();
  if (envKey) return envKey;
  return loadServerConfig().authSessionSecret;
}

export function hashOpaqueToken(token: string): string {
  return crypto
    .createHmac('sha256', getSigningSecretKey())
    .update(`contract-tok-v1:${token}`)
    .digest('hex');
}

function deriveTokenEncryptionKey(): Buffer {
  return crypto
    .createHash('sha256')
    .update(`${getSigningSecretKey()}:contract-verify-enc-v1`)
    .digest();
}

function encryptVerifyToken(token: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveTokenEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptVerifyToken(payload: string | null | undefined): string | null {
  if (!payload) return null;
  const parts = String(payload).split(':');
  if (parts.length !== 3) return null;
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      deriveTokenEncryptionKey(),
      Buffer.from(parts[0], 'hex')
    );
    decipher.setAuthTag(Buffer.from(parts[1], 'hex'));
    return Buffer.concat([
      decipher.update(Buffer.from(parts[2], 'hex')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

function canonicalizeForHash(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeForHash);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = canonicalizeForHash(v);
      }
    }
    return out;
  }
  return value;
}

export function computeAgreementContentSha256(payload: {
  title: string;
  preamble: string;
  sections: ContractTemplateSection[];
  populatedFields: Record<string, string>;
}): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalizeForHash(payload)))
    .digest('hex');
}

export function formatMalawiLocalTime(date: Date): string {
  try {
    const fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Blantyre',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    return `${fmt.format(date)} CAT (Africa/Blantyre)`;
  } catch {
    return `${date.toISOString()} (Africa/Blantyre)`;
  }
}

function normalizePhoneForHash(phone: string): string {
  return phone.replace(/[^\d+]/g, '').trim();
}

function hashPhone(phone: string): string {
  return crypto
    .createHmac('sha256', getSigningSecretKey())
    .update(`phone-v1:${normalizePhoneForHash(phone)}`)
    .digest('hex');
}

function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^\d+]/g, '');
  if (digits.length <= 4) return '****';
  return `${digits.slice(0, 3)}***${digits.slice(-3)}`;
}

function hashOtp(code: string, salt: string): string {
  return crypto.scryptSync(code, salt, 64).toString('hex');
}

function verifyOtpHash(code: string, salt: string, storedHex: string): boolean {
  const actual = Buffer.from(hashOtp(code, salt), 'hex');
  const expected = Buffer.from(storedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function parseUserAgent(ua: string | null | undefined): { browser: string; os: string } {
  const s = String(ua || '');
  let browser = 'Unknown';
  if (/Edg\//i.test(s)) browser = 'Microsoft Edge';
  else if (/Chrome\//i.test(s)) browser = 'Google Chrome';
  else if (/Firefox\//i.test(s)) browser = 'Mozilla Firefox';
  else if (/Safari\//i.test(s)) browser = 'Safari';

  let os = 'Unknown';
  if (/Windows NT/i.test(s)) os = 'Windows';
  else if (/Android/i.test(s)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(s)) os = 'iOS';
  else if (/Mac OS X/i.test(s)) os = 'macOS';
  else if (/Linux/i.test(s)) os = 'Linux';
  return { browser, os };
}

function validateSignaturePngDataUrl(dataUrl: string): string {
  const trimmed = String(dataUrl || '').trim();
  const prefix = 'data:image/png;base64,';
  if (!trimmed.startsWith(prefix)) {
    throw new AccountingError(
      400,
      'Signature must be a valid PNG image data URL',
      'INVALID_SIGNATURE_FORMAT'
    );
  }
  const b64 = trimmed.slice(prefix.length);
  if (!b64 || !/^[A-Za-z0-9+/=]+$/.test(b64)) {
    throw new AccountingError(400, 'Malformed signature image encoding', 'INVALID_SIGNATURE_FORMAT');
  }
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 100 || buf.length > MAX_SIGNATURE_BYTES) {
    throw new AccountingError(
      400,
      'Signature image is empty or exceeds the maximum allowed size',
      'INVALID_SIGNATURE_SIZE'
    );
  }
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new AccountingError(400, 'Signature payload is not a valid PNG file', 'INVALID_SIGNATURE_FORMAT');
  }
  return trimmed;
}

function isPlaceholderUrl(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  if (/^MY_[A-Z0-9_]+$/i.test(s)) return true;
  return false;
}

function isLocalhostBaseUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function normalizeHttpBaseUrl(raw: string | null | undefined): string {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed || isPlaceholderUrl(trimmed)) return '';
  if (!/^https?:\/\//i.test(trimmed)) return '';
  return trimmed;
}

export function sanitizePublicBaseUrl(baseUrl?: string | null): string {
  const envUrl =
    normalizeHttpBaseUrl(process.env.PUBLIC_APP_URL) ||
    normalizeHttpBaseUrl(process.env.APP_URL);
  const callerUrl = normalizeHttpBaseUrl(baseUrl);

  // Prefer a configured non-localhost production/public URL over request-derived hosts.
  if (envUrl && !isLocalhostBaseUrl(envUrl)) return envUrl;
  if (callerUrl && !isLocalhostBaseUrl(callerUrl)) return callerUrl;
  // Do not hardcode localhost in generated verification URLs.
  return '';
}

interface DynamicCompanyProfile {
  supplierName: string;
  supplierTradingName: string;
  supplierPhysicalAddress: string | null;
  supplierPostalAddress: string | null;
  supplierCity: string | null;
  supplierDistrict: string | null;
  supplierCountry: string | null;
  supplierAddressLines: string[];
  supplierAddress: string;
  supplierPhone: string | null;
  supplierEmail: string | null;
  supplierWebsite: string | null;
  supplierContactLines: string[];
  supplierContact: string;
  supplierSlogan: string | null;
  supplierLogoDataUrl: string | null;
  pdfFontFamily: string | null;
  pdfBodyFontSize: number | null;
}

interface DynamicCustomerProfile {
  customerName: string;
  branchName: string | null;
  customerPhysicalAddress: string | null;
  customerPostalAddress: string | null;
  customerDistrict: string | null;
  customerZone: string | null;
  customerRegion: string | null;
  customerAddressLines: string[];
  customerAddress: string;
  customerPhone: string | null;
  customerEmail: string | null;
  customerContactLines: string[];
  customerContact: string;
}

async function loadCompanyProfileForContract(
  tx: Transaction,
  companyId: number
): Promise<DynamicCompanyProfile> {
  const compRes = await tx.query<any>(
    `SELECT name, legal_name, address, city_state_zip, postal_address, phone, email, website,
            COALESCE(tagline, '') AS tagline
       FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const company = compRes.rows[0] || {};

  let orgJson: Record<string, any> = {};
  let invoiceTemplateJson: Record<string, any> = {};
  let logoBase64Raw = '';
  try {
    const settingsRes = await tx.query<{ setting_key: string; setting_value: string }>(
      `SELECT setting_key, setting_value FROM company_settings
        WHERE company_id = $1
          AND setting_key IN ('branding.logo_base64', 'master_settings.organization', 'invoice_templates', 'master_settings.invoice_templates')`,
      [companyId]
    );
    for (const row of settingsRes.rows) {
      if (row.setting_key === 'branding.logo_base64') {
        logoBase64Raw = row.setting_value || '';
      } else if (row.setting_key === 'master_settings.organization' && row.setting_value) {
        try {
          const parsed = JSON.parse(row.setting_value);
          if (parsed && typeof parsed === 'object') orgJson = parsed;
        } catch {
          // ignore malformed JSON
        }
      } else if (
        (row.setting_key === 'invoice_templates' || row.setting_key === 'master_settings.invoice_templates') &&
        row.setting_value
      ) {
        try {
          const parsed = JSON.parse(row.setting_value);
          if (parsed && typeof parsed === 'object') invoiceTemplateJson = { ...invoiceTemplateJson, ...parsed };
        } catch {
          // ignore malformed JSON
        }
      }
    }
  } catch {
    // Graceful fallback if company_settings row is absent
  }

  const tradingName = cleanAddressField(company.name) || cleanAddressField(orgJson.name) || '';
  const legalName =
    cleanAddressField(company.legal_name) ||
    cleanAddressField(orgJson.legalName) ||
    tradingName ||
    '';

  const physicalAddress = cleanAddressField(company.address) || cleanAddressField(orgJson.address);
  const postalAddress =
    cleanAddressField(company.postal_address) || cleanAddressField(orgJson.postalAddress);
  const city =
    cleanAddressField(company.city_state_zip) ||
    cleanAddressField(orgJson.cityStateZip) ||
    cleanAddressField(orgJson.city);
  const district = cleanAddressField(orgJson.district);
  const country = cleanAddressField(orgJson.country);

  const addressLines = formatStructuredAddressLines({
    physicalAddress,
    postalAddress,
    cityStateZip: city,
    district,
    country,
  });

  const phone = cleanAddressField(company.phone) || cleanAddressField(orgJson.phone);
  const email = cleanAddressField(company.email) || cleanAddressField(orgJson.email);
  const website = cleanAddressField(company.website) || cleanAddressField(orgJson.website);

  const contactLines = formatContactLines({ phone, email, website });
  const slogan =
    cleanAddressField(company.tagline) ||
    cleanAddressField(orgJson.tagline) ||
    cleanAddressField(orgJson.slogan);
  const pdfFontFamily = String(
    invoiceTemplateJson.fontFamily || orgJson?.invoiceTemplates?.fontFamily || ''
  ).trim() || null;
  const rawBodyFontSize = Number(
    invoiceTemplateJson.bodyFontSize ?? orgJson?.invoiceTemplates?.bodyFontSize
  );
  const pdfBodyFontSize =
    Number.isFinite(rawBodyFontSize) && rawBodyFontSize >= 9 && rawBodyFontSize <= 16
      ? rawBodyFontSize
      : null;

  return {
    supplierName: legalName,
    supplierTradingName: tradingName,
    supplierPhysicalAddress: physicalAddress,
    supplierPostalAddress: postalAddress,
    supplierCity: city,
    supplierDistrict: district,
    supplierCountry: country,
    supplierAddressLines: addressLines,
    supplierAddress: addressLines.join(', '),
    supplierPhone: phone,
    supplierEmail: email,
    supplierWebsite: website,
    supplierContactLines: contactLines,
    supplierContact: contactLines.join(' | '),
    supplierSlogan: slogan,
    supplierLogoDataUrl: resolveSafePdfLogoDataUrl(logoBase64Raw),
    pdfFontFamily,
    pdfBodyFontSize,
  };
}

async function loadCustomerProfileForContract(
  tx: Transaction,
  companyId: number,
  customerId: number,
  branchId?: number | null
): Promise<DynamicCustomerProfile> {
  const custRes = await tx.query<any>(
    `SELECT c.name, c.company_name, c.customer_type, c.phone, c.email,
            c.billing_address, c.shipping_address,
            sd.name AS district_name, sd.region AS district_region,
            sz.name AS zone_name
       FROM customers c
       LEFT JOIN school_districts sd ON sd.company_id = c.company_id AND sd.id = c.district_id
       LEFT JOIN school_zones sz ON sz.company_id = c.company_id AND sz.id = c.zone_id
      WHERE c.company_id = $1 AND c.id = $2
      LIMIT 1`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }
  const c = custRes.rows[0];

  let branchName: string | null = null;
  let branchAddress: string | null = null;
  let branchPhone: string | null = null;
  if (branchId) {
    const bRes = await tx.query<{ branch_name: string; address: string | null; phone: string | null }>(
      `SELECT branch_name, address, phone FROM customer_branches
        WHERE company_id = $1 AND customer_id = $2 AND id = $3 LIMIT 1`,
      [companyId, customerId, branchId]
    );
    if (bRes.rows.length > 0) {
      branchName = cleanAddressField(bRes.rows[0].branch_name);
      branchAddress = cleanAddressField(bRes.rows[0].address);
      branchPhone = cleanAddressField(bRes.rows[0].phone);
    }
  }

  const customerName =
    cleanAddressField(c.company_name) || cleanAddressField(c.name) || 'Customer';

  // Never fall back to supplier/company profile for customer addresses.
  const billingAddress = cleanAddressField(c.billing_address);
  const shippingAddress = cleanAddressField(c.shipping_address);
  const physicalAddress = branchAddress || billingAddress || shippingAddress;
  const postalAddress =
    shippingAddress &&
    physicalAddress &&
    shippingAddress.toLowerCase() !== physicalAddress.toLowerCase()
      ? shippingAddress
      : null;

  const district = cleanAddressField(c.district_name);
  const zone = cleanAddressField(c.zone_name);
  const region = cleanAddressField(c.district_region);

  const addressLines = formatStructuredAddressLines({
    physicalAddress,
    postalAddress,
    district,
    zone,
    region,
  });

  const phone = branchPhone || cleanAddressField(c.phone);
  const email = cleanAddressField(c.email);
  const contactLines = formatContactLines({ phone, email });

  return {
    customerName,
    branchName,
    customerPhysicalAddress: physicalAddress,
    customerPostalAddress: postalAddress,
    customerDistrict: district,
    customerZone: zone,
    customerRegion: region,
    customerAddressLines: addressLines,
    customerAddress: addressLines.join(', '),
    customerPhone: phone,
    customerEmail: email,
    customerContactLines: contactLines,
    customerContact: contactLines.join(' | '),
  };
}

function enrichPopulatedFieldsWithSnapshot(
  baseFields: Record<string, string>,
  supplier: DynamicCompanyProfile,
  customer: DynamicCustomerProfile
): Record<string, string> {
  return {
    ...baseFields,
    supplier_name: supplier.supplierName,
    supplier_trading_name: supplier.supplierTradingName,
    supplier_physical_address: supplier.supplierPhysicalAddress || '',
    supplier_postal_address: supplier.supplierPostalAddress || '',
    supplier_city: supplier.supplierCity || '',
    supplier_district: supplier.supplierDistrict || '',
    supplier_country: supplier.supplierCountry || '',
    supplier_phone: supplier.supplierPhone || '',
    supplier_email: supplier.supplierEmail || '',
    supplier_website: supplier.supplierWebsite || '',
    supplier_slogan: supplier.supplierSlogan || '',
    supplier_address: formatStructuredAddress({
      physicalAddress: supplier.supplierPhysicalAddress,
      postalAddress: supplier.supplierPostalAddress,
      cityStateZip: supplier.supplierCity,
      district: supplier.supplierDistrict,
      country: supplier.supplierCountry,
    }, '\n'),
    supplier_contact: formatContactInline({
      phone: supplier.supplierPhone,
      email: supplier.supplierEmail,
      website: supplier.supplierWebsite,
    }),
    school_name: customer.customerName,
    school_branch_name: customer.branchName || '',
    school_physical_address: customer.customerPhysicalAddress || '',
    school_postal_address: customer.customerPostalAddress || '',
    school_district: customer.customerDistrict || '',
    school_zone: customer.customerZone || '',
    school_region: customer.customerRegion || '',
    school_phone: customer.customerPhone || '',
    school_email: customer.customerEmail || '',
    school_address: formatStructuredAddress({
      physicalAddress: customer.customerPhysicalAddress,
      postalAddress: customer.customerPostalAddress,
      district: customer.customerDistrict,
      zone: customer.customerZone,
      region: customer.customerRegion,
    }, '\n'),
    school_contact: formatContactInline({
      phone: customer.customerPhone,
      email: customer.customerEmail,
    }),
  };
}

export function buildPublicContractSigningUrl(token: string, baseUrl?: string | null): string {
  const base = sanitizePublicBaseUrl(baseUrl);
  return base ? `${base}/sign/contract/${encodeURIComponent(token)}` : `/sign/contract/${encodeURIComponent(token)}`;
}

export function buildPublicContractVerifyUrl(
  contractReference: string,
  verifyToken: string,
  baseUrl?: string | null
): string {
  const base = sanitizePublicBaseUrl(baseUrl);
  const query = `ref=${encodeURIComponent(contractReference)}&tok=${encodeURIComponent(verifyToken)}`;
  return base ? `${base}/verify/contract?${query}` : `/verify/contract?${query}`;
}

export async function appendAgreementAudit(
  tx: Transaction,
  params: {
    companyId: number;
    agreementId: number;
    versionId?: number | null;
    eventType: string;
    actorType: 'staff' | 'customer' | 'witness' | 'system' | 'public';
    actorUserId?: number | null;
    sessionId?: string | null;
    documentSha256?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO customer_agreement_audit_events (
       company_id, agreement_id, version_id, event_type, actor_type, actor_user_id,
       session_id, document_sha256, ip_address, user_agent, metadata_json
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
    [
      params.companyId,
      params.agreementId,
      params.versionId ?? null,
      params.eventType,
      params.actorType,
      params.actorUserId ?? null,
      params.sessionId ?? null,
      params.documentSha256 ?? null,
      params.ipAddress ? String(params.ipAddress).slice(0, 64) : null,
      params.userAgent ? String(params.userAgent).slice(0, 500) : null,
      JSON.stringify(params.metadata || {}),
    ]
  );
}

async function emitContractNotification(
  tx: Transaction,
  params: {
    companyId: number;
    agreementId: number;
    customerId: number;
    eventType: string;
    title: string;
    message: string;
    priority?: 'low' | 'normal' | 'high' | 'urgent';
    idempotencyKey: string;
    recipientRole?: string;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  await tx.query('SAVEPOINT sp_contract_notif');
  try {
    await tx.query(
      `INSERT INTO notifications (
         company_id, event_type, category, priority, channel,
         title, message, recipient_type, recipient_role,
         entity_type, entity_id, customer_id, status, idempotency_key, metadata_json, processed_at
       ) VALUES (
         $1, $2, 'contract', $3, 'internal',
         $4, $5, 'internal_role', $6,
         'customer_agreement', $7, $8, 'sent', $9, $10::jsonb, NOW()
       )
       ON CONFLICT (company_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
      [
        params.companyId,
        params.eventType,
        params.priority || 'normal',
        params.title,
        params.message,
        params.recipientRole || 'Administrator',
        params.agreementId,
        params.customerId,
        params.idempotencyKey,
        JSON.stringify(params.metadata || {}),
      ]
    );
    await tx.query('RELEASE SAVEPOINT sp_contract_notif');
  } catch {
    await tx.query('ROLLBACK TO SAVEPOINT sp_contract_notif');
    await tx.query('RELEASE SAVEPOINT sp_contract_notif');
  }
}

export async function ensureDefaultPaymentAgreementTemplateAndPolicies(
  tx: Transaction,
  companyId: number,
  actorUserId?: number | null
): Promise<{ templateId: number; templateVersionId: number }> {
  const existing = await tx.query<{ id: number }>(
    `SELECT id FROM customer_agreement_templates WHERE company_id = $1 AND code = $2 LIMIT 1`,
    [companyId, PAYMENT_AGREEMENT_TEMPLATE_CODE]
  );

  let templateId: number;
  if (existing.rows.length > 0) {
    templateId = Number(existing.rows[0].id);
  } else {
    const ins = await tx.query<{ id: number }>(
      `INSERT INTO customer_agreement_templates (
         company_id, code, name, contract_type, description, is_active, created_by
       ) VALUES ($1, $2, $3, 'payment_agreement', $4, TRUE, $5)
       RETURNING id`,
      [
        companyId,
        PAYMENT_AGREEMENT_TEMPLATE_CODE,
        'Prime Printing Payment Agreement Contract (SIG / Pay Forward)',
        'Four-page Pay Forward Scheme payment agreement reproduced from Payment_Agreement_Form.pdf. Includes Section 4.4 configurable late fee (flagged for legal review).',
        actorUserId ?? null,
      ]
    );
    templateId = Number(ins.rows[0].id);
  }

  const defaultInterestPct = await getCompanySigInterestRatePct(tx, companyId);

  // Ensure Version 2.0 (configurable simple annual interest, default 20% p.a.)
  // exists as published, default, and authorised without pending legal review.
  let v2Res = await tx.query<{ id: number }>(
    `SELECT id FROM customer_agreement_template_versions
      WHERE company_id = $1 AND template_id = $2 AND version_number = 2 LIMIT 1`,
    [companyId, templateId]
  );
  if (v2Res.rows.length === 0) {
    v2Res = await tx.query<{ id: number }>(
      `INSERT INTO customer_agreement_template_versions (
         company_id, template_id, version_number, version_label,
         title, subtitle, header_tagline, supplier_default_address,
         supplier_default_contact, footer_contact_line, sections_json,
         late_payment_fee_pct, late_payment_legal_review_flag, late_payment_legal_review_note,
         interest_rate_annual_pct, interest_method, legal_approval_status, is_default_template,
         delivery_working_days, payment_due_days, defect_replacement_days, termination_notice_days,
         require_supplier_countersign, require_witness, gps_policy, is_published, created_by
       ) VALUES (
         $1, $2, 2, 'v2.0',
         $3, $4, $5, $6,
         $7, $8, $9::jsonb,
         0.00, FALSE, NULL,
         $10, 'simple_annual_365', 'lawyer_approved', TRUE,
         14, 14, 7, 30,
         TRUE, FALSE, 'optional', TRUE, $11
       )
       ON CONFLICT (company_id, template_id, version_number) DO NOTHING
       RETURNING id`,
      [
        companyId,
        templateId,
        PAYMENT_AGREEMENT_DEFAULT_TITLE,
        PAYMENT_AGREEMENT_DEFAULT_SUBTITLE,
        PAYMENT_AGREEMENT_HEADER_TAGLINE,
        PAYMENT_AGREEMENT_DEFAULT_SUPPLIER_ADDRESS,
        PAYMENT_AGREEMENT_DEFAULT_SUPPLIER_CONTACT,
        PAYMENT_AGREEMENT_FOOTER_CONTACT,
        JSON.stringify(PAYMENT_AGREEMENT_V2_SECTIONS),
        defaultInterestPct,
        actorUserId ?? null,
      ]
    );
    if (v2Res.rows.length === 0) {
      v2Res = await tx.query<{ id: number }>(
        `SELECT id FROM customer_agreement_template_versions
          WHERE company_id = $1 AND template_id = $2 AND version_number = 2 LIMIT 1`,
        [companyId, templateId]
      );
    }
  } else {
    // Ensure existing v2.0 template rows are synced to authorised state & latest wording
    await tx.query(
      `UPDATE customer_agreement_template_versions
          SET sections_json = $3::jsonb,
              late_payment_fee_pct = 0.00,
              late_payment_legal_review_flag = FALSE,
              late_payment_legal_review_note = NULL,
              interest_rate_annual_pct = CASE
                WHEN interest_rate_annual_pct IS NULL OR interest_rate_annual_pct = 10.00 THEN $4
                ELSE interest_rate_annual_pct
              END,
              interest_method = 'simple_annual_365',
              legal_approval_status = 'lawyer_approved',
              is_default_template = TRUE,
              is_published = TRUE
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(v2Res.rows[0].id), JSON.stringify(PAYMENT_AGREEMENT_V2_SECTIONS), defaultInterestPct]
    );
  }
  const templateVersionId = Number(v2Res.rows[0].id);

  // Remove legacy v1.0 if present (re-pointing any agreements to v2.0 first)
  await tx.query(
    `UPDATE customer_agreements a
        SET template_version_id = $3
       FROM customer_agreement_template_versions v1
      WHERE a.company_id = $1
        AND v1.company_id = a.company_id
        AND v1.id = a.template_version_id
        AND v1.template_id = $2
        AND v1.version_number = 1`,
    [companyId, templateId, templateVersionId]
  );
  await tx.query(
    `DELETE FROM customer_agreement_template_versions
      WHERE company_id = $1 AND template_id = $2 AND version_number = 1`,
    [companyId, templateId]
  );

  // Seed default enforcement policies ONLY if company has none yet
  const polCount = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM customer_agreement_policies WHERE company_id = $1`,
    [companyId]
  );
  if (Number(polCount.rows[0]?.cnt || 0) === 0) {
    const defaults: Array<{
      name: string;
      customerType: string | null;
      arrangement: SupplyArrangement;
      requires: boolean;
      blockQuotes: boolean;
      blockOrders: boolean;
      blockInvoices: boolean;
      blockCash: boolean;
    }> = [
      {
        name: 'Schools — Pay Forward Scheme (SIG)',
        customerType: 'school',
        arrangement: 'pay_forward_sig',
        requires: false,
        blockQuotes: false,
        blockOrders: false,
        blockInvoices: false,
        blockCash: false,
      },
      {
        name: 'Schools — Deferred Credit Supply',
        customerType: 'school',
        arrangement: 'deferred_credit',
        requires: true,
        blockQuotes: false,
        blockOrders: true,
        blockInvoices: true,
        blockCash: false,
      },
      {
        name: 'Government & Nonprofit — Deferred Credit',
        customerType: 'government',
        arrangement: 'deferred_credit',
        requires: true,
        blockQuotes: false,
        blockOrders: true,
        blockInvoices: true,
        blockCash: false,
      },
      {
        name: 'Ordinary Cash Customers (No Agreement Required)',
        customerType: null,
        arrangement: 'cash',
        requires: false,
        blockQuotes: false,
        blockOrders: false,
        blockInvoices: false,
        blockCash: false,
      },
    ];
    for (const p of defaults) {
      await tx.query(
        `INSERT INTO customer_agreement_policies (
           company_id, policy_name, customer_type, supply_arrangement,
           default_template_id, requires_executed_contract,
           require_supplier_countersign, require_witness, require_otp_verification,
           gps_policy, signing_link_expiry_hours, public_disclose_customer_name,
           block_quotes, block_sales_orders, block_credit_invoices, block_cash_sales,
           is_active, created_by
         ) VALUES (
           $1, $2, $3, $4,
           $5, $6,
           TRUE, FALSE, TRUE,
           'optional', 168, TRUE,
           $7, $8, $9, $10,
           TRUE, $11
         )`,
        [
          companyId,
          p.name,
          p.customerType,
          p.arrangement,
          templateId,
          p.requires,
          p.blockQuotes,
          p.blockOrders,
          p.blockInvoices,
          p.blockCash,
          actorUserId ?? null,
        ]
      );
    }
  }

  return { templateId, templateVersionId };
}

export async function listTemplates(tx: Transaction, companyId: number) {
  await ensureDefaultPaymentAgreementTemplateAndPolicies(tx, companyId);
  const res = await tx.query<any>(
    `SELECT t.id, t.code, t.name, t.contract_type, t.description, t.is_active, t.created_at, t.updated_at,
            COALESCE(
              (SELECT json_agg(json_build_object(
                'id', v.id,
                'versionNumber', v.version_number,
                'versionLabel', v.version_label,
                'title', v.title,
                'subtitle', v.subtitle,
                'latePaymentFeePct', v.late_payment_fee_pct::float8,
                'latePaymentLegalReviewFlag', v.late_payment_legal_review_flag,
                'latePaymentLegalReviewNote', v.late_payment_legal_review_note,
                'interestRateAnnualPct', CASE WHEN v.interest_rate_annual_pct IS NULL THEN NULL ELSE v.interest_rate_annual_pct::float8 END,
                'interestMethod', v.interest_method,
                'legalApprovalStatus', v.legal_approval_status,
                'legalApprovedByName', v.legal_approved_by_name,
                'legalApprovedAt', v.legal_approved_at,
                'legalApprovalRef', v.legal_approval_ref,
                'isDefaultTemplate', v.is_default_template,
                'deliveryWorkingDays', v.delivery_working_days,
                'paymentDueDays', v.payment_due_days,
                'defectReplacementDays', v.defect_replacement_days,
                'terminationNoticeDays', v.termination_notice_days,
                'requireSupplierCountersign', v.require_supplier_countersign,
                'requireWitness', v.require_witness,
                'gpsPolicy', v.gps_policy,
                'isPublished', v.is_published,
                'createdAt', v.created_at
              ) ORDER BY v.version_number DESC)
               FROM customer_agreement_template_versions v
               WHERE v.company_id = t.company_id AND v.template_id = t.id),
              '[]'::json
            ) AS versions
       FROM customer_agreement_templates t
      WHERE t.company_id = $1
      ORDER BY t.id ASC`,
    [companyId]
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    code: r.code,
    name: r.name,
    contractType: r.contract_type,
    description: r.description,
    isActive: Boolean(r.is_active),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    versions: r.versions || [],
  }));
}

export async function createTemplate(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    code: string;
    name: string;
    contractType?: string;
    description?: string | null;
    title: string;
    subtitle?: string | null;
    sections?: ContractTemplateSection[];
    latePaymentFeePct?: number;
    latePaymentLegalReviewFlag?: boolean;
    latePaymentLegalReviewNote?: string | null;
    deliveryWorkingDays?: number;
    paymentDueDays?: number;
    defectReplacementDays?: number;
    terminationNoticeDays?: number;
    requireSupplierCountersign?: boolean;
    requireWitness?: boolean;
    gpsPolicy?: GpsPolicy;
  }
) {
  const code = String(input.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
  const name = String(input.name || '').trim();
  const title = String(input.title || '').trim();
  if (!code || !name || !title) {
    throw new AccountingError(400, 'Template code, name, and title are required', 'INVALID_TEMPLATE');
  }
  const sections = Array.isArray(input.sections) && input.sections.length > 0
    ? input.sections
    : PAYMENT_AGREEMENT_V2_SECTIONS;
  const defaultInterestPct = await getCompanySigInterestRatePct(tx, companyId);

  const tRes = await tx.query<{ id: number }>(
    `INSERT INTO customer_agreement_templates (
       company_id, code, name, contract_type, description, is_active, created_by
     ) VALUES ($1, $2, $3, $4, $5, TRUE, $6)
     RETURNING id`,
    [companyId, code, name, input.contractType || 'payment_agreement', input.description || null, actor.userId]
  );
  const templateId = Number(tRes.rows[0].id);

  const vRes = await tx.query<{ id: number }>(
    `INSERT INTO customer_agreement_template_versions (
       company_id, template_id, version_number, version_label,
       title, subtitle, header_tagline, supplier_default_address,
       supplier_default_contact, footer_contact_line, sections_json,
       late_payment_fee_pct, late_payment_legal_review_flag, late_payment_legal_review_note,
       interest_rate_annual_pct, interest_method, legal_approval_status, is_default_template,
       delivery_working_days, payment_due_days, defect_replacement_days, termination_notice_days,
       require_supplier_countersign, require_witness, gps_policy, is_published, created_by
     ) VALUES (
       $1, $2, 2, 'v2.0',
       $3, $4, $5, $6,
       $7, $8, $9::jsonb,
       $10, $11, $12,
       $13, 'simple_annual_365', 'lawyer_approved', TRUE,
       $14, $15, $16, $17,
       $18, $19, $20, TRUE, $21
     ) RETURNING id`,
    [
      companyId,
      templateId,
      title,
      input.subtitle ?? PAYMENT_AGREEMENT_DEFAULT_SUBTITLE,
      PAYMENT_AGREEMENT_HEADER_TAGLINE,
      PAYMENT_AGREEMENT_DEFAULT_SUPPLIER_ADDRESS,
      PAYMENT_AGREEMENT_DEFAULT_SUPPLIER_CONTACT,
      PAYMENT_AGREEMENT_FOOTER_CONTACT,
      JSON.stringify(sections),
      input.latePaymentFeePct ?? 0,
      input.latePaymentLegalReviewFlag ?? false,
      input.latePaymentLegalReviewNote ?? null,
      defaultInterestPct,
      input.deliveryWorkingDays ?? 14,
      input.paymentDueDays ?? 14,
      input.defectReplacementDays ?? 7,
      input.terminationNoticeDays ?? 30,
      input.requireSupplierCountersign ?? true,
      input.requireWitness ?? false,
      input.gpsPolicy ?? 'optional',
      actor.userId,
    ]
  );

  return { templateId, versionId: Number(vRes.rows[0].id) };
}

export async function createTemplateVersion(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  templateId: number,
  input: {
    versionLabel?: string;
    title?: string;
    subtitle?: string | null;
    sections?: ContractTemplateSection[];
    latePaymentFeePct?: number;
    latePaymentLegalReviewFlag?: boolean;
    latePaymentLegalReviewNote?: string | null;
    deliveryWorkingDays?: number;
    paymentDueDays?: number;
    defectReplacementDays?: number;
    terminationNoticeDays?: number;
    requireSupplierCountersign?: boolean;
    requireWitness?: boolean;
    gpsPolicy?: GpsPolicy;
  }
) {
  const prevRes = await tx.query<any>(
    `SELECT * FROM customer_agreement_template_versions
      WHERE company_id = $1 AND template_id = $2
      ORDER BY version_number DESC LIMIT 1`,
    [companyId, templateId]
  );
  if (prevRes.rows.length === 0) {
    throw new AccountingError(404, 'Contract template not found', 'TEMPLATE_NOT_FOUND');
  }
  const prev = prevRes.rows[0];
  const nextVer = Number(prev.version_number) + 1;
  const label = String(input.versionLabel || `v${nextVer}.0`).trim();

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO customer_agreement_template_versions (
       company_id, template_id, version_number, version_label,
       title, subtitle, header_tagline, supplier_default_address,
       supplier_default_contact, footer_contact_line, sections_json,
       late_payment_fee_pct, late_payment_legal_review_flag, late_payment_legal_review_note,
       delivery_working_days, payment_due_days, defect_replacement_days, termination_notice_days,
       require_supplier_countersign, require_witness, gps_policy, is_published, created_by
     ) VALUES (
       $1, $2, $3, $4,
       $5, $6, $7, $8,
       $9, $10, $11::jsonb,
       $12, $13, $14,
       $15, $16, $17, $18,
       $19, $20, $21, TRUE, $22
     ) RETURNING id`,
    [
      companyId,
      templateId,
      nextVer,
      label,
      input.title || prev.title,
      input.subtitle !== undefined ? input.subtitle : prev.subtitle,
      prev.header_tagline,
      prev.supplier_default_address,
      prev.supplier_default_contact,
      prev.footer_contact_line,
      JSON.stringify(input.sections || prev.sections_json),
      input.latePaymentFeePct ?? Number(prev.late_payment_fee_pct),
      input.latePaymentLegalReviewFlag ?? Boolean(prev.late_payment_legal_review_flag),
      input.latePaymentLegalReviewNote !== undefined
        ? input.latePaymentLegalReviewNote
        : prev.late_payment_legal_review_note,
      input.deliveryWorkingDays ?? Number(prev.delivery_working_days),
      input.paymentDueDays ?? Number(prev.payment_due_days),
      input.defectReplacementDays ?? Number(prev.defect_replacement_days),
      input.terminationNoticeDays ?? Number(prev.termination_notice_days),
      input.requireSupplierCountersign ?? Boolean(prev.require_supplier_countersign),
      input.requireWitness ?? Boolean(prev.require_witness),
      input.gpsPolicy ?? prev.gps_policy,
      actor.userId,
    ]
  );

  return { id: Number(ins.rows[0].id), versionNumber: nextVer, versionLabel: label };
}

export async function listPolicies(tx: Transaction, companyId: number) {
  await ensureDefaultPaymentAgreementTemplateAndPolicies(tx, companyId);
  const res = await tx.query<any>(
    `SELECT p.*, t.name AS default_template_name, cs.name AS segment_name
       FROM customer_agreement_policies p
       LEFT JOIN customer_agreement_templates t ON t.company_id = p.company_id AND t.id = p.default_template_id
       LEFT JOIN customer_segments cs ON cs.company_id = p.company_id AND cs.id = p.customer_segment_id
      WHERE p.company_id = $1
      ORDER BY p.id ASC`,
    [companyId]
  );
  return res.rows.map(mapPolicyRow);
}

function mapPolicyRow(r: any) {
  return {
    id: Number(r.id),
    policyName: r.policy_name,
    customerType: r.customer_type || null,
    customerSegmentId: r.customer_segment_id ? Number(r.customer_segment_id) : null,
    customerSegmentName: r.segment_name || null,
    supplyArrangement: r.supply_arrangement as SupplyArrangement,
    defaultTemplateId: r.default_template_id ? Number(r.default_template_id) : null,
    defaultTemplateName: r.default_template_name || null,
    requiresExecutedContract: Boolean(r.requires_executed_contract),
    requireSupplierCountersign: Boolean(r.require_supplier_countersign),
    requireWitness: Boolean(r.require_witness),
    requireOtpVerification: Boolean(r.require_otp_verification),
    requireAdminVerifyAboveAmount:
      r.require_admin_verify_above_amount != null ? Number(r.require_admin_verify_above_amount) : null,
    gpsPolicy: r.gps_policy as GpsPolicy,
    signingLinkExpiryHours: Number(r.signing_link_expiry_hours),
    publicDiscloseCustomerName: Boolean(r.public_disclose_customer_name),
    blockQuotes: Boolean(r.block_quotes),
    blockSalesOrders: Boolean(r.block_sales_orders),
    blockCreditInvoices: Boolean(r.block_credit_invoices),
    blockCashSales: Boolean(r.block_cash_sales),
    isActive: Boolean(r.is_active),
    updatedAt: r.updated_at,
  };
}

export async function upsertPolicy(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    id?: number | null;
    policyName: string;
    customerType?: string | null;
    customerSegmentId?: number | null;
    supplyArrangement: SupplyArrangement;
    defaultTemplateId?: number | null;
    requiresExecutedContract: boolean;
    requireSupplierCountersign?: boolean;
    requireWitness?: boolean;
    requireOtpVerification?: boolean;
    requireAdminVerifyAboveAmount?: number | null;
    gpsPolicy?: GpsPolicy;
    signingLinkExpiryHours?: number;
    publicDiscloseCustomerName?: boolean;
    blockQuotes?: boolean;
    blockSalesOrders?: boolean;
    blockCreditInvoices?: boolean;
    blockCashSales?: boolean;
    isActive?: boolean;
  }
) {
  const name = String(input.policyName || '').trim();
  if (!name) throw new AccountingError(400, 'Policy name is required', 'INVALID_POLICY');
  const expiryHours = Math.min(2160, Math.max(1, Number(input.signingLinkExpiryHours ?? 168)));

  if (input.id) {
    const upd = await tx.query<any>(
      `UPDATE customer_agreement_policies
          SET policy_name = $3,
              customer_type = $4,
              customer_segment_id = $5,
              supply_arrangement = $6,
              default_template_id = $7,
              requires_executed_contract = $8,
              require_supplier_countersign = $9,
              require_witness = $10,
              require_otp_verification = $11,
              require_admin_verify_above_amount = $12,
              gps_policy = $13,
              signing_link_expiry_hours = $14,
              public_disclose_customer_name = $15,
              block_quotes = $16,
              block_sales_orders = $17,
              block_credit_invoices = $18,
              block_cash_sales = $19,
              is_active = $20
        WHERE company_id = $1 AND id = $2
        RETURNING *`,
      [
        companyId,
        input.id,
        name,
        input.customerType || null,
        input.customerSegmentId ?? null,
        input.supplyArrangement,
        input.defaultTemplateId ?? null,
        Boolean(input.requiresExecutedContract),
        input.requireSupplierCountersign ?? true,
        input.requireWitness ?? false,
        input.requireOtpVerification ?? true,
        input.requireAdminVerifyAboveAmount ?? null,
        input.gpsPolicy ?? 'optional',
        expiryHours,
        input.publicDiscloseCustomerName ?? true,
        input.blockQuotes ?? false,
        input.blockSalesOrders ?? true,
        input.blockCreditInvoices ?? true,
        input.blockCashSales ?? false,
        input.isActive ?? true,
      ]
    );
    if (upd.rows.length === 0) throw new AccountingError(404, 'Policy not found', 'POLICY_NOT_FOUND');
    return mapPolicyRow(upd.rows[0]);
  }

  const ins = await tx.query<any>(
    `INSERT INTO customer_agreement_policies (
       company_id, policy_name, customer_type, customer_segment_id,
       supply_arrangement, default_template_id, requires_executed_contract,
       require_supplier_countersign, require_witness, require_otp_verification,
       require_admin_verify_above_amount, gps_policy, signing_link_expiry_hours,
       public_disclose_customer_name, block_quotes, block_sales_orders,
       block_credit_invoices, block_cash_sales, is_active, created_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20
     ) RETURNING *`,
    [
      companyId,
      name,
      input.customerType || null,
      input.customerSegmentId ?? null,
      input.supplyArrangement,
      input.defaultTemplateId ?? null,
      Boolean(input.requiresExecutedContract),
      input.requireSupplierCountersign ?? true,
      input.requireWitness ?? false,
      input.requireOtpVerification ?? true,
      input.requireAdminVerifyAboveAmount ?? null,
      input.gpsPolicy ?? 'optional',
      expiryHours,
      input.publicDiscloseCustomerName ?? true,
      input.blockQuotes ?? false,
      input.blockSalesOrders ?? true,
      input.blockCreditInvoices ?? true,
      input.blockCashSales ?? false,
      input.isActive ?? true,
      actor.userId,
    ]
  );
  return mapPolicyRow(ins.rows[0]);
}

async function nextContractReference(tx: Transaction, companyId: number): Promise<string> {
  const year = new Date().getUTCFullYear();
  const res = await tx.query<{ next: string }>(
    `SELECT (COALESCE(MAX(id), 0) + 1)::text AS next FROM customer_agreements WHERE company_id = $1`,
    [companyId]
  );
  const seq = String(Number(res.rows[0]?.next || 1)).padStart(5, '0');
  return `PP-CON-${year}-${seq}`;
}

async function resolvePolicyForCustomer(
  tx: Transaction,
  companyId: number,
  customer: { customer_type: string; customer_segment_id: number | null },
  supplyArrangement: SupplyArrangement
) {
  await ensureDefaultPaymentAgreementTemplateAndPolicies(tx, companyId);
  const res = await tx.query<any>(
    `SELECT * FROM customer_agreement_policies
      WHERE company_id = $1 AND is_active = TRUE
        AND (supply_arrangement = $2 OR supply_arrangement = 'any')
        AND (customer_segment_id IS NULL OR customer_segment_id = $3)
        AND (customer_type IS NULL OR customer_type = $4)
      ORDER BY
        CASE WHEN customer_segment_id IS NOT NULL THEN 0 ELSE 1 END,
        CASE WHEN customer_type IS NOT NULL THEN 0 ELSE 1 END,
        CASE WHEN supply_arrangement = $2 THEN 0 ELSE 1 END,
        id ASC
      LIMIT 1`,
    [companyId, supplyArrangement, customer.customer_segment_id ?? -1, customer.customer_type]
  );
  return res.rows[0] || null;
}

export async function createAgreementFromCustomer(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    customerId: number;
    branchId?: number | null;
    templateId?: number | null;
    templateVersionId?: number | null;
    supplyArrangement?: SupplyArrangement;
    effectiveDate?: string | null;
    expiryDate?: string | null;
    estimatedValue?: number | null;
    latePaymentFeePct?: number | null;
    requireSupplierCountersign?: boolean;
    requireWitness?: boolean;
    requireOtpVerification?: boolean;
    requireAdminVerification?: boolean;
    gpsPolicy?: GpsPolicy;
    publicDiscloseCustomerName?: boolean;
    amendedFromId?: number | null;
    amendmentReason?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
  }
) {
  const { templateId: defaultTplId, templateVersionId: defaultVerId } =
    await ensureDefaultPaymentAgreementTemplateAndPolicies(tx, companyId, actor.userId);

  const custRes = await tx.query<any>(
    `SELECT id, name, company_name, customer_type, customer_segment_id,
            phone, email, billing_address, shipping_address, account_role
       FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, input.customerId]
  );
  if (custRes.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }
  const customer = custRes.rows[0];

  let branchName: string | null = null;
  let branchAddress: string | null = null;
  let branchPhone: string | null = null;
  if (input.branchId) {
    const bRes = await tx.query<{ branch_name: string; address: string | null; phone: string | null }>(
      `SELECT branch_name, address, phone FROM customer_branches WHERE company_id = $1 AND customer_id = $2 AND id = $3 LIMIT 1`,
      [companyId, input.customerId, input.branchId]
    );
    if (bRes.rows.length === 0) {
      throw new AccountingError(404, 'Customer branch not found', 'BRANCH_NOT_FOUND');
    }
    branchName = bRes.rows[0].branch_name;
    branchAddress = bRes.rows[0].address || null;
    branchPhone = bRes.rows[0].phone || null;
  }

  const companyRes = await tx.query<any>(
    `SELECT name, legal_name, address, city_state_zip, postal_address, phone, email FROM companies WHERE id = $1 LIMIT 1`,
    [companyId]
  );
  const company = companyRes.rows[0] || {};

  const supplyArrangement: SupplyArrangement =
    input.supplyArrangement ||
    (customer.customer_type === 'school' ? 'pay_forward_sig' : 'deferred_credit');
  const policy = await resolvePolicyForCustomer(tx, companyId, customer, supplyArrangement);

  const templateId = input.templateId || (policy?.default_template_id ? Number(policy.default_template_id) : defaultTplId);
  let verRow: any;
  if (input.templateVersionId) {
    const vRes = await tx.query<any>(
      `SELECT * FROM customer_agreement_template_versions
        WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, input.templateVersionId]
    );
    verRow = vRes.rows[0];
    if (!verRow) {
      throw new AccountingError(404, 'Contract template version not found', 'TEMPLATE_VERSION_NOT_FOUND');
    }
    if (verRow.legal_approval_status === 'rejected') {
      throw new AccountingError(
        409,
        `Template version ${verRow.version_label} was rejected during legal review and cannot be used.`,
        'TEMPLATE_LEGAL_REJECTED'
      );
    }
  } else {
    // Only select a PUBLISHED (and legally cleared) version as the automatic default.
    // Unpublished v2.0 drafts awaiting Malawi lawyer review are NEVER auto-selected.
    const vRes = await tx.query<any>(
      `SELECT * FROM customer_agreement_template_versions
        WHERE company_id = $1 AND template_id = $2 AND is_published = TRUE
        ORDER BY is_default_template DESC, version_number DESC LIMIT 1`,
      [companyId, templateId]
    );
    verRow = vRes.rows[0];
  }
  if (!verRow) {
    const fallbackRes = await tx.query<any>(
      `SELECT * FROM customer_agreement_template_versions WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, defaultVerId]
    );
    verRow = fallbackRes.rows[0];
  }

  const supplierProfile = await loadCompanyProfileForContract(tx, companyId);
  const customerProfile = await loadCustomerProfileForContract(
    tx,
    companyId,
    input.customerId,
    input.branchId ?? null
  );

  const issueDateIso = input.effectiveDate || new Date().toISOString().slice(0, 10);
  const lateFeePct =
    input.latePaymentFeePct !== undefined && input.latePaymentFeePct !== null
      ? Number(input.latePaymentFeePct)
      : Number(verRow.late_payment_fee_pct);
  const sections: ContractTemplateSection[] = Array.isArray(verRow.sections_json)
    ? verRow.sections_json
    : PAYMENT_AGREEMENT_V2_SECTIONS;

  const companySigInterestPct = await getCompanySigInterestRatePct(tx, companyId);
  const annualInterestRatePct =
    verRow.interest_rate_annual_pct != null
      ? Number(verRow.interest_rate_annual_pct)
      : companySigInterestPct;

  const rendered = renderAgreementDocument(sections, {
    issueDateIso,
    supplierName: supplierProfile.supplierName,
    supplierAddress: supplierProfile.supplierAddress,
    supplierContact: supplierProfile.supplierContact,
    customerName: customerProfile.branchName
      ? `${customerProfile.customerName} — ${customerProfile.branchName}`
      : customerProfile.customerName,
    customerAddress: customerProfile.customerAddress,
    customerContact: customerProfile.customerContact,
    latePaymentFeePct: lateFeePct,
    annualInterestRatePct,
    deliveryWorkingDays: Number(verRow.delivery_working_days),
    paymentDueDays: Number(verRow.payment_due_days),
    defectReplacementDays: Number(verRow.defect_replacement_days),
    terminationNoticeDays: Number(verRow.termination_notice_days),
  });

  rendered.populatedFields = enrichPopulatedFieldsWithSnapshot(
    rendered.populatedFields,
    supplierProfile,
    customerProfile
  );

  const contentSha256 = computeAgreementContentSha256({
    title: verRow.title,
    preamble: rendered.preamble,
    sections: rendered.renderedSections,
    populatedFields: rendered.populatedFields,
  });

  const requireAdminVerification =
    input.requireAdminVerification ??
    Boolean(
      policy?.require_admin_verify_above_amount != null &&
        input.estimatedValue != null &&
        Number(input.estimatedValue) >= Number(policy.require_admin_verify_above_amount)
    );

  const contractReference = await nextContractReference(tx, companyId);
  const insAgr = await tx.query<{ id: number }>(
    `INSERT INTO customer_agreements (
       company_id, customer_id, branch_id, template_id, template_version_id,
       contract_reference, contract_type, supply_arrangement, title, status,
       effective_date, expiry_date, estimated_value,
       require_supplier_countersign, require_witness, require_otp_verification,
       require_admin_verification, gps_policy, public_disclose_customer_name,
       amended_from_id, current_content_sha256, created_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,'payment_agreement',$7,$8,'draft',
       $9::DATE,$10::DATE,$11,
       $12,$13,$14,$15,$16,$17,$18,$19,$20
     ) RETURNING id`,
    [
      companyId,
      input.customerId,
      input.branchId ?? null,
      Number(verRow.template_id),
      Number(verRow.id),
      contractReference,
      supplyArrangement,
      verRow.title,
      input.effectiveDate || issueDateIso,
      input.expiryDate || null,
      input.estimatedValue ?? null,
      input.requireSupplierCountersign ??
        Boolean(policy?.require_supplier_countersign ?? verRow.require_supplier_countersign),
      input.requireWitness ?? Boolean(policy?.require_witness ?? verRow.require_witness),
      input.requireOtpVerification ?? Boolean(policy?.require_otp_verification ?? true),
      requireAdminVerification,
      input.gpsPolicy || policy?.gps_policy || verRow.gps_policy || 'optional',
      input.publicDiscloseCustomerName ?? Boolean(policy?.public_disclose_customer_name ?? true),
      input.amendedFromId ?? null,
      contentSha256,
      actor.userId,
    ]
  );
  const agreementId = Number(insAgr.rows[0].id);

  const insVer = await tx.query<{ id: number }>(
    `INSERT INTO customer_agreement_versions (
       company_id, agreement_id, version_number, version_label,
       rendered_title, rendered_preamble, rendered_sections, populated_fields,
       late_payment_fee_pct, interest_rate_annual_pct, interest_method, payment_due_days,
       legal_review_flagged, content_sha256,
       amendment_reason, is_locked, created_by
     ) VALUES (
       $1,$2,1,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,FALSE,$15
     ) RETURNING id`,
    [
      companyId,
      agreementId,
      verRow.version_label,
      verRow.title,
      rendered.preamble,
      JSON.stringify(rendered.renderedSections),
      JSON.stringify(rendered.populatedFields),
      lateFeePct,
      annualInterestRatePct ?? null,
      verRow.interest_method || 'simple_annual_365',
      Number(verRow.payment_due_days ?? 14),
      Boolean(verRow.late_payment_legal_review_flag),
      contentSha256,
      input.amendmentReason || null,
      actor.userId,
    ]
  );
  const versionId = Number(insVer.rows[0].id);

  await tx.query(
    `UPDATE customer_agreements SET current_version_id = $3 WHERE company_id = $1 AND id = $2`,
    [companyId, agreementId, versionId]
  );

  await appendAgreementAudit(tx, {
    companyId,
    agreementId,
    versionId,
    eventType: input.amendedFromId ? 'agreement_amended_draft_created' : 'agreement_created',
    actorType: 'staff',
    actorUserId: actor.userId,
    documentSha256: contentSha256,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
    metadata: {
      contractReference,
      supplyArrangement,
      latePaymentFeePct: lateFeePct,
      templateVersionLabel: verRow.version_label,
    },
  });

  return getAgreementDetail(tx, companyId, agreementId);
}

export async function issueSigningLink(
  tx: Transaction,
  config: ServerConfig,
  companyId: number,
  actor: ActorContext,
  agreementId: number,
  input: {
    recipientPhone?: string | null;
    recipientEmail?: string | null;
    expiryHours?: number | null;
    dispatchChannel?: 'link' | 'sms' | 'whatsapp';
    baseUrl?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
  }
) {
  const agrRes = await tx.query<any>(
    `SELECT a.*, c.phone AS customer_phone, c.email AS customer_email, c.company_name AS customer_name
       FROM customer_agreements a
       JOIN customers c ON c.company_id = a.company_id AND c.id = a.customer_id
      WHERE a.company_id = $1 AND a.id = $2 FOR UPDATE`,
    [companyId, agreementId]
  );
  if (agrRes.rows.length === 0) {
    throw new AccountingError(404, 'Customer agreement not found', 'AGREEMENT_NOT_FOUND');
  }
  const agr = agrRes.rows[0];
  if (['executed', 'terminated', 'superseded', 'expired'].includes(agr.status)) {
    throw new AccountingError(
      409,
      `Cannot issue signing link for a contract with status "${agr.status}"`,
      'AGREEMENT_NOT_SIGNABLE'
    );
  }

  // Revoke any previous unconsumed links so only the newest link is active
  await tx.query(
    `UPDATE customer_agreement_signing_links
        SET revoked_at = NOW(), revoked_by = $3
      WHERE company_id = $1 AND agreement_id = $2
        AND revoked_at IS NULL AND consumed_at IS NULL`,
    [companyId, agreementId, actor.userId]
  );

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashOpaqueToken(rawToken);
  const sessionId = crypto.randomUUID();
  const hours = Math.min(2160, Math.max(1, Number(input.expiryHours ?? 168)));
  const expiresAt = new Date(Date.now() + hours * 3600_000);
  const recipientPhone = (input.recipientPhone || agr.customer_phone || '').trim() || null;
  const recipientEmail = (input.recipientEmail || agr.customer_email || '').trim() || null;
  const channel = input.dispatchChannel || 'link';

  const insLink = await tx.query<{ id: number }>(
    `INSERT INTO customer_agreement_signing_links (
       company_id, agreement_id, version_id, session_id, token_hash,
       recipient_phone, recipient_email, dispatch_channel, expires_at, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10)
     RETURNING id`,
    [
      companyId,
      agreementId,
      Number(agr.current_version_id),
      sessionId,
      tokenHash,
      recipientPhone,
      recipientEmail,
      channel,
      expiresAt.toISOString(),
      actor.userId,
    ]
  );

  if (agr.status === 'draft') {
    await tx.query(
      `UPDATE customer_agreements
          SET status = 'pending_signature', last_activity_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, agreementId]
    );
  }

  const signingUrl = buildPublicContractSigningUrl(rawToken, input.baseUrl);
  let dispatchResult: { attempted: boolean; ok: boolean; errorCode: string | null } = {
    attempted: false,
    ok: false,
    errorCode: null,
  };

  if ((channel === 'sms' || channel === 'whatsapp') && recipientPhone) {
    dispatchResult.attempted = true;
    const twilioRes = await sendTwilioMessage(twilioConfigFromEnv(config), {
      to: recipientPhone,
      channel,
      body: `Prime Printing Service: Please review and digitally sign agreement ${agr.contract_reference}. Open: ${signingUrl}`,
    });
    dispatchResult.ok = twilioRes.ok;
    dispatchResult.errorCode = twilioRes.errorCode;
  }

  await appendAgreementAudit(tx, {
    companyId,
    agreementId,
    versionId: Number(agr.current_version_id),
    eventType: 'signing_link_issued',
    actorType: 'staff',
    actorUserId: actor.userId,
    sessionId,
    documentSha256: agr.current_content_sha256,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
    metadata: {
      channel,
      expiresAt: expiresAt.toISOString(),
      maskedPhone: maskPhone(recipientPhone),
      dispatchAttempted: dispatchResult.attempted,
      dispatchOk: dispatchResult.ok,
      dispatchErrorCode: dispatchResult.errorCode,
    },
  });

  await emitContractNotification(tx, {
    companyId,
    agreementId,
    customerId: Number(agr.customer_id),
    eventType: 'contract_sent',
    title: `Contract sent: ${agr.contract_reference}`,
    message: `Signing link issued to ${agr.customer_name} (expires ${expiresAt.toISOString().slice(0, 10)}).`,
    idempotencyKey: `contract_sent:${agreementId}:${insLink.rows[0].id}`,
  });

  return {
    linkId: Number(insLink.rows[0].id),
    signingToken: rawToken, // returned ONLY once at issuance; DB stores HMAC hash only
    signingUrl,
    expiresAt: expiresAt.toISOString(),
    maskedPhone: maskPhone(recipientPhone),
    dispatchResult,
  };
}

export async function revokeSigningLink(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  agreementId: number,
  linkId: number,
  ipAddress?: string | null,
  userAgent?: string | null
) {
  const upd = await tx.query<{ id: number; version_id: number }>(
    `UPDATE customer_agreement_signing_links
        SET revoked_at = NOW(), revoked_by = $4
      WHERE company_id = $1 AND agreement_id = $2 AND id = $3 AND revoked_at IS NULL
      RETURNING id, version_id`,
    [companyId, agreementId, linkId, actor.userId]
  );
  if (upd.rows.length === 0) {
    throw new AccountingError(404, 'Active signing link not found', 'LINK_NOT_FOUND');
  }
  await appendAgreementAudit(tx, {
    companyId,
    agreementId,
    versionId: Number(upd.rows[0].version_id),
    eventType: 'signing_link_revoked',
    actorType: 'staff',
    actorUserId: actor.userId,
    ipAddress,
    userAgent,
    metadata: { linkId },
  });
  return { ok: true };
}

async function resolvePublicSigningLink(tx: Transaction, rawToken: string, forUpdate = false) {
  const tokenHash = hashOpaqueToken(String(rawToken || '').trim());
  const lockSql = forUpdate ? 'FOR UPDATE OF l, a' : '';
  const res = await tx.query<any>(
    `SELECT l.*,
            a.company_id AS a_company_id, a.customer_id, a.branch_id, a.contract_reference,
            a.title, a.status AS agreement_status, a.effective_date::text, a.expiry_date::text,
            a.require_supplier_countersign, a.require_witness, a.require_otp_verification,
            a.require_admin_verification, a.gps_policy, a.current_version_id,
            a.current_content_sha256,
            v.version_label, v.rendered_title, v.rendered_preamble, v.rendered_sections,
            v.populated_fields, v.late_payment_fee_pct::float8 AS late_payment_fee_pct,
            v.legal_review_flagged, v.content_sha256,
            c.company_name AS customer_name, c.phone AS customer_phone,
            comp.name AS supplier_name,
            cb.branch_name
       FROM customer_agreement_signing_links l
       JOIN customer_agreements a ON a.company_id = l.company_id AND a.id = l.agreement_id
       JOIN customer_agreement_versions v ON v.company_id = l.company_id AND v.id = l.version_id
       JOIN customers c ON c.company_id = a.company_id AND c.id = a.customer_id
       JOIN companies comp ON comp.id = a.company_id
       LEFT JOIN customer_branches cb ON cb.company_id = a.company_id AND cb.id = a.branch_id
      WHERE l.token_hash = $1
      LIMIT 1 ${lockSql}`,
    [tokenHash]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Signing link is invalid or not found', 'INVALID_SIGNING_LINK');
  }
  const row = res.rows[0];
  if (row.revoked_at) {
    throw new AccountingError(410, 'This signing link has been revoked', 'SIGNING_LINK_REVOKED');
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    throw new AccountingError(410, 'This signing link has expired', 'SIGNING_LINK_EXPIRED');
  }
  if (['executed', 'terminated', 'superseded', 'expired'].includes(row.agreement_status)) {
    throw new AccountingError(
      409,
      `This contract is already "${row.agreement_status}" and cannot be signed`,
      'AGREEMENT_NOT_SIGNABLE'
    );
  }
  if (row.consumed_at) {
    throw new AccountingError(409, 'This signing link has already been used', 'SIGNING_LINK_CONSUMED');
  }
  if (row.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
    throw new AccountingError(429, 'Too many failed attempts. Please wait and try again.', 'SIGNING_LINK_LOCKED');
  }
  return row;
}

/**
 * Re-renders an unlocked, unsigned draft/pending agreement from live Company Settings
 * (supplier address/contact, SIG interest rate %) and live Customer/Branch details so
 * Secure Digital Signing and contract documents never show stale or hardcoded values.
 */
async function refreshUnlockedAgreementDocument(
  tx: Transaction,
  companyId: number,
  agreementId: number
): Promise<{
  renderedPreamble: string;
  renderedSections: ContractTemplateSection[];
  contentSha256: string;
  legalReviewFlagged: boolean;
  latePaymentFeePct: number;
} | null> {
  const res = await tx.query<any>(
    `SELECT a.id, a.status, a.effective_date, a.current_version_id, a.template_version_id,
            v.is_locked, v.late_payment_fee_pct, v.payment_due_days,
            tv.sections_json, tv.delivery_working_days, tv.payment_due_days AS tpl_payment_due_days,
            tv.defect_replacement_days, tv.termination_notice_days,
            tv.supplier_default_address, tv.supplier_default_contact,
            comp.name AS comp_name, comp.legal_name AS comp_legal_name,
            comp.address AS comp_address, comp.city_state_zip AS comp_city_state_zip,
            comp.postal_address AS comp_postal_address, comp.phone AS comp_phone, comp.email AS comp_email,
            c.company_name AS cust_company_name, c.name AS cust_name,
            c.billing_address, c.shipping_address, c.phone AS cust_phone, c.email AS cust_email,
            cb.branch_name, cb.address AS branch_address, cb.phone AS branch_phone
       FROM customer_agreements a
       JOIN customer_agreement_versions v ON v.company_id = a.company_id AND v.id = a.current_version_id
       JOIN customer_agreement_template_versions tv ON tv.company_id = a.company_id AND tv.id = a.template_version_id
       JOIN companies comp ON comp.id = a.company_id
       JOIN customers c ON c.company_id = a.company_id AND c.id = a.customer_id
       LEFT JOIN customer_branches cb ON cb.company_id = a.company_id AND cb.id = a.branch_id
      WHERE a.company_id = $1 AND a.id = $2
      LIMIT 1`,
    [companyId, agreementId]
  );
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  if (r.is_locked || !['draft', 'pending_signature'].includes(r.status)) return null;

  const sigCountRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM customer_agreement_signatories
      WHERE company_id = $1 AND agreement_id = $2 AND version_id = $3`,
    [companyId, agreementId, Number(r.current_version_id)]
  );
  if (Number(sigCountRes.rows[0]?.cnt || 0) > 0) return null;

  const supplierProfile = await loadCompanyProfileForContract(tx, companyId);
  const custBranchRes = await tx.query<{ customer_id: number; branch_id: number | null }>(
    `SELECT customer_id, branch_id FROM customer_agreements WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, agreementId]
  );
  const customerProfile = await loadCustomerProfileForContract(
    tx,
    companyId,
    Number(custBranchRes.rows[0].customer_id),
    custBranchRes.rows[0].branch_id ? Number(custBranchRes.rows[0].branch_id) : null
  );

  const annualInterestRatePct = await getCompanySigInterestRatePct(tx, companyId);
  const sections: ContractTemplateSection[] = Array.isArray(r.sections_json)
    ? r.sections_json
    : PAYMENT_AGREEMENT_V2_SECTIONS;
  const issueDateIso = r.effective_date
    ? String(r.effective_date).slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const lateFeePct = Number(r.late_payment_fee_pct ?? 0);

  const rendered = renderAgreementDocument(sections, {
    issueDateIso,
    supplierName: supplierProfile.supplierName,
    supplierAddress: supplierProfile.supplierAddress,
    supplierContact: supplierProfile.supplierContact,
    customerName: customerProfile.branchName
      ? `${customerProfile.customerName} — ${customerProfile.branchName}`
      : customerProfile.customerName,
    customerAddress: customerProfile.customerAddress,
    customerContact: customerProfile.customerContact,
    latePaymentFeePct: lateFeePct,
    annualInterestRatePct,
    deliveryWorkingDays: Number(r.delivery_working_days ?? 14),
    paymentDueDays: Number(r.payment_due_days ?? r.tpl_payment_due_days ?? 14),
    defectReplacementDays: Number(r.defect_replacement_days ?? 7),
    terminationNoticeDays: Number(r.termination_notice_days ?? 30),
  });

  rendered.populatedFields = enrichPopulatedFieldsWithSnapshot(
    rendered.populatedFields,
    supplierProfile,
    customerProfile
  );

  const titleRes = await tx.query<{ rendered_title: string }>(
    `SELECT rendered_title FROM customer_agreement_versions WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, Number(r.current_version_id)]
  );
  const renderedTitle = titleRes.rows[0]?.rendered_title || PAYMENT_AGREEMENT_DEFAULT_TITLE;
  const contentSha256 = computeAgreementContentSha256({
    title: renderedTitle,
    preamble: rendered.preamble,
    sections: rendered.renderedSections,
    populatedFields: rendered.populatedFields,
  });

  await tx.query(
    `UPDATE customer_agreement_versions
        SET rendered_preamble = $3,
            rendered_sections = $4::jsonb,
            populated_fields = $5::jsonb,
            interest_rate_annual_pct = $6,
            interest_method = 'simple_annual_365',
            legal_review_flagged = FALSE,
            content_sha256 = $7
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      Number(r.current_version_id),
      rendered.preamble,
      JSON.stringify(rendered.renderedSections),
      JSON.stringify(rendered.populatedFields),
      annualInterestRatePct,
      contentSha256,
    ]
  );
  await tx.query(
    `UPDATE customer_agreements SET current_content_sha256 = $3 WHERE company_id = $1 AND id = $2`,
    [companyId, agreementId, contentSha256]
  );

  return {
    renderedPreamble: rendered.preamble,
    renderedSections: rendered.renderedSections,
    contentSha256,
    legalReviewFlagged: false,
    latePaymentFeePct: lateFeePct,
  };
}

export async function getPublicSigningSession(
  tx: Transaction,
  rawToken: string,
  ipAddress?: string | null,
  userAgent?: string | null
) {
  const row = await resolvePublicSigningLink(tx, rawToken, false);
  const companyId = Number(row.company_id);
  const agreementId = Number(row.agreement_id);
  const refreshed = await refreshUnlockedAgreementDocument(tx, companyId, agreementId);

  if (!row.opened_at) {
    await tx.query(
      `UPDATE customer_agreement_signing_links SET opened_at = NOW() WHERE id = $1 AND opened_at IS NULL`,
      [row.id]
    );
    await appendAgreementAudit(tx, {
      companyId,
      agreementId,
      versionId: Number(row.version_id),
      eventType: 'signing_link_opened',
      actorType: 'customer',
      sessionId: row.session_id,
      documentSha256: row.content_sha256,
      ipAddress,
      userAgent,
    });
  }

  const verifiedOtp = await tx.query<{ verified_at: string }>(
    `SELECT verified_at::text FROM customer_agreement_otps
      WHERE signing_link_id = $1 AND verified_at IS NOT NULL AND consumed_at IS NULL
        AND expires_at > NOW()
      ORDER BY verified_at DESC LIMIT 1`,
    [row.id]
  );

  const existingCustomerSig = await tx.query<{ id: number }>(
    `SELECT id FROM customer_agreement_signatories
      WHERE company_id = $1 AND agreement_id = $2 AND version_id = $3 AND party_type = 'customer' LIMIT 1`,
    [companyId, agreementId, Number(row.version_id)]
  );

  return {
    contractReference: row.contract_reference,
    supplierName: row.supplier_name,
    customerName: row.customer_name,
    branchName: row.branch_name || null,
    status: row.agreement_status,
    versionLabel: row.version_label,
    title: row.rendered_title,
    preamble: refreshed?.renderedPreamble ?? row.rendered_preamble,
    sections: refreshed?.renderedSections ?? row.rendered_sections,
    latePaymentFeePct: refreshed?.latePaymentFeePct ?? Number(row.late_payment_fee_pct),
    legalReviewFlagged: refreshed?.legalReviewFlagged ?? Boolean(row.legal_review_flagged),
    contentSha256: refreshed?.contentSha256 ?? row.content_sha256,
    effectiveDate: row.effective_date || null,
    expiryDate: row.expiry_date || null,
    requireOtpVerification: Boolean(row.require_otp_verification),
    otpVerified: verifiedOtp.rows.length > 0,
    gpsPolicy: row.gps_policy as GpsPolicy,
    maskedPhone: maskPhone(row.recipient_phone || row.customer_phone),
    expiresAt: new Date(row.expires_at).toISOString(),
    alreadySignedByCustomer: existingCustomerSig.rows.length > 0,
    allowedRoles: ALLOWED_SIGNATORY_ROLES,
  };
}

export async function recordPublicContractViewed(
  tx: Transaction,
  rawToken: string,
  ipAddress?: string | null,
  userAgent?: string | null
) {
  const row = await resolvePublicSigningLink(tx, rawToken, false);
  await appendAgreementAudit(tx, {
    companyId: Number(row.company_id),
    agreementId: Number(row.agreement_id),
    versionId: Number(row.version_id),
    eventType: 'agreement_viewed',
    actorType: 'customer',
    sessionId: row.session_id,
    documentSha256: row.content_sha256,
    ipAddress,
    userAgent,
  });
  return { ok: true };
}

export async function requestSigningOtp(
  tx: Transaction,
  config: ServerConfig,
  rawToken: string,
  input: {
    phone?: string | null;
    channel?: 'sms' | 'whatsapp';
    ipAddress?: string | null;
    userAgent?: string | null;
  },
  customDispatcher?: OtpDispatcher
) {
  const row = await resolvePublicSigningLink(tx, rawToken, true);
  const companyId = Number(row.company_id);
  const agreementId = Number(row.agreement_id);
  const linkId = Number(row.id);

  // Rate limit per signing link (max 5 OTPs/hour)
  const rlRes = await tx.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM customer_agreement_otps
      WHERE signing_link_id = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
    [linkId]
  );
  if (Number(rlRes.rows[0]?.cnt || 0) >= SIGNING_OTP_RATE_LIMIT_PER_HOUR) {
    throw new AccountingError(
      429,
      'OTP request limit reached for this signing link. Please wait an hour or request a new link.',
      'OTP_RATE_LIMITED'
    );
  }

  const phone = String(input.phone || row.recipient_phone || row.customer_phone || '').trim();
  if (!phone || phone.replace(/[^\d]/g, '').length < 7) {
    throw new AccountingError(
      400,
      'A valid phone number is required to send the verification code',
      'INVALID_PHONE'
    );
  }

  const channel: 'sms' | 'whatsapp' = input.channel === 'whatsapp' ? 'whatsapp' : 'sms';
  const code = String(crypto.randomInt(100000, 1000000));
  const salt = crypto.randomBytes(16).toString('hex');
  const otpHash = hashOtp(code, salt);
  const expiresAt = new Date(Date.now() + SIGNING_OTP_TTL_MINUTES * 60_000);

  let deliveryStatus = 'pending';
  if (customDispatcher) {
    const dispatched = await customDispatcher({
      phone,
      code,
      channel,
      contractReference: row.contract_reference,
    });
    deliveryStatus = dispatched.ok ? dispatched.status || 'sent' : 'failed';
  } else {
    const sendRes = await sendTwilioMessage(twilioConfigFromEnv(config), {
      to: phone,
      channel,
      body: `Prime Printing verification code for ${row.contract_reference}: ${code}. Expires in ${SIGNING_OTP_TTL_MINUTES} minutes. Do not share this code.`,
    });
    deliveryStatus = sendRes.ok
      ? 'sent'
      : sendRes.errorCode === 'TWILIO_NOT_CONFIGURED'
      ? 'provider_not_configured'
      : 'failed';
  }

  await tx.query(
    `INSERT INTO customer_agreement_otps (
       company_id, agreement_id, signing_link_id, phone_hash, otp_salt, otp_hash,
       delivery_channel, delivery_status, expires_at, max_attempts, ip_address
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10,$11)`,
    [
      companyId,
      agreementId,
      linkId,
      hashPhone(phone),
      salt,
      otpHash,
      channel,
      deliveryStatus,
      expiresAt.toISOString(),
      SIGNING_OTP_MAX_ATTEMPTS,
      input.ipAddress ? String(input.ipAddress).slice(0, 64) : null,
    ]
  );

  await appendAgreementAudit(tx, {
    companyId,
    agreementId,
    versionId: Number(row.version_id),
    eventType: 'otp_requested',
    actorType: 'customer',
    sessionId: row.session_id,
    documentSha256: row.content_sha256,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
    metadata: {
      channel,
      deliveryStatus,
      maskedPhone: maskPhone(phone),
      expiresAt: expiresAt.toISOString(),
    },
  });

  if (deliveryStatus === 'provider_not_configured') {
    return {
      sent: false,
      deliveryStatus,
      maskedPhone: maskPhone(phone),
      expiresAt: expiresAt.toISOString(),
      message:
        'SMS/WhatsApp OTP delivery is not configured on this server yet. Contact Prime Printing to configure Twilio credentials.',
    };
  }
  if (deliveryStatus === 'failed') {
    throw new AccountingError(502, 'Unable to deliver verification code via provider', 'OTP_DELIVERY_FAILED');
  }

  return {
    sent: true,
    deliveryStatus,
    maskedPhone: maskPhone(phone),
    expiresAt: expiresAt.toISOString(),
  };
}

export async function verifySigningOtp(
  tx: Transaction,
  rawToken: string,
  otpCode: string,
  ipAddress?: string | null,
  userAgent?: string | null
) {
  const row = await resolvePublicSigningLink(tx, rawToken, true);
  const companyId = Number(row.company_id);
  const agreementId = Number(row.agreement_id);
  const linkId = Number(row.id);

  const code = String(otpCode || '').trim();
  if (!/^\d{6}$/.test(code)) {
    throw new AccountingError(400, 'Enter the 6-digit verification code', 'INVALID_OTP_FORMAT');
  }

  const otpRes = await tx.query<any>(
    `SELECT * FROM customer_agreement_otps
      WHERE signing_link_id = $1 AND consumed_at IS NULL
      ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
    [linkId]
  );
  if (otpRes.rows.length === 0) {
    throw new AccountingError(404, 'No active verification code found. Please request a new code.', 'OTP_NOT_FOUND');
  }
  const otp = otpRes.rows[0];

  if (new Date(otp.expires_at).getTime() <= Date.now()) {
    await appendAgreementAudit(tx, {
      companyId,
      agreementId,
      versionId: Number(row.version_id),
      eventType: 'otp_expired',
      actorType: 'customer',
      sessionId: row.session_id,
      ipAddress,
      userAgent,
    });
    throw new AccountingError(410, 'Verification code has expired. Please request a new code.', 'OTP_EXPIRED');
  }
  if (Number(otp.attempt_count) >= Number(otp.max_attempts)) {
    throw new AccountingError(429, 'Maximum verification attempts exceeded. Please request a new code.', 'OTP_LOCKED');
  }

  const matched = verifyOtpHash(code, otp.otp_salt, otp.otp_hash);
  if (!matched) {
    const nextAttempts = Number(otp.attempt_count) + 1;
    await tx.query(
      `UPDATE customer_agreement_otps SET attempt_count = $2 WHERE id = $1`,
      [otp.id, nextAttempts]
    );
    await appendAgreementAudit(tx, {
      companyId,
      agreementId,
      versionId: Number(row.version_id),
      eventType: 'otp_failed',
      actorType: 'customer',
      sessionId: row.session_id,
      ipAddress,
      userAgent,
      metadata: { attemptsUsed: nextAttempts, maxAttempts: Number(otp.max_attempts) },
    });
    throw new AccountingError(401, 'Invalid verification code', 'OTP_INVALID');
  }

  const now = new Date();
  await tx.query(
    `UPDATE customer_agreement_otps SET verified_at = $2, attempt_count = attempt_count + 1 WHERE id = $1`,
    [otp.id, now.toISOString()]
  );

  await appendAgreementAudit(tx, {
    companyId,
    agreementId,
    versionId: Number(row.version_id),
    eventType: 'otp_verified',
    actorType: 'customer',
    sessionId: row.session_id,
    ipAddress,
    userAgent,
  });

  return { verified: true, verifiedAt: now.toISOString() };
}

async function finalizeExecutionIfReady(
  tx: Transaction,
  config: ServerConfig,
  companyId: number,
  agreementId: number,
  baseUrl?: string | null
): Promise<boolean> {
  const agrRes = await tx.query<any>(
    `SELECT * FROM customer_agreements WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, agreementId]
  );
  if (agrRes.rows.length === 0) return false;
  const agr = agrRes.rows[0];
  if (agr.status === 'executed') return true;

  const sigsRes = await tx.query<{ party_type: string }>(
    `SELECT party_type FROM customer_agreement_signatories
      WHERE company_id = $1 AND agreement_id = $2 AND version_id = $3`,
    [companyId, agreementId, Number(agr.current_version_id)]
  );
  const signedParties = new Set(sigsRes.rows.map(r => r.party_type));

  const customerOk = signedParties.has('customer');
  const supplierOk = !agr.require_supplier_countersign || signedParties.has('supplier');
  const witnessOk = !agr.require_witness || signedParties.has('witness');
  const adminOk = !agr.require_admin_verification || Boolean(agr.admin_verified_at);

  if (!(customerOk && supplierOk && witnessOk && adminOk)) {
    const nextStatus = signedParties.size > 0 ? 'partially_signed' : agr.status;
    await tx.query(
      `UPDATE customer_agreements SET status = $3, last_activity_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, agreementId, nextStatus]
    );
    return false;
  }

  const now = new Date();
  const verifyRef = `VR-${agr.contract_reference}`;
  const rawVerifyToken = crypto.randomBytes(32).toString('hex');
  const verifyHash = hashOpaqueToken(rawVerifyToken);
  const verifyEnc = encryptVerifyToken(rawVerifyToken);

  await tx.query(
    `UPDATE customer_agreements
        SET status = 'executed',
            executed_at = $3::timestamptz,
            locked_at = $3::timestamptz,
            public_verify_ref = COALESCE(public_verify_ref, $4),
            public_verify_token_hash = COALESCE(public_verify_token_hash, $5),
            public_verify_token_enc = COALESCE(public_verify_token_enc, $6),
            last_activity_at = $3::timestamptz
      WHERE company_id = $1 AND id = $2`,
    [companyId, agreementId, now.toISOString(), verifyRef, verifyHash, verifyEnc]
  );

  await tx.query(
    `UPDATE customer_agreement_versions
        SET is_locked = TRUE, locked_at = $3::timestamptz
      WHERE company_id = $1 AND id = $2`,
    [companyId, Number(agr.current_version_id), now.toISOString()]
  );

  // Generate immutable Executed PDF and store via fileVault + stored_files + attachments
  const pdfData = await buildAgreementPdfRenderData(tx, companyId, agreementId, baseUrl);
  const pdfBuffer = await generateCustomerAgreementPdfBuffer(pdfData);
  const pdfSha256 = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
  const storageKey = `contract_${companyId}_${agreementId}_${Date.now()}.pdf`;

  const stored = await storeCompanyFile({
    config,
    companyId,
    storageKey,
    buffer: pdfBuffer,
    contentType: 'application/pdf',
  });

  const sfRes = await tx.query<{ id: number }>(
    `INSERT INTO stored_files (
       company_id, storage_kind, original_name, content_type, size_bytes, sha256_hex, storage_key
     ) VALUES ($1, $2, $3, 'application/pdf', $4, $5, $6)
     RETURNING id`,
    [
      companyId,
      stored.storageKind,
      `${agr.contract_reference}-EXECUTED.pdf`,
      pdfBuffer.length,
      pdfSha256,
      storageKey,
    ]
  );
  const storedFileId = Number(sfRes.rows[0].id);

  const attRes = await tx.query<{ id: number }>(
    `INSERT INTO attachments (
       company_id, stored_file_id, entity_type, entity_id, notes, version_no, is_current
     ) VALUES ($1, $2, 'customer_agreement', $3, $4, 1, TRUE)
     RETURNING id`,
    [
      companyId,
      storedFileId,
      agreementId,
      `Executed contract ${agr.contract_reference} (${pdfData.versionLabel})`,
    ]
  );
  const attachmentId = Number(attRes.rows[0].id);

  await tx.query(
    `UPDATE customer_agreements
        SET executed_pdf_storage_key = $3,
            executed_pdf_storage_kind = $4,
            executed_pdf_sha256 = $5,
            executed_attachment_id = $6
      WHERE company_id = $1 AND id = $2`,
    [companyId, agreementId, storageKey, stored.storageKind, pdfSha256, attachmentId]
  );

  await appendAgreementAudit(tx, {
    companyId,
    agreementId,
    versionId: Number(agr.current_version_id),
    eventType: 'agreement_executed',
    actorType: 'system',
    documentSha256: pdfSha256,
    metadata: {
      executedAtUtc: now.toISOString(),
      executedAtLocal: formatMalawiLocalTime(now),
      contentSha256: agr.current_content_sha256,
      pdfSha256,
      verifyRef,
      attachmentId,
    },
  });

  await emitContractNotification(tx, {
    companyId,
    agreementId,
    customerId: Number(agr.customer_id),
    eventType: 'contract_executed',
    title: `Contract executed: ${agr.contract_reference}`,
    message: `All required signatures are complete. Executed PDF stored and ready for verification.`,
    priority: 'high',
    idempotencyKey: `contract_executed:${agreementId}`,
  });

  return true;
}

export async function submitCustomerSignature(
  tx: Transaction,
  config: ServerConfig,
  rawToken: string,
  input: {
    fullLegalName: string;
    positionTitle: string;
    signatoryRole: SignatoryRole;
    roleOtherDescription?: string | null;
    institutionName?: string | null;
    phone?: string | null;
    email?: string | null;
    authorityConfirmed: boolean;
    termsAccepted: boolean;
    esignConsentAccepted: boolean;
    signatureDataUrl: string;
    typedSignatureName: string;
    clientDeviceTime?: string | null;
    gpsPermissionStatus?: GpsPermissionStatus;
    gpsLatitude?: number | null;
    gpsLongitude?: number | null;
    gpsAccuracyM?: number | null;
    baseUrl?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
  }
) {
  const row = await resolvePublicSigningLink(tx, rawToken, true);
  const companyId = Number(row.company_id);
  const agreementId = Number(row.agreement_id);
  const versionId = Number(row.version_id);

  // Explicit non-preselected legal consents
  if (!input.termsAccepted) {
    throw new AccountingError(400, 'You must accept the contract terms and conditions before signing', 'TERMS_NOT_ACCEPTED');
  }
  if (!input.esignConsentAccepted) {
    throw new AccountingError(400, 'Electronic signature consent is required', 'ESIGN_CONSENT_REQUIRED');
  }
  if (!input.authorityConfirmed) {
    throw new AccountingError(400, 'Please confirm you are authorised to sign for this institution', 'AUTHORITY_NOT_CONFIRMED');
  }

  const fullLegalName = String(input.fullLegalName || '').trim();
  const positionTitle = String(input.positionTitle || '').trim();
  const typedSignatureName = String(input.typedSignatureName || '').trim();
  if (!fullLegalName || !positionTitle || !typedSignatureName) {
    throw new AccountingError(400, 'Full legal name, position/title, and typed signature name are required', 'MISSING_SIGNATORY_DETAILS');
  }
  if (!ALLOWED_SIGNATORY_ROLES.includes(input.signatoryRole)) {
    throw new AccountingError(400, 'Invalid signatory authority role', 'INVALID_SIGNATORY_ROLE');
  }
  if (input.signatoryRole === 'Other' && !String(input.roleOtherDescription || '').trim()) {
    throw new AccountingError(400, 'Please specify your role when selecting "Other"', 'ROLE_OTHER_REQUIRED');
  }

  const validatedPng = validateSignaturePngDataUrl(input.signatureDataUrl);

  // Reject duplicate signing
  const dup = await tx.query<{ id: number }>(
    `SELECT id FROM customer_agreement_signatories
      WHERE company_id = $1 AND agreement_id = $2 AND version_id = $3 AND party_type = 'customer' LIMIT 1`,
    [companyId, agreementId, versionId]
  );
  if (dup.rows.length > 0) {
    throw new AccountingError(409, 'This agreement has already been signed by the customer', 'ALREADY_SIGNED');
  }

  // Verify phone OTP when required
  let otpVerifiedAt: string | null = null;
  let otpIdToConsume: number | null = null;
  if (row.require_otp_verification) {
    const otpRes = await tx.query<{ id: number; verified_at: string }>(
      `SELECT id, verified_at::text FROM customer_agreement_otps
        WHERE signing_link_id = $1 AND verified_at IS NOT NULL AND consumed_at IS NULL
          AND expires_at > NOW()
        ORDER BY verified_at DESC LIMIT 1 FOR UPDATE`,
      [row.id]
    );
    if (otpRes.rows.length === 0) {
      throw new AccountingError(403, 'Phone OTP verification is required before signing', 'OTP_VERIFICATION_REQUIRED');
    }
    otpVerifiedAt = otpRes.rows[0].verified_at;
    otpIdToConsume = Number(otpRes.rows[0].id);
  }

  // Honest GPS validation (never fabricate coords)
  let gpsStatus: GpsPermissionStatus = input.gpsPermissionStatus || 'not_requested';
  let gpsLat: number | null = null;
  let gpsLng: number | null = null;
  let gpsAcc: number | null = null;
  let gpsCapturedAt: string | null = null;

  if (gpsStatus === 'granted') {
    const lat = Number(input.gpsLatitude);
    const lng = Number(input.gpsLongitude);
    const acc = input.gpsAccuracyM != null ? Number(input.gpsAccuracyM) : null;
    if (
      Number.isFinite(lat) && lat >= -90 && lat <= 90 &&
      Number.isFinite(lng) && lng >= -180 && lng <= 180
    ) {
      gpsLat = lat;
      gpsLng = lng;
      gpsAcc = acc != null && Number.isFinite(acc) && acc >= 0 ? acc : null;
      gpsCapturedAt = new Date().toISOString();
      if (gpsAcc != null && gpsAcc > 150) {
        gpsStatus = 'inaccurate';
      }
    } else {
      gpsStatus = 'unavailable';
    }
  }

  if (row.gps_policy === 'required' && gpsStatus !== 'granted') {
    throw new AccountingError(
      400,
      'This contract policy requires accurate GPS location permission to sign',
      'GPS_REQUIRED'
    );
  }

  const now = new Date();
  const signedAtUtc = now.toISOString();
  const signedAtLocal = formatMalawiLocalTime(now);
  const { browser, os } = parseUserAgent(input.userAgent);

  await tx.query(
    `INSERT INTO customer_agreement_signatories (
       company_id, agreement_id, version_id, party_type,
       full_legal_name, position_title, signatory_role, role_other_description,
       institution_name, phone, email,
       authority_confirmed, terms_accepted, esign_consent_accepted,
       signature_data_url, typed_signature_name,
       signed_at_utc, signed_at_local, client_device_time,
       ip_address, user_agent, browser_info, os_info,
       gps_latitude, gps_longitude, gps_accuracy_m, gps_captured_at, gps_permission_status,
       otp_verified_at, session_id, content_sha256
     ) VALUES (
       $1,$2,$3,'customer',
       $4,$5,$6,$7,$8,$9,$10,
       TRUE,TRUE,TRUE,
       $11,$12,
       $13::timestamptz,$14,$15,
       $16,$17,$18,$19,
       $20,$21,$22,$23::timestamptz,$24,
       $25::timestamptz,$26,$27
     )`,
    [
      companyId,
      agreementId,
      versionId,
      fullLegalName,
      positionTitle,
      input.signatoryRole,
      input.roleOtherDescription?.trim() || null,
      input.institutionName?.trim() || row.customer_name,
      input.phone?.trim() || row.recipient_phone || null,
      input.email?.trim() || row.recipient_email || null,
      validatedPng,
      typedSignatureName,
      signedAtUtc,
      signedAtLocal,
      input.clientDeviceTime ? String(input.clientDeviceTime).slice(0, 64) : null,
      input.ipAddress ? String(input.ipAddress).slice(0, 64) : null,
      input.userAgent ? String(input.userAgent).slice(0, 500) : null,
      browser,
      os,
      gpsLat,
      gpsLng,
      gpsAcc,
      gpsCapturedAt,
      gpsStatus,
      otpVerifiedAt,
      row.session_id,
      row.content_sha256,
    ]
  );

  // Consume OTP and signing link atomically
  if (otpIdToConsume) {
    await tx.query(`UPDATE customer_agreement_otps SET consumed_at = NOW() WHERE id = $1`, [otpIdToConsume]);
  }
  await tx.query(
    `UPDATE customer_agreement_signing_links SET consumed_at = NOW() WHERE id = $1`,
    [row.id]
  );
  await tx.query(
    `UPDATE customer_agreements SET customer_signed_at = $3::timestamptz, last_activity_at = $3::timestamptz
      WHERE company_id = $1 AND id = $2`,
    [companyId, agreementId, signedAtUtc]
  );

  await appendAgreementAudit(tx, {
    companyId,
    agreementId,
    versionId,
    eventType: 'customer_signed',
    actorType: 'customer',
    sessionId: row.session_id,
    documentSha256: row.content_sha256,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
    metadata: {
      fullLegalName,
      signatoryRole: input.signatoryRole,
      gpsPermissionStatus: gpsStatus,
      signedAtUtc,
      signedAtLocal,
    },
  });

  await emitContractNotification(tx, {
    companyId,
    agreementId,
    customerId: Number(row.customer_id),
    eventType: 'contract_customer_signed',
    title: `Customer signed: ${row.contract_reference}`,
    message: `${fullLegalName} (${input.signatoryRole}) signed for ${row.customer_name}.`,
    priority: 'high',
    idempotencyKey: `contract_customer_signed:${agreementId}:${versionId}`,
  });

  const executed = await finalizeExecutionIfReady(tx, config, companyId, agreementId, input.baseUrl);
  const updated = await tx.query<{ status: string; public_verify_ref: string | null }>(
    `SELECT status, public_verify_ref FROM customer_agreements WHERE company_id = $1 AND id = $2`,
    [companyId, agreementId]
  );

  return {
    ok: true,
    contractReference: row.contract_reference,
    status: updated.rows[0]?.status || (executed ? 'executed' : 'partially_signed'),
    signedAtUtc,
    signedAtLocal,
    contentSha256: row.content_sha256,
    executed,
    verifyRef: updated.rows[0]?.public_verify_ref || null,
  };
}

export async function recordAdminVerification(
  tx: Transaction,
  config: ServerConfig,
  companyId: number,
  actor: ActorContext,
  agreementId: number,
  note: string | null,
  baseUrl?: string | null,
  ipAddress?: string | null,
  userAgent?: string | null
) {
  const agrRes = await tx.query<any>(
    `SELECT * FROM customer_agreements WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, agreementId]
  );
  if (agrRes.rows.length === 0) throw new AccountingError(404, 'Contract not found', 'AGREEMENT_NOT_FOUND');
  const agr = agrRes.rows[0];
  if (['terminated', 'superseded', 'expired'].includes(agr.status)) {
    throw new AccountingError(409, `Cannot verify contract in status "${agr.status}"`, 'INVALID_STATUS');
  }

  await tx.query(
    `UPDATE customer_agreements
        SET admin_verified_at = NOW(), admin_verified_by = $3, admin_verification_note = $4,
            last_activity_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, agreementId, actor.userId, note || null]
  );

  await appendAgreementAudit(tx, {
    companyId,
    agreementId,
    versionId: Number(agr.current_version_id),
    eventType: 'admin_verified',
    actorType: 'staff',
    actorUserId: actor.userId,
    documentSha256: agr.current_content_sha256,
    ipAddress,
    userAgent,
    metadata: { note: note || null },
  });

  await finalizeExecutionIfReady(tx, config, companyId, agreementId, baseUrl);
  return getAgreementDetail(tx, companyId, agreementId);
}

export async function submitInternalPartySignature(
  tx: Transaction,
  config: ServerConfig,
  companyId: number,
  actor: ActorContext,
  agreementId: number,
  partyType: 'supplier' | 'witness',
  input: {
    fullLegalName: string;
    positionTitle: string;
    signatureDataUrl: string;
    typedSignatureName: string;
    baseUrl?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
  }
) {
  const agrRes = await tx.query<any>(
    `SELECT * FROM customer_agreements WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, agreementId]
  );
  if (agrRes.rows.length === 0) throw new AccountingError(404, 'Contract not found', 'AGREEMENT_NOT_FOUND');
  const agr = agrRes.rows[0];
  if (['executed', 'terminated', 'superseded', 'expired'].includes(agr.status)) {
    throw new AccountingError(409, `Cannot sign contract in status "${agr.status}"`, 'INVALID_STATUS');
  }

  const versionId = Number(agr.current_version_id);
  const dup = await tx.query<{ id: number }>(
    `SELECT id FROM customer_agreement_signatories
      WHERE company_id = $1 AND agreement_id = $2 AND version_id = $3 AND party_type = $4 LIMIT 1`,
    [companyId, agreementId, versionId, partyType]
  );
  if (dup.rows.length > 0) {
    throw new AccountingError(409, `${partyType} signature is already recorded for this version`, 'ALREADY_SIGNED');
  }

  const validatedPng = validateSignaturePngDataUrl(input.signatureDataUrl);
  const fullLegalName = String(input.fullLegalName || '').trim();
  const positionTitle = String(input.positionTitle || '').trim();
  const typedSignatureName = String(input.typedSignatureName || '').trim();
  if (!fullLegalName || !positionTitle || !typedSignatureName) {
    throw new AccountingError(400, 'Legal name, position, and typed signature are required', 'MISSING_SIGNATORY_DETAILS');
  }

  const now = new Date();
  const signedAtUtc = now.toISOString();
  const signedAtLocal = formatMalawiLocalTime(now);
  const { browser, os } = parseUserAgent(input.userAgent);

  await tx.query(
    `INSERT INTO customer_agreement_signatories (
       company_id, agreement_id, version_id, party_type,
       full_legal_name, position_title, user_id,
       authority_confirmed, terms_accepted, esign_consent_accepted,
       signature_data_url, typed_signature_name,
       signed_at_utc, signed_at_local,
       ip_address, user_agent, browser_info, os_info,
       gps_permission_status, content_sha256
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,
       TRUE,TRUE,TRUE,
       $8,$9,$10::timestamptz,$11,$12,$13,$14,$15,'not_requested',$16
     )`,
    [
      companyId,
      agreementId,
      versionId,
      partyType,
      fullLegalName,
      positionTitle,
      actor.userId,
      validatedPng,
      typedSignatureName,
      signedAtUtc,
      signedAtLocal,
      input.ipAddress ? String(input.ipAddress).slice(0, 64) : null,
      input.userAgent ? String(input.userAgent).slice(0, 500) : null,
      browser,
      os,
      agr.current_content_sha256,
    ]
  );

  const col = partyType === 'supplier' ? 'supplier_signed_at' : 'witness_signed_at';
  await tx.query(
    `UPDATE customer_agreements SET ${col} = $3::timestamptz, last_activity_at = $3::timestamptz
      WHERE company_id = $1 AND id = $2`,
    [companyId, agreementId, signedAtUtc]
  );

  await appendAgreementAudit(tx, {
    companyId,
    agreementId,
    versionId,
    eventType: partyType === 'supplier' ? 'supplier_countersigned' : 'witness_signed',
    actorType: partyType === 'supplier' ? 'staff' : 'witness',
    actorUserId: actor.userId,
    documentSha256: agr.current_content_sha256,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
    metadata: { fullLegalName, positionTitle, signedAtUtc, signedAtLocal },
  });

  await finalizeExecutionIfReady(tx, config, companyId, agreementId, input.baseUrl);
  return getAgreementDetail(tx, companyId, agreementId);
}

export async function terminateAgreement(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  agreementId: number,
  reason: string,
  ipAddress?: string | null,
  userAgent?: string | null
) {
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    throw new AccountingError(400, 'A termination reason is required', 'TERMINATION_REASON_REQUIRED');
  }
  const agrRes = await tx.query<any>(
    `SELECT * FROM customer_agreements WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, agreementId]
  );
  if (agrRes.rows.length === 0) throw new AccountingError(404, 'Contract not found', 'AGREEMENT_NOT_FOUND');
  const agr = agrRes.rows[0];
  if (agr.status === 'terminated' || agr.status === 'superseded') {
    throw new AccountingError(409, `Contract is already "${agr.status}"`, 'INVALID_STATUS');
  }

  await tx.query(
    `UPDATE customer_agreements
        SET status = 'terminated', terminated_at = NOW(), terminated_by = $3,
            termination_reason = $4, last_activity_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [companyId, agreementId, actor.userId, cleanReason]
  );
  await tx.query(
    `UPDATE customer_agreement_signing_links
        SET revoked_at = NOW(), revoked_by = $3
      WHERE company_id = $1 AND agreement_id = $2 AND revoked_at IS NULL AND consumed_at IS NULL`,
    [companyId, agreementId, actor.userId]
  );

  await appendAgreementAudit(tx, {
    companyId,
    agreementId,
    versionId: Number(agr.current_version_id),
    eventType: 'agreement_terminated',
    actorType: 'staff',
    actorUserId: actor.userId,
    documentSha256: agr.current_content_sha256,
    ipAddress,
    userAgent,
    metadata: { reason: cleanReason },
  });

  await emitContractNotification(tx, {
    companyId,
    agreementId,
    customerId: Number(agr.customer_id),
    eventType: 'contract_terminated',
    title: `Contract terminated: ${agr.contract_reference}`,
    message: `Reason: ${cleanReason}`,
    priority: 'high',
    idempotencyKey: `contract_terminated:${agreementId}`,
  });

  return getAgreementDetail(tx, companyId, agreementId);
}

export async function amendOrRenewAgreement(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  agreementId: number,
  input: {
    mode: 'amend' | 'renew';
    reason: string;
    effectiveDate?: string | null;
    expiryDate?: string | null;
    latePaymentFeePct?: number | null;
    ipAddress?: string | null;
    userAgent?: string | null;
  }
) {
  const prevRes = await tx.query<any>(
    `SELECT * FROM customer_agreements WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, agreementId]
  );
  if (prevRes.rows.length === 0) throw new AccountingError(404, 'Contract not found', 'AGREEMENT_NOT_FOUND');
  const prev = prevRes.rows[0];
  if (prev.status === 'superseded') {
    throw new AccountingError(409, 'This contract has already been superseded', 'ALREADY_SUPERSEDED');
  }

  const nextAgr = await createAgreementFromCustomer(tx, companyId, actor, {
    customerId: Number(prev.customer_id),
    branchId: prev.branch_id ? Number(prev.branch_id) : null,
    templateId: Number(prev.template_id),
    templateVersionId: Number(prev.template_version_id),
    supplyArrangement: prev.supply_arrangement,
    effectiveDate: input.effectiveDate || new Date().toISOString().slice(0, 10),
    expiryDate: input.expiryDate ?? prev.expiry_date,
    estimatedValue: prev.estimated_value != null ? Number(prev.estimated_value) : null,
    latePaymentFeePct: input.latePaymentFeePct ?? null,
    requireSupplierCountersign: Boolean(prev.require_supplier_countersign),
    requireWitness: Boolean(prev.require_witness),
    requireOtpVerification: Boolean(prev.require_otp_verification),
    requireAdminVerification: Boolean(prev.require_admin_verification),
    gpsPolicy: prev.gps_policy,
    publicDiscloseCustomerName: Boolean(prev.public_disclose_customer_name),
    amendedFromId: agreementId,
    amendmentReason: `[${input.mode.toUpperCase()}] ${input.reason}`,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
  });

  if (prev.status !== 'terminated') {
    await tx.query(
      `UPDATE customer_agreements
          SET status = 'superseded', superseded_by_id = $3, last_activity_at = NOW()
        WHERE company_id = $1 AND id = $2`,
      [companyId, agreementId, nextAgr.id]
    );
    await appendAgreementAudit(tx, {
      companyId,
      agreementId,
      versionId: Number(prev.current_version_id),
      eventType: input.mode === 'renew' ? 'agreement_superseded_by_renewal' : 'agreement_superseded_by_amendment',
      actorType: 'staff',
      actorUserId: actor.userId,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
      metadata: { supersededById: nextAgr.id, reason: input.reason },
    });
  }

  return nextAgr;
}

export async function listAgreements(
  tx: Transaction,
  companyId: number,
  filters: {
    customerId?: number | null;
    status?: string | null;
    branchId?: number | null;
    allowedBranchIds?: number[] | null;
    search?: string | null;
  } = {}
) {
  const conds: string[] = ['a.company_id = $1'];
  const params: any[] = [companyId];
  let idx = 2;

  if (filters.customerId) {
    conds.push(`a.customer_id = $${idx++}`);
    params.push(filters.customerId);
  }
  if (filters.status && filters.status !== 'all') {
    conds.push(`a.status = $${idx++}`);
    params.push(filters.status);
  }
  if (filters.branchId) {
    conds.push(`a.branch_id = $${idx++}`);
    params.push(filters.branchId);
  }
  if (Array.isArray(filters.allowedBranchIds)) {
    if (filters.allowedBranchIds.length === 0) {
      conds.push(`1 = 0`);
    } else {
      conds.push(`(a.branch_id IS NULL OR a.branch_id = ANY($${idx++}::bigint[]))`);
      params.push(filters.allowedBranchIds);
    }
  }
  if (filters.search && filters.search.trim()) {
    conds.push(`(a.contract_reference ILIKE $${idx} OR c.company_name ILIKE $${idx} OR a.title ILIKE $${idx})`);
    params.push(`%${filters.search.trim()}%`);
    idx++;
  }

  const res = await tx.query<any>(
    `SELECT a.*, c.company_name AS customer_name, c.customer_type,
            cb.branch_name, t.name AS template_name, v.version_label,
            v.legal_review_flagged, v.late_payment_fee_pct::float8 AS late_payment_fee_pct
       FROM customer_agreements a
       JOIN customers c ON c.company_id = a.company_id AND c.id = a.customer_id
       LEFT JOIN customer_branches cb ON cb.company_id = a.company_id AND cb.id = a.branch_id
       JOIN customer_agreement_templates t ON t.company_id = a.company_id AND t.id = a.template_id
       LEFT JOIN customer_agreement_versions v ON v.company_id = a.company_id AND v.id = a.current_version_id
      WHERE ${conds.join(' AND ')}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT 200`,
    params
  );

  return res.rows.map(r => ({
    id: Number(r.id),
    customerId: Number(r.customer_id),
    customerName: r.customer_name,
    customerType: r.customer_type,
    branchId: r.branch_id ? Number(r.branch_id) : null,
    branchName: r.branch_name || null,
    contractReference: r.contract_reference,
    title: r.title,
    templateId: Number(r.template_id),
    templateName: r.template_name,
    versionLabel: r.version_label || 'v1.0',
    supplyArrangement: r.supply_arrangement,
    status: r.status as AgreementStatus,
    effectiveDate: r.effective_date ? String(r.effective_date).slice(0, 10) : null,
    expiryDate: r.expiry_date ? String(r.expiry_date).slice(0, 10) : null,
    latePaymentFeePct: r.late_payment_fee_pct != null ? Number(r.late_payment_fee_pct) : 25,
    legalReviewFlagged: Boolean(r.legal_review_flagged),
    customerSignedAt: r.customer_signed_at,
    supplierSignedAt: r.supplier_signed_at,
    witnessSignedAt: r.witness_signed_at,
    executedAt: r.executed_at,
    adminVerifiedAt: r.admin_verified_at,
    requireSupplierCountersign: Boolean(r.require_supplier_countersign),
    requireWitness: Boolean(r.require_witness),
    requireAdminVerification: Boolean(r.require_admin_verification),
    publicVerifyRef: r.public_verify_ref || null,
    executedAttachmentId: r.executed_attachment_id ? Number(r.executed_attachment_id) : null,
    lastActivityAt: r.last_activity_at,
    createdAt: r.created_at,
  }));
}

export async function getAgreementDetail(
  tx: Transaction,
  companyId: number,
  agreementId: number,
  baseUrl?: string | null
) {
  await refreshUnlockedAgreementDocument(tx, companyId, agreementId);
  const res = await tx.query<any>(
    `SELECT a.*, c.company_name AS customer_name, c.customer_type, c.phone AS customer_phone,
            c.email AS customer_email, c.billing_address AS customer_billing_address,
            cb.branch_name, t.name AS template_name,
            v.version_number, v.version_label, v.rendered_title, v.rendered_preamble,
            v.rendered_sections, v.populated_fields, v.late_payment_fee_pct::float8 AS late_payment_fee_pct,
            v.legal_review_flagged, v.content_sha256, v.is_locked
       FROM customer_agreements a
       JOIN customers c ON c.company_id = a.company_id AND c.id = a.customer_id
       LEFT JOIN customer_branches cb ON cb.company_id = a.company_id AND cb.id = a.branch_id
       JOIN customer_agreement_templates t ON t.company_id = a.company_id AND t.id = a.template_id
       LEFT JOIN customer_agreement_versions v ON v.company_id = a.company_id AND v.id = a.current_version_id
      WHERE a.company_id = $1 AND a.id = $2
      LIMIT 1`,
    [companyId, agreementId]
  );
  if (res.rows.length === 0) {
    throw new AccountingError(404, 'Customer agreement not found', 'AGREEMENT_NOT_FOUND');
  }
  const r = res.rows[0];

  const [sigsRes, linksRes, auditRes] = await Promise.all([
    tx.query<any>(
      `SELECT party_type, full_legal_name, position_title, signatory_role, role_other_description,
              institution_name, typed_signature_name, signature_data_url,
              signed_at_utc, signed_at_local, client_device_time, ip_address, browser_info, os_info,
              gps_latitude, gps_longitude, gps_accuracy_m, gps_permission_status, otp_verified_at
         FROM customer_agreement_signatories
        WHERE company_id = $1 AND agreement_id = $2 AND version_id = $3
        ORDER BY id ASC`,
      [companyId, agreementId, Number(r.current_version_id)]
    ),
    tx.query<any>(
      `SELECT id, recipient_phone, recipient_email, dispatch_channel, expires_at,
              opened_at, consumed_at, revoked_at, created_at
         FROM customer_agreement_signing_links
        WHERE company_id = $1 AND agreement_id = $2
        ORDER BY created_at DESC LIMIT 10`,
      [companyId, agreementId]
    ),
    tx.query<any>(
      `SELECT id, event_type, actor_type, actor_user_id, document_sha256, ip_address, metadata_json, created_at
         FROM customer_agreement_audit_events
        WHERE company_id = $1 AND agreement_id = $2
        ORDER BY created_at DESC, id DESC LIMIT 100`,
      [companyId, agreementId]
    ),
  ]);

  const verifyTok = decryptVerifyToken(r.public_verify_token_enc);
  return {
    id: Number(r.id),
    customerId: Number(r.customer_id),
    customerName: r.customer_name,
    customerType: r.customer_type,
    customerPhone: r.customer_phone || null,
    customerEmail: r.customer_email || null,
    branchId: r.branch_id ? Number(r.branch_id) : null,
    branchName: r.branch_name || null,
    templateId: Number(r.template_id),
    templateName: r.template_name,
    contractReference: r.contract_reference,
    title: r.rendered_title || r.title,
    versionLabel: r.version_label || 'v1.0',
    preamble: r.rendered_preamble || '',
    sections: r.rendered_sections || [],
    latePaymentFeePct: Number(r.late_payment_fee_pct ?? 25),
    legalReviewFlagged: Boolean(r.legal_review_flagged),
    contentSha256: r.content_sha256 || r.current_content_sha256,
    isLocked: Boolean(r.is_locked),
    supplyArrangement: r.supply_arrangement,
    status: r.status as AgreementStatus,
    effectiveDate: r.effective_date ? String(r.effective_date).slice(0, 10) : null,
    expiryDate: r.expiry_date ? String(r.expiry_date).slice(0, 10) : null,
    estimatedValue: r.estimated_value != null ? Number(r.estimated_value) : null,
    requireSupplierCountersign: Boolean(r.require_supplier_countersign),
    requireWitness: Boolean(r.require_witness),
    requireOtpVerification: Boolean(r.require_otp_verification),
    requireAdminVerification: Boolean(r.require_admin_verification),
    gpsPolicy: r.gps_policy as GpsPolicy,
    publicDiscloseCustomerName: Boolean(r.public_disclose_customer_name),
    adminVerifiedAt: r.admin_verified_at,
    adminVerificationNote: r.admin_verification_note || null,
    customerSignedAt: r.customer_signed_at,
    supplierSignedAt: r.supplier_signed_at,
    witnessSignedAt: r.witness_signed_at,
    executedAt: r.executed_at,
    executedPdfSha256: r.executed_pdf_sha256 || null,
    executedAttachmentId: r.executed_attachment_id ? Number(r.executed_attachment_id) : null,
    terminationReason: r.termination_reason || null,
    terminatedAt: r.terminated_at || null,
    amendedFromId: r.amended_from_id ? Number(r.amended_from_id) : null,
    supersededById: r.superseded_by_id ? Number(r.superseded_by_id) : null,
    publicVerifyRef: r.public_verify_ref || null,
    publicVerifyUrl:
      r.public_verify_ref && verifyTok
        ? buildPublicContractVerifyUrl(r.contract_reference, verifyTok, baseUrl)
        : null,
    signatories: sigsRes.rows.map(s => ({
      partyType: s.party_type,
      fullLegalName: s.full_legal_name,
      positionTitle: s.position_title,
      signatoryRole: s.signatory_role || null,
      roleOtherDescription: s.role_other_description || null,
      institutionName: s.institution_name || null,
      typedSignatureName: s.typed_signature_name,
      signatureDataUrl: s.signature_data_url,
      signedAtUtc: s.signed_at_utc,
      signedAtLocal: s.signed_at_local,
      clientDeviceTime: s.client_device_time || null,
      ipAddress: s.ip_address || null,
      browserInfo: s.browser_info || null,
      osInfo: s.os_info || null,
      gpsLatitude: s.gps_latitude != null ? Number(s.gps_latitude) : null,
      gpsLongitude: s.gps_longitude != null ? Number(s.gps_longitude) : null,
      gpsAccuracyM: s.gps_accuracy_m != null ? Number(s.gps_accuracy_m) : null,
      gpsPermissionStatus: s.gps_permission_status,
      otpVerifiedAt: s.otp_verified_at || null,
    })),
    signingLinks: linksRes.rows.map(l => ({
      id: Number(l.id),
      maskedPhone: maskPhone(l.recipient_phone),
      recipientEmail: l.recipient_email || null,
      dispatchChannel: l.dispatch_channel,
      expiresAt: l.expires_at,
      openedAt: l.opened_at,
      consumedAt: l.consumed_at,
      revokedAt: l.revoked_at,
      createdAt: l.created_at,
    })),
    auditEvents: auditRes.rows.map(e => ({
      id: Number(e.id),
      eventType: e.event_type,
      actorType: e.actor_type,
      actorUserId: e.actor_user_id ? Number(e.actor_user_id) : null,
      documentSha256: e.document_sha256 || null,
      ipAddress: e.ip_address || null,
      metadata: e.metadata_json || {},
      createdAt: e.created_at,
    })),
  };
}

export async function buildAgreementPdfRenderData(
  tx: Transaction,
  companyId: number,
  agreementId: number,
  baseUrl?: string | null
): Promise<AgreementPdfRenderData> {
  await refreshUnlockedAgreementDocument(tx, companyId, agreementId);
  const res = await tx.query<any>(
    `SELECT a.*, c.company_name AS customer_name, c.name AS customer_contact_name,
            c.billing_address, c.shipping_address,
            c.phone AS customer_phone, c.email AS customer_email,
            sd.name AS district_name, sd.region AS district_region, sz.name AS zone_name,
            cb.branch_name, cb.address AS branch_address, cb.phone AS branch_phone,
            comp.name AS supplier_trading_name, comp.legal_name AS supplier_legal_name,
            tv.subtitle, tv.header_tagline, tv.footer_contact_line,
            tv.legal_approval_status,
            v.version_label, v.rendered_title, v.rendered_preamble, v.rendered_sections,
            v.populated_fields, v.is_locked,
            v.late_payment_fee_pct::float8 AS late_payment_fee_pct, v.legal_review_flagged, v.content_sha256
       FROM customer_agreements a
       JOIN customers c ON c.company_id = a.company_id AND c.id = a.customer_id
       LEFT JOIN school_districts sd ON sd.company_id = c.company_id AND sd.id = c.district_id
       LEFT JOIN school_zones sz ON sz.company_id = c.company_id AND sz.id = c.zone_id
       LEFT JOIN customer_branches cb ON cb.company_id = a.company_id AND cb.id = a.branch_id
       JOIN companies comp ON comp.id = a.company_id
       JOIN customer_agreement_template_versions tv ON tv.company_id = a.company_id AND tv.id = a.template_version_id
       JOIN customer_agreement_versions v ON v.company_id = a.company_id AND v.id = a.current_version_id
      WHERE a.company_id = $1 AND a.id = $2
      LIMIT 1`,
    [companyId, agreementId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Agreement not found', 'AGREEMENT_NOT_FOUND');
  const r = res.rows[0];

  const sigsRes = await tx.query<any>(
    `SELECT party_type, full_legal_name, position_title, signatory_role, role_other_description,
            institution_name, typed_signature_name, signature_data_url,
            signed_at_utc, signed_at_local, otp_verified_at, gps_permission_status
       FROM customer_agreement_signatories
      WHERE company_id = $1 AND agreement_id = $2 AND version_id = $3
      ORDER BY id ASC`,
    [companyId, agreementId, Number(r.current_version_id)]
  );

  const signatories: AgreementPdfSignatory[] = sigsRes.rows.map(s => ({
    partyType: s.party_type,
    fullLegalName: s.full_legal_name,
    positionTitle: s.position_title,
    signatoryRole: s.signatory_role || null,
    roleOtherDescription: s.role_other_description || null,
    institutionName: s.institution_name || null,
    typedSignatureName: s.typed_signature_name,
    signatureDataUrl: s.signature_data_url,
    signedAtUtc: new Date(s.signed_at_utc).toISOString(),
    signedAtLocal: s.signed_at_local,
    otpVerifiedAt: s.otp_verified_at ? new Date(s.otp_verified_at).toISOString() : null,
    gpsPermissionStatus: s.gps_permission_status,
  }));

  const verifyTok = decryptVerifyToken(r.public_verify_token_enc);
  const publicVerifyUrl =
    r.public_verify_ref && verifyTok
      ? buildPublicContractVerifyUrl(r.contract_reference, verifyTok, baseUrl)
      : null;

  // Always load logo & live profiles from ERP DB. For locked/executed/signed
  // contracts, preserve the original populated_fields snapshot for supplier &
  // customer text fields so historical records never mutate silently.
  const liveCompany = await loadCompanyProfileForContract(tx, companyId);
  const snapshot: Record<string, any> =
    r.populated_fields && typeof r.populated_fields === 'object' ? r.populated_fields : {};
  const useSnapshotOnly =
    Boolean(r.is_locked) ||
    !['draft', 'pending_signature'].includes(String(r.status)) ||
    signatories.length > 0;

  const supplierName =
    (useSnapshotOnly ? cleanAddressField(snapshot.supplier_name) : null) ||
    liveCompany.supplierName;
  const supplierTradingName =
    (useSnapshotOnly ? cleanAddressField(snapshot.supplier_trading_name) : null) ||
    liveCompany.supplierTradingName ||
    supplierName;
  const supplierSlogan =
    (useSnapshotOnly ? cleanAddressField(snapshot.supplier_slogan) : null) ||
    liveCompany.supplierSlogan ||
    cleanAddressField(r.header_tagline);
  const supplierAddressLines = useSnapshotOnly
    ? formatStructuredAddressLines({
        physicalAddress:
          cleanAddressField(snapshot.supplier_physical_address) ||
          cleanAddressField(snapshot.supplier_address),
        postalAddress: cleanAddressField(snapshot.supplier_postal_address),
        cityStateZip: cleanAddressField(snapshot.supplier_city),
        district: cleanAddressField(snapshot.supplier_district),
        country: cleanAddressField(snapshot.supplier_country),
      })
    : liveCompany.supplierAddressLines;
  const supplierContactLines = useSnapshotOnly
    ? (() => {
        const structured = formatContactLines({
          phone: cleanAddressField(snapshot.supplier_phone),
          email: cleanAddressField(snapshot.supplier_email),
          website: cleanAddressField(snapshot.supplier_website),
        });
        if (structured.length > 0) return structured;
        return String(snapshot.supplier_contact || '')
          .split(/[\n|]+/)
          .map(cleanAddressField)
          .filter((l): l is string => Boolean(l));
      })()
    : liveCompany.supplierContactLines;
  const supplierWebsite = useSnapshotOnly
    ? cleanAddressField(snapshot.supplier_website)
    : liveCompany.supplierWebsite;

  let customerName: string;
  let branchName: string | null;
  let customerDistrict: string | null;
  let customerZone: string | null;
  let customerRegion: string | null;
  let customerAddressLines: string[];
  let customerContactLines: string[];

  if (useSnapshotOnly && (snapshot.school_name || snapshot.school_address)) {
    customerName =
      cleanAddressField(snapshot.school_name) ||
      cleanAddressField(r.customer_name) ||
      cleanAddressField(r.customer_contact_name) ||
      'Customer';
    branchName = cleanAddressField(snapshot.school_branch_name) || cleanAddressField(r.branch_name);
    customerDistrict = cleanAddressField(snapshot.school_district) || cleanAddressField(r.district_name);
    customerZone = cleanAddressField(snapshot.school_zone) || cleanAddressField(r.zone_name);
    customerRegion = cleanAddressField(snapshot.school_region) || cleanAddressField(r.district_region);
    customerAddressLines = formatStructuredAddressLines({
      physicalAddress:
        cleanAddressField(snapshot.school_physical_address) ||
        cleanAddressField(snapshot.school_address),
      postalAddress: cleanAddressField(snapshot.school_postal_address),
      district: customerDistrict,
      zone: customerZone,
      region: customerRegion,
    });
    const structuredCustContact = formatContactLines({
      phone: cleanAddressField(snapshot.school_phone),
      email: cleanAddressField(snapshot.school_email),
    });
    customerContactLines =
      structuredCustContact.length > 0
        ? structuredCustContact
        : String(snapshot.school_contact || '')
            .split(/[\n|]+/)
            .map(cleanAddressField)
            .filter((l): l is string => Boolean(l));
  } else {
    const liveCustomer = await loadCustomerProfileForContract(
      tx,
      companyId,
      Number(r.customer_id),
      r.branch_id ? Number(r.branch_id) : null
    );
    customerName = liveCustomer.customerName;
    branchName = liveCustomer.branchName;
    customerDistrict = liveCustomer.customerDistrict;
    customerZone = liveCustomer.customerZone;
    customerRegion = liveCustomer.customerRegion;
    customerAddressLines = liveCustomer.customerAddressLines;
    customerContactLines = liveCustomer.customerContactLines;
  }

  // Recompute content SHA-256 honestly; never claim verified merely because a QR exists.
  const recomputedSha256 = computeAgreementContentSha256({
    title: r.rendered_title,
    preamble: r.rendered_preamble,
    sections: Array.isArray(r.rendered_sections) ? r.rendered_sections : [],
    populatedFields: snapshot,
  });
  const isContentHashValid =
    recomputedSha256 === r.content_sha256 &&
    (!r.current_content_sha256 || recomputedSha256 === r.current_content_sha256);

  return {
    contractReference: r.contract_reference,
    status: r.status,
    versionLabel: r.version_label,
    title: r.rendered_title,
    subtitle: r.subtitle || PAYMENT_AGREEMENT_DEFAULT_SUBTITLE,
    headerTagline: supplierSlogan || null,
    footerContactLine: null,
    supplierName,
    supplierTradingName,
    supplierLogoDataUrl: liveCompany.supplierLogoDataUrl,
    supplierSlogan: supplierSlogan || null,
    supplierAddress: supplierAddressLines.join('\n'),
    supplierAddressLines,
    supplierContact: supplierContactLines.join('\n'),
    supplierContactLines,
    supplierWebsite,
    fontFamily: liveCompany.pdfFontFamily,
    bodyFontSize: liveCompany.pdfBodyFontSize,
    customerName,
    branchName,
    customerAddress: customerAddressLines.join('\n'),
    customerAddressLines,
    customerContact: customerContactLines.join(' | '),
    customerContactLines,
    customerDistrict,
    customerZone,
    customerRegion,
    preamble: r.rendered_preamble,
    sections: Array.isArray(r.rendered_sections) ? r.rendered_sections : [],
    effectiveDate: r.effective_date ? String(r.effective_date).slice(0, 10) : null,
    expiryDate: r.expiry_date ? String(r.expiry_date).slice(0, 10) : null,
    contentSha256: r.content_sha256,
    executedPdfSha256: r.executed_pdf_sha256 || null,
    latePaymentFeePct: Number(r.late_payment_fee_pct ?? 25),
    legalReviewFlagged: Boolean(r.legal_review_flagged),
    legalApprovalStatus: r.legal_approval_status || null,
    isLocked: Boolean(r.is_locked),
    isIntegrityVerified: r.status === 'executed' && isContentHashValid && Boolean(r.executed_pdf_sha256),
    adminVerifiedAt: r.admin_verified_at ? new Date(r.admin_verified_at).toISOString() : null,
    executedAtUtc: r.executed_at ? new Date(r.executed_at).toISOString() : null,
    executedAtLocal: r.executed_at ? formatMalawiLocalTime(new Date(r.executed_at)) : null,
    publicVerifyRef: r.public_verify_ref || null,
    publicVerifyUrl,
    requireSupplierCountersign: Boolean(r.require_supplier_countersign),
    requireWitness: Boolean(r.require_witness),
    signatories,
  };
}

export async function getAgreementPdfBuffer(
  tx: Transaction,
  config: ServerConfig,
  companyId: number,
  agreementId: number,
  baseUrl?: string | null
): Promise<{ buffer: Buffer; filename: string; isExecuted: boolean; sha256: string }> {
  const agrRes = await tx.query<any>(
    `SELECT contract_reference, status, executed_pdf_storage_key, executed_pdf_storage_kind, executed_pdf_sha256
       FROM customer_agreements WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, agreementId]
  );
  if (agrRes.rows.length === 0) throw new AccountingError(404, 'Contract not found', 'AGREEMENT_NOT_FOUND');
  const agr = agrRes.rows[0];

  if (agr.status === 'executed' && agr.executed_pdf_storage_key) {
    const existing = await loadCompanyFileBuffer({
      config,
      companyId,
      storageKey: agr.executed_pdf_storage_key,
      storageKind: agr.executed_pdf_storage_kind,
    });
    if (existing) {
      return {
        buffer: existing,
        filename: `${agr.contract_reference}-EXECUTED.pdf`,
        isExecuted: true,
        sha256: crypto.createHash('sha256').update(existing).digest('hex'),
      };
    }
  }

  const data = await buildAgreementPdfRenderData(tx, companyId, agreementId, baseUrl);
  const buffer = await generateCustomerAgreementPdfBuffer(data);
  return {
    buffer,
    filename: `${agr.contract_reference}-${agr.status === 'executed' ? 'EXECUTED' : 'DRAFT'}.pdf`,
    isExecuted: agr.status === 'executed',
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
  };
}

export async function verifyExecutedPdfIntegrity(
  tx: Transaction,
  config: ServerConfig,
  companyId: number,
  agreementId: number
) {
  const res = await tx.query<any>(
    `SELECT a.contract_reference, a.status, a.current_content_sha256,
            a.executed_pdf_storage_key, a.executed_pdf_storage_kind, a.executed_pdf_sha256,
            v.rendered_title, v.rendered_preamble, v.rendered_sections, v.populated_fields, v.content_sha256
       FROM customer_agreements a
       JOIN customer_agreement_versions v ON v.company_id = a.company_id AND v.id = a.current_version_id
      WHERE a.company_id = $1 AND a.id = $2 LIMIT 1`,
    [companyId, agreementId]
  );
  if (res.rows.length === 0) throw new AccountingError(404, 'Agreement not found', 'AGREEMENT_NOT_FOUND');
  const r = res.rows[0];

  const recomputedContentHash = computeAgreementContentSha256({
    title: r.rendered_title,
    preamble: r.rendered_preamble,
    sections: r.rendered_sections,
    populatedFields: r.populated_fields,
  });
  const contentIntact =
    recomputedContentHash === r.content_sha256 &&
    recomputedContentHash === r.current_content_sha256;

  let pdfIntact: boolean | null = null;
  let actualPdfHash: string | null = null;
  if (r.executed_pdf_storage_key && r.executed_pdf_sha256) {
    const buf = await loadCompanyFileBuffer({
      config,
      companyId,
      storageKey: r.executed_pdf_storage_key,
      storageKind: r.executed_pdf_storage_kind,
    });
    if (buf) {
      actualPdfHash = crypto.createHash('sha256').update(buf).digest('hex');
      pdfIntact = actualPdfHash === r.executed_pdf_sha256;
    } else {
      pdfIntact = false;
    }
  }

  return {
    contractReference: r.contract_reference,
    status: r.status,
    contentIntact,
    storedContentSha256: r.content_sha256,
    recomputedContentSha256: recomputedContentHash,
    pdfIntact,
    storedPdfSha256: r.executed_pdf_sha256 || null,
    actualPdfSha256: actualPdfHash,
    integrityStatus:
      !contentIntact || pdfIntact === false
        ? 'tampered_or_mismatch'
        : r.status === 'executed' && pdfIntact === true
        ? 'verified'
        : 'draft_unsealed',
  };
}

export async function verifyPublicContract(
  tx: Transaction,
  config: ServerConfig,
  contractRef: string,
  verifyToken: string
) {
  const cleanRef = String(contractRef || '').trim();
  const cleanTok = String(verifyToken || '').trim();
  if (!cleanRef || !cleanTok) {
    return { valid: false, verificationStatus: 'invalid_request' as const };
  }
  const tokHash = hashOpaqueToken(cleanTok);

  const res = await tx.query<any>(
    `SELECT a.id, a.company_id, a.current_version_id, a.contract_reference, a.contract_type, a.status,
            a.effective_date::text, a.expiry_date::text, a.executed_at,
            a.require_supplier_countersign, a.require_witness,
            a.public_disclose_customer_name, a.public_verify_ref,
            a.executed_pdf_storage_key, a.executed_pdf_storage_kind, a.executed_pdf_sha256,
            a.current_content_sha256,
            v.version_label, v.rendered_title, v.rendered_preamble, v.rendered_sections,
            v.populated_fields, v.content_sha256,
            c.company_name AS customer_name,
            comp.name AS company_name
       FROM customer_agreements a
       JOIN customer_agreement_versions v ON v.company_id = a.company_id AND v.id = a.current_version_id
       JOIN customers c ON c.company_id = a.company_id AND c.id = a.customer_id
       JOIN companies comp ON comp.id = a.company_id
      WHERE a.contract_reference = $1 AND a.public_verify_token_hash = $2
      LIMIT 1`,
    [cleanRef, tokHash]
  );

  if (res.rows.length === 0) {
    return { valid: false, verificationStatus: 'not_found' as const };
  }
  const r = res.rows[0];

  const recomputedContentHash = computeAgreementContentSha256({
    title: r.rendered_title,
    preamble: r.rendered_preamble,
    sections: r.rendered_sections,
    populatedFields: r.populated_fields,
  });
  let integrityStatus: 'verified' | 'mismatch' =
    recomputedContentHash === r.content_sha256 &&
    (!r.current_content_sha256 || recomputedContentHash === r.current_content_sha256)
      ? 'verified'
      : 'mismatch';

  if (integrityStatus === 'verified' && r.executed_pdf_storage_key && r.executed_pdf_sha256) {
    const buf = await loadCompanyFileBuffer({
      config,
      companyId: Number(r.company_id),
      storageKey: r.executed_pdf_storage_key,
      storageKind: r.executed_pdf_storage_kind,
    });
    if (buf) {
      const actual = crypto.createHash('sha256').update(buf).digest('hex');
      if (actual !== r.executed_pdf_sha256) integrityStatus = 'mismatch';
    } else {
      integrityStatus = 'mismatch';
    }
  }

  // Confirm required execution signatory records exist for executed contracts.
  let signaturesComplete = true;
  if (r.status === 'executed') {
    const sigRes = await tx.query<{ party_type: string }>(
      `SELECT party_type FROM customer_agreement_signatories
        WHERE company_id = $1 AND agreement_id = $2 AND version_id = $3`,
      [Number(r.company_id), Number(r.id), Number(r.current_version_id)]
    );
    const parties = new Set(sigRes.rows.map(s => s.party_type));
    const customerOk = parties.has('customer');
    const supplierOk = !r.require_supplier_countersign || parties.has('supplier');
    const witnessOk = !r.require_witness || parties.has('witness');
    signaturesComplete = customerOk && supplierOk && witnessOk;
    if (!signaturesComplete) {
      integrityStatus = 'mismatch';
    }
  }

  // Strictly minimal non-sensitive public projection:
  // NO phone, email, GPS, IP, OTP, device fingerprint, balance, or PDF download link.
  return {
    valid: r.status === 'executed' && integrityStatus === 'verified' && signaturesComplete,
    verificationStatus:
      integrityStatus === 'mismatch'
        ? ('integrity_mismatch' as const)
        : r.status === 'executed'
        ? ('authentic_executed' as const)
        : (String(r.status) as AgreementStatus),
    contractReference: r.contract_reference,
    documentType: 'Payment Agreement Contract',
    versionLabel: r.version_label,
    companyName: r.company_name,
    customerName: r.public_disclose_customer_name ? r.customer_name : 'Redacted by policy',
    status: r.status as AgreementStatus,
    integrityStatus,
    effectiveDate: r.effective_date ? String(r.effective_date).slice(0, 10) : null,
    expiryDate: r.expiry_date ? String(r.expiry_date).slice(0, 10) : null,
    executedAt: r.executed_at ? new Date(r.executed_at).toISOString() : null,
    verificationRef: r.public_verify_ref || null,
  };
}

export interface ContractComplianceResult {
  allowed: boolean;
  requiresContract: boolean;
  reason?: string;
  complianceStatus: 'not_required' | 'compliant_executed' | 'missing_contract' | 'contract_expired' | 'contract_terminated' | 'overridden';
  policyName?: string | null;
  activeAgreementId?: number | null;
  activeAgreementRef?: string | null;
}

export async function checkCustomerContractCompliance(
  tx: Transaction,
  companyId: number,
  customerId: number,
  options: {
    actionType: 'quote' | 'sales_order' | 'invoice' | 'cash_sale';
    supplyArrangement?: SupplyArrangement;
    branchId?: number | null;
    documentRef?: string | null;
    overrideReason?: string | null;
    actor?: ActorContext | null;
    canOverride?: boolean;
  }
): Promise<ContractComplianceResult> {
  // Check customer classification
  const custRes = await tx.query<{
    id: number;
    company_name: string;
    customer_type: string;
    customer_segment_id: number | null;
  }>(
    `SELECT id, company_name, customer_type, customer_segment_id
       FROM customers WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, customerId]
  );
  if (custRes.rows.length === 0) {
    return { allowed: true, requiresContract: false, complianceStatus: 'not_required' };
  }
  const customer = custRes.rows[0];

  const arrangement: SupplyArrangement =
    options.supplyArrangement ||
    (options.actionType === 'cash_sale'
      ? 'cash'
      : customer.customer_type === 'school'
      ? 'pay_forward_sig'
      : 'deferred_credit');

  const policy = await resolvePolicyForCustomer(tx, companyId, customer, arrangement);
  if (!policy || !policy.requires_executed_contract) {
    return { allowed: true, requiresContract: false, complianceStatus: 'not_required' };
  }

  // Ordinary cash sales are never blocked unless explicitly configured on policy
  if (options.actionType === 'cash_sale' && !policy.block_cash_sales) {
    return { allowed: true, requiresContract: false, complianceStatus: 'not_required', policyName: policy.policy_name };
  }
  if (options.actionType === 'quote' && !policy.block_quotes) {
    return { allowed: true, requiresContract: false, complianceStatus: 'not_required', policyName: policy.policy_name };
  }
  if (options.actionType === 'sales_order' && !policy.block_sales_orders) {
    return { allowed: true, requiresContract: false, complianceStatus: 'not_required', policyName: policy.policy_name };
  }
  if (options.actionType === 'invoice' && !policy.block_credit_invoices) {
    return { allowed: true, requiresContract: false, complianceStatus: 'not_required', policyName: policy.policy_name };
  }

  // Find latest executed non-expired contract strictly for THIS customer_id (department accounts stay separate!)
  const today = new Date().toISOString().slice(0, 10);
  const agrRes = await tx.query<any>(
    `SELECT id, contract_reference, status, expiry_date::text, branch_id
       FROM customer_agreements
      WHERE company_id = $1 AND customer_id = $2
        AND ($3::bigint IS NULL OR branch_id IS NULL OR branch_id = $3::bigint)
      ORDER BY
        CASE WHEN status = 'executed' AND (expiry_date IS NULL OR expiry_date >= $4::date) THEN 0
             WHEN status = 'executed' THEN 1
             ELSE 2 END,
        executed_at DESC NULLS LAST, id DESC
      LIMIT 1`,
    [companyId, customerId, options.branchId ?? null, today]
  );

  const latest = agrRes.rows[0] || null;
  if (
    latest &&
    latest.status === 'executed' &&
    (!latest.expiry_date || String(latest.expiry_date).slice(0, 10) >= today)
  ) {
    return {
      allowed: true,
      requiresContract: true,
      complianceStatus: 'compliant_executed',
      policyName: policy.policy_name,
      activeAgreementId: Number(latest.id),
      activeAgreementRef: latest.contract_reference,
    };
  }

  const complianceStatus: ContractComplianceResult['complianceStatus'] =
    latest?.status === 'terminated'
      ? 'contract_terminated'
      : latest?.status === 'executed'
      ? 'contract_expired'
      : 'missing_contract';

  const cleanOverride = String(options.overrideReason || '').trim();
  if (cleanOverride && options.canOverride && options.actor && options.actionType !== 'cash_sale') {
    await tx.query(
      `INSERT INTO customer_agreement_overrides (
         company_id, customer_id, branch_id, action_type, document_ref,
         reason, compliance_status, authorized_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        companyId,
        customerId,
        options.branchId ?? null,
        options.actionType,
        options.documentRef || null,
        cleanOverride,
        complianceStatus,
        options.actor.userId,
      ]
    );
    return {
      allowed: true,
      requiresContract: true,
      complianceStatus: 'overridden',
      policyName: policy.policy_name,
      activeAgreementId: latest ? Number(latest.id) : null,
      activeAgreementRef: latest?.contract_reference || null,
    };
  }

  const statusMsg =
    complianceStatus === 'contract_terminated'
      ? `The previous agreement (${latest.contract_reference}) was terminated.`
      : complianceStatus === 'contract_expired'
      ? `The agreement (${latest.contract_reference}) has expired.`
      : `No executed Payment Agreement Contract is on file for ${customer.company_name}.`;

  return {
    allowed: false,
    requiresContract: true,
    complianceStatus,
    policyName: policy.policy_name,
    activeAgreementId: latest ? Number(latest.id) : null,
    activeAgreementRef: latest?.contract_reference || null,
    reason: `Contract required under policy "${policy.policy_name}". ${statusMsg}`,
  };
}

export async function listOverrides(tx: Transaction, companyId: number) {
  const res = await tx.query<any>(
    `SELECT o.*, c.company_name AS customer_name, u.display_name AS authorized_by_name
       FROM customer_agreement_overrides o
       JOIN customers c ON c.company_id = o.company_id AND c.id = o.customer_id
       LEFT JOIN users u ON u.id = o.authorized_by
      WHERE o.company_id = $1
      ORDER BY o.created_at DESC LIMIT 200`,
    [companyId]
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    customerId: Number(r.customer_id),
    customerName: r.customer_name,
    branchId: r.branch_id ? Number(r.branch_id) : null,
    actionType: r.action_type,
    documentRef: r.document_ref || null,
    reason: r.reason,
    complianceStatus: r.compliance_status,
    authorizedBy: Number(r.authorized_by),
    authorizedByName: r.authorized_by_name || null,
    createdAt: r.created_at,
  }));
}
