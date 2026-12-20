import { Transaction } from '@electric-sql/pglite';
import { AccountingError, type ActorContext } from './accountingEngine.ts';
import { getCompanySigInterestRatePct } from './customerAgreementService.ts';
import { writeAuditLog } from '../audit.ts';
import { consumeApprovalRequest, evaluateApprovalGate } from './approvalService.ts';
import {
  addCalendarDaysIso as addDaysIso,
  calculateSigInterestSchedule,
  todayUtcIso,
} from './contractRecoveryService.ts';
import { formatDecimal4, parseDecimal4 } from '../../shared/decimal.ts';

function toIsoDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const raw = String(value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  return raw;
}

function assertIsoDateValue(value: unknown, fieldLabel: string): string {
  const s = toIsoDate(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new AccountingError(400, `${fieldLabel} must be a valid YYYY-MM-DD date.`, 'INVALID_DATE');
  }
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    throw new AccountingError(400, `${fieldLabel} is not a valid calendar date.`, 'INVALID_DATE');
  }
  return s;
}

export interface GatheredZoneSchool {
  customerId: number;
  customerCode: string;
  schoolName: string;
  accountRole: string;
  districtId: number;
  districtName: string;
  zoneId: number;
  zoneName: string;
  agreementId: number | null;
  agreementRef: string | null;
  agreementStatus: string | null;
  agreementVersionLabel: string | null;
  openInvoiceId: number | null;
  openInvoiceNumber: string | null;
  openInvoiceBalance: number;
  openInvoiceCount: number;
  eligibleForSig: boolean;
  ineligibilityReason: string | null;
}

export interface GatheredZoneGroup {
  districtId: number;
  districtName: string;
  zones: Array<{
    zoneId: number;
    zoneName: string;
    schools: GatheredZoneSchool[];
  }>;
}

export interface SigBatchSummaryDto {
  id: number;
  batchReference: string;
  sigReference: string | null;
  ministryIssueDate: string | null;
  actualZoneReceiptDate: string | null;
  authorisedAmount: number | null;
  paymentWindowDays: number;
  paymentDeadlineDate: string | null;
  evidenceNote: string | null;
  status: 'draft' | 'confirmed' | 'cancelled';
  zoneCount: number;
  totalSchools: number;
  includedSchools: number;
  excludedSchools: number;
  confirmedBy: number | null;
  confirmedAt: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  zones: Array<{ districtId: number; districtName: string; zoneId: number; zoneName: string }>;
}

export interface SigBatchSchoolDto {
  id: number;
  customerId: number;
  schoolNameSnapshot: string;
  snapshotDistrictId: number;
  snapshotDistrictName: string;
  snapshotZoneId: number;
  snapshotZoneName: string;
  agreementId: number | null;
  agreementRef: string | null;
  invoiceId: number | null;
  invoiceNumber: string | null;
  sigAuthorisationId: number | null;
  isExcluded: boolean;
  exclusionReason: string | null;
  actualZoneReceiptDate: string | null;
  paymentDeadlineDate: string | null;
}

export interface SigBatchDetailDto extends SigBatchSummaryDto {
  notes: string | null;
  cancelReason: string | null;
  schools: SigBatchSchoolDto[];
}

export interface SigRecoveryKpiSummaryDto {
  totalCoveredSchools: number;
  selectedZonesCount: number;
  draftBatchesCount: number;
  confirmedBatchesCount: number;
  schoolsWithin14Days: number;
  upcomingDeadlinesCount: number;
  overdueSchoolsCount: number;
  outstandingEligiblePrincipal: number;
  accruedInterestTotal: number;
  partiallySettledCount: number;
  fullySettledCount: number;
  demandsPreparedOrIssuedCount: number;
  managementEscalationsCount: number;
  pendingApprovalsCount: number;
  incompleteSchoolsCount: number;
  asOfDate: string;
}

/**
 * Gathers all verified school customers belonging to the selected Zone IDs.
 * Schools missing District/Zone verification are strictly excluded.
 */
export async function gatherSchoolsForZones(
  tx: Transaction,
  companyId: number,
  zoneIdsRaw: number[]
): Promise<{
  zones: Array<{ districtId: number; districtName: string; zoneId: number; zoneName: string }>;
  schools: GatheredZoneSchool[];
  groups: GatheredZoneGroup[];
  incompleteSchoolCount: number;
}> {
  const zoneIds = Array.from(new Set(zoneIdsRaw.map(Number).filter(n => Number.isInteger(n) && n > 0)));
  if (zoneIds.length === 0) {
    throw new AccountingError(400, 'Select at least one Zone to gather schools.', 'NO_ZONES_SELECTED');
  }

  const zonesRes = await tx.query<any>(
    `SELECT z.id AS zone_id, z.name AS zone_name, z.district_id, d.name AS district_name
       FROM school_zones z
       JOIN school_districts d ON d.company_id = z.company_id AND d.id = z.district_id
      WHERE z.company_id = $1 AND z.id = ANY($2::bigint[])
      ORDER BY LOWER(d.name) ASC, LOWER(z.name) ASC`,
    [companyId, zoneIds]
  );
  if (zonesRes.rows.length !== zoneIds.length) {
    throw new AccountingError(400, 'One or more selected Zones do not belong to this company.', 'INVALID_ZONE');
  }
  const zones = zonesRes.rows.map(r => ({
    districtId: Number(r.district_id),
    districtName: r.district_name,
    zoneId: Number(r.zone_id),
    zoneName: r.zone_name,
  }));

  const incompleteRes = await tx.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt
       FROM customers
      WHERE company_id = $1
        AND customer_type = 'school'
        AND is_active = TRUE
        AND (district_id IS NULL OR zone_id IS NULL OR location_verified_at IS NULL)`,
    [companyId]
  );

  const schoolsRes = await tx.query<any>(
    `SELECT c.id AS customer_id, c.customer_code, c.company_name, c.account_role,
            c.district_id, d.name AS district_name,
            c.zone_id, z.name AS zone_name,
            ag.id AS agreement_id, ag.agreement_ref, ag.status AS agreement_status,
            av.version_label AS agreement_version_label,
            inv.id AS open_invoice_id, inv.invoice_number AS open_invoice_number,
            COALESCE(inv.balance_due, 0)::text AS open_invoice_balance,
            (
              SELECT COUNT(*)::int FROM invoices i2
               WHERE i2.company_id = c.company_id AND i2.customer_id = c.id
                 AND i2.branch_id IS NULL
                 AND i2.status NOT IN ('void', 'paid', 'cancelled')
                 AND i2.balance_due > 0
            ) AS open_invoice_count
       FROM customers c
       JOIN school_districts d ON d.company_id = c.company_id AND d.id = c.district_id
       JOIN school_zones z ON z.company_id = c.company_id AND z.id = c.zone_id AND z.district_id = c.district_id
       LEFT JOIN LATERAL (
         SELECT a.id, a.contract_reference AS agreement_ref, a.status, a.current_version_id
           FROM customer_agreements a
          WHERE a.company_id = c.company_id
            AND a.customer_id = c.id
            AND a.branch_id IS NULL
            AND a.status IN ('executed', 'partially_signed', 'pending_signature', 'draft')
          ORDER BY
            CASE a.status WHEN 'executed' THEN 1 WHEN 'partially_signed' THEN 2 WHEN 'pending_signature' THEN 3 ELSE 4 END,
            a.id DESC
          LIMIT 1
       ) ag ON TRUE
       LEFT JOIN customer_agreement_versions av ON av.company_id = c.company_id AND av.id = ag.current_version_id
       LEFT JOIN LATERAL (
         SELECT i.id, i.invoice_number, i.balance_due
           FROM invoices i
          WHERE i.company_id = c.company_id
            AND i.customer_id = c.id
            AND i.branch_id IS NULL
            AND i.status NOT IN ('void', 'paid', 'cancelled')
            AND i.balance_due > 0
          ORDER BY i.due_date ASC NULLS LAST, i.id ASC
          LIMIT 1
       ) inv ON TRUE
      WHERE c.company_id = $1
        AND c.customer_type = 'school'
        AND c.is_active = TRUE
        AND c.district_id IS NOT NULL
        AND c.zone_id IS NOT NULL
        AND c.location_verified_at IS NOT NULL
        AND c.zone_id = ANY($2::bigint[])
      ORDER BY LOWER(d.name) ASC, LOWER(z.name) ASC, LOWER(c.company_name) ASC, c.id ASC`,
    [companyId, zoneIds]
  );

  const seenCustomerIds = new Set<number>();
  const schools: GatheredZoneSchool[] = [];
  for (const r of schoolsRes.rows) {
    const cid = Number(r.customer_id);
    if (seenCustomerIds.has(cid)) continue;
    seenCustomerIds.add(cid);
    const agreementId = r.agreement_id !== null ? Number(r.agreement_id) : null;
    const openInvoiceBalance = Number(r.open_invoice_balance ?? 0);
    const openInvoiceCount = Number(r.open_invoice_count ?? 0);
    const hasHeadOfficeBalance = openInvoiceCount > 0 && openInvoiceBalance > 0;
    schools.push({
      customerId: cid,
      customerCode: r.customer_code || '',
      schoolName: r.company_name,
      accountRole: r.account_role || 'standalone',
      districtId: Number(r.district_id),
      districtName: r.district_name,
      zoneId: Number(r.zone_id),
      zoneName: r.zone_name,
      agreementId,
      agreementRef: r.agreement_ref ?? null,
      agreementStatus: r.agreement_status ?? null,
      agreementVersionLabel: r.agreement_version_label ?? null,
      openInvoiceId: r.open_invoice_id !== null ? Number(r.open_invoice_id) : null,
      openInvoiceNumber: r.open_invoice_number ?? null,
      openInvoiceBalance,
      openInvoiceCount,
      eligibleForSig: hasHeadOfficeBalance,
      ineligibilityReason: hasHeadOfficeBalance
        ? null
        : 'No outstanding head-office balance (branch balances are excluded).',
    });
  }

  // Group by District -> Zone
  const distMap = new Map<number, GatheredZoneGroup>();
  for (const z of zones) {
    if (!distMap.has(z.districtId)) {
      distMap.set(z.districtId, { districtId: z.districtId, districtName: z.districtName, zones: [] });
    }
    distMap.get(z.districtId)!.zones.push({
      zoneId: z.zoneId,
      zoneName: z.zoneName,
      schools: schools.filter(s => s.zoneId === z.zoneId),
    });
  }

  return {
    zones,
    schools,
    groups: Array.from(distMap.values()),
    incompleteSchoolCount: Number(incompleteRes.rows[0]?.cnt ?? 0),
  };
}

async function generateBatchReference(tx: Transaction, companyId: number): Promise<string> {
  const year = new Date().getUTCFullYear();
  const res = await tx.query<{ seq: number }>(
    `SELECT COALESCE(MAX(CAST(NULLIF(substring(batch_reference from 'SIGB-${year}-([0-9]+)'), '') AS INTEGER)), 0) + 1 AS seq
       FROM sig_zone_receipt_batches
      WHERE company_id = $1 AND batch_reference LIKE 'SIGB-${year}-%'`,
    [companyId]
  );
  return `SIGB-${year}-${String(res.rows[0]?.seq ?? 1).padStart(4, '0')}`;
}

export async function createDraftSigBatch(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  input: {
    zoneIds: number[];
    sigReference?: string | null;
    ministryIssueDate?: string | null;
    actualZoneReceiptDate?: string | null;
    authorisedAmount?: number | string | null;
    evidenceNote?: string | null;
    notes?: string | null;
    exclusions?: Array<{ customerId: number; reason: string }>;
  }
): Promise<SigBatchDetailDto> {
  const gathered = await gatherSchoolsForZones(tx, companyId, input.zoneIds || []);
  const ministryIssueDate = input.ministryIssueDate
    ? assertIsoDateValue(input.ministryIssueDate, 'Ministry Issue Date')
    : null;
  const actualZoneReceiptDate = input.actualZoneReceiptDate
    ? assertIsoDateValue(input.actualZoneReceiptDate, 'Actual Zone Receipt Date')
    : null;
  const authorisedAmount =
    input.authorisedAmount !== undefined && input.authorisedAmount !== null && String(input.authorisedAmount).trim() !== ''
      ? formatDecimal4(parseDecimal4(input.authorisedAmount))
      : null;

  const exclMap = new Map<number, string>();
  for (const ex of input.exclusions || []) {
    const reason = String(ex.reason || '').trim();
    if (!reason) {
      throw new AccountingError(
        400,
        'An exclusion reason is required for every excluded school.',
        'EXCLUSION_REASON_REQUIRED'
      );
    }
    exclMap.set(Number(ex.customerId), reason);
  }

  const batchRef = await generateBatchReference(tx, companyId);
  // Note: Draft NEVER starts the 14-day clock (payment_deadline_date stays NULL until confirmed!)
  const ins = await tx.query<{ id: number }>(
    `INSERT INTO sig_zone_receipt_batches (
       company_id, batch_reference, sig_reference, ministry_issue_date,
       actual_zone_receipt_date, authorised_amount, payment_window_days,
       payment_deadline_date, evidence_note, notes, status, created_by
     ) VALUES ($1, $2, $3, $4::DATE, $5::DATE, $6::NUMERIC(19,4), 14, NULL, $7, $8, 'draft', $9)
     RETURNING id`,
    [
      companyId,
      batchRef,
      input.sigReference?.trim() || null,
      ministryIssueDate,
      actualZoneReceiptDate,
      authorisedAmount,
      input.evidenceNote?.trim() || null,
      input.notes?.trim() || null,
      actor.userId ?? null,
    ]
  );
  const batchId = Number(ins.rows[0].id);

  for (const z of gathered.zones) {
    await tx.query(
      `INSERT INTO sig_zone_receipt_batch_zones (
         company_id, batch_id, district_id, zone_id, district_name, zone_name
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [companyId, batchId, z.districtId, z.zoneId, z.districtName, z.zoneName]
    );
  }

  for (const s of gathered.schools) {
    const exclReason = exclMap.get(s.customerId) || null;
    await tx.query(
      `INSERT INTO sig_zone_receipt_batch_schools (
         company_id, batch_id, customer_id, agreement_id, invoice_id,
         snapshot_district_id, snapshot_district_name, snapshot_zone_id, snapshot_zone_name,
         school_name_snapshot, is_excluded, exclusion_reason, excluded_by, excluded_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        companyId,
        batchId,
        s.customerId,
        s.agreementId,
        s.openInvoiceId,
        s.districtId,
        s.districtName,
        s.zoneId,
        s.zoneName,
        s.schoolName,
        Boolean(exclReason),
        exclReason,
        exclReason ? actor.userId ?? null : null,
        exclReason ? new Date().toISOString() : null,
      ]
    );
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SIG_BATCH_DRAFT_CREATED',
    tableName: 'sig_zone_receipt_batches',
    recordId: batchId,
    newValues: {
      batchReference: batchRef,
      zoneIds: gathered.zones.map(z => z.zoneId),
      schoolCount: gathered.schools.length,
      ministryIssueDate,
      actualZoneReceiptDate,
      status: 'draft',
    },
  });

  return getSigBatchDetail(tx, companyId, batchId);
}

export async function updateDraftSigBatch(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  batchId: number,
  input: {
    sigReference?: string | null;
    ministryIssueDate?: string | null;
    actualZoneReceiptDate?: string | null;
    authorisedAmount?: number | string | null;
    evidenceNote?: string | null;
    notes?: string | null;
    zoneIds?: number[];
    exclusions?: Array<{ customerId: number; isExcluded: boolean; reason?: string | null }>;
  }
): Promise<SigBatchDetailDto> {
  const cur = await tx.query<any>(
    `SELECT * FROM sig_zone_receipt_batches WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, batchId]
  );
  if (cur.rows.length === 0) {
    throw new AccountingError(404, 'SIG batch not found', 'SIG_BATCH_NOT_FOUND');
  }
  const row = cur.rows[0];
  if (row.status !== 'draft') {
    throw new AccountingError(
      409,
      'Only draft SIG batches can be edited directly. Use the authorised correction workflow for confirmed batches.',
      'SIG_BATCH_NOT_DRAFT'
    );
  }

  const nextMinistry =
    input.ministryIssueDate !== undefined
      ? input.ministryIssueDate
        ? assertIsoDateValue(input.ministryIssueDate, 'Ministry Issue Date')
        : null
      : row.ministry_issue_date
      ? toIsoDate(row.ministry_issue_date)
      : null;
  const nextActual =
    input.actualZoneReceiptDate !== undefined
      ? input.actualZoneReceiptDate
        ? assertIsoDateValue(input.actualZoneReceiptDate, 'Actual Zone Receipt Date')
        : null
      : row.actual_zone_receipt_date
      ? toIsoDate(row.actual_zone_receipt_date)
      : null;
  const nextAmount =
    input.authorisedAmount !== undefined
      ? input.authorisedAmount === null || String(input.authorisedAmount).trim() === ''
        ? null
        : formatDecimal4(parseDecimal4(input.authorisedAmount))
      : row.authorised_amount;

  await tx.query(
    `UPDATE sig_zone_receipt_batches
        SET sig_reference = $3,
            ministry_issue_date = $4::DATE,
            actual_zone_receipt_date = $5::DATE,
            authorised_amount = $6::NUMERIC(19,4),
            evidence_note = $7,
            notes = $8
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      batchId,
      input.sigReference !== undefined ? input.sigReference?.trim() || null : row.sig_reference,
      nextMinistry,
      nextActual,
      nextAmount,
      input.evidenceNote !== undefined ? input.evidenceNote?.trim() || null : row.evidence_note,
      input.notes !== undefined ? input.notes?.trim() || null : row.notes,
    ]
  );

  // If zones were updated, re-gather schools strictly from those zones while preserving existing exclusion reasons
  if (Array.isArray(input.zoneIds)) {
    const prevExclRes = await tx.query<{ customer_id: number; is_excluded: boolean; exclusion_reason: string | null }>(
      `SELECT customer_id, is_excluded, exclusion_reason FROM sig_zone_receipt_batch_schools WHERE company_id = $1 AND batch_id = $2`,
      [companyId, batchId]
    );
    const prevExclMap = new Map<number, string>();
    for (const r of prevExclRes.rows) {
      if (r.is_excluded && r.exclusion_reason) prevExclMap.set(Number(r.customer_id), r.exclusion_reason);
    }
    const gathered = await gatherSchoolsForZones(tx, companyId, input.zoneIds);
    await tx.query(`DELETE FROM sig_zone_receipt_batch_schools WHERE company_id = $1 AND batch_id = $2`, [
      companyId,
      batchId,
    ]);
    await tx.query(`DELETE FROM sig_zone_receipt_batch_zones WHERE company_id = $1 AND batch_id = $2`, [
      companyId,
      batchId,
    ]);
    for (const z of gathered.zones) {
      await tx.query(
        `INSERT INTO sig_zone_receipt_batch_zones (company_id, batch_id, district_id, zone_id, district_name, zone_name)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [companyId, batchId, z.districtId, z.zoneId, z.districtName, z.zoneName]
      );
    }
    for (const s of gathered.schools) {
      const reason = prevExclMap.get(s.customerId) || null;
      await tx.query(
        `INSERT INTO sig_zone_receipt_batch_schools (
           company_id, batch_id, customer_id, agreement_id, invoice_id,
           snapshot_district_id, snapshot_district_name, snapshot_zone_id, snapshot_zone_name,
           school_name_snapshot, is_excluded, exclusion_reason, excluded_by, excluded_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          companyId,
          batchId,
          s.customerId,
          s.agreementId,
          s.openInvoiceId,
          s.districtId,
          s.districtName,
          s.zoneId,
          s.zoneName,
          s.schoolName,
          Boolean(reason),
          reason,
          reason ? actor.userId ?? null : null,
          reason ? new Date().toISOString() : null,
        ]
      );
    }
  }

  if (Array.isArray(input.exclusions)) {
    for (const ex of input.exclusions) {
      const cid = Number(ex.customerId);
      if (ex.isExcluded) {
        const reason = String(ex.reason || '').trim();
        if (!reason) {
          throw new AccountingError(
            400,
            'An exclusion reason is required when excluding a school from a SIG batch.',
            'EXCLUSION_REASON_REQUIRED'
          );
        }
        await tx.query(
          `UPDATE sig_zone_receipt_batch_schools
              SET is_excluded = TRUE, exclusion_reason = $4, excluded_by = $5, excluded_at = NOW()
            WHERE company_id = $1 AND batch_id = $2 AND customer_id = $3`,
          [companyId, batchId, cid, reason, actor.userId ?? null]
        );
      } else {
        await tx.query(
          `UPDATE sig_zone_receipt_batch_schools
              SET is_excluded = FALSE, exclusion_reason = NULL, excluded_by = NULL, excluded_at = NULL
            WHERE company_id = $1 AND batch_id = $2 AND customer_id = $3`,
          [companyId, batchId, cid]
        );
      }
    }
  }

  return getSigBatchDetail(tx, companyId, batchId);
}

/**
 * Confirms a draft multi-zone SIG batch using ONLY the provided Actual Zone Receipt Date.
 * This is the SOLE action that starts the 14-calendar-day payment clock for eligible schools.
 */
export async function confirmSigBatch(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  batchId: number,
  input: {
    actualZoneReceiptDate: string;
    sigReference?: string | null;
    ministryIssueDate?: string | null;
    evidenceNote?: string | null;
    exclusions?: Array<{ customerId: number; isExcluded: boolean; reason?: string | null }>;
  }
): Promise<SigBatchDetailDto> {
  const actualZoneReceiptDate = assertIsoDateValue(
    input.actualZoneReceiptDate,
    'Actual Zone Receipt Date'
  );
  const paymentDeadlineDate = addDaysIso(actualZoneReceiptDate, 14);
  const interestStartDate = addDaysIso(paymentDeadlineDate, 1);

  const cur = await tx.query<any>(
    `SELECT * FROM sig_zone_receipt_batches WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, batchId]
  );
  if (cur.rows.length === 0) {
    throw new AccountingError(404, 'SIG batch not found', 'SIG_BATCH_NOT_FOUND');
  }
  const batch = cur.rows[0];
  if (batch.status !== 'draft') {
    throw new AccountingError(409, `SIG batch is already ${batch.status}.`, 'SIG_BATCH_NOT_DRAFT');
  }

  // Apply any last-minute exclusions before confirming
  if (Array.isArray(input.exclusions)) {
    await updateDraftSigBatch(tx, companyId, actor, batchId, { exclusions: input.exclusions });
  }

  // Enforce that every school still in the batch actually belongs to the batch's selected zones
  // and has verified District & Zone
  const schoolsRes = await tx.query<any>(
    `SELECT bs.*, c.district_id AS current_district_id, c.zone_id AS current_zone_id,
            c.location_verified_at,
            av.interest_rate_annual_pct, av.interest_method
       FROM sig_zone_receipt_batch_schools bs
       JOIN customers c ON c.company_id = bs.company_id AND c.id = bs.customer_id
       LEFT JOIN customer_agreements ag ON ag.company_id = bs.company_id AND ag.id = bs.agreement_id
       LEFT JOIN customer_agreement_versions av ON av.company_id = bs.company_id AND av.id = ag.current_version_id
      WHERE bs.company_id = $1 AND bs.batch_id = $2
      ORDER BY bs.id ASC`,
    [companyId, batchId]
  );

  const batchZonesRes = await tx.query<{ zone_id: number }>(
    `SELECT zone_id FROM sig_zone_receipt_batch_zones WHERE company_id = $1 AND batch_id = $2`,
    [companyId, batchId]
  );
  const allowedZones = new Set(batchZonesRes.rows.map(r => Number(r.zone_id)));

  const includedRows = schoolsRes.rows.filter(r => !r.is_excluded);
  if (includedRows.length === 0) {
    throw new AccountingError(
      400,
      'At least one non-excluded school is required to confirm a SIG receipt batch.',
      'NO_INCLUDED_SCHOOLS'
    );
  }

  const nextSigRef = input.sigReference !== undefined ? input.sigReference?.trim() || null : batch.sig_reference;
  const nextMinistry =
    input.ministryIssueDate !== undefined
      ? input.ministryIssueDate
        ? assertIsoDateValue(input.ministryIssueDate, 'Ministry Issue Date')
        : null
      : batch.ministry_issue_date
      ? toIsoDate(batch.ministry_issue_date)
      : null;
  const nextEvidence = input.evidenceNote !== undefined ? input.evidenceNote?.trim() || null : batch.evidence_note;

  // Verify no included school is missing location verification or outside selected zones
  for (const r of includedRows) {
    if (!r.current_district_id || !r.current_zone_id || !r.location_verified_at) {
      throw new AccountingError(
        409,
        `School "${r.school_name_snapshot}" does not have a verified District and Zone and cannot be confirmed in a zone-based SIG batch.`,
        'SCHOOL_LOCATION_INCOMPLETE'
      );
    }
    if (!allowedZones.has(Number(r.snapshot_zone_id))) {
      throw new AccountingError(
        409,
        `School "${r.school_name_snapshot}" does not belong to the zones selected in this batch.`,
        'SCHOOL_OUTSIDE_SELECTED_ZONES'
      );
    }
  }

  const defaultRatePct = await getCompanySigInterestRatePct(tx, companyId);
  let createdAuthorisations = 0;
  for (const r of includedRows) {
    // 14-day clock applies to all schools in selected zones with a head-office balance (with or without contracts), never branches
    if (!r.invoice_id) {
      throw new AccountingError(
        409,
        `School "${r.school_name_snapshot}" has no outstanding head-office balance (branch balances are excluded). Exclude it with a reason before confirming the batch.`,
        'SCHOOL_NO_HEAD_OFFICE_BALANCE'
      );
    }

    // Check if an invoice already has a SIG authorisation; if so, keep it separate (don't fail blindly, report clearly)
    if (r.invoice_id) {
      const existingInv = await tx.query<{ id: number }>(
        `SELECT id FROM contract_sig_authorisations WHERE company_id = $1 AND invoice_id = $2 LIMIT 1`,
        [companyId, Number(r.invoice_id)]
      );
      if (existingInv.rows.length > 0) {
        // Reuse existing invoice without clobbering; attach to batch without duplicating invoice row
        throw new AccountingError(
          409,
          `Invoice for "${r.school_name_snapshot}" already has an active SIG authorisation (#${existingInv.rows[0].id}). Exclude it or link a separate invoice.`,
          'INVOICE_ALREADY_HAS_SIG'
        );
      }
    }

    const ratePct =
      r.interest_rate_annual_pct !== null && r.interest_rate_annual_pct !== undefined
        ? Number(r.interest_rate_annual_pct)
        : defaultRatePct;
    const method = r.interest_method === 'legacy_monthly_fee' ? 'legacy_monthly_fee' : 'simple_annual_365';

    const sigIns = await tx.query<{ id: number }>(
      `INSERT INTO contract_sig_authorisations (
         company_id, customer_id, branch_id, agreement_id, invoice_id, batch_id,
         sig_reference, issue_date, actual_receipt_date,
         evidence_note, sig_status, payment_window_days, payment_deadline_date,
         interest_start_date, annual_interest_rate_pct, interest_method,
         verification_status, recorded_by, verified_by, verified_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8::DATE, $9::DATE,
         $10, 'window_running', 14, $11::DATE,
         $12::DATE, $13, $14,
         'verified', $15, $15, NOW()
       ) RETURNING id`,
      [
        companyId,
        Number(r.customer_id),
        null, // Head office only — never applies to branches
        r.agreement_id !== null ? Number(r.agreement_id) : null,
        r.invoice_id !== null ? Number(r.invoice_id) : null,
        batchId,
        nextSigRef || batch.batch_reference,
        nextMinistry,
        actualZoneReceiptDate,
        nextEvidence,
        paymentDeadlineDate,
        interestStartDate,
        ratePct,
        method,
        actor.userId ?? null,
      ]
    );
    const sigId = Number(sigIns.rows[0].id);
    createdAuthorisations += 1;

    await tx.query(
      `INSERT INTO contract_sig_history (
         company_id, sig_authorisation_id, event_type, previous_status, new_status,
         previous_receipt_date, new_receipt_date, reason, actor_user_id, metadata_json
       ) VALUES ($1, $2, 'batch_confirmed', NULL, 'window_running', NULL, $3::DATE, $4, $5, $6::jsonb)`,
      [
        companyId,
        sigId,
        actualZoneReceiptDate,
        `Confirmed via multi-zone SIG batch ${batch.batch_reference}`,
        actor.userId ?? null,
        JSON.stringify({
          batchId,
          batchReference: batch.batch_reference,
          ministryIssueDate: nextMinistry,
          actualZoneReceiptDate,
          paymentDeadlineDate,
          snapshotDistrictId: Number(r.snapshot_district_id),
          snapshotDistrictName: r.snapshot_district_name,
          snapshotZoneId: Number(r.snapshot_zone_id),
          snapshotZoneName: r.snapshot_zone_name,
        }),
      ]
    );

    await tx.query(
      `UPDATE sig_zone_receipt_batch_schools
          SET sig_authorisation_id = $3,
              actual_zone_receipt_date = $4::DATE,
              payment_deadline_date = $5::DATE
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(r.id), sigId, actualZoneReceiptDate, paymentDeadlineDate]
    );
  }

  await tx.query(
    `UPDATE sig_zone_receipt_batches
        SET status = 'confirmed',
            sig_reference = $3,
            ministry_issue_date = $4::DATE,
            actual_zone_receipt_date = $5::DATE,
            payment_deadline_date = $6::DATE,
            evidence_note = $7,
            confirmed_by = $8,
            confirmed_at = NOW()
      WHERE company_id = $1 AND id = $2`,
    [
      companyId,
      batchId,
      nextSigRef,
      nextMinistry,
      actualZoneReceiptDate,
      paymentDeadlineDate,
      nextEvidence,
      actor.userId ?? null,
    ]
  );

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SIG_BATCH_CONFIRMED',
    tableName: 'sig_zone_receipt_batches',
    recordId: batchId,
    newValues: {
      batchReference: batch.batch_reference,
      ministryIssueDate: nextMinistry,
      actualZoneReceiptDate,
      paymentDeadlineDate,
      createdAuthorisations,
    },
  });

  return getSigBatchDetail(tx, companyId, batchId);
}

export async function cancelDraftSigBatch(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  batchId: number,
  reason?: string | null
): Promise<SigBatchDetailDto> {
  const cur = await tx.query<any>(
    `SELECT status, batch_reference FROM sig_zone_receipt_batches WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, batchId]
  );
  if (cur.rows.length === 0) {
    throw new AccountingError(404, 'SIG batch not found', 'SIG_BATCH_NOT_FOUND');
  }
  if (cur.rows[0].status !== 'draft') {
    throw new AccountingError(409, 'Only draft SIG batches can be cancelled.', 'SIG_BATCH_NOT_DRAFT');
  }
  await tx.query(
    `UPDATE sig_zone_receipt_batches
        SET status = 'cancelled', cancelled_by = $3, cancelled_at = NOW(), cancel_reason = $4
      WHERE company_id = $1 AND id = $2`,
    [companyId, batchId, actor.userId ?? null, reason?.trim() || 'Cancelled by user']
  );
  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SIG_BATCH_CANCELLED',
    tableName: 'sig_zone_receipt_batches',
    recordId: batchId,
    newValues: { batchReference: cur.rows[0].batch_reference, reason: reason?.trim() || 'Cancelled by user' },
  });
  return getSigBatchDetail(tx, companyId, batchId);
}

/**
 * Maker-checker authorised correction for a confirmed SIG batch's Actual Zone Receipt Date.
 * Preserves immutable history in contract_sig_history and audit_logs without deleting records.
 */
export async function requestOrApplySigBatchCorrection(
  tx: Transaction,
  companyId: number,
  actor: ActorContext,
  batchId: number,
  input: {
    newActualZoneReceiptDate: string;
    reason: string;
    approvalRequestId?: number | null;
    idempotencyKey?: string | null;
  }
) {
  const reason = String(input.reason || '').trim();
  if (!reason) {
    throw new AccountingError(400, 'A reason is required to correct a confirmed SIG batch.', 'REASON_REQUIRED');
  }
  const newDate = assertIsoDateValue(input.newActualZoneReceiptDate, 'Actual Zone Receipt Date');
  const newDeadline = addDaysIso(newDate, 14);
  const newInterestStart = addDaysIso(newDeadline, 1);

  const cur = await tx.query<any>(
    `SELECT * FROM sig_zone_receipt_batches WHERE company_id = $1 AND id = $2 FOR UPDATE`,
    [companyId, batchId]
  );
  if (cur.rows.length === 0) {
    throw new AccountingError(404, 'SIG batch not found', 'SIG_BATCH_NOT_FOUND');
  }
  const batch = cur.rows[0];
  if (batch.status !== 'confirmed') {
    throw new AccountingError(409, 'Only confirmed SIG batches require the correction workflow.', 'SIG_BATCH_NOT_CONFIRMED');
  }
  const prevDate = toIsoDate(batch.actual_zone_receipt_date);

  const gate = await evaluateApprovalGate(tx, companyId, actor, {
    actionType: 'sig_batch_correction',
    entityType: 'sig_zone_receipt_batch',
    amount: 0n,
    businessDate: todayUtcIso(),
    payload: { batchId, newActualZoneReceiptDate: newDate, reason },
    approvalRequestId: input.approvalRequestId ?? null,
    idempotencyKey: input.idempotencyKey ?? null,
  });
  if (gate.requiresApproval) {
    return {
      approvalRequired: true,
      approvalRequest: gate.request,
      message: 'Confirmed SIG batch date correction requires maker-checker approval.',
    };
  }

  await tx.query(
    `UPDATE sig_zone_receipt_batches
        SET actual_zone_receipt_date = $3::DATE,
            payment_deadline_date = $4::DATE
      WHERE company_id = $1 AND id = $2`,
    [companyId, batchId, newDate, newDeadline]
  );

  await tx.query(
    `UPDATE sig_zone_receipt_batch_schools
        SET actual_zone_receipt_date = $3::DATE,
            payment_deadline_date = $4::DATE
      WHERE company_id = $1 AND batch_id = $2 AND is_excluded = FALSE`,
    [companyId, batchId, newDate, newDeadline]
  );

  const sigRows = await tx.query<{ id: number; sig_status: string }>(
    `SELECT id, sig_status FROM contract_sig_authorisations WHERE company_id = $1 AND batch_id = $2`,
    [companyId, batchId]
  );
  for (const s of sigRows.rows) {
    await tx.query(
      `UPDATE contract_sig_authorisations
          SET actual_receipt_date = $3::DATE,
              payment_deadline_date = $4::DATE,
              interest_start_date = $5::DATE
        WHERE company_id = $1 AND id = $2`,
      [companyId, Number(s.id), newDate, newDeadline, newInterestStart]
    );
    await tx.query(
      `INSERT INTO contract_sig_history (
         company_id, sig_authorisation_id, event_type, previous_status, new_status,
         previous_receipt_date, new_receipt_date, reason, approval_request_id, actor_user_id, metadata_json
       ) VALUES ($1, $2, 'batch_date_corrected', $3, $3, $4::DATE, $5::DATE, $6, $7, $8, $9::jsonb)`,
      [
        companyId,
        Number(s.id),
        s.sig_status,
        prevDate,
        newDate,
        reason,
        gate.request?.id ?? null,
        actor.userId ?? null,
        JSON.stringify({ batchId, batchReference: batch.batch_reference, newDeadline }),
      ]
    );
  }

  if (gate.request) {
    await consumeApprovalRequest(tx, companyId, actor, gate.request.id, 'sig_zone_receipt_batch', batchId);
  }

  await writeAuditLog(tx, {
    companyId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    action: 'SIG_BATCH_DATE_CORRECTED',
    tableName: 'sig_zone_receipt_batches',
    recordId: batchId,
    oldValues: { actualZoneReceiptDate: prevDate },
    newValues: { actualZoneReceiptDate: newDate, paymentDeadlineDate: newDeadline, reason },
  });

  return {
    approvalRequired: false,
    batch: await getSigBatchDetail(tx, companyId, batchId),
  };
}

export async function listSigBatches(
  tx: Transaction,
  companyId: number,
  status?: string | null
): Promise<SigBatchSummaryDto[]> {
  const conds = ['b.company_id = $1'];
  const params: unknown[] = [companyId];
  if (status && ['draft', 'confirmed', 'cancelled'].includes(status)) {
    conds.push('b.status = $2');
    params.push(status);
  }
  const res = await tx.query<any>(
    `SELECT b.*,
            (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_zones z WHERE z.company_id = b.company_id AND z.batch_id = b.id) AS zone_count,
            (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_schools s WHERE s.company_id = b.company_id AND s.batch_id = b.id) AS total_schools,
            (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_schools s WHERE s.company_id = b.company_id AND s.batch_id = b.id AND s.is_excluded = FALSE) AS included_schools,
            (SELECT COUNT(*)::int FROM sig_zone_receipt_batch_schools s WHERE s.company_id = b.company_id AND s.batch_id = b.id AND s.is_excluded = TRUE) AS excluded_schools
       FROM sig_zone_receipt_batches b
      WHERE ${conds.join(' AND ')}
      ORDER BY b.created_at DESC, b.id DESC`,
    params
  );

  const zonesRes = await tx.query<any>(
    `SELECT batch_id, district_id, district_name, zone_id, zone_name
       FROM sig_zone_receipt_batch_zones
      WHERE company_id = $1
      ORDER BY LOWER(district_name) ASC, LOWER(zone_name) ASC`,
    [companyId]
  );
  const zoneMap = new Map<number, Array<{ districtId: number; districtName: string; zoneId: number; zoneName: string }>>();
  for (const z of zonesRes.rows) {
    const bid = Number(z.batch_id);
    if (!zoneMap.has(bid)) zoneMap.set(bid, []);
    zoneMap.get(bid)!.push({
      districtId: Number(z.district_id),
      districtName: z.district_name,
      zoneId: Number(z.zone_id),
      zoneName: z.zone_name,
    });
  }

  return res.rows.map(r => ({
    id: Number(r.id),
    batchReference: r.batch_reference,
    sigReference: r.sig_reference ?? null,
    ministryIssueDate: r.ministry_issue_date ? toIsoDate(r.ministry_issue_date) : null,
    actualZoneReceiptDate: r.actual_zone_receipt_date ? toIsoDate(r.actual_zone_receipt_date) : null,
    authorisedAmount: r.authorised_amount !== null ? Number(r.authorised_amount) : null,
    paymentWindowDays: Number(r.payment_window_days ?? 14),
    paymentDeadlineDate: r.payment_deadline_date ? toIsoDate(r.payment_deadline_date) : null,
    evidenceNote: r.evidence_note ?? null,
    status: r.status,
    zoneCount: Number(r.zone_count ?? 0),
    totalSchools: Number(r.total_schools ?? 0),
    includedSchools: Number(r.included_schools ?? 0),
    excludedSchools: Number(r.excluded_schools ?? 0),
    confirmedBy: r.confirmed_by !== null ? Number(r.confirmed_by) : null,
    confirmedAt: r.confirmed_at ? new Date(r.confirmed_at).toISOString() : null,
    createdBy: r.created_by !== null ? Number(r.created_by) : null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
    zones: zoneMap.get(Number(r.id)) || [],
  }));
}

export async function getSigBatchDetail(
  tx: Transaction,
  companyId: number,
  batchId: number
): Promise<SigBatchDetailDto> {
  const summaries = await listSigBatches(tx, companyId);
  const summary = summaries.find(b => b.id === batchId);
  if (!summary) {
    throw new AccountingError(404, 'SIG batch not found', 'SIG_BATCH_NOT_FOUND');
  }
  const bRes = await tx.query<{ notes: string | null; cancel_reason: string | null }>(
    `SELECT notes, cancel_reason FROM sig_zone_receipt_batches WHERE company_id = $1 AND id = $2 LIMIT 1`,
    [companyId, batchId]
  );
  const sRes = await tx.query<any>(
    `SELECT bs.*, ag.contract_reference AS agreement_ref, inv.invoice_number
       FROM sig_zone_receipt_batch_schools bs
       LEFT JOIN customer_agreements ag ON ag.company_id = bs.company_id AND ag.id = bs.agreement_id
       LEFT JOIN invoices inv ON inv.company_id = bs.company_id AND inv.id = bs.invoice_id
      WHERE bs.company_id = $1 AND bs.batch_id = $2
      ORDER BY LOWER(bs.snapshot_district_name) ASC, LOWER(bs.snapshot_zone_name) ASC, LOWER(bs.school_name_snapshot) ASC`,
    [companyId, batchId]
  );

  return {
    ...summary,
    notes: bRes.rows[0]?.notes ?? null,
    cancelReason: bRes.rows[0]?.cancel_reason ?? null,
    schools: sRes.rows.map(r => ({
      id: Number(r.id),
      customerId: Number(r.customer_id),
      schoolNameSnapshot: r.school_name_snapshot,
      snapshotDistrictId: Number(r.snapshot_district_id),
      snapshotDistrictName: r.snapshot_district_name,
      snapshotZoneId: Number(r.snapshot_zone_id),
      snapshotZoneName: r.snapshot_zone_name,
      agreementId: r.agreement_id !== null ? Number(r.agreement_id) : null,
      agreementRef: r.agreement_ref ?? null,
      invoiceId: r.invoice_id !== null ? Number(r.invoice_id) : null,
      invoiceNumber: r.invoice_number ?? null,
      sigAuthorisationId: r.sig_authorisation_id !== null ? Number(r.sig_authorisation_id) : null,
      isExcluded: Boolean(r.is_excluded),
      exclusionReason: r.exclusion_reason ?? null,
      actualZoneReceiptDate: r.actual_zone_receipt_date ? toIsoDate(r.actual_zone_receipt_date) : null,
      paymentDeadlineDate: r.payment_deadline_date ? toIsoDate(r.payment_deadline_date) : null,
    })),
  };
}

/**
 * Authoritative KPI summary for the Finance & Accounting SIG & Recovery hub tab.
 * Uses real PostgreSQL rows and BigInt interest calculation helpers.
 */
export async function getSigRecoveryKpis(
  tx: Transaction,
  companyId: number,
  asOfDateInput?: string | null
): Promise<SigRecoveryKpiSummaryDto> {
  const asOfDate = asOfDateInput ? assertIsoDateValue(asOfDateInput, 'asOfDate') : todayUtcIso();
  const upcomingCutoff = addDaysIso(asOfDate, 5);

  const countsRes = await tx.query<{
    covered_schools: number;
    selected_zones: number;
    draft_batches: number;
    confirmed_batches: number;
    demands_count: number;
    escalations_count: number;
    pending_approvals: number;
    incomplete_schools: number;
  }>(
    `SELECT
       (SELECT COUNT(DISTINCT customer_id)::int FROM contract_sig_authorisations WHERE company_id = $1) AS covered_schools,
       (SELECT COUNT(DISTINCT bz.zone_id)::int
          FROM sig_zone_receipt_batch_zones bz
          JOIN sig_zone_receipt_batches b ON b.company_id = bz.company_id AND b.id = bz.batch_id
         WHERE bz.company_id = $1 AND b.status = 'confirmed') AS selected_zones,
       (SELECT COUNT(*)::int FROM sig_zone_receipt_batches WHERE company_id = $1 AND status = 'draft') AS draft_batches,
       (SELECT COUNT(*)::int FROM sig_zone_receipt_batches WHERE company_id = $1 AND status = 'confirmed') AS confirmed_batches,
       (SELECT COUNT(*)::int FROM contract_debt_recovery_events WHERE company_id = $1 AND stage = 'demand_day_30') AS demands_count,
       (SELECT COUNT(*)::int FROM contract_debt_recovery_events WHERE company_id = $1 AND stage = 'escalation_day_60') AS escalations_count,
       (SELECT COUNT(*)::int FROM approval_requests
         WHERE company_id = $1 AND status = 'pending'
           AND action_type IN (
             'sig_receipt_date_correction', 'sig_batch_correction',
             'contract_interest_posting', 'contract_interest_waiver',
             'contract_demand_dispatch', 'contract_credit_suspension',
             'contract_payment_extension'
           )) AS pending_approvals,
       (SELECT COUNT(*)::int FROM customers
         WHERE company_id = $1 AND customer_type = 'school' AND is_active = TRUE
           AND (district_id IS NULL OR zone_id IS NULL OR location_verified_at IS NULL)) AS incomplete_schools`,
    [companyId]
  );

  const sigRows = await tx.query<{
    id: number;
    actual_receipt_date: string | Date | null;
    payment_window_days: number;
    extended_deadline_date: string | Date | null;
    annual_interest_rate_pct: string;
    invoice_total: string | null;
    invoice_amount_paid: string | null;
    authorised_amount: string | null;
  }>(
    `SELECT s.id, s.actual_receipt_date, s.payment_window_days, s.extended_deadline_date,
            s.annual_interest_rate_pct::text,
            i.total::text AS invoice_total,
            i.amount_paid::text AS invoice_amount_paid,
            s.authorised_amount::text
       FROM contract_sig_authorisations s
       LEFT JOIN invoices i ON i.company_id = s.company_id AND i.id = s.invoice_id
      WHERE s.company_id = $1`,
    [companyId]
  );

  let schoolsWithin14Days = 0;
  let upcomingDeadlinesCount = 0;
  let overdueSchoolsCount = 0;
  let partiallySettledCount = 0;
  let fullySettledCount = 0;
  let principalSum4 = 0n;
  let accruedInterestSum4 = 0n;

  for (const row of sigRows.rows) {
    try {
      const originalPrincipal = row.invoice_total ?? row.authorised_amount ?? '0';
      const paidAmt = Number(row.invoice_amount_paid ?? 0);
      const payments =
        paidAmt > 0
          ? [{ paymentDate: asOfDate, amount: row.invoice_amount_paid! }]
          : [];
      const sched = calculateSigInterestSchedule({
        originalPrincipal,
        annualRatePct: row.annual_interest_rate_pct,
        actualReceiptDate: row.actual_receipt_date ? toIsoDate(row.actual_receipt_date) : null,
        paymentWindowDays: Number(row.payment_window_days ?? 14),
        extendedDeadlineDate: row.extended_deadline_date ? toIsoDate(row.extended_deadline_date) : null,
        asOfDate,
        payments,
      });
      const eligible4 = parseDecimal4(sched.eligiblePrincipal);
      const paid4 = parseDecimal4(sched.paymentsApplied);
      if (eligible4 === 0n && parseDecimal4(originalPrincipal) > 0n) {
        fullySettledCount += 1;
        continue;
      }
      if (paid4 > 0n && eligible4 > 0n) {
        partiallySettledCount += 1;
      }
      principalSum4 += eligible4;
      accruedInterestSum4 += parseDecimal4(sched.accruedInterest);
      if (sched.overdueDays > 0) {
        overdueSchoolsCount += 1;
      } else if (sched.paymentDeadlineDate) {
        schoolsWithin14Days += 1;
        if (sched.paymentDeadlineDate <= upcomingCutoff) {
          upcomingDeadlinesCount += 1;
        }
      }
    } catch {
      // Skip incomplete/uncalculable legacy rows cleanly without crashing KPI summary
    }
  }

  const c = countsRes.rows[0];
  return {
    totalCoveredSchools: Number(c.covered_schools ?? 0),
    selectedZonesCount: Number(c.selected_zones ?? 0),
    draftBatchesCount: Number(c.draft_batches ?? 0),
    confirmedBatchesCount: Number(c.confirmed_batches ?? 0),
    schoolsWithin14Days,
    upcomingDeadlinesCount,
    overdueSchoolsCount,
    outstandingEligiblePrincipal: Number(formatDecimal4(principalSum4)),
    accruedInterestTotal: Number(formatDecimal4(accruedInterestSum4)),
    partiallySettledCount,
    fullySettledCount,
    demandsPreparedOrIssuedCount: Number(c.demands_count ?? 0),
    managementEscalationsCount: Number(c.escalations_count ?? 0),
    pendingApprovalsCount: Number(c.pending_approvals ?? 0),
    incompleteSchoolsCount: Number(c.incomplete_schools ?? 0),
    asOfDate,
  };
}
