import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  Calculator,
  CalendarClock,
  CheckCircle2,
  FileText,
  Loader2,
  Percent,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { MetricTile } from '../common/ui';
import {
  customerAgreementsApi,
  type AutomationRunItem,
  type CustomerAgreementSummary,
  type GatheredZoneSchoolItem,
  type RecoveryEventItem,
  type SigAuthorisationItem,
} from '../../services/customerAgreementsApi';
import {
  schoolLocationsApi,
  type SchoolZoneItem,
} from '../../services/schoolLocationsApi';

interface SigRecoveryPanelProps {
  agreements: CustomerAgreementSummary[];
  onFeedback: (fb: { kind: 'ok' | 'err'; msg: string }) => void;
  onRefreshAll?: () => void;
}

const SIG_STATUS_STYLES: Record<string, string> = {
  not_available: 'bg-slate-100 text-slate-600 border-slate-200',
  available_not_received: 'bg-amber-50 text-amber-800 border-amber-200',
  received: 'bg-sky-50 text-sky-800 border-sky-200',
  window_running: 'bg-sky-50 text-sky-800 border-sky-200',
  window_expired: 'bg-orange-50 text-orange-800 border-orange-200',
  overdue: 'bg-rose-50 text-rose-800 border-rose-200',
  partially_settled: 'bg-amber-50 text-amber-800 border-amber-200',
  fully_settled: 'bg-emerald-50 text-emerald-800 border-emerald-200',
};

function fmtMwk(val: string | number | null | undefined): string {
  const num = Number(val ?? 0);
  if (!Number.isFinite(num)) return 'K0.00';
  return `K${num.toLocaleString('en-MW', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const SigRecoveryPanel: React.FC<SigRecoveryPanelProps> = ({
  agreements: _agreements,
  onFeedback,
  onRefreshAll,
}) => {
  const [items, setItems] = useState<SigAuthorisationItem[]>([]);
  const [events, setEvents] = useState<RecoveryEventItem[]>([]);
  const [runs, setRuns] = useState<AutomationRunItem[]>([]);
  const [zones, setZones] = useState<SchoolZoneItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningTick, setRunningTick] = useState(false);

  // Record SIG form (zone-scoped: each zone can receive authorisation on different days)
  const [showRecord, setShowRecord] = useState(false);
  const [selectedZoneId, setSelectedZoneId] = useState<string>('');
  const [zoneSchools, setZoneSchools] = useState<GatheredZoneSchoolItem[]>([]);
  const [loadingZoneSchools, setLoadingZoneSchools] = useState(false);
  const [sigReference, setSigReference] = useState('');
  const [issueDate, setIssueDate] = useState('');
  const [actualReceiptDate, setActualReceiptDate] = useState('');
  const [availableNotReceived, setAvailableNotReceived] = useState(false);
  const [savingSig, setSavingSig] = useState(false);

  // Interactive calculator (calls backend BigInt engine — never client float math)
  const [calcPrincipal, setCalcPrincipal] = useState('1000000');
  const [calcRate, setCalcRate] = useState('10');
  const [calcReceiptDate, setCalcReceiptDate] = useState('2026-01-01');
  const [calcAsOfDate, setCalcAsOfDate] = useState('2026-04-15');
  const [calcResult, setCalcResult] = useState<any>(null);
  const [calcBusy, setCalcBusy] = useState(false);

  // Action drawer for selected SIG
  const [actionModal, setActionModal] = useState<{
    sigId: number;
    kind:
      | 'correct_date'
      | 'post_interest'
      | 'waive_interest'
      | 'extend'
      | 'suspend'
      | 'reinstate';
    label: string;
    currentAmount?: string;
    currentDate?: string;
  } | null>(null);
  const [actionDate, setActionDate] = useState('');
  const [actionAmount, setActionAmount] = useState('');
  const [actionReason, setActionReason] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [sigRes, evRes, zList] = await Promise.all([
        customerAgreementsApi.listSig(),
        customerAgreementsApi.listRecoveryEvents(),
        schoolLocationsApi.listZones({ includeInactive: false }).catch(() => []),
      ]);
      setItems(sigRes.items || []);
      setEvents(evRes.events || []);
      setZones(zList || []);
      customerAgreementsApi
        .listAutomationRuns()
        .then(r => setRuns(r.runs || []))
        .catch(() => setRuns([]));
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Failed to load SIG monitoring data.' });
    } finally {
      setLoading(false);
    }
  }, [onFeedback]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Preview schools in the selected zone so ineligible schools are excluded automatically
  useEffect(() => {
    const zId = Number(selectedZoneId);
    if (!zId) {
      setZoneSchools([]);
      return;
    }
    setLoadingZoneSchools(true);
    customerAgreementsApi
      .gatherSchoolsForZones([zId])
      .then(res => setZoneSchools(res.schools || []))
      .catch(() => setZoneSchools([]))
      .finally(() => setLoadingZoneSchools(false));
  }, [selectedZoneId]);

  const handleRecordSig = async (e: React.FormEvent) => {
    e.preventDefault();
    const zId = Number(selectedZoneId);
    if (!zId) return;
    if (!availableNotReceived && !actualReceiptDate) {
      onFeedback({
        kind: 'err',
        msg: 'Enter the Actual Zone Receipt Date or mark SIG as not yet received by this zone.',
      });
      return;
    }
    setSavingSig(true);
    try {
      const exclusions = zoneSchools
        .filter(s => !s.eligibleForSig)
        .map(s => ({
          customerId: s.customerId,
          reason: s.ineligibilityReason || 'No contract agreement on file',
        }));
      const draftRes = await customerAgreementsApi.createDraftSigBatch({
        zoneIds: [zId],
        sigReference: sigReference.trim() || undefined,
        ministryIssueDate: issueDate || undefined,
        actualZoneReceiptDate: availableNotReceived ? undefined : actualReceiptDate || undefined,
        exclusions,
      });
      if (!availableNotReceived && actualReceiptDate) {
        await customerAgreementsApi.confirmSigBatch(draftRes.batch.id, {
          actualZoneReceiptDate: actualReceiptDate,
          sigReference: sigReference.trim() || undefined,
          ministryIssueDate: issueDate || undefined,
        });
        onFeedback({
          kind: 'ok',
          msg: `SIG receipt confirmed for zone (${draftRes.batch.batchReference}). 14-day clock started from ${actualReceiptDate}.`,
        });
      } else {
        onFeedback({
          kind: 'ok',
          msg: `Draft SIG receipt (${draftRes.batch.batchReference}) saved for zone. 14-day clock has NOT started yet.`,
        });
      }
      setShowRecord(false);
      setSelectedZoneId('');
      setZoneSchools([]);
      setSigReference('');
      setIssueDate('');
      setActualReceiptDate('');
      setAvailableNotReceived(false);
      await loadData();
      onRefreshAll?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Could not record SIG authorisation.' });
    } finally {
      setSavingSig(false);
    }
  };

  const handleVerifySig = async (id: number) => {
    try {
      await customerAgreementsApi.verifySig(id, 'Verified from Customer Contracts workspace');
      onFeedback({ kind: 'ok', msg: 'SIG authorisation receipt verified.' });
      await loadData();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Could not verify SIG record.' });
    }
  };

  const handleRunTick = async () => {
    setRunningTick(true);
    try {
      const res = await customerAgreementsApi.runRecoveryTickNow();
      onFeedback({
        kind: 'ok',
        msg: `Recovery run complete: ${res.schedulesChecked ?? 0} SIG(s) checked, ${
          res.accrualsRecorded ?? 0
        } accrual(s) recorded, ${res.eventsPrepared ?? 0} event(s) prepared.`,
      });
      await loadData();
      onRefreshAll?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Recovery tick failed.' });
    } finally {
      setRunningTick(false);
    }
  };

  const handleDispatchDemand = async (eventId: number) => {
    try {
      const res = await customerAgreementsApi.dispatchDemand(eventId);
      onFeedback({
        kind: 'ok',
        msg:
          res.status === 'pending_approval'
            ? `Formal demand dispatch submitted for maker-checker approval (#${res.approvalRequestId}).`
            : 'Formal demand marked dispatched.',
      });
      await loadData();
      onRefreshAll?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Could not request demand dispatch.' });
    }
  };

  const handlePreviewInterest = async (e: React.FormEvent) => {
    e.preventDefault();
    setCalcBusy(true);
    try {
      const res = await customerAgreementsApi.previewInterest({
        principal: calcPrincipal,
        annualRatePct: calcRate,
        actualReceiptDate: calcReceiptDate,
        asOfDate: calcAsOfDate,
      });
      setCalcResult(res);
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Failed to compute interest preview.' });
    } finally {
      setCalcBusy(false);
    }
  };

  const handleSubmitAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionModal || !actionReason.trim()) return;
    setActionBusy(true);
    try {
      let res: any;
      switch (actionModal.kind) {
        case 'correct_date':
          res = await customerAgreementsApi.correctSigReceiptDate(actionModal.sigId, {
            newReceiptDate: actionDate,
            reason: actionReason.trim(),
          });
          break;
        case 'post_interest':
          res = await customerAgreementsApi.postInterestCharge(actionModal.sigId, {
            amount: actionAmount || undefined,
            reason: actionReason.trim(),
          });
          break;
        case 'waive_interest':
          res = await customerAgreementsApi.waiveInterest(actionModal.sigId, {
            amount: actionAmount,
            reason: actionReason.trim(),
          });
          break;
        case 'extend':
          res = await customerAgreementsApi.extendPaymentDeadline(actionModal.sigId, {
            newDeadlineDate: actionDate,
            reason: actionReason.trim(),
          });
          break;
        case 'suspend':
          res = await customerAgreementsApi.suspendCredit(actionModal.sigId, {
            reason: actionReason.trim(),
          });
          break;
        case 'reinstate':
          res = await customerAgreementsApi.reinstateCredit(actionModal.sigId, {
            reason: actionReason.trim(),
          });
          break;
      }
      onFeedback({
        kind: 'ok',
        msg:
          res?.status === 'pending_approval'
            ? `Action submitted for maker-checker approval (Request #${res.approvalRequestId}). A different authorized approver must decide.`
            : `${actionModal.label} completed.`,
      });
      setActionModal(null);
      setActionDate('');
      setActionAmount('');
      setActionReason('');
      await loadData();
      onRefreshAll?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Action request failed.' });
    } finally {
      setActionBusy(false);
    }
  };

  const overdueCount = items.filter(i => i.liveStatus === 'overdue').length;
  const totalAccrued = items.reduce((sum, i) => sum + Number(i.accruedInterest || 0), 0);
  const totalOutstanding = items.reduce((sum, i) => sum + Number(i.eligiblePrincipal || 0), 0);
  const awaitingReceipt = items.filter(
    i => i.liveStatus === 'not_available' || i.liveStatus === 'available_not_received'
  ).length;

  return (
    <div className="space-y-5">
      {/* KPI strip (matches mobile dashboard MetricTile design) */}
      <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 lg:grid-cols-4">
        <MetricTile
          loading={loading}
          label="Tracked SIG Records"
          value={items.length}
          hint={`${awaitingReceipt} awaiting receipt`}
          tone="blue"
          icon={<FileText className="h-4 w-4" />}
        />
        <MetricTile
          loading={loading}
          label="Overdue Past 14 Days"
          value={overdueCount}
          hint="Approval required before posting"
          tone={overdueCount > 0 ? 'rose' : 'neutral'}
          icon={<AlertTriangle className="h-4 w-4" />}
        />
        <MetricTile
          loading={loading}
          label="Eligible Principal"
          value={fmtMwk(totalOutstanding)}
          hint="Excludes posted interest & fees"
          tone="emerald"
          icon={<Banknote className="h-4 w-4" />}
        />
        <MetricTile
          loading={loading}
          label="Calculated Interest (10% p.a.)"
          value={fmtMwk(totalAccrued)}
          hint="Simple daily (P × 0.10 × D / 365)"
          tone={totalAccrued > 0 ? 'amber' : 'neutral'}
          icon={<Percent className="h-4 w-4" />}
        />
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-slate-500">
          Deadlines start strictly from the School&apos;s verified <strong>actual SIG receipt date</strong>{' '}
          + 14 calendar days (Africa/Blantyre). Credit suspension never runs automatically.
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={loadData} className="btn btn-secondary text-xs">
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleRunTick}
            disabled={runningTick}
            className="btn btn-secondary text-xs"
          >
            <Play className="h-3.5 w-3.5" />
            {runningTick ? 'Running...' : 'Run Monitoring Check'}
          </button>
          <button
            type="button"
            onClick={() => setShowRecord(v => !v)}
            className="btn btn-primary text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            Record SIG Receipt
          </button>
        </div>
      </div>

      {/* Record SIG Form */}
      {showRecord && (
        <form
          onSubmit={handleRecordSig}
          className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-white/10 dark:bg-slate-800/40"
        >
          <h4 className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
            <CalendarClock className="h-4 w-4 text-[#0f4c81]" />
            Record School Improvement Grant (SIG) Authorisation
          </h4>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Zone *
              </label>
              <select
                required
                value={selectedZoneId}
                onChange={e => setSelectedZoneId(e.target.value)}
                className="app-input mt-1 text-xs"
              >
                <option value="">Select zone...</option>
                {zones.map(z => (
                  <option key={z.id} value={z.id}>
                    {z.districtName ? `${z.districtName} — ` : ''}
                    {z.name}
                  </option>
                ))}
              </select>
              {selectedZoneId && (
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  {loadingZoneSchools
                    ? 'Checking schools in zone...'
                    : `${zoneSchools.filter(s => s.eligibleForSig).length} eligible school(s) in this zone`}
                </p>
              )}
            </div>
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                SIG Reference Number
              </label>
              <input
                value={sigReference}
                onChange={e => setSigReference(e.target.value)}
                placeholder="e.g. SIG-2026-0042"
                className="app-input mt-1 text-xs"
              />
            </div>
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Ministry Issue Date (info only)
              </label>
              <input
                type="date"
                value={issueDate}
                onChange={e => setIssueDate(e.target.value)}
                className="app-input mt-1 text-xs"
              />
            </div>
            <div>
              <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Actual Zone Receipt Date (starts 14d clock)
              </label>
              <input
                type="date"
                disabled={availableNotReceived}
                value={actualReceiptDate}
                onChange={e => setActualReceiptDate(e.target.value)}
                className="app-input mt-1 text-xs disabled:opacity-50"
              />
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={availableNotReceived}
              onChange={e => setAvailableNotReceived(e.target.checked)}
            />
            SIG available nationally but <strong>not yet actually received</strong> by this zone (14-day clock does NOT start)
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowRecord(false)}
              className="btn btn-secondary text-xs"
            >
              Cancel
            </button>
            <button type="submit" disabled={savingSig} className="btn btn-primary text-xs">
              {savingSig ? 'Saving...' : 'Save SIG Record'}
            </button>
          </div>
        </form>
      )}

      {/* Action Modal */}
      {actionModal && (
        <form
          onSubmit={handleSubmitAction}
          className="space-y-3 rounded-xl border border-sky-300 bg-sky-50/70 p-4 dark:border-sky-500/40 dark:bg-sky-900/20"
        >
          <div className="flex items-center justify-between">
            <h4 className="flex items-center gap-1.5 text-xs font-bold text-[#0f4c81] dark:text-sky-300">
              <ShieldAlert className="h-4 w-4" />
              {actionModal.label} (Maker-Checker Approval Required)
            </h4>
            <button
              type="button"
              onClick={() => setActionModal(null)}
              className="text-xs text-slate-500 hover:underline"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {(actionModal.kind === 'correct_date' || actionModal.kind === 'extend') && (
              <div>
                <label className="text-[11px] font-semibold text-slate-600">
                  {actionModal.kind === 'correct_date'
                    ? 'Corrected Receipt Date *'
                    : 'Extended Deadline Date *'}
                </label>
                <input
                  required
                  type="date"
                  value={actionDate}
                  onChange={e => setActionDate(e.target.value)}
                  className="app-input mt-1 text-xs"
                />
              </div>
            )}
            {(actionModal.kind === 'post_interest' || actionModal.kind === 'waive_interest') && (
              <div>
                <label className="text-[11px] font-semibold text-slate-600">
                  Amount (MWK) {actionModal.kind === 'waive_interest' ? '*' : '(blank = full accrued)'}
                </label>
                <input
                  required={actionModal.kind === 'waive_interest'}
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={actionAmount}
                  onChange={e => setActionAmount(e.target.value)}
                  placeholder={actionModal.currentAmount || '0.00'}
                  className="app-input mt-1 text-xs"
                />
              </div>
            )}
            <div className="sm:col-span-2">
              <label className="text-[11px] font-semibold text-slate-600">
                Mandatory Justification *
              </label>
              <input
                required
                value={actionReason}
                onChange={e => setActionReason(e.target.value)}
                placeholder="Provide reason for audit trail and approver review..."
                className="app-input mt-1 text-xs"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="submit" disabled={actionBusy} className="btn btn-primary text-xs">
              {actionBusy ? 'Submitting...' : 'Submit for Approval'}
            </button>
          </div>
        </form>
      )}

      {/* SIG Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
        {loading ? (
          <div className="flex items-center gap-2 p-6 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading SIG records...
          </div>
        ) : items.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No SIG authorisations tracked yet. Click <strong>Record SIG Receipt</strong> to track a
            school&apos;s actual receipt date and 14-day payment window.
          </div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500 dark:border-white/10 dark:bg-slate-800/50">
              <tr>
                <th className="px-3.5 py-2.5">School / Contract</th>
                <th className="px-3.5 py-2.5">SIG &amp; Invoice</th>
                <th className="px-3.5 py-2.5">Status</th>
                <th className="px-3.5 py-2.5">Receipt &rarr; Deadline</th>
                <th className="px-3.5 py-2.5 text-right">Principal / Interest</th>
                <th className="px-3.5 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/5">
              {items.map(s => (
                <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-white/[0.02]">
                  <td className="px-3.5 py-2.5">
                    <div className="font-semibold text-slate-900 dark:text-white">
                      {s.customerName}
                    </div>
                    <div className="font-mono text-[10px] text-slate-500">
                      {s.contractReference}
                      {s.branchName ? ` • ${s.branchName}` : ''}
                    </div>
                  </td>
                  <td className="px-3.5 py-2.5">
                    <div className="font-mono text-[11px] text-slate-800 dark:text-slate-200">
                      {s.sigReference || `SIG-${s.id}`}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {s.invoiceNumber ? `Inv ${s.invoiceNumber}` : 'No invoice linked'}
                    </div>
                  </td>
                  <td className="px-3.5 py-2.5">
                    <span
                      className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                        SIG_STATUS_STYLES[s.liveStatus] || SIG_STATUS_STYLES.not_available
                      }`}
                    >
                      {s.liveStatus.replace(/_/g, ' ')}
                    </span>
                    <div className="mt-0.5 text-[10px] text-slate-500">
                      {s.verificationStatus === 'verified' ? (
                        <span className="inline-flex items-center gap-0.5 text-emerald-700">
                          <CheckCircle2 className="h-3 w-3" /> Verified
                        </span>
                      ) : (
                        s.verificationStatus
                      )}
                    </div>
                  </td>
                  <td className="px-3.5 py-2.5 text-[11px]">
                    <div>Receipt: {s.actualReceiptDate || '—'}</div>
                    <div className="text-slate-500">
                      Due: {s.extendedDeadlineDate || s.paymentDeadlineDate || '—'}
                      {s.overdueDays > 0 && (
                        <span className="ml-1 font-bold text-rose-600">
                          ({s.overdueDays}d overdue)
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-3.5 py-2.5 text-right font-mono text-[11px]">
                    <div className="font-semibold text-slate-900 dark:text-white">
                      {fmtMwk(s.eligiblePrincipal)}
                    </div>
                    <div className="text-[#0f4c81] dark:text-sky-300">
                      Int: {fmtMwk(s.accruedInterest)}
                    </div>
                    {Number(s.postedInterest) > 0 && (
                      <div className="text-[10px] text-slate-500">
                        Posted: {fmtMwk(s.postedInterest)}
                      </div>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 text-right">
                    <div className="flex flex-wrap justify-end gap-1">
                      {s.verificationStatus !== 'verified' && s.actualReceiptDate && (
                        <button
                          type="button"
                          onClick={() => handleVerifySig(s.id)}
                          className="btn btn-secondary py-0.5 text-[10px]"
                        >
                          <ShieldCheck className="h-3 w-3" /> Verify
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setActionModal({
                            sigId: s.id,
                            kind: 'correct_date',
                            label: 'Correct Verified SIG Receipt Date',
                          });
                          setActionDate(s.actualReceiptDate || '');
                        }}
                        className="btn btn-secondary py-0.5 text-[10px]"
                      >
                        Fix Date
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActionModal({
                            sigId: s.id,
                            kind: 'extend',
                            label: 'Payment Extension',
                          });
                          setActionDate(s.extendedDeadlineDate || s.paymentDeadlineDate || '');
                        }}
                        className="btn btn-secondary py-0.5 text-[10px]"
                      >
                        Extend
                      </button>
                      {s.overdueDays > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setActionModal({
                              sigId: s.id,
                              kind: 'post_interest',
                              label: 'Post Simple Interest Journal',
                              currentAmount: s.accruedInterest,
                            });
                            setActionAmount('');
                          }}
                          className="btn btn-primary py-0.5 text-[10px]"
                        >
                          Post Int
                        </button>
                      )}
                      {Number(s.postedInterest) > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setActionModal({
                              sigId: s.id,
                              kind: 'waive_interest',
                              label: 'Waive Posted Interest',
                              currentAmount: s.postedInterest,
                            });
                            setActionAmount('');
                          }}
                          className="btn btn-secondary py-0.5 text-[10px]"
                        >
                          Waive
                        </button>
                      )}
                      {s.overdueDays >= 60 && (
                        <button
                          type="button"
                          onClick={() =>
                            setActionModal({
                              sigId: s.id,
                              kind: 'suspend',
                              label: 'Credit Suspension (Permitted by Contract Only)',
                            })
                          }
                          className="rounded border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700 hover:bg-rose-100"
                        >
                          Suspend
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setActionModal({
                            sigId: s.id,
                            kind: 'reinstate',
                            label: 'Reinstate Credit',
                          })
                        }
                        className="btn btn-secondary py-0.5 text-[10px]"
                      >
                        Reinstate
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Authoritative Backend Simple Interest Preview Calculator */}
      <form
        onSubmit={handlePreviewInterest}
        className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-slate-900"
      >
        <h4 className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
          <Calculator className="h-4 w-4 text-[#0f4c81]" />
          Authoritative 10% p.a. Simple Interest Calculator (BigInt Backend Preview)
        </h4>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          <div>
            <label className="text-[10px] font-semibold text-slate-500">Principal (MWK)</label>
            <input
              type="number"
              step="0.01"
              value={calcPrincipal}
              onChange={e => setCalcPrincipal(e.target.value)}
              className="app-input mt-0.5 text-xs"
            />
          </div>
          <div>
            <label className="text-[10px] font-semibold text-slate-500">Annual Rate %</label>
            <input
              type="number"
              step="0.01"
              value={calcRate}
              onChange={e => setCalcRate(e.target.value)}
              className="app-input mt-0.5 text-xs"
            />
          </div>
          <div>
            <label className="text-[10px] font-semibold text-slate-500">Actual SIG Receipt</label>
            <input
              type="date"
              value={calcReceiptDate}
              onChange={e => setCalcReceiptDate(e.target.value)}
              className="app-input mt-0.5 text-xs"
            />
          </div>
          <div>
            <label className="text-[10px] font-semibold text-slate-500">As-Of Date</label>
            <input
              type="date"
              value={calcAsOfDate}
              onChange={e => setCalcAsOfDate(e.target.value)}
              className="app-input mt-0.5 text-xs"
            />
          </div>
          <div className="flex items-end">
            <button type="submit" disabled={calcBusy} className="btn btn-primary w-full text-xs">
              {calcBusy ? 'Computing...' : 'Calculate'}
            </button>
          </div>
        </div>
        {calcResult && (
          <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-slate-800 dark:border-sky-500/30 dark:bg-sky-900/20 dark:text-slate-100">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
              <span>
                Deadline: <strong>{calcResult.paymentDeadlineDate || '—'}</strong> &bull; Start:{' '}
                <strong>{calcResult.interestStartDate || '—'}</strong> &bull; Overdue Days:{' '}
                <strong>{calcResult.overdueDays}</strong>
              </span>
              <span className="text-sm font-bold text-[#0f4c81] dark:text-sky-300">
                Interest: {fmtMwk(calcResult.accruedInterest)} ({calcResult.accruedInterest4})
              </span>
            </div>
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-300">
              {calcResult.formula} &bull; Daily: {fmtMwk(calcResult.dailyInterest)}
            </div>
          </div>
        )}
      </form>

      {/* Recovery Events Timeline */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-slate-900">
        <h4 className="mb-2 text-xs font-bold text-slate-900 dark:text-white">
          Automated Debt-Recovery Events ({events.length})
        </h4>
        {events.length === 0 ? (
          <p className="text-xs text-slate-500">
            No recovery milestones generated yet. Events appear automatically at Day 7, Day 12,
            Day 15, Day 30 (formal demand — requires approval), and Day 60 (management escalation).
          </p>
        ) : (
          <div className="space-y-2">
            {events.map(ev => (
              <div
                key={ev.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs dark:border-white/5 dark:bg-slate-800/40"
              >
                <div>
                  <span className="font-bold uppercase text-[#0f4c81] dark:text-sky-300">
                    {ev.stage.replace(/_/g, ' ')}
                  </span>{' '}
                  &mdash; <strong>{ev.customer_name}</strong> ({ev.contract_reference})
                  <div className="text-[11px] text-slate-500">
                    {ev.summary || ev.message || 'Milestone recorded'} &bull; Principal{' '}
                    {fmtMwk(ev.eligible_principal)} &bull; Interest {fmtMwk(ev.accrued_interest)} (
                    {ev.overdue_days ?? 0}d)
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                    {ev.status.replace(/_/g, ' ')}
                  </span>
                  {ev.stage === 'demand_day_30' &&
                    (ev.status === 'pending_approval' || ev.status === 'prepared') && (
                      <button
                        type="button"
                        onClick={() => handleDispatchDemand(ev.id)}
                        className="btn btn-primary py-0.5 text-[10px]"
                      >
                        Request Dispatch Approval
                      </button>
                    )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Automation Run History */}
      {runs.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-slate-900">
          <h4 className="mb-2 text-xs font-bold text-slate-900 dark:text-white">
            Monitoring Run History ({runs.length})
          </h4>
          <div className="max-h-48 overflow-y-auto">
            <table className="w-full text-left text-[11px]">
              <thead className="border-b border-slate-200 text-slate-500 dark:border-white/10">
                <tr>
                  <th className="py-1.5">Date</th>
                  <th className="py-1.5">Source</th>
                  <th className="py-1.5">Status</th>
                  <th className="py-1.5 text-right">Checked</th>
                  <th className="py-1.5 text-right">Accruals</th>
                  <th className="py-1.5 text-right">Events</th>
                  <th className="py-1.5 text-right">Failures</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                {runs.map(r => (
                  <tr key={r.id}>
                    <td className="py-1.5 font-mono">{r.as_of_date}</td>
                    <td className="py-1.5 uppercase">{r.run_source}</td>
                    <td className="py-1.5">
                      <span
                        className={
                          r.status === 'completed'
                            ? 'text-emerald-700 font-semibold'
                            : 'text-rose-700 font-semibold'
                        }
                      >
                        {r.status}
                      </span>
                    </td>
                    <td className="py-1.5 text-right">{r.schedules_checked ?? 0}</td>
                    <td className="py-1.5 text-right">{r.accruals_recorded ?? 0}</td>
                    <td className="py-1.5 text-right">{r.events_prepared ?? 0}</td>
                    <td className="py-1.5 text-right">
                      {(r.failures_count ?? 0) > 0 ? (
                        <span className="inline-flex items-center gap-0.5 font-bold text-rose-600">
                          <AlertTriangle className="h-3 w-3" /> {r.failures_count}
                        </span>
                      ) : (
                        0
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
