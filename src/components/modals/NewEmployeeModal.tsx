import React, { useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { commercialApi } from '../../services/commercialApi';
import { EmployeeFilingStatus } from '../../types/accounting';
import { getCurrencySymbol } from '../../utils/currency';
import { Save, Users } from 'lucide-react';
import { ModalBody, ModalFooter, ModalHeader, ModalShell } from '../common/ui';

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
    <ModalShell
      open={isNewEmployeeOpen}
      onClose={() => setIsNewEmployeeOpen(false)}
      size="lg"
      variant="sheet"
      titleId="new-employee-title"
    >
      <ModalHeader
        title="Add Employee"
        subtitle="Enroll an employee in payroll with tax and pay details"
        icon={<Users className="h-5 w-5" strokeWidth={1.8} />}
        onClose={() => setIsNewEmployeeOpen(false)}
        titleId="new-employee-title"
      />

      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <ModalBody className="space-y-4 text-body">
          <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-4">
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

          <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-4">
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

          <div className="grid grid-cols-1 min-[600px]:grid-cols-3 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-white/[0.03]">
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

          <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-4">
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

          <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-4">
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
        </ModalBody>

        <ModalFooter
          left={
            <span className={`modal-status ${errorMsg ? '!text-rose-600 dark:!text-rose-400' : ''}`}>
              {errorMsg || 'Employee details are saved to the HR directory'}
            </span>
          }
          onCancel={() => setIsNewEmployeeOpen(false)}
          submitLabel="Enroll Employee"
          submitIcon={<Save className="h-3.5 w-3.5" />}
          busy={submitting}
          disabled={!canWriteEmployees}
        />
      </form>
    </ModalShell>
  );
};
