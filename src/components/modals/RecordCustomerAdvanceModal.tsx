import React, { useEffect, useState } from 'react';
import { Wallet } from 'lucide-react';
import {
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  Select,
  Textarea,
} from '../common/ui';
import {
  customerAdvancesApi,
  type AdvanceOptionsResponse,
  type AdvanceRecord,
} from '../../services/customerAdvancesApi';
import { formatCurrency } from '../../utils/currency';

const PAYMENT_METHODS = [
  'Bank Transfer',
  'Cash',
  'Cheque',
  'Mobile Money',
  'Card',
  'Other',
];

export interface RecordCustomerAdvanceModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (advance: AdvanceRecord) => Promise<void> | void;
  customerId: number;
  customerName: string;
  receivingBranchId?: number | null;
  sourceType: 'quote' | 'sales_order';
  sourceId: number;
  sourceNumber: string;
  sourceTotal?: number | null;
  currencyCode?: string;
}

export const RecordCustomerAdvanceModal: React.FC<RecordCustomerAdvanceModalProps> = ({
  open,
  onClose,
  onSuccess,
  customerId,
  customerName,
  receivingBranchId = null,
  sourceType,
  sourceId,
  sourceNumber,
  sourceTotal = null,
  currencyCode = 'MWK',
}) => {
  const [loadingOpts, setLoadingOpts] = useState(false);
  const [options, setOptions] = useState<AdvanceOptionsResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [branchId, setBranchId] = useState<string>(receivingBranchId ? String(receivingBranchId) : '');
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [paymentMethod, setPaymentMethod] = useState('Bank Transfer');
  const [depositAccountId, setDepositAccountId] = useState('');
  const [amount, setAmount] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [externalPaymentRef, setExternalPaymentRef] = useState('');
  const [description, setDescription] = useState('');
  const [evidenceNote, setEvidenceNote] = useState('');
  const [memo, setMemo] = useState('');

  useEffect(() => {
    if (!open) return;
    setError(null);
    setBranchId(receivingBranchId ? String(receivingBranchId) : '');
    setPaymentDate(new Date().toISOString().slice(0, 10));
    setPaymentMethod('Bank Transfer');
    setAmount('');
    setReferenceNumber('');
    setExternalPaymentRef('');
    setDescription('');
    setEvidenceNote('');
    setMemo('');

    let cancelled = false;
    setLoadingOpts(true);
    customerAdvancesApi
      .getOptions(customerId)
      .then((opts) => {
        if (cancelled) return;
        setOptions(opts);
        if (opts.financialAccounts.length > 0) {
          setDepositAccountId(String(opts.financialAccounts[0].id));
        }
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.message || 'Failed to load deposit accounts.');
      })
      .finally(() => {
        if (!cancelled) setLoadingOpts(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, customerId, receivingBranchId]);

  const customerBranches = (options?.branches || []).filter((b) => b.customerId === customerId);
  const sourceLabel = sourceType === 'quote' ? `Quotation ${sourceNumber}` : `Sales Order ${sourceNumber}`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const numAmt = Number(amount);
    if (!Number.isFinite(numAmt) || numAmt <= 0) {
      setError('Please enter a valid positive advance payment amount.');
      return;
    }
    if (!depositAccountId) {
      setError('Please select a deposit account.');
      return;
    }
    setSaving(true);
    try {
      const res = await customerAdvancesApi.createReceipt({
        customerId,
        receivingBranchId: branchId ? Number(branchId) : null,
        sourceType,
        sourceId,
        paymentDate,
        paymentMethod,
        referenceNumber: referenceNumber.trim() || null,
        externalPaymentReference: externalPaymentRef.trim() || null,
        description: description.trim() || null,
        depositToAccountId: Number(depositAccountId),
        amount: numAmt,
        supportingEvidenceNote: evidenceNote.trim() || null,
        memo: memo.trim() || null,
      });
      await onSuccess(res.advance);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to record advance payment.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell open={open} onClose={onClose} size="lg">
      <ModalHeader
        title="Record Advance Payment"
        subtitle={`Receive a verified pre-invoice deposit against ${sourceLabel} (posted to GL 2320).`}
        icon={<Wallet className="h-4 w-4" />}
        onClose={onClose}
      />
      <form onSubmit={handleSubmit}>
        <ModalBody className="space-y-3">
          {error && <InlineAlert tone="error">{error}</InlineAlert>}

          <div className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-surface-muted/60 p-3 text-xs sm:grid-cols-3">
            <div>
              <span className="text-text-muted">Customer: </span>
              <span className="font-semibold text-text-primary">{customerName}</span>
            </div>
            <div>
              <span className="text-text-muted">Document: </span>
              <span className="font-mono font-semibold text-text-primary">{sourceLabel}</span>
            </div>
            {sourceTotal != null && (
              <div>
                <span className="text-text-muted">Document Total: </span>
                <span className="font-mono font-semibold text-text-primary">
                  {formatCurrency(sourceTotal, currencyCode)}
                </span>
              </div>
            )}
          </div>

          {loadingOpts ? (
            <LoadingState label="Loading accounts…" />
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label="Amount" required>
                <Input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  required
                />
              </FormField>

              <FormField label="Payment Date" required>
                <Input
                  type="date"
                  value={paymentDate}
                  onChange={(e) => setPaymentDate(e.target.value)}
                  required
                />
              </FormField>

              <FormField label="Payment Method" required>
                <Select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </Select>
              </FormField>

              <FormField label="Deposit To Account" required>
                <Select
                  value={depositAccountId}
                  onChange={(e) => setDepositAccountId(e.target.value)}
                  required
                >
                  {(options?.financialAccounts || []).map((acc) => (
                    <option key={acc.id} value={String(acc.id)}>
                      {acc.code ? `${acc.code} — ` : ''}
                      {acc.name}
                    </option>
                  ))}
                </Select>
              </FormField>

              {customerBranches.length > 0 && (
                <FormField label="Receiving Branch">
                  <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                    <option value="">Head Office / None</option>
                    {customerBranches.map((b) => (
                      <option key={b.id} value={String(b.id)}>
                        {b.branchName} {b.branchCode ? `(${b.branchCode})` : ''}
                      </option>
                    ))}
                  </Select>
                </FormField>
              )}

              <FormField label="Transaction Reference #">
                <Input
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder="e.g. EFT-10294 / Receipt #"
                />
              </FormField>

              <FormField label="External Payment Reference">
                <Input
                  value={externalPaymentRef}
                  onChange={(e) => setExternalPaymentRef(e.target.value)}
                  placeholder="Bank / mobile money TXN ID"
                />
              </FormField>

              <FormField label="Description" className="sm:col-span-2">
                <Input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Optional summary of advance purpose"
                />
              </FormField>

              <FormField label="Supporting Evidence Note" className="sm:col-span-2">
                <Input
                  value={evidenceNote}
                  onChange={(e) => setEvidenceNote(e.target.value)}
                  placeholder="Optional bank slip / confirmation note"
                />
              </FormField>

              <FormField label="Memo" className="sm:col-span-2">
                <Textarea
                  rows={2}
                  value={memo}
                  onChange={(e) => setMemo(e.target.value)}
                  placeholder={`Advance payment for ${sourceLabel}`}
                />
              </FormField>
            </div>
          )}
        </ModalBody>
        <ModalFooter
          onCancel={onClose}
          submitLabel="Record Advance Payment"
          busy={saving || loadingOpts}
        />
      </form>
    </ModalShell>
  );
};
