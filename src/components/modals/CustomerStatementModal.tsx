import React, { useEffect, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { Customer, Invoice } from '../../types/accounting';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { RowActionMenu } from '../common/RowActionMenu';
import {
  FileText,
  Printer,
  Copy,
  ExternalLink,
  Send,
} from 'lucide-react';
import { Button, DataTableShell, EmptyState, ModalHeader, ModalShell } from '../common/ui';
import { SendDocumentModal, type SendDocumentPayload } from './SendDocumentModal';
import { generatePdfFileFromPrimeDoc } from '../../services/whatsappDelivery';

interface CustomerStatementModalProps {
  isOpen?: boolean;
  onClose?: () => void;
}

export const CustomerStatementModal: React.FC<CustomerStatementModalProps> = (props) => {
  const { isStatementOpen, setIsStatementOpen, customers, invoices, companyProfile, setCurrentView, triggerShortcutNotice, openPrimePreview } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const currencySymbol = getCurrencySymbol(currency);
  const isOpen = props.isOpen !== undefined ? props.isOpen : isStatementOpen;
  const onClose = props.onClose || (() => setIsStatementOpen(false));

  const [selectedCustId, setSelectedCustId] = useState<string>(customers[0]?.id || '');
  const today = new Date().toISOString().split('T')[0];
  const [statementDate, setStatementDate] = useState(today);
  const [periodStart, setPeriodStart] = useState(`${today.slice(0, 7)}-01`);
  const [periodEnd, setPeriodEnd] = useState(today);
  const [drill, setDrill] = useState<string | null>(null);
  const [sendStatementDoc, setSendStatementDoc] = useState<SendDocumentPayload | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const customer = customers.find(c => c.id === selectedCustId) || customers[0];
  const customerInvoices = invoices.filter(i => i.customerId === customer?.id && String((i as any).status) !== 'voided');
  const totalBalance = customer?.balance || 0;
  const asOf = periodEnd || statementDate;
  const num = (v: any) => (typeof v === 'number' ? v : Number(v) || 0);
  const dayDiff = (due: string) =>
    Math.floor((new Date(`${asOf}T00:00:00`).getTime() - new Date(`${due}T00:00:00`).getTime()) / 86400000);

  const opening =
    invoices.filter(i => i.customerId === customer?.id && i.date < periodStart).reduce((s, i) => s + num(i.total), 0);

  const txns: Array<{ date: string; ref: string; desc: string; debit: number; credit: number }> = [];
  invoices
    .filter(i => i.customerId === customer?.id && i.date >= periodStart && i.date <= periodEnd)
    .forEach(i => txns.push({ date: i.date, ref: i.invoiceNumber, desc: 'Invoice', debit: num(i.total), credit: 0 }));
  txns.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const closing = opening + txns.reduce((s, t) => s + t.debit - t.credit, 0);

  const agingBuckets: Record<string, { amount: number; invoices: Array<{ ref: string; due: string; outstanding: number; days: number }> }> = {
    current: { amount: 0, invoices: [] },
    d1_30: { amount: 0, invoices: [] },
    d31_60: { amount: 0, invoices: [] },
    d61_90: { amount: 0, invoices: [] },
    d90plus: { amount: 0, invoices: [] },
  };
  for (const inv of customerInvoices) {
    if (String(inv.status) === 'voided' || inv.balanceDue <= 0 || inv.date > asOf) continue;
    const days = dayDiff(inv.dueDate);
    const key = days <= 0 ? 'current' : days <= 30 ? 'd1_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'd90plus';
    agingBuckets[key].amount += inv.balanceDue;
    agingBuckets[key].invoices.push({ ref: inv.invoiceNumber, due: inv.dueDate, outstanding: inv.balanceDue, days: Math.max(0, days) });
  }
  const agingTotal = Object.values(agingBuckets).reduce((s, b) => s + b.amount, 0);

  return (
    <ModalShell open={isOpen} onClose={onClose} titleId="customer-statement-title" size="3xl">
      <ModalHeader
        title="Customer Billing Statement"
        subtitle="Account activity, invoice aging, and printable remittance slip"
        icon={<FileText className="w-5 h-5" strokeWidth={1.75} />}
        tone="brand"
        titleId="customer-statement-title"
        onClose={onClose}
      />

      {/* Options Toolbar (no-print) */}
      <div className="px-4 min-[600px]:px-5 py-3 bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-white/[0.07] flex flex-wrap items-center justify-between gap-3 text-body no-print">
        <div className="flex flex-wrap items-center gap-3 w-full min-[768px]:w-auto">
          <div className="flex flex-wrap items-center gap-2 w-full min-[480px]:w-auto">
            <label htmlFor="statement-customer-select" className="font-semibold text-slate-700 dark:text-slate-300">
              Customer:
            </label>
            <select
              id="statement-customer-select"
              value={selectedCustId}
              onChange={e => setSelectedCustId(e.target.value)}
              className="app-input w-full min-[480px]:w-auto min-[480px]:min-w-[220px]"
            >
              {customers.map(c => (
                <option key={c.id} value={c.id}>
                  {c.companyName} (Due: {formatCurrency(c.balance, currency)})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full min-[480px]:w-auto">
            <label htmlFor="statement-date-input" className="font-semibold text-slate-700 dark:text-slate-300">
              Statement Date:
            </label>
            <input
              id="statement-date-input"
              type="date"
              value={statementDate}
              onChange={e => setStatementDate(e.target.value)}
              className="app-input app-input-mono w-full min-[480px]:w-auto"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={!customer}
            icon={<Send className="w-3.5 h-3.5" strokeWidth={1.75} />}
            onClick={() => {
              if (!customer) return;
              const numericCustomerId = Number(customer.id);
              const totalDebit = customerInvoices.reduce((s, i) => s + (i.total || 0), 0);
              const totalCredit = customerInvoices.reduce((s, i) => s + (i.amountPaid || 0), 0);
              setSendStatementDoc({
                documentType: 'Customer Statement',
                documentNumber: `STMT-${customer.id}`,
                title: `${periodStart} to ${periodEnd}`,
                documentKind: 'customer_statement',
                documentId: Number.isFinite(numericCustomerId) && numericCustomerId > 0 ? numericCustomerId : undefined,
                customerId: Number.isFinite(numericCustomerId) && numericCustomerId > 0 ? numericCustomerId : undefined,
                periodStart,
                periodEnd,
                sourceModule: 'customer_statement_modal',
                recipientName: customer.companyName || customer.name || undefined,
                recipientEmail: customer.email || undefined,
                recipientPhone: customer.phone || undefined,
                amountLabel: formatCurrency(totalBalance, currency),
                dateLabel: `${periodStart} to ${periodEnd}`,
                summaryText: `Balance due: ${formatCurrency(totalBalance, currency)}`,
                resolvePdfFile: async () =>
                  generatePdfFileFromPrimeDoc({
                    type: 'ACCOUNT_STATEMENT',
                    fileName: `statement-${customer.id}-${statementDate}.pdf`,
                    companyName: companyProfile.name,
                    data: {
                      type: 'ACCOUNT_STATEMENT',
                      number: `STMT-${customer.id}`,
                      statementNumber: `STMT-${customer.id}`,
                      date: statementDate,
                      clientName: customer.companyName || '',
                      customerName: customer.companyName || '',
                      departmentName: (customer as any).departmentName || ((customer as any).accountRole === 'department' ? customer.companyName : undefined),
                      departmentCode: (customer as any).departmentCode || undefined,
                      parentSchoolName: (customer as any).parentSchoolName || undefined,
                      accountNumber: customer.id,
                      address: customer.billingAddress || '',
                      phone: customer.phone || '',
                      email: customer.email || '',
                      openingBalance: 0,
                      closingBalance: totalBalance,
                      finalBalance: totalBalance,
                      startDate: (customerInvoices.map(i => i.date).filter(Boolean).sort()[0]) || periodStart,
                      endDate: statementDate,
                      totalDebit,
                      totalCredit,
                      currency,
                      transactions: customerInvoices.map(inv => ({
                        date: inv.date,
                        reference: inv.invoiceNumber,
                        description: inv.notes || 'Invoice',
                        debit: inv.total || 0,
                        credit: inv.amountPaid || 0,
                        balance: inv.balanceDue || 0,
                      })),
                    } as any,
                  }),
              });
            }}
          >
            Send
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!customer}
            icon={<Printer className="w-3.5 h-3.5" strokeWidth={1.75} />}
            onClick={() => {
              const totalDebit = customerInvoices.reduce((s, i) => s + (i.total || 0), 0);
              const totalCredit = customerInvoices.reduce((s, i) => s + (i.amountPaid || 0), 0);
              openPrimePreview(
                'ACCOUNT_STATEMENT',
                {
                  number: `STMT-${customer?.id || '0'}`,
                  statementNumber: `STMT-${customer?.id || '0'}`,
                  date: statementDate,
                  clientName: customer?.companyName || '',
                  customerName: customer?.companyName || '',
                  departmentName: (customer as any)?.departmentName || ((customer as any)?.accountRole === 'department' ? customer?.companyName : undefined),
                  departmentCode: (customer as any)?.departmentCode || undefined,
                  parentSchoolName: (customer as any)?.parentSchoolName || undefined,
                  accountNumber: customer?.id,
                  address: customer?.billingAddress || '',
                  phone: customer?.phone || '',
                  email: customer?.email || '',
                  openingBalance: 0,
                  closingBalance: totalBalance,
                  finalBalance: totalBalance,
                  startDate: (customerInvoices.map(i => i.date).filter(Boolean).sort()[0]) || statementDate,
                  endDate: statementDate,
                  totalDebit,
                  totalCredit,
                  currency: currency,
                  transactions: customerInvoices.map(inv => ({
                    date: inv.date,
                    reference: inv.invoiceNumber,
                    description: inv.notes || 'Invoice',
                    debit: inv.total || 0,
                    credit: inv.amountPaid || 0,
                    balance: inv.balanceDue || 0,
                  })),
                },
                `Statement — ${customer?.companyName || ''}`
              );
            }}
          >
            Print Statement
          </Button>
        </div>
      </div>

      {/* Printable Document Body */}
      <div className="p-4 min-[600px]:p-8 space-y-6 overflow-y-auto text-body bg-white text-slate-900 font-sans">
        {!customer ? (
          <EmptyState
            title="No customers available"
            description="Create a customer account before generating a billing statement."
            icon={<FileText className="w-5 h-5" strokeWidth={1.75} />}
          />
        ) : (
          <>
          {/* Statement Header */}
          <div className="flex flex-wrap justify-between items-start gap-3 border-b pb-4">
            <div className="min-w-0">
              <h1 className="text-xl font-black uppercase text-slate-900 tracking-tight">
                {companyProfile.legalName}
              </h1>
              <div className="text-slate-600 text-2xs leading-relaxed mt-1">
                {companyProfile.address} · {companyProfile.cityStateZip}
                <br />
                Phone: {companyProfile.phone} · EIN: {companyProfile.ein}
              </div>
            </div>

            <div className="text-left min-[480px]:text-right">
              <div className="text-2xl font-black text-brand-800 tracking-wider">STATEMENT</div>
              <div className="font-mono text-body font-bold text-slate-700 mt-1">
                Period: {periodStart} → {periodEnd} · As of {asOf}
              </div>
            </div>
          </div>

          {/* Recipient Box */}
          <div className="p-4 rounded-lg bg-slate-50 border grid grid-cols-1 min-[480px]:grid-cols-2 gap-4">
            <div>
              <span className="text-2xs uppercase font-bold text-slate-400">To:</span>
              <div className="font-bold text-body text-slate-900 mt-0.5">{customer.companyName || customer.name}</div>
              {customer.billingAddress && <div className="text-slate-600">{customer.billingAddress}</div>}
              {customer.phone && <div className="text-slate-600">{customer.phone}</div>}
            </div>

            <div className="font-mono text-left min-[480px]:text-right space-y-1">
              <div>
                <span className="text-slate-500 font-sans text-2xs">Payment Terms: </span>
                <span className="font-semibold">{customer.terms}</span>
              </div>
              <div>
                <span className="text-slate-500 font-sans text-2xs">Total Balance Due: </span>
                <span className="font-black text-blue-700 text-body">{formatCurrency(totalBalance, currency)}</span>
              </div>
            </div>
          </div>

          {/* Activity Table */}
          <div>
            <h3 className="font-bold text-body uppercase tracking-wider mb-2 text-slate-800">
              Transaction Activity
            </h3>
            <DataTableShell className="rounded-lg border border-slate-300">
            <table className="w-full text-left">
              <thead className="bg-slate-100 font-bold text-2xs uppercase text-slate-700 border-b border-slate-300">
                <tr>
                  <th className="p-2 border-r">DATE</th>
                  <th className="p-2 border-r">TRANSACTION / INVOICE #</th>
                  <th className="p-2 border-r">DESCRIPTION</th>
                  <th className="p-2 text-right border-r">AMOUNT</th>
                  <th className="p-2 text-right border-r">PAYMENTS</th>
                  <th className="p-2 text-right">BALANCE DUE</th>
                  <th className="p-2 text-right no-print">ACTIONS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 font-mono text-body">
                <tr className="bg-slate-50">
                  <td className="p-2 border-r">{periodStart}</td>
                  <td className="p-2 border-r font-bold">—</td>
                  <td className="p-2 border-r font-sans">Opening balance</td>
                  <td className="p-2 text-right border-r">—</td>
                  <td className="p-2 text-right border-r">—</td>
                  <td className="p-2 text-right font-black">{formatCurrency(opening, currency)}</td>
                  <td className="p-2 no-print" />
                </tr>
                {txns.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-4 text-center text-slate-400 font-sans">No transactions in this period.</td>
                  </tr>
                ) : (
                  txns.map((t, idx) => (
                    <tr key={idx}>
                      <td className="p-2 border-r">{t.date}</td>
                      <td className="p-2 border-r font-bold text-blue-700">{t.ref}</td>
                      <td className="p-2 border-r font-sans truncate max-w-[200px]">{t.desc}</td>
                      <td className="p-2 text-right border-r font-bold">{t.debit ? formatCurrency(t.debit, currency) : '—'}</td>
                      <td className="p-2 text-right border-r text-emerald-700">{t.credit ? `-${formatCurrency(t.credit, currency)}` : '—'}</td>
                      <td className="p-2 text-right font-black text-slate-900">—</td>
                      <td className="p-2 no-print" />
                    </tr>
                  ))
                )}
                <tr className="bg-slate-50">
                  <td className="p-2 border-r">{periodEnd}</td>
                  <td className="p-2 border-r font-bold">—</td>
                  <td className="p-2 border-r font-sans">Closing balance</td>
                  <td className="p-2 text-right border-r">—</td>
                  <td className="p-2 text-right border-r">—</td>
                  <td className="p-2 text-right font-black">{formatCurrency(closing, currency)}</td>
                  <td className="p-2 no-print" />
                </tr>
              </tbody>
            </table>
            </DataTableShell>
          </div>

          {/* Aging Summary Buckets */}
          <div className="border border-slate-300 rounded overflow-hidden">
            <div className="bg-slate-100 p-2 font-bold text-2xs uppercase text-slate-700">
              Aging Analysis
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-300 text-center font-mono tabular-nums p-3">
              {([
                ['current', 'Current'],
                ['d1_30', '1 - 30 Days'],
                ['d31_60', '31 - 60 Days'],
                ['d61_90', '61 - 90 Days'],
                ['d90plus', '90+ Days'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setDrill(drill === key ? null : key)}
                  className={`py-1 sm:py-0 ${drill === key ? 'text-brand-700' : ''}`}
                >
                  <span className="text-2xs font-sans text-slate-600">{label}</span>
                  <div className="font-bold mt-1">{formatCurrency(agingBuckets[key].amount, currency)}</div>
                </button>
              ))}
            </div>
            {drill && (
              <div className="border-t border-slate-300 p-2 no-print">
                <div className="text-2xs font-bold uppercase text-slate-500 mb-1">Invoices in {drill}</div>
                {agingBuckets[drill].invoices.length === 0 ? (
                  <div className="text-body text-slate-500">No invoices.</div>
                ) : (
                  <table className="w-full text-body font-mono">
                    <thead><tr className="text-2xs text-slate-500"><th className="text-left">Invoice</th><th className="text-left">Due</th><th className="text-right">Outstanding</th><th className="text-right">Days</th></tr></thead>
                    <tbody>
                      {agingBuckets[drill].invoices.map(iv => (
                        <tr key={iv.ref}><td className="text-left">{iv.ref}</td><td className="text-left">{iv.due}</td><td className="text-right">{formatCurrency(iv.outstanding, currency)}</td><td className="text-right">{iv.days}</td></tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
            <div className="border-t border-slate-300 p-2 text-right font-bold text-body">
              Total Receivables: {formatCurrency(agingTotal, currency)}
            </div>
          </div>

          {/* Remittance Tear-off Slip */}
          <div className="border-t-2 border-dashed border-slate-400 pt-4 space-y-2">
            <div className="text-2xs uppercase font-bold text-slate-600">
              Please Detach and Return With Your Remittance
            </div>
            <div className="flex flex-wrap justify-between items-center gap-2 text-body font-mono">
              <div>
                Customer: <strong>{customer.companyName || customer.name}</strong>
              </div>
              <div className="text-right">
                Amount Enclosed: {currencySymbol}___________________
              </div>
            </div>
          </div>
          </>
        )}
      </div>
      <SendDocumentModal
        open={Boolean(sendStatementDoc)}
        onClose={() => setSendStatementDoc(null)}
        document={sendStatementDoc}
      />
    </ModalShell>
  );
};
