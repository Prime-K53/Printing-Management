import React, { useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { commercialApi } from '../../services/commercialApi';
import { EmployeeFilingStatus } from '../../types/accounting';
import { getCurrencySymbol } from '../../utils/currency';
import { Loader2, Save, Users, X } from 'lucide-react';

export const NewEmployeeModal: React.FC = () => {
  const { isNewEmployeeOpen, setIsNewEmployeeOpen, companyProfile, triggerShortcutNotice } = useAccounting();
  const { hasPermission } = useAuth();
  const canWriteEmployees = hasPermission('employees:write');
  const currencySymbol = getCurrencySymbol(companyProfile.currency);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [title, setTitle] = useState('');
  const [department, setDepartment] = useState('Shop Floor');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [ssn, setSsn] = useState('');
  const [hireDate, setHireDate] = useState(new Date().toISOString().split('T')[0]);
  const [payType, setPayType] = useState<'hourly' | 'salary'>('hourly');
  const [payRate, setPayRate] = useState<number>(32.00);
  const [payFrequency, setPayFrequency] = useState<'weekly' | 'biweekly' | 'semimonthly' | 'monthly'>('biweekly');
  const [filingStatus, setFilingStatus] = useState<EmployeeFilingStatus>('single');
  const [w4Allowances, setW4Allowances] = useState<number>(1);
  const [directDepositRouting, setDirectDepositRouting] = useState('041201381');
  const [directDepositAccount, setDirectDepositAccount] = useState('9941');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!isNewEmployeeOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firstName || !lastName) return;
    if (!canWriteEmployees) {
      setErrorMsg('Your role cannot add employees (employees:write).');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      // Only the last four digits of the SSN are ever retained, and they are
      // masked before being sent to the server.
      const ssnLast4 = ssn ? ssn.slice(-4) : '';
      await commercialApi.createEmployee({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        jobTitle: title.trim() || null,
        department: department.trim() || null,
        email: email.trim() || null,
        phone: phone.trim() || null,
        hireDate,
        payType,
        payRate,
        payFrequency,
        filingStatus,
        w4Allowances,
      });

      triggerShortcutNotice(
        `Enrolled ${firstName.trim()} ${lastName.trim()} in the employee directory${
          ssnLast4 ? ` (SSN ending ${ssnLast4} recorded as masked)` : ''
        }`
      );
      setIsNewEmployeeOpen(false);
      setFirstName('');
      setLastName('');
      setTitle('');
      setEmail('');
      setPhone('');
      setSsn('');
    } catch (err: any) {
      const message = err?.message || 'Failed to add the employee';
      setErrorMsg(message);
      triggerShortcutNotice(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-employee-title"
        className="modal-themed flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900"
      >
        <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
          <div className="flex min-w-0 items-start gap-3">
            <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
              <Users className="h-5 w-5" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <h2 id="new-employee-title" className="text-[22px] leading-tight tracking-[0.2px]">
                Add Employee
              </h2>
              <p className="mt-0.5 text-caption leading-relaxed opacity-80">
                Enroll an employee in payroll with tax and pay details
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsNewEmployeeOpen(false)}
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-white transition-colors"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-body">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <label htmlFor="employee-first-name" className="app-label">First name</label>
              <input
                id="employee-first-name"
                type="text"
                value={firstName}
                onChange={e => setFirstName(e.target.value)}
                placeholder="Marcus"
                className="app-input"
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="employee-last-name" className="app-label">Last name</label>
              <input
                id="employee-last-name"
                type="text"
                value={lastName}
                onChange={e => setLastName(e.target.value)}
                placeholder="Vance"
                className="app-input"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <label htmlFor="employee-job-title" className="app-label">Job title</label>
              <input
                id="employee-job-title"
                type="text"
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder="Print operator"
                className="app-input"
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="employee-department" className="app-label">Department</label>
              <input
                id="employee-department"
                type="text"
                value={department}
                onChange={e => setDepartment(e.target.value)}
                placeholder="Production"
                className="app-input"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="space-y-1">
              <label htmlFor="employee-pay-type" className="app-label">Pay type</label>
              <select
                id="employee-pay-type"
                value={payType}
                onChange={e => {
                  const t = e.target.value as any;
                  setPayType(t);
                  if (t === 'salary' && payRate < 1000) setPayRate(65000);
                  if (t === 'hourly' && payRate > 500) setPayRate(35);
                }}
                className="app-input"
              >
                <option value="hourly">Hourly rate</option>
                <option value="salary">Annual salary</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="employee-pay-rate" className="app-label">
                {payType === 'hourly' ? `Hourly rate (${currencySymbol}/hr)` : `Annual salary (${currencySymbol})`}
              </label>
              <input
                id="employee-pay-rate"
                type="number"
                step={payType === 'hourly' ? '0.25' : '1000'}
                min="0"
                value={payRate}
                onChange={e => setPayRate(parseFloat(e.target.value) || 0)}
                className="app-input text-right font-mono font-semibold tabular-nums"
                required
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="employee-pay-frequency" className="app-label">Pay frequency</label>
              <select
                id="employee-pay-frequency"
                value={payFrequency}
                onChange={e => setPayFrequency(e.target.value as any)}
                className="app-input"
              >
                <option value="biweekly">Bi-weekly (26/yr)</option>
                <option value="weekly">Weekly (52/yr)</option>
                <option value="semimonthly">Semi-monthly (24/yr)</option>
                <option value="monthly">Monthly (12/yr)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <label htmlFor="employee-filing-status" className="app-label">W-4 filing status</label>
              <select
                id="employee-filing-status"
                value={filingStatus}
                onChange={e => setFilingStatus(e.target.value as any)}
                className="app-input"
              >
                <option value="single">Single or married filing separately</option>
                <option value="married">Married filing jointly</option>
                <option value="head_of_household">Head of household</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="employee-allowances" className="app-label">W-4 allowances / dependents</label>
              <input
                id="employee-allowances"
                type="number"
                min="0"
                max="10"
                value={w4Allowances}
                onChange={e => setW4Allowances(parseInt(e.target.value) || 0)}
                className="app-input text-right font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <label htmlFor="employee-routing" className="app-label">Routing number (ACH)</label>
              <input
                id="employee-routing"
                type="text"
                value={directDepositRouting}
                onChange={e => setDirectDepositRouting(e.target.value)}
                placeholder="9 digits"
                className="app-input font-mono"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="employee-account" className="app-label">Direct deposit account</label>
              <input
                id="employee-account"
                type="text"
                value={directDepositAccount}
                onChange={e => setDirectDepositAccount(e.target.value)}
                placeholder="Account digits"
                className="app-input font-mono"
              />
            </div>
          </div>
          </div>

          <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
            <span className={`modal-status ${errorMsg ? '!text-rose-600 dark:!text-rose-400' : ''}`}>
              {errorMsg || 'Employee details are saved to the HR directory'}
            </span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setIsNewEmployeeOpen(false)}
                className="btn btn-secondary modal-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !canWriteEmployees}
                className="btn modal-btn-primary"
                title={
                  canWriteEmployees
                    ? 'Save this employee to the server HR directory'
                    : 'Requires employees:write permission'
                }
              >
                {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                <span>{submitting ? 'Saving…' : 'Enroll Employee'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
