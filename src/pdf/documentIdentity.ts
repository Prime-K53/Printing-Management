import type { CompanyConfig } from './stubs/types';

const clean = (value: unknown): string => String(value ?? '').trim();

export const firstNonEmpty = (...values: unknown[]): string => {
  for (const v of values) {
    const s = clean(v);
    if (s) return s;
  }
  return '';
};

export interface ResolvedIssuerIdentity {
  companyName: string;
  legalName: string;
  taxId: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  currency: string;
}

const normalizeCurrencySymbol = (value: string): string => {
  const trimmed = clean(value);
  return trimmed.toUpperCase() === 'MWK' ? 'K' : trimmed;
};

/**
 * Resolve issuer identity purely from authoritative company configuration
 * (and optional document-embedded company snapshot). Never invents or hardcodes
 * assumed trading names, physical addresses, phone numbers, or tax numbers.
 */
export const resolveIssuerIdentity = (
  config?: CompanyConfig | null,
  docSnapshot?: Record<string, any> | null,
): ResolvedIssuerIdentity => {
  const c = (config || {}) as Record<string, any>;
  const snap = (docSnapshot?.companyInfo || docSnapshot?.company || {}) as Record<string, any>;

  const companyName = firstNonEmpty(
    c.companyName,
    c.name,
    snap.name,
    snap.companyName,
  );
  const legalName = firstNonEmpty(
    c.legalName,
    c.legal_name,
    snap.legalName,
  );
  const taxId = firstNonEmpty(
    c.ein,
    c.taxId,
    c.tax_id_ein,
    c.tin,
    snap.ein,
    snap.taxId,
  );

  const addressParts = [
    firstNonEmpty(c.addressLine1, c.address, snap.address),
    firstNonEmpty(c.cityStateZip, c.city, snap.cityStateZip),
    firstNonEmpty(c.country),
  ].filter(Boolean);
  const dedupedAddress: string[] = [];
  for (const part of addressParts) {
    const lower = part.toLowerCase();
    if (!dedupedAddress.some(existing => existing.toLowerCase().includes(lower))) {
      dedupedAddress.push(part);
    }
  }
  const address = dedupedAddress.join(', ');

  const rawPhone = firstNonEmpty(c.phone, snap.phone);
  const formattedPhone = rawPhone.replace(
    /(\+265\s?\d{3}\s?\d{3}\s?\d{3})(?=\+265)/g,
    '$1 | ',
  );
  const email = firstNonEmpty(c.email, snap.email);
  const website = firstNonEmpty(c.website, c.companyWebsite, snap.website);
  const currency = normalizeCurrencySymbol(
    firstNonEmpty(
      c.currencySymbol,
      c.baseCurrency,
      snap.currency,
      'K',
    ),
  );

  return {
    companyName,
    legalName: legalName && legalName !== companyName ? legalName : '',
    taxId,
    address,
    phone: formattedPhone || rawPhone,
    email,
    website,
    currency,
  };
};

/**
 * Build an issuer footer contact string strictly from configured company fields.
 * Never falls back to hardcoded addresses or phone numbers.
 */
export const buildConfiguredFooterContactLine = (
  config?: CompanyConfig | null,
  docSnapshot?: Record<string, any> | null,
): string => {
  const issuer = resolveIssuerIdentity(config, docSnapshot);
  const parts: string[] = [];
  if (issuer.companyName) parts.push(issuer.companyName);
  if (issuer.address) parts.push(issuer.address);
  if (issuer.phone) parts.push(`Phone ${issuer.phone}`);
  if (issuer.email) parts.push(issuer.email);
  return parts.join(', ');
};

/**
 * Resolve document-level currency before falling back to configured company
 * default currency, preserving historical document currency integrity.
 */
export const resolveDocumentCurrency = (
  data: Record<string, any> | null | undefined,
  config?: CompanyConfig | null,
): string =>
  normalizeCurrencySymbol(
    firstNonEmpty(
      data?.currency,
      data?.currencyCode,
      data?.currency_code,
      config?.currencySymbol,
      config?.baseCurrency,
      'K',
    ),
  );

export interface ResolvedRecipientIdentity {
  name: string;
  departmentLabel: string;
  parentSchoolLabel: string;
  address: string;
  phone: string;
  email: string;
  taxId: string;
  accountCode: string;
}

/**
 * Resolve recipient/counterparty identity strictly from recipient fields.
 * Never copies issuer company contact fields when recipient fields are empty.
 * Preserves school parent + department account relationship.
 */
export const resolveRecipientIdentity = (
  data: Record<string, any> | null | undefined,
): ResolvedRecipientIdentity => {
  const d = (data || {}) as Record<string, any>;
  const cp = (d.counterparty && typeof d.counterparty === 'object' ? d.counterparty : {}) as Record<string, any>;
  const billTo = (d.billTo && typeof d.billTo === 'object' ? d.billTo : {}) as Record<string, any>;

  const rawName = firstNonEmpty(
    d.clientName,
    d.customerName,
    d.supplierName,
    d.vendorName,
    d.schoolName,
    cp.name,
    billTo.name,
  );
  const departmentName = firstNonEmpty(
    d.departmentName,
    cp.departmentName,
    d.branchLabel && d.branchLabel !== 'Main' ? d.branchLabel : '',
  );
  const departmentCode = firstNonEmpty(d.departmentCode, cp.departmentCode);
  const parentSchoolName = firstNonEmpty(
    d.parentSchoolName,
    cp.parentSchoolName,
    d.parentCustomerName,
  );

  // If this is a departmental account and a parent school exists, keep the
  // department as the primary billed account and record the parent institution separately.
  const name = departmentName && departmentName.toLowerCase() !== rawName.toLowerCase()
    ? rawName
    : rawName;

  const departmentLabel = departmentCode
    ? `${departmentName || name} (${departmentCode})`
    : departmentName;
  const parentSchoolLabel =
    parentSchoolName && parentSchoolName.toLowerCase() !== name.toLowerCase()
      ? parentSchoolName
      : '';

  // Note: data.address / data.phone / data.email belong exclusively to the recipient on PrimeDocData.
  // Never fall back to config.address / config.phone / config.email here.
  const address = firstNonEmpty(
    d.customerAddress,
    d.billingAddress,
    cp.address,
    billTo.address,
    d.address,
  );
  const phone = firstNonEmpty(
    d.customerPhone,
    d.vendorPhone,
    cp.phone,
    billTo.phone,
    d.phone,
  );
  const email = firstNonEmpty(
    d.customerEmail,
    d.vendorEmail,
    cp.email,
    billTo.email,
    d.email,
  );
  const taxId = firstNonEmpty(
    d.customerTaxId,
    d.vendorTaxId,
    d.taxId,
    cp.taxId,
  );
  const accountCode = firstNonEmpty(
    d.customerCode,
    d.vendorCode,
    d.accountNumber,
    cp.accountCode,
  );

  return {
    name,
    departmentLabel,
    parentSchoolLabel,
    address,
    phone,
    email,
    taxId,
    accountCode,
  };
};

const BASE32_SAFE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Derive the public integrity checksum shown on the verification page from
 * the hex document hash (12-char Base32-style code). Single source of truth
 * shared by the verify page and the printed document fingerprint so the two
 * can never drift apart.
 */
export const formatIntegrityChecksum = (
  documentHash: string | null | undefined,
  integrityStatus: string | null | undefined,
): string => {
  if (integrityStatus === 'unavailable') return 'Unavailable';
  if (integrityStatus === 'mismatch') return 'Mismatch';
  const raw = String(documentHash || '').trim().replace(/^0x/i, '');
  if (!raw) {
    return integrityStatus === 'verified' ? 'Verified' : 'Not recorded';
  }
  const cleanHex = raw.replace(/[^0-9a-fA-F]/g, '');
  if (cleanHex.length < 16) {
    return integrityStatus === 'verified' ? 'Verified' : 'Recorded';
  }
  let out = '';
  for (let i = 0; i < 12; i++) {
    const pair = cleanHex.slice((i * 2) % cleanHex.length, ((i * 2) % cleanHex.length) + 2);
    const val = Number.parseInt(pair.padEnd(2, '0'), 16);
    out += BASE32_SAFE_ALPHABET[val % BASE32_SAFE_ALPHABET.length];
  }
  return out;
};

/**
 * Short printed fingerprint: the first 8 characters of the verify-page
 * integrity checksum, grouped 4·4 (e.g. "9A3F·C71B").
 */
export const formatDocumentFingerprint = (
  documentHash: string | null | undefined,
  integrityStatus: string | null | undefined = 'verified',
): string => {
  const checksum = formatIntegrityChecksum(documentHash, integrityStatus);
  return /^[A-Z2-7]{12}$/.test(checksum)
    ? `${checksum.slice(0, 4)}·${checksum.slice(4, 8)}`
    : checksum;
};

/**
 * 12-character public verification code grouped 4-4-4 (e.g. "K7M2-Q9XA-4TRB"),
 * derived from the same checksum used on the public verification certificate.
 */
export const formatVerificationCode = (
  documentHash: string | null | undefined,
  integrityStatus: string | null | undefined = 'verified',
): string => {
  const raw = String(documentHash || '').trim();
  if (!raw) return '';
  const checksum = formatIntegrityChecksum(raw, integrityStatus);
  return /^[A-Z2-7]{12}$/.test(checksum)
    ? `${checksum.slice(0, 4)}-${checksum.slice(4, 8)}-${checksum.slice(8, 12)}`
    : '';
};

/**
 * Compact hex fingerprint preview (e.g. "7F3A 91C2" — first two groups only)
 * for the security footer.
 */
export const formatFingerprintSummary = (
  documentHash: string | null | undefined,
): string => {
  const raw = String(documentHash || '').trim().replace(/^0x/i, '');
  if (!raw) return '';
  const cleanHex = raw.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (cleanHex.length >= 8) {
    return `${cleanHex.slice(0, 4)} ${cleanHex.slice(4, 8)}`;
  }
  const fallback = formatDocumentFingerprint(raw, 'verified');
  return fallback && fallback !== 'Verified' ? fallback : '';
};

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/**
 * Format an ISO timestamp or date string for the security footer
 * (e.g. "14 Dec 2026 09:42", or "14 Dec 2026" when date-only).
 */
export const formatSealedTimestamp = (value?: string | null): string => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const [y, m, d] = raw.split('-').map(Number);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(d).padStart(2, '0')} ${SHORT_MONTHS[m - 1]} ${y}`;
    }
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  // Format in the viewer's local timezone: UTC getters printed the UTC
  // clock (e.g. 09:42 for an 11:42 CAT seal) while the date stayed correct.
  const day = String(parsed.getDate()).padStart(2, '0');
  const month = SHORT_MONTHS[parsed.getMonth()];
  const year = parsed.getFullYear();
  const hours = String(parsed.getHours()).padStart(2, '0');
  const mins = String(parsed.getMinutes()).padStart(2, '0');
  return `${day} ${month} ${year} ${hours}:${mins}`;
};

export const toFiniteMoney = (value: unknown, fallback = 0): number => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string') {
    const parsed = Number(value.replace(/[^0-9.-]/g, ''));
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
};

export const formatMoneyAmount = (value: unknown): string =>
  toFiniteMoney(value, 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

export const formatRateLabel = (rate: unknown): string => {
  const num = toFiniteMoney(rate, 0);
  if (num <= 0) return '';
  const pct = num > 1 ? num : num * 100;
  return `${Number(pct.toFixed(2))}%`;
};
