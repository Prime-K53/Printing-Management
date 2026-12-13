import { useCallback, useEffect, useState } from 'react';
import { Building2, Plus, RefreshCw } from 'lucide-react';
import { commercialApi, ApiDepartment, ApiSchoolConsolidated } from '../../services/commercialApi';
import { Button, FormField, InlineAlert, Panel, StatusBadge } from '../common/ui';

/**
 * Parent-school consolidation + department management (Stage 3).
 * Read-only aggregation of parent + department accounts, per currency.
 */
export function SchoolConsolidationPanel({
  customerId,
  onOpenCustomer,
}: {
  customerId: number;
  onOpenCustomer?: (id: number) => void;
}) {
  const [departments, setDepartments] = useState<ApiDepartment[]>([]);
  const [consolidated, setConsolidated] = useState<ApiSchoolConsolidated | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ name: '', departmentCode: '', email: '', creditLimit: '' });
  const [stmt, setStmt] = useState<any>(null);
  const [stmtLoading, setStmtLoading] = useState(false);
  const [range, setRange] = useState({ periodStart: '', periodEnd: new Date().toISOString().slice(0, 10) });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [deps, cons] = await Promise.all([
        commercialApi.listDepartments(customerId),
        commercialApi.getSchoolConsolidated(customerId),
      ]);
      setDepartments(deps);
      setConsolidated(cons);
    } catch (e: any) {
      setError(e?.message || 'Failed to load departments');
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreate() {
    setSaving(true);
    setError(null);
    try {
      await commercialApi.createDepartment(customerId, {
        name: form.name,
        departmentCode: form.departmentCode,
        email: form.email || undefined,
        creditLimit: form.creditLimit || null,
      });
      setForm({ name: '', departmentCode: '', email: '', creditLimit: '' });
      setShowForm(false);
      await load();
    } catch (e: any) {
      setError(e?.message || 'Failed to create department');
    } finally {
      setSaving(false);
    }
  }

  async function loadStatement() {
    setStmtLoading(true);
    setError(null);
    try {
      const s = await commercialApi.getSchoolConsolidatedStatement(customerId, range.periodStart, range.periodEnd);
      setStmt(s);
    } catch (e: any) {
      setError(e?.message || 'Failed to build consolidated statement');
    } finally {
      setStmtLoading(false);
    }
  }

  return (
    <Panel
      title="Departments & consolidated position"
      icon={<Building2 className="h-4 w-4 text-brand-600" />}
      actions={
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />} onClick={load} disabled={loading}>
            Refresh
          </Button>
          <Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setShowForm(v => !v)}>
            Add department
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {error && <InlineAlert tone="error">{error}</InlineAlert>}

        {showForm && (
          <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 p-3 dark:border-white/10 sm:grid-cols-2">
            <FormField label="Department name">
              <input className="app-input w-full" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
            </FormField>
            <FormField label="Department code">
              <input className="app-input w-full" value={form.departmentCode} onChange={e => setForm(f => ({ ...f, departmentCode: e.target.value }))} placeholder="PRIMARY" />
            </FormField>
            <FormField label="Email">
              <input className="app-input w-full" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} />
            </FormField>
            <FormField label="Credit limit">
              <input className="app-input w-full" value={form.creditLimit} onChange={e => setForm(f => ({ ...f, creditLimit: e.target.value }))} />
            </FormField>
            <div className="flex justify-end gap-2 sm:col-span-2">
              <Button variant="secondary" size="sm" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button variant="primary" size="sm" onClick={handleCreate} disabled={saving || !form.name || !form.departmentCode}>
                {saving ? 'Saving…' : 'Create department'}
              </Button>
            </div>
          </div>
        )}

        {consolidated && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-4 text-body">
              <span className="text-slate-500 dark:text-slate-400">Consolidated outstanding (base {consolidated.baseCurrency}):</span>
              <span className="font-mono font-bold text-slate-900 dark:text-white">{consolidated.totalsBase.balanceDue}</span>
              <span className="text-slate-500 dark:text-slate-400">Exposure:</span>
              <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">{consolidated.totalsBase.exposure}</span>
            </div>
            {consolidated.byCurrency.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {consolidated.byCurrency.map(c => (
                  <StatusBadge key={c.currencyCode} tone="info">
                    {c.currencyCode}: {c.invoiceBalanceForeign}
                  </StatusBadge>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 p-3 dark:border-white/10">
          <FormField label="Period start">
            <input type="date" className="app-input w-full" value={range.periodStart} onChange={e => setRange(r => ({ ...r, periodStart: e.target.value }))} />
          </FormField>
          <FormField label="Period end">
            <input type="date" className="app-input w-full" value={range.periodEnd} onChange={e => setRange(r => ({ ...r, periodEnd: e.target.value }))} />
          </FormField>
          <Button variant="secondary" size="sm" icon={<RefreshCw className={`h-3.5 w-3.5 ${stmtLoading ? 'animate-spin' : ''}`} />} onClick={loadStatement} disabled={stmtLoading || !range.periodStart}>
            Consolidated statement
          </Button>
        </div>

        {stmt && (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-3 text-body">
              {stmt.byCurrency.map((c: any) => (
                <StatusBadge key={c.currencyCode} tone="info">
                  {c.currencyCode} open {c.opening.toFixed(2)} → close {c.closing.toFixed(2)}
                </StatusBadge>
              ))}
            </div>
            <div className="max-h-64 overflow-auto rounded-lg border border-slate-200 dark:border-white/10">
              <table className="w-full text-body">
                <thead className="sticky top-0 bg-slate-50 text-2xs uppercase tracking-wide text-slate-500 dark:bg-slate-900 dark:text-slate-400">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold">Date</th>
                    <th className="px-3 py-2 text-left font-semibold">Owner</th>
                    <th className="px-3 py-2 text-left font-semibold">Ref</th>
                    <th className="px-3 py-2 text-left font-semibold">Description</th>
                    <th className="px-3 py-2 text-right font-semibold">Debit</th>
                    <th className="px-3 py-2 text-right font-semibold">Credit</th>
                    <th className="px-3 py-2 text-right font-semibold">Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/10">
                  {stmt.lines.length === 0 && (
                    <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-500 dark:text-slate-400">No transactions in this period.</td></tr>
                  )}
                  {stmt.lines.map((l: any, i: number) => (
                    <tr key={i}>
                      <td className="px-3 py-2">{l.date}</td>
                      <td className="px-3 py-2">{l.departmentCode || l.ownerName}</td>
                      <td className="px-3 py-2 font-mono">{l.reference}</td>
                      <td className="px-3 py-2">{l.description}</td>
                      <td className="px-3 py-2 text-right font-mono">{l.debit}</td>
                      <td className="px-3 py-2 text-right font-mono">{l.credit}</td>
                      <td className="px-3 py-2 text-right font-mono">{l.balance}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-white/10">
          <table className="w-full text-body">
            <thead className="bg-slate-50 text-2xs uppercase tracking-wide text-slate-500 dark:bg-white/[0.04] dark:text-slate-400">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">Department</th>
                <th className="px-3 py-2 text-left font-semibold">Code</th>
                <th className="px-3 py-2 text-right font-semibold">Balance</th>
                <th className="px-3 py-2 text-right font-semibold">Exposure</th>
                <th className="px-3 py-2 text-left font-semibold">Status</th>
                <th className="px-3 py-2 text-right font-semibold">Account</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/10">
              {departments.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-slate-500 dark:text-slate-400">
                    No departments yet. Use “Add department” to create one.
                  </td>
                </tr>
              )}
              {departments.map(d => (
                <tr key={d.id}>
                  <td className="px-3 py-2">
                    <div>{d.companyName || d.name}</div>
                    {d.notes && <div className="text-2xs text-slate-500 dark:text-slate-400">{d.notes}</div>}
                  </td>
                  <td className="px-3 py-2 font-mono text-slate-600 dark:text-slate-300">{d.departmentCode}</td>
                  <td className="px-3 py-2 text-right font-mono">{d.balanceDue}</td>
                  <td className="px-3 py-2 text-right font-mono">{d.exposure}</td>
                  <td className="px-3 py-2"><StatusBadge tone={d.customerStatus === 'active' ? 'success' : 'neutral'}>{d.customerStatus}</StatusBadge></td>
                  <td className="px-3 py-2 text-right">
                    {onOpenCustomer && (
                      <Button variant="secondary" size="sm" onClick={() => onOpenCustomer(d.id)}>
                        Open
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Panel>
  );
}