import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  FileDown,
  FileSignature,
  FileText,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Scale,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  customerAgreementsApi,
  type ContractOverrideItem,
  type ContractPolicyItem,
  type ContractTemplateItem,
  type CustomerAgreementDetail,
  type CustomerAgreementSummary,
  type SupplyArrangement,
} from '../../services/customerAgreementsApi';
import { commercialApi, type ApiCustomer } from '../../services/commercialApi';
import { SignaturePad } from '../contracts/SignaturePad';
import { ContractApprovalsPanel } from '../contracts/ContractApprovalsPanel';

type AdminTab = 'agreements' | 'approvals' | 'templates' | 'policies' | 'overrides';

const STATUS_STYLES: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-white/10',
  pending_signature: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/10 dark:text-amber-300',
  partially_signed: 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-500/10 dark:text-sky-300',
  executed: 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300',
  expired: 'bg-orange-50 text-orange-800 border-orange-200 dark:bg-orange-500/10 dark:text-orange-300',
  terminated: 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-500/10 dark:text-rose-300',
  superseded: 'bg-slate-100 text-slate-500 border-slate-200 dark:bg-slate-800 dark:text-slate-400',
};

export const CustomerContractsAdminView: React.FC = () => {
  const [tab, setTab] = useState<AdminTab>('agreements');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; msg: string } | null>(null);

  const [agreements, setAgreements] = useState<CustomerAgreementSummary[]>([]);
  const [customers, setCustomers] = useState<ApiCustomer[]>([]);
  const [templates, setTemplates] = useState<ContractTemplateItem[]>([]);
  const [policies, setPolicies] = useState<ContractPolicyItem[]>([]);
  const [overrides, setOverrides] = useState<ContractOverrideItem[]>([]);

  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');

  // Selected agreement detail & digital signing state (moved from Customer Center)
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<CustomerAgreementDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [issuedLink, setIssuedLink] = useState<string | null>(null);
  const [sendChannel, setSendChannel] = useState<'link' | 'sms' | 'whatsapp'>('link');
  const [sendingLink, setSendingLink] = useState(false);
  const [signParty, setSignParty] = useState<'supplier' | 'witness' | null>(null);
  const [signerName, setSignerName] = useState('');
  const [signerPos, setSignerPos] = useState('');
  const [signerTyped, setSignerTyped] = useState('');
  const [signerPng, setSignerPng] = useState<string | null>(null);
  const [signingBusy, setSigningBusy] = useState(false);
  const [integrityMsg, setIntegrityMsg] = useState<string | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [showTerminate, setShowTerminate] = useState(false);
  const [terminateReason, setTerminateReason] = useState('');

  // New Agreement form state (moved from Customer Center)
  const [showCreate, setShowCreate] = useState(false);
  const [newAgrCustomerId, setNewAgrCustomerId] = useState<string>('');
  const [newAgrTemplateVersionId, setNewAgrTemplateVersionId] = useState<string>('');
  const [supplyArrangement, setSupplyArrangement] = useState<SupplyArrangement>('pay_forward_sig');
  const [expiryDate, setExpiryDate] = useState<string>('');
  const [requireWitness, setRequireWitness] = useState(false);
  const [requireOtp, setRequireOtp] = useState(true);
  const [creating, setCreating] = useState(false);

  // Legal review sign-off modal state for Templates tab
  const [legalTarget, setLegalTarget] = useState<{
    templateId: number;
    versionId: number;
    versionLabel: string;
  } | null>(null);
  const [lawyerName, setLawyerName] = useState('');
  const [lawyerRef, setLawyerRef] = useState('');
  const [lawyerNote, setLawyerNote] = useState('');
  const [publishOnApprove, setPublishOnApprove] = useState(true);
  const [defaultOnApprove, setDefaultOnApprove] = useState(false);
  const [approvingLegal, setApprovingLegal] = useState(false);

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
      if (agrRes.agreements.length > 0 && !selectedId) {
        setSelectedId(agrRes.agreements[0].id);
      }
      customerAgreementsApi
        .listOverrides()
        .then(r => setOverrides(r.overrides))
        .catch(() => setOverrides([]));
      commercialApi
        .listCustomers()
        .then(list => setCustomers(list || []))
        .catch(() => setCustomers([]));
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Failed to load contract management data' });
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search, selectedId]);

  const loadDetail = useCallback(async (id: number) => {
    setDetailLoading(true);
    setIntegrityMsg(null);
    try {
      const res = await customerAgreementsApi.get(id);
      setDetail(res.agreement);
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Failed to load contract details' });
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (selectedId && tab === 'agreements') {
      void loadDetail(selectedId);
    }
  }, [selectedId, tab, loadDetail]);

  const allVersions = templates.flatMap(tpl =>
    tpl.versions.map(v => ({ templateId: tpl.id, templateName: tpl.name, ...v }))
  );

  const handleCreateAgreement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAgrCustomerId) return;
    setCreating(true);
    setFeedback(null);
    try {
      const chosenVer = newAgrTemplateVersionId
        ? allVersions.find(v => v.id === Number(newAgrTemplateVersionId))
        : undefined;
      const res = await customerAgreementsApi.create({
        customerId: Number(newAgrCustomerId),
        templateId: chosenVer?.templateId ?? null,
        templateVersionId: chosenVer?.id ?? null,
        supplyArrangement,
        expiryDate: expiryDate || null,
        requireWitness,
        requireOtpVerification: requireOtp,
      });
      setShowCreate(false);
      setNewAgrCustomerId('');
      setNewAgrTemplateVersionId('');
      setExpiryDate('');
      setTab('agreements');
      setFeedback({ kind: 'ok', msg: `Created draft agreement ${res.agreement.contractReference}.` });
      await loadAll();
      setSelectedId(res.agreement.id);
      setDetail(res.agreement);
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Could not create agreement.' });
    } finally {
      setCreating(false);
    }
  };

  const handleSendLink = async () => {
    if (!detail) return;
    setSendingLink(true);
    setFeedback(null);
    try {
      const res = await customerAgreementsApi.sendLink(detail.id, {
        recipientPhone: detail.customerPhone || undefined,
        recipientEmail: detail.customerEmail || undefined,
        dispatchChannel: sendChannel,
      });
      setIssuedLink(res.signingUrl);
      const dispatchNote =
        sendChannel !== 'link'
          ? res.dispatchResult.ok
            ? ` Sent via ${sendChannel.toUpperCase()}.`
            : ` Provider dispatch skipped (${res.dispatchResult.errorCode || 'not configured'}) — copy the link below.`
          : '';
      setFeedback({ kind: 'ok', msg: `Signing link generated.${dispatchNote}` });
      await loadDetail(detail.id);
      await loadAll();
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Failed to generate signing link.' });
    } finally {
      setSendingLink(false);
    }
  };

  const handleRevokeLink = async (linkId: number) => {
    if (!detail) return;
    try {
      await customerAgreementsApi.revokeLink(detail.id, linkId);
      setIssuedLink(null);
      setFeedback({ kind: 'ok', msg: 'Signing link revoked.' });
      await loadDetail(detail.id);
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Could not revoke link.' });
    }
  };

  const handleInternalSign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !signParty || !signerPng) return;
    setSigningBusy(true);
    setFeedback(null);
    try {
      const payload = {
        fullLegalName: signerName.trim(),
        positionTitle: signerPos.trim(),
        typedSignatureName: signerTyped.trim(),
        signatureDataUrl: signerPng,
      };
      const res =
        signParty === 'supplier'
          ? await customerAgreementsApi.countersign(detail.id, payload)
          : await customerAgreementsApi.witnessSign(detail.id, payload);
      setDetail(res.agreement);
      setSignParty(null);
      setSignerName('');
      setSignerPos('');
      setSignerTyped('');
      setSignerPng(null);
      setFeedback({
        kind: 'ok',
        msg:
          res.agreement.status === 'executed'
            ? 'Signature recorded — contract is now EXECUTED and locked.'
            : `${signParty === 'supplier' ? 'Supplier countersignature' : 'Witness signature'} recorded.`,
      });
      await loadAll();
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Failed to record signature.' });
    } finally {
      setSigningBusy(false);
    }
  };

  const handleAdminVerify = async () => {
    if (!detail) return;
    try {
      const res = await customerAgreementsApi.adminVerify(
        detail.id,
        'Verified by authorized ERP staff'
      );
      setDetail(res.agreement);
      setFeedback({ kind: 'ok', msg: 'Admin verification recorded.' });
      await loadAll();
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Failed to verify contract.' });
    }
  };

  const handleVerifyIntegrity = async () => {
    if (!detail) return;
    try {
      const res = await customerAgreementsApi.verifyIntegrity(detail.id);
      setIntegrityMsg(
        `Integrity: ${res.integrityStatus.replace(/_/g, ' ').toUpperCase()} — Content intact: ${
          res.contentIntact ? 'Yes' : 'NO'
        }${res.pdfIntact !== null ? ` • Executed PDF intact: ${res.pdfIntact ? 'Yes' : 'NO'}` : ''}`
      );
    } catch (err: any) {
      setIntegrityMsg(err?.message || 'Integrity check failed.');
    }
  };

  const handleDownloadPdf = async () => {
    if (!detail || downloadingPdf) return;
    setDownloadingPdf(true);
    try {
      const suffix = detail.status === 'executed' ? 'EXECUTED' : 'DRAFT';
      const filename = `${detail.contractReference}-${suffix}.pdf`;
      await customerAgreementsApi.downloadPdf(detail.id, filename);
      setFeedback({ kind: 'ok', msg: `Downloaded ${filename}.` });
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Failed to download contract PDF.' });
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleTerminate = async () => {
    if (!detail || !terminateReason.trim()) return;
    try {
      const res = await customerAgreementsApi.terminate(detail.id, terminateReason.trim());
      setDetail(res.agreement);
      setShowTerminate(false);
      setTerminateReason('');
      setFeedback({ kind: 'ok', msg: 'Contract terminated.' });
      await loadAll();
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Failed to terminate contract.' });
    }
  };

  const handleRenew = async () => {
    if (!detail) return;
    try {
      const res = await customerAgreementsApi.amendOrRenew(detail.id, {
        mode: 'renew',
        reason: 'Contract renewed from Customer Contracts',
      });
      setFeedback({
        kind: 'ok',
        msg: `Created renewal draft ${res.agreement.contractReference}. Previous version marked superseded.`,
      });
      await loadAll();
      setSelectedId(res.agreement.id);
      setDetail(res.agreement);
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Failed to renew contract.' });
    }
  };

  const handleApproveLegal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!legalTarget) return;
    setApprovingLegal(true);
    try {
      await customerAgreementsApi.approveTemplateVersionLegal(
        legalTarget.templateId,
        legalTarget.versionId,
        {
          lawyerFullName: lawyerName.trim(),
          approvalReference: lawyerRef.trim(),
          publishImmediately: publishOnApprove,
          setAsDefault: defaultOnApprove,
          note: lawyerNote.trim() || undefined,
        }
      );
      setFeedback({
        kind: 'ok',
        msg: `Malawi lawyer review recorded for ${legalTarget.versionLabel}.`,
      });
      setLegalTarget(null);
      setLawyerName('');
      setLawyerRef('');
      setLawyerNote('');
      await loadAll();
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Could not record legal approval.' });
    } finally {
      setApprovingLegal(false);
    }
  };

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
            Customer Contracts &amp; Digital Signing
          </h1>
          <p className="mt-0.5 text-xs text-slate-500">
            Create payment agreements, manage digital signing, track SIG receipt &amp; 14-day
            windows, review 10% p.a. simple interest, and approve recovery actions.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={loadAll} className="btn btn-secondary text-xs">
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('agreements');
              setShowCreate(v => !v);
            }}
            className="btn btn-primary text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            New Agreement
          </button>
        </div>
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

      {/* New Agreement Form (moved from Customer Center) */}
      {showCreate && (
        <form
          onSubmit={handleCreateAgreement}
          className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-white/10 dark:bg-slate-800/40"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-slate-900 dark:text-white">
              Create New Payment Agreement
            </h3>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="text-xs text-slate-500 hover:underline"
            >
              Close
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Customer / School *
              </label>
              <select
                required
                value={newAgrCustomerId}
                onChange={e => setNewAgrCustomerId(e.target.value)}
                className="app-input mt-1 text-xs"
              >
                <option value="">Select customer...</option>
                {customers.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.companyName || c.name} ({c.customerCode})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Template Version
              </label>
              <select
                value={newAgrTemplateVersionId}
                onChange={e => setNewAgrTemplateVersionId(e.target.value)}
                className="app-input mt-1 text-xs"
              >
                <option value="">Default published version</option>
                {allVersions.map(v => (
                  <option key={v.id} value={v.id}>
                    {v.templateName} — {v.versionLabel}
                    {v.legalApprovalStatus === 'pending_lawyer_review'
                      ? ' (DRAFT — Pending Lawyer Review)'
                      : v.isDefaultTemplate
                      ? ' (Default)'
                      : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Supply Arrangement
              </label>
              <select
                value={supplyArrangement}
                onChange={e => setSupplyArrangement(e.target.value as SupplyArrangement)}
                className="app-input mt-1 text-xs"
              >
                <option value="pay_forward_sig">Pay Forward Scheme (SIG)</option>
                <option value="deferred_credit">Deferred Credit</option>
                <option value="institutional_credit">Institutional Credit</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Expiry Date (optional)
              </label>
              <input
                type="date"
                value={expiryDate}
                onChange={e => setExpiryDate(e.target.value)}
                className="app-input mt-1 text-xs"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-300">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={requireOtp}
                onChange={e => setRequireOtp(e.target.checked)}
              />
              Require phone OTP
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={requireWitness}
                onChange={e => setRequireWitness(e.target.checked)}
              />
              Require witness signature
            </label>
            <span className="text-[11px] text-slate-600 dark:text-slate-300">
              v2.0 uses configurable simple interest (default 20% p.a., authorised — no legal review required). SIG &amp; Recovery monitoring is in Finance &amp; Accounting.
            </span>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="btn btn-secondary text-xs"
            >
              Cancel
            </button>
            <button type="submit" disabled={creating} className="btn btn-primary text-xs">
              {creating ? 'Creating...' : 'Create Draft Contract'}
            </button>
          </div>
        </form>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 dark:border-white/10">
        {(
          [
            ['agreements', `Agreements & Signing (${agreements.length})`],
            ['approvals', 'Approvals'],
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

      {loading && tab !== 'approvals' ? (
        <div className="flex items-center gap-2 py-10 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading contract register...
        </div>
      ) : tab === 'approvals' ? (
        <ContractApprovalsPanel onFeedback={setFeedback} onRefreshAll={loadAll} />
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

          {agreements.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-xs text-slate-500 dark:border-white/15">
              No customer agreements found. Click <strong>New Agreement</strong> above to create a
              Payment Agreement Contract.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Agreement List */}
              <div className="space-y-2 lg:col-span-4">
                {agreements.map(a => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(a.id);
                      setIssuedLink(null);
                      setSignParty(null);
                    }}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      selectedId === a.id
                        ? 'border-[#0f4c81] bg-sky-50/70 dark:border-sky-500 dark:bg-sky-500/10'
                        : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-white/10 dark:bg-slate-900'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                        {a.contractReference}
                      </span>
                      <span
                        className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                          STATUS_STYLES[a.status] || STATUS_STYLES.draft
                        }`}
                      >
                        {a.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-xs font-semibold text-slate-700 dark:text-slate-200">
                      {a.customerName}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {a.versionLabel} &bull; {a.supplyArrangement.replace(/_/g, ' ')}
                      {a.branchName ? ` • ${a.branchName}` : ''}
                    </p>
                  </button>
                ))}
              </div>

              {/* Detail & Digital Signing Inspector */}
              <div className="lg:col-span-8">
                {detailLoading || !detail ? (
                  <div className="flex items-center gap-2 rounded-xl border border-slate-200 p-6 text-xs text-slate-500 dark:border-white/10">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading agreement details...
                  </div>
                ) : (
                  <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-slate-900">
                    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3 dark:border-white/10">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                            {detail.contractReference}
                          </span>
                          <span
                            className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase ${
                              STATUS_STYLES[detail.status] || STATUS_STYLES.draft
                            }`}
                          >
                            {detail.status.replace(/_/g, ' ')}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-slate-500">
                          <strong>{detail.customerName}</strong> &bull; {detail.title} (
                          {detail.versionLabel})
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleDownloadPdf()}
                          disabled={downloadingPdf}
                          className="btn btn-secondary text-xs"
                        >
                          {downloadingPdf ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <FileDown className="h-3.5 w-3.5" />
                          )}
                          {downloadingPdf
                            ? 'Downloading...'
                            : detail.status === 'executed'
                              ? 'Executed PDF'
                              : 'Draft PDF'}
                        </button>
                        <button
                          type="button"
                          onClick={handleVerifyIntegrity}
                          className="btn btn-secondary text-xs"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          Verify Hash
                        </button>
                        {detail.status !== 'superseded' && (
                          <button
                            type="button"
                            onClick={handleRenew}
                            className="btn btn-secondary text-xs"
                          >
                            Renew
                          </button>
                        )}
                        {detail.status !== 'terminated' && detail.status !== 'superseded' && (
                          <button
                            type="button"
                            onClick={() => setShowTerminate(v => !v)}
                            className="btn btn-secondary text-xs text-rose-600"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            Terminate
                          </button>
                        )}
                      </div>
                    </div>

                    {integrityMsg && (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-700 dark:border-white/10 dark:bg-slate-800/40 dark:text-slate-200">
                        {integrityMsg}
                      </div>
                    )}

                    {showTerminate && (
                      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3">
                        <input
                          type="text"
                          value={terminateReason}
                          onChange={e => setTerminateReason(e.target.value)}
                          placeholder="Mandatory reason for termination..."
                          className="app-input flex-1 text-xs"
                        />
                        <button
                          type="button"
                          onClick={handleTerminate}
                          disabled={!terminateReason.trim()}
                          className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                        >
                          Confirm Terminate
                        </button>
                      </div>
                    )}

                    {/* Send Signing Link */}
                    {!['executed', 'terminated', 'superseded', 'expired'].includes(detail.status) && (
                      <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-slate-800/40">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
                            <Link2 className="h-3.5 w-3.5" />
                            Customer Signing Link
                          </span>
                          <div className="flex items-center gap-2">
                            <select
                              value={sendChannel}
                              onChange={e =>
                                setSendChannel(e.target.value as 'link' | 'sms' | 'whatsapp')
                              }
                              className="app-input py-1 text-xs"
                            >
                              <option value="link">Generate Link Only</option>
                              <option value="sms">Send via SMS</option>
                              <option value="whatsapp">Send via WhatsApp</option>
                            </select>
                            <button
                              type="button"
                              onClick={handleSendLink}
                              disabled={sendingLink}
                              className="btn btn-primary py-1 text-xs"
                            >
                              {sendingLink ? 'Issuing...' : 'Issue Link'}
                            </button>
                          </div>
                        </div>
                        {issuedLink && (
                          <div className="flex items-center gap-2 rounded-lg border border-sky-200 bg-white px-3 py-2">
                            <input
                              type="text"
                              readOnly
                              value={issuedLink}
                              className="flex-1 bg-transparent font-mono text-[11px] text-slate-700 outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(issuedLink);
                                setFeedback({
                                  kind: 'ok',
                                  msg: 'Signing link copied to clipboard.',
                                });
                              }}
                              className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-200"
                            >
                              <Copy className="h-3 w-3" />
                              Copy
                            </button>
                          </div>
                        )}
                        {detail.signingLinks.some(l => !l.revokedAt && !l.consumedAt) && (
                          <div className="space-y-1">
                            {detail.signingLinks
                              .filter(l => !l.revokedAt && !l.consumedAt)
                              .map(l => (
                                <div
                                  key={l.id}
                                  className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300"
                                >
                                  <span>
                                    Active link ({l.dispatchChannel}) • Expires{' '}
                                    {new Date(l.expiresAt).toLocaleDateString()}
                                    {l.openedAt ? ' • Opened' : ''}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleRevokeLink(l.id)}
                                    className="font-semibold text-rose-600 hover:underline"
                                  >
                                    Revoke
                                  </button>
                                </div>
                              ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Party Signatures */}
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
                          <FileSignature className="h-3.5 w-3.5" />
                          Signatures &amp; Verification
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {!detail.adminVerifiedAt &&
                            !['terminated', 'superseded', 'expired'].includes(detail.status) && (
                              <button
                                type="button"
                                onClick={handleAdminVerify}
                                className="btn btn-secondary py-1 text-[11px]"
                              >
                                Admin Verify
                              </button>
                            )}
                          {!detail.supplierSignedAt &&
                            !['executed', 'terminated', 'superseded', 'expired'].includes(
                              detail.status
                            ) && (
                              <button
                                type="button"
                                onClick={() => setSignParty('supplier')}
                                className="btn btn-primary py-1 text-[11px]"
                              >
                                Supplier Countersign
                              </button>
                            )}
                          {!detail.witnessSignedAt &&
                            !['executed', 'terminated', 'superseded', 'expired'].includes(
                              detail.status
                            ) && (
                              <button
                                type="button"
                                onClick={() => setSignParty('witness')}
                                className="btn btn-secondary py-1 text-[11px]"
                              >
                                Record Witness
                              </button>
                            )}
                        </div>
                      </div>

                      {detail.signatories.length === 0 ? (
                        <p className="text-xs text-slate-500">No signatures recorded yet.</p>
                      ) : (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {detail.signatories.map(sig => (
                            <div
                              key={sig.partyType}
                              className="rounded-lg border border-slate-200 p-2.5 text-xs dark:border-white/10"
                            >
                              <div className="flex items-center justify-between">
                                <span className="font-bold uppercase text-[#0f4c81] dark:text-sky-300">
                                  {sig.partyType}
                                </span>
                                <span className="text-[10px] text-emerald-700 dark:text-emerald-300">
                                  {sig.otpVerifiedAt ? 'OTP Verified' : 'Signed'}
                                </span>
                              </div>
                              <p className="mt-1 font-semibold text-slate-900 dark:text-white">
                                {sig.fullLegalName}
                              </p>
                              <p className="text-[11px] text-slate-500">
                                {sig.positionTitle}
                                {sig.signatoryRole ? ` (${sig.signatoryRole})` : ''}
                              </p>
                              <p className="mt-1 text-[10px] text-slate-500">
                                {sig.signedAtLocal} &bull; GPS: {sig.gpsPermissionStatus}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}

                      {signParty && (
                        <form
                          onSubmit={handleInternalSign}
                          className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/60 p-4"
                        >
                          <div className="flex items-center justify-between">
                            <h4 className="text-xs font-bold text-[#0f4c81]">
                              {signParty === 'supplier'
                                ? 'Supplier Countersignature (Prime Printing)'
                                : 'Witness Signature'}
                            </h4>
                            <button
                              type="button"
                              onClick={() => setSignParty(null)}
                              className="text-xs text-slate-500 hover:underline"
                            >
                              Cancel
                            </button>
                          </div>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            <input
                              required
                              value={signerName}
                              onChange={e => setSignerName(e.target.value)}
                              placeholder="Full legal name"
                              className="app-input text-xs"
                            />
                            <input
                              required
                              value={signerPos}
                              onChange={e => setSignerPos(e.target.value)}
                              placeholder="Position / Title"
                              className="app-input text-xs"
                            />
                            <input
                              required
                              value={signerTyped}
                              onChange={e => setSignerTyped(e.target.value)}
                              placeholder="Typed signature name"
                              className="app-input text-xs"
                            />
                          </div>
                          <SignaturePad height={120} onChange={setSignerPng} />
                          <button
                            type="submit"
                            disabled={signingBusy || !signerPng}
                            className="btn btn-primary text-xs"
                          >
                            {signingBusy ? 'Saving...' : 'Submit Signature'}
                          </button>
                        </form>
                      )}
                    </div>

                    {detail.publicVerifyUrl && (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-900">
                        Public verification link:{' '}
                        <a
                          href={detail.publicVerifyUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="font-semibold underline"
                        >
                          {detail.publicVerifyRef}
                        </a>
                      </div>
                    )}

                    {/* Audit Trail */}
                    <div className="space-y-1.5 border-t border-slate-100 pt-3 dark:border-white/10">
                      <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                        Append-Only Audit Trail ({detail.auditEvents.length})
                      </h4>
                      <div className="max-h-40 space-y-1 overflow-y-auto pr-1 text-[11px]">
                        {detail.auditEvents.map(ev => (
                          <div
                            key={ev.id}
                            className="flex items-center justify-between gap-2 rounded bg-slate-50 px-2.5 py-1.5 dark:bg-slate-800/40"
                          >
                            <span className="font-medium text-slate-700 dark:text-slate-200">
                              {ev.eventType.replace(/_/g, ' ')} ({ev.actorType})
                            </span>
                            <span className="font-mono text-[10px] text-slate-500">
                              {new Date(ev.createdAt).toLocaleString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      ) : tab === 'templates' ? (
        <div className="space-y-4">
          {legalTarget && (
            <form
              onSubmit={handleApproveLegal}
              className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-500/40 dark:bg-amber-900/20"
            >
              <div className="flex items-center justify-between">
                <h4 className="flex items-center gap-1.5 text-xs font-bold text-amber-900 dark:text-amber-200">
                  <Scale className="h-4 w-4" />
                  Record Malawi-Licensed Lawyer Approval — {legalTarget.versionLabel}
                </h4>
                <button
                  type="button"
                  onClick={() => setLegalTarget(null)}
                  className="text-xs text-slate-600 hover:underline"
                >
                  Cancel
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <input
                  required
                  value={lawyerName}
                  onChange={e => setLawyerName(e.target.value)}
                  placeholder="Malawi-licensed lawyer full name *"
                  className="app-input text-xs"
                />
                <input
                  required
                  value={lawyerRef}
                  onChange={e => setLawyerRef(e.target.value)}
                  placeholder="Written opinion / approval reference *"
                  className="app-input text-xs"
                />
                <input
                  value={lawyerNote}
                  onChange={e => setLawyerNote(e.target.value)}
                  placeholder="Optional legal review note"
                  className="app-input text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs text-amber-900 dark:text-amber-200">
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={publishOnApprove}
                    onChange={e => setPublishOnApprove(e.target.checked)}
                  />
                  Publish version immediately
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={defaultOnApprove}
                    onChange={e => setDefaultOnApprove(e.target.checked)}
                  />
                  Set as default template for new contracts
                </label>
              </div>
              <div className="flex justify-end">
                <button type="submit" disabled={approvingLegal} className="btn btn-primary text-xs">
                  {approvingLegal ? 'Recording...' : 'Confirm Lawyer Approval'}
                </button>
              </div>
            </form>
          )}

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
                        {v.isDefaultTemplate && (
                          <span className="ml-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                            DEFAULT
                          </span>
                        )}
                        &mdash; {v.title}
                        <span className="ml-2 text-slate-500">
                          (Delivery {v.deliveryWorkingDays}d • Due {v.paymentDueDays}d •{' '}
                          {v.interestMethod === 'simple_annual_365'
                            ? `${v.interestRateAnnualPct ?? 10}% p.a. simple interest`
                            : `Legacy ${v.latePaymentFeePct}%/mo`}
                          )
                        </span>
                        {v.legalApprovedByName && (
                          <div className="mt-0.5 text-[11px] text-emerald-700">
                            Approved by {v.legalApprovedByName} (Ref: {v.legalApprovalRef})
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {v.legalApprovalStatus === 'pending_lawyer_review' ? (
                          <>
                            <span className="inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-800">
                              <Scale className="h-3 w-3" />
                              PENDING LAWYER REVIEW — DRAFT ONLY
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setLegalTarget({
                                  templateId: tpl.id,
                                  versionId: v.id,
                                  versionLabel: v.versionLabel,
                                })
                              }
                              className="btn btn-primary py-0.5 text-[10px]"
                            >
                              Record Approval
                            </button>
                          </>
                        ) : v.latePaymentLegalReviewFlag ? (
                          <span className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                            <AlertTriangle className="h-3 w-3" />
                            Historical Sec 4.4 (Preserved)
                          </span>
                        ) : null}
                      </div>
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
            <button type="submit" disabled={savingPolicy} className="btn btn-primary text-xs">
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
