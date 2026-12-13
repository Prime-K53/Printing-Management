import React, { useState, useEffect, useRef } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { useFxRates } from '../../hooks/useFxRates';
import { commercialApi, ApiVendor } from '../../services/commercialApi';
import { accountingApi, ApiAccount } from '../../services/accountingApi';
import { Plus, Trash2, Receipt, Save, AlertTriangle, FileText } from 'lucide-react';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  ModalShell,
  ModalHeader,
  InlineAlert,
} from '../common/ui';
import { AiAssistPanel } from '../ai/AiAssistPanel';

type Line = {
  id: string;
  accountId: string;
  description: string;
  quantity: number;
  unitCost: number;
  /** Self-assessed use tax as a percentage string (e.g. "7.5"); '' = none. */
  useTaxRate: string;
};

/** Stable, content-derived key (not a display-name hash) for retry safety. */
function newIdempotencyKey(): string {
  const c = (globalThis as any).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `bill-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const EnterBillModal: React.FC = () => {
  const { isEnterBillOpen, setIsEnterBillOpen, companyProfile, triggerShortcutNotice, showTransactionSuccess } = useAccounting();
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
  const { baseCurrency, rateFor } = useFxRates();

  const [vendors, setVendors] = useState<ApiVendor[]>([]);
  const [expenseAccounts, setExpenseAccounts] = useState<ApiAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [vendorId, setVendorId] = useState<string>('');
  const [date, setDate] = useState(new Date().toISOString().split('T')[0]);
  // '' means "use the vendor's default terms"; the server fills it in.
  const [terms, setTerms] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [billNumber, setBillNumber] = useState('');
  const [memo, setMemo] = useState('');
  const [useTaxPercent, setUseTaxPercent] = useState('');

  // Rotated only after a successful post; reused across retries of a failure.
  const idemKeyRef = useRef<string | null>(null);
  if (idemKeyRef.current === null) idemKeyRef.current = newIdempotencyKey();

  const calculateDueDate = (startDate: string, term: string) => {
    const d = new Date(startDate);
    if (term === 'Net 15') d.setDate(d.getDate() + 15);
    else if (term === 'Net 30') d.setDate(d.getDate() + 30);
    else if (term === 'Net 60') d.setDate(d.getDate() + 60);
    else if (term === 'Due on Receipt') d.setDate(d.getDate());
    // No term selected: leave the due date equal to the bill date; the server
    // derives the authoritative due date from the vendor's default terms.
    return d.toISOString().split('T')[0];
  };

  useEffect(() => { setDueDate(calculateDueDate(date, terms)); }, [date, terms]);

  const [lines, setLines] = useState<Line[]>([
    { id: 'bl-1', accountId: '', description: 'Material shipment', quantity: 1, unitCost: 0, useTaxRate: '' },
  ]);

  useEffect(() => {
    if (!isEnterBillOpen) return;
    setLoading(true);
    setError(null);
    Promise.all([
      commercialApi.listVendors().catch(() => [] as ApiVendor[]),
      accountingApi.listAccounts(true).catch(() => [] as ApiAccount[]),
      commercialApi.listInventory().catch(() => [] as any[]),
    ])
      .then(([vs, accts]) => {
        setVendors(vs);
        const exp = accts.filter(a => ['Expense', 'CostOfGoodsSold', 'OtherExpense'].includes(a.account_type));
        setExpenseAccounts(exp);
        if (vs.length && !vendorId) setVendorId(String(vs[0].id));
        if (exp.length) setLines(prev => prev.map(l => (l.accountId ? l : { ...l, accountId: String(exp[0].id) })));
        setLoading(false);
      })
      .catch(err => {
        setError(err?.message || 'Failed to load data');
        setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEnterBillOpen]);

  if (!isEnterBillOpen) return null;

  const handleAccountChange = (lineId: string, accountId: string) => {
    setLines(prev => prev.map(line => (line.id === lineId ? { ...line, accountId } : line)));
  };
  const handleDescriptionChange = (lineId: string, description: string) => {
    setLines(prev => prev.map(line => (line.id === lineId ? { ...line, description } : line)));
  };
  const handleQuantityChange = (lineId: string, quantity: number) => {
    setLines(prev => prev.map(line => (line.id === lineId ? { ...line, quantity: Math.max(1, quantity) } : line)));
  };
  const handleUnitCostChange = (lineId: string, unitCost: number) => {
    setLines(prev => prev.map(line => (line.id === lineId ? { ...line, unitCost: Math.max(0, unitCost) } : line)));
  };
  const handleApplyUseTax = (lineId: string) => {
    setLines(prev => prev.map(line => (line.id === lineId ? { ...line, useTaxRate: useTaxPercent.trim() } : line)));
  };
  const addLine = () => {
    setLines(prev => [
      ...prev,
      {
        id: `bl-${Date.now()}`,
        accountId: expenseAccounts[0] ? String(expenseAccounts[0].id) : '',
        description: '',
        quantity: 1,
        unitCost: 0,
        useTaxRate: '',
      },
    ]);
  };
  const removeLine = (lineId: string) => {
    if (lines.length > 1) setLines(prev => prev.filter(l => l.id !== lineId));
  };

  const lineAmount = (l: Line) => (Number(l.quantity) || 0) * (Number(l.unitCost) || 0);
  const subtotal = lines.reduce((sum, l) => sum + lineAmount(l), 0);
  const useTaxAmount = lines.reduce(
    (sum, l) => sum + (l.useTaxRate ? lineAmount(l) * (Number(l.useTaxRate) / 100) : 0),
    0
  );
  const total = Math.round((subtotal + useTaxAmount) * 100) / 100;

  const selectedVendor = vendors.find(v => String(v.id) === vendorId);
  const currency = selectedVendor?.currencyCode || baseCurrency || companyProfile.currency || 'K';
  const isForeign = Boolean(baseCurrency) && currency !== baseCurrency;
  const fxRate = isForeign ? rateFor(currency) : 1;
  const fxMissing = isForeign && fxRate == null;

  const hasValidLines = lines.every(l => l.accountId && lineAmount(l) > 0);
  const canSubmit = !!vendorId && total > 0 && hasValidLines && !fxMissing;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    const payload: any = {
      vendorId: Number(vendorId),
      billDate: date,
      dueDate,
      billNumber: billNumber || undefined,
      memo: memo || undefined,
      currencyCode: currency,
      exchangeRate: String(fxRate ?? 1),
      lines: lines.map(l => {
        const qty = Number(l.quantity) || 1;
        const cost = Number(l.unitCost) || 0;
        return {
          accountId: l.accountId ? Number(l.accountId) : undefined,
          description: l.description.trim() || 'Supplier Purchase',
          quantity: String(qty),
          unitCost: cost.toFixed(6),
          // Self-assessed use tax travels as a percentage, never the 0–1 fraction.
          useTaxRate: l.useTaxRate || '0',
        };
      }),
    };
    // Omit terms until the operator overrides the vendor default.
    if (terms) payload.terms = terms;
    try {
      const res = await commercialApi.createBill(payload, idemKeyRef.current || undefined);
      // A new key for the next bill; a failed post keeps the key so a retry is safe.
      idemKeyRef.current = newIdempotencyKey();
      if ((res as any).approvalRequired) {
        triggerShortcutNotice?.((res as any).message || 'Bill requires approval before posting.');
        setIsEnterBillOpen(false);
        return;
      }
      const amtLabel = formatCurrency(total, currency);
      triggerShortcutNotice?.(`Posted Bill ${res.billNumber} to Accounts Payable & GL`);
      showTransactionSuccess?.({
        title: 'Vendor Bill Posted Successfully',
        subtitle: 'Recorded in Accounts Payable & General Ledger.',
        documentType: 'Supplier Bill',
        documentNumber: res.billNumber,
        amountLabel: amtLabel,
        statusLabel: 'Posted',
        details: [
          { label: 'Supplier', value: selectedVendor?.companyName || '—', emphasis: true },
          { label: 'Bill Date', value: date, mono: true },
          ...(dueDate ? [{ label: 'Due Date', value: dueDate, mono: true }] : []),
          { label: 'Subtotal', value: formatCurrency(subtotal, currency), mono: true },
          ...(useTaxAmount > 0 ? [{ label: 'Use Tax', value: formatCurrency(useTaxAmount, currency), mono: true }] : []),
          { label: 'Line Items', value: `${lines.length} line${lines.length === 1 ? '' : 's'}` },
        ],
      });
      setIsEnterBillOpen(false);
    } catch (err: any) {
      setError(err?.message || 'Failed to post bill');
    } finally {
      setSubmitting(false);
    }
  };

  const close = () => setIsEnterBillOpen(false);

  return (
    <ModalShell open={isEnterBillOpen} onClose={close} size="5xl" titleId="bill-modal-title">
      <ModalHeader
        titleId="bill-modal-title"
        title="Enter Vendor Bill"
        subtitle="Record a supplier bill split across expense accounts"
        icon={<Receipt className="h-4 w-4" />}
        tone="brand"
        onClose={close}
      />
      <form id="bill-form" onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto p-4 min-[600px]:p-5">
          <div className="mb-4">
            <AiAssistPanel
              context={`Vendor: ${selectedVendor?.companyName || '—'} · Bill total: ${formatCurrency(total, currency)}`}
              suggestions={['Which supplier bills are overdue?', 'What is our cash flow this month?', 'Is this vendor within terms?']}
            />
          </div>

          {fxMissing && (
            <div className="mb-4">
              <InlineAlert tone="warning">
                Enter an FX rate for {currency} before posting this foreign-currency bill.
              </InlineAlert>
            </div>
          )}
          {error && (
            <div className="mb-4">
              <InlineAlert tone="error">{error}</InlineAlert>
            </div>
          )}

          <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-[minmax(0,1fr)_280px]">
            {/* LEFT: Vendor & Bill fields + Expense lines + Memo */}
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-12">
                <div className="min-[600px]:col-span-5">
                  <label htmlFor="eb-vendor" className="app-label">Vendor *</label>
                  <select
                    id="eb-vendor"
                    value={vendorId}
                    onChange={e => setVendorId(e.target.value)}
                    className="app-input"
                    required
                  >
                    {vendors.length === 0 && <option value="">No vendors</option>}
                    {vendors.map(v => (
                      <option key={v.id} value={v.id}>{v.companyName}{v.name ? ` (${v.name})` : ''}</option>
                    ))}
                  </select>
                </div>
                <div className="min-[600px]:col-span-3">
                  <label htmlFor="eb-number" className="app-label">Bill Number</label>
                  <input
                    id="eb-number"
                    type="text"
                    value={billNumber}
                    onChange={e => setBillNumber(e.target.value)}
                    placeholder="Supplier's invoice #"
                    className="app-input app-input-mono"
                  />
                </div>
                <div className="min-[600px]:col-span-4">
                  <label htmlFor="eb-date" className="app-label">Bill Date *</label>
                  <input
                    id="eb-date"
                    type="date"
                    value={date}
                    onChange={e => setDate(e.target.value)}
                    className="app-input app-input-mono"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
                <div>
                  <label htmlFor="eb-terms" className="app-label">Terms</label>
                  <select
                    id="eb-terms"
                    value={terms}
                    onChange={e => setTerms(e.target.value)}
                    className="app-input"
                  >
                    <option value="">Vendor default</option>
                    <option value="Due on Receipt">Due on Receipt</option>
                    <option value="Net 15">Net 15</option>
                    <option value="Net 30">Net 30</option>
                    <option value="Net 60">Net 60</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="eb-due" className="app-label">Due Date</label>
                  <input
                    id="eb-due"
                    type="date"
                    value={dueDate}
                    onChange={e => setDueDate(e.target.value)}
                    className="app-input app-input-mono"
                  />
                </div>
                <div>
                  <label htmlFor="eb-usetax" className="app-label">Use tax rate percent</label>
                  <input
                    id="eb-usetax"
                    type="number"
                    min="0"
                    step="0.001"
                    value={useTaxPercent}
                    onChange={e => setUseTaxPercent(e.target.value)}
                    placeholder="e.g. 7.5"
                    className="app-input app-input-mono text-right tabular-nums"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="modal-section-title !mb-0">Expense Lines</span>
                  <span className="text-2xs text-slate-500 dark:text-slate-400">
                    Self-assessed use tax travels as a percentage (e.g. 7.5 = 7.5%)
                  </span>
                </div>
                {loading ? (
                  <div className="surface px-3 py-8 text-center text-2xs text-slate-500 dark:text-slate-400">
                    Loading suppliers, accounts and stock items…
                  </div>
                ) : isMobileLayout ? (
                  <div className="surface overflow-hidden">
                    <div className="divide-y divide-slate-200 dark:divide-white/[0.06]">
                      {lines.map((line, idx) => (
                        <div key={line.id} className="space-y-2.5 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-2xs font-bold text-slate-500 dark:text-slate-400">
                              Line #{idx + 1} · {formatCurrency(lineAmount(line), currency)}
                            </span>
                            {lines.length > 1 && (
                              <button
                                type="button"
                                onClick={() => removeLine(line.id)}
                                className="rounded p-1 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-500 dark:hover:bg-rose-950/40"
                                title="Remove line"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                          <select
                            aria-label={`Expense account, line ${idx + 1}`}
                            value={line.accountId}
                            onChange={e => handleAccountChange(line.id, e.target.value)}
                            className="app-input !py-1.5 !text-body"
                            required
                          >
                            {expenseAccounts.map(acc => (
                              <option key={acc.id} value={acc.id}>{acc.code} — {acc.name}</option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={line.description}
                            onChange={e => handleDescriptionChange(line.id, e.target.value)}
                            placeholder="Line memo..."
                            className="app-input !py-1.5 !text-body"
                          />
                          <div className="grid grid-cols-3 gap-2 items-end">
                            <div>
                              <label className="app-label !text-2xs">Qty</label>
                              <input
                                type="number"
                                min="1"
                                step="1"
                                aria-label={`Quantity, line ${idx + 1}`}
                                value={line.quantity}
                                onChange={e => handleQuantityChange(line.id, parseFloat(e.target.value) || 1)}
                                className="app-input app-input-mono !px-2 !py-1.5 text-center !text-body"
                              />
                            </div>
                            <div>
                              <label className="app-label !text-2xs">Unit Cost</label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                aria-label={`Unit cost, line ${idx + 1}`}
                                value={line.unitCost}
                                onChange={e => handleUnitCostChange(line.id, parseFloat(e.target.value) || 0)}
                                className="app-input app-input-mono !px-2 !py-1.5 text-right !text-body"
                              />
                            </div>
                            <div className="flex flex-col items-end gap-1">
                              <span className="font-mono text-2xs text-slate-500 dark:text-slate-400">
                                Tax: {line.useTaxRate ? `${line.useTaxRate}%` : '—'}
                              </span>
                              <button
                                type="button"
                                aria-label={`Apply use tax, line ${idx + 1}`}
                                onClick={() => handleApplyUseTax(line.id)}
                                className="w-full rounded border border-brand-200 px-2 py-1.5 text-2xs font-semibold text-brand-600 transition-colors hover:bg-brand-50 dark:border-brand-500/30 dark:text-brand-400 dark:hover:bg-brand-500/10"
                              >
                                Apply
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50/60 px-3 py-2 dark:border-white/[0.06] dark:bg-white/[0.02]">
                      <button
                        type="button"
                        onClick={addLine}
                        className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-brand-600 transition-colors hover:bg-brand-50 dark:text-brand-400 dark:hover:bg-brand-500/10"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add Expense Line
                      </button>
                      <div className="font-mono text-2xs text-slate-500 dark:text-slate-400">
                        {lines.length} line{lines.length === 1 ? '' : 's'}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="surface overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[620px]">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50/80 text-2xs font-bold uppercase tracking-wider text-slate-500 dark:border-white/[0.06] dark:bg-white/[0.03] dark:text-slate-400">
                            <th className="px-2.5 py-2 text-left">Expense Account</th>
                            <th className="px-2.5 py-2 text-left">Description</th>
                            <th className="w-16 px-2 py-2 text-center">Qty</th>
                            <th className="w-24 px-2 py-2 text-right">Unit Cost</th>
                            <th className="w-20 px-2 py-2 text-center">Use Tax</th>
                            <th className="w-8 px-2 py-2" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                          {lines.map((line, idx) => (
                            <tr key={line.id} className="align-top transition-colors hover:bg-brand-50/30 dark:hover:bg-white/[0.02]">
                              <td className="px-2 py-2">
                                <select
                                  value={line.accountId}
                                  onChange={e => handleAccountChange(line.id, e.target.value)}
                                  className="app-input !py-1.5 !text-body"
                                  required
                                >
                                  {expenseAccounts.map(acc => (
                                    <option key={acc.id} value={acc.id}>{acc.code} — {acc.name}</option>
                                  ))}
                                </select>
                              </td>
                              <td className="px-2 py-2">
                                <input
                                  type="text"
                                  value={line.description}
                                  onChange={e => handleDescriptionChange(line.id, e.target.value)}
                                  placeholder="Line memo..."
                                  className="app-input !py-1.5 !text-body"
                                />
                              </td>
                              <td className="px-2 py-2">
                                <input
                                  type="number"
                                  min="1"
                                  step="1"
                                  aria-label={`Quantity, line ${idx + 1}`}
                                  value={line.quantity}
                                  onChange={e => handleQuantityChange(line.id, parseFloat(e.target.value) || 1)}
                                  className="app-input app-input-mono min-w-0 !w-16 !px-1.5 !py-1.5 text-center !text-body"
                                />
                              </td>
                              <td className="px-2 py-2">
                                <input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  aria-label={`Unit cost, line ${idx + 1}`}
                                  value={line.unitCost}
                                  onChange={e => handleUnitCostChange(line.id, parseFloat(e.target.value) || 0)}
                                  className="app-input app-input-mono min-w-0 !w-24 !px-1.5 !py-1.5 text-right !text-body"
                                />
                              </td>
                              <td className="px-2 py-2 text-center">
                                <div className="flex flex-col items-center gap-0.5">
                                  <span className="font-mono text-2xs text-slate-500 dark:text-slate-400">
                                    {line.useTaxRate ? `${line.useTaxRate}%` : '—'}
                                  </span>
                                  <button
                                    type="button"
                                    aria-label={`Apply use tax, line ${idx + 1}`}
                                    onClick={() => handleApplyUseTax(line.id)}
                                    className="rounded px-1.5 py-0.5 text-2xs font-semibold text-brand-600 transition-colors hover:bg-brand-50 dark:text-brand-400 dark:hover:bg-brand-500/10"
                                  >
                                    Apply
                                  </button>
                                </div>
                              </td>
                              <td className="px-2 py-2 text-center">
                                {lines.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => removeLine(line.id)}
                                    className="rounded p-1 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-500 dark:hover:bg-rose-950/40"
                                    title="Remove line"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50/60 px-3 py-2 dark:border-white/[0.06] dark:bg-white/[0.02]">
                      <button
                        type="button"
                        onClick={addLine}
                        className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-brand-600 transition-colors hover:bg-brand-50 dark:text-brand-400 dark:hover:bg-brand-500/10"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add Expense Line
                      </button>
                      <div className="font-mono text-2xs text-slate-500 dark:text-slate-400">
                        {lines.length} line{lines.length === 1 ? '' : 's'}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="eb-memo" className="app-label">Memo</label>
                <textarea
                  id="eb-memo"
                  value={memo}
                  onChange={e => setMemo(e.target.value)}
                  rows={2}
                  placeholder="Overall bill memo, PO reference, delivery notes..."
                  className="app-input resize-none"
                />
              </div>
            </div>

            {/* RIGHT: Live Bill Preview card */}
            <aside className="modal-paper h-fit space-y-3 p-4 min-[900px]:sticky min-[900px]:top-0">
              <div className="modal-section-title">Bill Preview</div>

              {selectedVendor ? (
                <div className="rounded-lg bg-slate-50/80 p-2.5 text-2xs dark:bg-white/[0.03]">
                  <div className="font-semibold text-slate-900 dark:text-white">{selectedVendor.companyName}</div>
                  {selectedVendor.email && <div className="truncate text-slate-500 dark:text-slate-400">{selectedVendor.email}</div>}
                  {selectedVendor.phone && <div className="text-slate-500 dark:text-slate-400">{selectedVendor.phone}</div>}
                  {selectedVendor.address && <div className="mt-0.5 text-slate-500 dark:text-slate-400">{selectedVendor.address}</div>}
                </div>
              ) : (
                <div className="text-2xs text-slate-400">Select a vendor to preview payable details.</div>
              )}

              <div className="space-y-1.5 text-caption">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Bill #</span>
                  <span className="font-mono text-2xs text-slate-800 dark:text-slate-100">{billNumber || 'Auto'}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Bill date</span>
                  <span className="font-mono text-2xs text-slate-800 dark:text-slate-100">{date}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Due date</span>
                  <span className="font-mono text-2xs text-slate-800 dark:text-slate-100">{dueDate || '—'}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Currency</span>
                  <span className="font-mono text-2xs font-semibold text-slate-800 dark:text-slate-100">{currency}</span>
                </div>
                {isForeign && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">FX → {baseCurrency}</span>
                    <span className={`font-mono text-2xs font-semibold ${fxRate == null ? 'text-amber-600' : 'text-slate-800 dark:text-slate-100'}`}>
                      {fxRate == null ? 'Missing' : fxRate}
                    </span>
                  </div>
                )}
              </div>

              <div className="space-y-1.5 border-t border-slate-200 pt-3 text-caption dark:border-white/10">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Subtotal</span>
                  <span className="font-mono tabular-nums text-slate-800 dark:text-slate-100">
                    {formatCurrency(subtotal, currency)}
                  </span>
                </div>
                {useTaxAmount > 0 && (
                  <div className="flex items-center justify-between text-amber-700 dark:text-amber-300">
                    <span>Use Tax</span>
                    <span className="font-mono tabular-nums">{formatCurrency(useTaxAmount, currency)}</span>
                  </div>
                )}
                <div className="flex items-baseline justify-between border-t border-dashed border-slate-200 pt-2 dark:border-white/10">
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Payable to supplier
                  </span>
                  <span className="font-mono text-lg font-bold tabular-nums text-brand-700 dark:text-brand-400">
                    {formatCurrency(total, currency)}
                  </span>
                </div>
              </div>

              {fxMissing ? (
                <div className="flex items-start gap-2 rounded-lg bg-amber-50 p-2.5 text-2xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>Missing FX rate for {currency}.</span>
                </div>
              ) : (
                <div className="flex items-start gap-2 rounded-lg bg-slate-50 p-2.5 text-2xs text-slate-600 dark:bg-white/[0.04] dark:text-slate-300">
                  <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span>Posts supplier liability to Accounts Payable &amp; GL.</span>
                </div>
              )}
            </aside>
          </div>
        </div>

        <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 min-[600px]:px-[22px] py-3.5 dark:border-white/10">
          <span className="modal-status">
            {selectedVendor?.companyName || 'No vendor selected'} · {lines.length} line{lines.length === 1 ? '' : 's'}
          </span>
          <div className="flex w-full min-[600px]:w-auto items-center gap-2.5">
            <button type="button" onClick={close} className="btn btn-secondary modal-btn-secondary flex-1 min-[600px]:flex-initial">
              Cancel
            </button>
            <button
              type="submit"
              form="bill-form"
              disabled={!canSubmit || submitting}
              className="btn modal-btn-primary flex-1 min-[600px]:flex-initial"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{submitting ? 'Posting…' : 'Save & Post Bill'}</span>
            </button>
          </div>
        </footer>
      </form>
    </ModalShell>
  );
};