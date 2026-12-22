import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { Account, PrintingContract, ContractAssessmentMilestone } from '../../types/accounting';
import { formatCurrency } from '../../utils/currency';
import { appDialog } from '../../design-system';
import { printingApi } from '../../services/printingApi';
import { scopedTenantStorageKey } from '../../services/http';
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
import { FinancialAccountSelector } from '../common/FinancialAccountSelector';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

/* ------------------------------------------------------------------ *
 * Contract money modals: funding, activation, cancellation settlement,
 * top-up and renewal (G-03, G-04, G-18, G-21, G-22).
 * ------------------------------------------------------------------ */


export const FundContractModal: React.FC<{ contract: PrintingContract; onClose: () => void }> = ({
  contract,
  onClose,
}) => {
  const { triggerShortcutNotice, refreshFinancialData } = useAccounting();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [advances, setAdvances] = useState<any[]>([]);
  const [loadingAdvances, setLoadingAdvances] = useState(false);
  const [selectedAdvanceId, setSelectedAdvanceId] = useState<string>('');
  const [allocAmount, setAllocAmount] = useState<string>('');
  const idem = useStableIdempotencyKey(`contract-fund-${contract.backendId ?? contract.id}`);
  const required = Number(contract.totalPrepaidAmount) || 0;
  const funded = Number(contract.allocatedAmount ?? 0) || 0;
  const shortfall = Math.max(0, required - funded);
  const isLegacyWallet = contract.fundingSource === 'legacy_wallet';
  const useAdvancesUi =
    !isLegacyWallet &&
    Boolean(contract.backendId) &&
    typeof printingApi.getEligibleAdvancesForContract === 'function';

  useEffect(() => {
    if (!useAdvancesUi || !contract.backendId) return;
    let cancelled = false;
    setLoadingAdvances(true);
    printingApi
      .getEligibleAdvancesForContract(contract.backendId)
      .then((list: any[]) => {
        if (cancelled) return;
        const rows = Array.isArray(list) ? list : [];
        setAdvances(rows);
        const firstEligible = rows.find((a) => a.eligible && Number(a.refundableBalance) > 0);
        if (firstEligible) {
          setSelectedAdvanceId(String(firstEligible.id));
          setAllocAmount(Math.min(shortfall, Number(firstEligible.refundableBalance)).toFixed(2));
        } else {
          setAllocAmount(shortfall.toFixed(2));
        }
      })
      .catch((err: any) => {
        if (!cancelled) setError(mutationErrorMessage(err, 'Failed to load eligible customer advances'));
      })
      .finally(() => {
        if (!cancelled) setLoadingAdvances(false);
      });
    return () => {
      cancelled = true;
    };
  }, [useAdvancesUi, contract.backendId, shortfall]);

  const selectedAdvance = advances.find((a) => String(a.id) === selectedAdvanceId) || null;

  const submit = async () => {
    if (!contract.backendId) {
      setError('This contract is not backed by the server and cannot be funded.');
      return;
    }
    if (useAdvancesUi) {
      const amt = Number(allocAmount);
      if (!selectedAdvanceId) {
        setError('Select an eligible Customer Advance receipt to allocate.');
        return;
      }
      if (!Number.isFinite(amt) || amt <= 0) {
        setError('Enter a valid positive allocation amount.');
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      const funding = useAdvancesUi
        ? await printingApi.fundContract(contract.backendId, {
            advanceId: Number(selectedAdvanceId),
            amount: Number(allocAmount).toFixed(2),
            idempotencyKey: idem.get(),
          })
        : await printingApi.fundContract(contract.backendId, idem.get());
      idem.clear();
      await refreshFinancialData?.('printingContracts').catch(() => undefined);
      triggerShortcutNotice(
        funding?.activated
          ? `Allocated ${funding?.amount ?? required} and activated ${contract.contractNumber}`
          : `Allocated ${funding?.amount ?? required} to ${contract.contractNumber}`
      );
      onClose();
    } catch (e: any) {
      setError(mutationErrorMessage(e, 'Funding failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title={isLegacyWallet ? 'Fund Retainer from Wallet' : 'Allocate Customer Advance to Contract'}
      subtitle={`${contract.contractNumber} · required ${required.toFixed(2)} · allocated ${funded.toFixed(2)}`}
      icon={<Wallet className="h-4 w-4 text-success" />}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Btn>
          <Btn
            variant="success"
            onClick={submit}
            disabled={busy || shortfall <= 0 || loadingAdvances || (useAdvancesUi && !selectedAdvanceId)}
          >
            {busy ? 'Allocating…' : shortfall > 0 ? `Shortfall ${shortfall.toFixed(2)}` : 'Allocate Retainer'}
          </Btn>
        </>
      }
    >
      <div className="space-y-3">
        <div className="rounded-lg border border-hairline-strong bg-paper-subtle p-3 text-body border-hairline bg-paper">
          <div className="flex justify-between">
            <span className="text-ink-3">Prepaid total</span>
            <span className="font-mono font-semibold">{required.toFixed(2)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-ink-3">Already allocated</span>
            <span className="font-mono font-semibold">{funded.toFixed(2)}</span>
          </div>
          <div className="flex justify-between border-t border-hairline pt-1">
            <span className="text-ink-3">Still to allocate</span>
            <span className="font-mono font-bold text-success">{shortfall.toFixed(2)}</span>
          </div>
        </div>

        {useAdvancesUi ? (
          loadingAdvances ? (
            <p className="text-body text-ink-3">Loading customer advances…</p>
          ) : (
            <div className="space-y-2.5">
              <Field label="Customer Advance Receipt">
                <select
                  value={selectedAdvanceId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSelectedAdvanceId(id);
                    const found = advances.find((a) => String(a.id) === id);
                    if (found) {
                      setAllocAmount(Math.min(shortfall, Number(found.refundableBalance)).toFixed(2));
                    }
                  }}
                  className={inputClsModal}
                >
                  <option value="">Select customer advance…</option>
                  {advances.map((a) => (
                    <option key={a.id} value={String(a.id)} disabled={!a.eligible}>
                      {a.advanceNumber} · Avail {Number(a.refundableBalance).toFixed(2)} ({a.paymentMethod}
                      {a.sourceNumber ? ` · ${a.sourceNumber}` : ''})
                      {!a.eligible && a.ineligibilityReason ? ` — ${a.ineligibilityReason}` : ''}
                    </option>
                  ))}
                </select>
              </Field>
              {selectedAdvance && (
                <div className="rounded border border-hairline bg-paper-subtle px-3 py-2 text-2xs text-ink-3">
                  Available on <span className="font-mono font-semibold">{selectedAdvance.advanceNumber}</span>:{' '}
                  <span className="font-mono font-bold text-ink">
                    {Number(selectedAdvance.refundableBalance).toFixed(2)}
                  </span>{' '}
                  · Reclassifies GL 2320 → GL 2300
                </div>
              )}
              <Field label="Allocation Amount (supports partial funding)">
                <input
                  type="number"
                  inputMode="decimal"
                  min="0.01"
                  step="0.01"
                  max={selectedAdvance ? Math.min(shortfall, Number(selectedAdvance.refundableBalance)) : shortfall}
                  value={allocAmount}
                  onChange={(e) => setAllocAmount(e.target.value)}
                  className={`${inputClsModal} text-right font-mono font-bold`}
                />
              </Field>
            </div>
          )
        ) : (
          <p className="text-body text-ink-3">
            This moves funds into the contract retainer liability (GL 2300). Once both parties
            have signed, the contract activates automatically.
          </p>
        )}
        {error && <p role="alert" className="text-body font-semibold text-danger">{error}</p>}
      </div>
    </ModalFrame>
  );
};

export const ActivationRequestModal: React.FC<{ contract: PrintingContract; onClose: () => void }> = ({
  contract,
  onClose,
}) => {
  const { triggerShortcutNotice } = useAccounting();
  const [reason, setReason] = useState('Contract documents signed and retainer funded');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idem = useStableIdempotencyKey(`contract-activation-req-${contract.backendId ?? contract.id}`);

  const submit = async () => {
    if (!contract.backendId) {
      setError('This contract is not backed by the server.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await printingApi.requestActivation(contract.backendId, {
        reason,
        amount: contract.totalPrepaidAmount,
        idempotencyKey: idem.get(),
      });
      idem.clear();
      triggerShortcutNotice(`Activation requested for ${contract.contractNumber}`);
      onClose();
    } catch (e: any) {
      setError(mutationErrorMessage(e, 'Could not create the activation request'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title="Request Activation Approval"
      subtitle={contract.contractNumber}
      icon={<CheckCircle2 className="h-4 w-4 text-success" />}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Btn>
          <Btn variant="primary" onClick={submit} disabled={busy || !reason.trim()}>
            {busy ? 'Submitting…' : 'Submit for Approval'}
          </Btn>
        </>
      }
    >
      <div className="space-y-3">
        <div className="rounded-lg border border-success/40 bg-success/10 p-3 text-body text-success">
          Activation requires, in order: customer acceptance, wallet funding of the full retainer, and an
          approved activation request. The checklist on the contract record shows what is still missing.
        </div>
        <Field label="Reason / justification">
          <textarea
            value={reason}
            onChange={e => setReason(e.target.value)}
            rows={3}
            className={inputClsModal}
          />
        </Field>
        {error && <p role="alert" className="text-body font-semibold text-danger">{error}</p>}
      </div>
    </ModalFrame>
  );
};

export const CancelContractModal: React.FC<{ contract: PrintingContract; onClose: () => void }> = ({
  contract,
  onClose,
}) => {
  const { cancelPrintingContract, triggerShortcutNotice } = useAccounting();
  const remaining = Number(contract.remainingBalance) || 0;
  const [mode, setMode] = useState<'refund' | 'forfeit'>(remaining > 0 ? 'refund' : 'forfeit');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idem = useStableIdempotencyKey(`contract-cancel-${contract.id}`);
  const [refundBankAccountId, setRefundBankAccountId] = useState<string>('');

  const submit = async () => {
    if (!reason.trim()) {
      setError('A cancellation reason is required.');
      return;
    }
    if (remaining > 0 && mode === 'refund' && !refundBankAccountId) {
      setError('Select a Payment Method for the refund.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await cancelPrintingContract(contract.id, {
        reason: reason.trim(),
        settlementMode: remaining > 0 ? mode : 'forfeit',
        refundBankAccountId:
          mode === 'refund' && remaining > 0 ? Number(refundBankAccountId) || null : null,
        idempotencyKey: idem.get(),
      });
      idem.clear();
      triggerShortcutNotice(`Cancelled ${contract.contractNumber}`);
      onClose();
    } catch (e: any) {
      setError(mutationErrorMessage(e, 'Cancellation failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title={`Cancel ${contract.contractNumber}`}
      subtitle={remaining > 0 ? `Remaining retainer ${remaining.toFixed(2)}` : 'No balance outstanding'}
      icon={<Trash2 className="h-4 w-4 text-danger" />}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={busy}>
            Keep Contract
          </Btn>
          <Btn
            variant="danger"
            onClick={submit}
            disabled={busy || !reason.trim() || (remaining > 0 && mode === 'refund' && !refundBankAccountId)}
          >
            {busy ? 'Cancelling…' : 'Cancel Contract'}
          </Btn>
        </>
      }
    >
      <div className="space-y-3">
        {remaining > 0 ? (
          <>
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-body">
                <input
                  type="radio"
                  checked={mode === 'refund'}
                  onChange={() => setMode('refund')}
                  className="h-4 w-4"
                />
                Refund {remaining.toFixed(2)} to the school
              </label>
              <label className="flex items-center gap-2 text-body">
                <input
                  type="radio"
                  checked={mode === 'forfeit'}
                  onChange={() => setMode('forfeit')}
                  className="h-4 w-4"
                />
                Forfeit {remaining.toFixed(2)} as earned income
              </label>
            </div>
            {mode === 'refund' && (
              <Field label="Payment Method">
                <FinancialAccountSelector
                  id="cancel-refund-payment-method"
                  ariaLabel="Payment Method"
                  value={refundBankAccountId}
                  onChange={setRefundBankAccountId}
                  includeCategories={['cash', 'bank', 'mobile_money']}
                  required
                  className={inputClsModal}
                />
              </Field>
            )}
            <p className="text-body text-ink-3">
              {mode === 'refund'
                ? `Refunds ${remaining.toFixed(2)} of the remaining retainer balance.`
                : `Forfeits ${remaining.toFixed(2)} of the remaining retainer balance as earned income.`}
            </p>
          </>
        ) : (
          <p className="text-body text-ink-3">
            The retainer is fully consumed. Cancelling records the closure without a journal entry.
          </p>
        )}
        <Field label="Reason (required)">
          <textarea
            value={reason}
            onChange={e => setReason(e.target.value)}
            rows={2}
            className={inputClsModal}
          />
        </Field>
        {error && <p role="alert" className="text-body font-semibold text-danger">{error}</p>}
      </div>
    </ModalFrame>
  );
};

export const TopUpContractModal: React.FC<{ contract: PrintingContract; onClose: () => void }> = ({
  contract,
  onClose,
}) => {
  const { triggerShortcutNotice, refreshFinancialData } = useAccounting();
  const [amount, setAmount] = useState('');
  const [depositDate, setDepositDate] = useState(new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idem = useStableIdempotencyKey(`contract-topup-${contract.backendId ?? contract.id}`);
  const [bankAccountId, setBankAccountId] = useState<string>('');
  const [advances, setAdvances] = useState<any[]>([]);
  const [loadingAdvances, setLoadingAdvances] = useState(false);
  const [selectedAdvanceId, setSelectedAdvanceId] = useState<string>('');

  const isLegacyWallet = contract.fundingSource === 'legacy_wallet';
  const useAdvancesUi =
    !isLegacyWallet &&
    Boolean(contract.backendId) &&
    typeof printingApi.getEligibleAdvancesForContract === 'function';

  useEffect(() => {
    if (!useAdvancesUi || !contract.backendId) return;
    let cancelled = false;
    setLoadingAdvances(true);
    printingApi
      .getEligibleAdvancesForContract(contract.backendId)
      .then((list: any[]) => {
        if (cancelled) return;
        const rows = Array.isArray(list) ? list : [];
        setAdvances(rows);
        const firstEligible = rows.find((a) => a.eligible && Number(a.refundableBalance) > 0);
        if (firstEligible) {
          setSelectedAdvanceId(String(firstEligible.id));
        }
      })
      .catch((err: any) => {
        if (!cancelled) setError(mutationErrorMessage(err, 'Failed to load eligible customer advances'));
      })
      .finally(() => {
        if (!cancelled) setLoadingAdvances(false);
      });
    return () => {
      cancelled = true;
    };
  }, [useAdvancesUi, contract.backendId]);

  const submit = async () => {
    const value = Number(amount);
    if (!(value > 0)) {
      setError('Enter an amount greater than zero.');
      return;
    }
    if (useAdvancesUi) {
      if (!selectedAdvanceId) {
        setError('Select an eligible Customer Advance receipt for top-up.');
        return;
      }
    } else if (!bankAccountId) {
      setError('Select a Payment Method (deposit bank account).');
      return;
    }
    if (!contract.backendId) {
      setError('This contract is not backed by the server.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await printingApi.topUpContract(
        contract.backendId,
        useAdvancesUi
          ? {
              amount: value.toFixed(2),
              advanceId: Number(selectedAdvanceId),
              notes: notes.trim() || null,
              idempotencyKey: idem.get(),
            }
          : {
              amount: value.toFixed(2),
              bankAccountId: Number(bankAccountId),
              depositDate,
              notes: notes.trim() || null,
              idempotencyKey: idem.get(),
            }
      );
      idem.clear();
      await refreshFinancialData?.('printingContracts').catch(() => undefined);
      triggerShortcutNotice(`Topped up ${contract.contractNumber} by ${value.toFixed(2)}`);
      onClose();
    } catch (e: any) {
      setError(mutationErrorMessage(e, 'Top-up failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title="Top Up Retainer"
      subtitle={contract.contractNumber}
      icon={<DollarSign className="h-4 w-4 text-success" />}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Btn>
          <Btn variant="success" onClick={submit} disabled={busy || loadingAdvances}>
            {busy ? 'Posting…' : 'Post Top-Up'}
          </Btn>
        </>
      }
    >
      <div className="space-y-3">
        <div className="rounded-lg border border-hairline-strong bg-paper-subtle p-3 text-body border-hairline bg-paper">
          <div className="flex justify-between">
            <span className="text-ink-3">Current prepaid total</span>
            <span className="font-mono font-semibold">
              {(Number(contract.totalPrepaidAmount) || 0).toFixed(2)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-ink-3">Current remaining</span>
            <span className="font-mono font-semibold">
              {(Number(contract.remainingBalance) || 0).toFixed(2)}
            </span>
          </div>
        </div>
        <Field label="Amount">
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            value={amount}
            onChange={e => setAmount(e.target.value)}
            className={`${inputClsModal} text-right font-mono font-bold`}
          />
        </Field>
        {useAdvancesUi ? (
          <Field label="Customer Advance Receipt">
            <select
              value={selectedAdvanceId}
              onChange={(e) => setSelectedAdvanceId(e.target.value)}
              className={inputClsModal}
              disabled={loadingAdvances}
            >
              <option value="">Select customer advance…</option>
              {advances.map((a) => (
                <option key={a.id} value={String(a.id)} disabled={!a.eligible}>
                  {a.advanceNumber} · Avail {Number(a.refundableBalance).toFixed(2)} ({a.paymentMethod})
                  {!a.eligible && a.ineligibilityReason ? ` — ${a.ineligibilityReason}` : ''}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <>
            <Field label="Payment Method">
              <FinancialAccountSelector
                id="topup-payment-method"
                ariaLabel="Payment Method"
                value={bankAccountId}
                onChange={setBankAccountId}
                includeCategories={['cash', 'bank', 'mobile_money']}
                required
                className={inputClsModal}
              />
            </Field>
            <Field label="Deposit date">
              <input
                type="date"
                value={depositDate}
                onChange={e => setDepositDate(e.target.value)}
                className={inputClsModal}
              />
            </Field>
          </>
        )}
        <Field label="Notes">
          <input
            value={notes}
            onChange={e => setNotes(e.target.value)}
            className={inputClsModal}
            placeholder="Optional reference"
          />
        </Field>
        <p className="text-body text-ink-3">
          Adds the amount to both the prepaid total and the remaining balance without altering agreed milestones.
        </p>
        {error && <p role="alert" className="text-body font-semibold text-danger">{error}</p>}
      </div>
    </ModalFrame>
  );
};

export const RenewContractModal: React.FC<{ contract: PrintingContract; onClose: () => void }> = ({
  contract,
  onClose,
}) => {
  const { renewPrintingContract, triggerShortcutNotice } = useAccounting();
  const [depositAmount, setDepositAmount] = useState(String(Number(contract.totalPrepaidAmount) || 0));
  const [bankAccountId, setBankAccountId] = useState<string>('');
  const [startDate, setStartDate] = useState(contract.startDate);
  const [endDate, setEndDate] = useState(contract.endDate);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idem = useStableIdempotencyKey(`contract-renew-${contract.id}`);

  const submit = async () => {
    const amount = Number(depositAmount);
    if (!(amount > 0)) {
      setError('A deposit amount greater than zero is required to renew.');
      return;
    }
    if (!bankAccountId) {
      setError('Select a Payment Method for the renewal deposit.');
      return;
    }
    if (endDate < startDate) {
      setError('End date cannot be earlier than the start date.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await renewPrintingContract(contract.id, {
        amount,
        bankAccountId: Number(bankAccountId),
        startDate,
        endDate,
        idempotencyKey: idem.get(),
      });
      idem.clear();
      triggerShortcutNotice(`Created renewal draft for ${contract.contractNumber}`);
      onClose();
    } catch (e: any) {
      setError(mutationErrorMessage(e, 'Renewal failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title="Renew Contract"
      subtitle={`Successor to ${contract.contractNumber}`}
      icon={<FileText className="h-4 w-4 text-brand-400" />}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Btn>
          <Btn variant="primary" onClick={submit} disabled={busy || !bankAccountId}>
            {busy ? 'Creating…' : 'Create Renewal Draft'}
          </Btn>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="New deposit amount">
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            value={depositAmount}
            onChange={e => setDepositAmount(e.target.value)}
            className={`${inputClsModal} text-right font-mono font-bold`}
          />
        </Field>
        <Field label="Payment Method">
          <FinancialAccountSelector
            id="renew-payment-method"
            ariaLabel="Payment Method"
            value={bankAccountId}
            onChange={setBankAccountId}
            includeCategories={['cash', 'bank', 'mobile_money']}
            required
            className={inputClsModal}
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
          <Field label="New start date">
            <input
              type="date"
              value={startDate}
              onChange={e => setStartDate(e.target.value)}
              className={inputClsModal}
            />
          </Field>
          <Field label="New end date">
            <input
              type="date"
              value={endDate}
              onChange={e => setEndDate(e.target.value)}
              className={inputClsModal}
            />
          </Field>
        </div>
        <p className="text-body text-ink-3">
          A renewal is a new agreement: it needs a real new deposit and produces a new draft contract. The
          original contract is left unchanged.
        </p>
        {error && <p role="alert" className="text-body font-semibold text-danger">{error}</p>}
      </div>
    </ModalFrame>
  );
};

/* --------------------------------------------------------- Amendments */
export const AmendmentsModal: React.FC<{
  contract: PrintingContract;
  onClose: () => void;
}> = ({ contract, onClose }) => {
  const { listContractAmendments, approveContractAmendment, rejectContractAmendment, triggerShortcutNotice } =
    useAccounting();
  const { hasPermission } = useAuth();
  const canDecide = hasPermission('approvals:decide');
  const [amendments, setAmendments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const decideKeys = useRef<Map<string, string>>(new Map());
  const keyForDecision = (amendmentId: number, approve: boolean) => {
    const cacheKey = `${amendmentId}:${approve ? 'approve' : 'reject'}`;
    const existing = decideKeys.current.get(cacheKey);
    if (existing) return existing;
    const key = `contract-amendment-${contract.id}-${cacheKey}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    decideKeys.current.set(cacheKey, key);
    return key;
  };

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const list = await listContractAmendments(contract.id);
        if (alive) setAmendments(list);
      } catch (e: any) {
        if (alive) setError(mutationErrorMessage(e, 'Could not load amendments'));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [contract.id, listContractAmendments]);

  const decide = async (amendmentId: number, approve: boolean) => {
    if (busyId !== null) return;
    if (approve) {
      const confirmed = await appDialog.confirm({
        title: `Approve amendment #${amendmentId}?`,
        message:
          'Approving applies this amendment to the contract immediately. This cannot be undone from here — a further amendment would be needed to reverse it.',
        confirmLabel: 'Approve amendment',
        destructive: true,
      });
      if (!confirmed) return;
    }
    setBusyId(amendmentId);
    setError(null);
    try {
      if (approve) {
        await approveContractAmendment(contract.id, amendmentId, null, keyForDecision(amendmentId, true));
        decideKeys.current.delete(`${amendmentId}:approve`);
        triggerShortcutNotice(`Approved amendment #${amendmentId}`);
      } else {
        await rejectContractAmendment(contract.id, amendmentId, null, keyForDecision(amendmentId, false));
        decideKeys.current.delete(`${amendmentId}:reject`);
        triggerShortcutNotice(`Rejected amendment #${amendmentId}`);
      }
      const list = await listContractAmendments(contract.id);
      setAmendments(list);
    } catch (e: any) {
      setError(mutationErrorMessage(e, 'Could not decide the amendment'));
    } finally {
      setBusyId(null);
    }
  };

  const statusCls: Record<string, string> = {
    pending: 'text-warning',
    approved: 'text-success',
    rejected: 'text-danger',
  };

  return (
    <ModalFrame
      title="Contract Amendments"
      subtitle={`${contract.contractNumber} · request → approve`}
      icon={<History className="h-4 w-4 text-warning" />}
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <Btn variant="ghost" onClick={onClose}>
          Close
        </Btn>
      }
    >
      <div className="space-y-3">
        {loading ? (
          <p className="text-body text-ink-3">Loading amendments…</p>
        ) : amendments.length === 0 ? (
          <p className="text-body text-ink-3">No amendments have been raised for this contract.</p>
        ) : (
          <ul className="space-y-2">
            {amendments.map((a: any) => (
              <li
                key={a.id}
                className="rounded-lg border border-hairline p-3"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-2xs text-ink-3">
                    #{a.id} · {a.amendmentType || a.type || 'amendment'}
                  </span>
                  <span className={`text-2xs font-bold ${statusCls[a.status] || 'text-ink-3'}`}>
                    {a.status}
                  </span>
                </div>
                {a.description && (
                  <p className="mt-1 text-body text-ink-2 dark:text-ink-2">{a.description}</p>
                )}
                {a.status === 'pending' && canDecide && (
                  <div className="mt-2 flex gap-2">
                    <Btn
                      variant="success"
                      onClick={() => decide(a.id, true)}
                      disabled={busyId === a.id}
                    >
                      Approve
                    </Btn>
                    <Btn
                      variant="danger"
                      onClick={() => decide(a.id, false)}
                      disabled={busyId === a.id}
                    >
                      Reject
                    </Btn>
                  </div>
                )}
                {a.status === 'pending' && !canDecide && (
                  <p className="mt-1 text-2xs text-ink-3">
                    Awaiting approval by an authorised approver.
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        {error && <p role="alert" className="text-body font-semibold text-danger">{error}</p>}
      </div>
    </ModalFrame>
  );
};

/* -------------------------------------------------------------- Void */
export const VoidContractModal: React.FC<{
  contract: PrintingContract;
  onClose: () => void;
}> = ({ contract, onClose }) => {
  const { voidPrintingContract, triggerShortcutNotice } = useAccounting();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idem = useStableIdempotencyKey(`contract-void-${contract.id}`);

  const submit = async () => {
    if (!reason.trim()) {
      setError('A void reason is required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await voidPrintingContract(contract.id, reason.trim(), idem.get());
      idem.clear();
      triggerShortcutNotice(`Voided ${contract.contractNumber}; retainer returned to wallet`);
      onClose();
    } catch (e: any) {
      setError(mutationErrorMessage(e, 'Could not void the contract'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title="Void Contract"
      subtitle={`${contract.contractNumber} · ${contract.title}`}
      icon={<Ban className="h-4 w-4 text-danger" />}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Btn>
          <Btn variant="danger" onClick={submit} disabled={busy || !reason.trim()}>
            {busy ? 'Voiding…' : 'Void Contract'}
          </Btn>
        </>
      }
    >
      <div className="space-y-3">
        <div className="rounded-lg border border-danger/40 bg-danger/10 p-3 text-body text-danger">
          Voiding is a compensating reversal for a contract raised in error. Any unallocated retainer is
          returned to the customer wallet (no bank refund, no forfeiture). A contract with completed
          assessments cannot be voided — cancel it instead. This action is terminal.
        </div>
        <Field label="Void reason">
          <textarea
            value={reason}
            onChange={e => setReason(e.target.value)}
            rows={3}
            placeholder="e.g. Raised in error — duplicate of PC-2026-0001"
            className={inputClsModal}
          />
        </Field>
        {error && <p role="alert" className="text-body font-semibold text-danger">{error}</p>}
      </div>
    </ModalFrame>
  );
};
export const RecordAcceptanceModal: React.FC<{
  contract: PrintingContract;
  onClose: () => void;
}> = ({ contract, onClose }) => {
  const { recordContractAcceptance, triggerShortcutNotice } = useAccounting();
  const [method, setMethod] = useState<'drawn' | 'otp' | 'upload'>('upload');
  const [signerName, setSignerName] = useState('');
  const [signerEmail, setSignerEmail] = useState('');
  const [signerPhone, setSignerPhone] = useState('');
  const [documentVersion, setDocumentVersion] = useState('1.0');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idem = useStableIdempotencyKey(`contract-acceptance-${contract.id}`);

  const submit = async () => {
    if (!signerName.trim() || !documentVersion.trim()) {
      setError('Signer name and document version are required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await recordContractAcceptance(contract.id, {
        method,
        signerName: signerName.trim(),
        signerEmail: signerEmail.trim() || null,
        signerPhone: signerPhone.trim() || null,
        documentVersion: documentVersion.trim(),
        otpVerified: method === 'otp' ? true : undefined,
        outcome: 'accepted',
        idempotencyKey: idem.get(),
      });
      idem.clear();
      triggerShortcutNotice(`Recorded customer acceptance for ${contract.contractNumber}`);
      onClose();
    } catch (e: any) {
      setError(mutationErrorMessage(e, 'Could not record acceptance'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title="Record Customer Acceptance"
      subtitle={`${contract.contractNumber} · ${contract.title}`}
      icon={<CheckCircle2 className="h-4 w-4 text-success" />}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Btn>
          <Btn variant="success" onClick={submit} disabled={busy}>
            {busy ? 'Recording…' : 'Record Acceptance'}
          </Btn>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
          <Field label="Acceptance method">
            <select
              value={method}
              onChange={e => setMethod(e.target.value as 'drawn' | 'otp' | 'upload')}
              className={inputClsModal}
            >
              <option value="upload">Signed file upload</option>
              <option value="drawn">Drawn signature</option>
              <option value="otp">OTP verified</option>
            </select>
          </Field>
          <Field label="Document version">
            <input
              value={documentVersion}
              onChange={e => setDocumentVersion(e.target.value)}
              className={inputClsModal}
            />
          </Field>
        </div>
        <Field label="Signer name">
          <input
            value={signerName}
            onChange={e => setSignerName(e.target.value)}
            placeholder="e.g. School Bursar"
            className={inputClsModal}
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
          <Field label="Signer email (optional)">
            <input
              type="email"
              inputMode="email"
              autoComplete="email"
              value={signerEmail}
              onChange={e => setSignerEmail(e.target.value)}
              className={inputClsModal}
            />
          </Field>
          <Field label="Signer phone (optional)">
            <input
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={signerPhone}
              onChange={e => setSignerPhone(e.target.value)}
              className={inputClsModal}
            />
          </Field>
        </div>
        {error && <p role="alert" className="text-body font-semibold text-danger">{error}</p>}
      </div>
    </ModalFrame>
  );
};

/* ---------------------------------------------------- Signing ceremony */
export const SignContractModal: React.FC<{
  contract: PrintingContract;
  onClose: () => void;
}> = ({ contract, onClose }) => {
  const {
    listContractSignatures,
    recordContractSignature,
    activatePrintingContract,
    refreshFinancialData,
    masterSettings,
    companyProfile,
    printingContracts,
    triggerShortcutNotice,
  } = useAccounting() as any;
  const [signatures, setSignatures] = useState<any[]>([]);
  const [signerName, setSignerName] = useState('');
  const [method, setMethod] = useState<'settings' | 'typed' | 'drawn' | 'upload'>('typed');
  const [busy, setBusy] = useState(false);
  const [activating, setActivating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activationBlocker, setActivationBlocker] = useState<string | null>(null);
  const [activatedNow, setActivatedNow] = useState(false);
  const idem = useStableIdempotencyKey(`contract-sign-${contract.id}`);
  const activateIdem = useStableIdempotencyKey(`contract-activate-${contract.id}`);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const methodTouchedRef = useRef(false);
  const [hasDrawn, setHasDrawn] = useState(false);
  const [uploadDataUrl, setUploadDataUrl] = useState<string | null>(null);
  const [uploadFileName, setUploadFileName] = useState('');

  const liveContract: PrintingContract =
    printingContracts?.find((c: PrintingContract) => c.id === contract.id) || contract;
  const isFunded =
    Number(liveContract.allocatedAmount ?? 0) >= Number(liveContract.totalPrepaidAmount ?? 0) &&
    Number(liveContract.totalPrepaidAmount ?? 0) > 0;
  const effectiveStatus = activatedNow ? 'active' : liveContract.status;

  const settingsSignature = useMemo(() => {
    const fromMaster = masterSettings?.appearance?.signatureBase64;
    if (typeof fromMaster === 'string') return fromMaster.trim();
    if (masterSettings === null && typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      try {
        const raw =
          localStorage.getItem(scopedTenantStorageKey('nexus_company_config')) ??
          localStorage.getItem('nexus_company_config');
        if (raw) {
          const parsed = JSON.parse(raw);
          return String(parsed?.signatureBase64 || parsed?.signature || '').trim();
        }
      } catch {
        return '';
      }
    }
    return '';
  }, [masterSettings]);

  const defaultCompanySignerName = useMemo(
    () =>
      String(
        masterSettings?.organization?.name || companyProfile?.name || 'Authorised Signatory'
      ).trim(),
    [masterSettings?.organization?.name, companyProfile?.name]
  );

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const list = await listContractSignatures(contract.id);
        if (alive) setSignatures(list);
      } catch (e: any) {
        if (alive) setError(mutationErrorMessage(e, 'Could not load signatures'));
      }
    })();
    return () => {
      alive = false;
    };
  }, [contract.id, listContractSignatures]);

  const companySigned = signatures.some((s: any) => s.signer_role === 'company');
  const customerSigned = signatures.some((s: any) => s.signer_role === 'customer');
  const nextRole: 'company' | 'customer' | null = !companySigned
    ? 'company'
    : !customerSigned
      ? 'customer'
      : null;

  useEffect(() => {
    if (nextRole === 'company' && settingsSignature && !methodTouchedRef.current) {
      setMethod('settings');
      setSignerName(prev => (prev.trim() ? prev : defaultCompanySignerName));
    } else if (nextRole === 'customer') {
      methodTouchedRef.current = false;
      setMethod(prev => (prev === 'settings' ? 'typed' : prev));
    }
  }, [nextRole, settingsSignature, defaultCompanySignerName]);

  const pointFromEvent = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: (e.clientX - rect.left) * (canvas.width / rect.width),
      y: (e.clientY - rect.top) * (canvas.height / rect.height),
    };
  };

  const beginDraw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    setHasDrawn(true);
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const pt = pointFromEvent(e);
    if (!canvas || !ctx || !pt) return;
    drawingRef.current = true;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* pointer capture is best-effort */
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.5;
    ctx.strokeStyle =
      getComputedStyle(document.documentElement).getPropertyValue('--color-brand-primary').trim() || '#146b60';
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
  };

  const continueDraw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const ctx = canvasRef.current?.getContext('2d');
    const pt = pointFromEvent(e);
    if (!ctx || !pt) return;
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  };

  const endDraw = () => {
    drawingRef.current = false;
  };

  const clearDraw = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawn(false);
  };

  const onUploadSignatureFile = (file: File | null) => {
    setUploadDataUrl(null);
    setUploadFileName('');
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setError('Signature file is larger than the 5 MB limit.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setUploadDataUrl(String(reader.result || ''));
      setUploadFileName(file.name);
    };
    reader.onerror = () => setError('Failed to read the signature file.');
    reader.readAsDataURL(file);
  };

  const captureSignatureData = (): string | null => {
    if (method === 'settings') return settingsSignature || null;
    if (method === 'typed') return signerName.trim() || null;
    if (method === 'drawn') {
      const canvas = canvasRef.current;
      if (!canvas || !hasDrawn) return null;
      try {
        return canvas.toDataURL('image/png') || signerName.trim() || null;
      } catch {
        return signerName.trim() || null;
      }
    }
    return uploadDataUrl;
  };

  const canSubmitSignature = Boolean(
    nextRole &&
      signerName.trim() &&
      ((method === 'settings' && Boolean(settingsSignature)) ||
        method === 'typed' ||
        (method === 'drawn' && hasDrawn) ||
        (method === 'upload' && uploadDataUrl))
  );

  const submit = async () => {
    if (!nextRole || !signerName.trim()) return;
    const signatureData = captureSignatureData();
    if (!signatureData) {
      setError(
        method === 'settings'
          ? 'No company signature is saved in Settings.'
          : method === 'drawn'
            ? 'Draw your signature in the box first.'
            : method === 'upload'
              ? 'Choose a signature file first.'
              : 'Enter the signatory name first.'
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await recordContractSignature(contract.id, {
        signerRole: nextRole,
        signerName: signerName.trim(),
        method: method === 'settings' ? 'upload' : method,
        signatureData,
        documentVersion: '1.0',
        ...(method === 'settings' ? { useSettingsSignature: true } : {}),
        idempotencyKey: idem.get(),
      });
      idem.clear();
      if (nextRole === 'customer' && res?.autoApproved) {
        if (res.activated) {
          setActivatedNow(true);
          setActivationBlocker(null);
        } else if (res.activationBlocker) {
          setActivationBlocker(String(res.activationBlocker));
        }
        triggerShortcutNotice(
          res.activated
            ? `Customer signature recorded — ${contract.contractNumber} auto-approved and activated`
            : `Customer signature recorded — ${contract.contractNumber} auto-approved${res.activationBlocker ? ` (activation pending: ${String(res.activationBlocker).replace(/_/g, ' ').toLowerCase()})` : ''}`
        );
      } else {
        triggerShortcutNotice(`Recorded ${nextRole} signature for ${contract.contractNumber}`);
      }
      methodTouchedRef.current = false;
      setSignerName('');
      setMethod('typed');
      clearDraw();
      setUploadDataUrl(null);
      setUploadFileName('');
      const list = await listContractSignatures(contract.id);
      setSignatures(list);
      await refreshFinancialData?.('printingContracts')?.catch?.(() => undefined);
    } catch (e: any) {
      setError(mutationErrorMessage(e, 'Could not record the signature'));
    } finally {
      setBusy(false);
    }
  };

  const activateNow = async () => {
    if (typeof activatePrintingContract !== 'function') return;
    setActivating(true);
    setError(null);
    try {
      await activatePrintingContract(liveContract.id, activateIdem.get());
      activateIdem.clear();
      setActivatedNow(true);
      setActivationBlocker(null);
      triggerShortcutNotice(`Activated ${liveContract.contractNumber}`);
    } catch (e: any) {
      setError(mutationErrorMessage(e, 'Could not activate the contract'));
    } finally {
      setActivating(false);
    }
  };

  return (
    <ModalFrame
      title="Signing Ceremony"
      subtitle={`${liveContract.contractNumber} · company signs before customer`}
      icon={<CheckCircle2 className="h-4 w-4 text-success" />}
      onClose={() => {
        if (!busy && !activating) onClose();
      }}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} disabled={busy || activating}>
            Close
          </Btn>
          {nextRole && (
            <Btn variant="success" onClick={submit} disabled={busy || !canSubmitSignature}>
              {busy ? 'Signing…' : `Sign as ${nextRole}`}
            </Btn>
          )}
          {!nextRole && effectiveStatus === 'draft' && isFunded && typeof activatePrintingContract === 'function' && (
            <Btn variant="success" onClick={activateNow} disabled={activating}>
              {activating ? 'Activating…' : 'Activate Contract'}
            </Btn>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <ul className="space-y-1 text-body">
          <li className={isFunded ? 'text-success' : 'text-ink-3'}>
            {isFunded ? '✔ Funded' : '○ Funding pending (allocate retainer from wallet)'}
          </li>
          <li className={companySigned ? 'text-success' : 'text-ink-3'}>
            {companySigned ? '✔ Company signed' : '○ Company signature pending'}
          </li>
          <li className={customerSigned ? 'text-success' : 'text-ink-3'}>
            {customerSigned ? '✔ Customer signed' : '○ Customer signature pending'}
          </li>
        </ul>
        {nextRole ? (
          <>
            <Field label={`Signing as ${nextRole}`}>
              <input
                value={signerName}
                onChange={e => setSignerName(e.target.value)}
                placeholder="Full name of signatory"
                className={inputClsModal}
              />
            </Field>
            <Field label="Method">
              <select
                value={method}
                onChange={e => {
                  methodTouchedRef.current = true;
                  setMethod(e.target.value as 'settings' | 'typed' | 'drawn' | 'upload');
                }}
                className={inputClsModal}
              >
                {nextRole === 'company' && settingsSignature && (
                  <option value="settings">Company settings signature</option>
                )}
                <option value="typed">Typed signature</option>
                <option value="drawn">Drawn signature</option>
                <option value="upload">Uploaded signature file</option>
              </select>
            </Field>
            {method === 'settings' && nextRole === 'company' && settingsSignature && (
              <div className="rounded-lg border border-hairline-strong bg-paper-subtle p-3">
                <p className="mb-2 text-2xs font-semibold text-ink-2">
                  Authorised signature loaded automatically from Settings
                </p>
                <div className="flex h-20 items-center justify-center rounded border border-hairline bg-paper p-2">
                  <img
                    src={settingsSignature}
                    alt="Company authorised signature from settings"
                    className="max-h-16 max-w-full object-contain"
                  />
                </div>
              </div>
            )}
            {nextRole === 'company' && !settingsSignature && masterSettings && (
              <p className="text-2xs text-ink-3">
                No authorised signature saved in Settings — upload one in Settings → Appearance to prefill company signing automatically.
              </p>
            )}
            {method === 'drawn' && (
              <Field label="Sign in the box">
                <div>
                  <canvas
                    ref={canvasRef}
                    width={560}
                    height={180}
                    aria-label="Signature drawing canvas"
                    className="h-[180px] w-full cursor-crosshair touch-none rounded-lg border border-hairline bg-paper"
                    onPointerDown={beginDraw}
                    onPointerMove={continueDraw}
                    onPointerUp={endDraw}
                    onPointerLeave={endDraw}
                  />
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="text-2xs text-ink-3">
                      {hasDrawn ? 'Signature captured — clear to redraw.' : 'Draw with mouse or touch.'}
                    </span>
                    <button type="button" onClick={clearDraw} disabled={!hasDrawn} className="btn btn-secondary btn-sm">
                      Clear
                    </button>
                  </div>
                </div>
              </Field>
            )}
            {method === 'upload' && (
              <Field label="Signature file">
                <div>
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    aria-label="Upload signature file"
                    onChange={e => onUploadSignatureFile(e.target.files?.[0] || null)}
                    className={inputClsModal}
                  />
                  {uploadDataUrl && (
                    <p className="mt-1 text-2xs text-ink-3">
                      {uploadFileName} ready.
                    </p>
                  )}
                </div>
              </Field>
            )}
          </>
        ) : (
          <div className="space-y-2">
            <p className="text-body font-semibold text-success">
              {effectiveStatus === 'active'
                ? 'Both parties have signed. The ceremony is complete and the contract is active.'
                : 'Both parties have signed. The ceremony is complete.'}
            </p>
            {effectiveStatus === 'draft' && (
              <p className="rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-2xs font-medium text-warning">
                {isFunded
                  ? `Contract is funded and signed, but still in draft${activationBlocker ? ` (${activationBlocker.replace(/_/g, ' ').toLowerCase()})` : ''}. Click Activate Contract below to make it active.`
                  : 'Contract is signed by both parties, but still in draft. Allocate the retainer from the customer wallet to activate it.'}
              </p>
            )}
          </div>
        )}
        {error && <p role="alert" className="text-body font-semibold text-danger">{error}</p>}
      </div>
    </ModalFrame>
  );
};

/* ---------------------------------------------------- Reconciliation */
export const ReconciliationView: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { getContractReconciliation, customers } = useAccounting();
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
  const [report, setReport] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await getContractReconciliation();
        if (alive) setReport(r);
      } catch (e: any) {
        if (alive) setError(e?.message || 'Could not load reconciliation');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [getContractReconciliation]);

  const nameFor = (id: number) => {
    const c = customers.find(cu => String(cu.id) === String(id));
    return c?.companyName || c?.name || `Customer #${id}`;
  };

  const totals = report?.totals;
  const rows: any[] = report?.customers || [];

  return (
    <ModalFrame
      title="Contract Reconciliation"
      subtitle="Read-only · per-customer funding & document position"
      icon={<Landmark className="h-4 w-4 text-warning" />}
      onClose={onClose}
      width="max-w-4xl"
      footer={
        <Btn variant="ghost" onClick={onClose}>
          Close
        </Btn>
      }
    >
      <div className="space-y-4">
        {loading ? (
          <p className="text-body text-ink-3">Loading reconciliation…</p>
        ) : error ? (
          <p className="text-body font-semibold text-danger">{error}</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 min-[600px]:grid-cols-4">
              {[
                { label: 'Customers', value: totals?.customers ?? 0 },
                { label: 'Contracts', value: totals?.contracts ?? 0 },
                { label: 'Discrepancies', value: totals?.discrepancies ?? 0 },
                { label: 'Missing docs', value: totals?.missingDocuments ?? 0 },
              ].map(k => (
                <div
                  key={k.label}
                  className="rounded-lg border border-hairline p-3 text-center"
                >
                  <div className="text-2xs font-bold uppercase text-ink-3">{k.label}</div>
                  <div className="font-mono text-lg font-bold text-ink-heading">
                    {k.value}
                  </div>
                </div>
              ))}
            </div>

            {totals?.discrepancies > 0 && (
              <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-body text-warning">
                {totals.discrepancies} contract(s) show a discrepancy (credit balance or a completed
                contract with funds remaining).
              </div>
            )}

            {isMobileLayout ? (
              rows.length === 0 ? (
                <p className="py-4 text-center text-body text-ink-3">No contracts to reconcile.</p>
              ) : (
                <div className="record-card-list">
                  {rows.map(r => (
                    <MobileRecordCard
                      key={r.customerId}
                      title={nameFor(r.customerId)}
                      subtitle={`${r.contractCount} contract(s) · ${r.completedAssessments}/${r.totalAssessments} done`}
                      badge={
                        r.discrepancies > 0 ? (
                          <StatusBadge tone="warning">{r.discrepancies} issue(s)</StatusBadge>
                        ) : (
                          <StatusBadge tone="success">OK</StatusBadge>
                        )
                      }
                      amount={formatCurrency(r.totalValue, '')}
                      amountLabel="Value"
                      fields={[
                        { label: 'Consumed', value: formatCurrency(r.consumed, ''), mono: true },
                        { label: 'Reserved', value: formatCurrency(r.reserved, ''), mono: true },
                        { label: 'Missing Docs', value: String(r.missingDocuments || 0), mono: true },
                      ]}
                    />
                  ))}
                </div>
              )
            ) : (
            <div className="surface overflow-hidden">
              <div className="overflow-x-auto">
                <table className="data-table data-table-compact">
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th className="text-right">Contracts</th>
                      <th className="text-right">Value</th>
                      <th className="text-right">Consumed</th>
                      <th className="text-right">Reserved</th>
                      <th className="text-center">Done/Total</th>
                      <th className="text-right">Docs</th>
                      <th className="text-right">Issues</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono">
                    {rows.map(r => (
                      <tr key={r.customerId}>
                        <td className="font-sans">{nameFor(r.customerId)}</td>
                        <td className="text-right">{r.contractCount}</td>
                        <td className="text-right">{formatCurrency(r.totalValue, '')}</td>
                        <td className="text-right">{formatCurrency(r.consumed, '')}</td>
                        <td className="text-right">{formatCurrency(r.reserved, '')}</td>
                        <td className="text-center">
                          {r.completedAssessments}/{r.totalAssessments}
                        </td>
                        <td className="text-right">{r.missingDocuments || '—'}</td>
                        <td className="text-right">
                          {r.discrepancies > 0 ? (
                            <span className="font-bold text-warning">{r.discrepancies}</span>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                    ))}
                    {rows.length === 0 && (
                      <tr>
                        <td colSpan={8} className="py-4 text-center font-sans text-ink-3">
                          No contracts to reconcile.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            )}
          </>
        )}
      </div>
    </ModalFrame>
  );
};
