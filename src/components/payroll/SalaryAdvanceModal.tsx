import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, Wallet, BadgeDollarSign, X } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { requestJson } from '../../services/http';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { formatCurrency } from '../../utils/currency';
import {
  Button,
  EmptyState,
  FormField,
  IconButton,
  InlineAlert,
  LoadingState,
  MobileRecordCard,
  PageHeader,
  PageShell,
  Panel,
  StatusBadge,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { appDialog } from '../../design-system';

interface SalaryAdvance {
  id: number;
  employeeId: number;
  amount: string;
  status: string;
  createdAt: string;
}

interface EmployeeLite {
  id: number;
  firstName: string;
  lastName: string;
}

export const SalaryAdvanceModal: React.FC<{ onClose?: () => void; embedded?: boolean }> = ({
  onClose,
  embedded = false,
}) => {
  const { triggerShortcutNotice, companyProfile } = useAccounting();
  const { activeCompany } = useAuth();
  const currency = companyProfile.currency || 'K';
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;

  const initialCache = useMemo(
    () =>
      getViewCache<{ advances: SalaryAdvance[]; employees: EmployeeLite[] }>(
        'salary-advances:list',
        activeCompany?.id
      ),
    [activeCompany?.id]
  );
  const [advances, setAdvances] = useState<SalaryAdvance[]>(() => initialCache?.advances ?? []);
  const [employees, setEmployees] = useState<EmployeeLite[]>(() => initialCache?.employees ?? []);
  const [loading, setLoading] = useState(() => !initialCache);
  const [form, setForm] = useState({ employeeId: '', amount: '', repaymentMonths: '6' });
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!getViewCache('salary-advances:list', activeCompany?.id)) {
      setLoading(true);
    }
    try {
      const [adv, emp] = await Promise.all([
        requestJson<{ advances: SalaryAdvance[] }>('/api/payroll/advances'),
        requestJson<{ employees: EmployeeLite[] }>('/api/employees'),
      ]);
      const nextAdvances = adv.advances || [];
      const nextEmployees = emp.employees || [];
      setAdvances(nextAdvances);
      setEmployees(nextEmployees);
      setViewCache(
        'salary-advances:list',
        { advances: nextAdvances, employees: nextEmployees },
        activeCompany?.id
      );
    } catch (err: any) {
      setError(err?.message || 'Failed to load salary advances');
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const empName = (id: number) => {
    const e = employees.find(x => String(x.id) === String(id));
    return e ? `${e.firstName} ${e.lastName}` : `Employee #${id}`;
  };

  const submit = async () => {
    const months = Number(form.repaymentMonths);
    if (!form.employeeId || !form.amount || !months) {
      setError('Employee, amount and repayment months are required');
      return;
    }
    const amt = Number(form.amount) / months;
    const repaymentSchedule = Array.from({ length: months }, (_, i) => ({
      month: i + 1,
      amount: Number(amt.toFixed(2)),
    }));
    setBusy(true);
    setError(null);
    try {
      await requestJson('/api/payroll/advances', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: Number(form.employeeId),
          amount: Number(form.amount),
          repaymentSchedule,
        }),
      });
      triggerShortcutNotice?.('Advance created');
      setShowForm(false);
      setForm({ employeeId: '', amount: '', repaymentMonths: '6' });
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to create advance');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (advance: SalaryAdvance) => {
    const confirmed = await appDialog.confirm({
      title: 'Cancel Salary Advance',
      message: 'Cancel this salary advance? Remaining scheduled deductions will stop.',
      confirmLabel: 'Cancel Advance',
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await requestJson(`/api/payroll/advances/${advance.id}`, { method: 'DELETE' });
      triggerShortcutNotice?.('Advance cancelled');
      await load();
    } catch (err: any) {
      triggerShortcutNotice?.(err?.message || 'Failed to cancel advance', 'error');
    }
  };

  const newAdvanceButton = (
    <Button
      variant="secondary"
      size="sm"
      onClick={() => {
        setError(null);
        setShowForm(v => !v);
      }}
      icon={<Plus className="h-3.5 w-3.5" strokeWidth={1.75} />}
    >
      New Advance
    </Button>
  );

  const body = (
      <div className="space-y-4">
        {error && (
          <InlineAlert tone="error" onDismiss={() => setError(null)}>
            {error}
          </InlineAlert>
        )}

        {showForm && (
          <div className="surface space-y-3 p-4">
            <div className="grid gap-3 min-[600px]:grid-cols-3">
              <FormField label="Employee" required>
                <select
                  value={form.employeeId}
                  onChange={e => setForm({ ...form, employeeId: e.target.value })}
                  className="app-input"
                >
                  <option value="">Select employee</option>
                  {employees.map(e => (
                    <option key={e.id} value={e.id}>
                      {e.firstName} {e.lastName}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label="Amount" required>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.amount}
                  onChange={e => setForm({ ...form, amount: e.target.value })}
                  placeholder="0.00"
                  className="app-input app-input-mono"
                />
              </FormField>
              <FormField label="Repayment months" required>
                <input
                  type="number"
                  min="1"
                  value={form.repaymentMonths}
                  onChange={e => setForm({ ...form, repaymentMonths: e.target.value })}
                  className="app-input app-input-mono"
                />
              </FormField>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-2xs text-slate-500 dark:text-slate-400">
                {Number(form.amount) > 0 && Number(form.repaymentMonths) > 0 ? (
                  <>
                    Instalment{' '}
                    <span className="font-mono font-semibold">
                      {formatCurrency(
                        Number(form.amount) / Number(form.repaymentMonths),
                        currency
                      )}
                    </span>{' '}
                    per month
                  </>
                ) : (
                  'Enter an amount to preview the instalment.'
                )}
              </p>
              <button
                type="button"
                onClick={submit}
                disabled={busy}
                className="btn btn-primary w-full min-[600px]:w-auto justify-center"
              >
                <Plus className="h-4 w-4" />
                {busy ? 'Creating…' : 'Create advance'}
              </button>
            </div>
          </div>
        )}

        <ContentReveal
          loading={loading && advances.length === 0}
          fallback={<LoadingState label="Loading salary advances..." rows={4} />}
          revealKey="salary-advances-list"
        >
        {advances.length === 0 ? (
          <EmptyState
            title="No salary advances"
            description="Advances appear here once recorded and reduce net pay each run until repaid."
            icon={<Wallet className="h-6 w-6" />}
          />
        ) : isMobileLayout ? (
          <div className="space-y-2.5">
            {advances.map(a => (
              <MobileRecordCard
                key={a.id}
                title={empName(a.employeeId)}
                subtitle={a.createdAt ? new Date(a.createdAt).toLocaleDateString() : '—'}
                badge={
                  <StatusBadge
                    tone={a.status === 'active' ? 'warning' : a.status === 'repaid' ? 'success' : 'neutral'}
                  >
                    {a.status}
                  </StatusBadge>
                }
                amount={formatCurrency(Number(a.amount), currency)}
                amountLabel="Advance Amount"
                actions={
                  <button
                    type="button"
                    onClick={() => remove(a)}
                    title="Cancel advance"
                    aria-label={`Cancel advance for ${empName(a.employeeId)}`}
                    className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-300"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                }
              />
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th className="text-right">Amount</th>
                  <th>Status</th>
                  <th className="text-right">Created</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {advances.map(a => (
                  <tr key={a.id}>
                    <td className="font-medium text-slate-800 dark:text-slate-200">
                      {empName(a.employeeId)}
                    </td>
                    <td className="text-right font-mono font-semibold tabular-nums">
                      {formatCurrency(Number(a.amount), currency)}
                    </td>
                    <td>
                      <StatusBadge
                        tone={a.status === 'active' ? 'warning' : a.status === 'repaid' ? 'success' : 'neutral'}
                      >
                        {a.status}
                      </StatusBadge>
                    </td>
                    <td className="text-right text-xs text-slate-500 dark:text-slate-400">
                      {a.createdAt ? new Date(a.createdAt).toLocaleDateString() : '—'}
                    </td>
                    <td className="text-right">
                      <button
                        type="button"
                        onClick={() => remove(a)}
                        title="Cancel advance"
                        className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-300"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        </ContentReveal>
      </div>
  );

  if (embedded) {
    return (
      <Panel
        title="Salary advances"
        description="Advances are recovered from net pay on a fixed instalment schedule."
        icon={<Wallet className="h-4 w-4 text-brand-600" />}
        actions={
          <div className="flex items-center gap-2">
            {newAdvanceButton}
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                title="Close"
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/[0.06] dark:hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        }
      >
        {body}
      </Panel>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title="Salary Advances"
        subtitle="Advances are recovered from net pay on a fixed instalment schedule."
        icon={<BadgeDollarSign className="h-4 w-4" strokeWidth={1.75} />}
        actions={
          <div className="flex items-center gap-2">
            {newAdvanceButton}
            {onClose && (
              <IconButton label="Close" variant="ghost" size="sm" onClick={onClose}>
                <X className="h-4 w-4" strokeWidth={1.75} />
              </IconButton>
            )}
          </div>
        }
      />
      <Panel>{body}</Panel>
    </PageShell>
  );
};