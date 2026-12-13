import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { Button, InlineAlert, LoadingState, PageHeader, PageShell, Panel, StatusBadge } from '../common/ui';
import { complianceApi, ComplianceCustomerStatement, ComplianceVendor1099Row } from '../../services/complianceApi';
import { commercialApi, ApiCustomer } from '../../services/commercialApi';
import { navigateByRecordReference } from '../../services/recordNavigation';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { FileText, Printer, Search } from 'lucide-react';

/**
 * Compliance & self-service center: customer statements (AR statement of
 * account) and vendor 1099-style disbursement summaries for a calendar year.
 * Read-only working papers; nothing here mutates the ledger.
 */
export const ComplianceView: React.FC = () => {
  const { companyProfile, triggerShortcutNotice, openPrimePreview, setCurrentView } = useAccounting();
  const currency = companyProfile.currency || 'K';

  const [apiCustomers, setApiCustomers] = useState<ApiCustomer[]>([]);
  const [statementLoading, setStatementLoading] = useState(false);
  const [vendor1099Loading, setVendor1099Loading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [custId, setCustId] = useState('');
  const [startDate, setStartDate] = useState(() => `${new Date().getFullYear()}-01-01`);
  const [endDate, setEndDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [year, setYear] = useState(() => new Date().getFullYear());

  const customer = useMemo(() => apiCustomers.find(c => String(c.id) === custId), [apiCustomers, custId]);

  useEffect(() => {
    (async () => {
      try {
        const list = await commercialApi.listCustomers();
        setApiCustomers(list);
        setCustId(prev => prev || (list[0] ? String(list[0].id) : ''));
      } catch {
        // Non-fatal: statement simply has no customers to choose.
      }
    })();
  }, []);

  const loadStatement = useCallback(async () => {
    if (!custId || !customer) return;
    setStatementLoading(true);
    setError(null);
    try {
      const stmt: ComplianceCustomerStatement = await complianceApi.customerStatement(
        Number(custId),
        startDate,
        endDate
      );
      setDetail(stmt);
    } catch (err: any) {
      setError(err?.message || 'Failed to load customer statement');
    } finally {
      setStatementLoading(false);
    }
  }, [custId, customer, startDate, endDate]);

  useEffect(() => { loadStatement(); }, [loadStatement]);

  const [detail, setDetail] = useState<ComplianceCustomerStatement | null>(null);
  const [vendor1099, setVendor1099] = useState<ComplianceVendor1099Row[] | null>(null);
  const [vendorSearch, setVendorSearch] = useState('');
  const [vendorSort, setVendorSort] = useState<'total_desc' | 'total_asc' | 'name_asc' | 'payments_desc'>('total_desc');

  const loadVendor1099 = useCallback(async () => {
    setVendor1099Loading(true);
    setError(null);
    try {
      const summary = await complianceApi.vendor1099Summary(Number(year));
      setVendor1099(summary.vendors);
    } catch (err: any) {
      setError(err?.message || 'Failed to load vendor summary');
    } finally {
      setVendor1099Loading(false);
    }
  }, [year]);

  useEffect(() => { loadVendor1099(); }, [loadVendor1099]);

  const handlePrintStatement = () => {
    if (!detail) {
      triggerShortcutNotice('Load a customer statement first', 'warning');
      return;
    }
    openPrimePreview(
      'ACCOUNT_STATEMENT',
      {
        number: `STMT-${detail.customerId}`,
        statementNumber: `STMT-${detail.customerId}`,
        date: detail.endDate,
        clientName: detail.customerName,
        customerName: detail.customerName,
        address: (detail as any).billingAddress || (detail as any).address || '',
        phone: (detail as any).phone || '',
        email: (detail as any).email || '',
        departmentName: (detail as any).departmentName || undefined,
        departmentCode: (detail as any).departmentCode || undefined,
        parentSchoolName: (detail as any).parentSchoolName || undefined,
        openingBalance: Number(detail.openingBalance) || 0,
        closingBalance: Number(detail.closingBalance) || 0,
        finalBalance: Number(detail.closingBalance) || 0,
        startDate: (detail as any).periodStart || (detail as any).startDate || startDate,
        endDate: (detail as any).periodEnd || (detail as any).endDate || endDate,
        totalDebit: Number(detail.totalInvoiced) || 0,
        totalCredit: (Number(detail.totalPaid) || 0) + (Number(detail.totalCredits) || 0),
        currency: currency,
        transactions: detail.lines.map(l => ({
          date: l.date,
          reference: l.reference,
          description: l.description || l.type,
          debit: Number(l.debit) || 0,
          credit: Number(l.credit) || 0,
          balance: Number(l.runningBalance) || 0,
        })),
      },
      `Statement — ${detail.customerName}`
    );
  };

  const filteredVendors = (vendor1099 || [])
    .filter(v => {
      const q = vendorSearch.trim().toLowerCase();
      if (!q) return true;
      return [v.companyName, v.tin].some(x => String(x || '').toLowerCase().includes(q));
    })
    .sort((a, b) => {
      if (vendorSort === 'total_asc') return Number(a.totalPaid || 0) - Number(b.totalPaid || 0);
      if (vendorSort === 'name_asc') return String(a.companyName || '').localeCompare(String(b.companyName || ''));
      if (vendorSort === 'payments_desc') return Number(b.paymentCount || 0) - Number(a.paymentCount || 0);
      return Number(b.totalPaid || 0) - Number(a.totalPaid || 0);
    });

  return (
    <PageShell>
      <PageHeader
        title="Compliance & Self-Service"
        subtitle="Customer statements (AR) and vendor 1099-style disbursement summaries."
        icon={<FileText className="h-5 w-5" />}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={handlePrintStatement}
            icon={<Printer className="h-3.5 w-3.5" />}
          >
            Print
          </Button>
        }
      />

      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      {/* Customer Statement */}
      <Panel title="Customer Statement" bodyClassName="p-4 space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <label className="block">
            <span className="app-label">Customer</span>
            <select value={custId} onChange={e => setCustId(e.target.value)} className="app-input">
              {apiCustomers.map(c => <option key={c.id} value={c.id}>{c.companyName || c.name}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="app-label">From</span>
            <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="app-input" />
          </label>
          <label className="block">
            <span className="app-label">To</span>
            <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="app-input" />
          </label>
          <div className="flex items-end">
            <Button
              variant="primary"
              onClick={loadStatement}
              loading={statementLoading}
              loadingLabel="Loading…"
              icon={<FileText className="h-3.5 w-3.5" />}
            >
              Load
            </Button>
          </div>
        </div>

        {statementLoading && !detail ? (
          <LoadingState label="Loading customer statement…" rows={3} />
        ) : detail ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-900 dark:text-white">{detail.customerName}</span>
              <span className="text-caption font-mono text-slate-500 dark:text-slate-400">{detail.startDate} → {detail.endDate}</span>
            </div>
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 text-xs sm:grid-cols-4 dark:border-white/10 dark:bg-white/[0.02]">
              <div>
                <span className="block text-2xs font-bold uppercase text-slate-500 dark:text-slate-400">Opening Balance</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">{formatCurrency(Number(detail.openingBalance), currency)}</span>
              </div>
              <div>
                <span className="block text-2xs font-bold uppercase text-slate-500 dark:text-slate-400">Total Invoiced</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">{formatCurrency(Number(detail.totalInvoiced), currency)}</span>
              </div>
              <div>
                <span className="block text-2xs font-bold uppercase text-slate-500 dark:text-slate-400">Total Paid</span>
                <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-300">{formatCurrency(Number(detail.totalPaid), currency)}</span>
              </div>
              <div>
                <span className="block text-2xs font-bold uppercase text-slate-500 dark:text-slate-400">Total Credits</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">{formatCurrency(Number(detail.totalCredits), currency)}</span>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase tracking-wider font-bold text-2xs border-b border-slate-200 dark:border-slate-800 select-none">
                  <tr>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Type</th>
                    <th className="px-4 py-3">Reference</th>
                    <th className="px-4 py-3 numeric-cell">Debit</th>
                    <th className="px-4 py-3 numeric-cell">Credit</th>
                    <th className="px-4 py-3 numeric-cell">Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                  {detail.lines.map((l, i) => (
                    <tr key={i} className="transition-colors hover:bg-slate-50 dark:hover:bg-slate-850/50">
                      <td className="px-4 py-3 whitespace-nowrap">{l.date}</td>
                      <td className="px-4 py-3 text-slate-500 dark:text-slate-400">{l.type}</td>
                      <td className="px-4 py-3 font-mono">
                        <RecordNumberLink
                          number={l.reference}
                          showIcon
                          title={`Open & highlight ${l.reference}`}
                          onClick={() =>
                            navigateByRecordReference({
                              number: l.reference,
                              recordId: (l as any).recordId ?? null,
                              recordType: (l as any).recordType || l.type,
                              setCurrentView,
                            })
                          }
                        />
                      </td>
                      <td className="px-4 py-3 numeric-cell font-mono">{l.debit ? formatCurrency(l.debit, currency) : ''}</td>
                      <td className="px-4 py-3 numeric-cell font-mono">{l.credit ? formatCurrency(l.credit, currency) : ''}</td>
                      <td className="px-4 py-3 numeric-cell font-mono font-semibold">{formatCurrency(l.runningBalance, currency)}</td>
                    </tr>
                  ))}
                  <tr className="bg-slate-50/70 font-bold dark:bg-white/[0.03]">
                    <td colSpan={4} className="px-4 py-3">Balance</td>
                    <td className="px-4 py-3 numeric-cell font-mono"></td>
                    <td className="px-4 py-3 numeric-cell font-mono">{formatCurrency(detail.closingBalance, currency)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </Panel>

      {/* Vendor 1099 summary */}
      <Panel title="Vendor 1099-Style Summary" bodyClassName="p-4 space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <label className="block">
            <span className="app-label">Year</span>
            <input
              type="number"
              min="2000"
              max="2100"
              value={year}
              onChange={e => setYear(Number(e.target.value))}
              className="app-input app-input-mono"
            />
          </label>
          <div className="flex items-end">
            <Button
              variant="primary"
              onClick={loadVendor1099}
              loading={vendor1099Loading}
              loadingLabel="Loading…"
              icon={<FileText className="h-3.5 w-3.5" />}
            >
              Load
            </Button>
          </div>
        </div>

        <div className="flex flex-nowrap items-center gap-2">
          <div className="relative w-64 min-w-44">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <input
              type="text"
              value={vendorSearch}
              onChange={e => setVendorSearch(e.target.value)}
              placeholder="Search vendor or TIN..."
              aria-label="Search vendors"
              className="app-input pl-8"
            />
          </div>
          <div className="w-44 min-w-28">
            <select
              aria-label="Sort vendors"
              value={vendorSort}
              onChange={e => setVendorSort(e.target.value as typeof vendorSort)}
              className="app-input"
            >
              <option value="total_desc">Total Paid (High–Low)</option>
              <option value="total_asc">Total Paid (Low–High)</option>
              <option value="name_asc">Vendor (A–Z)</option>
              <option value="payments_desc">Payments (High–Low)</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase tracking-wider font-bold text-2xs border-b border-slate-200 dark:border-slate-800 select-none">
              <tr>
                <th className="px-4 py-3">Vendor</th>
                <th className="px-4 py-3 numeric-cell">Payments</th>
                <th className="px-4 py-3 numeric-cell">TIN</th>
                <th className="px-4 py-3 numeric-cell">Total Paid</th>
                <th className="px-4 py-3 text-center">1099-Eligible</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
              {filteredVendors.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-slate-500 font-sans">
                    {!vendor1099 || vendor1099.length === 0 ? 'No vendors in this year.' : 'No vendors match your search.'}
                  </td>
                </tr>
              ) : (
                filteredVendors.map(v => (
                  <tr key={v.vendorId} className="transition-colors hover:bg-slate-50 dark:hover:bg-slate-850/50">
                    <td className="px-4 py-3 font-medium">{v.companyName}</td>
                    <td className="px-4 py-3 numeric-cell font-mono">{v.paymentCount}</td>
                    <td className="px-4 py-3 numeric-cell font-mono">{v.tin || '—'}</td>
                    <td className="px-4 py-3 numeric-cell font-mono font-semibold">{formatCurrency(v.totalPaid, currency)}</td>
                    <td className="px-4 py-3 text-center">
                      <StatusBadge tone={v.is1099Eligible ? 'success' : 'neutral'}>
                        {v.is1099Eligible ? 'Yes' : 'No'}
                      </StatusBadge>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {vendor1099 && vendor1099.length > 0 && (
              <tfoot className="bg-slate-50/70 font-bold dark:bg-white/[0.03]">
                <tr>
                  <td className="px-4 py-3">Total</td>
                  <td className="numeric-cell px-4 py-3"></td>
                  <td className="numeric-cell px-4 py-3"></td>
                  <td className="numeric-cell px-4 py-3 font-mono">{formatCurrency(vendor1099.reduce((s, v) => s + v.totalPaid, 0), currency)}</td>
                  <td className="numeric-cell px-4 py-3"></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </Panel>
    </PageShell>
  );
};