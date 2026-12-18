import React, { useState, useMemo } from 'react';
import { AlertCircle, Calendar, CheckCircle2, Upload } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { documentsApi } from '../../services/documentsApi';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { ModalHeader, ModalShell } from '../common/ui';
import { useStableIdempotencyKey, mutationErrorMessage } from './ContractModalShared';
import { formatCompletionReceiptNumber } from '../../shared/completionReceiptHash';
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
  contract?: PrintingContract;
  onClose: () => void;
  onCompletedReceipt?: (
    updatedContract: PrintingContract | undefined,
    assessmentNumber: number,
    meta: {
      actualPagesPerLearner: number;
      actualSheetsPerLearner: number;
      wastageSheets: number;
      wastagePrintedPages: number;
      examBatchNote: string;
    }
  ) => void;
}> = ({ target, contract, onClose, onCompletedReceipt }) => {
  const {
    completeContractAssessment,
    triggerShortcutNotice,
    companyProfile,
    inventoryItems,
    getRawUsageUnitCost,
  } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const copies = useMemo(() => {
    const lc = target.milestone.learnersCount ?? contract?.expectedCandidates ?? 0;
    return lc > 0 ? Math.trunc(lc) : 1;
  }, [target.milestone.learnersCount, contract?.expectedCandidates]);

  const initialPagesPerLearner = useMemo(() => {
    if (target.milestone.pagesPerLearner && target.milestone.pagesPerLearner >= 1) {
      return String(Math.trunc(target.milestone.pagesPerLearner));
    }
    if (copies > 0 && target.milestone.estimatedImpressions > 0) {
      return String(Math.max(1, Math.round(target.milestone.estimatedImpressions / copies)));
    }
    return '4';
  }, [target.milestone.pagesPerLearner, target.milestone.estimatedImpressions, copies]);

  const initialSheetsPerLearner = useMemo(() => {
    if (target.milestone.sheetsPerLearner && target.milestone.sheetsPerLearner >= 1) {
      return String(Math.trunc(target.milestone.sheetsPerLearner));
    }
    if (copies > 0 && target.milestone.estimatedSheets > 0) {
      return String(Math.max(1, Math.round(target.milestone.estimatedSheets / copies)));
    }
    return '2';
  }, [target.milestone.sheetsPerLearner, target.milestone.estimatedSheets, copies]);

  const [pagesPerLearnerInput, setPagesPerLearnerInput] = useState(initialPagesPerLearner);
  const [sheetsPerLearnerInput, setSheetsPerLearnerInput] = useState(initialSheetsPerLearner);
  const [wasteSheetsInput, setWasteSheetsInput] = useState('0');
  const [wastePagesInput, setWastePagesInput] = useState('0');
  const [examBatchNote, setExamBatchNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const idem = useStableIdempotencyKey('contract-complete-assessment');

  const rawMaterials = useMemo(
    () => (inventoryItems || []).filter(i => i.type === 'raw_material'),
    [inventoryItems]
  );
  const paperItem = rawMaterials.find(i => i.id === target.milestone.rawPaperItemId);
  const tonerItem = rawMaterials.find(i => i.id === target.milestone.rawTonerItemId);
  const paperUnitCost = target.milestone.rawPaperItemId
    ? getRawUsageUnitCost(target.milestone.rawPaperItemId)
    : 0;
  const tonerUnitCost = target.milestone.rawTonerItemId
    ? getRawUsageUnitCost(target.milestone.rawTonerItemId)
    : 0;

  const preview = useMemo(() => {
    const pagesPerLearner = Math.max(0, Math.trunc(Number(pagesPerLearnerInput) || 0));
    const sheetsPerLearner = Math.max(0, Math.trunc(Number(sheetsPerLearnerInput) || 0));
    const wasteSheets = Math.max(0, Math.trunc(Number(wasteSheetsInput) || 0));
    const wastePages = Math.max(0, Math.trunc(Number(wastePagesInput) || 0));
    const goodSheets = copies * sheetsPerLearner;
    const goodPages = copies * pagesPerLearner;
    const totalSheets = goodSheets + wasteSheets;
    const totalPrintedPages = goodPages + wastePages;
    const estPaperCost = Math.round(totalSheets * paperUnitCost * 100) / 100;
    const estTonerCost = Math.round(totalPrintedPages * tonerUnitCost * 100) / 100;
    const wasteCost = Math.round((wasteSheets * paperUnitCost + wastePages * tonerUnitCost) * 100) / 100;
    const totalMatCost = Math.round((estPaperCost + estTonerCost) * 100) / 100;
    const estProfit = Math.round((target.milestone.agreedAmount - totalMatCost) * 100) / 100;
    const estMarginPct =
      target.milestone.agreedAmount > 0 ? (estProfit / target.milestone.agreedAmount) * 100 : 0;
    return {
      pagesPerLearner,
      sheetsPerLearner,
      wasteSheets,
      wastePages,
      goodSheets,
      goodPages,
      totalSheets,
      totalPrintedPages,
      estPaperCost,
      estTonerCost,
      wasteCost,
      totalMatCost,
      estProfit,
      estMarginPct,
    };
  }, [
    pagesPerLearnerInput,
    sheetsPerLearnerInput,
    wasteSheetsInput,
    wastePagesInput,
    copies,
    paperUnitCost,
    tonerUnitCost,
    target.milestone.agreedAmount,
  ]);

  const handleCompleteProduction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    const actualPages = Number(pagesPerLearnerInput);
    const actualSheets = Number(sheetsPerLearnerInput);
    const wastageSheets = Number(wasteSheetsInput || '0');
    const wastagePages = Number(wastePagesInput || '0');
    if (!Number.isInteger(actualPages) || actualPages < 1) {
      setFormError('Exact printed pages per learner must be a whole number of at least 1.');
      return;
    }
    if (!Number.isInteger(actualSheets) || actualSheets < 1) {
      setFormError('Exact sheets per learner must be a whole number of at least 1.');
      return;
    }
    if (!Number.isInteger(wastageSheets) || wastageSheets < 0 || !Number.isInteger(wastagePages) || wastagePages < 0) {
      setFormError('Wasted sheets and wasted printed pages must be non-negative whole numbers.');
      return;
    }

    setBusy(true);
    try {
      const updated = await completeContractAssessment(
        target.contractId,
        target.milestone.assessmentNumber,
        examBatchNote,
        undefined,
        idem.get(),
        {
          actualPagesPerLearner: actualPages,
          actualSheetsPerLearner: actualSheets,
          wastageSheets,
          wastagePrintedPages: wastagePages,
          copies,
        }
      );
      idem.clear();
      const receiptNo =
        updated?.assessments?.find(a => a.assessmentNumber === target.milestone.assessmentNumber)
          ?.completionReceiptNumber ||
        formatCompletionReceiptNumber(
          contract?.contractNumber || target.contractId,
          target.milestone.assessmentNumber
        );
      triggerShortcutNotice(
        `Completed production for ${target.milestone.label} and generated completion receipt ${receiptNo}.`
      );
      onClose();
      onCompletedReceipt?.(updated, target.milestone.assessmentNumber, {
        actualPagesPerLearner: actualPages,
        actualSheetsPerLearner: actualSheets,
        wastageSheets,
        wastagePrintedPages: wastagePages,
        examBatchNote,
      });
    } catch (err: any) {
      const msg = mutationErrorMessage(err, 'Failed to complete assessment production');
      setFormError(msg);
      triggerShortcutNotice(msg, 'error');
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
    size="3xl"
    titleId="complete-assessment-title"
  >
    <ModalHeader
      title={`Complete Production — ${target.milestone.label}`}
      subtitle={`${contract?.contractNumber ? `${contract.contractNumber} · ` : ''}Scheduled ${target.milestone.scheduledDate} · ${copies.toLocaleString()} learner copies · Issues Completion Receipt`}
      icon={<CheckCircle2 className="h-4 w-4" />}
      tone="emerald"
      onClose={() => {
        if (!busy) onClose();
      }}
      titleId="complete-assessment-title"
    />
    <form onSubmit={handleCompleteProduction} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-body">
        {formError && (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-xs font-medium text-danger">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{formError}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
          <div>
            <label htmlFor="contract-complete-pages-per-learner" className="app-label">
              Exact Printed Pages per Learner *
            </label>
            <input
              id="contract-complete-pages-per-learner"
              type="number"
              min={1}
              step={1}
              value={pagesPerLearnerInput}
              onChange={e => setPagesPerLearnerInput(e.target.value)}
              className="app-input app-input-mono mt-1 text-right tabular-nums"
              required
            />
            <p className="mt-1 text-2xs text-ink-3">
              Calculates exact toner impressions ({copies.toLocaleString()} learners).
            </p>
          </div>
          <div>
            <label htmlFor="contract-complete-sheets-per-learner" className="app-label">
              Exact Sheets per Learner *
            </label>
            <input
              id="contract-complete-sheets-per-learner"
              type="number"
              min={1}
              step={1}
              value={sheetsPerLearnerInput}
              onChange={e => setSheetsPerLearnerInput(e.target.value)}
              className="app-input app-input-mono mt-1 text-right tabular-nums"
              required
            />
            <p className="mt-1 text-2xs text-ink-3">
              Calculates exact physical sheets deducted from paper inventory.
            </p>
          </div>
          <div>
            <label htmlFor="contract-complete-waste-sheets" className="app-label">
              Wasted Papers (Sheets) *
            </label>
            <input
              id="contract-complete-waste-sheets"
              type="number"
              min={0}
              step={1}
              value={wasteSheetsInput}
              onChange={e => setWasteSheetsInput(e.target.value)}
              className="app-input app-input-mono mt-1 text-right tabular-nums"
              required
            />
            <p className="mt-1 text-2xs text-ink-3">
              Spoiled or jammed sheets added to total paper deduction.
            </p>
          </div>
          <div>
            <label htmlFor="contract-complete-waste-pages" className="app-label">
              Wasted Printed Pages (Toner) *
            </label>
            <input
              id="contract-complete-waste-pages"
              type="number"
              min={0}
              step={1}
              value={wastePagesInput}
              onChange={e => setWastePagesInput(e.target.value)}
              className="app-input app-input-mono mt-1 text-right tabular-nums"
              required
            />
            <p className="mt-1 text-2xs text-ink-3">
              Spoiled printed impressions added to total toner deduction.
            </p>
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="deduction-exam-note" className="app-label">
            Production &amp; Wastage Notes (optional)
          </label>
          <textarea
            id="deduction-exam-note"
            value={examBatchNote}
            onChange={e => setExamBatchNote(e.target.value)}
            placeholder="e.g. Press counter verified; booklets sealed and handed over."
            rows={2}
            className="app-input resize-none py-2"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
          <div className="rounded-xl border border-hairline bg-paper-subtle p-3.5 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-2xs font-semibold uppercase tracking-wider text-ink-3">
              Paper Inventory Deduction
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-ink-heading">
              {preview.totalSheets.toLocaleString()} sheets
            </div>
            <div className="mt-1 space-y-0.5 font-mono text-2xs text-ink-3">
              <div>Item: {paperItem ? paperItem.name : 'Not linked (usage tracked)'}</div>
              <div>Good: {preview.goodSheets.toLocaleString()} sh ({preview.sheetsPerLearner} × {copies})</div>
              <div>Wastage: +{preview.wasteSheets.toLocaleString()} sh</div>
              <div className="font-semibold text-warning">Cost: {formatCurrency(preview.estPaperCost, currency)}</div>
            </div>
          </div>

          <div className="rounded-xl border border-hairline bg-paper-subtle p-3.5 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-2xs font-semibold uppercase tracking-wider text-ink-3">
              Toner Inventory Deduction
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-ink-heading">
              {preview.totalPrintedPages.toLocaleString()} pages
            </div>
            <div className="mt-1 space-y-0.5 font-mono text-2xs text-ink-3">
              <div>Item: {tonerItem ? tonerItem.name : 'Not linked (usage tracked)'}</div>
              <div>Good: {preview.goodPages.toLocaleString()} pp ({preview.pagesPerLearner} × {copies})</div>
              <div>Wastage: +{preview.wastePages.toLocaleString()} pp</div>
              <div className="font-semibold text-warning">Cost: {formatCurrency(preview.estTonerCost, currency)}</div>
            </div>
          </div>

          <div className="rounded-xl border border-success/30 bg-success/5 p-3.5 dark:border-success/20 dark:bg-success/10">
            <div className="text-2xs font-semibold uppercase tracking-wider text-success">
              Retainer &amp; Wastage Summary
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-success tabular-nums">
              -{formatCurrency(target.milestone.agreedAmount, currency)}
            </div>
            <div className="mt-1 space-y-0.5 font-mono text-2xs text-ink-2">
              <div>Waste Cost: {formatCurrency(preview.wasteCost, currency)}</div>
              <div>Total Material Cost: {formatCurrency(preview.totalMatCost, currency)}</div>
              <div className="font-semibold text-success">
                Est. Profit: {formatCurrency(preview.estProfit, currency)} ({preview.estMarginPct.toFixed(1)}% margin)
              </div>
            </div>
          </div>
        </div>

        <div className="text-2xs text-ink-3">
          Deducts paper &amp; toner from inventory, recognises unearned contract revenue, and issues a Completion Receipt (no invoice).
        </div>

        <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-3 dark:border-white/10">
          <span className="modal-status">Generates Completion Receipt (CR)</span>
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
              {busy ? 'Completing Production…' : 'Confirm & Complete Production'}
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
