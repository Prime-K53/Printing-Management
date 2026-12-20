import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Eye,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  XCircle,
} from 'lucide-react';
import {
  customerAgreementsApi,
  type GatheredZoneGroupItem,
  type SigBatchDetail,
  type SigBatchSummary,
} from '../../services/customerAgreementsApi';
import {
  schoolLocationsApi,
  type SchoolDistrictItem,
  type SchoolZoneItem,
} from '../../services/schoolLocationsApi';
import { useAuth } from '../../context/AuthContext';

interface MultiZoneSigReceiptPanelProps {
  onFeedback: (fb: { kind: 'ok' | 'err'; msg: string }) => void;
  onChanged?: () => void;
}

const STATUS_BADGE: Record<string, string> = {
  draft: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  confirmed: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
  cancelled: 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
};

function fmtMwk(val: number | null | undefined): string {
  const num = Number(val ?? 0);
  if (!Number.isFinite(num)) return 'K0.00';
  return `K${num.toLocaleString('en-MW', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const MultiZoneSigReceiptPanel: React.FC<MultiZoneSigReceiptPanelProps> = ({
  onFeedback,
  onChanged,
}) => {
  const { hasPermission } = useAuth();
  const canManage = hasPermission('contracts:sig:manage');

  const [districts, setDistricts] = useState<SchoolDistrictItem[]>([]);
  const [zones, setZones] = useState<SchoolZoneItem[]>([]);
  const [batches, setBatches] = useState<SigBatchSummary[]>([]);
  const [loading, setLoading] = useState(true);

  // Composer state
  const [showComposer, setShowComposer] = useState(false);
  const [selectedZoneIds, setSelectedZoneIds] = useState<number[]>([]);
  const [gatheredGroups, setGatheredGroups] = useState<GatheredZoneGroupItem[]>([]);
  const [incompleteSchoolCount, setIncompleteSchoolCount] = useState(0);
  const [gathering, setGathering] = useState(false);
  const [exclusions, setExclusions] = useState<Record<number, { excluded: boolean; reason: string }>>({});

  const [sigReference, setSigReference] = useState('');
  const [ministryIssueDate, setMinistryIssueDate] = useState('');
  const [actualZoneReceiptDate, setActualZoneReceiptDate] = useState('');
  const [authorisedAmount, setAuthorisedAmount] = useState('');
  const [evidenceNote, setEvidenceNote] = useState('');
  const [saving, setSaving] = useState(false);

  // Batch detail & actions
  const [detail, setDetail] = useState<SigBatchDetail | null>(null);
  const [confirmDate, setConfirmDate] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [correctionDate, setCorrectionDate] = useState('');
  const [correctionReason, setCorrectionReason] = useState('');
  const [correcting, setCorrecting] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [dList, zList, bRes] = await Promise.all([
        schoolLocationsApi.listDistricts(false),
        schoolLocationsApi.listZones({ includeInactive: false }),
        customerAgreementsApi.listSigBatches(),
      ]);
      setDistricts(dList);
      setZones(zList);
      setBatches(bRes.batches || []);
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Failed to load SIG receipt batches.' });
    } finally {
      setLoading(false);
    }
  }, [onFeedback]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const toggleZone = (zoneId: number) => {
    setSelectedZoneIds(prev =>
      prev.includes(zoneId) ? prev.filter(id => id !== zoneId) : [...prev, zoneId]
    );
  };

  const toggleDistrictZones = (districtId: number) => {
    const dzIds = zones.filter(z => z.districtId === districtId).map(z => z.id);
    const allSelected = dzIds.length > 0 && dzIds.every(id => selectedZoneIds.includes(id));
    setSelectedZoneIds(prev =>
      allSelected
        ? prev.filter(id => !dzIds.includes(id))
        : Array.from(new Set([...prev, ...dzIds]))
    );
  };

  const handleGatherSchools = async () => {
    if (selectedZoneIds.length === 0) {
      onFeedback({ kind: 'err', msg: 'Select at least one Zone before gathering schools.' });
      return;
    }
    setGathering(true);
    try {
      const res = await customerAgreementsApi.gatherSchoolsForZones(selectedZoneIds);
      setGatheredGroups(res.groups || []);
      setIncompleteSchoolCount(res.incompleteSchoolCount || 0);
      // Pre-mark schools lacking an agreement as excluded with an editable reason
      const nextExcl: Record<number, { excluded: boolean; reason: string }> = {};
      for (const s of res.schools || []) {
        if (!s.eligibleForSig) {
          nextExcl[s.customerId] = {
            excluded: true,
            reason: s.ineligibilityReason || 'No contract agreement on file',
          };
        }
      }
      setExclusions(nextExcl);
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Could not gather schools for selected zones.' });
    } finally {
      setGathering(false);
    }
  };

  const resetComposer = () => {
    setSelectedZoneIds([]);
    setGatheredGroups([]);
    setExclusions({});
    setSigReference('');
    setMinistryIssueDate('');
    setActualZoneReceiptDate('');
    setAuthorisedAmount('');
    setEvidenceNote('');
    setShowComposer(false);
  };

  const handleSaveDraft = async (confirmAfterSave: boolean) => {
    if (selectedZoneIds.length === 0) {
      onFeedback({ kind: 'err', msg: 'Select at least one Zone.' });
      return;
    }
    if (confirmAfterSave && !actualZoneReceiptDate) {
      onFeedback({
        kind: 'err',
        msg: 'Actual Zone Receipt Date is required to confirm and start the 14-day payment clock.',
      });
      return;
    }
    const exclusionPayload: Array<{ customerId: number; reason: string }> = [];
    for (const [cidStr, ex] of Object.entries(exclusions)) {
      if (ex.excluded) {
        if (!ex.reason.trim()) {
          onFeedback({ kind: 'err', msg: 'Provide an exclusion reason for every excluded school.' });
          return;
        }
        exclusionPayload.push({ customerId: Number(cidStr), reason: ex.reason.trim() });
      }
    }

    setSaving(true);
    try {
      const draftRes = await customerAgreementsApi.createDraftSigBatch({
        zoneIds: selectedZoneIds,
        sigReference: sigReference.trim() || undefined,
        ministryIssueDate: ministryIssueDate || undefined,
        actualZoneReceiptDate: actualZoneReceiptDate || undefined,
        authorisedAmount: authorisedAmount ? Number(authorisedAmount) : undefined,
        evidenceNote: evidenceNote.trim() || undefined,
        exclusions: exclusionPayload,
      });

      if (confirmAfterSave) {
        await customerAgreementsApi.confirmSigBatch(draftRes.batch.id, {
          actualZoneReceiptDate,
          sigReference: sigReference.trim() || undefined,
          ministryIssueDate: ministryIssueDate || undefined,
          evidenceNote: evidenceNote.trim() || undefined,
        });
        onFeedback({
          kind: 'ok',
          msg: `Batch ${draftRes.batch.batchReference} confirmed. 14-day clock started from Actual Zone Receipt Date (${actualZoneReceiptDate}).`,
        });
      } else {
        onFeedback({
          kind: 'ok',
          msg: `Draft batch ${draftRes.batch.batchReference} saved. The 14-day clock has NOT started yet.`,
        });
      }
      resetComposer();
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Failed to save SIG receipt batch.' });
    } finally {
      setSaving(false);
    }
  };

  const openBatch = async (batchId: number) => {
    try {
      const res = await customerAgreementsApi.getSigBatchDetail(batchId);
      setDetail(res.batch);
      setConfirmDate(res.batch.actualZoneReceiptDate || '');
      setCorrectionDate(res.batch.actualZoneReceiptDate || '');
      setCorrectionReason('');
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Could not load batch details.' });
    }
  };

  const handleConfirmExistingDraft = async () => {
    if (!detail || !confirmDate) {
      onFeedback({ kind: 'err', msg: 'Enter Actual Zone Receipt Date before confirming.' });
      return;
    }
    setConfirming(true);
    try {
      const res = await customerAgreementsApi.confirmSigBatch(detail.id, {
        actualZoneReceiptDate: confirmDate,
      });
      setDetail(res.batch);
      onFeedback({
        kind: 'ok',
        msg: `Batch ${res.batch.batchReference} confirmed. Payment deadline set to ${res.batch.paymentDeadlineDate}.`,
      });
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Failed to confirm SIG batch.' });
    } finally {
      setConfirming(false);
    }
  };

  const handleCancelDraft = async (batchId: number) => {
    try {
      await customerAgreementsApi.cancelDraftSigBatch(batchId, 'Cancelled by authorised user');
      setDetail(null);
      onFeedback({ kind: 'ok', msg: 'Draft batch cancelled.' });
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Failed to cancel draft batch.' });
    }
  };

  const handleCorrectDate = async () => {
    if (!detail || !correctionDate || !correctionReason.trim()) {
      onFeedback({ kind: 'err', msg: 'Enter both the new Actual Zone Receipt Date and a reason.' });
      return;
    }
    setCorrecting(true);
    try {
      const res = await customerAgreementsApi.correctSigBatchDate(detail.id, {
        newActualZoneReceiptDate: correctionDate,
        reason: correctionReason.trim(),
      });
      if (res.approvalRequired) {
        onFeedback({
          kind: 'ok',
          msg: res.message || 'Date correction submitted for maker-checker approval.',
        });
      } else if (res.batch) {
        setDetail(res.batch);
        onFeedback({ kind: 'ok', msg: 'Confirmed Actual Zone Receipt Date corrected and audited.' });
      }
      setCorrectionReason('');
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Failed to correct batch date.' });
    } finally {
      setCorrecting(false);
    }
  };

  const allGatheredSchools = gatheredGroups.flatMap(g => g.zones.flatMap(z => z.schools));

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-xs text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading multi-zone SIG receipt batches...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Multi-Zone SIG Receipt Batches
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Select multiple zones to gather verified schools automatically. Drafts never start the 14-day clock — only confirming with an <strong>Actual Zone Receipt Date</strong> starts the payment deadline.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={loadAll} className="btn btn-secondary btn-sm">
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => setShowComposer(s => !s)}
              className="btn btn-primary btn-sm"
            >
              <Plus className="h-3.5 w-3.5" /> Record SIG Receipt
            </button>
          )}
        </div>
      </div>

      {/* Revised Multi-Zone Record SIG Receipt Composer */}
      {showComposer && (
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                SIG Reference
              </label>
              <input
                type="text"
                className="app-input text-xs"
                placeholder="e.g. SIG-2026-Q1-NORTH"
                value={sigReference}
                onChange={e => setSigReference(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Authorised Amount (optional)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                className="app-input font-mono text-xs"
                placeholder="0.00"
                value={authorisedAmount}
                onChange={e => setAuthorisedAmount(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Ministry Issue Date <span className="text-[10px] font-normal text-slate-400">(Informational only — does NOT start 14-day clock)</span>
              </label>
              <input
                type="date"
                className="app-input font-mono text-xs"
                value={ministryIssueDate}
                onChange={e => setMinistryIssueDate(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-blue-900 dark:text-blue-200">
                Actual Zone Receipt Date <span className="text-[10px] font-normal text-blue-700 dark:text-blue-300">(Starts 14-calendar-day clock on confirmation)</span>
              </label>
              <input
                type="date"
                className="app-input border-blue-300 font-mono text-xs dark:border-blue-700"
                value={actualZoneReceiptDate}
                onChange={e => setActualZoneReceiptDate(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Evidence Note
            </label>
            <input
              type="text"
              className="app-input text-xs"
              placeholder="Receipt voucher, hand-delivery confirmation, or official notice details"
              value={evidenceNote}
              onChange={e => setEvidenceNote(e.target.value)}
            />
          </div>

          {/* Multi-Zone Selector grouped by District */}
          <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 dark:border-slate-800 dark:bg-slate-800/40">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Select Zones ({selectedZoneIds.length} selected)
              </div>
              <button
                type="button"
                disabled={selectedZoneIds.length === 0 || gathering}
                onClick={handleGatherSchools}
                className="btn btn-secondary btn-sm"
              >
                {gathering ? 'Gathering…' : 'Gather Eligible Schools'}
              </button>
            </div>
            {districts.length === 0 || zones.length === 0 ? (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                No active Districts/Zones found. Add them under the Districts &amp; Zones tab first.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {districts.map(d => {
                  const dz = zones.filter(z => z.districtId === d.id);
                  if (dz.length === 0) return null;
                  return (
                    <div
                      key={d.id}
                      className="rounded-lg border border-slate-200 bg-white p-2.5 dark:border-slate-700 dark:bg-slate-900"
                    >
                      <button
                        type="button"
                        onClick={() => toggleDistrictZones(d.id)}
                        className="mb-1.5 text-left text-xs font-semibold text-slate-800 hover:text-blue-700 dark:text-slate-100"
                      >
                        {d.name} ({dz.length} zone{dz.length === 1 ? '' : 's'})
                      </button>
                      <div className="space-y-1">
                        {dz.map(z => (
                          <label
                            key={z.id}
                            className="flex cursor-pointer items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300"
                          >
                            <span className="flex items-center gap-1.5">
                              <input
                                type="checkbox"
                                checked={selectedZoneIds.includes(z.id)}
                                onChange={() => toggleZone(z.id)}
                              />
                              {z.name}
                            </span>
                            <span className="font-mono text-[10px] text-slate-400">
                              {z.schoolCount} school{z.schoolCount === 1 ? '' : 's'}
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Gathered Schools Grouped by District & Zone */}
          {gatheredGroups.length > 0 && (
            <div className="space-y-3">
              {incompleteSchoolCount > 0 && (
                <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  {incompleteSchoolCount} school(s) without verified District &amp; Zone were automatically excluded from zone-based gathering.
                </div>
              )}
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Gathered Schools ({allGatheredSchools.length} total,{' '}
                {allGatheredSchools.filter(s => !exclusions[s.customerId]?.excluded).length} included)
              </div>
              {gatheredGroups.map(g => (
                <div
                  key={g.districtId}
                  className="rounded-lg border border-slate-200 dark:border-slate-800"
                >
                  <div className="border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-200">
                    District: {g.districtName}
                  </div>
                  {g.zones.map(z => (
                    <div key={z.zoneId} className="border-t border-slate-100 first:border-t-0 dark:border-slate-800">
                      <div className="px-3 py-1.5 text-[11px] font-semibold text-slate-500">
                        Zone: {z.zoneName} ({z.schools.length} verified school{z.schools.length === 1 ? '' : 's'})
                      </div>
                      {z.schools.length === 0 ? (
                        <div className="px-3 pb-2 text-[11px] text-slate-400">
                          No verified schools in this zone.
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead className="border-y border-slate-100 text-[10px] font-semibold uppercase text-slate-400 dark:border-slate-800">
                              <tr>
                                <th className="px-3 py-1.5">School</th>
                                <th className="px-3 py-1.5">Contract</th>
                                <th className="px-3 py-1.5">Open Invoice</th>
                                <th className="px-3 py-1.5">Exclude</th>
                                <th className="px-3 py-1.5">Exclusion Reason (Required if excluded)</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                              {z.schools.map(s => {
                                const ex = exclusions[s.customerId] || { excluded: false, reason: '' };
                                return (
                                  <tr key={s.customerId} className={ex.excluded ? 'bg-slate-50/80 opacity-75 dark:bg-slate-800/30' : ''}>
                                    <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100">
                                      {s.schoolName}
                                      <div className="font-mono text-[10px] text-slate-400">
                                        {s.customerCode} · {s.accountRole}
                                      </div>
                                    </td>
                                    <td className="px-3 py-2 text-[11px]">
                                      {s.agreementRef ? (
                                        <>
                                          <span className="font-mono font-medium">{s.agreementRef}</span>
                                          <span className="ml-1 text-slate-400">({s.agreementVersionLabel || s.agreementStatus})</span>
                                        </>
                                      ) : (
                                        <span className="text-rose-600">No contract</span>
                                      )}
                                    </td>
                                    <td className="px-3 py-2 font-mono text-[11px]">
                                      {s.openInvoiceNumber
                                        ? `${s.openInvoiceNumber} (${fmtMwk(s.openInvoiceBalance)})`
                                        : 'No open invoice'}
                                    </td>
                                    <td className="px-3 py-2">
                                      <input
                                        type="checkbox"
                                        checked={ex.excluded}
                                        onChange={e =>
                                          setExclusions(prev => ({
                                            ...prev,
                                            [s.customerId]: {
                                              excluded: e.target.checked,
                                              reason: ex.reason,
                                            },
                                          }))
                                        }
                                      />
                                    </td>
                                    <td className="px-3 py-2">
                                      {ex.excluded && (
                                        <input
                                          type="text"
                                          className="app-input !py-1 text-xs"
                                          placeholder="Required reason for exclusion"
                                          value={ex.reason}
                                          onChange={e =>
                                            setExclusions(prev => ({
                                              ...prev,
                                              [s.customerId]: {
                                                excluded: true,
                                                reason: e.target.value,
                                              },
                                            }))
                                          }
                                        />
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
            <button type="button" onClick={resetComposer} className="btn btn-secondary btn-sm">
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || selectedZoneIds.length === 0}
              onClick={() => handleSaveDraft(false)}
              className="btn btn-secondary btn-sm"
            >
              <Save className="h-3.5 w-3.5" /> Save Draft (Clock Off)
            </button>
            <button
              type="button"
              disabled={saving || selectedZoneIds.length === 0 || !actualZoneReceiptDate}
              onClick={() => handleSaveDraft(true)}
              className="btn btn-primary btn-sm"
            >
              <CheckCircle2 className="h-3.5 w-3.5" /> Confirm &amp; Start 14-Day Clock
            </button>
          </div>
        </div>
      )}

      {/* Batch History Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-800/60">
            <tr>
              <th className="px-3 py-2.5">Batch</th>
              <th className="px-3 py-2.5">Zones Covered</th>
              <th className="px-3 py-2.5">Schools</th>
              <th className="px-3 py-2.5">Ministry Issue Date</th>
              <th className="px-3 py-2.5">Actual Zone Receipt Date</th>
              <th className="px-3 py-2.5">14-Day Deadline</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {batches.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-3 py-6 text-center text-slate-400">
                  No multi-zone SIG receipt batches recorded yet.
                </td>
              </tr>
            ) : (
              batches.map(b => (
                <tr key={b.id}>
                  <td className="px-3 py-2.5">
                    <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {b.batchReference}
                    </div>
                    {b.sigReference && (
                      <div className="text-[10px] text-slate-500">{b.sigReference}</div>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="text-slate-700 dark:text-slate-200">
                      {b.zoneCount} zone{b.zoneCount === 1 ? '' : 's'}
                    </div>
                    <div className="max-w-xs truncate text-[10px] text-slate-400">
                      {b.zones.map(z => z.zoneName).join(', ')}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 font-mono">
                    {b.includedSchools} in{b.excludedSchools > 0 ? ` / ${b.excludedSchools} excl` : ''}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-slate-500">
                    {b.ministryIssueDate || '—'}
                  </td>
                  <td className="px-3 py-2.5 font-mono font-medium text-blue-800 dark:text-blue-300">
                    {b.actualZoneReceiptDate || 'Pending'}
                  </td>
                  <td className="px-3 py-2.5 font-mono">
                    {b.paymentDeadlineDate || (
                      <span className="text-[10px] text-slate-400">Not started</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${
                        STATUS_BADGE[b.status] || STATUS_BADGE.draft
                      }`}
                    >
                      {b.status}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => openBatch(b.id)}
                      className="btn btn-secondary btn-sm"
                    >
                      <Eye className="h-3.5 w-3.5" /> Open
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Selected Batch Snapshot Detail */}
      {detail && (
        <div className="space-y-4 rounded-xl border border-blue-200 bg-white p-4 shadow-sm dark:border-blue-800/60 dark:bg-slate-900">
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
            <div>
              <div className="flex items-center gap-2">
                <h4 className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {detail.batchReference}
                </h4>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${
                    STATUS_BADGE[detail.status] || STATUS_BADGE.draft
                  }`}
                >
                  {detail.status}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Ministry Issue Date: <strong className="font-mono">{detail.ministryIssueDate || '—'}</strong> (informational) ·{' '}
                Actual Zone Receipt Date:{' '}
                <strong className="font-mono text-blue-800 dark:text-blue-300">
                  {detail.actualZoneReceiptDate || 'Not yet set'}
                </strong>{' '}
                · Payment Deadline:{' '}
                <strong className="font-mono">{detail.paymentDeadlineDate || 'Clock not started'}</strong>
              </p>
            </div>
            <button type="button" onClick={() => setDetail(null)} className="btn btn-secondary btn-sm">
              Close
            </button>
          </div>

          {/* Snapshot Schools Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-[10px] font-semibold uppercase text-slate-500 dark:border-slate-800">
                <tr>
                  <th className="px-2.5 py-1.5">School (Snapshot)</th>
                  <th className="px-2.5 py-1.5">Original District / Zone</th>
                  <th className="px-2.5 py-1.5">Contract / Invoice</th>
                  <th className="px-2.5 py-1.5">Status</th>
                  <th className="px-2.5 py-1.5">Payment Deadline</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {detail.schools.map(s => (
                  <tr key={s.id}>
                    <td className="px-2.5 py-2 font-medium">{s.schoolNameSnapshot}</td>
                    <td className="px-2.5 py-2 text-slate-500">
                      {s.snapshotDistrictName} / {s.snapshotZoneName}
                    </td>
                    <td className="px-2.5 py-2 font-mono text-[11px]">
                      {s.agreementRef || '—'}{s.invoiceNumber ? ` · ${s.invoiceNumber}` : ''}
                    </td>
                    <td className="px-2.5 py-2">
                      {s.isExcluded ? (
                        <span className="text-amber-700 dark:text-amber-300">
                          Excluded: {s.exclusionReason}
                        </span>
                      ) : (
                        <span className="text-emerald-700 dark:text-emerald-300">Included</span>
                      )}
                    </td>
                    <td className="px-2.5 py-2 font-mono">{s.paymentDeadlineDate || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Actions for Draft vs Confirmed */}
          {canManage && detail.status === 'draft' && (
            <div className="flex flex-wrap items-end justify-between gap-3 border-t border-slate-200 pt-3 dark:border-slate-800">
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-blue-900 dark:text-blue-200">
                    Actual Zone Receipt Date (starts 14-day clock)
                  </label>
                  <input
                    type="date"
                    className="app-input font-mono text-xs"
                    value={confirmDate}
                    onChange={e => setConfirmDate(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  disabled={confirming || !confirmDate}
                  onClick={handleConfirmExistingDraft}
                  className="btn btn-primary btn-sm"
                >
                  <CalendarClock className="h-3.5 w-3.5" />
                  {confirming ? 'Confirming…' : 'Confirm Batch & Start Clock'}
                </button>
              </div>
              <button
                type="button"
                onClick={() => handleCancelDraft(detail.id)}
                className="btn btn-secondary btn-sm text-rose-600"
              >
                <XCircle className="h-3.5 w-3.5" /> Cancel Draft
              </button>
            </div>
          )}

          {canManage && detail.status === 'confirmed' && (
            <div className="flex flex-wrap items-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  Correct Actual Zone Receipt Date (Maker-Checker)
                </label>
                <input
                  type="date"
                  className="app-input font-mono text-xs"
                  value={correctionDate}
                  onChange={e => setCorrectionDate(e.target.value)}
                />
              </div>
              <div className="min-w-[220px] flex-1">
                <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  Correction Reason *
                </label>
                <input
                  type="text"
                  className="app-input text-xs"
                  placeholder="Required audit reason"
                  value={correctionReason}
                  onChange={e => setCorrectionReason(e.target.value)}
                />
              </div>
              <button
                type="button"
                disabled={correcting || !correctionDate || !correctionReason.trim()}
                onClick={handleCorrectDate}
                className="btn btn-secondary btn-sm"
              >
                {correcting ? 'Submitting…' : 'Request Date Correction'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
