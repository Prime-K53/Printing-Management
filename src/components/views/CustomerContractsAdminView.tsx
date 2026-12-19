import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileDown,
  FileSignature,
  FileText,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  customerAgreementsApi,
  type ContractOverrideItem,
  type ContractPolicyItem,
  type ContractTemplateItem,
  type CustomerAgreementSummary,
  type SupplyArrangement,
} from '../../services/customerAgreementsApi';

type AdminTab = 'agreements' | 'templates' | 'policies' | 'overrides';

export const CustomerContractsAdminView: React.FC = () => {
  const [tab, setTab] = useState<AdminTab>('agreements');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; msg: string } | null>(null);

  const [agreements, setAgreements] = useState<CustomerAgreementSummary[]>([]);
  const [templates, setTemplates] = useState<ContractTemplateItem[]>([]);
  const [policies, setPolicies] = useState<ContractPolicyItem[]>([]);
  const [overrides, setOverrides] = useState<ContractOverrideItem[]>([]);

  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');

  // Quick policy creation state
  const [newPolicyName, setNewPolicyName] = useState('');
  const [newPolicyType, setNewPolicyType] = useState('school');
  const [newPolicyArr, setNewPolicyArr] = useState<SupplyArrangement>('pay_forward_sig');
  const [newPolicyRequired, setNewPolicyRequired] = useState(true);
  const [savingPolicy, setSavingPolicy] = useState(false);

  // Quick template creation state
  const [newTplCode, setNewTplCode] = useState('');
  const [newTplName, setNewTplName] = useState('');
  const [newTplTitle, setNewTplTitle] = useState('');
  const [newTplFee, setNewTplFee] = useState('25');
  const [savingTpl, setSavingTpl] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [agrRes, tplRes, polRes] = await Promise.all([
        customerAgreementsApi.list({ status: statusFilter, search }),
        customerAgreementsApi.listTemplates(),
        customerAgreementsApi.listPolicies(),
      ]);
      setAgreements(agrRes.agreements);
      setTemplates(tplRes.templates);
      setPolicies(polRes.policies);
      customerAgreementsApi
        .listOverrides()
        .then(r => setOverrides(r.overrides))
        .catch(() => setOverrides([]));
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Failed to load contract management data' });
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleTogglePolicyField = async (
    pol: ContractPolicyItem,
    field: keyof Pick<
      ContractPolicyItem,
      | 'requiresExecutedContract'
      | 'blockQuotes'
      | 'blockSalesOrders'
      | 'blockCreditInvoices'
      | 'blockCashSales'
      | 'isActive'
    >
  ) => {
    try {
      await customerAgreementsApi.savePolicy({
        ...pol,
        [field]: !pol[field],
      });
      setFeedback({ kind: 'ok', msg: `Updated policy "${pol.policyName}".` });
      await loadAll();
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Could not update policy.' });
    }
  };

  const handleAddPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPolicyName.trim()) return;
    setSavingPolicy(true);
    try {
      await customerAgreementsApi.savePolicy({
        policyName: newPolicyName.trim(),
        customerType: newPolicyType || null,
        supplyArrangement: newPolicyArr,
        requiresExecutedContract: newPolicyRequired,
        blockQuotes: false,
        blockSalesOrders: newPolicyRequired,
        blockCreditInvoices: newPolicyRequired,
        blockCashSales: false,
      });
      setNewPolicyName('');
      setFeedback({ kind: 'ok', msg: 'Contract enforcement policy saved.' });
      await loadAll();
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Could not create policy.' });
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleAddTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTplCode.trim() || !newTplName.trim() || !newTplTitle.trim()) return;
    setSavingTpl(true);
    try {
      await customerAgreementsApi.createTemplate({
        code: newTplCode.trim(),
        name: newTplName.trim(),
        title: newTplTitle.trim(),
        latePaymentFeePct: Number(newTplFee || 25),
      });
      setNewTplCode('');
      setNewTplName('');
      setNewTplTitle('');
      setFeedback({ kind: 'ok', msg: 'Contract template created.' });
      await loadAll();
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Could not create template.' });
    } finally {
      setSavingTpl(false);
    }
  };

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight text-slate-900 dark:text-white">
            <FileSignature className="h-5 w-5 text-[#0f4c81]" />
            Customer Contracts & Digital Signing
          </h1>
          <p className="mt-0.5 text-xs text-slate-500">
            Versioned payment agreements, supply enforcement policies, digital signing status, and
            override audit trail.
          </p>
        </div>
        <button type="button" onClick={loadAll} className="btn btn-secondary text-xs">
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {feedback && (
        <div
          className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium ${
            feedback.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {feedback.kind === 'ok' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0" />
          )}
          <span>{feedback.msg}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 dark:border-white/10">
        {(
          [
            ['agreements', `Agreements (${agreements.length})`],
            ['templates', `Templates & Versions (${templates.length})`],
            ['policies', `Enforcement Policies (${policies.length})`],
            ['overrides', `Override Log (${overrides.length})`],
          ] as Array<[AdminTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              tab === id
                ? 'bg-[#0f4c81] text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-10 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading contract register...
        </div>
      ) : tab === 'agreements' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search reference or customer..."
              className="app-input w-64 text-xs"
            />
            <select
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              className="app-input w-48 text-xs"
            >
              <option value="all">All Statuses</option>
              <option value="draft">Draft</option>
              <option value="pending_signature">Pending Signature</option>
              <option value="partially_signed">Partially Signed</option>
              <option value="executed">Executed</option>
              <option value="expired">Expired</option>
              <option value="terminated">Terminated</option>
              <option value="superseded">Superseded</option>
            </select>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500 dark:border-white/10 dark:bg-slate-800/50">
                <tr>
                  <th className="px-4 py-2.5">Reference</th>
                  <th className="px-4 py-2.5">Customer / School</th>
                  <th className="px-4 py-2.5">Arrangement</th>
                  <th className="px-4 py-2.5">Version</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Executed</th>
                  <th className="px-4 py-2.5 text-right">PDF</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                {agreements.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      No customer agreements found. Create one from Customer Center &rarr; Contracts.
                    </td>
                  </tr>
                ) : (
                  agreements.map(a => (
                    <tr key={a.id} className="hover:bg-slate-50 dark:hover:bg-white/[0.02]">
                      <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 dark:text-white">
                        {a.contractReference}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-800 dark:text-slate-100">
                          {a.customerName}
                        </div>
                        {a.branchName && (
                          <div className="text-[11px] text-slate-500">{a.branchName}</div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                        {a.supplyArrangement.replace(/_/g, ' ')}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                        {a.versionLabel}
                      </td>
                      <td className="px-4 py-2.5 uppercase">
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                          {a.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-500">
                        {a.executedAt ? new Date(a.executedAt).toLocaleDateString() : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <a
                          href={customerAgreementsApi.getPdfUrl(a.id)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-semibold text-[#0f4c81] hover:underline"
                        >
                          <FileDown className="h-3.5 w-3.5" />
                          PDF
                        </a>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'templates' ? (
        <div className="space-y-4">
          <div className="space-y-3">
            {templates.map(tpl => (
              <div
                key={tpl.id}
                className="rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-slate-900"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <FileText className="h-4 w-4 text-[#0f4c81]" />
                      <h3 className="text-sm font-bold text-slate-900 dark:text-white">{tpl.name}</h3>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                        {tpl.code}
                      </span>
                    </div>
                    {tpl.description && (
                      <p className="mt-1 text-xs text-slate-500">{tpl.description}</p>
                    )}
                  </div>
                </div>
                <div className="mt-3 space-y-2">
                  {tpl.versions.map(v => (
                    <div
                      key={v.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs dark:border-white/5 dark:bg-slate-800/40"
                    >
                      <div>
                        <span className="font-bold text-slate-800 dark:text-slate-100">
                          {v.versionLabel}
                        </span>{' '}
                        &mdash; {v.title}
                        <span className="ml-2 text-slate-500">
                          (Delivery {v.deliveryWorkingDays}d • Due {v.paymentDueDays}d • Late fee{' '}
                          {v.latePaymentFeePct}%/mo)
                        </span>
                      </div>
                      {v.latePaymentLegalReviewFlag && (
                        <span className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                          <AlertTriangle className="h-3 w-3" />
                          Sec 4.4 Flagged for Legal Review
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <form
            onSubmit={handleAddTemplate}
            className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-white/10 dark:bg-slate-800/40"
          >
            <h4 className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-white">
              <Plus className="h-3.5 w-3.5" /> Add Contract Template
            </h4>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
              <input
                required
                value={newTplCode}
                onChange={e => setNewTplCode(e.target.value)}
                placeholder="Code (e.g. CORPORATE_NET30)"
                className="app-input text-xs"
              />
              <input
                required
                value={newTplName}
                onChange={e => setNewTplName(e.target.value)}
                placeholder="Template name"
                className="app-input text-xs"
              />
              <input
                required
                value={newTplTitle}
                onChange={e => setNewTplTitle(e.target.value)}
                placeholder="Contract heading"
                className="app-input text-xs"
              />
              <div className="flex gap-2">
                <input
                  type="number"
                  step="0.01"
                  value={newTplFee}
                  onChange={e => setNewTplFee(e.target.value)}
                  className="app-input w-24 text-xs"
                  title="Late payment fee % per month"
                />
                <button type="submit" disabled={savingTpl} className="btn btn-primary text-xs">
                  Add
                </button>
              </div>
            </div>
          </form>
        </div>
      ) : tab === 'policies' ? (
        <div className="space-y-4">
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500 dark:border-white/10 dark:bg-slate-800/50">
                <tr>
                  <th className="px-4 py-2.5">Policy</th>
                  <th className="px-4 py-2.5">Customer Type</th>
                  <th className="px-4 py-2.5">Arrangement</th>
                  <th className="px-4 py-2.5 text-center">Required</th>
                  <th className="px-4 py-2.5 text-center">Block Quotes</th>
                  <th className="px-4 py-2.5 text-center">Block Orders</th>
                  <th className="px-4 py-2.5 text-center">Block Invoices</th>
                  <th className="px-4 py-2.5 text-center">Block Cash</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                {policies.map(p => (
                  <tr key={p.id}>
                    <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-white">
                      {p.policyName}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">{p.customerType || 'Any'}</td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {p.supplyArrangement.replace(/_/g, ' ')}
                    </td>
                    {(
                      [
                        'requiresExecutedContract',
                        'blockQuotes',
                        'blockSalesOrders',
                        'blockCreditInvoices',
                        'blockCashSales',
                      ] as const
                    ).map(field => (
                      <td key={field} className="px-4 py-2.5 text-center">
                        <input
                          type="checkbox"
                          checked={p[field]}
                          onChange={() => handleTogglePolicyField(p, field)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form
            onSubmit={handleAddPolicy}
            className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-5 dark:border-white/10 dark:bg-slate-800/40"
          >
            <input
              required
              value={newPolicyName}
              onChange={e => setNewPolicyName(e.target.value)}
              placeholder="New policy name"
              className="app-input text-xs sm:col-span-2"
            />
            <select
              value={newPolicyType}
              onChange={e => setNewPolicyType(e.target.value)}
              className="app-input text-xs"
            >
              <option value="school">School</option>
              <option value="government">Government</option>
              <option value="nonprofit">Nonprofit</option>
              <option value="corporate">Corporate</option>
              <option value="individual">Individual</option>
              <option value="">Any Type</option>
            </select>
            <select
              value={newPolicyArr}
              onChange={e => setNewPolicyArr(e.target.value as SupplyArrangement)}
              className="app-input text-xs"
            >
              <option value="pay_forward_sig">Pay Forward (SIG)</option>
              <option value="deferred_credit">Deferred Credit</option>
              <option value="institutional_credit">Institutional Credit</option>
              <option value="cash">Cash Sale</option>
            </select>
            <button
              type="submit"
              disabled={savingPolicy}
              className="btn btn-primary text-xs"
            >
              Add Policy
            </button>
          </form>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500 dark:border-white/10 dark:bg-slate-800/50">
              <tr>
                <th className="px-4 py-2.5">Date</th>
                <th className="px-4 py-2.5">Customer</th>
                <th className="px-4 py-2.5">Action</th>
                <th className="px-4 py-2.5">Reason</th>
                <th className="px-4 py-2.5">Authorized By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/5">
              {overrides.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    <ShieldCheck className="mx-auto mb-1 h-5 w-5 text-emerald-500" />
                    No supply enforcement overrides recorded.
                  </td>
                </tr>
              ) : (
                overrides.map(o => (
                  <tr key={o.id}>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">
                      {new Date(o.createdAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-slate-800 dark:text-slate-100">
                      {o.customerName}
                    </td>
                    <td className="px-4 py-2.5 uppercase">{o.actionType}</td>
                    <td className="px-4 py-2.5 text-slate-600">{o.reason}</td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {o.authorizedByName || `User #${o.authorizedBy}`}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default CustomerContractsAdminView;
