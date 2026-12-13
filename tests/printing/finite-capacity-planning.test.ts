/**
 * Finite-Capacity Production Planning & Scheduling Engine integration tests.
 * Exercises shift calendars, exceptions, speed_ppm duration math, multi-day spillover,
 * auto-scheduling priority/duplex/lock rules, conflict detection, bottleneck & delay forecasts,
 * and deterministic predictive risk alerts against real Express routes + PGlite.
 */
import assert from 'node:assert/strict';
import { startTestServer, loginAdmin } from '../helpers/testServer.ts';
import { runPredictiveChecks } from '../../src/server/services/predictiveService.ts';

async function main() {
  const srv = await startTestServer({ seedDemo: true });
  try {
    const admin = await loginAdmin(srv.baseUrl);
    const c = admin.client;
    const db: any = srv.db;

    const companyId = await db.withSystemDb(async (tx: any) =>
      Number((await tx.query(`SELECT id FROM companies ORDER BY id LIMIT 1`)).rows[0].id)
    );
    const adminId = await db.withSystemDb(async (tx: any) =>
      Number((await tx.query(`SELECT id FROM users WHERE username = 'admin'`)).rows[0].id)
    );

    // Clear any seeded demo machines/jobs/slots/alerts in this test DB so capacity math is isolated and exact
    const seeded = await db.withCompanyDb(
      companyId,
      async (tx: any) => {
        await tx.query(`DELETE FROM production_schedule_slots WHERE company_id = $1`, [companyId]);
        await tx.query(`DELETE FROM machine_calendar_exceptions WHERE company_id = $1`, [companyId]);
        await tx.query(`DELETE FROM machine_shift_calendars WHERE company_id = $1`, [companyId]);
        await tx.query(`DELETE FROM machine_downtime_events WHERE company_id = $1`, [companyId]);
        await tx.query(`UPDATE printing_jobs SET status = 'completed' WHERE company_id = $1`, [companyId]);
        await tx.query(`UPDATE printing_machines SET status = 'retired' WHERE company_id = $1`, [companyId]);

        // Press A: 100 ppm active duplex digital press
        const mA = await tx.query(
          `INSERT INTO printing_machines (
             company_id, machine_code, name, machine_type, speed_ppm, supports_duplex, max_paper_size, status
           ) VALUES ($1, 'PRESS-CAP-A', 'Heidelberg Digital Pro 100', 'digital_press', 100, TRUE, 'SRA3', 'active')
           RETURNING id`,
          [companyId]
        );
        // Press B: 50 ppm active simplex-only photocopier
        const mB = await tx.query(
          `INSERT INTO printing_machines (
             company_id, machine_code, name, machine_type, speed_ppm, supports_duplex, max_paper_size, status
           ) VALUES ($1, 'PRESS-CAP-B', 'Simplex Copy 50', 'photocopier', 50, FALSE, 'A4', 'active')
           RETURNING id`,
          [companyId]
        );
        // Press C: Offline maintenance press (must NOT receive auto-scheduled jobs)
        const mC = await tx.query(
          `INSERT INTO printing_machines (
             company_id, machine_code, name, machine_type, speed_ppm, supports_duplex, max_paper_size, status
           ) VALUES ($1, 'PRESS-CAP-M', 'Offline Maintenance Press', 'offset_press', 120, TRUE, 'SRA3', 'maintenance')
           RETURNING id`,
          [companyId]
        );

        const paperRes = await tx.query(
          `SELECT id FROM inventory_items WHERE company_id = $1 AND item_type = 'raw_material' ORDER BY id ASC LIMIT 1`,
          [companyId]
        );
        const tonerRes = await tx.query(
          `SELECT id FROM inventory_items WHERE company_id = $1 AND item_type = 'raw_material' ORDER BY id DESC LIMIT 1`,
          [companyId]
        );
        const paperId = Number(paperRes.rows[0].id);
        const tonerId = Number(tonerRes.rows[0].id);

        // Job 1 (Urgent, Duplex, 30,000 impressions -> @100 ppm = 300 min run + 60 min setup = 360 min = 6h)
        // With 4h/day shift on Mon/Tue/Wed -> spans 2 working days!
        const j1 = await tx.query(
          `INSERT INTO printing_jobs (
             company_id, job_number, job_type, customer_name, raw_paper_item_id, raw_toner_item_id,
             title, pages, copies, print_side, sheets_used, impressions_used,
             job_date, due_date, priority_level, setup_minutes, status
           ) VALUES (
             $1, 'JOB-FC-101', 'exam_paper', 'Kabwe High School', $2, $3,
             'Urgent Duplex Midterm Exam', 30, 1000, 'Duplex', 15000, 30000,
             '2026-06-01', '2026-06-01', 'urgent', 60, 'queued'
           ) RETURNING id`,
          [companyId, paperId, tonerId]
        );

        // Job 2 (Normal, Single-Sided, 6,000 impressions -> @100 ppm = 60m or @50 ppm = 120m + 15m setup)
        const j2 = await tx.query(
          `INSERT INTO printing_jobs (
             company_id, job_number, job_type, customer_name, raw_paper_item_id, raw_toner_item_id,
             title, pages, copies, print_side, sheets_used, impressions_used,
             job_date, due_date, priority_level, setup_minutes, status
           ) VALUES (
             $1, 'JOB-FC-102', 'general_print', 'Copperbelt Academy', $2, $3,
             'Simplex Workbook Batch', 10, 600, 'Single-Sided', 6000, 6000,
             '2026-06-01', '2026-06-03', 'normal', 15, 'budget_approved'
           ) RETURNING id`,
          [companyId, paperId, tonerId]
        );

        // Job 3 (High priority, Duplex, 48,000 impressions -> 480m run + 60m setup = 9h on 100 ppm press)
        const j3 = await tx.query(
          `INSERT INTO printing_jobs (
             company_id, job_number, job_type, customer_name, raw_paper_item_id, raw_toner_item_id,
             title, pages, copies, print_side, sheets_used, impressions_used,
             job_date, due_date, priority_level, setup_minutes, status
           ) VALUES (
             $1, 'JOB-FC-103', 'exam_paper', 'Lusaka Girls School', $2, $3,
             'Mock National Exam Pack', 48, 1000, 'Duplex', 24000, 48000,
             '2026-06-01', '2026-06-02', 'high', 60, 'queued'
           ) RETURNING id`,
          [companyId, paperId, tonerId]
        );

        return {
          pressAId: Number(mA.rows[0].id),
          pressBId: Number(mB.rows[0].id),
          pressCId: Number(mC.rows[0].id),
          job1Id: Number(j1.rows[0].id),
          job2Id: Number(j2.rows[0].id),
          job3Id: Number(j3.rows[0].id),
        };
      },
      adminId
    );

    // 1. Configure custom 7-day shift calendar on Press A & Press B: Mon-Fri 08:00-12:00 UTC (4h/day @ 100%)
    const fourHourShifts = [0, 1, 2, 3, 4, 5, 6].map(dow => ({
      dayOfWeek: dow,
      shiftName: dow >= 1 && dow <= 5 ? 'Morning Shift (4h)' : 'Weekend Off',
      isWorkingDay: dow >= 1 && dow <= 5,
      startMinute: 480, // 08:00
      endMinute: 720,   // 12:00
      efficiencyPct: 100,
    }));

    const shiftResA = await c.request('PUT', `/api/production/machines/${seeded.pressAId}/shifts`, {
      body: { shifts: fourHourShifts },
    });
    assert.equal(shiftResA.status, 200, shiftResA.text);
    assert.equal(shiftResA.json.shifts.length, 7);

    const shiftResB = await c.request('PUT', `/api/production/machines/${seeded.pressBId}/shifts`, {
      body: { shifts: fourHourShifts },
    });
    assert.equal(shiftResB.status, 200, shiftResB.text);

    // 2. Add & remove calendar exception (Maintenance blackout on Tue 2026-06-02 09:00-11:00 UTC on Press A, plus temporary holiday deleted right after)
    const maintRes = await c.request(
      'POST',
      `/api/production/machines/${seeded.pressAId}/calendar-exceptions`,
      {
        body: {
          exceptionType: 'maintenance',
          title: 'Fuser Roller Replacement',
          startAt: '2026-06-02T09:00:00.000Z',
          endAt: '2026-06-02T11:00:00.000Z',
          notes: 'Blocks 2h on Tuesday morning',
        },
      }
    );
    assert.equal(maintRes.status, 201, maintRes.text);
    assert.equal(maintRes.json.exception.exceptionType, 'maintenance');

    const tempHoliday = await c.request(
      'POST',
      '/api/production/machines/0/calendar-exceptions',
      {
        body: {
          exceptionType: 'holiday',
          title: 'Temp Holiday To Delete',
          startAt: '2026-06-10T00:00:00.000Z',
          endAt: '2026-06-10T23:59:59.000Z',
        },
      }
    );
    assert.equal(tempHoliday.status, 201, tempHoliday.text);
    const delHoliday = await c.request(
      'DELETE',
      `/api/production/calendar-exceptions/${tempHoliday.json.exception.id}`
    );
    assert.equal(delHoliday.status, 200, delHoliday.text);

    // 3. Dry-run and execute Finite-Capacity Auto-Scheduler anchored at Mon 2026-06-01T08:00:00.000Z
    const anchorIso = '2026-06-01T08:00:00.000Z';
    const dryRes = await c.request('POST', '/api/production/planning/auto-schedule', {
      body: { startAt: anchorIso, horizonDays: 7, dryRun: true },
    });
    assert.equal(dryRes.status, 200, dryRes.text);
    assert.equal(dryRes.json.dryRun, true);
    assert.equal(dryRes.json.scheduledCount, 3);

    const autoRes = await c.request('POST', '/api/production/planning/auto-schedule', {
      body: { startAt: anchorIso, horizonDays: 7, dryRun: false },
    });
    assert.equal(autoRes.status, 200, autoRes.text);
    assert.equal(autoRes.json.scheduledCount, 3);
    const placements: any[] = autoRes.json.placements;

    // Verify Job 1 (Urgent duplex 360 min) goes onto Press A starting Mon 08:00, spills across Mon (4h = 240m) -> Tue 08:00-09:00 (60m), skips 09:00-11:00 maintenance -> Tue 11:00-12:00 (60m) = ends 2026-06-02T12:00:00.000Z!
    const p1 = placements.find(p => p.jobId === seeded.job1Id);
    assert.ok(p1, 'Job 1 placement must exist');
    assert.equal(p1.machineId, seeded.pressAId, 'Duplex job must schedule onto duplex Press A');
    assert.equal(p1.totalMinutes, 360);
    assert.equal(p1.scheduledStart, '2026-06-01T08:00:00.000Z');
    assert.equal(
      p1.scheduledEnd,
      '2026-06-02T12:00:00.000Z',
      `Expected spillover across Mon 4h + Tue 1h + maintenance skip + Tue 1h -> 2026-06-02T12:00:00.000Z, got ${p1.scheduledEnd}`
    );

    // Verify Job 3 (High priority duplex) ALSO schedules on Press A starting Wed 2026-06-03T08:00:00.000Z (after Job 1) and never onto Press B (simplex) or Press C (maintenance)
    const p3 = placements.find(p => p.jobId === seeded.job3Id);
    assert.ok(p3, 'Job 3 placement must exist');
    assert.equal(p3.machineId, seeded.pressAId);
    assert.ok(new Date(p3.scheduledStart).getTime() >= new Date(p1.scheduledEnd).getTime());

    // Verify Press C (maintenance) received zero slots
    assert.ok(!placements.some(p => p.machineId === seeded.pressCId), 'Maintenance machine must stay idle');

    // Verify Job 2 (Simplex) picked Press B (finished earliest: Mon 08:00 + 135m = Mon 10:15)
    const p2 = placements.find(p => p.jobId === seeded.job2Id);
    assert.ok(p2, 'Job 2 placement must exist');
    assert.equal(p2.machineId, seeded.pressBId);
    assert.equal(p2.scheduledStart, '2026-06-01T08:00:00.000Z');
    assert.equal(p2.scheduledEnd, '2026-06-01T10:15:00.000Z');

    // 4. Lock Job 2 slot and verify auto-schedule preserves locked slots
    const lockRes = await c.request('PATCH', `/api/production/jobs/${seeded.job2Id}/planning`, {
      body: { scheduleLocked: true, priorityLevel: 'low' },
    });
    assert.equal(lockRes.status, 200, lockRes.text);
    const autoAfterLock = await c.request('POST', '/api/production/planning/auto-schedule', {
      body: { startAt: anchorIso, horizonDays: 7, respectLocked: true },
    });
    assert.equal(autoAfterLock.status, 200, autoAfterLock.text);
    assert.ok(autoAfterLock.json.lockedCount >= 1, 'Locked Job 2 slot must be preserved');

    // 5. Conflict detection tests:
    // 5a) Double-booking Press A at Mon 08:30 without allowConflicts must fail 409
    const rejectOverlap = await c.request('POST', '/api/production/planning/schedule-job', {
      body: {
        jobId: seeded.job2Id,
        machineId: seeded.pressAId,
        scheduledStart: '2026-06-01T08:30:00.000Z',
        allowConflicts: false,
      },
    });
    assert.equal(rejectOverlap.status, 409, `Expected 409 conflict rejection, got ${rejectOverlap.status}: ${rejectOverlap.text}`);

    // 5b) Force a conflicting manual placement on Press B with a DUPLEX job (Job 3) at midnight (outside shift) overlapping Job 2 or maintenance:
    // First log downtime on Press B 08:00-09:00 UTC on 2026-06-04, then manually place Job 3 on Press B at 2026-06-04T02:00:00Z..10:00:00Z with allowConflicts: true
    const dtRes = await c.request('POST', `/api/production/machines/${seeded.pressBId}/downtime`, {
      body: {
        reasonCode: 'breakdown',
        reason: 'Paper feed roller repair',
        startedAt: '2026-06-04T08:30:00.000Z',
        endedAt: '2026-06-04T09:30:00.000Z',
      },
    });
    assert.equal(dtRes.status, 201, dtRes.text);

    const forceConflict = await c.request('POST', '/api/production/planning/schedule-job', {
      body: {
        jobId: seeded.job3Id,
        machineId: seeded.pressBId,
        scheduledStart: '2026-06-04T02:00:00.000Z',
        scheduledEnd: '2026-06-04T10:00:00.000Z',
        allowConflicts: true,
      },
    });
    assert.equal(forceConflict.status, 201, forceConflict.text);

    const conflictsRes = await c.request('GET', '/api/production/planning/conflicts');
    assert.equal(conflictsRes.status, 200, conflictsRes.text);
    const conflictTypes = new Set((conflictsRes.json.conflicts as any[]).map(x => x.conflictType));
    assert.ok(conflictTypes.has('downtime_overlap'), `Expected downtime_overlap in ${[...conflictTypes]}`);
    assert.ok(conflictTypes.has('outside_shift'), `Expected outside_shift in ${[...conflictTypes]}`);
    assert.ok(conflictTypes.has('capability_mismatch'), `Expected capability_mismatch (duplex on Press B) in ${[...conflictTypes]}`);

    // Test machine_overlap explicitly by forcing Job 2 onto Press A during Job 1's window
    const overlapSlot = await c.request('POST', '/api/production/planning/schedule-job', {
      body: {
        jobId: seeded.job2Id,
        machineId: seeded.pressAId,
        scheduledStart: '2026-06-01T09:00:00.000Z',
        scheduledEnd: '2026-06-01T11:30:00.000Z',
        allowConflicts: true,
      },
    });
    assert.equal(overlapSlot.status, 201, overlapSlot.text);
    const conflictsAfterOverlap = await c.request('GET', '/api/production/planning/conflicts');
    const types2 = new Set((conflictsAfterOverlap.json.conflicts as any[]).map(x => x.conflictType));
    assert.ok(types2.has('machine_overlap'), `Expected machine_overlap in ${[...types2]}`);

    // 6. Overview, Bottleneck & Delay Forecast verification
    const overviewRes = await c.request(
      'GET',
      `/api/production/planning/overview?horizonDays=3&anchorAt=${encodeURIComponent(anchorIso)}`
    );
    assert.equal(overviewRes.status, 200, overviewRes.text);
    const ov = overviewRes.json;
    assert.ok(ov.summary.activeJobs >= 3);
    assert.ok(ov.summary.conflictCount >= 3);
    assert.ok(ov.summary.delayedJobCount >= 1, 'Job 1 due 2026-06-01 finishes 2026-06-02 -> delayed');

    const bottlenecksRes = await c.request('GET', '/api/production/planning/bottlenecks?horizonDays=3');
    assert.equal(bottlenecksRes.status, 200, bottlenecksRes.text);
    assert.ok(bottlenecksRes.json.bottlenecks.length >= 1, 'Expected at least one bottleneck machine');
    assert.ok(bottlenecksRes.json.delayedJobs.length >= 1, 'Expected delayedJobs list to contain late jobs');

    // 7. Predictive checks emit deterministic production_bottleneck & schedule_delay_risk alerts
    await db.withCompanyDb(companyId, (tx: any) => runPredictiveChecks(tx, companyId), adminId);
    const alertTypes = await db.withCompanyDb(
      companyId,
      async (tx: any) =>
        (
          await tx.query(
            `SELECT anomaly_type FROM ai_anomaly_alerts WHERE company_id = $1 AND status = 'open'`,
            [companyId]
          )
        ).rows.map((r: any) => r.anomaly_type),
      adminId
    );
    assert.ok(
      alertTypes.includes('schedule_delay_risk') || alertTypes.includes('production_bottleneck'),
      `Expected deterministic planning alerts in ai_anomaly_alerts, got ${JSON.stringify(alertTypes)}`
    );

    // 8. Delete one schedule slot cleanly
    const delSlot = await c.request(
      'DELETE',
      `/api/production/planning/slots/${overlapSlot.json.slot.id}`
    );
    assert.equal(delSlot.status, 200, delSlot.text);
    assert.equal(delSlot.json.deleted, true);

    console.log('✅ All finite-capacity production planning backend & API integration tests passed');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
