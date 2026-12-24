import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import {
  addCalendarDays,
  ASSESSMENT_REMINDER_RULE_KEY,
  calendarDateTimeToUtc,
  diffCalendarDays,
  emitNotificationEvent,
  getCustomerCommunicationHistory,
  getLocalDateInTimezone,
  getNotificationRuleByKey,
  getUnreadNotificationCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  markNotificationUnread,
  processDueNotificationsForCompany,
  reconcileAllContractAssessments,
  retryNotification,
  subtractCalendarDays,
  syncContractAssessmentReminders,
  transitionDeliveryLifecycle,
  updateNotificationRule,
  WhatsAppSenderFn,
} from '../../src/server/services/notificationEngineService.ts';
import { runTenantTick } from '../../src/server/scheduler.ts';

async function setupIsolatedDb(options: { dataDir?: string } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-notif-test-'));
  const baseCfg = loadServerConfig();
  const db = await createServerDatabase(
    {
      ...baseCfg,
      nodeEnv: 'test',
      isProduction: false,
      databaseUrl: '',
      dbDataDir: options.dataDir ?? path.join(tmpDir, 'pgdata'),
      attachmentsDir: path.join(tmpDir, 'attachments'),
      twilioAccountSid: '',
      twilioAuthToken: '',
      twilioWhatsAppFrom: '',
    },
    options.dataDir ? { inMemory: false, seedDemo: true } : { inMemory: true, seedDemo: true }
  );
  return { db, tmpDir };
}

async function getBankAndLiabilityAccounts(db: ServerDatabase, companyId: number) {
  return db.withCompanyDb(companyId, async tx => {
    const anyAcct = await tx.query<{ id: number }>(
      `SELECT id FROM accounts WHERE company_id = $1 ORDER BY id ASC LIMIT 2`,
      [companyId]
    );
    return {
      bankId: Number(anyAcct.rows[0].id),
      liabId: Number(anyAcct.rows[1]?.id ?? anyAcct.rows[0].id),
    };
  });
}

let seq = 1;
async function createTestCustomer(
  db: ServerDatabase,
  companyId: number,
  input: {
    name: string;
    phone?: string | null;
    accountRole?: 'standalone' | 'parent_school' | 'department';
    parentCustomerId?: number | null;
    departmentCode?: string | null;
    doNotContact?: boolean;
  }
): Promise<number> {
  return db.withCompanyDb(companyId, async tx => {
    let dRes = await tx.query<{ id: number }>(
      `SELECT id FROM school_districts WHERE company_id = $1 ORDER BY id ASC LIMIT 1`,
      [companyId]
    );
    let districtId: number;
    if (dRes.rows.length > 0) {
      districtId = Number(dRes.rows[0].id);
    } else {
      const insD = await tx.query<{ id: number }>(
        `INSERT INTO school_districts (company_id, code, name, region)
         VALUES ($1, 'NT-DIST', 'Notification Test District', 'Central')
         RETURNING id`,
        [companyId]
      );
      districtId = Number(insD.rows[0].id);
    }
    let zRes = await tx.query<{ id: number }>(
      `SELECT id FROM school_zones WHERE company_id = $1 AND district_id = $2 ORDER BY id ASC LIMIT 1`,
      [companyId, districtId]
    );
    let zoneId: number;
    if (zRes.rows.length > 0) {
      zoneId = Number(zRes.rows[0].id);
    } else {
      const insZ = await tx.query<{ id: number }>(
        `INSERT INTO school_zones (company_id, district_id, code, name)
         VALUES ($1, $2, 'NT-ZONE', 'Notification Test Zone')
         RETURNING id`,
        [companyId, districtId]
      );
      zoneId = Number(insZ.rows[0].id);
    }
    const res = await tx.query<{ id: number }>(
      `INSERT INTO customers (
         company_id, customer_type, name, company_name, phone,
         account_role, school_parent_customer_id, department_code, do_not_contact,
         district_id, zone_id
       ) VALUES ($1,'school',$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING id`,
      [
        companyId,
        `${input.name} #${seq++}`,
        input.name,
        input.phone === undefined ? '+265999123456' : input.phone,
        input.accountRole || 'standalone',
        input.parentCustomerId ?? null,
        input.departmentCode ?? null,
        Boolean(input.doNotContact),
        districtId,
        zoneId,
      ]
    );
    return Number(res.rows[0].id);
  });
}

async function createTestContract(
  db: ServerDatabase,
  companyId: number,
  input: {
    customerId: number;
    title?: string;
    startDate: string;
    endDate: string;
    status?: 'draft' | 'active' | 'suspended' | 'cancelled' | 'completed';
    activatedAt?: string;
    assessments: Array<{ number: number; label: string; scheduledDate: string; status?: 'pending' | 'completed' | 'cancelled' }>;
  }
): Promise<{ contractId: number; contractNumber: string; assessmentIds: number[] }> {
  const { bankId, liabId } = await getBankAndLiabilityAccounts(db, companyId);
  const contractNumber = `CNT-NT-${seq++}`;
  const status = input.status ?? 'active';
  const totalAssessments = Math.max(2, input.assessments.length);
  const totalPrepaid = 100000;
  const perAssess = (totalPrepaid / input.assessments.length).toFixed(4);
  const nowIso = input.activatedAt ?? new Date().toISOString();

  return db.withCompanyDb(companyId, async tx => {
    const cRes = await tx.query<{ id: number }>(
      `INSERT INTO printing_contracts (
         company_id, contract_number, school_customer_id, title, academic_year,
         start_date, end_date, total_prepaid_amount, total_assessments,
         remaining_balance, completed_assessments, deposit_bank_account_id,
         liability_account_id, status,
         activated_at, suspended_at, cancelled_at, completed_at
       ) VALUES (
         $1,$2,$3,$4,'2027',
         $5::date,$6::date,$7,$8,
         $7,0,$9,
         $10,$11,
         $12::timestamptz,$13::timestamptz,$14::timestamptz,$15::timestamptz
       )
       RETURNING id`,
      [
        companyId,
        contractNumber,
        input.customerId,
        input.title || `Contract ${contractNumber}`,
        input.startDate,
        input.endDate,
        totalPrepaid,
        totalAssessments,
        bankId,
        liabId,
        status,
        status === 'active' || status === 'completed' || status === 'suspended' ? nowIso : null,
        status === 'suspended' ? nowIso : null,
        status === 'cancelled' ? nowIso : null,
        status === 'completed' ? nowIso : null,
      ]
    );
    const contractId = Number(cRes.rows[0].id);
    const assessmentIds: number[] = [];
    for (const a of input.assessments) {
      const mRes = await tx.query<{ id: number }>(
        `INSERT INTO contract_assessment_milestones (
           company_id, contract_id, assessment_number, label, scheduled_date, agreed_amount, status
         ) VALUES ($1,$2,$3,$4,$5::date,$6,$7)
         RETURNING id`,
        [companyId, contractId, a.number, a.label, a.scheduledDate, perAssess, a.status ?? 'pending']
      );
      assessmentIds.push(Number(mRes.rows[0].id));
    }
    return { contractId, contractNumber, assessmentIds };
  });
}

describe('Centralized Notification Engine & 14-Day Assessment Reminders', async () => {
  const { db, tmpDir } = await setupIsolatedDb();
  const companyId = 1;
  const adminActor = { userId: 1, username: 'admin', role: 'Administrator' as const };

  after(async () => {
    await db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ── Scenario 19: Timezone & DST calendar-day math ───────────────────
  it('19. Computes 14 calendar days across DST transitions (not 336 hours)', () => {
    // US spring-forward occurs on 2027-03-14 (23-hour day).
    // 2027-03-20 minus 14 calendar days MUST be 2027-03-06 at 08:00 America/New_York.
    const due = subtractCalendarDays('2027-03-20', 14);
    assert.equal(due, '2027-03-06');
    const dueUtc = calendarDateTimeToUtc(due, '08:00', 'America/New_York');
    const assessUtc = calendarDateTimeToUtc('2027-03-20', '08:00', 'America/New_York');
    const hoursDiff = (assessUtc.getTime() - dueUtc.getTime()) / 3600_000;
    // Across spring-forward, 14 calendar days is 335 hours, NOT 336!
    assert.equal(hoursDiff, 335);
    assert.equal(getLocalDateInTimezone(dueUtc, 'America/New_York'), '2027-03-06');

    // Fall-back occurs on 2027-11-07 (25-hour day) -> 337 hours for 14 calendar days.
    const fallDue = subtractCalendarDays('2027-11-15', 14);
    assert.equal(fallDue, '2027-11-01');
    const fallDueUtc = calendarDateTimeToUtc(fallDue, '08:00', 'America/New_York');
    const fallAssessUtc = calendarDateTimeToUtc('2027-11-15', '08:00', 'America/New_York');
    assert.equal((fallAssessUtc.getTime() - fallDueUtc.getTime()) / 3600_000, 337);
    assert.equal(diffCalendarDays('2027-03-06', '2027-03-20'), 14);
  });

  // ── Scenarios 1 & 2: Scheduled > 14 days ahead, due exactly 14 days before ─
  it('1 & 2. Schedules reminder for assessment >14 days ahead and triggers exactly 14 calendar days before', async () => {
    const custId = await createTestCustomer(db, companyId, {
      name: 'Lilongwe Girls Secondary',
      phone: '+265999100001',
    });
    const nowBefore = new Date('2027-04-01T06:00:00Z'); // Africa/Blantyre = 08:00 local
    const { contractId, contractNumber, assessmentIds } = await createTestContract(db, companyId, {
      customerId: custId,
      startDate: '2027-04-01',
      endDate: '2027-12-31',
      activatedAt: nowBefore.toISOString(),
      assessments: [
        { number: 1, label: 'Mid-Term Exam', scheduledDate: '2027-05-15' },
        { number: 2, label: 'End-of-Term Exam', scheduledDate: '2027-07-20' },
      ],
    });

    await db.withCompanyDb(companyId, tx =>
      syncContractAssessmentReminders(tx, companyId, contractId, { now: nowBefore, createdNow: true })
    );

    const beforeList = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { contractId, assessmentId: assessmentIds[0] })
    );
    assert.equal(beforeList.items.length, 1);
    const notif = beforeList.items[0];
    assert.equal(notif.status, 'scheduled');
    assert.equal(notif.dueDate, '2027-05-01'); // 2027-05-15 - 14 calendar days
    assert.ok(notif.message.includes('Lilongwe Girls Secondary'));
    assert.ok(notif.message.includes('Mid-Term Exam'));
    assert.ok(notif.message.includes('15 May 2027'));
    assert.ok(notif.message.includes(contractNumber));
    // Must NOT leak financial contract amounts
    assert.ok(!notif.message.includes('100000') && !notif.message.includes('50000'));

    // One minute before 08:00 Blantyre (06:00 UTC) on 2027-05-01 -> NOT due yet
    const sentCalls: string[] = [];
    const sender: WhatsAppSenderFn = async p => {
      sentCalls.push(`${p.to}:${p.notificationId}`);
      return { ok: true, mode: 'adapter', provider: 'test_wa', providerMessageId: `msg-${p.notificationId}`, deliveryState: 'delivered' };
    };
    const tickEarly = await processDueNotificationsForCompany(db, companyId, {
      now: new Date('2027-05-01T05:59:00Z'),
      sender,
      skipReconcile: true,
    });
    assert.equal(tickEarly.claimed, 0);
    assert.equal(sentCalls.length, 0);

    // Exactly at 08:00 Blantyre (06:00 UTC) on 2027-05-01 -> DUE and delivered
    const tickExact = await processDueNotificationsForCompany(db, companyId, {
      now: new Date('2027-05-01T06:00:00Z'),
      sender,
      skipReconcile: true,
    });
    assert.equal(tickExact.delivered, 1);
    assert.equal(sentCalls.length, 1);
  });

  // ── Scenarios 3 & 4: Multiple assessments under one contract & multiple contracts for one customer ─
  it('3 & 4. Handles multiple assessments per contract and multiple contracts per customer without collisions', async () => {
    const custId = await createTestCustomer(db, companyId, {
      name: 'Blantyre Academy',
      phone: '+265999100002',
    });
    const now = new Date('2027-04-01T06:00:00Z');
    const c1 = await createTestContract(db, companyId, {
      customerId: custId,
      startDate: '2027-04-01',
      endDate: '2027-12-31',
      activatedAt: now.toISOString(),
      assessments: [
        { number: 1, label: 'Term 1 Test', scheduledDate: '2027-06-01' },
        { number: 2, label: 'Term 2 Test', scheduledDate: '2027-08-01' },
        { number: 3, label: 'Term 3 Test', scheduledDate: '2027-10-01' },
      ],
    });
    const c2 = await createTestContract(db, companyId, {
      customerId: custId,
      startDate: '2027-04-01',
      endDate: '2027-12-31',
      activatedAt: now.toISOString(),
      assessments: [
        { number: 1, label: 'Mock A', scheduledDate: '2027-06-15' },
        { number: 2, label: 'Mock B', scheduledDate: '2027-09-15' },
      ],
    });

    await db.withCompanyDb(companyId, async tx => {
      await syncContractAssessmentReminders(tx, companyId, c1.contractId, { now, createdNow: true });
      await syncContractAssessmentReminders(tx, companyId, c2.contractId, { now, createdNow: true });
    });

    const list = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { customerId: custId })
    );
    assert.equal(list.items.length, 5);
    const dueDates = list.items.map(i => i.dueDate).sort();
    assert.deepEqual(dueDates, [
      '2027-05-18',
      '2027-06-01',
      '2027-07-18',
      '2027-09-01',
      '2027-09-17',
    ]);
  });

  // ── Scenario 5: Multiple departments under one school ───────────────
  it('5. Identifies both parent school and distinct department accounts in reminders', async () => {
    const parentId = await createTestCustomer(db, companyId, {
      name: 'Mzuzu Central School',
      accountRole: 'parent_school',
      phone: '+265999200000',
    });
    const sciId = await createTestCustomer(db, companyId, {
      name: 'Science Department',
      accountRole: 'department',
      parentCustomerId: parentId,
      departmentCode: 'SCI',
      phone: '+265999200001',
    });
    const humId = await createTestCustomer(db, companyId, {
      name: 'Humanities Department',
      accountRole: 'department',
      parentCustomerId: parentId,
      departmentCode: 'HUM',
      phone: '+265999200002',
    });

    const now = new Date('2027-04-01T06:00:00Z');
    const cSci = await createTestContract(db, companyId, {
      customerId: sciId,
      startDate: '2027-04-01',
      endDate: '2027-12-31',
      activatedAt: now.toISOString(),
      assessments: [
        { number: 1, label: 'Physics Practical', scheduledDate: '2027-06-10' },
        { number: 2, label: 'Chemistry Exam', scheduledDate: '2027-07-10' },
      ],
    });
    const cHum = await createTestContract(db, companyId, {
      customerId: humId,
      startDate: '2027-04-01',
      endDate: '2027-12-31',
      activatedAt: now.toISOString(),
      assessments: [
        { number: 1, label: 'History Paper 1', scheduledDate: '2027-06-12' },
        { number: 2, label: 'Geography Exam', scheduledDate: '2027-07-12' },
      ],
    });

    await db.withCompanyDb(companyId, async tx => {
      await syncContractAssessmentReminders(tx, companyId, cSci.contractId, { now, createdNow: true });
      await syncContractAssessmentReminders(tx, companyId, cHum.contractId, { now, createdNow: true });
    });

    const sciList = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { contractId: cSci.contractId })
    );
    const humList = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { contractId: cHum.contractId })
    );
    assert.ok(sciList.items[0].message.includes('Mzuzu Central School'));
    assert.ok(sciList.items[0].message.includes('Science Department'));
    assert.ok(sciList.items[0].message.includes('SCI'));
    assert.equal(sciList.items[0].deliveries?.[0]?.destination, '+265999200001');

    assert.ok(humList.items[0].message.includes('Mzuzu Central School'));
    assert.ok(humList.items[0].message.includes('Humanities Department'));
    assert.ok(humList.items[0].message.includes('HUM'));
    assert.equal(humList.items[0].deliveries?.[0]?.destination, '+265999200002');
  });

  // ── Scenarios 6, 7, 8, 9, 20: Reschedule, cancel assessment, cancel contract, expire contract, reactivate, completed ─
  it('6, 7, 8, 9 & 20. Handles reschedule, cancellation, contract cancel/expire/reactivate, and completed assessments', async () => {
    const custId = await createTestCustomer(db, companyId, {
      name: 'Zomba Catholic High',
      phone: '+265999100006',
    });
    const now = new Date('2027-04-01T06:00:00Z');
    const { contractId, assessmentIds } = await createTestContract(db, companyId, {
      customerId: custId,
      startDate: '2027-04-01',
      endDate: '2027-12-31',
      activatedAt: now.toISOString(),
      assessments: [
        { number: 1, label: 'Assessment One', scheduledDate: '2027-06-20' },
        { number: 2, label: 'Assessment Two', scheduledDate: '2027-07-20' },
        { number: 3, label: 'Assessment Three', scheduledDate: '2027-08-20', status: 'completed' },
      ],
    });

    await db.withCompanyDb(companyId, tx =>
      syncContractAssessmentReminders(tx, companyId, contractId, { now, createdNow: true })
    );

    // #20: Completed assessment gets NO reminder
    const a3 = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { assessmentId: assessmentIds[2] })
    );
    assert.equal(a3.items.length, 0);

    // #6: Reschedule Assessment One from 2027-06-20 -> 2027-06-30
    await db.withCompanyDb(companyId, async tx => {
      await tx.query(
        `UPDATE contract_assessment_milestones
            SET scheduled_date = '2027-06-30', schedule_version = schedule_version + 1
          WHERE company_id = $1 AND id = $2`,
        [companyId, assessmentIds[0]]
      );
      await syncContractAssessmentReminders(tx, companyId, contractId, { now });
    });

    const a1Rows = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { assessmentId: assessmentIds[0] })
    );
    assert.equal(a1Rows.items.length, 2); // old superseded kept for audit + new scheduled
    const activeA1 = a1Rows.items.filter(r => r.status === 'scheduled');
    const supersededA1 = a1Rows.items.filter(r => r.status === 'superseded');
    assert.equal(activeA1.length, 1);
    assert.equal(activeA1[0].dueDate, '2027-06-16');
    assert.equal(activeA1[0].scheduleVersion, 2);
    assert.equal(supersededA1.length, 1);

    // #7: Cancel Assessment Two
    await db.withCompanyDb(companyId, async tx => {
      await tx.query(
        `UPDATE contract_assessment_milestones
            SET status = 'cancelled', cancelled_at = NOW()
          WHERE company_id = $1 AND id = $2`,
        [companyId, assessmentIds[1]]
      );
      await syncContractAssessmentReminders(tx, companyId, contractId, { now });
    });
    const a2Rows = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { assessmentId: assessmentIds[1] })
    );
    assert.equal(a2Rows.items[0].status, 'cancelled');
    assert.equal(a2Rows.items[0].cancelReason, 'assessment_cancelled');

    // #8: Suspend then reactivate, then cancel contract
    await db.withCompanyDb(companyId, async tx => {
      await tx.query(
        `UPDATE printing_contracts SET status = 'suspended', suspended_at = NOW() WHERE company_id = $1 AND id = $2`,
        [companyId, contractId]
      );
      await syncContractAssessmentReminders(tx, companyId, contractId, { now });
    });
    let a1AfterSuspend = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { assessmentId: assessmentIds[0], status: 'scheduled' })
    );
    assert.equal(a1AfterSuspend.items.length, 0);

    // Reactivate -> eligibility recalculated, new scheduled reminder created
    await db.withCompanyDb(companyId, async tx => {
      await tx.query(
        `UPDATE printing_contracts SET status = 'active', resumed_at = NOW() WHERE company_id = $1 AND id = $2`,
        [companyId, contractId]
      );
      await syncContractAssessmentReminders(tx, companyId, contractId, { now });
    });
    a1AfterSuspend = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { assessmentId: assessmentIds[0], status: 'scheduled' })
    );
    assert.equal(a1AfterSuspend.items.length, 1);

    // Cancel contract -> cancels pending reminder
    await db.withCompanyDb(companyId, async tx => {
      await tx.query(
        `UPDATE printing_contracts SET status = 'cancelled', cancelled_at = NOW() WHERE company_id = $1 AND id = $2`,
        [companyId, contractId]
      );
      await syncContractAssessmentReminders(tx, companyId, contractId, { now });
    });
    const a1Cancelled = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { assessmentId: assessmentIds[0], status: 'scheduled' })
    );
    assert.equal(a1Cancelled.items.length, 0);

    // #9: Expired contract (end_date < today)
    const expContract = await createTestContract(db, companyId, {
      customerId: custId,
      startDate: '2027-01-01',
      endDate: '2027-03-15',
      activatedAt: '2027-01-01T06:00:00Z',
      assessments: [
        { number: 1, label: 'Old Exam 1', scheduledDate: '2027-03-10' },
        { number: 2, label: 'Old Exam 2', scheduledDate: '2027-03-14' },
      ],
    });
    await db.withCompanyDb(companyId, tx =>
      syncContractAssessmentReminders(tx, companyId, expContract.contractId, { now })
    );
    const expNotifs = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { contractId: expContract.contractId })
    );
    assert.equal(expNotifs.items.length, 0);
  });

  // ── Scenario 10: Assessment added fewer than 14 days before its date ─
  it('10. Applies explicit late-scheduling rule with recorded reason and does not auto-send unexpectedly', async () => {
    const custId = await createTestCustomer(db, companyId, {
      name: 'Late Schedule School',
      phone: '+265999100010',
    });
    const now = new Date('2027-05-10T06:00:00Z');
    const { contractId, assessmentIds } = await createTestContract(db, companyId, {
      customerId: custId,
      startDate: '2027-05-01',
      endDate: '2027-12-31',
      activatedAt: now.toISOString(),
      assessments: [
        { number: 1, label: 'Urgent Quiz', scheduledDate: '2027-05-16' }, // only 6 days away!
        { number: 2, label: 'Normal Exam', scheduledDate: '2027-06-20' },
      ],
    });

    await db.withCompanyDb(companyId, tx =>
      syncContractAssessmentReminders(tx, companyId, contractId, { now, createdNow: true })
    );

    const lateRows = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { assessmentId: assessmentIds[0], channel: 'whatsapp' })
    );
    assert.equal(lateRows.items.length, 1);
    assert.equal(lateRows.items[0].status, 'late_scheduled');
    assert.ok(lateRows.items[0].lateReason?.includes('6 calendar day(s)'));

    // Internal staff alert also emitted
    const staffAlerts = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { assessmentId: assessmentIds[0], channel: 'internal' })
    );
    assert.equal(staffAlerts.items.length, 1);

    // Scheduler tick must NOT silently auto-send late_scheduled notification
    let calls = 0;
    const sender: WhatsAppSenderFn = async () => {
      calls++;
      return { ok: true, deliveryState: 'sent' };
    };
    await processDueNotificationsForCompany(db, companyId, { now, sender, skipReconcile: true });
    assert.equal(calls, 0);
  });

  // ── Scenario 12, 13, 14, 15: Downtime recovery, repeated tick, concurrent workers, DB uniqueness ─
  it('12, 13, 14 & 15. Recovers overdue reminders after downtime, prevents duplicates under repeated & concurrent workers, and enforces DB unique index', async () => {
    const custId = await createTestCustomer(db, companyId, {
      name: 'Concurrency High School',
      phone: '+265999100014',
    });
    const createdAt = new Date('2027-08-01T06:00:00Z');
    const { contractId, assessmentIds } = await createTestContract(db, companyId, {
      customerId: custId,
      startDate: '2027-08-01',
      endDate: '2027-12-31',
      activatedAt: createdAt.toISOString(),
      assessments: [
        { number: 1, label: 'Recovery Exam', scheduledDate: '2027-09-01' }, // due 2027-08-18
        { number: 2, label: 'Future Exam', scheduledDate: '2027-12-15' },
      ],
    });

    // Scheduler was down until 2027-08-22 (4 days after due date, still before assessment date 2027-09-01)
    const recoveryNow = new Date('2027-08-22T09:00:00Z');
    await db.withCompanyDb(companyId, tx =>
      syncContractAssessmentReminders(tx, companyId, contractId, { now: recoveryNow })
    );

    // #15: Direct duplicate insert into DB MUST be rejected by unique index
    const rule = await db.withCompanyDb(companyId, tx =>
      getNotificationRuleByKey(tx, companyId, ASSESSMENT_REMINDER_RULE_KEY)
    );
    await assert.rejects(
      db.withCompanyDb(companyId, tx =>
        tx.query(
          `INSERT INTO notifications (
             company_id, rule_id, rule_key, event_type, category, priority, channel,
             title, message, recipient_type, assessment_id, schedule_version, status
           ) VALUES ($1,$2,$3,'assessment.scheduled_reminder','assessment','high','whatsapp',
             'Dup','Dup','customer',$4,1,'scheduled')`,
          [companyId, rule!.id, rule!.ruleKey, assessmentIds[0]]
        )
      ),
      /unique|duplicate/i
    );

    // #14: Launch 5 concurrent workers simultaneously
    const sentNotifIds: number[] = [];
    const slowSender: WhatsAppSenderFn = async p => {
      await new Promise(r => setTimeout(r, 25));
      sentNotifIds.push(p.notificationId);
      return { ok: true, mode: 'adapter', provider: 'test_wa', providerMessageId: `c-${p.notificationId}`, deliveryState: 'delivered' };
    };

    await Promise.all(
      [1, 2, 3, 4, 5].map(w =>
        processDueNotificationsForCompany(db, companyId, {
          now: recoveryNow,
          workerId: `concurrent-worker-${w}`,
          sender: slowSender,
          skipReconcile: true,
        })
      )
    );

    // Verify our Recovery Exam notification was delivered EXACTLY ONCE across all 5 workers
    const recRows = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { assessmentId: assessmentIds[0] })
    );
    const recId = recRows.items[0].id;
    assert.equal(sentNotifIds.filter(id => id === recId).length, 1);
    assert.equal(recRows.items[0].status, 'delivered');

    // #13: Repeated scheduler execution sends ZERO duplicates
    const repeat = await processDueNotificationsForCompany(db, companyId, {
      now: recoveryNow,
      sender: slowSender,
      skipReconcile: true,
    });
    assert.equal(repeat.delivered, 0);
    assert.equal(sentNotifIds.filter(id => id === recId).length, 1);
  });

  // ── Scenarios 16, 17, 18: Temporary failure & backoff, permanent failure, missing/invalid phone ─
  it('16, 17 & 18. Retries temporary WhatsApp failures with backoff, stops permanent failures, and flags missing/invalid phone numbers', async () => {
    const baseNow = new Date('2027-09-10T06:00:00Z');
    const dueNow = new Date('2027-09-12T06:00:00Z');

    // #16 Temporary failure -> backoff -> succeeds on attempt 2
    const cTemp = await createTestCustomer(db, companyId, { name: 'Temp Fail School', phone: '+265999300001' });
    const emitTemp = await db.withCompanyDb(companyId, tx =>
      emitNotificationEvent(tx, companyId, adminActor, {
        eventType: 'assessment.scheduled_reminder',
        category: 'assessment',
        priority: 'high',
        channel: 'whatsapp',
        title: 'Temp retry test',
        message: 'Reminder message',
        customerId: cTemp,
        recipientCustomerId: cTemp,
        scheduledFor: baseNow,
      })
    );
    const tempId = emitTemp.notification!.id;

    let tempAttempts = 0;
    const flakySender: WhatsAppSenderFn = async p => {
      if (p.notificationId === tempId) {
        tempAttempts++;
        if (tempAttempts === 1) {
          return { ok: false, permanent: false, errorCode: 'RATE_LIMITED', errorMessage: '429 temporary throttle' };
        }
      }
      return { ok: true, provider: 'test_wa', providerMessageId: `ok-${p.notificationId}-${Date.now()}`, deliveryState: 'delivered' };
    };

    const r1 = await processDueNotificationsForCompany(db, companyId, {
      now: dueNow,
      sender: flakySender,
      retryBaseMs: 60_000,
      skipReconcile: true,
    });
    assert.equal(r1.retried, 1);

    // Immediately re-running BEFORE backoff expires should NOT claim it
    const rTooSoon = await processDueNotificationsForCompany(db, companyId, {
      now: new Date(dueNow.getTime() + 10_000),
      sender: flakySender,
      retryBaseMs: 60_000,
      skipReconcile: true,
    });
    assert.equal(rTooSoon.claimed, 0);

    // After backoff expires -> succeeds on attempt 2
    const r2 = await processDueNotificationsForCompany(db, companyId, {
      now: new Date(dueNow.getTime() + 65_000),
      sender: flakySender,
      retryBaseMs: 60_000,
      skipReconcile: true,
    });
    assert.ok(r2.delivered >= 1);
    assert.equal(tempAttempts, 2);

    const tempAfter = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { customerId: cTemp })
    );
    const tempRec = tempAfter.items.find(i => i.id === tempId)!;
    assert.equal(tempRec.status, 'delivered');
    assert.equal(tempRec.deliveries?.[0]?.attemptCount, 2);
    assert.equal(tempRec.deliveries?.[0]?.attemptHistory.length, 2);

    // #17 Permanent provider failure stops retrying
    const cPerm = await createTestCustomer(db, companyId, { name: 'Perm Fail School', phone: '+265999300002' });
    await db.withCompanyDb(companyId, tx =>
      emitNotificationEvent(tx, companyId, adminActor, {
        eventType: 'assessment.scheduled_reminder',
        category: 'assessment',
        priority: 'high',
        channel: 'whatsapp',
        title: 'Perm fail test',
        message: 'Reminder message',
        customerId: cPerm,
        recipientCustomerId: cPerm,
        scheduledFor: baseNow,
      })
    );
    let permAttempts = 0;
    const permSender: WhatsAppSenderFn = async () => {
      permAttempts++;
      return { ok: false, permanent: true, errorCode: '63003', errorMessage: 'Recipient not on WhatsApp' };
    };
    await processDueNotificationsForCompany(db, companyId, { now: dueNow, sender: permSender, skipReconcile: true });
    await processDueNotificationsForCompany(db, companyId, {
      now: new Date(dueNow.getTime() + 3600_000),
      sender: permSender,
      skipReconcile: true,
    });
    assert.equal(permAttempts, 1); // never retried automatically

    // #18 Missing & invalid phone numbers fail permanently & can be fixed and retried manually
    const cNoPhone = await createTestCustomer(db, companyId, { name: 'No Phone School', phone: '' });
    const cBadPhone = await createTestCustomer(db, companyId, { name: 'Bad Phone School', phone: 'not-a-phone@example.com' });
    const nMissing = await db.withCompanyDb(companyId, tx =>
      emitNotificationEvent(tx, companyId, adminActor, {
        eventType: 'assessment.scheduled_reminder',
        category: 'assessment',
        channel: 'whatsapp',
        title: 'Missing phone reminder',
        message: 'Reminder',
        customerId: cNoPhone,
        recipientCustomerId: cNoPhone,
        scheduledFor: baseNow,
      })
    );
    await db.withCompanyDb(companyId, tx =>
      emitNotificationEvent(tx, companyId, adminActor, {
        eventType: 'assessment.scheduled_reminder',
        category: 'assessment',
        channel: 'whatsapp',
        title: 'Bad phone reminder',
        message: 'Reminder',
        customerId: cBadPhone,
        recipientCustomerId: cBadPhone,
        scheduledFor: baseNow,
      })
    );

    const pRes = await processDueNotificationsForCompany(db, companyId, { now: dueNow, skipReconcile: true });
    assert.ok(pRes.failedPermanent >= 2);

    // Fix customer's phone and trigger authorized manual retry -> click-to-chat prepared honestly!
    await db.withCompanyDb(companyId, tx =>
      tx.query(`UPDATE customers SET phone = '+265999444555' WHERE company_id = $1 AND id = $2`, [companyId, cNoPhone])
    );
    const retried = await retryNotification(db, companyId, adminActor, nMissing.notification!.id, { now: dueNow });
    assert.equal(retried.status, 'prepared'); // NOT 'sent' or 'delivered'!
    const waDel = retried.deliveries!.find(d => d.channel === 'whatsapp')!;
    assert.equal(waDel.deliveryStatus, 'prepared');
    assert.ok(waDel.whatsappUrl?.startsWith('https://wa.me/265999444555'));

    // Honest lifecycle: opening WhatsApp does NOT mark notification as sent!
    const opened = await db.withCompanyDb(companyId, tx =>
      transitionDeliveryLifecycle(tx, companyId, adminActor, waDel.id, 'opened')
    );
    assert.equal(opened.deliveryStatus, 'opened');
    assert.ok(opened.openedAt);
    assert.equal(opened.userConfirmedSentAt, null);

    // Confirm sent -> marks notification sent
    const confirmed = await db.withCompanyDb(companyId, tx =>
      transitionDeliveryLifecycle(tx, companyId, adminActor, waDel.id, 'user_confirmed_sent')
    );
    assert.equal(confirmed.deliveryStatus, 'user_confirmed_sent');
    assert.ok(confirmed.userConfirmedSentAt);

    // Customer communication history contains distinct timestamps & attempt log
    const hist = await db.withCompanyDb(companyId, tx =>
      getCustomerCommunicationHistory(tx, companyId, cNoPhone)
    );
    assert.equal(hist.length, 1);
    assert.ok(hist[0].preparedAt);
    assert.ok(hist[0].openedAt);
    assert.ok(hist[0].userConfirmedSentAt);
    assert.equal(hist[0].confirmedDeliveredAt, null);
    assert.equal(hist[0].attemptHistory.length, 2); // 1 failed + 1 prepared
  });

  // ── Protected rule, read/unread, and REST API RBAC (401/403) ────────
  it('Enforces protected 14-day rule guard, read/unread state, and REST API RBAC (401 unauth)', async () => {
    const rule = await db.withCompanyDb(companyId, tx =>
      getNotificationRuleByKey(tx, companyId, ASSESSMENT_REMINDER_RULE_KEY)
    );
    assert.equal(rule!.isSystemProtected, true);

    // Non-admin blocked
    await assert.rejects(
      db.withCompanyDb(companyId, tx =>
        updateNotificationRule(
          tx,
          companyId,
          { userId: 2, username: 'bk', role: 'Bookkeeper' },
          rule!.id,
          { isEnabled: false }
        )
      ),
      /Administrator/i
    );

    // Admin without explicit confirmProtectedOverride blocked from disabling
    await assert.rejects(
      db.withCompanyDb(companyId, tx =>
        updateNotificationRule(tx, companyId, adminActor, rule!.id, { isEnabled: false })
      ),
      /confirmProtectedOverride/i
    );

    // Read / unread / mark-all-read
    const ev = await db.withCompanyDb(companyId, tx =>
      emitNotificationEvent(tx, companyId, adminActor, {
        eventType: 'inventory.low_stock',
        ruleKey: 'low_stock_alert',
        category: 'inventory',
        title: 'Low stock A4 paper',
        message: 'A4 bond paper below reorder point',
      })
    );
    const nid = ev.notification!.id;
    await db.withCompanyDb(companyId, tx => markNotificationRead(tx, companyId, 1, nid));
    let item = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { category: 'inventory' })
    );
    assert.equal(item.items.find(i => i.id === nid)?.isRead, true);

    await db.withCompanyDb(companyId, tx => markNotificationUnread(tx, companyId, 1, nid));
    item = await db.withCompanyDb(companyId, tx =>
      listNotifications(tx, companyId, 1, { category: 'inventory' })
    );
    assert.equal(item.items.find(i => i.id === nid)?.isRead, false);

    await db.withCompanyDb(companyId, tx => markAllNotificationsRead(tx, companyId, 1));
    const afterAll = await db.withCompanyDb(companyId, tx => getUnreadNotificationCount(tx, companyId, 1));
    assert.equal(afterAll.unread, 0);

    // Unauthenticated API request returns 401
    const app = createApiExpressApp(db);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = (server.address() as { port: number }).port;
      const res = await fetch(`http://127.0.0.1:${port}/api/notifications`);
      assert.equal(res.status, 401);
      const res2 = await fetch(`http://127.0.0.1:${port}/api/notifications/rules`);
      assert.equal(res2.status, 401);
    } finally {
      server.close();
    }
  });

  // ── Scenario 11: Real application restart with persistent file-backed DB ─
  it('11. Persists pending assessment reminders across full database/application restart and delivers via runTenantTick', async () => {
    const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-notif-restart-'));
    const pgDir = path.join(persistDir, 'pgdata');
    let contractId = 0;
    let assessmentId = 0;

    try {
      // Boot 1: create active contract & schedule pending reminder, then shut down DB
      const boot1 = await setupIsolatedDb({ dataDir: pgDir });
      try {
        const custId = await createTestCustomer(boot1.db, 1, {
          name: 'Restart Recovery Academy',
          phone: '+265999888777',
        });
        const t0 = new Date('2027-06-01T06:00:00Z');
        const created = await createTestContract(boot1.db, 1, {
          customerId: custId,
          startDate: '2027-06-01',
          endDate: '2027-12-31',
          activatedAt: t0.toISOString(),
          assessments: [
            { number: 1, label: 'Restart Exam 1', scheduledDate: '2027-07-01' }, // due 2027-06-17
            { number: 2, label: 'Restart Exam 2', scheduledDate: '2027-09-01' },
          ],
        });
        contractId = created.contractId;
        assessmentId = created.assessmentIds[0];
        await boot1.db.withCompanyDb(1, tx =>
          syncContractAssessmentReminders(tx, 1, contractId, { now: t0, createdNow: true })
        );
      } finally {
        await boot1.db.close();
        fs.rmSync(boot1.tmpDir, { recursive: true, force: true });
      }

      // Boot 2: fresh ServerDatabase instance reopening persisted pgDir
      const boot2 = await setupIsolatedDb({ dataDir: pgDir });
      try {
        const pendingBefore = await boot2.db.withCompanyDb(1, tx =>
          listNotifications(tx, 1, 1, { assessmentId })
        );
        assert.equal(pendingBefore.items.length, 1);
        assert.equal(pendingBefore.items[0].status, 'scheduled');
        assert.equal(pendingBefore.items[0].dueDate, '2027-06-17');

        // Run full persistent scheduler tick on due date
        const tick = await runTenantTick(boot2.db, 1, new Date('2027-06-17T06:05:00Z'));
        assert.equal(tick.leased, true);
        assert.ok((tick.notifications?.prepared ?? 0) >= 1);

        const afterTick = await boot2.db.withCompanyDb(1, tx =>
          listNotifications(tx, 1, 1, { assessmentId, channel: 'whatsapp' })
        );
        assert.equal(afterTick.items[0].status, 'prepared');
      } finally {
        await boot2.db.close();
        fs.rmSync(boot2.tmpDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(persistDir, { recursive: true, force: true });
    }
  });
});
