import React, { useCallback, useEffect, useState } from 'react';
import {
  FileText,
  LogOut,
  CheckCircle2,
  CreditCard,
  Truck,
  ShoppingBag,
  Send,
  Receipt,
  AlertCircle,
  Lock,
  ArrowLeft,
} from 'lucide-react';

interface PortalOverview {
  user: {
    id: number;
    fullName: string;
    email: string;
    portalRole: string;
    canViewConsolidated: boolean;
  };
  accounts: Array<{
    id: number;
    companyName: string;
    customerCode: string | null;
    accountRole: string;
    departmentCode: string | null;
    currencyCode: string;
    balance: number;
  }>;
  summary: {
    balanceDue: number;
    balanceDueFormatted: string;
    openQuotes: number;
    activeOrders: number;
    pendingPaymentClaims: number;
  };
  quotes: Array<{
    id: number;
    quoteNumber: string;
    customerId: number;
    title: string;
    status: string;
    version: number;
    total: number;
    currencyCode: string;
    validUntil: string | null;
  }>;
  orders: Array<{
    id: number;
    salesOrderNumber: string;
    customerId: number;
    status: string;
    total: number;
    currencyCode: string;
    orderDate: string;
    dueDate: string | null;
  }>;
  invoices: Array<{
    id: number;
    invoiceNumber: string;
    customerId: number;
    isSalesReceipt: boolean;
    status: string;
    total: number;
    amountPaid: number;
    balanceDue: number;
    currencyCode: string;
    invoiceDate: string;
    dueDate: string;
  }>;
  deliveries: Array<{
    id: number;
    deliveryNumber: string;
    customerId: number;
    status: string;
    dispatchDate: string;
    deliveredAt: string | null;
    recipientName: string | null;
  }>;
  paymentNotifications: Array<{
    id: number;
    customerId: number;
    invoiceId: number | null;
    paymentMethod: string;
    referenceNumber: string;
    amountClaimed: number;
    currencyCode: string;
    paymentDate: string;
    status: string;
    reviewNote: string | null;
  }>;
}

type PortalTab = 'quotes' | 'orders' | 'invoices' | 'statement' | 'deliveries' | 'payments' | 'enquiry';

function money(val: number, cur = 'MWK') {
  return `${cur} ${Number(val || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const CustomerPortalPage: React.FC = () => {
  const [checkingSession, setCheckingSession] = useState(true);
  const [overview, setOverview] = useState<PortalOverview | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const [tab, setTab] = useState<PortalTab>('quotes');
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Statement state
  const today = new Date().toISOString().slice(0, 10);
  const [stmtStart, setStmtStart] = useState(`${today.slice(0, 4)}-01-01`);
  const [stmtEnd, setStmtEnd] = useState(today);
  const [stmtCustomerId, setStmtCustomerId] = useState<string>('');
  const [statement, setStatement] = useState<any | null>(null);
  const [stmtLoading, setStmtLoading] = useState(false);

  // Payment notification state
  const [payInvoiceId, setPayInvoiceId] = useState('');
  const [payMethod, setPayMethod] = useState('bank_transfer');
  const [payRef, setPayRef] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(today);
  const [payNotes, setPayNotes] = useState('');
  const [paySubmitting, setPaySubmitting] = useState(false);

  // Enquiry state
  const [enqSubject, setEnqSubject] = useState('');
  const [enqMessage, setEnqMessage] = useState('');
  const [enqSubmitting, setEnqSubmitting] = useState(false);
  const [myEnquiries, setMyEnquiries] = useState<
    Array<{
      id: number;
      enquiryNumber: string;
      enquiryType: string;
      status: string;
      message: string | null;
      createdAt: string;
    }>
  >([]);

  const fetchOverview = useCallback(async () => {
    try {
      const res = await fetch('/api/portal/me', { credentials: 'include' });
      if (res.status === 401) {
        setOverview(null);
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not load portal');
      setOverview(data);
      if (data.accounts?.length && !stmtCustomerId) {
        setStmtCustomerId(String(data.accounts[0].id));
      }
      const enqRes = await fetch('/api/portal/enquiries', { credentials: 'include' });
      if (enqRes.ok) {
        const enqJson = await enqRes.json();
        setMyEnquiries(Array.isArray(enqJson.enquiries) ? enqJson.enquiries : []);
      }
    } catch {
      setOverview(null);
    } finally {
      setCheckingSession(false);
    }
  }, [stmtCustomerId]);

  useEffect(() => {
    fetchOverview();
  }, [fetchOverview]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoggingIn(true);
    setAuthError(null);
    try {
      const res = await fetch('/api/portal/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Sign in failed');
      setPassword('');
      await fetchOverview();
    } catch (err: any) {
      setAuthError(err?.message || 'Invalid email or password.');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await fetch('/api/portal/auth/logout', { method: 'POST', credentials: 'include' });
    setOverview(null);
    setStatement(null);
    setNotice(null);
  };

  const handleAcceptQuote = async (quoteId: number, quoteNumber: string) => {
    setNotice(null);
    try {
      const res = await fetch(`/api/portal/quotes/${quoteId}/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ note: 'Accepted via customer self-service portal' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not accept quotation');
      setNotice({ kind: 'ok', text: `Quotation ${quoteNumber} formally accepted.` });
      await fetchOverview();
    } catch (err: any) {
      setNotice({ kind: 'err', text: err?.message || 'Acceptance failed.' });
    }
  };

  const loadStatement = async () => {
    setStmtLoading(true);
    setNotice(null);
    try {
      const qs = new URLSearchParams({ periodStart: stmtStart, periodEnd: stmtEnd });
      if (stmtCustomerId) qs.set('customerId', stmtCustomerId);
      const res = await fetch(`/api/portal/statement?${qs.toString()}`, { credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not load statement');
      setStatement(data.statement || null);
    } catch (err: any) {
      setNotice({ kind: 'err', text: err?.message || 'Could not load statement.' });
    } finally {
      setStmtLoading(false);
    }
  };

  const submitPaymentNotice = async (e: React.FormEvent) => {
    e.preventDefault();
    setPaySubmitting(true);
    setNotice(null);
    try {
      const res = await fetch('/api/portal/payment-notifications', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': `pay-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        },
        credentials: 'include',
        body: JSON.stringify({
          invoiceId: payInvoiceId ? Number(payInvoiceId) : null,
          paymentMethod: payMethod,
          referenceNumber: payRef.trim(),
          amountClaimed: Number(payAmount),
          paymentDate: payDate,
          notes: payNotes.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not submit payment notification');
      setNotice({
        kind: 'ok',
        text: data.verificationNotice || 'Payment notification submitted for manual finance verification.',
      });
      setPayRef('');
      setPayAmount('');
      setPayNotes('');
      await fetchOverview();
    } catch (err: any) {
      setNotice({ kind: 'err', text: err?.message || 'Submission failed.' });
    } finally {
      setPaySubmitting(false);
    }
  };

  const submitEnquiry = async (e: React.FormEvent) => {
    e.preventDefault();
    setEnqSubmitting(true);
    setNotice(null);
    try {
      const res = await fetch('/api/portal/enquiries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          enquiryType: 'quote_request',
          message: `${enqSubject ? `${enqSubject}\n` : ''}${enqMessage}`.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not send request');
      setNotice({ kind: 'ok', text: `Request ${data.enquiry?.enquiry_number || ''} submitted to our sales team.` });
      setEnqSubject('');
      setEnqMessage('');
      await fetchOverview();
    } catch (err: any) {
      setNotice({ kind: 'err', text: err?.message || 'Request failed.' });
    } finally {
      setEnqSubmitting(false);
    }
  };

  if (checkingSession) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#faf8f4] text-xs font-medium text-slate-500">
        Loading Customer Portal...
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#faf8f4] px-4 py-10">
        <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="bg-[#0f4c4a] px-6 py-5 text-white">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#d99a1c] font-bold text-[#0f4c4a]">
                PP
              </div>
              <div>
                <h1 className="text-base font-bold">Prime PRINTING — Customer Portal</h1>
                <p className="text-[11px] text-teal-100">Quality • Reliable • Affordable.</p>
              </div>
            </div>
          </div>
          <form onSubmit={handleLogin} className="space-y-4 p-6 text-xs">
            <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-[#faf8f4] px-3 py-2 text-[11px] text-slate-600">
              <Lock className="h-3.5 w-3.5 shrink-0 text-[#0f4c4a]" />
              <span>Dedicated customer sign-in. Contact Prime Printing if you need portal access.</span>
            </div>
            <label className="block">
              <span className="font-semibold text-slate-700">Email address</span>
              <input
                type="email"
                required
                value={email}
                onChange={e => setEmail(e.target.value)}
                autoComplete="email"
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0f4c4a] focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-700">Password</span>
              <input
                type="password"
                required
                value={password}
                onChange={e => setPassword(e.target.value)}
                autoComplete="current-password"
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm focus:border-[#0f4c4a] focus:outline-none"
              />
            </label>
            {authError && (
              <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{authError}</span>
              </div>
            )}
            <button
              type="submit"
              disabled={loggingIn}
              className="h-10 w-full rounded-lg bg-[#0f4c4a] text-xs font-bold text-white transition hover:bg-teal-900 disabled:opacity-60"
            >
              {loggingIn ? 'Signing in...' : 'Sign in to Portal'}
            </button>
            <div className="flex items-center justify-between pt-1 text-[11px]">
              <a href="/catalogue" className="inline-flex items-center gap-1 font-medium text-[#0f4c4a] hover:underline">
                <ArrowLeft className="h-3 w-3" />
                Browse Catalogue
              </a>
              <a href="/" className="text-slate-500 hover:underline">
                Staff ERP Sign In
              </a>
            </div>
          </form>
        </div>
      </div>
    );
  }

  const primaryCur = overview.accounts[0]?.currencyCode || 'MWK';

  return (
    <div className="min-h-screen bg-[#faf8f4] text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-[#0f4c4a] text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#d99a1c] font-bold text-[#0f4c4a]">
              PP
            </div>
            <div>
              <div className="text-sm font-bold">{overview.user.fullName}</div>
              <div className="text-[11px] text-teal-100">{overview.user.email}</div>
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs font-semibold">
            <a href="/catalogue" className="rounded-lg border border-white/25 bg-white/10 px-3 py-1.5 hover:bg-white/20">
              Catalogue
            </a>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-1.5 hover:bg-white/25"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-5 sm:px-6">
        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-[11px] font-semibold text-slate-500 uppercase">Balance Due</div>
            <div className="mt-1 text-lg font-bold text-[#0f4c4a] tabular-nums">
              {primaryCur} {overview.summary.balanceDueFormatted}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-[11px] font-semibold text-slate-500 uppercase">Open Quotes</div>
            <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums">{overview.summary.openQuotes}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-[11px] font-semibold text-slate-500 uppercase">Active Orders</div>
            <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums">{overview.summary.activeOrders}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-[11px] font-semibold text-slate-500 uppercase">Pending Verifications</div>
            <div className="mt-1 text-lg font-bold text-amber-700 tabular-nums">
              {overview.summary.pendingPaymentClaims}
            </div>
          </div>
        </section>

        {notice && (
          <div
            className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-xs font-medium ${
              notice.kind === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {notice.kind === 'ok' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
            <span>{notice.text}</span>
          </div>
        )}

        <div className="flex gap-1.5 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1.5 text-xs font-semibold">
          {(
            [
              ['quotes', 'Quotes', FileText],
              ['orders', 'Orders', ShoppingBag],
              ['invoices', 'Invoices', Receipt],
              ['statement', 'Statement', FileText],
              ['deliveries', 'Deliveries', Truck],
              ['payments', 'Notify Payment', CreditCard],
              ['enquiry', 'New Request', Send],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 transition ${
                tab === id ? 'bg-[#0f4c4a] text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>

        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          {tab === 'quotes' && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[600px] text-left text-xs">
                <thead className="border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase">
                  <tr>
                    <th className="py-2 pr-3">Quote #</th>
                    <th className="py-2 pr-3">Title</th>
                    <th className="py-2 pr-3">Ver</th>
                    <th className="py-2 pr-3">Valid Until</th>
                    <th className="py-2 pr-3 text-right">Total</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.quotes.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-400">
                        No quotations found for your account.
                      </td>
                    </tr>
                  ) : (
                    overview.quotes.map(q => (
                      <tr key={q.id}>
                        <td className="py-2.5 pr-3 font-mono font-semibold">{q.quoteNumber}</td>
                        <td className="py-2.5 pr-3">{q.title}</td>
                        <td className="py-2.5 pr-3">v{q.version}</td>
                        <td className="py-2.5 pr-3">{q.validUntil || '—'}</td>
                        <td className="py-2.5 pr-3 text-right font-mono tabular-nums">
                          {money(q.total, q.currencyCode)}
                        </td>
                        <td className="py-2.5 pr-3 capitalize">{q.status.replace(/_/g, ' ')}</td>
                        <td className="py-2.5 text-right">
                          {q.status === 'sent' && overview.user.portalRole !== 'department_viewer' ? (
                            <button
                              type="button"
                              onClick={() => handleAcceptQuote(q.id, q.quoteNumber)}
                              className="rounded-lg bg-[#0f4c4a] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-teal-900"
                            >
                              Accept Quote
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              {q.status === 'sent' ? 'View only' : '—'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'orders' && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[540px] text-left text-xs">
                <thead className="border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase">
                  <tr>
                    <th className="py-2 pr-3">Order #</th>
                    <th className="py-2 pr-3">Order Date</th>
                    <th className="py-2 pr-3">Due Date</th>
                    <th className="py-2 pr-3 text-right">Total</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.orders.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-400">
                        No sales orders found.
                      </td>
                    </tr>
                  ) : (
                    overview.orders.map(o => (
                      <tr key={o.id}>
                        <td className="py-2.5 pr-3 font-mono font-semibold">{o.salesOrderNumber}</td>
                        <td className="py-2.5 pr-3">{o.orderDate}</td>
                        <td className="py-2.5 pr-3">{o.dueDate || '—'}</td>
                        <td className="py-2.5 pr-3 text-right font-mono tabular-nums">
                          {money(o.total, o.currencyCode)}
                        </td>
                        <td className="py-2.5 capitalize">{o.status.replace(/_/g, ' ')}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'invoices' && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[620px] text-left text-xs">
                <thead className="border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase">
                  <tr>
                    <th className="py-2 pr-3">Document #</th>
                    <th className="py-2 pr-3">Date</th>
                    <th className="py-2 pr-3">Due</th>
                    <th className="py-2 pr-3 text-right">Total</th>
                    <th className="py-2 pr-3 text-right">Balance Due</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.invoices.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        No posted invoices or receipts found.
                      </td>
                    </tr>
                  ) : (
                    overview.invoices.map(i => (
                      <tr key={i.id}>
                        <td className="py-2.5 pr-3 font-mono font-semibold">{i.invoiceNumber}</td>
                        <td className="py-2.5 pr-3">{i.invoiceDate}</td>
                        <td className="py-2.5 pr-3">{i.dueDate}</td>
                        <td className="py-2.5 pr-3 text-right font-mono tabular-nums">
                          {money(i.total, i.currencyCode)}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono font-semibold tabular-nums">
                          {money(i.balanceDue, i.currencyCode)}
                        </td>
                        <td className="py-2.5 capitalize">{i.status.replace(/_/g, ' ')}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'statement' && (
            <div className="space-y-4 text-xs">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                {overview.accounts.length > 1 && (
                  <label className="block">
                    <span className="font-semibold text-slate-600">Account</span>
                    <select
                      value={stmtCustomerId}
                      onChange={e => setStmtCustomerId(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 sm:w-auto"
                    >
                      {overview.accounts.map(a => (
                        <option key={a.id} value={a.id}>
                          {a.companyName}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="block">
                  <span className="font-semibold text-slate-600">From</span>
                  <input
                    type="date"
                    value={stmtStart}
                    onChange={e => setStmtStart(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5 sm:w-auto"
                  />
                </label>
                <label className="block">
                  <span className="font-semibold text-slate-600">To</span>
                  <input
                    type="date"
                    value={stmtEnd}
                    onChange={e => setStmtEnd(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5 sm:w-auto"
                  />
                </label>
                <button
                  type="button"
                  onClick={loadStatement}
                  disabled={stmtLoading}
                  className="h-9 rounded-lg bg-[#0f4c4a] px-4 font-semibold text-white hover:bg-teal-900 disabled:opacity-60"
                >
                  {stmtLoading ? 'Loading...' : 'Load Statement'}
                </button>
              </div>
              {statement ? (
                <div className="space-y-3 rounded-xl border border-slate-200 bg-[#faf8f4] p-4">
                  <div className="flex flex-wrap gap-4 text-xs">
                    <div>
                      <span className="text-slate-500">Opening: </span>
                      <span className="font-mono font-bold">
                        {money(Number(statement.openingBalance || 0), primaryCur)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Closing: </span>
                      <span className="font-mono font-bold text-[#0f4c4a]">
                        {money(Number(statement.closingBalance || 0), primaryCur)}
                      </span>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[480px] text-left text-xs">
                      <thead className="border-b border-slate-300 text-[11px] text-slate-500 uppercase">
                        <tr>
                          <th className="py-1.5 pr-3">Date</th>
                          <th className="py-1.5 pr-3">Reference</th>
                          <th className="py-1.5 pr-3">Description</th>
                          <th className="py-1.5 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {(statement.lines || []).map((ln: any, idx: number) => (
                          <tr key={idx}>
                            <td className="py-1.5 pr-3">{String(ln.date || ln.txnDate || '').slice(0, 10)}</td>
                            <td className="py-1.5 pr-3 font-mono">{ln.reference || ln.docNumber || '—'}</td>
                            <td className="py-1.5 pr-3">{ln.description || ln.type || '—'}</td>
                            <td className="py-1.5 text-right font-mono tabular-nums">
                              {money(Number(ln.amount ?? ln.debit ?? ln.credit ?? 0), primaryCur)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <p className="text-slate-500">Select a date range and load your statement.</p>
              )}
            </div>
          )}

          {tab === 'deliveries' && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[500px] text-left text-xs">
                <thead className="border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase">
                  <tr>
                    <th className="py-2 pr-3">Delivery #</th>
                    <th className="py-2 pr-3">Dispatch Date</th>
                    <th className="py-2 pr-3">Recipient</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.deliveries.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-slate-400">
                        No deliveries recorded yet.
                      </td>
                    </tr>
                  ) : (
                    overview.deliveries.map(d => (
                      <tr key={d.id}>
                        <td className="py-2.5 pr-3 font-mono font-semibold">{d.deliveryNumber}</td>
                        <td className="py-2.5 pr-3">{d.dispatchDate}</td>
                        <td className="py-2.5 pr-3">{d.recipientName || '—'}</td>
                        <td className="py-2.5 capitalize">{d.status.replace(/_/g, ' ')}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'payments' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <form onSubmit={submitPaymentNotice} className="space-y-3 text-xs">
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
                  <strong>Manual verification required:</strong> Submitting a payment notification
                  does not automatically settle an invoice or generate an official receipt. Our
                  finance team verifies the reference against bank or mobile-money records.
                </div>
                <label className="block">
                  <span className="font-semibold text-slate-700">Invoice (optional)</span>
                  <select
                    value={payInvoiceId}
                    onChange={e => setPayInvoiceId(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5"
                  >
                    <option value="">General account payment</option>
                    {overview.invoices
                      .filter(i => !i.isSalesReceipt && i.balanceDue > 0)
                      .map(i => (
                        <option key={i.id} value={i.id}>
                          {i.invoiceNumber} — due {money(i.balanceDue, i.currencyCode)}
                        </option>
                      ))}
                  </select>
                </label>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="font-semibold text-slate-700">Payment method</span>
                    <select
                      value={payMethod}
                      onChange={e => setPayMethod(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5"
                    >
                      <option value="bank_transfer">Bank Transfer</option>
                      <option value="mobile_money">Mobile Money</option>
                      <option value="cheque">Cheque</option>
                      <option value="cash_deposit">Cash Deposit</option>
                      <option value="other">Other</option>
                    </select>
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Payment date</span>
                    <input
                      type="date"
                      required
                      value={payDate}
                      onChange={e => setPayDate(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5"
                    />
                  </label>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="font-semibold text-slate-700">Transaction reference *</span>
                    <input
                      type="text"
                      required
                      value={payRef}
                      onChange={e => setPayRef(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5 font-mono"
                    />
                  </label>
                  <label className="block">
                    <span className="font-semibold text-slate-700">Amount paid *</span>
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      required
                      value={payAmount}
                      onChange={e => setPayAmount(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5 tabular-nums"
                    />
                  </label>
                </div>
                <label className="block">
                  <span className="font-semibold text-slate-700">Notes</span>
                  <textarea
                    rows={2}
                    value={payNotes}
                    onChange={e => setPayNotes(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                  />
                </label>
                <button
                  type="submit"
                  disabled={paySubmitting}
                  className="h-9 w-full rounded-lg bg-[#0f4c4a] font-semibold text-white hover:bg-teal-900 disabled:opacity-60"
                >
                  {paySubmitting ? 'Submitting...' : 'Submit Payment Notification'}
                </button>
              </form>

              <div className="space-y-2 text-xs">
                <h3 className="font-bold text-slate-800">Submitted Payment Claims</h3>
                {overview.paymentNotifications.length === 0 ? (
                  <p className="text-slate-400">No payment notifications submitted yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {overview.paymentNotifications.map(p => (
                      <div key={p.id} className="flex items-start justify-between gap-2 p-3">
                        <div>
                          <div className="font-mono font-semibold">{p.referenceNumber}</div>
                          <div className="text-[11px] text-slate-500">
                            {p.paymentDate} • {p.paymentMethod.replace(/_/g, ' ')}
                          </div>
                          {p.reviewNote && <div className="mt-1 text-[11px] text-slate-600">{p.reviewNote}</div>}
                        </div>
                        <div className="text-right">
                          <div className="font-mono font-bold tabular-nums">
                            {money(p.amountClaimed, p.currencyCode)}
                          </div>
                          <div className="text-[10px] font-semibold uppercase text-amber-700">
                            {p.status.replace(/_/g, ' ')}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'enquiry' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <form onSubmit={submitEnquiry} className="space-y-3 text-xs">
                <label className="block">
                  <span className="font-semibold text-slate-700">Subject</span>
                  <input
                    type="text"
                    value={enqSubject}
                    onChange={e => setEnqSubject(e.target.value)}
                    placeholder="e.g., Term 2 Exam Paper Printing"
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-2.5"
                  />
                </label>
                <label className="block">
                  <span className="font-semibold text-slate-700">Request details *</span>
                  <textarea
                    rows={4}
                    required
                    value={enqMessage}
                    onChange={e => setEnqMessage(e.target.value)}
                    placeholder="Describe items, quantities, specs, and desired delivery date..."
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </label>
                <button
                  type="submit"
                  disabled={enqSubmitting}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0f4c4a] px-4 font-semibold text-white hover:bg-teal-900 disabled:opacity-60"
                >
                  <Send className="h-3.5 w-3.5" />
                  {enqSubmitting ? 'Sending...' : 'Send Quote Request'}
                </button>
              </form>
              <div className="space-y-2 text-xs">
                <h3 className="font-bold text-slate-800">My Submitted Requests</h3>
                {myEnquiries.length === 0 ? (
                  <p className="text-slate-400">No requests submitted yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {myEnquiries.map(enq => (
                      <div key={enq.id} className="flex items-start justify-between gap-2 p-3">
                        <div className="min-w-0">
                          <div className="font-mono font-semibold">{enq.enquiryNumber}</div>
                          <div className="truncate text-[11px] text-slate-500">{enq.message || '—'}</div>
                          <div className="text-[10px] text-slate-400">{String(enq.createdAt).slice(0, 10)}</div>
                        </div>
                        <span className="shrink-0 rounded bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-700">
                          {enq.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
};
