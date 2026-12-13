import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { Account, PrintingContract, ContractAssessmentMilestone } from '../../types/accounting';
import { formatCurrency } from '../../utils/currency';
import { appDialog } from '../../design-system';
import { printingApi } from '../../services/printingApi';
import {
  DollarSign,
  Wallet,
  History,
  TrendingUp,
  Plus,
  Trash2,
  FileText,
  CheckCircle2,
  Clock,
  Landmark,
  Save,
  Ban,
} from 'lucide-react';
import {
  ModalFrame,
  Field,
  Btn,
  inputCls,
  inputClsModal,
  useStableIdempotencyKey,
  mutationErrorMessage,
} from './ContractModalShared';
import { MobileRecordCard, StatusBadge } from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

/* ---------------------------------------------------------------- Amend */
export const AmendContractModal: React.FC<{ contract: PrintingContract; onClose: () => void }> = ({
  contract,
  onClose,
}) => {
  const { amendPrintingContract, triggerShortcutNotice } = useAccounting();
  const [title, setTitle] = useState(contract.title);
  const [academicYear, setAcademicYear] = useState(contract.academicYear);
  const [startDate, setStartDate] = useState(contract.startDate);
  const [endDate, setEndDate] = useState(contract.endDate);
  const [notes, setNotes] = useState(contract.notes || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idem = useStableIdempotencyKey(`contract-amend-${contract.id}`);

  const submit = async () => {
    if (busy) return;
    if (startDate && endDate && endDate < startDate) {
      setError('End date must be on or after the start date.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await amendPrintingContract(
        contract.id,
        {
          title: title.trim() || contract.title,
          academicYear: academicYear.trim() || contract.academicYear,
          startDate,
          endDate,
          notes,
        },
        idem.get()
      );
      idem.clear();
      triggerShortcutNotice(`Amended ${contract.contractNumber}`);
      onClose();
    } catch (e: any) {
      setError(mutationErrorMessage(e, 'Could not amend the contract'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title="Amend Contract"
      subtitle={`${contract.contractNumber} · ${contract.title}`}
      icon={<FileText className="h-4 w-4 text-warning" />}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Btn>
          <Btn variant="primary" onClick={submit} disabled={busy}>
            <span className="inline-flex items-center gap-1.5">
              <Save className="h-3.5 w-3.5" /> {busy ? 'Saving…' : 'Save Changes'}
            </span>
          </Btn>
        </>
      }
    >
      <div className="space-y-4">
        {error && (
          <p role="alert" className="text-body font-semibold text-danger">
            {error}
          </p>
        )}
        <Field label="Agreement Title">
          <input value={title} onChange={e => setTitle(e.target.value)} className={inputCls} required />
        </Field>
        <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
          <Field label="Academic Year">
            <input value={academicYear} onChange={e => setAcademicYear(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Start Date">
            <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className={inputCls} required />
          </Field>
        </div>
        <Field label="End Date">
          <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className={inputCls} required />
        </Field>
        <Field label="Notes / Conditions">
          <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3} className={`${inputCls} resize-none`} />
        </Field>
      </div>
    </ModalFrame>
  );
};

/* -------------------------------------------------------- Add Assessment */
export const AddAssessmentModal: React.FC<{ contract: PrintingContract; onClose: () => void }> = ({
  contract,
  onClose,
}) => {
  const { addContractAssessment, triggerShortcutNotice, inventoryItems, getRawUsageUnitCost, companyProfile } =
    useAccounting();
  const currency = companyProfile.currency || 'K';
  const rawMaterials = inventoryItems.filter(i => i.type === 'raw_material');
  // First free slot in 1..5, not length + 1 (G-26: removing #3 must let #3 be reused).
  const usedNumbers = new Set((contract.assessments || []).map(a => a.assessmentNumber));
  const nextNumber = [1, 2, 3, 4, 5].find(n => !usedNumbers.has(n)) ?? 0;
  // Amount still assignable before the prepaid total is exhausted (G-26).
  const allocatedSoFar = (contract.assessments || []).reduce((s, a) => s + (Number(a.agreedAmount) || 0), 0);
  const remainingAllocatable = Math.max(0, (Number(contract.totalPrepaidAmount) || 0) - allocatedSoFar);
  const [label, setLabel] = useState(`Assessment ${nextNumber}`);
  const [scheduledDate, setScheduledDate] = useState(new Date().toISOString().slice(0, 10));
  const [agreedAmount, setAgreedAmount] = useState('0');
  const [rawPaperItemId, setRawPaperItemId] = useState<string>(rawMaterials?.[0]?.id || '');
  const [rawTonerItemId, setRawTonerItemId] = useState<string>(rawMaterials?.[1]?.id || rawMaterials?.[0]?.id || '');
  const [estimatedSheets, setEstimatedSheets] = useState('0');
  const [estimatedImpressions, setEstimatedImpressions] = useState('0');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idem = useStableIdempotencyKey(`contract-add-assessment-${contract.id}`);

  const paperCost = (Number(estimatedSheets) || 0) * getRawUsageUnitCost(rawPaperItemId);
  const tonerCost = (Number(estimatedImpressions) || 0) * getRawUsageUnitCost(rawTonerItemId);
  const totalCost = paperCost + tonerCost;
  const profit = (Number(agreedAmount) || 0) - totalCost;

  const submit = async () => {
    if (busy) return;
    if (!label.trim()) {
      setError('An assessment label is required.');
      return;
    }
    if (nextNumber === 0) {
      setError('All five assessment slots are already in use.');
      return;
    }
    const amount = Number(agreedAmount) || 0;
    if (!(amount > 0)) {
      setError('Enter an agreed amount greater than zero.');
      return;
    }
    if (amount > remainingAllocatable) {
      setError(
        `Amount exceeds the ${remainingAllocatable.toFixed(2)} still allocatable against the prepaid total.`
      );
      return;
    }
    const milestone: ContractAssessmentMilestone = {
      assessmentNumber: nextNumber,
      label: label.trim(),
      scheduledDate,
      agreedAmount: amount,
      rawPaperItemId: rawPaperItemId || undefined,
      rawTonerItemId: rawTonerItemId || undefined,
      estimatedSheets: Number(estimatedSheets) || 0,
      estimatedImpressions: Number(estimatedImpressions) || 0,
      paperCost,
      tonerCost,
      totalCost,
      profit,
      status: 'pending',
    };
    setBusy(true);
    setError(null);
    try {
      await addContractAssessment(contract.id, milestone, idem.get());
      idem.clear();
      triggerShortcutNotice(`Added assessment #${nextNumber} to ${contract.contractNumber}`);
      onClose();
    } catch (e: any) {
      setError(mutationErrorMessage(e, 'Could not add the assessment'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title="Add Assessment"
      subtitle={`Assessment #${nextNumber} on ${contract.contractNumber}`}
      icon={<Plus className="h-4 w-4 text-success" />}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Btn>
          <Btn variant="success" onClick={submit} disabled={busy}>
            {busy ? 'Adding…' : 'Add Assessment'}
          </Btn>
        </>
      }
    >
      <div className="space-y-4">
        {error && (
          <p role="alert" className="text-body font-semibold text-danger">
            {error}
          </p>
        )}
        <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
          <Field label="Assessment Label">
            <input value={label} onChange={e => setLabel(e.target.value)} className={inputCls} required />
          </Field>
          <Field label="Scheduled Date">
            <input type="date" value={scheduledDate} onChange={e => setScheduledDate(e.target.value)} className={inputCls} required />
          </Field>
        </div>
        <Field label={`Agreed Amount (max ${remainingAllocatable.toFixed(2)} allocatable)`}>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            max={remainingAllocatable}
            step="0.01"
            value={agreedAmount}
            onChange={e => setAgreedAmount(e.target.value)}
            className={`${inputCls} text-right font-mono font-bold`}
          />
        </Field>
        {Number(agreedAmount) > remainingAllocatable && (
          <p className="text-body text-danger">
            Amount exceeds the {remainingAllocatable.toFixed(2)} still allocatable against the prepaid total.
          </p>
        )}
        <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
          <Field label="Paper Raw Material">
            <select value={rawPaperItemId} onChange={e => setRawPaperItemId(e.target.value)} className={inputCls}>
              {(rawMaterials || []).map((rm: any) => (
                <option key={rm.id} value={rm.id}>
                  {rm.sku} · {rm.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Estimated Sheets">
            <input type="number" min="0" value={estimatedSheets} onChange={e => setEstimatedSheets(e.target.value)} className={`${inputCls} text-right font-mono`} />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
          <Field label="Toner Raw Material">
            <select value={rawTonerItemId} onChange={e => setRawTonerItemId(e.target.value)} className={inputCls}>
              {(rawMaterials || []).map((rm: any) => (
                <option key={rm.id} value={rm.id}>
                  {rm.sku} · {rm.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Estimated Impressions">
            <input type="number" min="0" value={estimatedImpressions} onChange={e => setEstimatedImpressions(e.target.value)} className={`${inputCls} text-right font-mono`} />
          </Field>
        </div>
        <div className="space-y-1 rounded-lg border border-hairline bg-paper-subtle p-3 font-mono bg-paper-inset">
          <div className="flex justify-between">
            <span className="font-sans text-ink-3">Paper + Toner Cost:</span>
            <span className="font-bold text-warning">{formatCurrency(totalCost, currency)}</span>
          </div>
          <div className="flex justify-between">
            <span className="font-sans text-ink-3">Agreed Amount:</span>
            <span className="font-bold">{formatCurrency(Number(agreedAmount) || 0, currency)}</span>
          </div>
          <div className="flex justify-between border-t border-hairline pt-1 font-bold text-success">
            <span className="font-sans">Calculated Profit:</span>
            <span>{formatCurrency(profit, currency)}</span>
          </div>
        </div>
      </div>
    </ModalFrame>
  );
};

/* ----------------------------------------------------- Remove Assessment */
export const RemoveAssessmentModal: React.FC<{ contract: PrintingContract; onClose: () => void }> = ({
  contract,
  onClose,
}) => {
  const { removeContractAssessment, triggerShortcutNotice, companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const pending = (contract.assessments || []).filter(a => a.status === 'pending');
  const [selected, setSelected] = useState<string>(pending[0]?.assessmentNumber?.toString() || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idem = useStableIdempotencyKey(`contract-remove-assessment-${contract.id}`);

  const submit = async () => {
    const num = Number(selected);
    if (!num || busy) return;
    setBusy(true);
    setError(null);
    try {
      await removeContractAssessment(contract.id, num, idem.get());
      idem.clear();
      triggerShortcutNotice(`Removed assessment #${num} from ${contract.contractNumber}`);
      onClose();
    } catch (e: any) {
      setError(mutationErrorMessage(e, 'Could not remove the assessment'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title="Remove Eligible Assessment"
      subtitle={`Only pending assessments on ${contract.contractNumber} can be removed`}
      icon={<Trash2 className="h-4 w-4 text-danger" />}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Btn>
          <Btn variant="danger" onClick={submit} disabled={busy || !selected}>
            {busy ? 'Removing…' : 'Remove Assessment'}
          </Btn>
        </>
      }
    >
      {pending.length === 0 ? (
        <div className="rounded-lg border border-hairline bg-paper-subtle p-4 text-center text-ink-3 bg-paper-inset">
          No eligible (pending) assessments to remove.
        </div>
      ) : (
        <div className="space-y-3">
          <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-2xs text-warning dark:bg-warning/10">
            Removing an assessment reduces the agreed assessment count. Completed/deducted assessments cannot be removed.
          </div>
          {error && (
            <p role="alert" className="text-body font-semibold text-danger">
              {error}
            </p>
          )}
          <Field label="Select Assessment to Remove">
            <select value={selected} onChange={e => setSelected(e.target.value)} className={inputCls}>
              {pending.map(a => (
                <option key={a.assessmentNumber} value={a.assessmentNumber}>
                  #{a.assessmentNumber} — {a.label} ({formatCurrency(a.agreedAmount, currency)})
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
    </ModalFrame>
  );
};

/* --------------------------------------------------------- Info (read) */
type InfoMode = 'financials' | 'wallet' | 'history' | 'progress';

export const ContractInfoModal: React.FC<{
  mode: InfoMode;
  contract: PrintingContract;
  onClose: () => void;
}> = ({ mode, contract, onClose }) => {
  const { customers, bankTransactions, getAssessmentActualStats, companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const school = customers.find(c => c.id === contract.schoolCustomerId);
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;

  const [walletTx, setWalletTx] = useState<any[] | null>(null);
  const [walletLoading, setWalletLoading] = useState(false);

  const localTx = useMemo(
    () => (bankTransactions || []).filter((t: any) => t.refNumber === contract.contractNumber),
    [bankTransactions, contract.contractNumber]
  );

  useEffect(() => {
    if (mode !== 'wallet') return;
    let cancelled = false;
    if (contract.backendId) {
      setWalletLoading(true);
      setWalletTx(null);
      printingApi
        .getContractWalletTransactions(contract.backendId)
        .then(txs => {
          if (!cancelled) setWalletTx(txs);
        })
        .catch(() => {
          if (!cancelled) setWalletTx(null);
        })
        .finally(() => {
          if (!cancelled) setWalletLoading(false);
        });
    } else {
      setWalletTx(null);
    }
    return () => {
      cancelled = true;
    };
  }, [mode, contract]);

  const deducted = contract.totalPrepaidAmount - contract.remainingBalance;
  const progressPct =
    contract.totalPrepaidAmount > 0
      ? Math.min(100, Math.round((deducted / contract.totalPrepaidAmount) * 100))
      : 0;

  const titleMap: Record<InfoMode, string> = {
    financials: 'Contract Financials',
    wallet: 'Wallet Transactions',
    history: 'Contract History',
    progress: 'Production Progress',
  };
  const iconMap: Record<InfoMode, React.ReactNode> = {
    financials: <DollarSign className="h-4 w-4 text-success" />,
    wallet: <Wallet className="h-4 w-4 text-brand-400" />,
    history: <History className="h-4 w-4 text-brand-400" />,
    progress: <TrendingUp className="h-4 w-4 text-brand-400" />,
  };

  const historyEvents = useMemo(() => {
    const ev: Array<{ date: string; label: string; detail?: string; tone: string }> = [];
    ev.push({
      date: contract.startDate,
      label: 'Contract created',
      detail: `Prepaid retainer ${formatCurrency(contract.totalPrepaidAmount, currency)} recorded · ${contract.totalAssessments} assessments`,
      tone: 'blue',
    });
    (contract.assessments || []).forEach(a => {
      ev.push({
        date: a.scheduledDate,
        label: `Assessment #${a.assessmentNumber}: ${a.label}`,
        detail: `Scheduled · agreed ${formatCurrency(a.agreedAmount, currency)}`,
        tone: 'slate',
      });
      if (a.status === 'completed') {
        ev.push({
          date: a.completedDate || a.scheduledDate,
          label: `Assessment #${a.assessmentNumber} completed & deducted`,
          detail: `${formatCurrency(a.agreedAmount, currency)} deducted${a.examBatchNote ? ` · ${a.examBatchNote}` : ''}`,
          tone: 'green',
        });
      }
    });
    if (contract.status === 'cancelled') {
      ev.push({
        date: contract.endDate,
        label: 'Contract cancelled',
        detail: contract.notes || 'Cancelled from contract register',
        tone: 'red',
      });
    }
    if (contract.status === 'exhausted') {
      ev.push({ date: contract.endDate, label: 'Contract exhausted', detail: 'All assessments completed & deducted', tone: 'amber' });
    }
    return ev.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }, [contract, currency]);

  const toneCls: Record<string, string> = {
    blue: 'bg-brand-500',
    slate: 'bg-ink-4',
    green: 'bg-success',
    red: 'bg-danger',
    amber: 'bg-warning',
  };

  return (
    <ModalFrame
      title={titleMap[mode]}
      subtitle={`${contract.contractNumber} · ${school?.companyName || ''}`}
      icon={iconMap[mode]}
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <Btn variant="ghost" onClick={onClose}>
          Close
        </Btn>
      }
    >
      {mode === 'financials' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
            <div className="rounded-lg border border-hairline bg-paper-subtle p-3 bg-paper-inset">
              <div className="text-2xs font-bold uppercase text-ink-3">Prepaid</div>
              <div className="mt-1 font-mono text-base font-bold text-ink-heading">
                {formatCurrency(contract.totalPrepaidAmount, currency)}
              </div>
            </div>
            <div className="rounded-lg border border-hairline bg-paper-subtle p-3 bg-paper-inset">
              <div className="text-2xs font-bold uppercase text-ink-3">Deducted</div>
              <div className="mt-1 font-mono text-base font-bold text-brand-600 text-brand-400">
                {formatCurrency(deducted, currency)}
              </div>
            </div>
            <div className="rounded-lg border border-hairline bg-paper-subtle p-3 bg-paper-inset">
              <div className="text-2xs font-bold uppercase text-ink-3">Remaining</div>
              <div className="mt-1 font-mono text-base font-bold text-success">
                {formatCurrency(contract.remainingBalance, currency)}
              </div>
            </div>
          </div>
          <div>
            <div className="mb-1.5 flex justify-between text-2xs text-ink-2 text-ink-3">
              <span>
                Assessments completed: {contract.completedAssessments} of {contract.totalAssessments}
              </span>
              <span className="font-mono">{progressPct}% consumed</span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded bg-paper-inset">
              <div className="h-full bg-success transition-all" style={{ width: `${progressPct}%` }} />
            </div>
          </div>
          <div className="rounded-lg border border-hairline p-3">
            <div className="mb-1 flex items-center gap-1.5 text-2xs font-bold uppercase text-ink-3">
              <Landmark className="h-3.5 w-3.5" /> General Ledger Accounts
            </div>
            <div className="space-y-1 font-mono text-2xs">
              <div className="flex justify-between">
                <span className="text-ink-3">#{contract.liabilityAccountId ?? 2250} Unearned Contract Revenue</span>
                <span>{formatCurrency(contract.remainingBalance, currency)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-3">Income (Printing Sales)</span>
                <span className="text-success">{formatCurrency(deducted, currency)}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {mode === 'wallet' && (
        <div>
          {walletLoading ? (
            <div className="py-8 text-center text-ink-3">Loading transactions…</div>
          ) : (() => {
              const txs =
                walletTx !== null
                  ? walletTx
                  : localTx.map((t: any) => ({
                      id: String(t.id),
                      date: t.date,
                      type: t.type,
                      payee: t.payee,
                      refNumber: t.refNumber,
                      memo: t.memo,
                      amount: Number(t.amount) || 0,
                      accountName: undefined,
                    }));
              if (txs.length === 0) {
                return (
                  <div className="rounded-lg border border-hairline bg-paper-subtle p-6 text-center text-ink-3 bg-paper-inset">
                    No wallet transactions recorded against {contract.contractNumber}.
                  </div>
                );
              }
              let running = contract.totalPrepaidAmount;
              const rowsWithBalance = txs.map((t: any) => {
                const isDeposit = String(t.type || '').toLowerCase().includes('deposit') || Number(t.amount) > 0;
                running += isDeposit ? Number(t.amount || 0) : -Math.abs(Number(t.amount || 0));
                return { t, isDeposit, balance: running };
              });
              if (isMobileLayout) {
                return (
                  <div className="record-card-list">
                    {rowsWithBalance.map(({ t, isDeposit, balance }) => (
                      <MobileRecordCard
                        key={t.id}
                        title={t.payee || t.memo || t.type}
                        subtitle={t.date}
                        amount={`${isDeposit ? '+' : '−'}${formatCurrency(Number(t.amount || 0), currency)}`}
                        fields={[
                          { label: 'Balance', value: formatCurrency(balance, currency), mono: true },
                          ...(t.memo ? [{ label: 'Memo', value: t.memo, fullWidth: true }] : []),
                        ]}
                      />
                    ))}
                  </div>
                );
              }
              return (
                <div className="overflow-hidden rounded-lg border border-hairline">
                  <table className="w-full text-left text-2xs">
                    <thead className="bg-paper-subtle text-2xs font-bold uppercase text-ink-3 bg-paper-inset">
                      <tr>
                        <th className="px-3 py-2">Date</th>
                        <th className="px-3 py-2">Details</th>
                        <th className="px-3 py-2 text-right">Amount</th>
                        <th className="px-3 py-2 text-right">Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-hairline font-mono">
                      {rowsWithBalance.map(({ t, isDeposit, balance }) => (
                          <tr key={t.id}>
                            <td className="whitespace-nowrap px-3 py-2">{t.date}</td>
                            <td className="px-3 py-2 font-sans">
                              <div className="font-semibold text-ink text-ink-2">{t.payee || t.memo || t.type}</div>
                              {t.memo && <div className="text-2xs text-ink-3">{t.memo}</div>}
                            </td>
                            <td className={`px-3 py-2 text-right font-semibold ${isDeposit ? 'text-success text-success' : 'text-danger text-danger'}`}>
                              {isDeposit ? '+' : '−'}
                              {formatCurrency(Number(t.amount || 0), currency)}
                            </td>
                            <td className="px-3 py-2 text-right text-ink-2 dark:text-ink-2">{formatCurrency(balance, currency)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              );
            })()}
        </div>
      )}

      {mode === 'history' && (
        <div className="space-y-0">
          {historyEvents.map((e, i) => (
            <div key={i} className="flex gap-3">
              <div className="flex flex-col items-center">
                <span className={`mt-1 h-2.5 w-2.5 rounded-full ${toneCls[e.tone] || 'bg-ink-4'}`} />
                {i < historyEvents.length - 1 && <span className="w-px flex-1 bg-paper-inset" />}
              </div>
              <div className="pb-4">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-2xs text-ink-3">{e.date}</span>
                  <span className="text-caption font-semibold text-ink text-ink-2">{e.label}</span>
                </div>
                {e.detail && <div className="text-2xs text-ink-3">{e.detail}</div>}
              </div>
            </div>
          ))}
        </div>
      )}

      {mode === 'progress' && (
        isMobileLayout ? (
          <div className="record-card-list">
            {(contract.assessments || []).map(a => {
              const s = getAssessmentActualStats(contract.id, a.assessmentNumber);
              return (
                <MobileRecordCard
                  key={a.assessmentNumber}
                  title={`#${a.assessmentNumber} · ${a.label}`}
                  subtitle={`Scheduled ${a.scheduledDate}`}
                  badge={
                    a.status === 'completed' ? (
                      <StatusBadge tone="success">Deducted</StatusBadge>
                    ) : (
                      <StatusBadge tone="warning">Pending</StatusBadge>
                    )
                  }
                  amount={formatCurrency(s.totalCost, currency)}
                  amountLabel="Cost"
                  fields={[
                    { label: 'Jobs', value: String(s.papersCount), mono: true },
                    { label: 'Sheets', value: s.sheets.toLocaleString(), mono: true },
                    { label: 'Impressions', value: s.impressions.toLocaleString(), mono: true },
                  ]}
                />
              );
            })}
          </div>
        ) : (
        <div className="overflow-hidden rounded-lg border border-hairline">
          <table className="w-full text-left text-2xs">
            <thead className="bg-paper-subtle text-2xs font-bold uppercase text-ink-3 bg-paper-inset">
              <tr>
                <th className="px-3 py-2">Assessment</th>
                <th className="px-3 py-2 text-center">Jobs</th>
                <th className="px-3 py-2 text-right">Sheets</th>
                <th className="px-3 py-2 text-right">Impressions</th>
                <th className="px-3 py-2 text-right">Cost</th>
                <th className="px-3 py-2 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline font-mono">
              {(contract.assessments || []).map(a => {
                const s = getAssessmentActualStats(contract.id, a.assessmentNumber);
                return (
                  <tr key={a.assessmentNumber}>
                    <td className="px-3 py-2 font-sans">
                      <div className="font-semibold text-ink text-ink-2">
                        #{a.assessmentNumber} · {a.label}
                      </div>
                      <div className="text-2xs text-ink-3">Scheduled {a.scheduledDate}</div>
                    </td>
                    <td className="px-3 py-2 text-center">{s.papersCount}</td>
                    <td className="px-3 py-2 text-right">{s.sheets.toLocaleString()}</td>
                    <td className="px-3 py-2 text-right">{s.impressions.toLocaleString()}</td>
                    <td className="px-3 py-2 text-right">{formatCurrency(s.totalCost, currency)}</td>
                    <td className="px-3 py-2 text-center">
                      {a.status === 'completed' ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-success">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Deducted
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-semibold text-warning">
                          <Clock className="h-3.5 w-3.5" /> Pending
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        )
      )}
    </ModalFrame>
  );
};
