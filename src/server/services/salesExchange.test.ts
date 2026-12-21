// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServerDatabase, type ServerDatabase } from '../db.ts';
import { loadServerConfig } from '../config.ts';
import type { ActorContext } from './accountingEngine.ts';
import {
  addExchangeTransportCost,
  approveSalesExchange,
  closeSalesExchange,
  completeReplacementProduction,
  createExchangeReason,
  createSalesExchange,
  formatReportAsCsv,
  getSalesExchangeById,
  getSalesExchangeDashboard,
  getSalesExchangeReport,
  issueStationeryReplacement,
  listExchangeReasons,
  recordExchangeReturn,
  recordPrintedDestruction,
  recordReplacementDelivery,
  recordStationeryInspection,
  rejectSalesExchange,
  startReplacementProduction,
  updatePendingSalesExchange,
  type ExchangeReportType,
} from './salesExchangeService.ts';

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

describe('Sales Exchange Module — full integration & invariant suite', () => {
  let db: ServerDatabase;
  let companyId: number;
  let adminActor: ActorContext;
  let staffActor: ActorContext;

  let customerId: number;
  let printedItemId: number;
  let stationeryItemId: number;
  let invoiceId: number;
  let printedLineId: number;
  let stationeryLineId: number;
  let deliveryNoteId: number;
  let originalInvoiceTotal: number;
  let originalInvoiceBalance: number;
  let originalCustomerBalance: number;
  let initialTransportLedgerCount: number;
  let deliveryDate: string;

  beforeAll(async () => {
    const config = loadServerConfig();
    db = await createServerDatabase(config, { inMemory: true, seedDemo: true });

    deliveryDate = '2026-10-01';

    await db.withCompanyDb(1, async tx => {
      const cRes = await tx.query<{ id: number }>(`SELECT id FROM companies ORDER BY id ASC LIMIT 1`);
      companyId = Number(cRes.rows[0].id);

      const uRes = await tx.query<{ id: number; username: string }>(
        `SELECT id, username FROM users ORDER BY id ASC LIMIT 1`
      );
      adminActor = {
        userId: Number(uRes.rows[0].id),
        username: uRes.rows[0].username,
        role: 'Administrator',
      };
      staffActor = {
        userId: Number(uRes.rows[0].id),
        username: 'bookkeeper_staff',
        role: 'Bookkeeper',
      };

      const allAccts = await tx.query<{ id: number; account_type: string }>(
        `SELECT id, LOWER(account_type) AS account_type FROM accounts WHERE company_id = $1 ORDER BY id ASC`,
        [companyId]
      );
      const assetId = Number((allAccts.rows.find(a => a.account_type.includes('asset')) || allAccts.rows[0]).id);
      const expId = Number((allAccts.rows.find(a => a.account_type.includes('expense') || a.account_type.includes('cogs')) || allAccts.rows[0]).id);
      const incId = Number((allAccts.rows.find(a => a.account_type.includes('income') || a.account_type.includes('revenue')) || allAccts.rows[0]).id);

      await tx.query(`SELECT set_config('app.allow_legacy_school_import', 'on', true)`);
      const custIns = await tx.query<{ id: number; balance: string }>(
        `INSERT INTO customers (company_id, customer_type, name, company_name, balance)
         VALUES ($1, 'school', 'Kasungu Secondary Test School', 'Kasungu Secondary Test School', 500000.0000)
         RETURNING id, balance::text`,
        [companyId]
      );
      customerId = Number(custIns.rows[0].id);
      originalCustomerBalance = Number(custIns.rows[0].balance);

      const printedIns = await tx.query<{ id: number }>(
        `INSERT INTO inventory_items
           (company_id, sku, name, item_type, unit_cost, avg_cost, sales_price, on_hand, asset_account_id, cogs_account_id, income_account_id)
         VALUES ($1, 'BK-EX-001', 'Form 4 Mathematics Textbook', 'printed_product', 1500, 1500, 3500, 0, $2, $3, $4)
         RETURNING id`,
        [companyId, assetId, expId, incId]
      );
      printedItemId = Number(printedIns.rows[0].id);

      const statIns = await tx.query<{ id: number }>(
        `INSERT INTO inventory_items
           (company_id, sku, name, item_type, unit_cost, avg_cost, sales_price, on_hand, asset_account_id, cogs_account_id, income_account_id)
         VALUES ($1, 'ST-EX-001', 'Hardcover Exercise Book A4', 'stationery', 500, 500, 1200, 100, $2, $3, $4)
         RETURNING id`,
        [companyId, assetId, expId, incId]
      );
      stationeryItemId = Number(statIns.rows[0].id);

      // Invoice dated EARLIER than delivery date to verify 14-day deadline uses DELIVERY DATE, not invoice date!
      const invIns = await tx.query<{ id: number; total: string; balance_due: string }>(
        `INSERT INTO invoices
           (company_id, invoice_number, customer_id, invoice_date, due_date, status, subtotal, tax_rate, tax_amount, total, amount_paid, balance_due)
         VALUES ($1, 'INV-EX-1001', $2, '2026-09-01', '2026-10-30', 'sent', 470000, 0, 0, 470000, 0, 470000)
         RETURNING id, total::text, balance_due::text`,
        [companyId, customerId]
      );
      invoiceId = Number(invIns.rows[0].id);
      originalInvoiceTotal = Number(invIns.rows[0].total);
      originalInvoiceBalance = Number(invIns.rows[0].balance_due);

      const pLine = await tx.query<{ id: number }>(
        `INSERT INTO invoice_lines (company_id, invoice_id, line_order, item_id, description, quantity, rate, amount)
         VALUES ($1, $2, 1, $3, 'Form 4 Mathematics Textbook', 100, 3500, 350000)
         RETURNING id`,
        [companyId, invoiceId, printedItemId]
      );
      printedLineId = Number(pLine.rows[0].id);

      const sLine = await tx.query<{ id: number }>(
        `INSERT INTO invoice_lines (company_id, invoice_id, line_order, item_id, description, quantity, rate, amount)
         VALUES ($1, $2, 2, $3, 'Hardcover Exercise Book A4', 100, 1200, 120000)
         RETURNING id`,
        [companyId, invoiceId, stationeryItemId]
      );
      stationeryLineId = Number(sLine.rows[0].id);

      const dnIns = await tx.query<{ id: number }>(
        `INSERT INTO delivery_notes
           (company_id, delivery_number, customer_id, invoice_id, dispatch_date, delivered_at, recipient_name, status)
         VALUES ($1, 'DN-EX-1001', $2, $3, $4::date, ($4 || ' 10:00:00+00')::timestamptz, 'Bursar Banda', 'delivered')
         RETURNING id`,
        [companyId, customerId, invoiceId, deliveryDate]
      );
      deliveryNoteId = Number(dnIns.rows[0].id);

      const trRes = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM transport_reserve_ledger WHERE company_id = $1`,
        [companyId]
      );
      initialTransportLedgerCount = Number(trRes.rows[0].cnt);
    });
  });

  afterAll(async () => {
    await db?.close();
  });

  it('seeds genuine defect reasons and rejects change-of-mind reasons', async () => {
    await db.withCompanyDb(companyId, async tx => {
      const reasons = await listExchangeReasons(tx, companyId);
      expect(reasons.length).toBeGreaterThanOrEqual(6);
      await expect(
        createExchangeReason(tx, companyId, adminActor, { label: 'Customer change of mind' })
      ).rejects.toThrow(/Change-of-mind exchanges are not permitted/i);
    });
  });

  it('calculates 14-day deadline strictly from original delivery date (not invoice date) and rejects late ordinary requests', async () => {
    await db.withCompanyDb(companyId, async tx => {
      const reasons = await listExchangeReasons(tx, companyId);
      const printReason = reasons.find(r => r.code === 'printing_error_content')!;

      // Day 14 after delivery (even though 44 days after invoice_date 2026-09-01!) MUST succeed
      const onDay14 = await createSalesExchange(tx, companyId, staffActor, {
        customerId,
        invoiceId,
        invoiceLineId: printedLineId,
        deliveryNoteId,
        requestedQty: 10,
        reasonId: printReason.id,
        problemDescription: 'Blurred chapter 3 pages',
        reportedDate: addDays(deliveryDate, 14),
        submitNow: true,
      });
      expect(onDay14.exchange.isLate).toBe(false);
      expect(onDay14.exchange.originalDeliveryDate).toBe(deliveryDate);
      expect(onDay14.exchange.deadlineDate).toBe(addDays(deliveryDate, 14));

      // Day 15 ordinary request MUST be rejected
      await expect(
        createSalesExchange(tx, companyId, staffActor, {
          customerId,
          invoiceId,
          invoiceLineId: printedLineId,
          deliveryNoteId,
          requestedQty: 5,
          reasonId: printReason.id,
          problemDescription: 'Late ordinary report',
          reportedDate: addDays(deliveryDate, 15),
          submitNow: true,
        })
      ).rejects.toThrow(/14-day deadline/i);

      // Clean up test exchange via rejection so qty remains clean
      await rejectSalesExchange(tx, companyId, adminActor, onDay14.exchange.id, 'Resetting test quota');
    });
  });

  it('enforces full printed product workflow: return-before-replacement, never restocked, mandatory destruction (photos optional), single production run, strict closure', async () => {
    await db.withCompanyDb(companyId, async tx => {
      const reasons = await listExchangeReasons(tx, companyId);
      const printReason = reasons.find(r => r.code === 'incorrect_cover_layout')!;

      // Create partial exchange: 15 of 100 books
      const created = await createSalesExchange(tx, companyId, staffActor, {
        customerId,
        invoiceId,
        invoiceLineId: printedLineId,
        deliveryNoteId,
        requestedQty: 15,
        reasonId: printReason.id,
        problemDescription: '15 books bound with upside-down cover',
        reportedDate: addDays(deliveryDate, 3),
        submitNow: true,
      });
      const exId = created.exchange.id;

      // Non-admin cannot approve
      await expect(
        approveSalesExchange(tx, companyId, staffActor, exId, {
          returnPolicy: 'return_before_replacement',
          returnPolicyNote: 'Attempted non-admin approval',
        })
      ).rejects.toThrow(/Only an Administrator/i);

      // Admin approves with Policy A: Return defective goods before replacement
      const approved = await approveSalesExchange(tx, companyId, adminActor, exId, {
        returnPolicy: 'return_before_replacement',
        returnPolicyNote: 'Verify misbound copies before press reprint.',
      });
      expect(approved.exchange.isLocked).toBe(true);
      expect(approved.productionRun).not.toBeNull();
      expect(approved.productionRun!.quantity).toBe(15);

      // Locked request cannot be edited
      await expect(
        updatePendingSalesExchange(tx, companyId, staffActor, exId, { requestedQty: 20 })
      ).rejects.toThrow(/locked/i);

      // Production BLOCKED before defective goods are returned
      await expect(
        startReplacementProduction(tx, companyId, adminActor, exId)
      ).rejects.toThrow(/defective goods must be returned/i);

      // Receive all 15 defective printed books
      await recordExchangeReturn(tx, companyId, staffActor, exId, {
        receivedQty: 15,
        receivedDate: addDays(deliveryDate, 5),
        collectionMode: 'company_vehicle',
      });

      // Verify defective printed books NEVER entered available stock!
      const pStock = await tx.query<{ on_hand: string }>(`SELECT on_hand::text FROM inventory_items WHERE id = $1`, [printedItemId]);
      expect(Number(pStock.rows[0].on_hand)).toBe(0);

      // Start & complete replacement production (duplicate start blocked!)
      await startReplacementProduction(tx, companyId, adminActor, exId);
      await expect(startReplacementProduction(tx, companyId, adminActor, exId)).rejects.toThrow(/already in production/i);
      await completeReplacementProduction(tx, companyId, adminActor, exId);

      // Deliver all 15 replacement books
      const delivered = await recordReplacementDelivery(tx, companyId, staffActor, exId, {
        deliveredQty: 15,
        deliveredDate: addDays(deliveryDate, 8),
        recipientName: 'Headteacher Phiri',
      });

      // Exchange MUST remain open (partially_completed) because destruction record is missing!
      expect(delivered.exchange.overallStatus).toBe('partially_completed');
      await expect(closeSalesExchange(tx, companyId, adminActor, exId)).rejects.toThrow(/destruction record incomplete/i);

      // Destruction requires confirmation checkbox
      await expect(
        recordPrintedDestruction(tx, companyId, adminActor, exId, {
          destroyedQty: 15,
          reason: 'Misbound books shredded',
          destructionMethod: 'shredding',
          confirmed: false,
        })
      ).rejects.toThrow(/confirmation checkbox/i);

      // Formal destruction WITHOUT photos MUST succeed (photos optional!)
      await recordPrintedDestruction(tx, companyId, adminActor, exId, {
        destroyedQty: 15,
        reason: 'Misbound books shredded in pressroom',
        destructionMethod: 'shredding',
        destructionDate: addDays(deliveryDate, 9),
        responsibleName: 'Foreman Tembo',
        confirmed: true,
      });

      // Record internal exchange transport cost
      await addExchangeTransportCost(tx, companyId, staffActor, exId, {
        costType: 'defective_collection',
        amount: 25000,
        expenseDate: addDays(deliveryDate, 5),
        description: 'Company van fuel to collect defective books',
      });

      // Now closure succeeds!
      const closed = await closeSalesExchange(tx, companyId, adminActor, exId, 'Verified destruction and school receipt.');
      expect(closed.exchange.overallStatus).toBe('closed');
      expect(closed.auditLog.length).toBeGreaterThanOrEqual(6);

      // Verify notifications emitted & deduplicated
      const notifRes = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM notifications WHERE company_id = $1 AND entity_type = 'sales_exchange' AND entity_id = $2`,
        [companyId, exId]
      );
      expect(Number(notifRes.rows[0].cnt)).toBeGreaterThanOrEqual(5);
    });
  });

  it('enforces full stationery workflow: replacement-before-return, inspection before restock, reusable vs damaged quarantine, stock issue', async () => {
    await db.withCompanyDb(companyId, async tx => {
      const reasons = await listExchangeReasons(tx, companyId);
      const statReason = reasons.find(r => r.code === 'defective_stationery')!;

      const created = await createSalesExchange(tx, companyId, staffActor, {
        customerId,
        invoiceId,
        invoiceLineId: stationeryLineId,
        deliveryNoteId,
        requestedQty: 10,
        reasonId: statReason.id,
        problemDescription: '10 exercise books reported with loose covers',
        reportedDate: addDays(deliveryDate, 4),
        submitNow: true,
      });
      const exId = created.exchange.id;

      // Admin approves with Policy B: Replacement before return
      await approveSalesExchange(tx, companyId, adminActor, exId, {
        returnPolicy: 'replacement_before_return',
        returnPolicyNote: 'Urgent school term start; replace first and collect defective batch next week.',
      });

      // Issue 10 replacement stationery items from stock BEFORE return (on_hand: 100 -> 90)
      await issueStationeryReplacement(tx, companyId, staffActor, exId, { issuedQty: 10 });
      let sStock = await tx.query<{ on_hand: string }>(`SELECT on_hand::text FROM inventory_items WHERE id = $1`, [stationeryItemId]);
      expect(Number(sStock.rows[0].on_hand)).toBe(90);

      // Deliver replacement
      const deliv = await recordReplacementDelivery(tx, companyId, staffActor, exId, {
        deliveredQty: 10,
        recipientName: 'Storekeeper Mwale',
      });
      // Still open because defective batch hasn't been returned/inspected!
      expect(deliv.exchange.overallStatus).toBe('partially_completed');
      await expect(closeSalesExchange(tx, companyId, adminActor, exId)).rejects.toThrow(/return incomplete/i);

      // Receive 10 returned stationery items (on_hand MUST remain 90 before inspection!)
      await recordExchangeReturn(tx, companyId, staffActor, exId, { receivedQty: 10 });
      sStock = await tx.query<{ on_hand: string }>(`SELECT on_hand::text FROM inventory_items WHERE id = $1`, [stationeryItemId]);
      expect(Number(sStock.rows[0].on_hand)).toBe(90);

      // Cannot close before inspection
      await expect(closeSalesExchange(tx, companyId, adminActor, exId)).rejects.toThrow(/inspection incomplete/i);

      // Inspect: 6 reusable (restocked -> 96) and 4 damaged (quarantined, NOT restocked!)
      await recordStationeryInspection(tx, companyId, staffActor, exId, {
        reusableQty: 6,
        damagedQty: 4,
        notes: '6 covers intact; 4 torn spines quarantined.',
      });
      sStock = await tx.query<{ on_hand: string }>(`SELECT on_hand::text FROM inventory_items WHERE id = $1`, [stationeryItemId]);
      expect(Number(sStock.rows[0].on_hand)).toBe(96);

      const closed = await closeSalesExchange(tx, companyId, adminActor, exId);
      expect(closed.exchange.overallStatus).toBe('closed');

      // Over-quantity duplicate request blocked (100 - 10 = 90 remaining)
      await expect(
        createSalesExchange(tx, companyId, staffActor, {
          customerId,
          invoiceId,
          invoiceLineId: stationeryLineId,
          deliveryNoteId,
          requestedQty: 91,
          reasonId: statReason.id,
          problemDescription: 'Over-quantity attempt',
          reportedDate: addDays(deliveryDate, 5),
        })
      ).rejects.toThrow(/exceeds remaining eligible quantity/i);
    });
  });

  it('allows Admin to authorise a late exception with reason while preserving audit dates', async () => {
    await db.withCompanyDb(companyId, async tx => {
      const reasons = await listExchangeReasons(tx, companyId);
      const printReason = reasons.find(r => r.code === 'colour_mismatch')!;
      const lateDate = addDays(deliveryDate, 20);

      const lateReq = await createSalesExchange(tx, companyId, staffActor, {
        customerId,
        invoiceId,
        invoiceLineId: printedLineId,
        deliveryNoteId,
        requestedQty: 5,
        reasonId: printReason.id,
        problemDescription: 'School discovered colour mismatch after opening sealed box',
        reportedDate: lateDate,
        lateExceptionRequested: true,
        submitNow: true,
      });
      expect(lateReq.exchange.isLate).toBe(true);

      // Cannot approve without late exception authorisation
      await expect(
        approveSalesExchange(tx, companyId, adminActor, lateReq.exchange.id, {
          returnPolicy: 'return_before_replacement',
          returnPolicyNote: 'Missing late authorisation',
        })
      ).rejects.toThrow(/past the 14-day deadline/i);

      const approved = await approveSalesExchange(tx, companyId, adminActor, lateReq.exchange.id, {
        returnPolicy: 'return_before_replacement',
        returnPolicyNote: 'Verified sealed box upon opening.',
        authorizeLateException: true,
        lateExceptionReason: 'Goodwill exception: carton remained sealed until exam week.',
      });
      expect(approved.exchange.lateExceptionApproved).toBe(true);
      expect(approved.exchange.originalDeliveryDate).toBe(deliveryDate);
      expect(approved.exchange.reportedDate).toBe(lateDate);
      expect(approved.exchange.lateExceptionReason).toContain('Goodwill exception');
    });
  });

  it('preserves strict financial & Transport Reserve invariance and generates all 10 reports + CSV', async () => {
    await db.withCompanyDb(companyId, async tx => {
      const invRes = await tx.query<{ total: string; balance_due: string }>(
        `SELECT total::text, balance_due::text FROM invoices WHERE id = $1`,
        [invoiceId]
      );
      expect(Number(invRes.rows[0].total)).toBe(originalInvoiceTotal);
      expect(Number(invRes.rows[0].balance_due)).toBe(originalInvoiceBalance);

      const custRes = await tx.query<{ balance: string }>(
        `SELECT balance::text FROM customers WHERE id = $1`,
        [customerId]
      );
      expect(Number(custRes.rows[0].balance)).toBe(originalCustomerBalance);

      const cmRes = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM credit_memos WHERE company_id = $1 AND customer_id = $2`,
        [companyId, customerId]
      );
      expect(Number(cmRes.rows[0].cnt)).toBe(0);

      const trRes = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM transport_reserve_ledger WHERE company_id = $1`,
        [companyId]
      );
      expect(Number(trRes.rows[0].cnt)).toBe(initialTransportLedgerCount);

      const dash = await getSalesExchangeDashboard(tx, companyId);
      expect(dash.total).toBeGreaterThanOrEqual(4);
      expect(dash.totalInternalTransportCost).toBe(25000);

      const reportTypes: ExchangeReportType[] = [
        'register',
        'details',
        'by-product',
        'reasons',
        'by-customer',
        'destructions',
        'inspections',
        'production',
        'deliveries',
        'transport-costs',
      ];
      for (const rt of reportTypes) {
        const rep = await getSalesExchangeReport(tx, companyId, rt);
        expect(rep.columns.length).toBeGreaterThan(0);
        expect(rep.rows.length).toBeGreaterThan(0);
        const csv = formatReportAsCsv(rep);
        expect(csv.split('\r\n').length).toBeGreaterThanOrEqual(2);
      }
    });
  });
});
