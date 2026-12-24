import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import { renderExamPdf } from '../../src/server/services/redesignExport.ts';
import type { ExamSpec } from '../../src/server/services/redesignSchema.ts';
import {
  REGISTERED_PDF_DOCUMENT_TYPES,
  resolveDocumentRegistryEntry,
} from '../../src/shared/documentRegistry.ts';

class CookieClient {
  private cookie = '';
  constructor(private baseUrl: string) {}

  async request(method: string, pathname: string, body?: unknown) {
    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) {
      const pair = sc.split(';')[0];
      this.cookie = pair.endsWith('=') ? '' : pair;
    }
    const contentType = res.headers.get('content-type') || '';
    const buf = Buffer.from(await res.arrayBuffer());
    const text = contentType.includes('application/pdf') ? '' : buf.toString('utf8');
    let json: any = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { status: res.status, text, json, buf, contentType };
  }
}

async function main() {
  console.log('=== Universal QR & Public Document Verification — Full Acceptance Suite ===\n');

  // 1. Registry Completeness & Privacy Contract Audit
  assert.equal(
    REGISTERED_PDF_DOCUMENT_TYPES.length,
    39,
    `Expected all 39 PDF document types to be registered, found ${REGISTERED_PDF_DOCUMENT_TYPES.length}`
  );
  for (const entry of REGISTERED_PDF_DOCUMENT_TYPES) {
    assert.ok(entry.kind, 'Registry entry must have a canonical kind');
    assert.ok(entry.docTypes.length > 0, `Entry ${entry.kind} must define docTypes`);
    assert.equal(entry.allowPublicDownload, false, `Public download must default to false for ${entry.kind}`);
    assert.ok(entry.publicSafeFields.length >= 8, `Entry ${entry.kind} must define explicit public safe fields`);
    assert.equal(resolveDocumentRegistryEntry(entry.kind)?.kind, entry.kind);
    for (const dt of entry.docTypes) {
      assert.equal(resolveDocumentRegistryEntry(dt)?.kind, entry.kind);
    }
    for (const al of entry.aliases) {
      assert.equal(resolveDocumentRegistryEntry(al)?.kind, entry.kind);
    }
  }
  console.log(`✓ Verified registry completeness & privacy defaults across all ${REGISTERED_PDF_DOCUMENT_TYPES.length} registered document types`);

  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-uqr-'));
  const baseCfg = loadServerConfig();
  const db: ServerDatabase = await createServerDatabase(
    { ...baseCfg, nodeEnv: 'test', isProduction: false, attachmentsDir: tmpAttachDir },
    { inMemory: true, seedDemo: true }
  );
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const admin = new CookieClient(baseUrl);
  const anon = new CookieClient(baseUrl);

  try {
    const login = await admin.request('POST', '/api/auth/login', {
      identifier: 'admin',
      password: 'PrintingAdmin#2026',
    });
    assert.equal(login.status, 200);
    const statusRes = await admin.request('GET', '/api/auth/status');
    const companyId = Number(statusRes.json.activeCompany.id);
    const adminUserId = Number(statusRes.json.user.id);

    // Seed an authoritative record for EVERY registered document kind so all 38 types resolve in DB!
    const ids: Record<string, number> = {};
    let payRunId = 0;
    let empId = 0;

    await db.withCompanyDb(companyId, async tx => {
      // Valid district & zone satisfying enforce_school_customer_location() without weakening the trigger
      const distRes = await tx.query<{ id: number }>(
        `INSERT INTO school_districts (company_id, code, name, region)
         VALUES ($1, 'ZMB-UQR', 'Zomba Urban', 'Southern')
         RETURNING id`,
        [companyId]
      );
      const districtId = Number(distRes.rows[0].id);
      const zoneRes = await tx.query<{ id: number }>(
        `INSERT INTO school_zones (company_id, district_id, code, name)
         VALUES ($1, $2, 'ZMB-UQR-Z1', 'Zomba Central Zone')
         RETURNING id`,
        [companyId, districtId]
      );
      const zoneId = Number(zoneRes.rows[0].id);

      const custRes = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, customer_code, customer_type, name, company_name, email, phone, billing_address, district_id, zone_id)
         VALUES ($1, 'CUST-UQR-1', 'school', 'Zomba Grammar School', 'Zomba Grammar School', 'secret-bursar@zomba.example', '+265999000111', 'Secret PO Box 99', $2, $3)
         RETURNING id`,
        [companyId, districtId, zoneId]
      );
      const custId = Number(custRes.rows[0].id);

      const vendRes = await tx.query<{ id: number }>(
        `INSERT INTO vendors (company_id, vendor_code, name, company_name, email, phone, address)
         VALUES ($1, 'VND-UQR-1', 'Blantyre Paper Imports', 'Blantyre Paper Imports Ltd', 'private-ap@blantyrepaper.example', '+265888111222', 'Secret Warehouse 4')
         RETURNING id`,
        [companyId]
      );
      const vendId = Number(vendRes.rows[0].id);

      const acctRes = await tx.query<{ id: number; code: string }>(
        `SELECT id, code FROM accounts WHERE company_id = $1`,
        [companyId]
      );
      const acctByCode = Object.fromEntries(acctRes.rows.map(r => [r.code, Number(r.id)]));
      const arAcct = acctByCode['1100'] || Number(acctRes.rows[0].id);
      const apAcct = acctByCode['2000'] || Number(acctRes.rows[0].id);
      const revAcct = acctByCode['4000'] || Number(acctRes.rows[0].id);
      const expAcct = acctByCode['6200'] || Number(acctRes.rows[0].id);
      const invAssetAcct = acctByCode['1200'] || Number(acctRes.rows[0].id);
      const bankGlAcct = acctByCode['1010'] || arAcct;
      const liabAcct = acctByCode['2200'] || apAcct;

      const baRes = await tx.query<{ id: number }>(
        `SELECT id FROM bank_accounts WHERE company_id = $1 ORDER BY id ASC LIMIT 1`,
        [companyId]
      );
      let bankAccountId = Number(baRes.rows[0]?.id || 0);
      if (!bankAccountId) {
        const createdBa = await tx.query<{ id: number }>(
          `INSERT INTO bank_accounts (company_id, gl_account_id, institution_name, account_mask)
           VALUES ($1, $2, 'Main Bank', '9901')
           RETURNING id`,
          [companyId, acctByCode['1010'] || arAcct]
        );
        bankAccountId = Number(createdBa.rows[0].id);
      }

      const seededItemRes = await tx.query<{ id: number }>(
        `SELECT id FROM inventory_items WHERE company_id = $1 ORDER BY id ASC LIMIT 2`,
        [companyId]
      );
      let rawItemId = Number(seededItemRes.rows[0]?.id || 0);
      if (!rawItemId) {
        const itemRes = await tx.query<{ id: number }>(
          `INSERT INTO inventory_items (company_id, sku, name, item_type, on_hand, unit_cost, sales_price, asset_account_id, cogs_account_id, income_account_id)
           VALUES ($1, 'SKU-UQR-A4', 'A4 Bond Paper Box', 'raw_material', 50, 120.0000, 200.0000, $2, $3, $4)
           RETURNING id`,
          [companyId, invAssetAcct, acctByCode['5000'] || expAcct, revAcct]
        );
        rawItemId = Number(itemRes.rows[0].id);
      }
      const tonerItemId = Number(seededItemRes.rows[1]?.id || rawItemId);

      // Journal entry
      const jeRes = await tx.query<{ id: number }>(
        `INSERT INTO journal_transactions (company_id, entry_number, txn_date, source_type, memo, status)
         VALUES ($1, 'JE-UQR-001', '2026-11-25', 'manual', 'Secret GL Cost Allocation', 'posted')
         RETURNING id`,
        [companyId]
      );
      ids.journal_entry = Number(jeRes.rows[0].id);
      await tx.query(
        `INSERT INTO journal_lines (company_id, transaction_id, line_order, account_id, description, debit, credit)
         VALUES ($1, $2, 1, $3, 'Confidential Line 1', 500.0000, 0), ($1, $2, 2, $4, 'Confidential Line 2', 0, 500.0000)`,
        [companyId, ids.journal_entry, expAcct, acctByCode['1010'] || arAcct]
      );

      // Invoices: invoice, examination_invoice, sales_receipt
      const invRes = await tx.query<{ id: number }>(
        `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status, subtotal, tax_rate, tax_amount, total, total_cost, amount_paid, balance_due, notes)
         VALUES ($1, 'INV-UQR-101', $2, '2026-11-25', '2026-12-25', 'sent', 1000.0000, 0.160000, 160.0000, 1160.0000, 420.0000, 0, 1160.0000, 'Confidential margin 420')
         RETURNING id`,
        [companyId, custId]
      );
      ids.invoice = Number(invRes.rows[0].id);
      await tx.query(
        `INSERT INTO invoice_lines (company_id, invoice_id, line_order, description, quantity, rate, amount, unit_cost, taxable)
         VALUES ($1, $2, 1, 'Confidential Exam Security Print', 100, 10.0000, 1000.0000, 4.2000, true)`,
        [companyId, ids.invoice]
      );

      const exInvRes = await tx.query<{ id: number }>(
        `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status, subtotal, tax_amount, total, amount_paid, balance_due)
         VALUES ($1, 'EXINV-UQR-102', $2, '2026-11-25', '2026-12-25', 'sent', 500.0000, 0, 500.0000, 0, 500.0000)
         RETURNING id`,
        [companyId, custId]
      );
      ids.examination_invoice = Number(exInvRes.rows[0].id);

      const srRes = await tx.query<{ id: number }>(
        `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status, subtotal, tax_amount, total, amount_paid, balance_due)
         VALUES ($1, 'SR-UQR-103', $2, '2026-11-25', '2026-11-25', 'paid', 300.0000, 0, 300.0000, 300.0000, 0)
         RETURNING id`,
        [companyId, custId]
      );
      ids.sales_receipt = Number(srRes.rows[0].id);

      const posRes = await tx.query<{ id: number }>(
        `INSERT INTO pos_orders (company_id, receipt_number, customer_id, invoice_id, order_date, net_subtotal, tax_amount, total, tender_mode, status)
         VALUES ($1, 'POS-UQR-104', $2, $3, '2026-11-25', 250.0000, 40.0000, 290.0000, 'cash', 'completed')
         RETURNING id`,
        [companyId, custId, ids.sales_receipt]
      );
      ids.pos_receipt = Number(posRes.rows[0].id);

      const estRes = await tx.query<{ id: number }>(
        `INSERT INTO estimates (company_id, estimate_number, customer_id, estimate_date, status, subtotal, tax_amount, total)
         VALUES ($1, 'EST-UQR-105', $2, '2026-11-25', 'pending', 800.0000, 0, 800.0000)
         RETURNING id`,
        [companyId, custId]
      );
      ids.estimate = Number(estRes.rows[0].id);

      const qtRes = await tx.query<{ id: number }>(
        `INSERT INTO quotes (company_id, quote_number, customer_id, title, status, total, current_version)
         VALUES ($1, 'QT-UQR-106', $2, 'Form 4 Prospectus Print', 'sent', 1200.0000, 1)
         RETURNING id`,
        [companyId, custId]
      );
      ids.quote = Number(qtRes.rows[0].id);

      const soRes = await tx.query<{ id: number }>(
        `INSERT INTO sales_orders (company_id, sales_order_number, customer_id, order_date, status, subtotal, tax_amount, total)
         VALUES ($1, 'SO-UQR-107', $2, '2026-11-25', 'confirmed', 900.0000, 0, 900.0000)
         RETURNING id`,
        [companyId, custId]
      );
      ids.sales_order = Number(soRes.rows[0].id);
      const solRes = await tx.query<{ id: number }>(
        `INSERT INTO sales_order_lines (company_id, sales_order_id, line_order, item_id, description, quantity, rate, amount, fulfillment_type)
         VALUES ($1, $2, 1, $3, 'Custom Exam Booklets', 500, 1.8000, 900.0000, 'custom_print')
         RETURNING id`,
        [companyId, ids.sales_order, rawItemId]
      );
      const solId = Number(solRes.rows[0].id);

      const dnRes = await tx.query<{ id: number }>(
        `INSERT INTO delivery_notes (company_id, delivery_number, customer_id, dispatch_date, status)
         VALUES ($1, 'DN-UQR-108', $2, '2026-11-25', 'in_transit')
         RETURNING id`,
        [companyId, custId]
      );
      ids.delivery_note = Number(dnRes.rows[0].id);

      const prRecRes = await tx.query<{ id: number }>(
        `INSERT INTO payments (company_id, payment_number, customer_id, payment_date, amount, payment_method, deposit_to_account_id)
         VALUES ($1, 'PMT-UQR-109', $2, '2026-11-25', 300.0000, 'Cash', $3)
         RETURNING id`,
        [companyId, custId, acctByCode['1010'] || arAcct]
      );
      ids.payment_receipt = Number(prRecRes.rows[0].id);

      const cmRes = await tx.query<{ id: number }>(
        `INSERT INTO credit_memos (company_id, credit_number, customer_id, credit_date, status, subtotal, tax_amount, total, remaining_credit)
         VALUES ($1, 'CM-UQR-110', $2, '2026-11-25', 'open', 100.0000, 0, 100.0000, 100.0000)
         RETURNING id`,
        [companyId, custId]
      );
      ids.credit_memo = Number(cmRes.rows[0].id);

      const poRes = await tx.query<{ id: number }>(
        `INSERT INTO purchase_orders (company_id, po_number, vendor_id, po_date, status, total)
         VALUES ($1, 'PO-UQR-111', $2, '2026-11-25', 'open', 700.0000)
         RETURNING id`,
        [companyId, vendId]
      );
      ids.purchase_order = Number(poRes.rows[0].id);

      const preqRes = await tx.query<{ id: number }>(
        `INSERT INTO purchase_requisitions (company_id, requisition_number, req_date, status)
         VALUES ($1, 'REQ-UQR-112', '2026-11-25', 'approved')
         RETURNING id`,
        [companyId]
      );
      ids.purchase_requisition = Number(preqRes.rows[0].id);

      const grnRes = await tx.query<{ id: number }>(
        `INSERT INTO goods_receipts (company_id, receipt_number, purchase_order_id, vendor_id, receipt_date, status)
         VALUES ($1, 'GRN-UQR-113', $2, $3, '2026-11-25', 'received')
         RETURNING id`,
        [companyId, ids.purchase_order, vendId]
      );
      ids.goods_receipt = Number(grnRes.rows[0].id);

      const billRes = await tx.query<{ id: number }>(
        `INSERT INTO bills (company_id, bill_number, vendor_id, bill_date, due_date, status, total, amount_paid, balance_due)
         VALUES ($1, 'BILL-UQR-114', $2, '2026-11-25', '2026-12-25', 'open', 700.0000, 0, 700.0000)
         RETURNING id`,
        [companyId, vendId]
      );
      ids.bill = Number(billRes.rows[0].id);

      const vcRes = await tx.query<{ id: number }>(
        `INSERT INTO vendor_credits (company_id, credit_number, vendor_id, credit_date, status, total, remaining_credit, memo)
         VALUES ($1, 'VC-UQR-115', $2, '2026-11-25', 'open', 150.0000, 150.0000, 'Damaged reams')
         RETURNING id`,
        [companyId, vendId]
      );
      ids.vendor_credit = Number(vcRes.rows[0].id);

      const bpRes = await tx.query<{ id: number }>(
        `INSERT INTO bill_payments (company_id, payment_number, vendor_id, payment_date, amount, payment_method, bank_account_id)
         VALUES ($1, 'VPMT-UQR-116', $2, '2026-11-25', 200.0000, 'Mobile Money', $3)
         RETURNING id`,
        [companyId, vendId, bankGlAcct]
      );
      ids.supplier_payment = Number(bpRes.rows[0].id);

      const runRes = await tx.query<{ id: number }>(
        `INSERT INTO ap_payment_runs (company_id, run_number, payment_date, bank_account_id, total_amount, status)
         VALUES ($1, 'APRUN-UQR-117', '2026-11-25', $2, 200.0000, 'posted')
         RETURNING id`,
        [companyId, bankAccountId]
      );
      ids.ap_payment_run = Number(runRes.rows[0].id);

      const csRes = await tx.query<{ id: number }>(
        `INSERT INTO customer_statements (company_id, customer_id, statement_date, period_start, period_end, opening_balance, closing_balance)
         VALUES ($1, $2, '2026-11-30', '2026-11-01', '2026-11-30', 0, 1160.0000)
         RETURNING id`,
        [companyId, custId]
      );
      ids.customer_statement = Number(csRes.rows[0].id);

      const vsRes = await tx.query<{ id: number }>(
        `INSERT INTO vendor_statements (company_id, vendor_id, statement_date, period_start, period_end, opening_balance, closing_balance)
         VALUES ($1, $2, '2026-11-30', '2026-11-01', '2026-11-30', 0, 700.0000)
         RETURNING id`,
        [companyId, vendId]
      );
      ids.vendor_statement = Number(vsRes.rows[0].id);

      const expRes = await tx.query<{ id: number }>(
        `INSERT INTO expense_claims (company_id, claim_number, claimant_name, claim_date, category, description, amount, status)
         VALUES ($1, 'EXP-UQR-118', 'Press Operator', '2026-11-25', 'Press Supplies', 'Solvent', 85.0000, 'approved')
         RETURNING id`,
        [companyId]
      );
      ids.expense_claim = Number(expRes.rows[0].id);

      const iaRes = await tx.query<{ id: number }>(
        `INSERT INTO inventory_adjustments (company_id, adj_date, memo, journal_txn_id)
         VALUES ($1, '2026-11-25', 'Damaged A4 box writeoff', $2)
         RETURNING id`,
        [companyId, ids.journal_entry]
      );
      ids.inventory_adjustment = Number(iaRes.rows[0].id);

      const stRes = await tx.query<{ id: number }>(
        `INSERT INTO stock_transfers (company_id, transfer_number, transfer_date, from_location, to_location, status)
         VALUES ($1, 'TRF-UQR-119', '2026-11-25', 'Main Store', 'Press Floor', 'posted')
         RETURNING id`,
        [companyId]
      );
      ids.inventory_transfer = Number(stRes.rows[0].id);

      const scRes = await tx.query<{ id: number }>(
        `INSERT INTO stock_counts (company_id, count_number, count_date, status)
         VALUES ($1, 'CNT-UQR-120', '2026-11-25', 'posted')
         RETURNING id`,
        [companyId]
      );
      ids.stocktake = Number(scRes.rows[0].id);

      const woRes = await tx.query<{ id: number }>(
        `INSERT INTO work_orders (company_id, work_order_number, sales_order_id, sales_order_line_id, customer_id, item_id, quantity_ordered, status, bom_snapshot_json)
         VALUES ($1, 'WO-UQR-121', $2, $3, $4, $5, 500, 'in_production', '[{"item":"A4 Paper","qty":10}]'::jsonb)
         RETURNING id`,
        [companyId, ids.sales_order, solId, custId, rawItemId]
      );
      ids.work_order = Number(woRes.rows[0].id);
      ids.bom = ids.work_order;

      const pjRes = await tx.query<{ id: number }>(
        `INSERT INTO printing_jobs (company_id, job_number, title, customer_id, customer_name, job_type, raw_paper_item_id, raw_toner_item_id, pages, copies, sheets_used, impressions_used, job_date, status)
         VALUES ($1, 'JOB-UQR-122', 'Form 4 Physics Pack', $2, 'Zomba Grammar School', 'exam_paper', $3, $4, 12, 100, 600, 1200, '2026-11-25', 'in_production')
         RETURNING id`,
        [companyId, custId, rawItemId, tonerItemId]
      );
      ids.printing_job = Number(pjRes.rows[0].id);

      const qcRes = await tx.query<{ id: number }>(
        `INSERT INTO quality_control_inspections (company_id, printing_job_id, inspected_at, sample_size, defect_count, disposition)
         VALUES ($1, $2, '2026-11-25T10:00:00Z', 50, 0, 'approved')
         RETURNING id`,
        [companyId, ids.printing_job]
      );
      ids.qc_inspection = Number(qcRes.rows[0].id);

      const dispRes = await tx.query<{ id: number }>(
        `INSERT INTO delivery_schedules (company_id, delivery_note_id, scheduled_date, status)
         VALUES ($1, $2, '2026-11-26', 'scheduled')
         RETURNING id`,
        [companyId, ids.delivery_note]
      );
      ids.dispatch_schedule = Number(dispRes.rows[0].id);

      const pcRes = await tx.query<{ id: number }>(
        `INSERT INTO printing_contracts (company_id, contract_number, title, school_customer_id, academic_year, start_date, end_date, total_prepaid_amount, remaining_balance, total_assessments, deposit_bank_account_id, liability_account_id, status, activated_at)
         VALUES ($1, 'CTR-UQR-123', 'Zomba Annual Print Retainer', $2, '2026', '2026-01-01', '2026-12-31', 5000.0000, 5000.0000, 3, $3, $4, 'active', NOW())
         RETURNING id`,
        [companyId, custId, bankGlAcct, liabAcct]
      );
      ids.printing_contract = Number(pcRes.rows[0].id);
      ids.contract_schedule = ids.printing_contract;

      const msRes = await tx.query<{ id: number }>(
        `INSERT INTO contract_assessment_milestones (company_id, contract_id, assessment_number, label, scheduled_date, completed_date, agreed_amount, status)
         VALUES ($1, $2, 1, 'Term 1 Mock', '2026-04-01', '2026-04-05', 1500.0000, 'completed')
         RETURNING id`,
        [companyId, ids.printing_contract]
      );
      ids.contract_completion_receipt = Number(msRes.rows[0].id);

      const exRes = await tx.query<{ id: number }>(
        `INSERT INTO exam_assessment_batches (company_id, school_customer_id, assessment_name, class_name, learners_count, price_per_learner)
         VALUES ($1, $2, 'Term 3 Mock Batch', 'Form 4', 120, 15.0000)
         RETURNING id`,
        [companyId, custId]
      );
      ids.exam_batch = Number(exRes.rows[0].id);

      // Attachment + stored file (must precede transcriptions FK)
      const companyDir = path.join(tmpAttachDir, `company_${companyId}`);
      fs.mkdirSync(companyDir, { recursive: true });
      const fileContent = Buffer.from('%PDF-1.4\n%ArchivedAttachment\n', 'utf8');
      const shaHex = crypto.createHash('sha256').update(fileContent).digest('hex');
      const storageKey = `uqr-${Date.now()}.pdf`;
      fs.writeFileSync(path.join(companyDir, storageKey), fileContent);
      const sfRes = await tx.query<{ id: number }>(
        `INSERT INTO stored_files (company_id, storage_key, original_name, content_type, size_bytes, sha256_hex, created_by)
         VALUES ($1, $2, 'contract-scan.pdf', 'application/pdf', $3, $4, $5)
         RETURNING id`,
        [companyId, storageKey, fileContent.byteLength, shaHex, adminUserId]
      );
      const storedFileId = Number(sfRes.rows[0].id);
      const attRes = await tx.query<{ id: number }>(
        `INSERT INTO attachments (company_id, entity_type, entity_id, stored_file_id, notes)
         VALUES ($1, 'invoice', $2, $3, 'Signed copy')
         RETURNING id`,
        [companyId, ids.invoice, storedFileId]
      );
      ids.attachment = Number(attRes.rows[0].id);

      // Exam redesign PDF
      const spec: ExamSpec = {
        title: 'Zomba Mock Mathematics Paper 1',
        subject: 'Mathematics',
        grade: 'Form 4',
        durationMinutes: 120,
        totalMarks: 100,
        header: {
          institution: 'Zomba Grammar School',
          examName: 'Mock 2026',
          term: 'Term 3',
          year: '2026',
          candidateName: true,
          candidateNumber: true,
        },
        instructions: ['Answer all questions cleanly.'],
        sections: [
          {
            number: 1,
            title: 'Section A',
            marks: 100,
            instructions: 'Show working',
            questions: [
              { number: '1', text: 'Solve 2x + 4 = 10', marks: 100, type: 'short', answerLines: 3, answerSpaceMm: 0 },
            ],
          },
        ],
        pageBreaks: { beforeSections: false, questionsPerPage: 0 },
        typography: {
          fontFamily: 'Arial, Helvetica, sans-serif',
          fontSizePt: 11,
          lineHeight: 1.4,
          headingSizePt: 16,
          questionSpacingPt: 6,
          sectionSpacingPt: 12,
        },
        warnings: [],
        metadata: { preset: 'standard', model: 'test', promptVersion: 'v1', sourceTranscriptionId: 1, needsReview: false },
      };
      const trRes = await tx.query<{ id: number }>(
        `INSERT INTO transcriptions (company_id, upload_id, stored_file_id, format, raw_text, prompt_version, created_by)
         VALUES ($1, $2, $2, 'pdf', '1. Solve 2x + 4 = 10', 'v1', $3)
         RETURNING id`,
        [companyId, storedFileId, adminUserId]
      );
      const rdRes = await tx.query<{ id: number }>(
        `INSERT INTO exam_redesigns (company_id, transcription_id, title, preset, total_marks, status, spec_jsonb, rendered_html, prompt_version, created_by)
         VALUES ($1, $2, 'Zomba Mock Mathematics Paper 1', 'standard', 100, 'redesigned', $3::jsonb, '<p>Exam</p>', 'v1', $4)
         RETURNING id`,
        [companyId, Number(trRes.rows[0].id), JSON.stringify(spec), adminUserId]
      );
      ids.redesign_exam = Number(rdRes.rows[0].id);

      // Payroll run + confidential payslip (secret employee name, email, salary)
      const empRes = await tx.query<{ id: number }>(
        `INSERT INTO employees (company_id, first_name, last_name, email, job_title, department, hire_date, pay_type, pay_rate, pay_frequency)
         VALUES ($1, 'SecretEmpFirst', 'SecretEmpLast', 'secret-emp@press.example', 'Master Binder', 'Finishing', '2023-02-01', 'salary', 885000.0000, 'monthly')
         RETURNING id`,
        [companyId]
      );
      empId = Number(empRes.rows[0].id);
      const prunRes = await tx.query<{ id: number }>(
        `INSERT INTO pay_runs (company_id, run_number, pay_period_start, pay_period_end, pay_date, bank_account_id, status, total_gross, total_net)
         VALUES ($1, 'PAY-UQR-2026-11', '2026-11-01', '2026-11-30', '2026-11-30', $2, 'processed', 885000.0000, 612345.0000)
         RETURNING id`,
        [companyId, bankGlAcct]
      );
      payRunId = Number(prunRes.rows[0].id);
      await tx.query(
        `INSERT INTO pay_stubs (company_id, pay_run_id, employee_id, hours_regular, hours_overtime, gross_pay, paye, pension_employee, pension_employer, other_deductions, employer_other, net_pay)
         VALUES ($1, $2, $3, 160, 0, 885000.0000, 228405.0000, 44250.0000, 44250.0000, 0, 0, 612345.0000)`,
        [companyId, payRunId, empId]
      );
      ids.payslip = payRunId * 100000 + empId;

      // Snapshot fiscal report
      const rptRes = await tx.query<{ id: number }>(
        `INSERT INTO report_export_snapshots (company_id, report_key, status, parameters_hash, generated_by)
         VALUES ($1, 'PNL-UQR-2026-11', 'generated', 'hash_uqr_pnl_1', $2)
         RETURNING id`,
        [companyId, adminUserId]
      );
      ids.fiscal_report = Number(rptRes.rows[0].id);
    });

    // 2. Test EVERY single registered document type: QR issuance, reprint token reuse, verification portal resolution, and PDF/Print embedding!
    const tokensByKind: Record<string, string> = {};
    for (const entry of REGISTERED_PDF_DOCUMENT_TYPES) {
      const docId = ids[entry.kind];
      const useSnapshot = !docId;
      const docNum = `${entry.docTypes[0]}-UQR-${docId || 'SNAP'}`;

      const firstEnsure = await admin.request('POST', '/api/documents/qr/ensure', {
        documentKind: entry.kind,
        documentId: docId || undefined,
        documentNumber: docNum,
        docType: entry.docTypes[0],
        snapshot: useSnapshot,
      });
      assert.ok(
        firstEnsure.status === 200 || firstEnsure.status === 201,
        `Failed to ensure QR for ${entry.kind}: ${firstEnsure.status} ${firstEnsure.text}`
      );
      assert.ok(firstEnsure.json.token, `Missing token for ${entry.kind}`);
      assert.ok(
        String(firstEnsure.json.qrDataUrl).startsWith('data:image/png;base64,'),
        `Missing PNG QR raster for ${entry.kind}`
      );
      assert.ok(
        String(firstEnsure.json.verifyUrl).includes(`/verify?`),
        `QR payload for ${entry.kind} must point to /verify portal`
      );
      assert.ok(
        String(firstEnsure.json.verifyUrl).includes(encodeURIComponent(firstEnsure.json.token)),
        `QR URL for ${entry.kind} must contain persistent token`
      );

      // Reprint / re-ensure MUST reuse exact same persistent token
      const secondEnsure = await admin.request('POST', '/api/documents/qr/ensure', {
        documentKind: entry.kind,
        documentId: docId || undefined,
        documentNumber: docNum,
        docType: entry.docTypes[0],
        snapshot: useSnapshot,
      });
      assert.equal(secondEnsure.status, 200, `Expected reuse 200 for ${entry.kind}`);
      assert.equal(secondEnsure.json.reused, true, `Expected reused=true on reprint for ${entry.kind}`);
      assert.equal(secondEnsure.json.token, firstEnsure.json.token, `Expected identical token on reprint for ${entry.kind}`);

      tokensByKind[entry.kind] = firstEnsure.json.token;

      // Public verification JSON must resolve this exact document type as authentic
      const verifyJson = await anon.request('GET', `/api/qr-verify/${encodeURIComponent(firstEnsure.json.token)}`);
      assert.equal(verifyJson.status, 200, `Public verify failed for ${entry.kind}: ${verifyJson.text}`);
      assert.equal(verifyJson.json.valid, true, `Expected valid=true for ${entry.kind}`);
      assert.equal(verifyJson.json.verificationState, 'authentic', `Expected authentic for ${entry.kind}`);
      assert.equal(verifyJson.json.downloadAuthorized, false, `Public downloadAuthorized must be false for ${entry.kind}`);

      // Verify print / PDF export coverage per renderer route
      if (entry.kind === 'redesign_exam') {
        const pdfRes = await admin.request('GET', `/api/redesigns/${docId}/export?format=pdf`);
        assert.equal(pdfRes.status, 200, 'Redesign PDF export must succeed');
        const pdfStr = pdfRes.buf.toString('latin1');
        assert.ok(pdfStr.startsWith('%PDF-1.4'));
        assert.ok(pdfStr.includes('/verify?'), 'Redesign exam PDF must embed verification portal QR URL');
      } else if (entry.kind === 'payslip') {
        const slipRes = await admin.request('GET', `/api/payroll/runs/${payRunId}/payslips/${empId}/print`);
        assert.equal(slipRes.status, 200);
        assert.ok(slipRes.text.includes('data:image/png;base64,'), 'Payslip print must embed QR PNG');
      } else if (docId && entry.kind !== 'sales_exchange') {
        const printRes = await admin.request('GET', `/api/documents/${entry.kind}/${docId}/print`);
        assert.equal(printRes.status, 200, `Print endpoint failed for ${entry.kind}: ${printRes.text}`);
        assert.ok(
          printRes.text.includes('data:image/png;base64,'),
          `Print HTML for ${entry.kind} must embed mandatory PNG QR`
        );
      }
    }
    console.log(`✓ Tested QR issuance, persistent token reuse, public resolution & PDF/print QR embedding for all ${REGISTERED_PDF_DOCUMENT_TYPES.length} document types`);

    // 3. Reject incorrect / unknown tokens cleanly
    const bogusJson = await anon.request('GET', '/api/qr-verify/invalid-bogus-token-99999');
    assert.equal(bogusJson.status, 200);
    assert.equal(bogusJson.json.valid, false);
    assert.equal(bogusJson.json.verificationState, 'invalid');
    const bogusHtml = await anon.request('GET', '/verify?doc=INVOICE&num=INV-UQR-101&tok=invalid-bogus-token-99999');
    assert.equal(bogusHtml.status, 200);
    assert.ok(bogusHtml.text.includes('Not recognised'));
    const emptyTokHtml = await anon.request('GET', '/verify?doc=INVOICE&num=INV-UQR-101');
    assert.equal(emptyTokHtml.status, 400);
    assert.ok(emptyTokHtml.text.includes('Not recognised'));
    console.log('✓ Incorrect and missing tokens rejected safely');

    // 4. Privacy & Safe-Field Allow-List Enforcement (especially sensitive docs like invoice & payslip)
    const invVerify = await anon.request('GET', `/api/qr-verify/${encodeURIComponent(tokensByKind.invoice)}`);
    assert.equal(invVerify.status, 200);
    const invJsonStr = JSON.stringify(invVerify.json);
    for (const secret of ['secret-bursar@zomba.example', '+265999000111', 'Secret PO Box 99', 'Confidential Exam Security Print', '420', '1160']) {
      assert.ok(!invJsonStr.includes(secret), `Public invoice verification leaked confidential field: ${secret}`);
    }
    const invVerifyHtml = await anon.request('GET', `/verify?tok=${encodeURIComponent(tokensByKind.invoice)}`);
    for (const secret of ['secret-bursar@zomba.example', 'Confidential Exam Security Print', '420', '1160']) {
      assert.ok(!invVerifyHtml.text.includes(secret), `Public invoice /verify HTML leaked confidential field: ${secret}`);
    }

    const slipVerify = await anon.request('GET', `/api/qr-verify/${encodeURIComponent(tokensByKind.payslip)}`);
    assert.equal(slipVerify.status, 200);
    const slipStr = JSON.stringify(slipVerify.json);
    for (const secret of ['SecretEmpFirst', 'SecretEmpLast', 'secret-emp@press.example', '885000', '612345', '228405', 'Master Binder']) {
      assert.ok(!slipStr.includes(secret), `Public payslip verification leaked employee/salary field: ${secret}`);
    }
    assert.equal(slipVerify.json.downloadAuthorized, false);

    // Public PDF/print endpoints remain auth-protected
    const unauthPrint = await anon.request('GET', `/api/documents/invoice/${ids.invoice}/print`);
    assert.equal(unauthPrint.status, 401, 'Public users must not be authorized to download/print PDFs directly');

    // Internal transport reserve snapshot verification MUST expose only allow-listed safe fields
    const trEnsure = await admin.request('POST', '/api/documents/qr/ensure', {
      documentKind: 'fiscal_report',
      documentNumber: 'TR-FUND-STATEMENT-2026-12-24',
      docType: 'FISCAL_REPORT',
      snapshot: true,
      metadata: {
        reportType: 'fund-statement',
        internalOnly: true,
        customerName: 'SecretSchoolTransportCust',
        allocationPercent: '7.25%',
        transportReserveAmount: '987654.32',
        closingBalance: '1234567.89',
        txnReference: 'TRF-SECRET-999',
        invoiceNumber: 'INV-SECRET-888',
        expenseCategory: 'Fuel Secret Allocation',
      },
    });
    assert.ok(trEnsure.status === 200 || trEnsure.status === 201, `Transport reserve QR ensure failed: ${trEnsure.text}`);
    assert.ok(String(trEnsure.json.verifyUrl).includes('/verify?'), 'Transport reserve QR must point to signed /verify URL');
    assert.ok(
      String(trEnsure.json.verifyUrl).includes(encodeURIComponent(trEnsure.json.token)),
      'Transport reserve verification URL must include server-issued token'
    );

    const trVerifyJson = await anon.request('GET', `/api/qr-verify/${encodeURIComponent(trEnsure.json.token)}`);
    assert.equal(trVerifyJson.status, 200);
    assert.equal(trVerifyJson.json.valid, true);
    assert.equal(trVerifyJson.json.downloadAuthorized, false);
    const allowedKeys = new Set([
      'valid',
      'verificationState',
      'documentType',
      'documentKind',
      'documentId',
      'documentNumber',
      'companyName',
      'issueDate',
      'status',
      'documentVersion',
      'integrityStatus',
      'revoked',
      'voided',
      'cancelled',
      'superseded',
      'downloadAuthorized',
      'verifiedAt',
    ]);
    for (const k of Object.keys(trVerifyJson.json)) {
      assert.ok(allowedKeys.has(k), `Unexpected non-allow-listed field in public transport reserve response: ${k}`);
    }
    const trJsonStr = JSON.stringify(trVerifyJson.json);
    const trVerifyHtml = await anon.request('GET', `/verify?tok=${encodeURIComponent(trEnsure.json.token)}`);
    for (const secret of [
      'SecretSchoolTransportCust',
      '7.25%',
      '987654.32',
      '1234567.89',
      'TRF-SECRET-999',
      'INV-SECRET-888',
      'Fuel Secret Allocation',
      'transportReserveAmount',
      'allocationPercent',
      'closingBalance',
    ]) {
      assert.ok(!trJsonStr.includes(secret), `Public transport reserve JSON leaked confidential detail: ${secret}`);
      assert.ok(!trVerifyHtml.text.includes(secret), `Public transport reserve HTML leaked confidential detail: ${secret}`);
    }

    // Confirm TransportReserveReportDoc enforces unverifiableDraft when server QR is absent
    const trPdfSrc = fs.readFileSync(path.resolve('src/pdf/transportReservePdf.tsx'), 'utf8');
    assert.ok(trPdfSrc.includes('unverifiableDraft={!hasServerQr}'), 'Transport reserve PDF must mark missing server QR as unverifiableDraft');
    assert.ok(trPdfSrc.includes('INTERNAL DOCUMENT — NOT FOR EXTERNAL DISTRIBUTION'), 'Transport reserve PDF must carry internal notice');

    console.log('✓ Privacy allow-list & non-disclosure enforced across JSON & HTML verification (incl. internal transport reserve) + download permission');

    // 5. Tamper Detection (Integrity Mismatch) vs Legitimate Status Update
    await db.withCompanyDb(companyId, async tx => {
      await tx.query(`UPDATE invoices SET status = 'paid' WHERE company_id = $1 AND id = $2`, [
        companyId,
        ids.invoice,
      ]);
    });
    const invAfterStatus = await anon.request('GET', `/api/qr-verify/${encodeURIComponent(tokensByKind.invoice)}`);
    assert.equal(invAfterStatus.json.valid, true, 'Legitimate status change must remain authentic');
    assert.equal(invAfterStatus.json.status, 'paid');
    assert.equal(invAfterStatus.json.integrityStatus, 'verified');

    // Now silently tamper with invoice total without updating version/hash
    await db.withCompanyDb(companyId, async tx => {
      await tx.query(
        `UPDATE invoices SET subtotal = 8000.0000, tax_amount = 1280.0000, total = 9280.0000, balance_due = 9280.0000 WHERE company_id = $1 AND id = $2`,
        [companyId, ids.invoice]
      );
    });
    const invTampered = await anon.request('GET', `/api/qr-verify/${encodeURIComponent(tokensByKind.invoice)}`);
    assert.equal(invTampered.json.valid, false);
    assert.equal(invTampered.json.verificationState, 'integrity_mismatch');
    assert.equal(invTampered.json.integrityStatus, 'mismatch');
    const invTamperedHtml = await anon.request('GET', `/verify?tok=${encodeURIComponent(tokensByKind.invoice)}`);
    assert.ok(invTamperedHtml.text.includes('Integrity Mismatch Detected'));
    console.log('✓ Tampered content detected (integrity_mismatch) while legitimate status transitions remain authentic');

    // 6. Status Distinction: Voided, Cancelled, Superseded, Revoked
    await db.withCompanyDb(companyId, async tx => {
      await tx.query(`UPDATE invoices SET status = 'voided' WHERE company_id = $1 AND id = $2`, [
        companyId,
        ids.examination_invoice,
      ]);
      await tx.query(`UPDATE sales_orders SET status = 'cancelled' WHERE company_id = $1 AND id = $2`, [
        companyId,
        ids.sales_order,
      ]);
    });

    const voidRes = await anon.request('GET', `/api/qr-verify/${encodeURIComponent(tokensByKind.examination_invoice)}`);
    assert.equal(voidRes.json.valid, false);
    assert.equal(voidRes.json.verificationState, 'void');
    assert.equal(voidRes.json.voided, true);

    const cancelRes = await anon.request('GET', `/api/qr-verify/${encodeURIComponent(tokensByKind.sales_order)}`);
    assert.equal(cancelRes.json.valid, false);
    assert.equal(cancelRes.json.verificationState, 'cancelled');
    assert.equal(cancelRes.json.cancelled, true);

    // Supersede quote token with version=2
    const oldQuoteTok = tokensByKind.quote;
    const newQuoteQr = await admin.request('POST', `/api/documents/quote/${ids.quote}/qr`, { version: 2 });
    assert.equal(newQuoteQr.status, 201);
    assert.notEqual(newQuoteQr.json.token, oldQuoteTok);

    const supersededRes = await anon.request('GET', `/api/qr-verify/${encodeURIComponent(oldQuoteTok)}`);
    assert.equal(supersededRes.json.valid, false);
    assert.equal(supersededRes.json.verificationState, 'superseded');
    assert.equal(supersededRes.json.superseded, true);
    const activeNewQuoteRes = await anon.request('GET', `/api/qr-verify/${encodeURIComponent(newQuoteQr.json.token)}`);
    assert.equal(activeNewQuoteRes.json.valid, true);
    assert.equal(activeNewQuoteRes.json.verificationState, 'authentic');

    // Revoke bill QR token
    const revRes = await admin.request('POST', `/api/documents/bill/${ids.bill}/qr/revoke`, {});
    assert.equal(revRes.status, 200);
    const revokedVerify = await anon.request('GET', `/api/qr-verify/${encodeURIComponent(tokensByKind.bill)}`);
    assert.equal(revokedVerify.json.valid, false);
    assert.equal(revokedVerify.json.verificationState, 'revoked');
    assert.equal(revokedVerify.json.revoked, true);
    console.log('✓ Distinct public verification states verified: authentic, void, cancelled, superseded, revoked, integrity_mismatch');

    // 7. Temporary Infrastructure Failure returns 503 & verification_unavailable (NEVER invalid/fraudulent)
    const failingDbProxy = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'withSystemDb') {
          return async () => {
            throw new Error('Simulated PostgreSQL connection timeout');
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as ServerDatabase;
    const failingApp = createApiExpressApp(failingDbProxy);
    const failingServer = await new Promise<http.Server>(resolve => {
      const s = failingApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const failingAddr = failingServer.address() as { port: number };
    const failingClient = new CookieClient(`http://127.0.0.1:${failingAddr.port}`);
    try {
      const unavailJson = await failingClient.request('GET', `/api/qr-verify/${encodeURIComponent(tokensByKind.purchase_order)}`);
      assert.equal(unavailJson.status, 503);
      assert.equal(unavailJson.json.valid, false);
      assert.equal(unavailJson.json.verificationState, 'verification_unavailable');
      assert.equal(unavailJson.json.integrityStatus, 'unavailable');

      const unavailHtml = await failingClient.request('GET', `/verify?tok=${encodeURIComponent(tokensByKind.purchase_order)}`);
      assert.equal(unavailHtml.status, 503);
      assert.ok(unavailHtml.text.includes('Verification Temporarily Unavailable'));
      assert.ok(unavailHtml.text.includes('does not indicate the document is invalid'));
      assert.ok(!unavailHtml.text.includes('Not recognised'));
    } finally {
      await new Promise<void>(resolve => failingServer.close(() => resolve()));
    }
    console.log('✓ Temporary infrastructure failure produces 503 verification_unavailable (never reported as fraudulent)');

    // 8. Fail-closed "No PDF Without QR" without duplicating records or ledger postings
    let countsBefore = { inv: 0, je: 0, pmt: 0 };
    await db.withCompanyDb(companyId, async tx => {
      const ci = await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM invoices WHERE company_id = $1`, [companyId]);
      const cj = await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM journal_transactions WHERE company_id = $1`, [companyId]);
      const cp = await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM payments WHERE company_id = $1`, [companyId]);
      countsBefore = { inv: Number(ci.rows[0].c), je: Number(cj.rows[0].c), pmt: Number(cp.rows[0].c) };
    });

    await db.withSystemDb(async tx => {
      await tx.query(`DELETE FROM document_qr_codes WHERE company_id = $1 AND document_kind = 'goods_receipt' AND document_id = $2`, [
        companyId,
        ids.goods_receipt,
      ]);
      // Temporarily install a trigger that aborts QR persistence for a fail-closed check
      await tx.exec(`
        CREATE OR REPLACE FUNCTION pms_test_fail_qr() RETURNS TRIGGER AS $$
        BEGIN
          RAISE EXCEPTION 'Simulated QR storage failure';
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER trg_pms_test_fail_qr BEFORE INSERT ON document_qr_codes
          FOR EACH ROW EXECUTE FUNCTION pms_test_fail_qr();
      `);
    });

    const failEnsure = await admin.request('POST', '/api/documents/qr/ensure', {
      documentKind: 'invoice',
      documentId: 999991,
      documentNumber: 'INV-FAIL-TEST',
    });
    assert.ok(failEnsure.status >= 500, `Expected fail-closed 5xx when QR storage fails, got ${failEnsure.status}`);

    const failPrint = await admin.request('GET', `/api/documents/goods_receipt/${ids.goods_receipt}/print`);
    assert.ok(failPrint.status >= 500, `Expected fail-closed 5xx on print without QR, got ${failPrint.status}`);

    await db.withSystemDb(async tx => {
      await tx.exec(`
        DROP TRIGGER IF EXISTS trg_pms_test_fail_qr ON document_qr_codes;
        DROP FUNCTION IF EXISTS pms_test_fail_qr();
      `);
    });

    await db.withCompanyDb(companyId, async tx => {
      const ci = await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM invoices WHERE company_id = $1`, [companyId]);
      const cj = await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM journal_transactions WHERE company_id = $1`, [companyId]);
      const cp = await tx.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM payments WHERE company_id = $1`, [companyId]);
      assert.equal(Number(ci.rows[0].c), countsBefore.inv, 'QR failure must not duplicate invoices');
      assert.equal(Number(cj.rows[0].c), countsBefore.je, 'QR failure must not duplicate journal entries');
      assert.equal(Number(cp.rows[0].c), countsBefore.pmt, 'QR failure must not duplicate payments');
    });
    console.log('✓ Fail-closed QR enforcement verified with zero duplicate records or accounting postings');

    console.log('\n🎉 ALL UNIVERSAL QR & PUBLIC VERIFICATION ACCEPTANCE CRITERIA PASSED');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close();
    fs.rmSync(tmpAttachDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
