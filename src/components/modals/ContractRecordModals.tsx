import React, { useState } from 'react';
import { Calendar, CheckCircle2, Upload } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { documentsApi } from '../../services/documentsApi';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { ModalHeader, ModalShell } from '../common/ui';
import { useStableIdempotencyKey, mutationErrorMessage } from './ContractModalShared';
import type { ContractAssessmentMilestone, PrintingContract } from '../../types/accounting';

export type EditAssessmentTarget = {
  contractId: string;
  assessmentNumber: number;
  label: string;
  scheduledDate: string;
  agreedAmount: number;
  rawPaperItemId: string;
  rawTonerItemId: string;
  estimatedSheets: number;
  estimatedImpressions: number;
};

export type DeductionTarget = {
  contractId: string;
  milestone: ContractAssessmentMilestone;
};

/* ---------------------------------------------------------- Edit assessment */
export const EditAssessmentModal: React.FC<{
  target: EditAssessmentTarget;
  onClose: () => void;
}> = ({ target, onClose }) => {
  const { updateContractAssessment, triggerShortcutNotice, inventoryItems, getRawUsageUnitCost, companyProfile } =
    useAccounting();
  const currency = companyProfile.currency || 'K';
  const currencySymbol = getCurrencySymbol(currency);
  const rawMaterials = inventoryItems.filter(i => i.type === 'raw_material');
  const [form, setForm] = useState(target);
  const [busy, setBusy] = useState(false);
  const idem = useStableIdempotencyKey('contract-edit-assessment');

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const payload = {
      label: form.label,
      scheduledDate: form.scheduledDate,
      rawPaperItemId: form.rawPaperItemId ? Number(form.rawPaperItemId) : undefined,
      rawTonerItemId: form.rawTonerItemId ? Number(form.rawTonerItemId) : undefined,
      estimatedSheets: form.estimatedSheets,
      estimatedImpressions: form.estimatedImpressions,
    };
    setBusy(true);
    try {
      // Single backend-first mutation via context (server confirms, then local mirrors).
      await updateContractAssessment(form.contractId, form.assessmentNumber, payload as any, idem.get());
      idem.clear();
      triggerShortcutNotice(
        `Updated Assessment #${form.assessmentNumber} date & paper/toner profit calculation`
      );
      onClose();
    } catch (err: any) {
      triggerShortcutNotice(mutationErrorMessage(err, 'Failed to update assessment'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
  <ModalShell
    open
    onClose={() => {
      if (!busy) onClose();
    }}
    size="lg"
    titleId="edit-assessment-title"
  >
    <ModalHeader
      title={`Edit Assessment #${form.assessmentNumber}`}
      subtitle="Update the scheduled date and paper / toner costing"
      icon={<Calendar className="h-4 w-4" />}
      tone="brand"
      onClose={() => {
        if (!busy) onClose();
      }}
      titleId="edit-assessment-title"
    />
    <form onSubmit={handleSave} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 min-[600px]:p-5 text-body">
        <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="edit-assessment-label" className="app-label">Assessment Label</label>
            <input
              id="edit-assessment-label"
              type="text"
              value={form.label}
              onChange={e => setForm({ ...form, label: e.target.value })}
              className="app-input"
              required
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="edit-assessment-date" className="app-label">Specific Scheduled Date</label>
            <input
              id="edit-assessment-date"
              type="date"
              value={form.scheduledDate}
              onChange={e => setForm({ ...form, scheduledDate: e.target.value })}
              className="app-input font-mono"
              required
            />
          </div>
        </div>

        <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="edit-assessment-paper" className="app-label">Paper Raw Material</label>
            <select
              id="edit-assessment-paper"
              value={form.rawPaperItemId}
              onChange={e => setForm({ ...form, rawPaperItemId: e.target.value })}
              className="app-input"
            >
              {rawMaterials.map(rm => (
                <option key={rm.id} value={rm.id}>
                  {rm.sku} ({currencySymbol}{getRawUsageUnitCost(rm.id).toFixed(4)}/{rm.usageUnit || 'Unit'})
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="edit-assessment-sheets" className="app-label">Estimated Sheets</label>
            <input
              id="edit-assessment-sheets"
              type="number"
              inputMode="numeric"
              min="0"
              value={form.estimatedSheets}
              onChange={e =>
                setForm({
                  ...form,
                  estimatedSheets: parseInt(e.target.value) || 0,
                })
              }
              className="app-input text-right font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="edit-assessment-toner" className="app-label">Toner Raw Material</label>
            <select
              id="edit-assessment-toner"
              value={form.rawTonerItemId}
              onChange={e => setForm({ ...form, rawTonerItemId: e.target.value })}
              className="app-input"
            >
              {rawMaterials.map(rm => (
                <option key={rm.id} value={rm.id}>
                  {rm.sku} ({currencySymbol}{getRawUsageUnitCost(rm.id).toFixed(4)}/{rm.usageUnit || 'Unit'})
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="edit-assessment-impressions" className="app-label">Estimated Impressions</label>
            <input
              id="edit-assessment-impressions"
              type="number"
              inputMode="numeric"
              min="0"
              value={form.estimatedImpressions}
              onChange={e =>
                setForm({
                  ...form,
                  estimatedImpressions: parseInt(e.target.value) || 0,
                })
              }
              className="app-input text-right font-mono"
            />
          </div>
        </div>

        {(() => {
          const pC = form.estimatedSheets * getRawUsageUnitCost(form.rawPaperItemId);
          const tC = form.estimatedImpressions * getRawUsageUnitCost(form.rawTonerItemId);
          const totC = pC + tC;
          const prof = form.agreedAmount - totC;
          return (
            <div className="p-3 rounded-lg bg-paper-subtle bg-paper-inset border border-hairline space-y-1 font-mono">
              <div className="flex justify-between">
                <span className="font-sans text-ink-3">Paper + Toner Cost:</span>
                <span className="font-bold text-warning">
                  {formatCurrency(totC, currency)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="font-sans text-ink-3">Agreed Assessment Amount:</span>
                <span className="font-bold">{formatCurrency(form.agreedAmount, currency)}</span>
              </div>
              <div className="flex justify-between border-t border-hairline pt-1 text-success font-bold">
                <span className="font-sans">Calculated Assessment Profit:</span>
                <span>{formatCurrency(prof, currency)}</span>
              </div>
            </div>
          );
        })()}

        <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3 dark:border-white/10">
          <span className="modal-status">Reschedules the assessment and recomputes costing</span>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onClose()}
              disabled={busy}
              className="btn btn-secondary modal-btn-secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="btn modal-btn-primary"
            >
              {busy ? 'Saving…' : 'Save Assessment Calculation'}
            </button>
          </div>
        </div>
    </form>
  </ModalShell>
  );
};

/* ------------------------------------------------- Complete assessment */
export const CompleteAssessmentModal: React.FC<{
  target: DeductionTarget;
  onClose: () => void;
}> = ({ target, onClose }) => {
  const { completeContractAssessment, triggerShortcutNotice, companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const [examBatchNote, setExamBatchNote] = useState('');
  const [busy, setBusy] = useState(false);
  const idem = useStableIdempotencyKey('contract-complete-assessment');

  const handleDeduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await completeContractAssessment(
        target.contractId,
        target.milestone.assessmentNumber,
        examBatchNote,
        undefined,
        idem.get()
      );
      idem.clear();
      triggerShortcutNotice(
        `Completed ${target.milestone.label} and deducted ${formatCurrency(target.milestone.agreedAmount, currency)}!`
      );
      onClose();
    } catch (err: any) {
      triggerShortcutNotice(mutationErrorMessage(err, 'Failed to complete assessment'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
  <ModalShell
    open
    onClose={() => {
      if (!busy) onClose();
    }}
    size="md"
    titleId="complete-assessment-title"
  >
    <ModalHeader
      title="Complete Assessment"
      subtitle="Deduct the agreed sum from the prepaid retainer"
      icon={<CheckCircle2 className="h-4 w-4" />}
      tone="brand"
      onClose={() => {
        if (!busy) onClose();
      }}
      titleId="complete-assessment-title"
    />
    <form onSubmit={handleDeduct} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-body">
        <div className="modal-paper space-y-1 p-3.5">
          <div className="text-body font-semibold text-ink-heading">
            {target.milestone.label}
          </div>
          <div className="font-mono text-2xs text-ink-2 dark:text-ink-3">
            Scheduled {target.milestone.scheduledDate}
          </div>
          <div className="pt-1 text-ink-2 dark:text-ink-3">
            Agreed deduction from the school prepaid lump sum
          </div>
          <div className="font-mono text-xl font-semibold tabular-nums text-success">
            -{formatCurrency(target.milestone.agreedAmount, currency)}
          </div>
          <div className="text-2xs font-mono text-ink-2 dark:text-ink-2 pt-1">
            Material Cost: {formatCurrency(target.milestone.totalCost || 0, currency)} · Est. Profit:{' '}
            <strong className="text-success">
              {formatCurrency(
                target.milestone.profit ??
                  target.milestone.agreedAmount -
                    (target.milestone.totalCost || 0),
                currency
              )}
            </strong>
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="deduction-exam-note" className="app-label">
            Completed Examination Batch Note
          </label>
          <textarea
            id="deduction-exam-note"
            value={examBatchNote}
            onChange={e => setExamBatchNote(e.target.value)}
            placeholder="e.g. Delivered 1,240 booklets across Form 1–4; signed off by Senior Master."
            rows={3}
            className="app-input resize-none py-2"
          />
        </div>

        <div className="text-2xs text-ink-3">
          Accounting automatically debits #2250 Unearned Contract Revenue and credits #4010 Printing Sales Revenue.
        </div>

        <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3 dark:border-white/10">
          <span className="modal-status">Posts unearned revenue to sales revenue</span>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onClose()}
              disabled={busy}
              className="btn btn-secondary modal-btn-secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="btn modal-btn-primary"
            >
              {busy ? 'Deducting…' : 'Confirm & Deduct Amount'}
            </button>
          </div>
        </div>
    </form>
  </ModalShell>
  );
};

/* -------------------------------------------------------- Attach document */
export const AttachContractModal: React.FC<{
  contract: PrintingContract;
  onClose: () => void;
}> = ({ contract, onClose }) => {
  const { triggerShortcutNotice } = useAccounting();
  const [attachFile, setAttachFile] = useState<File | null>(null);
  const [attachNotes, setAttachNotes] = useState('');
  const [busy, setBusy] = useState(false);

  const handleAttach = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!attachFile || busy) return;
    if (attachFile.size > 10 * 1024 * 1024) {
      triggerShortcutNotice('File is larger than the 10 MB attachment limit.', 'error');
      return;
    }
    setBusy(true);
    try {
      const contentBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const idx = result.indexOf(',');
          resolve(idx >= 0 ? result.slice(idx + 1) : result);
        };
        reader.onerror = () => reject(new Error('Failed to read selected file'));
        reader.readAsDataURL(attachFile);
      });
      // Attachments must target the real backend record, never a hardcoded id (G-24).
      const targetEntityId = contract.backendId ?? Number(contract.id);
      if (!Number.isInteger(targetEntityId) || targetEntityId <= 0 || !contract.backendId) {
        triggerShortcutNotice('This contract has no server record, so files cannot be attached.', 'error');
        onClose();
        return;
      }
      await documentsApi.uploadAttachment({
        fileName: attachFile.name,
        contentType: attachFile.type || 'application/octet-stream',
        entityType: 'printing_contract',
        entityId: targetEntityId,
        contentBase64,
        notes: attachNotes.trim() || `Contract ${contract.contractNumber}: ${contract.title}`,
      });
      triggerShortcutNotice(`Attached "${attachFile.name}" to All Documents Center`);
      onClose();
    } catch (err: any) {
      triggerShortcutNotice(mutationErrorMessage(err, 'Failed to upload contract attachment'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
  <ModalShell
    open
    onClose={() => {
      if (!busy) onClose();
    }}
    size="md"
    titleId="attach-contract-title"
  >
    <ModalHeader
      title="Attach a File"
      subtitle={`${contract.contractNumber} · stored in the document vault`}
      icon={<Upload className="h-4 w-4" />}
      tone="brand"
      onClose={() => {
        if (!busy) onClose();
      }}
      titleId="attach-contract-title"
    />
    <form onSubmit={handleAttach} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-body">
      <div className="space-y-1">
        <label htmlFor="contract-attach-file" className="app-label">
          Signed Agreement / Supporting File (max 10 MB)
        </label>
        <input
          id="contract-attach-file"
          type="file"
          accept="image/*,.pdf"
          onChange={e => setAttachFile(e.target.files?.[0] || null)}
          className="app-input py-2 text-xs"
          required
        />
      </div>

      <div className="space-y-1">
        <label htmlFor="contract-attach-notes" className="app-label">Notes</label>
        <input
          id="contract-attach-notes"
          type="text"
          value={attachNotes}
          onChange={e => setAttachNotes(e.target.value)}
          placeholder={`Contract ${contract.contractNumber} signed copy`}
          className="app-input"
        />
      </div>

      <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3 dark:border-white/10">
        <span className="modal-status">{contract.contractNumber}</span>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => onClose()}
            disabled={busy}
            className="btn btn-secondary modal-btn-secondary"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!attachFile || busy}
            className="btn modal-btn-primary"
          >
            {busy ? 'Uploading…' : 'Upload to Documents'}
          </button>
        </div>
      </div>
    </form>
  </ModalShell>
  );
};
