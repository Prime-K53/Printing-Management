import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  FileDown,
  FileSignature,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  customerAgreementsApi,
  type CustomerAgreementDetail,
  type CustomerAgreementSummary,
  type SupplyArrangement,
} from '../../services/customerAgreementsApi';
import { SignaturePad } from '../contracts/SignaturePad';

interface CustomerContractsTabProps {
  customerId: number;
  customerName: string;
  customerPhone?: string | null;
  customerEmail?: string | null;
  branches?: Array<{ id: number; branchName: string }>;
}

const STATUS_STYLES: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-700 border-slate-200',
  pending_signature: 'bg-amber-50 text-amber-800 border-amber-200',
  partially_signed: 'bg-sky-50 text-sky-800 border-sky-200',
  executed: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  expired: 'bg-orange-50 text-orange-800 border-orange-200',
  terminated: 'bg-rose-50 text-rose-800 border-rose-200',
  superseded: 'bg-slate-100 text-slate-500 border-slate-200',
};

export const CustomerContractsTab: React.FC<CustomerContractsTabProps> = ({
  customerId,
  customerName,
  customerPhone,
  customerEmail,
  branches = [],
}) => {
  const [agreements, setAgreements] = useState<CustomerAgreementSummary[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<CustomerAgreementDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; msg: string } | null>(null);

  // Create form
  const [showCreate, setShowCreate] = useState(false);
  const [supplyArrangement, setSupplyArrangement] = useState<SupplyArrangement>('pay_forward_sig');
  const [branchId, setBranchId] = useState<string>('');
  const [expiryDate, setExpiryDate] = useState<string>('');
  const [latePaymentFeePct, setLatePaymentFeePct] = useState<string>('25');
  const [requireWitness, setRequireWitness] = useState(false);
  const [requireOtp, setRequireOtp] = useState(true);
  const [creating, setCreating] = useState(false);

  // Signing link state
  const [issuedLink, setIssuedLink] = useState<string | null>(null);
  const [sendChannel, setSendChannel] = useState<'link' | 'sms' | 'whatsapp'>('link');
  const [sendingLink, setSendingLink] = useState(false);

  // Countersign / witness modal state
  const [signParty, setSignParty] = useState<'supplier' | 'witness' | null>(null);
  const [signerName, setSignerName] = useState('');
  const [signerPos, setSignerPos] = useState('');
  const [signerTyped, setSignerTyped] = useState('');
  const [signerPng, setSignerPng] = useState<string | null>(null);
  const [signingBusy, setSigningBusy] = useState(false);

  // Integrity check result
  const [integrityMsg, setIntegrityMsg] = useState<string | null>(null);

  // Terminate / renew inputs
  const [terminateReason, setTerminateReason] = useState('');
  const [showTerminate, setShowTerminate] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await customerAgreementsApi.list({ customerId });
      setAgreements(res.agreements);
      if (res.agreements.length > 0 && !selectedId) {
        setSelectedId(res.agreements[0].id);
      }
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Failed to load contracts' });
    } finally {
      setLoading(false);
    }
  }, [customerId, selectedId]);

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
    setSelectedId(null);
    setDetail(null);
    setIssuedLink(null);
    loadList();
  }, [customerId]);

  useEffect(() => {
    if (selectedId) {
      loadDetail(selectedId);
    }
  }, [selectedId, loadDetail]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setFeedback(null);
    try {
      const res = await customerAgreementsApi.create({
        customerId,
        branchId: branchId ? Number(branchId) : null,
        supplyArrangement,
        expiryDate: expiryDate || null,
        latePaymentFeePct: Number(latePaymentFeePct || 25),
        requireWitness,
        requireOtpVerification: requireOtp,
      });
      setShowCreate(false);
      setFeedback({ kind: 'ok', msg: `Created draft agreement ${res.agreement.contractReference}.` });
      await loadList();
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
        recipientPhone: customerPhone || undefined,
        recipientEmail: customerEmail || undefined,
        dispatchChannel: sendChannel,
      });
      setIssuedLink(res.signingUrl);
      const dispatchNote =
        sendChannel !== 'link'
          ? res.dispatchResult.ok
            ? ` Sent via ${sendChannel.toUpperCase()}.`
            : ` Provider dispatch skipped (${res.dispatchResult.errorCode || 'not configured'}) — copy the link manually below.`
          : '';
      setFeedback({ kind: 'ok', msg: `Signing link generated.${dispatchNote}` });
      await loadDetail(detail.id);
      await loadList();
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
            ? 'Signature recorded — contract is now EXECUTED and locked!'
            : `${signParty === 'supplier' ? 'Supplier countersignature' : 'Witness signature'} recorded.`,
      });
      await loadList();
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Failed to record signature.' });
    } finally {
      setSigningBusy(false);
    }
  };

  const handleAdminVerify = async () => {
    if (!detail) return;
    try {
      const res = await customerAgreementsApi.adminVerify(detail.id, 'Verified by authorized ERP staff');
      setDetail(res.agreement);
      setFeedback({ kind: 'ok', msg: 'Admin verification recorded.' });
      await loadList();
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

  const handleTerminate = async () => {
    if (!detail || !terminateReason.trim()) return;
    try {
      const res = await customerAgreementsApi.terminate(detail.id, terminateReason.trim());
      setDetail(res.agreement);
      setShowTerminate(false);
      setTerminateReason('');
      setFeedback({ kind: 'ok', msg: 'Contract terminated.' });
      await loadList();
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Failed to terminate contract.' });
    }
  };

  const handleRenew = async () => {
    if (!detail) return;
    try {
      const res = await customerAgreementsApi.amendOrRenew(detail.id, {
        mode: 'renew',
        reason: 'Contract renewed from Customer Center',
      });
      setFeedback({
        kind: 'ok',
        msg: `Created renewal draft ${res.agreement.contractReference}. Previous version marked superseded.`,
      });
      await loadList();
      setSelectedId(res.agreement.id);
      setDetail(res.agreement);
    } catch (err: any) {
      setFeedback({ kind: 'err', msg: err?.message || 'Failed to renew contract.' });
    }
  };

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Customer Contracts & Digital Signing
          </h3>
          <p className="text-xs text-slate-500">
            Manage Payment Agreements, signing links, countersignatures, and executed PDFs for{' '}
            <strong className="text-slate-700 dark:text-slate-200">{customerName}</strong>.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadList}
            className="btn btn-secondary text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowCreate(v => !v)}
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

      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-white/10 dark:bg-slate-800/40"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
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
                Branch (optional)
              </label>
              <select
                value={branchId}
                onChange={e => setBranchId(e.target.value)}
                className="app-input mt-1 text-xs"
              >
                <option value="">All / Head Office</option>
                {branches.map(b => (
                  <option key={b.id} value={b.id}>
                    {b.branchName}
                  </option>
                ))}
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
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Late Fee % / mo (Sec 4.4)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                max="100"
                value={latePaymentFeePct}
                onChange={e => setLatePaymentFeePct(e.target.value)}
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
            <span className="text-[11px] text-amber-700">
              Sec 4.4 (25%/mo source wording) is flagged for legal review.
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

      {loading ? (
        <div className="flex items-center gap-2 py-8 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading customer contracts...
        </div>
      ) : agreements.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-xs text-slate-500 dark:border-white/15">
          No contracts on file yet for this customer. Click <strong>New Agreement</strong> to generate a
          Payment Agreement Contract from the official template.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* List */}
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
                <p className="mt-1 truncate text-xs text-slate-600 dark:text-slate-300">{a.title}</p>
                <p className="mt-1 text-[11px] text-slate-500">
                  {a.versionLabel}
                  {a.branchName ? ` • ${a.branchName}` : ''}
                </p>
              </button>
            ))}
          </div>

          {/* Detail */}
          <div className="lg:col-span-8">
            {detailLoading || !detail ? (
              <div className="flex items-center gap-2 rounded-xl border border-slate-200 p-6 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading agreement details...
              </div>
            ) : (
              <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-slate-900">
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3 dark:border-white/10">
                  <div>
                    <div className="flex items-center gap-2">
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
                      {detail.title} ({detail.versionLabel}) &bull; Late fee: {detail.latePaymentFeePct}%/mo
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <a
                      href={customerAgreementsApi.getPdfUrl(detail.id)}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-secondary text-xs"
                    >
                      <FileDown className="h-3.5 w-3.5" />
                      {detail.status === 'executed' ? 'Executed PDF' : 'Draft PDF'}
                    </a>
                    <button
                      type="button"
                      onClick={handleVerifyIntegrity}
                      className="btn btn-secondary text-xs"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Verify Hash
                    </button>
                    {detail.status !== 'superseded' && (
                      <button type="button" onClick={handleRenew} className="btn btn-secondary text-xs">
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
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-700">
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
                          onChange={e => setSendChannel(e.target.value as 'link' | 'sms' | 'whatsapp')}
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
                            setFeedback({ kind: 'ok', msg: 'Signing link copied to clipboard.' });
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
                              className="flex items-center justify-between text-[11px] text-slate-600"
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
                      Signatures & Verification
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
                        !['executed', 'terminated', 'superseded', 'expired'].includes(detail.status) && (
                          <button
                            type="button"
                            onClick={() => setSignParty('supplier')}
                            className="btn btn-primary py-1 text-[11px]"
                          >
                            Supplier Countersign
                          </button>
                        )}
                      {!detail.witnessSignedAt &&
                        !['executed', 'terminated', 'superseded', 'expired'].includes(detail.status) && (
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
                            <span className="font-bold uppercase text-[#0f4c81]">{sig.partyType}</span>
                            <span className="text-[10px] text-emerald-700">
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

                {/* Public QR Verify Link */}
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
  );
};
