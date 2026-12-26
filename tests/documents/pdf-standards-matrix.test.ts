import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import { renderExamPdf } from '../../src/server/services/redesignExport.ts';
import type { ExamSpec } from '../../src/server/services/redesignSchema.ts';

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

async function main() {
  console.log('=== Prime Printing — Backend PDF, Print & QR Verification Matrix ===\n');

  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-pdf-matrix-'));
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
  const accountant = new CookieClient(baseUrl);

  try {
    assert.equal(
      (await admin.request('POST', '/api/auth/login', { identifier: 'admin', password: 'PrintingAdmin#2026' })).status,
      200
    );
    assert.equal(
      (await accountant.request('POST', '/api/auth/login', { identifier: 'accountant', password: 'PrintingAdmin#2026' })).status,
      200
    );

    const statusRes = await admin.request('GET', '/api/auth/status');
    const companyId = Number(statusRes.json.activeCompany.id);

    // 1. Create parent school + departmental account + invoice & check hierarchy in preview & print
    let deptInvoiceId = 0;
    let deptCustomerId = 0;
    await db.withCompanyDb(companyId, async tx => {
      const distRes = await tx.query<{ id: number }>(
        `INSERT INTO school_districts (company_id, code, name, region)
         VALUES ($1, 'LLW-PDF', 'Lilongwe PDF', 'Central') RETURNING id`,
        [companyId]
      );
      const districtId = Number(distRes.rows[0].id);
      const zoneRes = await tx.query<{ id: number }>(
        `INSERT INTO school_zones (company_id, district_id, code, name)
         VALUES ($1, $2, 'LLW-PDF-Z1', 'Lilongwe PDF Zone') RETURNING id`,
        [companyId, districtId]
      );
      const zoneId = Number(zoneRes.rows[0].id);

      const parentRes = await tx.query<{ id: number }>(
        `INSERT INTO customers (
           company_id, customer_code, customer_type, name, company_name,
           email, phone, billing_address, account_role, district_id, zone_id
         ) VALUES ($1, 'CUST-SCH-P1', 'school', 'Mwenda National High School', 'Mwenda National High School',
           'bursar@mwendahigh.zm', '+260 955 100 100', 'Plot 10, School Rd', 'parent_school', $2, $3)
         RETURNING id`,
        [companyId, districtId, zoneId]
      );
      const parentId = Number(parentRes.rows[0].id);

      const deptRes = await tx.query<{ id: number }>(
        `INSERT INTO customers (
           company_id, customer_code, customer_type, name, company_name,
           email, phone, billing_address, account_role, school_parent_customer_id, department_code, district_id, zone_id
         ) VALUES ($1, 'CUST-SCH-D1', 'school', 'Physics Department', 'Physics Department',
           'physics@mwendahigh.zm', '+260 955 100 202', 'Science Wing, Plot 10', 'department', $2, 'PHY-12', $3, $4)
         RETURNING id`,
        [companyId, parentId, districtId, zoneId]
      );
      deptCustomerId = Number(deptRes.rows[0].id);

      const invRes = await tx.query<{ id: number }>(
        `INSERT INTO invoices (
           company_id, invoice_number, customer_id, invoice_date, due_date, terms_label, status,
           subtotal, tax_rate, tax_amount, total, total_cost, amount_paid, balance_due, notes
         ) VALUES ($1, 'INV-DEPT-777', $2, '2026-11-20', '2026-12-20', 'Net 30', 'sent',
           2000.0000, 0.160000, 320.0000, 2320.0000, 900.0000, 0.0000, 2320.0000, 'Term 3 Physics Papers')
         RETURNING id`,
        [companyId, deptCustomerId]
      );
      deptInvoiceId = Number(invRes.rows[0].id);

      await tx.query(
        `INSERT INTO invoice_lines (company_id, invoice_id, line_order, description, quantity, rate, amount, unit_cost, taxable)
         VALUES ($1, $2, 1, 'Physics Paper 2 Mock Exam', 200, 10.0000, 2000.0000, 4.5000, TRUE)`,
        [companyId, deptInvoiceId]
      );
    });

    const prevRes = await admin.request('GET', `/api/documents/preview/invoice/${deptInvoiceId}`);
    assert.equal(prevRes.status, 200, prevRes.text);
    assert.equal(prevRes.json.preview.counterparty.parentSchoolName, 'Mwenda National High School');
    assert.equal(prevRes.json.preview.counterparty.departmentName, 'Physics Department');
    assert.equal(prevRes.json.preview.counterparty.departmentCode, 'PHY-12');
    assert.equal(prevRes.json.preview.counterparty.accountCode, 'CUST-SCH-D1');
    assert.equal(prevRes.json.preview.totals.taxAmount, 320);

    // Check accountant cost redaction on preview
    const accPrev = await accountant.request('GET', `/api/documents/preview/invoice/${deptInvoiceId}`);
    assert.equal(accPrev.status, 200);
    assert.equal(accPrev.json.preview.totals.totalCost, undefined);
    assert.equal(accPrev.json.preview.totals.grossProfit, undefined);

    // Print HTML route uses the two-column hierarchy: BILL TO = parent school,
    // DEPARTMENT / BRANCH = departmental account (name, its own address/phone,
    // branch account code), with no customer email and K currency symbol.
    const printRes = await admin.request('GET', `/api/documents/invoice/${deptInvoiceId}/print?qr=1`);
    assert.equal(printRes.status, 200);
    assert.ok(printRes.text.includes('Physics Department'), 'Customer name must print');
    assert.ok(printRes.text.includes('Science Wing, Plot 10'), 'Customer address must print');
    assert.ok(printRes.text.includes('+260 955 100 202'), 'Customer contact number must print');
    assert.ok(printRes.text.includes('Mwenda National High School'), 'Parent school must print as BILL TO');
    assert.ok(printRes.text.includes('Branch Account: PHY-12'), 'Department code must print as branch account');
    assert.ok(!printRes.text.includes('physics@mwendahigh.zm'), 'Customer email must not print on customer section');
    assert.ok(!printRes.text.includes('MWK'), 'Print output must use K rather than MWK');
    assert.ok(printRes.text.includes('Physics Paper 2 Mock Exam'), 'Line items must print');
    assert.ok(printRes.text.includes('data:image/png;base64,'), 'QR code must embed in print view');
    assert.ok(printRes.text.includes('Balance Due'), 'Invoice print shows Balance Due');

    // 2. Public QR verification (/verify and /api/qr-verify/:token) + live voiding
    const qrGen = await admin.request('POST', `/api/documents/invoice/${deptInvoiceId}/qr`, { body: {} });
    assert.equal(qrGen.status, 201, qrGen.text);
    const tok = qrGen.json.token;

    const verifyPage = await admin.request('GET', `/verify?doc=INVOICE&num=INV-DEPT-777&tok=${encodeURIComponent(tok)}`);
    assert.equal(verifyPage.status, 200);
    assert.ok(verifyPage.text.includes('Authentic'));
    assert.ok(!verifyPage.text.includes('Physics Paper 2 Mock Exam'), 'Public verify must not leak line items');
    assert.ok(!verifyPage.text.includes('2,320'), 'Public verify must not leak financial totals');

    // Void invoice directly in DB & confirm public verification flips to Voided
    await db.withCompanyDb(companyId, async tx => {
      await tx.query(`UPDATE invoices SET status = 'voided' WHERE company_id = $1 AND id = $2`, [
        companyId,
        deptInvoiceId,
      ]);
    });

    const verifyJsonAfterVoid = await admin.request('GET', `/api/qr-verify/${tok}`);
    assert.equal(verifyJsonAfterVoid.status, 200);
    assert.equal(verifyJsonAfterVoid.json.valid, false);
    assert.equal(verifyJsonAfterVoid.json.voided, true);
    assert.equal(verifyJsonAfterVoid.json.status, 'voided');

    const verifyPageAfterVoid = await admin.request('GET', `/verify?tok=${encodeURIComponent(tok)}`);
    assert.equal(verifyPageAfterVoid.status, 200);
    assert.ok(verifyPageAfterVoid.text.includes('Voided'));

    // Missing token on /verify safely rejects without leaking PII
    const missingTok = await admin.request('GET', '/verify?doc=INVOICE&num=INV-DEPT-777');
    assert.equal(missingTok.status, 400);
    assert.ok(missingTok.text.includes('Not recognised'));

    // 3. Purchase Order print must suppress Paid / Balance Due & include vendor Tax ID
    let poId = 0;
    await db.withCompanyDb(companyId, async tx => {
      const vendRes = await tx.query<{ id: number }>(
        `INSERT INTO vendors (company_id, vendor_code, name, company_name, ein_or_ssn, email, phone, address)
         VALUES ($1, 'VND-909', 'Lusaka Ink Suppliers', 'Lusaka Ink Suppliers Ltd', 'TPIN-777888', 'orders@lusakaink.zm', '+260 211 999 000', 'Industrial Area')
         RETURNING id`,
        [companyId]
      );
      const vendId = Number(vendRes.rows[0].id);
      const pRes = await tx.query<{ id: number }>(
        `INSERT INTO purchase_orders (company_id, po_number, vendor_id, po_date, expected_date, status, total, notes)
         VALUES ($1, 'PO-2026-909', $2, '2026-11-20', '2026-12-05', 'open', 1500.0000, 'Urgent toner restock')
         RETURNING id`,
        [companyId, vendId]
      );
      poId = Number(pRes.rows[0].id);
      await tx.query(
        `INSERT INTO purchase_order_lines (company_id, purchase_order_id, line_order, description, quantity, rate, amount)
         VALUES ($1, $2, 1, 'Black Toner Cartridge', 3, 500.0000, 1500.0000)`,
        [companyId, poId]
      );
    });

    const poPrint = await admin.request('GET', `/api/documents/purchase_order/${poId}/print`);
    assert.equal(poPrint.status, 200);
    assert.ok(poPrint.text.includes('TPIN-777888'), 'PO print includes vendor Tax ID');
    assert.ok(poPrint.text.includes('VND-909'), 'PO print includes vendor account code');
    assert.ok(!poPrint.text.includes('Balance Due:'), 'PO print must not show Balance Due');
    assert.ok(!poPrint.text.includes('Paid / Applied:'), 'PO print must not show Paid / Applied');

    // 4. Payroll Payslip print includes Tax ID, currency, role metadata & QR verification
    let payRunId = 0;
    let empId = 0;
    await db.withCompanyDb(companyId, async tx => {
      const baRes = await tx.query<{ id: number }>(
        `SELECT id FROM bank_accounts WHERE company_id = $1 ORDER BY id ASC LIMIT 1`,
        [companyId]
      );
      let bankAccountId = Number(baRes.rows[0]?.id || 0);
      if (!bankAccountId) {
        const acctRes = await tx.query<{ id: number }>(
          `SELECT id FROM accounts WHERE company_id = $1 AND account_type = 'asset' ORDER BY id ASC LIMIT 1`,
          [companyId]
        );
        const coaId = Number(acctRes.rows[0].id);
        const createdBa = await tx.query<{ id: number }>(
          `INSERT INTO bank_accounts (company_id, account_id, name, account_number)
           VALUES ($1, $2, 'Payroll Checking', 'CHK-001')
           RETURNING id`,
          [companyId, coaId]
        );
        bankAccountId = Number(createdBa.rows[0].id);
      }

      const empRes = await tx.query<{ id: number }>(
        `INSERT INTO employees (company_id, first_name, last_name, job_title, department, hire_date, pay_type, pay_rate, pay_frequency)
         VALUES ($1, 'Bwalya', 'Tembo', 'Senior Press Operator', 'Offset Press', '2024-01-10', 'salary', 12000.0000, 'monthly')
         RETURNING id`,
        [companyId]
      );
      empId = Number(empRes.rows[0].id);
      const prRes = await tx.query<{ id: number }>(
        `INSERT INTO pay_runs (company_id, run_number, pay_period_start, pay_period_end, pay_date, bank_account_id, status, total_gross, total_net)
         VALUES ($1, 'PAY-2026-11', '2026-11-01', '2026-11-30', '2026-11-30', $2, 'processed', 12000.0000, 9600.0000)
         RETURNING id`,
        [companyId, bankAccountId]
      );
      payRunId = Number(prRes.rows[0].id);
      await tx.query(
        `INSERT INTO pay_stubs (company_id, pay_run_id, employee_id, hours_regular, hours_overtime, gross_pay, paye, pension_employee, pension_employer, other_deductions, employer_other, net_pay)
         VALUES ($1, $2, $3, 160, 0, 12000.0000, 1800.0000, 600.0000, 600.0000, 0.0000, 0.0000, 9600.0000)`,
        [companyId, payRunId, empId]
      );
    });

    const payslipRes = await admin.request('GET', `/api/payroll/runs/${payRunId}/payslips/${empId}/print`);
    assert.equal(payslipRes.status, 200, payslipRes.text);
    assert.ok(payslipRes.text.includes('Bwalya Tembo'));
    assert.ok(payslipRes.text.includes('Senior Press Operator'));
    assert.ok(payslipRes.text.includes('Tax ID / TPIN:'));
    assert.ok(payslipRes.text.includes('data:image/png;base64,'), 'Payslip print must include verification QR');

    // 5. Exam redesign PDF normalizes non-ASCII punctuation and prints Page X of Y footer
    const examSpec: ExamSpec = {
      title: 'Physical Science — Final Paper',
      subject: 'Physics',
      grade: 'Form 4',
      durationMinutes: 90,
      totalMarks: 50,
      header: {
        institution: 'Mwenda National High School',
        examName: 'Term 3 Examinations',
        term: 'Term 3',
        year: '2026',
        candidateName: true,
        candidateNumber: true,
      },
      instructions: ['Read every question carefully — use 90° angles where needed.'],
      sections: Array.from({ length: 12 }, (_, idx) => ({
        number: idx + 1,
        title: `Section ${idx + 1}`,
        marks: 10,
        instructions: 'Answer all questions',
        questions: [
          {
            number: `${idx + 1}`,
            text: `Calculate 3 × 4 at 45° — show full working.`,
            marks: 10,
            type: 'short',
            answerLines: 4,
            answerSpaceMm: 0,
          },
        ],
      })),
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
      metadata: {
        preset: 'standard',
        model: 'test-fixture',
        promptVersion: 'v1',
        sourceTranscriptionId: 1,
        needsReview: false,
      },
    };
    const examPdf = renderExamPdf(examSpec);
    const pdfStr = examPdf.toString('latin1');
    assert.ok(pdfStr.startsWith('%PDF-1.4'));
    assert.ok(!pdfStr.includes('?)'), 'Normalized WinAnsi punctuation must not produce literal ? artifacts');
    assert.ok(pdfStr.includes('Page 1 of '), 'Exam PDF must include Page X of Y footer');

    console.log('✅ All backend PDF, print, hierarchy, and QR verification matrix checks passed');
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
