import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadServerConfig } from '../config.ts';
import { createServerDatabase, type ServerDatabase } from '../db.ts';
import type { ActorContext } from './accountingEngine.ts';
import {
  assignSchoolLocation,
  createDistrict,
  createZone,
  deleteDistrict,
  deleteZone,
  listDistricts,
  listIncompleteSchools,
  listLocationAudit,
  listZones,
} from './schoolLocationService.ts';
import {
  cancelDraftSigBatch,
  confirmSigBatch,
  createDraftSigBatch,
  gatherSchoolsForZones,
  getSigBatchDetail,
  getSigRecoveryKpis,
  requestOrApplySigBatchCorrection,
  updateDraftSigBatch,
} from './sigBatchService.ts';
import { createCustomer, updateCustomer } from './salesService.ts';
import {
  createAgreementFromCustomer,
  ensureDefaultPaymentAgreementTemplateAndPolicies,
} from './customerAgreementService.ts';
import { decideContractRecoveryApproval } from './contractRecoveryService.ts';

describe('School District/Zone Master Data & Multi-Zone SIG Receipt Batches (Migration 0145)', () => {
  let db: ServerDatabase;
  let companyId: number;
  let maker: ActorContext;
  let checker: ActorContext;

  let distAId: number;
  let distBId: number;
  let zoneA1Id: number;
  let zoneA2Id: number;
  let zoneB1Id: number;

  let schoolA1Id: number;
  let schoolA2Id: number;
  let schoolB1Id: number;
  let legacyIncompleteSchoolId: number;

  beforeAll(async () => {
    db = await createServerDatabase(loadServerConfig(), { inMemory: true, seedDemo: true });
    const seeded = await db.withSystemDb(async tx => {
      const cRes = await tx.query<{ id: number }>(
        `SELECT id FROM companies ORDER BY id ASC LIMIT 1`
      );
      const cid = Number(cRes.rows[0].id);

      const u1 = await tx.query<{ id: number; username: string }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('sig_batch_maker', 'sbmaker@test.local', 'SIG Maker', 'hash', TRUE)
         RETURNING id, username`
      );
      const u2 = await tx.query<{ id: number; username: string }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('sig_batch_checker', 'sbchecker@test.local', 'SIG Checker', 'hash', TRUE)
         RETURNING id, username`
      );
      for (const uid of [u1.rows[0].id, u2.rows[0].id]) {
        await tx.query(
          `INSERT INTO company_memberships (company_id, user_id, role, is_active)
           VALUES ($1, $2, 'Administrator', TRUE)
           ON CONFLICT DO NOTHING`,
          [cid, uid]
        );
      }
      return {
        cid,
        makerActor: { userId: Number(u1.rows[0].id), username: u1.rows[0].username, role: 'Administrator' } as ActorContext,
        checkerActor: { userId: Number(u2.rows[0].id), username: u2.rows[0].username, role: 'Administrator' } as ActorContext,
      };
    });
    companyId = seeded.cid;
    maker = seeded.makerActor;
    checker = seeded.checkerActor;

    await db.withCompanyDb(companyId, async tx => {
      // Create Districts & Zones
      const dA = await createDistrict(tx, companyId, maker, { code: 'MZ', name: 'Mzimba', region: 'Northern' });
      const dB = await createDistrict(tx, companyId, maker, { code: 'NKB', name: 'Nkhata Bay', region: 'Northern' });
      distAId = dA.id;
      distBId = dB.id;

      const zA1 = await createZone(tx, companyId, maker, { districtId: distAId, code: 'EKW', name: 'Ekwendeni Zone' });
      const zA2 = await createZone(tx, companyId, maker, { districtId: distAId, code: 'MZU', name: 'Mzuzu North Zone' });
      const zB1 = await createZone(tx, companyId, maker, { districtId: distBId, code: 'CHK', name: 'Chintheche Zone' });
      zoneA1Id = zA1.id;
      zoneA2Id = zA2.id;
      zoneB1Id = zB1.id;

      // Create template for agreements
      const tpl = await ensureDefaultPaymentAgreementTemplateAndPolicies(tx, companyId, maker.userId);

      // Create verified schools in each zone via createCustomer
      const sA1 = await createCustomer(tx, companyId, maker, {
        name: 'Mrs. Tembo',
        companyName: 'Ekwendeni Day Secondary',
        customerType: 'school',
        phone: '+265999000101',
        districtId: distAId,
        zoneId: zoneA1Id,
      } as any);
      schoolA1Id = sA1.id;

      const sA2 = await createCustomer(tx, companyId, maker, {
        name: 'Mr. Banda',
        companyName: 'Mzuzu North CDSS',
        customerType: 'school',
        phone: '+265999000102',
        districtId: distAId,
        zoneId: zoneA2Id,
      } as any);
      schoolA2Id = sA2.id;

      const sB1 = await createCustomer(tx, companyId, maker, {
        name: 'Ms. Gondwe',
        companyName: 'Chintheche Secondary',
        customerType: 'school',
        phone: '+265999000103',
        districtId: distBId,
        zoneId: zoneB1Id,
      } as any);
      schoolB1Id = sB1.id;

      // Create agreements + invoices for the three verified schools
      for (const [idx, sid] of [schoolA1Id, schoolA2Id, schoolB1Id].entries()) {
        await createAgreementFromCustomer(tx, companyId, maker, {
          customerId: sid,
          templateId: tpl.templateId,
          supplyArrangement: 'pay_forward_sig',
        });
        await tx.query(
          `INSERT INTO invoices (
             company_id, customer_id, invoice_number, invoice_date, due_date, status,
             subtotal, tax_amount, total, amount_paid, balance_due
           ) VALUES ($1, $2, $3, '2026-01-01', '2026-01-31', 'sent',
                     500000.00, 0.00, 500000.00, 0.00, 500000.00)`,
          [companyId, sid, `INV-BATCH-${idx + 1}`]
        );
      }

      // Insert one legacy incomplete school intentionally missing District & Zone
      await tx.query(`SET LOCAL app.allow_legacy_school_import = 'on'`);
      const leg = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, name, company_name, customer_type, phone, customer_status, is_active)
         VALUES ($1, 'Legacy Head', 'Legacy Unverified School', 'school', '+265999000199', 'active', TRUE)
         RETURNING id`,
        [companyId]
      );
      await tx.query(`SET LOCAL app.allow_legacy_school_import = 'off'`);
      legacyIncompleteSchoolId = Number(leg.rows[0].id);
    });
  }, 60000);

  afterAll(async () => {
    await db?.close();
  });

  it('enforces mandatory District and Zone on new schools, not on non-school customers, and restricts Zone to District', async () => {
    await db.withCompanyDb(companyId, async tx => {
      // Missing District & Zone on new school -> rejected at service layer
      await expect(
        createCustomer(tx, companyId, maker, {
          name: 'Bad School',
          companyName: 'No Location Secondary',
          customerType: 'school',
          phone: '+265999000201',
        } as any)
      ).rejects.toThrow(/District and Zone are both mandatory/i);

      // Mismatched Zone belonging to District B when District A is selected -> rejected
      await expect(
        createCustomer(tx, companyId, maker, {
          name: 'Mismatch School',
          companyName: 'Wrong Zone Secondary',
          customerType: 'school',
          phone: '+265999000202',
          districtId: distAId,
          zoneId: zoneB1Id,
        } as any)
      ).rejects.toThrow(/does not belong to the chosen District/i);

      // Direct DB INSERT without location on school -> blocked by DB trigger!
      await tx.query(`SAVEPOINT sp_raw_sql_school`);
      let triggerErr: any = null;
      try {
        await tx.query(
          `INSERT INTO customers (company_id, name, company_name, customer_type)
           VALUES ($1, 'Raw SQL', 'Raw SQL School', 'school')`,
          [companyId]
        );
      } catch (err) {
        triggerErr = err;
        await tx.query(`ROLLBACK TO SAVEPOINT sp_raw_sql_school`);
      }
      await tx.query(`RELEASE SAVEPOINT sp_raw_sql_school`);
      expect(String(triggerErr?.message || '')).toMatch(/SCHOOL_LOCATION_REQUIRED/i);

      // Non-school customer without District/Zone -> ALLOWED
      const corp = await createCustomer(tx, companyId, maker, {
        name: 'John Doe',
        companyName: 'Acme Hardware Ltd',
        customerType: 'corporate',
        phone: '+265999000203',
      } as any);
      expect(corp.id).toBeGreaterThan(0);
      expect(corp.districtId).toBeNull();
    });
  });

  it('identifies legacy incomplete schools, excludes them from zone gathering, and supports audited verification', async () => {
    await db.withCompanyDb(companyId, async tx => {
      const incomplete = await listIncompleteSchools(tx, companyId);
      expect(incomplete.some(s => s.id === legacyIncompleteSchoolId)).toBe(true);

      const gathered = await gatherSchoolsForZones(tx, companyId, [zoneA1Id, zoneA2Id, zoneB1Id]);
      expect(gathered.schools.some(s => s.customerId === legacyIncompleteSchoolId)).toBe(false);
      expect(gathered.incompleteSchoolCount).toBeGreaterThanOrEqual(1);

      // Legacy school can still update unrelated fields without inventing locations
      await updateCustomer(tx, companyId, maker, legacyIncompleteSchoolId, {
        phone: '+265999000198',
      });

      // Authorized assignment verifies location and records immutable audit entry
      const res = await assignSchoolLocation(tx, companyId, maker, legacyIncompleteSchoolId, {
        districtId: distBId,
        zoneId: zoneB1Id,
        reason: 'Verified against Ministry school registry',
      });
      expect(res.locationVerifiedAt).toBeTruthy();

      const audit = await listLocationAudit(tx, companyId, legacyIncompleteSchoolId);
      expect(audit.length).toBeGreaterThanOrEqual(1);
      expect(audit[0].action).toBe('assigned');
      expect(audit[0].newZoneId).toBe(zoneB1Id);
    });
  });

  it('supports multi-zone draft without starting the 14-day clock, exclusion reasons, and starts clock ONLY on Actual Zone Receipt Date confirmation', async () => {
    await db.withCompanyDb(companyId, async tx => {
      // Create draft across 2 districts / 3 zones, with Ministry Issue Date set (MUST NOT start clock!)
      const draft = await createDraftSigBatch(tx, companyId, maker, {
        zoneIds: [zoneA1Id, zoneA2Id, zoneB1Id],
        sigReference: 'SIG-MULTI-2026-01',
        ministryIssueDate: '2026-01-01', // informational only!
        evidenceNote: 'Received ministry circular awaiting physical zone delivery',
        exclusions: [
          { customerId: legacyIncompleteSchoolId, reason: 'No contract agreement yet' },
        ],
      });

      expect(draft.status).toBe('draft');
      expect(draft.paymentDeadlineDate).toBeNull();
      expect(draft.actualZoneReceiptDate).toBeNull();
      expect(draft.zoneCount).toBe(3);
      expect(draft.includedSchools).toBe(3);
      expect(draft.excludedSchools).toBe(1);

      // Confirm no contract_sig_authorisations were created while in draft
      const preSig = await tx.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM contract_sig_authorisations WHERE company_id = $1 AND batch_id = $2`,
        [companyId, draft.id]
      );
      expect(preSig.rows[0].cnt).toBe(0);

      // Excluding without reason must fail
      await expect(
        updateDraftSigBatch(tx, companyId, maker, draft.id, {
          exclusions: [{ customerId: schoolB1Id, isExcluded: true, reason: '   ' }],
        })
      ).rejects.toThrow(/reason/i);

      // Confirm using Actual Zone Receipt Date = 2026-02-10 (different from Ministry Issue Date 2026-01-01!)
      const confirmed = await confirmSigBatch(tx, companyId, maker, draft.id, {
        actualZoneReceiptDate: '2026-02-10',
      });
      expect(confirmed.status).toBe('confirmed');
      expect(confirmed.actualZoneReceiptDate).toBe('2026-02-10');
      expect(confirmed.paymentDeadlineDate).toBe('2026-02-24'); // exact +14 calendar days from Actual Zone Receipt Date!

      const sigs = await tx.query<{ actual_receipt_date: any; payment_deadline_date: any }>(
        `SELECT actual_receipt_date::text, payment_deadline_date::text
           FROM contract_sig_authorisations
          WHERE company_id = $1 AND batch_id = $2`,
        [companyId, draft.id]
      );
      expect(sigs.rows.length).toBe(3);
      for (const r of sigs.rows) {
        expect(r.actual_receipt_date).toBe('2026-02-10');
        expect(r.payment_deadline_date).toBe('2026-02-24');
      }

      // Historical snapshot preservation: move schoolA1 from Zone A1 -> Zone B1 LATER
      await assignSchoolLocation(tx, companyId, maker, schoolA1Id, {
        districtId: distBId,
        zoneId: zoneB1Id,
        reason: 'District boundary realignment',
      });
      const detailAfterMove = await getSigBatchDetail(tx, companyId, draft.id);
      const snapA1 = detailAfterMove.schools.find(s => s.customerId === schoolA1Id)!;
      expect(snapA1.snapshotDistrictId).toBe(distAId);
      expect(snapA1.snapshotZoneId).toBe(zoneA1Id);

      // Cannot delete District or Zone referenced by historical SIG receipts
      await expect(deleteZone(tx, companyId, maker, zoneA1Id)).rejects.toThrow(/Cannot delete zone/i);
      await expect(deleteDistrict(tx, companyId, maker, distAId)).rejects.toThrow(/Cannot delete district/i);

      // Unused District & Zone CAN be deleted cleanly
      const tmpDist = await createDistrict(tx, companyId, maker, { code: 'TMP', name: 'Temporary District' });
      const tmpZone = await createZone(tx, companyId, maker, { districtId: tmpDist.id, code: 'TZ1', name: 'Temp Zone' });
      await deleteZone(tx, companyId, maker, tmpZone.id);
      await deleteDistrict(tx, companyId, maker, tmpDist.id);
      expect((await listDistricts(tx, companyId)).some(d => d.id === tmpDist.id)).toBe(false);
      expect((await listZones(tx, companyId)).some(z => z.id === tmpZone.id)).toBe(false);

      // Draft cancellation works cleanly
      const cancellable = await createDraftSigBatch(tx, companyId, maker, {
        zoneIds: [zoneA2Id],
        sigReference: 'SIG-CANCEL-ME',
      });
      const cancelled = await cancelDraftSigBatch(tx, companyId, maker, cancellable.id, 'Duplicate draft');
      expect(cancelled.status).toBe('cancelled');

      // Maker-checker confirmed batch date correction
      await tx.query(
        `INSERT INTO approval_policies (company_id, action_type, threshold_amount, is_enabled, require_note)
         VALUES ($1, 'sig_batch_correction', 0.0000, TRUE, TRUE)
         ON CONFLICT (company_id, action_type) DO UPDATE SET is_enabled = TRUE, threshold_amount = 0.0000, require_note = TRUE`,
        [companyId]
      );
      const corrReq = await requestOrApplySigBatchCorrection(tx, companyId, maker, draft.id, {
        newActualZoneReceiptDate: '2026-02-12',
        reason: 'Signed delivery voucher confirmed 12 Feb',
      });
      expect(corrReq.approvalRequired).toBe(true);
      const reqId = corrReq.approvalRequest!.id;

      await decideContractRecoveryApproval(tx, companyId, checker, reqId, 'approve', 'Verified voucher');
      const corrApplied = await requestOrApplySigBatchCorrection(tx, companyId, maker, draft.id, {
        newActualZoneReceiptDate: '2026-02-12',
        reason: 'Signed delivery voucher confirmed 12 Feb',
        approvalRequestId: reqId,
      });
      expect(corrApplied.approvalRequired).toBe(false);
      expect(corrApplied.batch?.paymentDeadlineDate).toBe('2026-02-26');

      // Real DB-driven KPI summary
      const kpis = await getSigRecoveryKpis(tx, companyId, '2026-02-20');
      expect(kpis.totalCoveredSchools).toBeGreaterThanOrEqual(3);
      expect(kpis.selectedZonesCount).toBeGreaterThanOrEqual(3);
      expect(kpis.confirmedBatchesCount).toBeGreaterThanOrEqual(1);
    });
  });
});
