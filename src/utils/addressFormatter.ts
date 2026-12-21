/**
 * @file addressFormatter.ts
 * @description Reusable address and contact formatting utility for ERP documents
 * and PDFs. Ensures only populated, non-placeholder fields are emitted with no
 * blank lines, duplicates, or fabricated fallbacks.
 */

export interface StructuredAddressInput {
  physicalAddress?: string | null;
  postalAddress?: string | null;
  city?: string | null;
  cityStateZip?: string | null;
  district?: string | null;
  zone?: string | null;
  region?: string | null;
  country?: string | null;
}

export interface StructuredContactInput {
  phone?: string | null;
  email?: string | null;
  website?: string | null;
}

const PLACEHOLDER_VALUES = new Set([
  '',
  'null',
  'undefined',
  'n/a',
  'na',
  'none',
  'nil',
  '-',
  '--',
  '—',
  'tbd',
  'tbc',
  'to be confirmed',
  'address to be confirmed',
  'contact to be confirmed',
]);

/**
 * Normalizes a single text field, returning `null` if it is blank, nullish,
 * or a known placeholder token.
 */
export function cleanAddressField(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const normalized = String(value)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!normalized) return null;
  if (PLACEHOLDER_VALUES.has(normalized.toLowerCase())) return null;
  return normalized;
}

function splitNonEmptyLines(value: unknown): string[] {
  const cleaned = cleanAddressField(value);
  if (!cleaned) return [];
  return cleaned
    .split('\n')
    .map(line => cleanAddressField(line))
    .filter((line): line is string => Boolean(line));
}

function normalizeForDedup(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function isAlreadyIncluded(existingLines: string[], candidate: string, strictSegment = false): boolean {
  const normCandidate = normalizeForDedup(candidate);
  if (!normCandidate) return true;
  return existingLines.some(line => {
    const normLine = normalizeForDedup(line);
    if (normLine === normCandidate) return true;
    if (!strictSegment) return normLine.includes(normCandidate);
    // For district/city/country, only skip if the existing line explicitly names it
    // as a standalone line or comma-delimited address segment (not inside a road name).
    const segments = line.split(/[,;\n]+/).map(s => normalizeForDedup(s));
    return segments.some(seg => seg === normCandidate || seg === `${normCandidate} district`);
  });
}

function formatPostalLine(rawPostal: string): string {
  const trimmed = rawPostal.trim();
  if (/^p\.?\s*o\.?\s*box\b/i.test(trimmed) || /^postal\s*:/i.test(trimmed) || /^private\s+bag\b/i.test(trimmed) || /^p\/bag\b/i.test(trimmed)) {
    return trimmed;
  }
  return trimmed;
}

/**
 * Formats a structured address into clean, ordered, non-empty, deduplicated
 * display lines suitable for wrapping in PDF panels and letterheads.
 *
 * Order:
 * 1. Physical address line(s)
 * 2. Postal address line(s) (only if provided and distinct from physical address)
 * 3. City / town / state / postal code line
 * 4. District / zone / region line
 * 5. Country
 */
export function formatStructuredAddressLines(input: StructuredAddressInput | null | undefined): string[] {
  if (!input) return [];
  const lines: string[] = [];

  for (const line of splitNonEmptyLines(input.physicalAddress)) {
    if (!isAlreadyIncluded(lines, line)) {
      lines.push(line);
    }
  }

  for (const line of splitNonEmptyLines(input.postalAddress)) {
    const formatted = formatPostalLine(line);
    if (!isAlreadyIncluded(lines, formatted)) {
      lines.push(formatted);
    }
  }

  const localityParts: string[] = [];
  const cityOrCombo = cleanAddressField(input.cityStateZip) || cleanAddressField(input.city);
  if (cityOrCombo && !isAlreadyIncluded(lines, cityOrCombo, true)) {
    localityParts.push(cityOrCombo);
  }
  if (localityParts.length > 0) {
    lines.push(localityParts.join(', '));
  }

  const adminParts: string[] = [];
  const district = cleanAddressField(input.district);
  if (district && !isAlreadyIncluded(lines, district, true)) {
    adminParts.push(/district$/i.test(district) ? district : `${district} District`);
  }
  const zone = cleanAddressField(input.zone);
  if (zone && !isAlreadyIncluded(lines, zone, true) && !adminParts.some(p => normalizeForDedup(p).includes(normalizeForDedup(zone)))) {
    adminParts.push(zone);
  }
  const region = cleanAddressField(input.region);
  if (region && !isAlreadyIncluded(lines, region, true) && !adminParts.some(p => normalizeForDedup(p).includes(normalizeForDedup(region)))) {
    adminParts.push(region);
  }
  if (adminParts.length > 0) {
    lines.push(adminParts.join(', '));
  }

  const country = cleanAddressField(input.country);
  if (country && !isAlreadyIncluded(lines, country, true)) {
    lines.push(country);
  }

  return lines;
}

/**
 * Joins formatted address lines using the specified separator (`\n` by default).
 */
export function formatStructuredAddress(
  input: StructuredAddressInput | null | undefined,
  separator = '\n'
): string {
  return formatStructuredAddressLines(input).join(separator);
}

/**
 * Formats contact information into clean non-empty lines.
 */
export function formatContactLines(input: StructuredContactInput | null | undefined): string[] {
  if (!input) return [];
  const lines: string[] = [];

  const phone = cleanAddressField(input.phone);
  if (phone) {
    lines.push(/^tel\b|^phone\b/i.test(phone) ? phone : `Tel: ${phone}`);
  }

  const email = cleanAddressField(input.email);
  if (email) {
    lines.push(email);
  }

  const website = cleanAddressField(input.website);
  if (website) {
    lines.push(website.replace(/^https?:\/\//i, '').replace(/\/+$/, ''));
  }

  return lines;
}

/**
 * Joins formatted contact fields inline (` | ` by default).
 */
export function formatContactInline(
  input: StructuredContactInput | null | undefined,
  separator = ' | '
): string {
  return formatContactLines(input).join(separator);
}

/**
 * Formats a party block for contract preambles without printing empty labels.
 */
export function formatPartyPreambleLines(params: {
  name: string;
  roleLabel: string;
  address?: StructuredAddressInput | null;
  contact?: StructuredContactInput | null;
}): string {
  const lines: string[] = [`${params.name} (Hereinafter referred to as "${params.roleLabel}")`];
  const addr = formatStructuredAddress(params.address, ', ');
  if (addr) lines.push(`Address: ${addr}`);
  const contact = formatContactInline(params.contact, ' | ');
  if (contact) lines.push(`Contact: ${contact}`);
  return lines.join('\n');
}
