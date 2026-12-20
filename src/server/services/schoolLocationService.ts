import { Transaction } from '@electric-sql/pglite';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import { writeAuditLog } from '../audit.ts';

export interface SchoolDistrictDto {
  id: number;
  code: string;
  name: string;
  region: string | null;
  notes: string | null;
  isActive: boolean;
  zoneCount: number;
  schoolCount: number;
  batchReferenceCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SchoolZoneDto {
  id: number;
  districtId: number;
  districtCode: string;
  districtName: string;
  code: string;
  name: string;
  notes: string | null;
  isActive: boolean;
  schoolCount: number;
  batchReferenceCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface IncompleteSchoolDto {
  id: number;
  customerCode: string;
  companyName: string;
  name: string;
  accountRole: string;
  phone: string;
  email: string;
  districtId: number | null;
  districtName: string | null;
  zoneId: number | null;
  zoneName: string | null;
  locationVerifiedAt: string | null;
  openInvoiceCount: number;
  balance: number;
}

export interface LocationAuditDto {
  id: number;
  customerId: number;
  schoolName: string;
  previousDistrictId: number | null;
  previousDistrictName: string | null;
  newDistrictId: number | null;
  newDistrictName: string | null;
  previousZoneId: number | null;
  previousZoneName: string | null;
  newZoneId: number | null;
  newZoneName: string | null;
  action: string;
  reason: string | null;
  actorUsername: string | null;
  createdAt: string;
}

function normalizeCode(raw: unknown, fallbackPrefix: string): string {
  const cleaned = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '-');
  if (!cleaned) {
    throw new AccountingError(400, `${fallbackPrefix} code is required`, 'INVALID_LOCATION_CODE');
  }
  return cleaned.slice(0, 32);
}

function normalizeName(raw: unknown, label: string): string {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned) {
    throw new AccountingError(400, `${label} name is required`, 'INVALID_LOCATION_NAME');
  }
  return cleaned.slice(0, 120);
}

function toOptionalPositiveInt(value: unknown, fieldName: string): number | null {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new AccountingError(400, `Invalid ${fieldName}`, 'INVALID_LOCATION_ID');
  }
  return num;
}

export async function listDistricts(
  tx: Transaction,
  companyId: number,
  includeInactive = true
): Promise<SchoolDistrictDto[]> {
  const res = await tx.query<any>(
    `SELECT d.id, d.code, d.name, d.region, d.notes, d.is_active, d.created_at, d.updated_at,
            (SELECT COUNT(*)::int FROM school_zones z WHERE z.company_id = d.company_id AND z.district_id = d.id) AS zone_count,
            (SELECT COUNT(*)::int FROM customers c WHERE c.company_id = d.company_id AND c.district_id = d.id) AS school_count,
            (
              (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_zones bz WHERE bz.company_id = d.company_id AND bz.district_id = d.id) +
              (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_schools bs WHERE bs.company_id = d.company_id AND bs.snapshot_district_id = d.id)
            ) AS batch_ref_count
       FROM school_districts d
      WHERE d.company_id = $1
        ${includeInactive ? '' : 'AND d.is_active = TRUE'}
      ORDER BY LOWER(d.name) ASC, d.id ASC`,
    [companyId]
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    code: r.code,
    name: r.name,
    region: r.region ?? null,
    notes: r.notes ?? null,
    isActive: Boolean(r.is_active),
    zoneCount: Number(r.zone_count ?? 0),
    schoolCount: Number(r.school_count ?? 0),
    batchReferenceCount: Number(r.batch_ref_count ?? 0),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

export async function createDistrict(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { code?: string; name: string; region?: string | null; notes?: string | null }
): Promise<SchoolDistrictDto> {
  const name = normalizeName(input.name, 'District');
  const code = normalizeCode(input.code || name, 'District');
  const region = input.region ? String(input.region).trim().slice(0, 64) : null;
  const notes = input.notes ? String(input.notes).trim() : null;

  const dup = await tx.query<{ id: number }>(
    `SELECT id FROM school_districts
      WHERE company_id = $1 AND (LOWER(code) = LOWER($2) OR LOWER(name) = LOWER($3))
      LIMIT 1`,
    [companyId, code, name]
  );
  if (dup.rows.length > 0) {
    throw new AccountingError(
      409,
      `A district with code "${code}" or name "${name}" already exists.`,
      'DUPLICATE_DISTRICT'
    );
  }

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO school_districts (company_id, code, name, region, notes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [companyId, code, name, region, notes, actor.userId ?? null]
  );
  const id = Number(ins.rows[0].id);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SCHOOL_DISTRICT_CREATED',
    tableName: 'school_districts',
    recordId: id,
    newValues: { code, name, region, notes },
  });

  const rows = await listDistricts(tx, companyId, true);
  return rows.find(d => d.id === id)!;
}

export async function updateDistrict(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  districtId: number,
  input: { code?: string; name?: string; region?: string | null; notes?: string | null; isActive?: boolean }
): Promise<SchoolDistrictDto> {
  const cur = await tx.query<any>(
    `SELECT * FROM school_districts WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, districtId]
  );
  if (cur.rows.length === 0) {
    throw new AccountingError(404, 'District not found', 'DISTRICT_NOT_FOUND');
  }
  const row = cur.rows[0];
  const nextCode = input.code !== undefined ? normalizeCode(input.code, 'District') : row.code;
  const nextName = input.name !== undefined ? normalizeName(input.name, 'District') : row.name;
  const nextRegion = input.region !== undefined ? (input.region ? String(input.region).trim().slice(0, 64) : null) : row.region;
  const nextNotes = input.notes !== undefined ? (input.notes ? String(input.notes).trim() : null) : row.notes;
  const nextActive = input.isActive !== undefined ? Boolean(input.isActive) : Boolean(row.is_active);

  const dup = await tx.query<{ id: number }>(
    `SELECT id FROM school_districts
      WHERE company_id = $1 AND id <> $2 AND (LOWER(code) = LOWER($3) OR LOWER(name) = LOWER($4))
      LIMIT 1`,
    [companyId, districtId, nextCode, nextName]
  );
  if (dup.rows.length > 0) {
    throw new AccountingError(409, 'Another district already uses that code or name.', 'DUPLICATE_DISTRICT');
  }

  await tx.query(
    `UPDATE school_districts
        SET code = $3, name = $4, region = $5, notes = $6, is_active = $7
      WHERE company_id = $1 AND id = $2`,
    [companyId, districtId, nextCode, nextName, nextRegion, nextNotes, nextActive]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SCHOOL_DISTRICT_UPDATED',
    tableName: 'school_districts',
    recordId: districtId,
    oldValues: { code: row.code, name: row.name, region: row.region, isActive: row.is_active },
    newValues: { code: nextCode, name: nextName, region: nextRegion, isActive: nextActive },
  });

  const rows = await listDistricts(tx, companyId, true);
  return rows.find(d => d.id === districtId)!;
}

export async function deleteDistrict(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  districtId: number
): Promise<void> {
  const cur = await tx.query<any>(
    `SELECT * FROM school_districts WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, districtId]
  );
  if (cur.rows.length === 0) {
    throw new AccountingError(404, 'District not found', 'DISTRICT_NOT_FOUND');
  }
  const refs = await tx.query<{
    zones: number;
    schools: number;
    batch_zones: number;
    batch_schools: number;
  }>(
    `SELECT
       (SELECT COUNT(*)::int FROM school_zones WHERE company_id = $1 AND district_id = $2) AS zones,
       (SELECT COUNT(*)::int FROM customers WHERE company_id = $1 AND district_id = $2) AS schools,
       (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_zones WHERE company_id = $1 AND district_id = $2) AS batch_zones,
       (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_schools WHERE company_id = $1 AND snapshot_district_id = $2) AS batch_schools`,
    [companyId, districtId]
  );
  const r = refs.rows[0];
  if (r.schools > 0 || r.batch_zones > 0 || r.batch_schools > 0 || r.zones > 0) {
    throw new AccountingError(
      409,
      `Cannot delete district "${cur.rows[0].name}": referenced by ${r.zones} zone(s), ${r.schools} school(s), and ${r.batch_zones + r.batch_schools} historical SIG receipt record(s). Deactivate it instead.`,
      'DISTRICT_IN_USE'
    );
  }
  await tx.query(`DELETE FROM school_districts WHERE company_id = $1 AND id = $2`, [companyId, districtId]);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SCHOOL_DISTRICT_DELETED',
    tableName: 'school_districts',
    recordId: districtId,
    oldValues: { code: cur.rows[0].code, name: cur.rows[0].name },
  });
}

export async function listZones(
  tx: Transaction,
  companyId: number,
  options: { districtId?: number | null; includeInactive?: boolean } = {}
): Promise<SchoolZoneDto[]> {
  const conds = ['z.company_id = $1'];
  const params: unknown[] = [companyId];
  let idx = 2;
  if (options.districtId) {
    conds.push(`z.district_id = $${idx++}`);
    params.push(options.districtId);
  }
  if (!options.includeInactive) {
    conds.push('z.is_active = TRUE');
  }
  const res = await tx.query<any>(
    `SELECT z.id, z.district_id, d.code AS district_code, d.name AS district_name,
            z.code, z.name, z.notes, z.is_active, z.created_at, z.updated_at,
            (SELECT COUNT(*)::int FROM customers c WHERE c.company_id = z.company_id AND c.zone_id = z.id) AS school_count,
            (
              (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_zones bz WHERE bz.company_id = z.company_id AND bz.zone_id = z.id) +
              (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_schools bs WHERE bs.company_id = z.company_id AND bs.snapshot_zone_id = z.id)
            ) AS batch_ref_count
       FROM school_zones z
       JOIN school_districts d ON d.company_id = z.company_id AND d.id = z.district_id
      WHERE ${conds.join(' AND ')}
      ORDER BY LOWER(d.name) ASC, LOWER(z.name) ASC, z.id ASC`,
    params
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    districtId: Number(r.district_id),
    districtCode: r.district_code,
    districtName: r.district_name,
    code: r.code,
    name: r.name,
    notes: r.notes ?? null,
    isActive: Boolean(r.is_active),
    schoolCount: Number(r.school_count ?? 0),
    batchReferenceCount: Number(r.batch_ref_count ?? 0),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

export async function createZone(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: { districtId: number; code?: string; name: string; notes?: string | null }
): Promise<SchoolZoneDto> {
  const districtId = toOptionalPositiveInt(input.districtId, 'districtId');
  if (!districtId) {
    throw new AccountingError(400, 'District is required for a zone', 'DISTRICT_REQUIRED');
  }
  const distChk = await tx.query<{ id: number; name: string }>(
    `SELECT id, name FROM school_districts WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, districtId]
  );
  if (distChk.rows.length === 0) {
    throw new AccountingError(404, 'Selected district not found', 'DISTRICT_NOT_FOUND');
  }

  const name = normalizeName(input.name, 'Zone');
  const code = normalizeCode(input.code || name, 'Zone');
  const notes = input.notes ? String(input.notes).trim() : null;

  const dup = await tx.query<{ id: number }>(
    `SELECT id FROM school_zones
      WHERE company_id = $1 AND district_id = $2 AND (LOWER(code) = LOWER($3) OR LOWER(name) = LOWER($4))
      LIMIT 1`,
    [companyId, districtId, code, name]
  );
  if (dup.rows.length > 0) {
    throw new AccountingError(
      409,
      `A zone with code "${code}" or name "${name}" already exists in ${distChk.rows[0].name}.`,
      'DUPLICATE_ZONE'
    );
  }

  const ins = await tx.query<{ id: number }>(
    `INSERT INTO school_zones (company_id, district_id, code, name, notes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [companyId, districtId, code, name, notes, actor.userId ?? null]
  );
  const id = Number(ins.rows[0].id);

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SCHOOL_ZONE_CREATED',
    tableName: 'school_zones',
    recordId: id,
    newValues: { districtId, code, name, notes },
  });

  const rows = await listZones(tx, companyId, { includeInactive: true });
  return rows.find(z => z.id === id)!;
}

export async function updateZone(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  zoneId: number,
  input: { districtId?: number; code?: string; name?: string; notes?: string | null; isActive?: boolean }
): Promise<SchoolZoneDto> {
  const cur = await tx.query<any>(
    `SELECT * FROM school_zones WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, zoneId]
  );
  if (cur.rows.length === 0) {
    throw new AccountingError(404, 'Zone not found', 'ZONE_NOT_FOUND');
  }
  const row = cur.rows[0];
  const nextDistrictId =
    input.districtId !== undefined ? toOptionalPositiveInt(input.districtId, 'districtId')! : Number(row.district_id);

  if (nextDistrictId !== Number(row.district_id)) {
    const usedRes = await tx.query<{ cnt: number }>(
      `SELECT (
         (SELECT COUNT(*)::int FROM customers WHERE company_id = $1 AND zone_id = $2) +
         (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_zones WHERE company_id = $1 AND zone_id = $2) +
         (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_schools WHERE company_id = $1 AND snapshot_zone_id = $2)
       ) AS cnt`,
      [companyId, zoneId]
    );
    if (Number(usedRes.rows[0]?.cnt ?? 0) > 0) {
      throw new AccountingError(
        409,
        'Cannot move a zone to a different district while schools or historical SIG receipts reference it.',
        'ZONE_IN_USE'
      );
    }
    const distChk = await tx.query<{ id: number }>(
      `SELECT id FROM school_districts WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, nextDistrictId]
    );
    if (distChk.rows.length === 0) {
      throw new AccountingError(404, 'Target district not found', 'DISTRICT_NOT_FOUND');
    }
  }

  const nextCode = input.code !== undefined ? normalizeCode(input.code, 'Zone') : row.code;
  const nextName = input.name !== undefined ? normalizeName(input.name, 'Zone') : row.name;
  const nextNotes = input.notes !== undefined ? (input.notes ? String(input.notes).trim() : null) : row.notes;
  const nextActive = input.isActive !== undefined ? Boolean(input.isActive) : Boolean(row.is_active);

  const dup = await tx.query<{ id: number }>(
    `SELECT id FROM school_zones
      WHERE company_id = $1 AND district_id = $2 AND id <> $3
        AND (LOWER(code) = LOWER($4) OR LOWER(name) = LOWER($5))
      LIMIT 1`,
    [companyId, nextDistrictId, zoneId, nextCode, nextName]
  );
  if (dup.rows.length > 0) {
    throw new AccountingError(409, 'Another zone in that district already uses that code or name.', 'DUPLICATE_ZONE');
  }

  await tx.query(
    `UPDATE school_zones
        SET district_id = $3, code = $4, name = $5, notes = $6, is_active = $7
      WHERE company_id = $1 AND id = $2`,
    [companyId, zoneId, nextDistrictId, nextCode, nextName, nextNotes, nextActive]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SCHOOL_ZONE_UPDATED',
    tableName: 'school_zones',
    recordId: zoneId,
    oldValues: { districtId: Number(row.district_id), code: row.code, name: row.name, isActive: row.is_active },
    newValues: { districtId: nextDistrictId, code: nextCode, name: nextName, isActive: nextActive },
  });

  const rows = await listZones(tx, companyId, { includeInactive: true });
  return rows.find(z => z.id === zoneId)!;
}

export async function deleteZone(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  zoneId: number
): Promise<void> {
  const cur = await tx.query<any>(
    `SELECT * FROM school_zones WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, zoneId]
  );
  if (cur.rows.length === 0) {
    throw new AccountingError(404, 'Zone not found', 'ZONE_NOT_FOUND');
  }
  const refs = await tx.query<{
    schools: number;
    batch_zones: number;
    batch_schools: number;
  }>(
    `SELECT
       (SELECT COUNT(*)::int FROM customers WHERE company_id = $1 AND zone_id = $2) AS schools,
       (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_zones WHERE company_id = $1 AND zone_id = $2) AS batch_zones,
       (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_schools WHERE company_id = $1 AND snapshot_zone_id = $2) AS batch_schools`,
    [companyId, zoneId]
  );
  const r = refs.rows[0];
  if (r.schools > 0 || r.batch_zones > 0 || r.batch_schools > 0) {
    throw new AccountingError(
      409,
      `Cannot delete zone "${cur.rows[0].name}": referenced by ${r.schools} school(s) and ${r.batch_zones + r.batch_schools} historical SIG receipt record(s). Deactivate it instead.`,
      'ZONE_IN_USE'
    );
  }
  await tx.query(`DELETE FROM school_zones WHERE company_id = $1 AND id = $2`, [companyId, zoneId]);
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SCHOOL_ZONE_DELETED',
    tableName: 'school_zones',
    recordId: zoneId,
    oldValues: { districtId: Number(cur.rows[0].district_id), code: cur.rows[0].code, name: cur.rows[0].name },
  });
}

export async function validateSchoolLocation(
  tx: Transaction,
  companyId: number,
  input: {
    customerType: string;
    districtId?: unknown;
    zoneId?: unknown;
    requireForSchool: boolean;
  }
): Promise<{ districtId: number | null; zoneId: number | null }> {
  const districtId = toOptionalPositiveInt(input.districtId, 'districtId');
  const zoneId = toOptionalPositiveInt(input.zoneId, 'zoneId');

  if (input.customerType === 'school' && input.requireForSchool && (!districtId || !zoneId)) {
    throw new AccountingError(
      400,
      'District and Zone are both mandatory for school customer records.',
      'SCHOOL_LOCATION_REQUIRED'
    );
  }
  if (zoneId && !districtId) {
    throw new AccountingError(
      400,
      'A District must be selected when assigning a Zone.',
      'DISTRICT_REQUIRED'
    );
  }
  if (districtId && !zoneId && input.customerType === 'school') {
    throw new AccountingError(
      400,
      'A Zone belonging to the selected District is required for a school.',
      'ZONE_REQUIRED'
    );
  }
  if (districtId) {
    const distChk = await tx.query<{ id: number }>(
      `SELECT id FROM school_districts WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, districtId]
    );
    if (distChk.rows.length === 0) {
      throw new AccountingError(400, 'Selected District does not exist in this company.', 'INVALID_DISTRICT');
    }
  }
  if (zoneId) {
    const zoneChk = await tx.query<{ id: number; district_id: number }>(
      `SELECT id, district_id FROM school_zones WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, zoneId]
    );
    if (zoneChk.rows.length === 0) {
      throw new AccountingError(400, 'Selected Zone does not exist in this company.', 'INVALID_ZONE');
    }
    if (Number(zoneChk.rows[0].district_id) !== districtId) {
      throw new AccountingError(
        400,
        'Selected Zone does not belong to the chosen District.',
        'ZONE_DISTRICT_MISMATCH'
      );
    }
  }
  return { districtId, zoneId };
}

export async function recordLocationAudit(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    customerId: number;
    previousDistrictId: number | null;
    newDistrictId: number | null;
    previousZoneId: number | null;
    newZoneId: number | null;
    action: 'assigned' | 'changed' | 'verified';
    reason?: string | null;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO customer_location_audit (
       company_id, customer_id, previous_district_id, new_district_id,
       previous_zone_id, new_zone_id, action, reason,
       actor_user_id, actor_username, metadata_json
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
    [
      companyId,
      input.customerId,
      input.previousDistrictId,
      input.newDistrictId,
      input.previousZoneId,
      input.newZoneId,
      input.action,
      input.reason?.trim() || null,
      actor.userId ?? null,
      actor.username ?? null,
      JSON.stringify(input.metadata || {}),
    ]
  );
}

export async function listIncompleteSchools(
  tx: Transaction,
  companyId: number
): Promise<IncompleteSchoolDto[]> {
  const res = await tx.query<any>(
    `SELECT c.id, c.customer_code, c.company_name, c.name, c.account_role,
            COALESCE(c.phone, '') AS phone, COALESCE(c.email, '') AS email,
            c.district_id, d.name AS district_name,
            c.zone_id, z.name AS zone_name,
            c.location_verified_at,
            c.balance::text AS balance,
            (
              SELECT COUNT(*)::int FROM invoices i
               WHERE i.company_id = c.company_id AND i.customer_id = c.id
                 AND i.status NOT IN ('void', 'paid', 'cancelled')
                 AND i.balance_due > 0
            ) AS open_invoice_count
       FROM customers c
       LEFT JOIN school_districts d ON d.company_id = c.company_id AND d.id = c.district_id
       LEFT JOIN school_zones z ON z.company_id = c.company_id AND z.id = c.zone_id
      WHERE c.company_id = $1
        AND c.customer_type = 'school'
        AND c.is_active = TRUE
        AND (c.district_id IS NULL OR c.zone_id IS NULL OR c.location_verified_at IS NULL)
      ORDER BY LOWER(c.company_name) ASC, c.id ASC`,
    [companyId]
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    customerCode: r.customer_code || '',
    companyName: r.company_name,
    name: r.name,
    accountRole: r.account_role || 'standalone',
    phone: r.phone || '',
    email: r.email || '',
    districtId: r.district_id !== null ? Number(r.district_id) : null,
    districtName: r.district_name ?? null,
    zoneId: r.zone_id !== null ? Number(r.zone_id) : null,
    zoneName: r.zone_name ?? null,
    locationVerifiedAt: r.location_verified_at ? new Date(r.location_verified_at).toISOString() : null,
    openInvoiceCount: Number(r.open_invoice_count ?? 0),
    balance: Number(r.balance ?? 0),
  }));
}

export async function assignSchoolLocation(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  customerId: number,
  input: { districtId: number; zoneId: number; reason?: string | null }
): Promise<{
  customerId: number;
  districtId: number;
  zoneId: number;
  locationVerifiedAt: string;
}> {
  const cur = await tx.query<any>(
    `SELECT id, customer_type, district_id, zone_id, company_name
       FROM customers
      WHERE company_id = $1 AND id = $2
      FOR UPDATE`,
    [companyId, customerId]
  );
  if (cur.rows.length === 0) {
    throw new AccountingError(404, 'Customer not found', 'CUSTOMER_NOT_FOUND');
  }
  const row = cur.rows[0];
  const validated = await validateSchoolLocation(tx, companyId, {
    customerType: 'school',
    districtId: input.districtId,
    zoneId: input.zoneId,
    requireForSchool: true,
  });
  const prevDist = row.district_id !== null ? Number(row.district_id) : null;
  const prevZone = row.zone_id !== null ? Number(row.zone_id) : null;
  const action: 'assigned' | 'changed' | 'verified' =
    prevDist === null || prevZone === null
      ? 'assigned'
      : prevDist === validated.districtId && prevZone === validated.zoneId
      ? 'verified'
      : 'changed';

  const upd = await tx.query<{ location_verified_at: string }>(
    `UPDATE customers
        SET district_id = $3,
            zone_id = $4,
            location_verified_at = NOW(),
            location_verified_by = $5
      WHERE company_id = $1 AND id = $2
      RETURNING location_verified_at`,
    [companyId, customerId, validated.districtId, validated.zoneId, actor.userId ?? null]
  );

  await recordLocationAudit(tx, companyId, actor, {
    customerId,
    previousDistrictId: prevDist,
    newDistrictId: validated.districtId,
    previousZoneId: prevZone,
    newZoneId: validated.zoneId,
    action,
    reason: input.reason || (action === 'assigned' ? 'Initial location verification' : 'Location updated'),
  });

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SCHOOL_LOCATION_UPDATED',
    tableName: 'customers',
    recordId: customerId,
    oldValues: { districtId: prevDist, zoneId: prevZone },
    newValues: { districtId: validated.districtId, zoneId: validated.zoneId, action, reason: input.reason || null },
  });

  return {
    customerId,
    districtId: validated.districtId!,
    zoneId: validated.zoneId!,
    locationVerifiedAt: new Date(upd.rows[0].location_verified_at).toISOString(),
  };
}

export async function listLocationAudit(
  tx: Transaction,
  companyId: number,
  customerId?: number | null
): Promise<LocationAuditDto[]> {
  const conds = ['a.company_id = $1'];
  const params: unknown[] = [companyId];
  if (customerId) {
    conds.push('a.customer_id = $2');
    params.push(customerId);
  }
  const res = await tx.query<any>(
    `SELECT a.*, c.company_name AS school_name,
            pd.name AS prev_district_name, nd.name AS new_district_name,
            pz.name AS prev_zone_name, nz.name AS new_zone_name
       FROM customer_location_audit a
       JOIN customers c ON c.company_id = a.company_id AND c.id = a.customer_id
       LEFT JOIN school_districts pd ON pd.company_id = a.company_id AND pd.id = a.previous_district_id
       LEFT JOIN school_districts nd ON nd.company_id = a.company_id AND nd.id = a.new_district_id
       LEFT JOIN school_zones pz ON pz.company_id = a.company_id AND pz.id = a.previous_zone_id
       LEFT JOIN school_zones nz ON nz.company_id = a.company_id AND nz.id = a.new_zone_id
      WHERE ${conds.join(' AND ')}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT 200`,
    params
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    customerId: Number(r.customer_id),
    schoolName: r.school_name,
    previousDistrictId: r.previous_district_id !== null ? Number(r.previous_district_id) : null,
    previousDistrictName: r.prev_district_name ?? null,
    newDistrictId: r.new_district_id !== null ? Number(r.new_district_id) : null,
    newDistrictName: r.new_district_name ?? null,
    previousZoneId: r.previous_zone_id !== null ? Number(r.previous_zone_id) : null,
    previousZoneName: r.prev_zone_name ?? null,
    newZoneId: r.new_zone_id !== null ? Number(r.new_zone_id) : null,
    newZoneName: r.new_zone_name ?? null,
    action: r.action,
    reason: r.reason ?? null,
    actorUsername: r.actor_username ?? null,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}
