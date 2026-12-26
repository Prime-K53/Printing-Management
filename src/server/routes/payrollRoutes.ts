import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import { createEntitlementMiddleware } from '../services/entitlements.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import * as malawiPayroll from '../services/malawiPayroll.ts';
import {
  listPayslips,
  getPayslip,
  reconcilePayrollRun,
  getPayrollBankFile,
  listSalaryStructures,
  createSalaryStructure,
  deleteSalaryStructure,
  listEmployeeLoans,
  createEmployeeLoan,
  listEmployeeDeductions,
  createEmployeeDeduction,
} from '../services/payrollService.ts';
import { Transaction } from '@electric-sql/pglite';
import { parsePositiveIntParam } from '../lib/params.ts';
import * as documentQrService from '../services/documentQrService.ts';

function handleError(res: Response, err: unknown): Response {
  if (err instanceof AccountingError) {
    return res.status(err.statusCode).json({ error: err.message, code: err.code });
  }
  const msg = (err as any)?.message || 'Payroll service error';
  console.error('[Payroll Route Error]', err);
  return res.status(500).json({ error: 'Internal server error' });
}

export function createPayrollRoutes(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, requireReadOrWrite } = createAuthMiddleware(db);
  const { requireEntitlement } = createEntitlementMiddleware(db);

  router.use('/payroll', requireAuth, csrfProtection, requireEntitlement('payroll.malawi'));
  router.use('/payroll', requireReadOrWrite('payroll:read', 'payroll:write'));

  // Salary Advances CRUD
  router.get('/payroll/advances', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const employeeId = req.query.employeeId ? Number(req.query.employeeId) : null;
      const advances = await db.withCompanyDb(auth.companyId, (tx: Transaction) => {
        const params: any[] = [auth.companyId];
        let where = 'WHERE company_id = $1';
        if (employeeId) {
          params.push(employeeId);
          where += ` AND employee_id = $${params.length}`;
        }
        return tx.query<any>(`SELECT * FROM salary_advances ${where} ORDER BY created_at DESC`, params)
          .then((r: any) => r.rows.map((row: any) => ({
            id: Number(row.id),
            companyId: Number(row.company_id),
            employeeId: Number(row.employee_id),
            amount: row.amount,
            repaidAmount: row.repaid_amount,
            repaymentSchedule: row.repayment_schedule,
            status: row.status,
            createdAt: row.created_at,
          })));
      });
      return res.json({ advances });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/payroll/advances', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const { employeeId, amount, repaymentSchedule } = req.body || {};
      if (!employeeId || !amount) {
        return res.status(400).json({ error: 'employeeId and amount are required' });
      }
      const advance = await db.withCompanyDb(auth.companyId, (tx: Transaction) => {
        return tx.query<any>(
          `INSERT INTO salary_advances (company_id, employee_id, amount, repayment_schedule)
           VALUES ($1, $2, $3, $4) RETURNING *`,
          [auth.companyId, employeeId, amount, JSON.stringify(repaymentSchedule || [])]
        ).then((r: any) => {
          const row = r.rows[0];
          return {
            id: Number(row.id),
            companyId: Number(row.company_id),
            employeeId: Number(row.employee_id),
            amount: row.amount,
            repaidAmount: row.repaid_amount,
            repaymentSchedule: row.repayment_schedule,
            status: row.status,
            createdAt: row.created_at,
          };
        });
      });
      return res.status(201).json({ advance });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Deduction Rules CRUD
  router.get('/payroll/deduction-rules', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const rules = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        tx.query<any>(`SELECT * FROM payroll_deduction_rules WHERE company_id = $1 ORDER BY name`, [auth.companyId])
          .then((r: any) => r.rows.map((row: any) => ({
            id: Number(row.id),
            companyId: Number(row.company_id),
            deductionType: row.deduction_type,
            name: row.name,
            calculationMethod: row.calculation_method,
            formula: row.formula,
            applicableTo: row.applicable_to,
            isTaxDeductible: row.is_tax_deductible,
            effectiveFrom: row.effective_from,
            effectiveTo: row.effective_to,
            createdAt: row.created_at,
          })))
      );
      return res.json({ rules });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/payroll/deduction-rules', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const { deductionType, name, calculationMethod, formula, applicableTo, isTaxDeductible, effectiveFrom, effectiveTo } = req.body || {};
      if (!deductionType || !name || !calculationMethod) {
        return res.status(400).json({ error: 'deductionType, name, and calculationMethod are required' });
      }
      const rule = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        tx.query<any>(
          `INSERT INTO payroll_deduction_rules (company_id, deduction_type, name, calculation_method, formula, applicable_to, is_tax_deductible, effective_from, effective_to)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
          [auth.companyId, deductionType, name, calculationMethod, formula || null, applicableTo || 'all', isTaxDeductible || false, effectiveFrom || new Date().toISOString().split('T')[0], effectiveTo || null]
        ).then((r: any) => {
          const row = r.rows[0];
          return {
            id: Number(row.id),
            companyId: Number(row.company_id),
            deductionType: row.deduction_type,
            name: row.name,
            calculationMethod: row.calculation_method,
            formula: row.formula,
            applicableTo: row.applicable_to,
            isTaxDeductible: row.is_tax_deductible,
            effectiveFrom: row.effective_from,
            effectiveTo: row.effective_to,
            createdAt: row.created_at,
          };
        })
      );
      return res.status(201).json({ rule });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Employee Allowances CRUD
  router.get('/payroll/allowances', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const employeeId = req.query.employeeId ? Number(req.query.employeeId) : null;
      const allowances = await db.withCompanyDb(auth.companyId, (tx: Transaction) => {
        const params: any[] = [auth.companyId];
        let where = 'WHERE company_id = $1';
        if (employeeId) {
          params.push(employeeId);
          where += ` AND employee_id = $${params.length}`;
        }
        return tx.query<any>(`SELECT * FROM employee_allowances ${where} ORDER BY created_at DESC`, params)
          .then((r: any) => r.rows.map((row: any) => ({
            id: Number(row.id),
            companyId: Number(row.company_id),
            employeeId: Number(row.employee_id),
            allowanceType: row.allowance_type,
            amount: row.amount,
            effectiveFrom: row.effective_from,
            effectiveTo: row.effective_to,
            createdAt: row.created_at,
          })));
      });
      return res.json({ allowances });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/payroll/allowances', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const { employeeId, allowanceType, amount, effectiveFrom, effectiveTo } = req.body || {};
      if (!employeeId || !allowanceType || amount === undefined) {
        return res.status(400).json({ error: 'employeeId, allowanceType, and amount are required' });
      }
      const allowance = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        tx.query<any>(
          `INSERT INTO employee_allowances (company_id, employee_id, allowance_type, amount, effective_from, effective_to)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
          [auth.companyId, employeeId, allowanceType, amount, effectiveFrom || new Date().toISOString().split('T')[0], effectiveTo || null]
        ).then((r: any) => {
          const row = r.rows[0];
          return {
            id: Number(row.id),
            companyId: Number(row.company_id),
            employeeId: Number(row.employee_id),
            allowanceType: row.allowance_type,
            amount: row.amount,
            effectiveFrom: row.effective_from,
            effectiveTo: row.effective_to,
            createdAt: row.created_at,
          };
        })
      );
      return res.status(201).json({ allowance });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Bank file generation (CSV)
  router.get('/payroll/bank-file', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const payRunId = req.query.payRunId ? Number(req.query.payRunId) : null;
      if (!payRunId) {
        return res.status(400).json({ error: 'payRunId is required' });
      }

      const csv = await db.withCompanyDb(auth.companyId, (tx: Transaction) => {
        return tx.query<any>(
          `SELECT e.employee_number, e.first_name, e.last_name, eba.account_number, eba.bank_name, pr.net_pay::text
           FROM pay_runs pr
           JOIN employees e ON e.company_id = pr.company_id AND e.id = pr.employee_id
           LEFT JOIN employee_bank_accounts eba ON eba.company_id = e.company_id AND eba.employee_id = e.id
           WHERE pr.company_id = $1 AND pr.id = $2`,
          [auth.companyId, payRunId]
        ).then((r: any) => {
          const lines = ['EmployeeNumber,FirstName,LastName,AccountNumber,BankName,NetPay'];
          for (const row of r.rows) {
            lines.push(`${row.employee_number},${row.first_name},${row.last_name},${row.account_number || ''},${row.bank_name || ''},${row.net_pay}`);
          }
          return lines.join('\n');
        });
      });

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="payroll-bank-file.csv"');
      return res.send(csv);
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Malawi statutory configuration ──────────────────────────────────────
  router.get('/payroll/statutory-config', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const config = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => ({
        bands: await malawiPayroll.listPayeBands(tx, auth.companyId),
        rates: await malawiPayroll.listStatutoryRates(tx, auth.companyId),
      }));
      return res.json(config);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/payroll/paye-bands', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const band = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        malawiPayroll.createPayeBand(tx, auth.companyId, req.body || {})
      );
      return res.status(201).json({ band });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.delete('/payroll/paye-bands/:id', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const bandId = parsePositiveIntParam(req.params.id, 'PAYE band id');
      const deleted = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        malawiPayroll.deletePayeBand(tx, auth.companyId, bandId)
      );
      return res.json({ deleted });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/payroll/statutory-rates', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const rate = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        malawiPayroll.createStatutoryRate(tx, auth.companyId, req.body || {})
      );
      return res.status(201).json({ rate });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.delete('/payroll/statutory-rates/:id', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const rateId = parsePositiveIntParam(req.params.id, 'statutory rate id');
      const deleted = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        malawiPayroll.deleteStatutoryRate(tx, auth.companyId, rateId)
      );
      return res.json({ deleted });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // ─── Payslips & reconciliation ───────────────────────────────────────────
  router.get('/payroll/runs/:id/payslips', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const runId = parsePositiveIntParam(req.params.id, 'run id');
      const payslips = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        listPayslips(tx, auth.companyId, runId)
      );
      return res.json({ payslips });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/payroll/runs/:id/payslips/:employeeId', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const runId = parsePositiveIntParam(req.params.id, 'run id');
      const employeeId = parsePositiveIntParam(req.params.employeeId, 'employee id');
      const payslip = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        getPayslip(tx, auth.companyId, runId, employeeId)
      );
      if (!payslip) return res.status(404).json({ error: 'Payslip not found' });
      return res.json({ payslip });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get(
    '/payroll/runs/:id/payslips/:employeeId/print',
    async (req: Request, res: Response) => {
      try {
        const auth = req.auth!;
        const runId = parsePositiveIntParam(req.params.id, 'run id');
        const employeeId = parsePositiveIntParam(req.params.employeeId, 'employee id');
        const { payslip, company, employee, qr } = await db.withCompanyDb(auth.companyId, async (tx: Transaction) => {
          const payslip = await getPayslip(tx, auth.companyId, runId, employeeId);
          if (!payslip) {
            return { payslip: null, company: null, employee: null, qr: null };
          }
          const c = await tx.query<{
            name: string;
            legal_name: string | null;
            tax_id_ein: string | null;
            currency_symbol: string | null;
            address: string | null;
            city_state_zip: string | null;
            phone: string | null;
            email: string | null;
          }>(
            `SELECT name, legal_name, tax_id_ein, currency_symbol, address, city_state_zip, phone, email
               FROM companies WHERE id = $1 LIMIT 1`,
            [auth.companyId]
          );
          const empRes = await tx.query<{
            department: string | null;
            job_title: string | null;
            email: string | null;
          }>(
            `SELECT department, job_title, email FROM employees WHERE company_id = $1 AND id = $2 LIMIT 1`,
            [auth.companyId, employeeId]
          );
          const compositeId = runId * 100000 + employeeId;
          const qrData = await documentQrService.ensureQrToken(
            tx,
            auth.companyId,
            'payslip',
            compositeId,
            {
              version: 1,
              docType: 'PAYSLIP',
              documentNumber: payslip.runNumber,
              issueDate: payslip.payDate ? String(payslip.payDate).slice(0, 10) : undefined,
              baseUrl: `${req.protocol}://${req.get('host') || ''}`,
            }
          );
          return {
            payslip,
            company: c.rows[0] || null,
            employee: empRes.rows[0] || null,
            qr: qrData,
          };
        });
        if (!payslip) return res.status(404).json({ error: 'Payslip not found' });
        if (!qr?.qrDataUrl) {
          return res.status(503).json({
            error: 'Verification QR preparation failed; payslip PDF blocked.',
            code: 'VERIFICATION_UNAVAILABLE',
          });
        }
        const rawCur = String(company?.currency_symbol || 'K').trim();
        const cur = rawCur.toUpperCase() === 'MWK' ? 'K' : rawCur;
        const esc = (v: unknown) =>
          String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
        const money = (n: number) =>
          `${cur} ${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const rows: Array<[string, number]> = [
          ['Gross Pay', payslip.grossPay],
          ['PAYE Tax', payslip.paye],
          ['Pension (Employee)', payslip.pensionEmployee],
          ['Other Deductions', payslip.otherDeductions],
          ['Net Pay', payslip.netPay],
        ];
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>Payslip ${esc(payslip.runNumber)} — ${esc(payslip.employeeName)}</title>
<style>
  @page { size: A4; margin: 18mm 14mm; @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 9px; color: #64748b; } }
  body{font-family:Arial,Helvetica,sans-serif;margin:36px;color:#0f172a;font-size:12px;line-height:1.45}
  h1{font-size:18px;margin:0 0 6px 0}
  table{border-collapse:collapse;width:100%;margin-top:16px}
  td{padding:7px 12px;border-bottom:1px solid #e2e8f0}
  td:last-child{text-align:right;font-family:monospace;font-variant-numeric:tabular-nums}
  .total td{font-weight:bold;border-top:2px solid #0f172a;font-size:13px}
  .footer{margin-top:24px;padding-top:10px;border-top:1px solid #cbd5e1;display:flex;justify-content:space-between;align-items:center;font-size:10px;color:#64748b}
  @media print{body{margin:0}button{display:none}}
</style></head>
<body>
<button onclick="window.print()">Print / Save PDF</button>
<div style="border-bottom:2px solid #0f172a;padding-bottom:10px;margin-bottom:18px">
  <div style="font-size:18px;font-weight:700;text-transform:uppercase">${esc(company?.name || 'Company')}</div>
  ${company?.legal_name && company.legal_name !== company.name ? `<div style="color:#475569;font-size:11px">${esc(company.legal_name)}</div>` : ''}
  <div style="color:#475569;font-size:11px">${esc([company?.address, company?.city_state_zip].filter(Boolean).join(', '))}</div>
  <div style="color:#475569;font-size:11px">${esc([company?.phone, company?.email].filter(Boolean).join(' · '))}</div>
  ${company?.tax_id_ein ? `<div style="color:#475569;font-size:11px;font-family:monospace">Tax ID / TPIN: ${esc(company.tax_id_ein)}</div>` : ''}
</div>
<h1>Employee Payslip — ${esc(payslip.employeeName)}</h1>
<div style="color:#475569;font-size:11px">
  <div><strong>Pay Run:</strong> ${esc(payslip.runNumber)} · <strong>Period:</strong> ${esc(payslip.payPeriodStart)} to ${esc(payslip.payPeriodEnd)} · <strong>Pay Date:</strong> ${esc(payslip.payDate)}</div>
  ${employee?.job_title || employee?.department ? `<div><strong>Role:</strong> ${esc([employee.job_title, employee.department].filter(Boolean).join(' · '))}</div>` : ''}
</div>
<table>${rows.map(([label, value], i) => `<tr class="${i === rows.length - 1 ? 'total' : ''}"><td>${esc(label)}</td><td>${esc(money(value))}</td></tr>`).join('')}</table>
<p style="margin-top:12px;color:#475569;font-size:11px">Employer pension contribution: <strong>${esc(money(payslip.pensionEmployer))}</strong></p>
<div class="footer">
  <div>
    <div><strong>${esc(company?.name || '')}</strong> · Official digitally generated payslip (${esc(payslip.runNumber)}-#${esc(employeeId)})</div>
    <div>Generated ${esc(new Date().toISOString())}</div>
  </div>
  <div style="text-align:right"><img src="${esc(qr.qrDataUrl)}" alt="QR verification code" width="96" height="96" /><div style="font-size:9px;margin-top:2px">Scan to verify</div></div>
</div>
</body></html>`;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.send(html);
      } catch (err) {
        if (err instanceof documentQrService.VerificationUnavailableError) {
          return res.status(503).json({ error: err.message, code: err.code });
        }
        return handleError(res, err);
      }
    }
  );

  router.get('/payroll/runs/:id/reconciliation', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const runId = Number(req.params.id);
      if (!Number.isInteger(runId) || runId <= 0) {
        return res.status(400).json({ error: 'Invalid run id' });
      }
      const reconciliation = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        reconcilePayrollRun(tx, auth.companyId, runId)
      );
      return res.json(reconciliation);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/payroll/runs/:id/bank-file', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const runId = Number(req.params.id);
      if (!Number.isInteger(runId) || runId <= 0) {
        return res.status(400).json({ error: 'Invalid run id' });
      }
      const format = String(req.query.format || 'csv') === 'txt' ? 'txt' : 'csv';
      const file = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        getPayrollBankFile(tx, auth.companyId, runId, format)
      );
      res.setHeader('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8' : 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
      return res.send(file.content);
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/payroll/salary-structures', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const employeeId = req.query.employeeId ? Number(req.query.employeeId) : undefined;
      const structures = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        listSalaryStructures(tx, auth.companyId, employeeId)
      );
      return res.json({ structures });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/payroll/salary-structures', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const structure = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        createSalaryStructure(tx, auth.companyId, req.body || {})
      );
      return res.status(201).json({ structure });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.delete('/payroll/salary-structures/:id', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const structureId = parsePositiveIntParam(req.params.id, 'salary structure id');
      const deleted = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        deleteSalaryStructure(tx, auth.companyId, structureId)
      );
      return res.json({ deleted });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/payroll/loans', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const employeeId = req.query.employeeId ? Number(req.query.employeeId) : undefined;
      const loans = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        listEmployeeLoans(tx, auth.companyId, employeeId)
      );
      return res.json({ loans });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/payroll/loans', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const loan = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        createEmployeeLoan(tx, auth.companyId, req.body || {})
      );
      return res.status(201).json({ loan });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.get('/payroll/deductions', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const employeeId = req.query.employeeId ? Number(req.query.employeeId) : undefined;
      const deductions = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        listEmployeeDeductions(tx, auth.companyId, employeeId)
      );
      return res.json({ deductions });
    } catch (err) {
      return handleError(res, err);
    }
  });

  router.post('/payroll/deductions', async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const deduction = await db.withCompanyDb(auth.companyId, (tx: Transaction) =>
        createEmployeeDeduction(tx, auth.companyId, req.body || {})
      );
      return res.status(201).json({ deduction });
    } catch (err) {
      return handleError(res, err);
    }
  });

  return router;
}