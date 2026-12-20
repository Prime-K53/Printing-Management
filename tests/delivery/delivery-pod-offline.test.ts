import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

class Client {
  public cookie = '';
  constructor(private baseUrl: string) {}
  async req(method: string, pathname: string, body?: unknown) {
    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, text, json };
  }
}

const VALID_SIGNATURE_PNG =
  'data:image/png;base64,' +
  Buffer.from('89504e470d0a1a0a0000000d4948445200000040000000200806000000aa6971de' + '00'.repeat(120), 'hex').toString('base64');

const VALID_PHOTO_JPEG =
  'data:image/jpeg;base64,' +
  Buffer.from('ffd8ffe000104a46494600010101004800480000' + 'ab'.repeat(140), 'hex').toString('base64');

const results: Array<{ name: string; passed: boolean; error?: string }> = [];

async function testCase(name: string, fn: () => Promise<void>) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, passed: true });
    console.log(`  [PASS] (${Date.now() - started}ms) ${name}`);
  } catch (err: any) {
    const msg = err?.message || String(err);
    results.push({ name, passed: false, error: msg });
    console.error(`  [FAIL] (${Date.now() - started}ms) ${name} — ${msg}`);
  }
}

async function main() {
  console.log('=== Comprehensive Delivery Lifecycle, POD, GPS, RBAC & Sync Acceptance Suite ===\n');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-dn-pod-'));
  const cfg = { ...loadServerConfig(), nodeEnv: 'test', isProduction: false, attachmentsDir: tmpDir };
  const db: ServerDatabase = await createServerDatabase(cfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const admin = new Client(baseUrl);
  const prodMgr = new Client(baseUrl);

  let companyId = 1;
  let customerId = 1;
  let driverId = 0;
  let expiredDriverId = 0;
  let vehicleId = 0;
  let invoiceId = 0;
  let invoiceDnId = 0;
  let salesOrderId = 0;
  let soDnId = 0;

  try {
    await testCase('Auth login as Admin and ProductionManager', async () => {
      const a = await admin.req('POST', '/api/auth/login', {
        identifier: 'admin',
        password: 'PrintingAdmin#2026',
      });
      assert.equal(a.status, 200, a.text);
      companyId = a.json?.activeCompanyId || 1;

      const p = await prodMgr.req('POST', '/api/auth/login', {
        identifier: 'production',
        password: 'PrintingAdmin#2026',
      });
      assert.equal(p.status, 200, p.text);

      const custRes = await admin.req('POST', '/api/customers', {
        name: 'Lilongwe Corporate Logistics',
        companyName: 'Lilongwe Corporate Logistics',
        customerType: 'corporate',
        shippingAddress: 'Plot 42, Kamuzu Procession Rd, Lilongwe',
      });
      assert.equal(custRes.status, 201, custRes.text);
      customerId = Number(custRes.json.customer.id);
    });

    await testCase('Scenario 1 & 2: Auto-generated DN from Invoice starts Prepared & blocks duplicates', async () => {
      const invRes = await admin.req('POST', '/api/invoices', {
        customerId,
        invoiceDate: '2026-12-01',
        dueDate: '2026-12-15',
        taxRate: 0,
        lines: [
          { description: 'Annual Report Booklets', quantity: 250, rate: 45, taxable: false },
          { description: 'Presentation Folders', quantity: 100, rate: 20, taxable: false },
        ],
      });
      assert.equal(invRes.status, 201, invRes.text);
      invoiceId = Number(invRes.json.invoice.id);

      const dnRes = await admin.req('POST', '/api/delivery/notes/from-invoice', {
        invoiceId,
        dispatchDate: '2026-12-02',
      });
      assert.equal(dnRes.status, 201, dnRes.text);
      const dn = dnRes.json.deliveryNote;
      invoiceDnId = Number(dn.id);

      assert.equal(dn.status, 'prepared', 'Initial status must ALWAYS be prepared');
      assert.equal(dn.deliveredAt, null, 'deliveredAt must be null on creation');
      assert.equal(dn.invoiceId, invoiceId);
      assert.match(dn.deliveryAddress || '', /Lilongwe/);
      assert.equal(dn.lines.length, 2);
      assert.ok(dn.deliveryNumber.startsWith('DN'));

      // Duplicate creation blocked with 409
      const dupRes = await admin.req('POST', '/api/delivery/notes/from-invoice', {
        invoiceId,
        dispatchDate: '2026-12-02',
      });
      assert.equal(dupRes.status, 409, dupRes.text);
    });

    await testCase('Scenario 1b: Auto-generated DN from Sales Order starts Prepared & prevents duplicate active DN', async () => {
      const itemRow = await db.withCompanyDb(companyId, async tx => {
        const r = await tx.query<any>(
          `SELECT id FROM inventory_items WHERE company_id = $1 AND item_type = 'stationery' ORDER BY id ASC LIMIT 1`,
          [companyId]
        );
        const itemId = Number(r.rows[0].id);
        await tx.query(`UPDATE inventory_items SET on_hand = 50, reserved_qty = 0 WHERE company_id = $1 AND id = $2`, [
          companyId,
          itemId,
        ]);
        const est = await tx.query<any>(
          `INSERT INTO estimates (company_id, estimate_number, customer_id, estimate_date, status, subtotal, tax_rate, tax_amount, total, total_cost)
           VALUES ($1, $2, $3, '2026-12-01', 'accepted', 400, 0, 0, 400, 100) RETURNING id`,
          [companyId, `EST-DN-SO-${Date.now()}`, customerId]
        );
        const estId = Number(est.rows[0].id);
        await tx.query(
          `INSERT INTO estimate_lines (company_id, estimate_id, line_order, item_id, description, quantity, unit_cost, rate, amount, taxable)
           VALUES ($1, $2, 1, $3, 'Receipt Books A5', 4, 25, 100, 400, false)`,
          [companyId, estId, itemId]
        );
        return { estId };
      });

      const conv = await admin.req('POST', `/api/estimates/${itemRow.estId}/convert-to-sales-order`, {});
      assert.equal(conv.status, 201, conv.text);
      salesOrderId = Number(conv.json.salesOrder.id);

      const conf = await admin.req('POST', `/api/sales-orders/${salesOrderId}/confirm`, {});
      assert.equal(conf.status, 200, conf.text);

      const dnRes = await admin.req('POST', '/api/delivery/notes/from-sales-order', { salesOrderId });
      assert.equal(dnRes.status, 201, dnRes.text);
      const dn = dnRes.json.deliveryNote;
      soDnId = Number(dn.id);
      assert.equal(dn.status, 'prepared');
      assert.equal(dn.salesOrderId, salesOrderId);
      assert.equal(dn.deliveredAt, null);

      const dupSoDn = await admin.req('POST', '/api/delivery/notes/from-sales-order', { salesOrderId });
      assert.equal(dupSoDn.status, 409, dupSoDn.text);
      assert.equal(dupSoDn.json.code, 'DELIVERY_NOTE_ALREADY_EXISTS');
    });

    await testCase('Scenario 3: Driver & vehicle assignment keeps status Prepared & blocks expired license', async () => {
      const v = await admin.req('POST', '/api/delivery/vehicles', {
        registration: 'LL-7788-MW',
        make: 'Isuzu',
        model: 'NQR',
        capacityKg: 3500,
      });
      assert.equal(v.status, 201, v.text);
      vehicleId = Number(v.json.vehicle.id);

      const d = await admin.req('POST', '/api/delivery/drivers', {
        name: 'Chisomo Mwale',
        phone: '+265888112233',
        licenseNumber: 'DL-2030-OK',
        licenseExpiry: '2030-12-31',
      });
      assert.equal(d.status, 201, d.text);
      driverId = Number(d.json.driver.id);

      const dExp = await admin.req('POST', '/api/delivery/drivers', {
        name: 'Expired Driver',
        licenseNumber: 'DL-2020-EXP',
        licenseExpiry: '2020-01-01',
      });
      assert.equal(dExp.status, 201, dExp.text);
      expiredDriverId = Number(dExp.json.driver.id);

      // Expired driver rejected
      const badAssign = await admin.req('POST', `/api/delivery/notes/${invoiceDnId}/assign`, {
        assignedDriverId: expiredDriverId,
      });
      assert.equal(badAssign.status, 422, badAssign.text);
      assert.equal(badAssign.json.code, 'DRIVER_LICENSE_EXPIRED');

      // Valid assignment preserves 'prepared' status
      const assignRes = await admin.req('POST', `/api/delivery/notes/${invoiceDnId}/assign`, {
        assignedDriverId: driverId,
        assignedVehicleId: vehicleId,
      });
      assert.equal(assignRes.status, 200, assignRes.text);
      assert.equal(assignRes.json.deliveryNote.status, 'prepared');
      assert.equal(assignRes.json.deliveryNote.assignedDriverId, driverId);
      assert.equal(assignRes.json.deliveryNote.driverName, 'Chisomo Mwale');
      assert.equal(assignRes.json.deliveryNote.vehicleReg, 'LL-7788-MW');
    });

    await testCase('Scenario 4 & 6: Dispatch transitions Prepared -> In Transit with timestamp & dispatch GPS', async () => {
      // Cannot confirm POD before dispatching
      const prematurePod = await admin.req('POST', `/api/delivery/notes/${invoiceDnId}/deliver`, {
        recipientName: 'Grace Banda',
        signatureDataUrl: VALID_SIGNATURE_PNG,
        gps: { latitude: -13.9626, longitude: 33.7741, accuracyMeters: 10 },
      });
      assert.equal(prematurePod.status, 422, prematurePod.text);

      const disp = await admin.req('POST', `/api/delivery/notes/${invoiceDnId}/dispatch`, {
        gps: { latitude: -13.9833, longitude: 33.7833, accuracyMeters: 15 },
        deviceInfo: 'Driver Tablet 01',
      });
      assert.equal(disp.status, 200, disp.text);
      const dn = disp.json.deliveryNote;
      assert.equal(dn.status, 'in_transit');
      assert.ok(dn.dispatchedAt, 'dispatchedAt must be populated');
      assert.equal(dn.gpsLogs.length, 1);
      assert.equal(dn.gpsLogs[0].eventType, 'dispatch');

      // Workspace shows driver, address, dispatch timestamp, and permissions
      const ws = await admin.req('GET', `/api/delivery/notes/${invoiceDnId}/workspace`);
      assert.equal(ws.status, 200, ws.text);
      assert.equal(ws.json.workspace.deliveryNote.status, 'in_transit');
      assert.equal(ws.json.workspace.deliveryNote.driverName, 'Chisomo Mwale');
      assert.ok(ws.json.workspace.deliveryNote.dispatchedAt);
      assert.match(ws.json.workspace.deliveryNote.deliveryAddress, /Lilongwe/);
    });

    await testCase('Scenario 5: Multiple failed attempts & transit GPS recorded while preserving In Transit', async () => {
      const a1 = await admin.req('POST', `/api/delivery/notes/${invoiceDnId}/attempts`, {
        outcome: 'failed',
        reason: 'Main gate locked on arrival',
        notes: 'Guard unreachable',
        gps: { latitude: -13.961, longitude: 33.773, accuracyMeters: 18 },
      });
      assert.equal(a1.status, 201, a1.text);
      assert.equal(a1.json.deliveryNote.status, 'in_transit');

      const a2 = await admin.req('POST', `/api/delivery/notes/${invoiceDnId}/attempts`, {
        outcome: 'rescheduled',
        reason: 'Store manager requested afternoon return',
      });
      assert.equal(a2.status, 201, a2.text);
      assert.equal(a2.json.deliveryNote.attempts.length, 2);
      assert.equal(a2.json.deliveryNote.attempts[0].attemptNumber, 2);
      assert.equal(a2.json.deliveryNote.attempts[1].attemptNumber, 1);

      const ping = await admin.req('POST', `/api/delivery/notes/${invoiceDnId}/gps`, {
        gps: { latitude: -13.962, longitude: 33.774, accuracyMeters: 12 },
        deviceInfo: 'Driver Mobile',
      });
      assert.equal(ping.status, 201, ping.text);
    });

    await testCase('Scenario 7 & 8: Missing/blank signature, missing recipient, missing GPS & unauthorized GPS override rejected', async () => {
      // Blank / tiny signature
      const badSig = await admin.req('POST', `/api/delivery/notes/${invoiceDnId}/deliver`, {
        recipientName: 'Grace Banda',
        signatureDataUrl: 'data:image/png;base64,AAAA',
        gps: { latitude: -13.9626, longitude: 33.7741, accuracyMeters: 10 },
      });
      assert.equal(badSig.status, 400, badSig.text);
      assert.equal(badSig.json.code, 'POD_SIGNATURE_BLANK');

      // Missing recipient
      const badName = await admin.req('POST', `/api/delivery/notes/${invoiceDnId}/deliver`, {
        recipientName: 'A',
        signatureDataUrl: VALID_SIGNATURE_PNG,
        gps: { latitude: -13.9626, longitude: 33.7741, accuracyMeters: 10 },
      });
      assert.equal(badName.status, 400, badName.text);

      // Missing GPS without exception
      const noGps = await admin.req('POST', `/api/delivery/notes/${invoiceDnId}/deliver`, {
        recipientName: 'Grace Banda',
        signatureDataUrl: VALID_SIGNATURE_PNG,
      });
      assert.equal(noGps.status, 400, noGps.text);
      assert.equal(noGps.json.code, 'POD_GPS_REQUIRED');

      // Null Island (0, 0) rejected
      const zeroGps = await admin.req('POST', `/api/delivery/notes/${invoiceDnId}/deliver`, {
        recipientName: 'Grace Banda',
        signatureDataUrl: VALID_SIGNATURE_PNG,
        gps: { latitude: 0, longitude: 0, accuracyMeters: 5 },
      });
      assert.equal(zeroGps.status, 400, zeroGps.text);

      // ProductionManager does NOT have delivery:override_gps -> 403
      const unauthOverride = await prodMgr.req('POST', `/api/delivery/notes/${invoiceDnId}/deliver`, {
        recipientName: 'Grace Banda',
        signatureDataUrl: VALID_SIGNATURE_PNG,
        gpsException: true,
        exceptionReason: 'Underground basement loading bay',
      });
      assert.equal(unauthOverride.status, 403, unauthOverride.text);
      assert.equal(unauthOverride.json.code, 'GPS_EXCEPTION_UNAUTHORIZED');
    });

    await testCase('Scenario 9, 10 & 11: Valid POD locks delivery, renders in print HTML & blocks duplicate confirmation', async () => {
      const podRes = await admin.req('POST', `/api/delivery/notes/${invoiceDnId}/deliver`, {
        recipientName: 'Grace Banda',
        signatureDataUrl: VALID_SIGNATURE_PNG,
        photoDataUrl: VALID_PHOTO_JPEG,
        remarks: 'Received all 250 annual reports in sealed cartons',
        deliveredAt: '2026-12-02T14:25:00.000Z',
        gps: { latitude: -13.9626, longitude: 33.7741, accuracyMeters: 8.5 },
        deviceInfo: 'Field Device A1',
      });
      assert.equal(podRes.status, 200, podRes.text);
      const dn = podRes.json.deliveryNote;
      assert.equal(dn.status, 'delivered');
      assert.equal(dn.recipientName, 'Grace Banda');
      assert.ok(dn.proof);
      assert.equal(dn.proof.confirmationMode, 'standard');
      assert.equal(dn.proof.gpsLatitude, -13.9626);
      assert.equal(dn.proof.gpsLongitude, 33.7741);
      assert.equal(dn.proof.dispatchGpsLatitude, -13.9833);
      assert.ok(dn.proof.signatureDataUrl.startsWith('data:image/png;base64,'));
      assert.ok(dn.proof.photoDataUrl.startsWith('data:image/jpeg;base64,'));

      // Duplicate confirmation blocked (409 DUPLICATE_POD_CONFIRMATION)
      const dupPod = await admin.req('POST', `/api/delivery/notes/${invoiceDnId}/deliver`, {
        recipientName: 'Fake Override',
        signatureDataUrl: VALID_SIGNATURE_PNG,
        gps: { latitude: -13.9626, longitude: 33.7741, accuracyMeters: 8 },
      });
      assert.equal(dupPod.status, 409, dupPod.text);
      assert.equal(dupPod.json.code, 'DUPLICATE_POD_CONFIRMATION');

      // Printable HTML includes signature, photo, GPS coordinates, recipient & timestamps
      const printRes = await admin.req('GET', `/api/documents/delivery_note/${invoiceDnId}/print`);
      assert.equal(printRes.status, 200);
      assert.match(printRes.text, /Grace Banda/);
      assert.match(printRes.text, /Chisomo Mwale/);
      assert.match(printRes.text, /-13\.962600, 33\.774100/);
      assert.match(printRes.text, /openstreetmap\.org/);
      assert.match(printRes.text, /data:image\/png;base64,/);
      assert.match(printRes.text, /data:image\/jpeg;base64,/);
    });

    await testCase('Scenario 12: Cancellation requires reason, logs actor/timestamp & enforces RBAC on In Transit cancel', async () => {
      await admin.req('POST', `/api/delivery/notes/${soDnId}/dispatch`, {});

      // ProductionManager lacks delivery:cancel_in_transit -> 403
      const unauthCancel = await prodMgr.req('POST', `/api/delivery/notes/${soDnId}/cancel`, {
        reason: 'Driver recalled',
      });
      assert.equal(unauthCancel.status, 403, unauthCancel.text);
      assert.equal(unauthCancel.json.code, 'IN_TRANSIT_CANCEL_UNAUTHORIZED');

      // Missing reason -> 400
      const noReason = await admin.req('POST', `/api/delivery/notes/${soDnId}/cancel`, { reason: '' });
      assert.equal(noReason.status, 400, noReason.text);
      assert.equal(noReason.json.code, 'CANCELLATION_REASON_REQUIRED');

      // Admin cancels In Transit with reason
      const okCancel = await admin.req('POST', `/api/delivery/notes/${soDnId}/cancel`, {
        reason: 'Customer postponed delivery until January',
      });
      assert.equal(okCancel.status, 200, okCancel.text);
      assert.equal(okCancel.json.deliveryNote.status, 'cancelled');
      assert.equal(okCancel.json.deliveryNote.cancellationReason, 'Customer postponed delivery until January');
      assert.ok(okCancel.json.deliveryNote.cancelledAt);
      assert.equal(okCancel.json.deliveryNote.cancelledByUsername, 'admin');
    });

    await testCase('Scenario 13 & 14: Offline sync /api/sync/ops processes batch, preserves timestamps & dedups network replays', async () => {
      const freshDn = await admin.req('POST', '/api/delivery/notes', {
        customerId: 1,
        dispatchDate: '2026-12-03',
        lines: [{ description: 'Offline Sync Stationery Carton', quantityDispatched: 10 }],
      });
      assert.equal(freshDn.status, 201, freshDn.text);
      const offlineNoteId = Number(freshDn.json.deliveryNote.id);

      const originalCapturedAt = '2026-12-03T11:15:30.000Z';
      const batchOps = [
        {
          clientOpId: `op-dispatch-${offlineNoteId}`,
          opType: 'delivery.dispatch',
          entityId: offlineNoteId,
          capturedAt: '2026-12-03T09:00:00.000Z',
          payload: {
            assignedDriverId: driverId,
            assignedVehicleId: vehicleId,
            dispatchedAt: '2026-12-03T09:00:00.000Z',
            gps: { latitude: -13.98, longitude: 33.78, accuracyMeters: 14 },
          },
        },
        {
          clientOpId: `op-attempt-${offlineNoteId}`,
          opType: 'delivery.record_attempt',
          entityId: offlineNoteId,
          capturedAt: '2026-12-03T10:05:00.000Z',
          payload: {
            outcome: 'failed',
            reason: 'Loading dock busy, waited 20 min',
          },
        },
        {
          clientOpId: `op-pod-${offlineNoteId}`,
          opType: 'delivery.confirm_pod',
          entityId: offlineNoteId,
          capturedAt: originalCapturedAt,
          payload: {
            recipientName: 'Mphatso Tembo',
            signatureDataUrl: VALID_SIGNATURE_PNG,
            deliveredAt: originalCapturedAt,
            gpsException: true,
            exceptionReason: 'Sub-basement warehouse — zero cellular/GPS signal; authorised by admin',
          },
        },
      ];

      const syncRes1 = await admin.req('POST', '/api/sync/ops', { operations: batchOps });
      assert.equal(syncRes1.status, 200, syncRes1.text);
      assert.equal(syncRes1.json.results.length, 3);
      for (const r of syncRes1.json.results) {
        assert.equal(r.status, 'applied', `Expected applied for ${r.clientOpId}, got ${r.status}: ${r.error}`);
      }
      const podResult = syncRes1.json.results[2].deliveryNote;
      assert.equal(podResult.status, 'delivered');
      assert.equal(podResult.recipientName, 'Mphatso Tembo');
      assert.equal(podResult.deliveredAt, originalCapturedAt, 'Offline captured timestamp must be preserved');
      assert.equal(podResult.proof.confirmationMode, 'gps_exception');

      // Replay exact same sync batch (simulating dropped ACK / duplicate retry) -> duplicate_replayed, zero duplicate rows!
      const syncRes2 = await admin.req('POST', '/api/sync/ops', { operations: batchOps });
      assert.equal(syncRes2.status, 200, syncRes2.text);
      for (const r of syncRes2.json.results) {
        assert.equal(r.status, 'duplicate_replayed');
      }

      const proofCount = await db.withCompanyDb(companyId, async tx => {
        const q = await tx.query<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM delivery_proofs WHERE company_id = $1 AND delivery_note_id = $2`,
          [companyId, offlineNoteId]
        );
        return Number(q.rows[0].c);
      });
      assert.equal(proofCount, 1);
    });
  } finally {
    server.close();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }

  const passed = results.filter(r => r.passed).length;
  const failed = results.filter(r => !r.passed).length;
  console.log(`\n=== POD & Offline Sync Summary: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
