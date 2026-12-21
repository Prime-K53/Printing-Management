import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Download,
  Eye,
  FileSpreadsheet,
  History,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Truck,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import {
  Button,
  DataTableShell,
  EmptyState,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  MetricTile,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  PageHeader,
  PageShell,
  Panel,
  Select,
  StatusBadge,
  Tabs,
  Textarea,
  type TabOption,
  type Tone,
} from '../common/ui';
import {
  salesExchangeApi,
  type ExchangeDashboardCounts,
  type ExchangeLookupResponse,
  type ExchangeReason,
  type ExchangeReportResponse,
  type ExchangeReportType,
  type ReturnPolicy,
  type SalesExchangeDetail,
  type SalesExchangeSummary,
} from '../../services/salesExchangeApi';

type MainTab = 'dashboard' | 'register' | 'reports' | 'reasons';

const REPORT_OPTIONS: Array<{ id: ExchangeReportType; label: string }> = [
  { id: 'register', label: 'Sales Exchange Register' },
  { id: 'details', label: 'Exchange Details Report' },
  { id: 'by-product', label: 'Defective Products by Product' },
  { id: 'reasons', label: 'Exchange Reasons Analysis' },
  { id: 'by-customer', label: 'Exchanges by Customer / School' },
  { id: 'destructions', label: 'Printed Product Destruction Register' },
  { id: 'inspections', label: 'Stationery Inspection & Stock Disposition' },
  { id: 'production', label: 'Replacement Production Report' },
  { id: 'deliveries', label: 'Replacement Delivery Report' },
  { id: 'transport-costs', label: 'Internal Exchange Transport Costs' },
];

const STATUS_TONE: Record<string, Tone> = {
  draft: 'neutral',
  submitted: 'info',
  awaiting_approval: 'warning',
  approved: 'info',
  rejected: 'danger',
  awaiting_return: 'warning',
  partially_returned: 'warning',
  return_received: 'info',
  awaiting_inspection: 'warning',
  partially_inspected: 'warning',
  inspection_completed: 'success',
  awaiting_destruction: 'danger',
  partially_destroyed: 'warning',
  destruction_completed: 'success',
  awaiting_production: 'warning',
  in_production: 'purple',
  replacement_ready: 'success',
  awaiting_replacement_delivery: 'warning',
  partially_completed: 'warning',
  partially_delivered: 'warning',
  completed: 'success',
  closed: 'neutral',
  cancelled: 'danger',
  not_applicable: 'neutral',
  insufficient_stock: 'danger',
};

function labelStatus(s: string | null | undefined): string {
  if (!s) return '—';
  return s
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export const SalesExchangeView: React.FC = () => {
  const { activeCompany } = useAuth();
  const { companyProfile } = useAccounting();
  const currency = companyProfile?.currency || 'MWK';
  const userRole = activeCompany?.role || 'Read-Only';
  const isAdmin = userRole === 'Administrator';
  const isReadOnly = userRole === 'Read-Only';

  const [activeTab, setActiveTab] = useState<MainTab>('dashboard');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null);

  const [dashboard, setDashboard] = useState<ExchangeDashboardCounts | null>(null);
  const [exchanges, setExchanges] = useState<SalesExchangeSummary[]>([]);
  const [reasons, setReasons] = useState<ExchangeReason[]>([]);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [deadlineFilter, setDeadlineFilter] = useState('');

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [lookup, setLookup] = useState<ExchangeLookupResponse>({
    customers: [],
    invoices: [],
    deliveries: [],
    lines: [],
  });
  const [formCustomerId, setFormCustomerId] = useState('');
  const [formInvoiceId, setFormInvoiceId] = useState('');
  const [formDeliveryId, setFormDeliveryId] = useState('');
  const [formLineId, setFormLineId] = useState('');
  const [formQty, setFormQty] = useState('');
  const [formReasonId, setFormReasonId] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formInternalNotes, setFormInternalNotes] = useState('');
  const [formReportedDate, setFormReportedDate] = useState(todayIso());
  const [formLateExceptionReq, setFormLateExceptionReq] = useState(false);
  const [formSubmitting, setFormSubmitting] = useState(false);

  // Detail workspace modal
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<SalesExchangeDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  // Detail inline form states
  const [approvePolicy, setApprovePolicy] = useState<ReturnPolicy>('return_before_replacement');
  const [approveNote, setApproveNote] = useState('');
  const [approveLateReason, setApproveLateReason] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [returnQty, setReturnQty] = useState('');
  const [returnDate, setReturnDate] = useState(todayIso());
  const [returnMode, setReturnMode] = useState('company_vehicle');
  const [returnNotes, setReturnNotes] = useState('');
  const [inspReusable, setInspReusable] = useState('0');
  const [inspDamaged, setInspDamaged] = useState('0');
  const [inspDate, setInspDate] = useState(todayIso());
  const [inspNotes, setInspNotes] = useState('');
  const [destQty, setDestQty] = useState('');
  const [destMethod, setDestMethod] = useState('shredding');
  const [destReason, setDestReason] = useState('');
  const [destResponsible, setDestResponsible] = useState('');
  const [destDate, setDestDate] = useState(todayIso());
  const [destConfirmed, setDestConfirmed] = useState(false);
  const [destPhotoFile, setDestPhotoFile] = useState<File | null>(null);
  const [issueQty, setIssueQty] = useState('');
  const [issueNotes, setIssueNotes] = useState('');
  const [delivQty, setDelivQty] = useState('');
  const [delivRecipient, setDelivRecipient] = useState('');
  const [delivDriver, setDelivDriver] = useState('');
  const [delivVehicle, setDelivVehicle] = useState('');
  const [delivRef, setDelivRef] = useState('');
  const [tcType, setTcType] = useState('defective_collection');
  const [tcAmount, setTcAmount] = useState('');
  const [tcTransporter, setTcTransporter] = useState('');
  const [tcRef, setTcRef] = useState('');
  const [tcDesc, setTcDesc] = useState('');
  const [closureNotes, setClosureNotes] = useState('');
  const [cancelReason, setCancelReason] = useState('');

  // Reports tab
  const [reportType, setReportType] = useState<ExchangeReportType>('register');
  const [reportStartDate, setReportStartDate] = useState('');
  const [reportEndDate, setReportEndDate] = useState('');
  const [reportData, setReportData] = useState<ExchangeReportResponse | null>(null);
  const [reportLoading, setReportLoading] = useState(false);

  // Reasons tab (admin)
  const [newReasonLabel, setNewReasonLabel] = useState('');
  const [newReasonDesc, setNewReasonDesc] = useState('');
  const [newReasonApplies, setNewReasonApplies] = useState<'all' | 'printed_product' | 'stationery'>('all');

  const showNotice = useCallback((tone: 'success' | 'error' | 'info', text: string) => {
    setNotice({ tone, text });
  }, []);

  const loadCore = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [dash, listRes, reasonRes] = await Promise.all([
        salesExchangeApi.getDashboard(),
        salesExchangeApi.list({
          search: search || undefined,
          status: statusFilter || undefined,
          productCategory: categoryFilter || undefined,
          isLate: deadlineFilter === 'late' ? true : deadlineFilter === 'ontime' ? false : undefined,
        }),
        salesExchangeApi.listReasons(true),
      ]);
      setDashboard(dash);
      setExchanges(listRes.exchanges);
      setReasons(reasonRes.reasons);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load sales exchanges');
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, categoryFilter, deadlineFilter]);

  useEffect(() => {
    void loadCore();
  }, [loadCore]);

  const loadDetail = useCallback(async (id: number) => {
    setDetailLoading(true);
    try {
      const d = await salesExchangeApi.getById(id);
      setDetail(d);
      const ex = d.exchange;
      setReturnQty(String(Math.max(0, ex.requestedQty - ex.returnedQty) || ex.requestedQty));
      setDestQty(String(Math.max(0, ex.returnedQty - ex.destroyedQty) || ''));
      setIssueQty(String(Math.max(0, ex.requestedQty - ex.issuedQty) || ''));
      setDelivQty(
        String(
          Math.max(
            0,
            (ex.productCategory === 'printed_product' ? ex.producedQty : ex.issuedQty) - ex.deliveredReplacementQty
          ) || ''
        )
      );
      setDelivRecipient(d.delivery.recipientName || '');
      setDestReason(ex.reasonLabel || '');
    } catch (err: any) {
      showNotice('error', err?.message || 'Failed to load exchange details');
    } finally {
      setDetailLoading(false);
    }
  }, [showNotice]);

  const openDetail = useCallback((id: number) => {
    setSelectedId(id);
    void loadDetail(id);
  }, [loadDetail]);

  // Create modal cascading lookups
  const openCreateModal = useCallback(async () => {
    setCreateOpen(true);
    setFormCustomerId('');
    setFormInvoiceId('');
    setFormDeliveryId('');
    setFormLineId('');
    setFormQty('');
    setFormReasonId('');
    setFormDescription('');
    setFormInternalNotes('');
    setFormReportedDate(todayIso());
    setFormLateExceptionReq(false);
    try {
      const lk = await salesExchangeApi.getLookup({});
      setLookup(lk);
    } catch (err: any) {
      showNotice('error', err?.message || 'Failed to load customers');
    }
  }, [showNotice]);

  const onSelectCustomer = async (cid: string) => {
    setFormCustomerId(cid);
    setFormInvoiceId('');
    setFormDeliveryId('');
    setFormLineId('');
    if (!cid) return;
    const lk = await salesExchangeApi.getLookup({ customerId: Number(cid) });
    setLookup(lk);
  };

  const onSelectInvoice = async (invId: string) => {
    setFormInvoiceId(invId);
    setFormDeliveryId('');
    setFormLineId('');
    if (!invId || !formCustomerId) return;
    const lk = await salesExchangeApi.getLookup({ customerId: Number(formCustomerId), invoiceId: Number(invId) });
    setLookup(lk);
  };

  const onSelectDelivery = async (delId: string) => {
    setFormDeliveryId(delId);
    setFormLineId('');
    if (!delId || !formInvoiceId || !formCustomerId) return;
    const lk = await salesExchangeApi.getLookup({
      customerId: Number(formCustomerId),
      invoiceId: Number(formInvoiceId),
      deliveryNoteId: Number(delId),
    });
    setLookup(lk);
  };

  const selectedLine = useMemo(
    () => lookup.lines.find(l => String(l.invoiceLineId) === formLineId) || null,
    [lookup.lines, formLineId]
  );

  const selectedDelivery = useMemo(
    () => lookup.deliveries.find(d => String(d.id) === formDeliveryId) || null,
    [lookup.deliveries, formDeliveryId]
  );

  const isFormLate = useMemo(() => {
    if (!selectedDelivery) return false;
    return formReportedDate > selectedDelivery.deadlineDate;
  }, [selectedDelivery, formReportedDate]);

  const applicableReasons = useMemo(
    () =>
      reasons.filter(
        r => r.isActive && (!selectedLine || r.appliesTo === 'all' || r.appliesTo === selectedLine.productCategory)
      ),
    [reasons, selectedLine]
  );

  const handleCreateSubmit = async (submitNow: boolean) => {
    if (!formCustomerId || !formInvoiceId || !formDeliveryId || !formLineId || !formReasonId || !formQty) {
      showNotice('error', 'Please complete all required exchange request fields.');
      return;
    }
    setFormSubmitting(true);
    try {
      const created = await salesExchangeApi.create({
        customerId: Number(formCustomerId),
        invoiceId: Number(formInvoiceId),
        invoiceLineId: Number(formLineId),
        deliveryNoteId: Number(formDeliveryId),
        requestedQty: Number(formQty),
        reasonId: Number(formReasonId),
        problemDescription: formDescription,
        internalNotes: formInternalNotes || null,
        reportedDate: formReportedDate,
        lateExceptionRequested: isFormLate && formLateExceptionReq,
        submitNow,
      });
      setCreateOpen(false);
      showNotice('success', `Exchange ${created.exchange.exchangeNumber} ${submitNow ? 'submitted for approval' : 'saved as draft'}.`);
      await loadCore();
      openDetail(created.exchange.id);
    } catch (err: any) {
      showNotice('error', err?.message || 'Could not create exchange request');
    } finally {
      setFormSubmitting(false);
    }
  };

  const runAction = async (fn: () => Promise<SalesExchangeDetail>, successMsg: string) => {
    setActionBusy(true);
    try {
      const updated = await fn();
      setDetail(updated);
      showNotice('success', successMsg);
      await loadCore();
    } catch (err: any) {
      showNotice('error', err?.message || 'Action failed');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDestruction = async () => {
    if (!detail) return;
    let attachments: Array<{ fileName: string; mimeType: string; sizeBytes: number; dataUrl: string }> = [];
    if (destPhotoFile) {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read optional attachment'));
        reader.readAsDataURL(destPhotoFile);
      });
      attachments = [{ fileName: destPhotoFile.name, mimeType: destPhotoFile.type || 'image/jpeg', sizeBytes: destPhotoFile.size, dataUrl }];
    }
    await runAction(
      () =>
        salesExchangeApi.recordDestruction(detail.exchange.id, {
          destroyedQty: Number(destQty),
          reason: destReason,
          destructionMethod: destMethod,
          destructionDate: destDate,
          responsibleName: destResponsible || undefined,
          confirmed: destConfirmed,
          attachments,
        }),
      'Formal destruction record saved.'
    );
    setDestConfirmed(false);
    setDestPhotoFile(null);
  };

  const loadReport = useCallback(async (type = reportType) => {
    setReportLoading(true);
    try {
      const res = await salesExchangeApi.getReport(type, {
        startDate: reportStartDate || undefined,
        endDate: reportEndDate || undefined,
      });
      setReportData(res);
    } catch (err: any) {
      showNotice('error', err?.message || 'Failed to load report');
    } finally {
      setReportLoading(false);
    }
  }, [reportType, reportStartDate, reportEndDate, showNotice]);

  useEffect(() => {
    if (activeTab === 'reports') {
      void loadReport(reportType);
    }
  }, [activeTab, reportType, loadReport]);

  const handleCreateReason = async () => {
    if (!newReasonLabel.trim()) return;
    try {
      await salesExchangeApi.createReason({
        label: newReasonLabel.trim(),
        description: newReasonDesc.trim() || undefined,
        appliesTo: newReasonApplies,
      });
      setNewReasonLabel('');
      setNewReasonDesc('');
      showNotice('success', 'Exchange reason added.');
      await loadCore();
    } catch (err: any) {
      showNotice('error', err?.message || 'Could not add reason');
    }
  };

  const tabOptions: TabOption<MainTab>[] = [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'register', label: 'Exchange Register', badge: dashboard?.total },
    { id: 'reports', label: 'Reports (10)' },
    ...(isAdmin ? [{ id: 'reasons' as const, label: 'Exchange Reasons' }] : []),
  ];

  const ex = detail?.exchange;

  return (
    <PageShell>
      <PageHeader
        title="Sales Exchanges"
        subtitle="Defect and supply-error replacements for printed books and stationery. Strictly no additional charge — original invoices and Transport Reserve are never modified."
        icon={<ArrowLeftRight className="h-5 w-5" />}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => void loadCore()}>
              <RefreshCw className="mr-1.5 h-4 w-4" /> Refresh
            </Button>
            {!isReadOnly && (
              <Button variant="primary" size="sm" onClick={() => void openCreateModal()}>
                <Plus className="mr-1.5 h-4 w-4" /> New Exchange Request
              </Button>
            )}
          </div>
        }
      />

      {notice && (
        <InlineAlert tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.text}
        </InlineAlert>
      )}
      {errorMsg && <InlineAlert tone="error">{errorMsg}</InlineAlert>}

      <Tabs tabs={tabOptions} value={activeTab} onChange={setActiveTab} ariaLabel="Sales exchange sections" />

      {loading && !dashboard ? (
        <LoadingState />
      ) : (
        <>
          {/* ── Dashboard Tab ── */}
          {activeTab === 'dashboard' && dashboard && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
                <MetricTile label="Total Exchanges" value={dashboard.total} tone="blue" icon={<ArrowLeftRight />} />
                <MetricTile label="In Production" value={dashboard.inProduction} tone="blue" icon={<Settings2 />} />
                <MetricTile label="Replacement Ready" value={dashboard.replacementReady} tone="emerald" icon={<PackageCheck />} />
                <MetricTile label="Awaiting Delivery" value={dashboard.awaitingReplacementDelivery} tone="amber" icon={<Truck />} />
                <MetricTile label="Completed / Closed" value={dashboard.completed + dashboard.closed} tone="emerald" icon={<CheckCircle2 />} />
              </div>

              <Panel title="Internal Operational Snapshot">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
                    <div className="text-xs font-semibold uppercase text-slate-500">Late Requests (&gt; 14 Days)</div>
                    <div className="mt-1 text-xl font-semibold">{dashboard.lateRequests}</div>
                    <div className="text-xs text-slate-500">Deadline measured from original delivery date</div>
                  </div>
                  <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
                    <div className="text-xs font-semibold uppercase text-slate-500">Partially Completed</div>
                    <div className="mt-1 text-xl font-semibold">{dashboard.partiallyCompleted}</div>
                    <div className="text-xs text-slate-500">Kept open until all return/inspection/destruction steps finish</div>
                  </div>
                  <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
                    <div className="text-xs font-semibold uppercase text-slate-500">Internal Exchange Transport Costs</div>
                    <div className="mt-1 text-xl font-semibold">
                      {formatCurrency(dashboard.totalInternalTransportCost, currency)}
                    </div>
                    <div className="text-xs text-slate-500">Company-borne internal cost · No Transport Reserve contribution</div>
                  </div>
                </div>
              </Panel>
            </div>
          )}

          {/* ── Register Tab ── */}
          {activeTab === 'register' && (
            <Panel title="Sales Exchange Register">
              <div className="mb-4 grid grid-cols-1 gap-2 md:grid-cols-4">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
                  <Input
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    placeholder="Search ref, school, invoice, product…"
                    className="pl-8"
                  />
                </div>
                <Select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                  <option value="">All operational statuses</option>
                  {[
                    'draft',
                    'awaiting_approval',
                    'approved',
                    'rejected',
                    'awaiting_return',
                    'return_received',
                    'awaiting_inspection',
                    'inspection_completed',
                    'awaiting_destruction',
                    'destruction_completed',
                    'awaiting_production',
                    'in_production',
                    'replacement_ready',
                    'awaiting_replacement_delivery',
                    'partially_completed',
                    'completed',
                    'closed',
                    'cancelled',
                  ].map(s => (
                    <option key={s} value={s}>
                      {labelStatus(s)}
                    </option>
                  ))}
                </Select>
                <Select value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)}>
                  <option value="">All categories</option>
                  <option value="printed_product">Printed Products</option>
                  <option value="stationery">Stationery</option>
                </Select>
                <Select value={deadlineFilter} onChange={e => setDeadlineFilter(e.target.value)}>
                  <option value="">All deadlines</option>
                  <option value="ontime">Within 14-day period</option>
                  <option value="late">Late (past 14 days)</option>
                </Select>
              </div>

              {exchanges.length === 0 ? (
                <EmptyState
                  title="No sales exchanges found"
                  description="Create an exchange request when a school reports defective books or stationery."
                />
              ) : (
                <DataTableShell>
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-2xs uppercase text-slate-500 dark:border-white/10">
                        <th className="px-3 py-2">Exchange Ref</th>
                        <th className="px-3 py-2">Customer / School</th>
                        <th className="px-3 py-2">Invoice / Delivery</th>
                        <th className="px-3 py-2">Product</th>
                        <th className="px-3 py-2">Category</th>
                        <th className="px-3 py-2 text-right">Qty</th>
                        <th className="px-3 py-2">Reported</th>
                        <th className="px-3 py-2">Deadline</th>
                        <th className="px-3 py-2">Approval</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2 text-right">Open</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                      {exchanges.map(row => (
                        <tr key={row.id} className="hover:bg-slate-50 dark:hover:bg-white/[0.02]">
                          <td className="px-3 py-2.5 font-mono font-semibold text-brand-700 dark:text-brand-300">
                            {row.exchangeNumber}
                          </td>
                          <td className="px-3 py-2.5">{row.customerName}</td>
                          <td className="px-3 py-2.5 font-mono text-2xs">
                            <div>{row.invoiceNumber}</div>
                            <div className="text-slate-400">{row.deliveryNumber}</div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-medium">{row.productName}</div>
                            <div className="text-2xs text-slate-500">{row.reasonLabel}</div>
                          </td>
                          <td className="px-3 py-2.5">
                            <StatusBadge tone={row.productCategory === 'printed_product' ? 'purple' : 'info'}>
                              {row.productCategory === 'printed_product' ? 'Printed' : 'Stationery'}
                            </StatusBadge>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono">{row.requestedQty}</td>
                          <td className="px-3 py-2.5 font-mono">{row.reportedDate}</td>
                          <td className="px-3 py-2.5">
                            {row.isLate ? (
                              <StatusBadge tone={row.lateExceptionApproved ? 'warning' : 'danger'}>
                                {row.lateExceptionApproved ? 'Late (Approved)' : 'Late'}
                              </StatusBadge>
                            ) : (
                              <StatusBadge tone="success">Within 14d</StatusBadge>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <StatusBadge tone={STATUS_TONE[row.approvalStatus] || 'neutral'}>
                              {labelStatus(row.approvalStatus)}
                            </StatusBadge>
                          </td>
                          <td className="px-3 py-2.5">
                            <StatusBadge tone={STATUS_TONE[row.overallStatus] || 'neutral'}>
                              {labelStatus(row.overallStatus)}
                            </StatusBadge>
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <Button variant="ghost" size="sm" onClick={() => openDetail(row.id)}>
                              <Eye className="h-4 w-4" />
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>
              )}
            </Panel>
          )}

          {/* ── Reports Tab (All 10 Reports + CSV Export) ── */}
          {activeTab === 'reports' && (
            <Panel title="Sales Exchange Reports">
              <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-4">
                <FormField label="Report">
                  <Select value={reportType} onChange={e => setReportType(e.target.value as ExchangeReportType)}>
                    {REPORT_OPTIONS.map(o => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField label="From date">
                  <Input type="date" value={reportStartDate} onChange={e => setReportStartDate(e.target.value)} />
                </FormField>
                <FormField label="To date">
                  <Input type="date" value={reportEndDate} onChange={e => setReportEndDate(e.target.value)} />
                </FormField>
                <div className="flex items-end gap-2">
                  <Button variant="secondary" size="sm" onClick={() => void loadReport(reportType)}>
                    <FileSpreadsheet className="mr-1.5 h-4 w-4" /> Run
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() =>
                      void salesExchangeApi.exportReportCsv(reportType, {
                        startDate: reportStartDate || undefined,
                        endDate: reportEndDate || undefined,
                      })
                    }
                  >
                    <Download className="mr-1.5 h-4 w-4" /> CSV
                  </Button>
                </div>
              </div>

              {reportLoading ? (
                <LoadingState />
              ) : reportData ? (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">{reportData.title}</div>
                  {reportData.rows.length === 0 ? (
                    <EmptyState title="No records in selected period" description="Adjust the date range to see results." />
                  ) : (
                    <DataTableShell>
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 text-2xs uppercase text-slate-500 dark:border-white/10">
                            {reportData.columns.map(col => (
                              <th key={col.key} className="px-3 py-2">
                                {col.label}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                          {reportData.rows.map((row, idx) => (
                            <tr key={idx}>
                              {reportData.columns.map(col => (
                                <td key={col.key} className="px-3 py-2">
                                  {String(row[col.key] ?? '—')}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </DataTableShell>
                  )}
                </div>
              ) : null}
            </Panel>
          )}

          {/* ── Admin Exchange Reasons Tab ── */}
          {activeTab === 'reasons' && isAdmin && (
            <Panel title="Standard Exchange Reasons (Genuine Defects & Supply Errors Only)">
              <InlineAlert tone="info">
                Change-of-mind exchanges are prohibited by policy. Only genuine product defects and supply errors may be added.
              </InlineAlert>
              <div className="my-4 grid grid-cols-1 gap-3 md:grid-cols-4">
                <FormField label="Reason label" required>
                  <Input
                    value={newReasonLabel}
                    onChange={e => setNewReasonLabel(e.target.value)}
                    placeholder="e.g. Missing signatures/pages"
                  />
                </FormField>
                <FormField label="Applies to">
                  <Select value={newReasonApplies} onChange={e => setNewReasonApplies(e.target.value as any)}>
                    <option value="all">All eligible products</option>
                    <option value="printed_product">Printed products only</option>
                    <option value="stationery">Stationery only</option>
                  </Select>
                </FormField>
                <FormField label="Description">
                  <Input
                    value={newReasonDesc}
                    onChange={e => setNewReasonDesc(e.target.value)}
                    placeholder="Optional clarification"
                  />
                </FormField>
                <div className="flex items-end">
                  <Button variant="primary" size="sm" onClick={() => void handleCreateReason()}>
                    <Plus className="mr-1.5 h-4 w-4" /> Add Reason
                  </Button>
                </div>
              </div>
              <DataTableShell>
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-2xs uppercase text-slate-500 dark:border-white/10">
                      <th className="px-3 py-2">Reason</th>
                      <th className="px-3 py-2">Applies To</th>
                      <th className="px-3 py-2">Usage</th>
                      <th className="px-3 py-2">Active</th>
                      <th className="px-3 py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                    {reasons.map(r => (
                      <tr key={r.id}>
                        <td className="px-3 py-2">
                          <div className="font-medium">{r.label}</div>
                          {r.description && <div className="text-2xs text-slate-500">{r.description}</div>}
                        </td>
                        <td className="px-3 py-2">{labelStatus(r.appliesTo)}</td>
                        <td className="px-3 py-2 font-mono">{r.usageCount}</td>
                        <td className="px-3 py-2">
                          <StatusBadge tone={r.isActive ? 'success' : 'neutral'}>{r.isActive ? 'Active' : 'Inactive'}</StatusBadge>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={async () => {
                              await salesExchangeApi.updateReason(r.id, { isActive: !r.isActive });
                              await loadCore();
                            }}
                          >
                            {r.isActive ? 'Deactivate' : 'Activate'}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableShell>
            </Panel>
          )}
        </>
      )}

      {/* ── Create Exchange Request Modal ── */}
      <ModalShell open={createOpen} onClose={() => setCreateOpen(false)} size="2xl">
        <ModalHeader
          title="New Sales Exchange Request"
          subtitle="Link to the original invoice and delivery record. Same product and same or partial quantity only."
          icon={<ArrowLeftRight className="h-5 w-5" />}
          onClose={() => setCreateOpen(false)}
        />
        <ModalBody>
          <div className="space-y-4">
            <InlineAlert tone="info">
              This is a no-additional-charge defect exchange. It will NOT modify the original invoice, customer balance, credit memos, revenue, or Transport Reserve.
            </InlineAlert>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <FormField label="Customer / School" required>
                <Select value={formCustomerId} onChange={e => void onSelectCustomer(e.target.value)}>
                  <option value="">Select customer…</option>
                  {lookup.customers.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField label="Original Invoice" required>
                <Select
                  value={formInvoiceId}
                  onChange={e => void onSelectInvoice(e.target.value)}
                  disabled={!formCustomerId}
                >
                  <option value="">Select invoice…</option>
                  {lookup.invoices.map(i => (
                    <option key={i.id} value={i.id}>
                      {i.invoiceNumber} ({i.invoiceDate})
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField label="Original Delivery Record" required>
                <Select
                  value={formDeliveryId}
                  onChange={e => void onSelectDelivery(e.target.value)}
                  disabled={!formInvoiceId}
                >
                  <option value="">Select delivery…</option>
                  {lookup.deliveries.map(d => (
                    <option key={d.id} value={d.id}>
                      {d.deliveryNumber} · Delivered {d.originalDeliveryDate}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField label="Product Line" required>
                <Select value={formLineId} onChange={e => setFormLineId(e.target.value)} disabled={!formDeliveryId}>
                  <option value="">Select product…</option>
                  {lookup.lines.map(l => (
                    <option key={l.invoiceLineId} value={l.invoiceLineId}>
                      {l.productName} ({l.productCategory === 'printed_product' ? 'Printed' : 'Stationery'}) · Eligible: {l.remainingEligibleQty}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>

            {selectedDelivery && (
              <div className={`rounded-lg border p-3 text-xs ${isFormLate ? 'border-rose-200 bg-rose-50 dark:border-rose-500/30 dark:bg-rose-500/10' : 'border-emerald-200 bg-emerald-50 dark:border-emerald-500/30 dark:bg-emerald-500/10'}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong>Original Delivery Date:</strong> {selectedDelivery.originalDeliveryDate} ·{' '}
                    <strong>14-Day Deadline:</strong> {selectedDelivery.deadlineDate}
                  </span>
                  <StatusBadge tone={isFormLate ? 'danger' : 'success'}>
                    {isFormLate ? 'Past 14-day deadline' : 'Within permitted 14-day period'}
                  </StatusBadge>
                </div>
                {isFormLate && (
                  <label className="mt-2 flex items-center gap-2 font-medium text-rose-800 dark:text-rose-200">
                    <input
                      type="checkbox"
                      checked={formLateExceptionReq}
                      onChange={e => setFormLateExceptionReq(e.target.checked)}
                    />
                    Request Administrator late exception approval (ordinary late requests are rejected)
                  </label>
                )}
              </div>
            )}

            {selectedLine && (
              <div className="grid grid-cols-3 gap-2 rounded-lg border border-slate-200 p-3 text-xs dark:border-white/10">
                <div>
                  <span className="text-slate-500">Originally Delivered:</span>{' '}
                  <strong>{selectedLine.originalDeliveredQty}</strong>
                </div>
                <div>
                  <span className="text-slate-500">Previously Exchanged / Reserved:</span>{' '}
                  <strong>{selectedLine.previouslyExchangedQty + selectedLine.activeReservedQty}</strong>
                </div>
                <div>
                  <span className="text-slate-500">Remaining Eligible:</span>{' '}
                  <strong className="text-emerald-600">{selectedLine.remainingEligibleQty}</strong>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <FormField label="Date Reported" required>
                <Input type="date" value={formReportedDate} onChange={e => setFormReportedDate(e.target.value)} />
              </FormField>
              <FormField label="Requested Exchange Qty" required>
                <Input
                  type="number"
                  min="0.0001"
                  step="any"
                  max={selectedLine?.remainingEligibleQty}
                  value={formQty}
                  onChange={e => setFormQty(e.target.value)}
                  placeholder="Partial or full qty"
                />
              </FormField>
              <FormField label="Exchange Reason" required>
                <Select value={formReasonId} onChange={e => setFormReasonId(e.target.value)}>
                  <option value="">Select defect reason…</option>
                  {applicableReasons.map(r => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>

            <FormField label="Description of the Problem" required>
              <Textarea
                rows={3}
                value={formDescription}
                onChange={e => setFormDescription(e.target.value)}
                placeholder="Describe the defect, pages/colours affected, or supply error…"
              />
            </FormField>
            <FormField label="Internal Notes">
              <Input
                value={formInternalNotes}
                onChange={e => setFormInternalNotes(e.target.value)}
                placeholder="Optional internal note (never shown on customer documents)"
              />
            </FormField>
          </div>
        </ModalBody>
        <ModalFooter
          right={
            <>
              <Button variant="ghost" onClick={() => setCreateOpen(false)}>Cancel</Button>
              <Button variant="secondary" loading={formSubmitting} onClick={() => void handleCreateSubmit(false)}>
                Save Draft
              </Button>
              <Button variant="primary" loading={formSubmitting} onClick={() => void handleCreateSubmit(true)}>
                Submit for Approval
              </Button>
            </>
          }
        />
      </ModalShell>

      {/* ── Details Workspace Modal ── */}
      <ModalShell open={selectedId !== null} onClose={() => { setSelectedId(null); setDetail(null); }} size="4xl">
        <ModalHeader
          title={ex ? `Exchange ${ex.exchangeNumber}` : 'Sales Exchange Details'}
          subtitle={ex ? `${ex.customerName} · ${ex.productName} (${ex.requestedQty} units)` : undefined}
          icon={<ArrowLeftRight className="h-5 w-5" />}
          onClose={() => { setSelectedId(null); setDetail(null); }}
        />
        <ModalBody>
          {detailLoading || !detail || !ex ? (
            <LoadingState />
          ) : (
            <div className="space-y-5 text-xs">
              {/* Milestone Status Bar */}
              <div className="flex flex-wrap gap-2">
                <StatusBadge tone={STATUS_TONE[ex.overallStatus] || 'neutral'}>Overall: {labelStatus(ex.overallStatus)}</StatusBadge>
                <StatusBadge tone={STATUS_TONE[ex.approvalStatus] || 'neutral'}>Approval: {labelStatus(ex.approvalStatus)}</StatusBadge>
                <StatusBadge tone={STATUS_TONE[ex.returnStatus] || 'neutral'}>Return: {labelStatus(ex.returnStatus)}</StatusBadge>
                {ex.productCategory === 'printed_product' ? (
                  <>
                    <StatusBadge tone={STATUS_TONE[ex.destructionStatus] || 'neutral'}>Destruction: {labelStatus(ex.destructionStatus)}</StatusBadge>
                    <StatusBadge tone={STATUS_TONE[ex.productionStatus] || 'neutral'}>Production: {labelStatus(ex.productionStatus)}</StatusBadge>
                  </>
                ) : (
                  <>
                    <StatusBadge tone={STATUS_TONE[ex.inspectionStatus] || 'neutral'}>Inspection: {labelStatus(ex.inspectionStatus)}</StatusBadge>
                    <StatusBadge tone={STATUS_TONE[ex.replacementIssueStatus] || 'neutral'}>Stock Issue: {labelStatus(ex.replacementIssueStatus)}</StatusBadge>
                  </>
                )}
                <StatusBadge tone={STATUS_TONE[ex.replacementDeliveryStatus] || 'neutral'}>
                  Delivery: {labelStatus(ex.replacementDeliveryStatus)}
                </StatusBadge>
              </div>

              {/* Request + Original Records Summary */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
                  <div className="mb-1 font-semibold uppercase text-slate-500">Original Invoice & Delivery (Unchanged)</div>
                  <div>Invoice: <strong>{detail.invoice.invoiceNumber}</strong> ({detail.invoice.invoiceDate}) · Total {formatCurrency(detail.invoice.total, currency)} · Balance {formatCurrency(detail.invoice.balanceDue, currency)}</div>
                  <div>Delivery: <strong>{detail.delivery.deliveryNumber}</strong> · Original delivery date: <strong>{ex.originalDeliveryDate}</strong></div>
                  <div>14-Day Deadline: <strong>{ex.deadlineDate}</strong> · Reported: <strong>{ex.reportedDate}</strong> {ex.isLate && <span className="font-semibold text-rose-600">(Late)</span>}</div>
                </div>
                <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
                  <div className="mb-1 font-semibold uppercase text-slate-500">Product & Quantities</div>
                  <div>Product: <strong>{ex.productName}</strong> ({ex.productCategory === 'printed_product' ? 'Printed — Destroy & Reprint' : 'Stationery — Inspect & Replace from Stock'})</div>
                  <div>Delivered: <strong>{ex.originalDeliveredQty}</strong> · Requested: <strong>{ex.requestedQty}</strong> · Returned: <strong>{ex.returnedQty}</strong></div>
                  {ex.productCategory === 'printed_product' ? (
                    <div>Destroyed: <strong>{ex.destroyedQty}</strong> · Produced: <strong>{ex.producedQty}</strong> · Delivered: <strong>{ex.deliveredReplacementQty}</strong></div>
                  ) : (
                    <div>Inspected: <strong>{ex.inspectedQty}</strong> (Reusable {ex.inspectedReusableQty} / Damaged {ex.inspectedDamagedQty}) · Issued: <strong>{ex.issuedQty}</strong> · Delivered: <strong>{ex.deliveredReplacementQty}</strong> · On Hand: <strong>{detail.currentStockOnHand ?? 0}</strong></div>
                  )}
                </div>
              </div>

              {/* Submit Draft */}
              {ex.approvalStatus === 'draft' && !isReadOnly && (
                <div className="flex items-center justify-between rounded-lg border border-brand-200 bg-brand-50 p-3 dark:border-brand-500/30 dark:bg-brand-500/10">
                  <span>This exchange request is still a draft. Submit it to an Administrator for approval.</span>
                  <Button size="sm" loading={actionBusy} onClick={() => void runAction(() => salesExchangeApi.submit(ex.id), 'Submitted for approval.')}>
                    Submit for Approval
                  </Button>
                </div>
              )}

              {/* Admin Approval Panel */}
              {ex.approvalStatus === 'awaiting_approval' && isAdmin && (
                <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-500/30 dark:bg-amber-500/10">
                  <div className="flex items-center gap-2 font-semibold text-amber-900 dark:text-amber-200">
                    <ShieldCheck className="h-4 w-4" /> Administrator Approval & Return Policy Decision
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <FormField label="Return Decision" required>
                      <Select value={approvePolicy} onChange={e => setApprovePolicy(e.target.value as ReturnPolicy)}>
                        <option value="return_before_replacement">A. Return defective goods before replacement</option>
                        <option value="replacement_before_return">B. Authorise replacement before defective goods are returned</option>
                      </Select>
                    </FormField>
                    <FormField label="Explanation / Policy Note" required>
                      <Input value={approveNote} onChange={e => setApproveNote(e.target.value)} placeholder="Reason for return-before-replacement decision" />
                    </FormField>
                  </div>
                  {ex.isLate && !ex.lateExceptionApproved && (
                    <FormField label="Late Exception Authorisation Reason (required — past 14 days)" required>
                      <Input value={approveLateReason} onChange={e => setApproveLateReason(e.target.value)} placeholder="Why is this late exchange being authorised?" />
                    </FormField>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="emerald"
                      size="sm"
                      loading={actionBusy}
                      onClick={() =>
                        void runAction(
                          () =>
                            salesExchangeApi.approve(ex.id, {
                              returnPolicy: approvePolicy,
                              returnPolicyNote: approveNote,
                              authorizeLateException: ex.isLate && !ex.lateExceptionApproved,
                              lateExceptionReason: approveLateReason || undefined,
                            }),
                          'Exchange approved and locked.'
                        )
                      }
                    >
                      Approve Exchange
                    </Button>
                    <Input
                      value={rejectReason}
                      onChange={e => setRejectReason(e.target.value)}
                      placeholder="Rejection reason…"
                      className="max-w-xs"
                    />
                    <Button
                      variant="danger"
                      size="sm"
                      loading={actionBusy}
                      onClick={() => void runAction(() => salesExchangeApi.reject(ex.id, rejectReason), 'Exchange rejected.')}
                    >
                      <XCircle className="mr-1 h-4 w-4" /> Reject
                    </Button>
                  </div>
                </div>
              )}

              {/* Active Operational Workflows (only when approved & open) */}
              {ex.approvalStatus === 'approved' && !['closed', 'cancelled'].includes(ex.overallStatus) && !isReadOnly && (
                <div className="space-y-4">
                  {/* 1. Return Receipt */}
                  {ex.returnedQty < ex.requestedQty && (
                    <div className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-white/10">
                      <div className="font-semibold">Record Defective Goods Return</div>
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
                        <Input type="number" min="0.0001" step="any" value={returnQty} onChange={e => setReturnQty(e.target.value)} placeholder="Qty received" />
                        <Input type="date" value={returnDate} onChange={e => setReturnDate(e.target.value)} />
                        <Select value={returnMode} onChange={e => setReturnMode(e.target.value)}>
                          <option value="company_vehicle">Company Vehicle</option>
                          <option value="third_party">Third-Party Transporter</option>
                          <option value="customer_dropoff">School Drop-off</option>
                          <option value="courier">Courier</option>
                        </Select>
                        <Input value={returnNotes} onChange={e => setReturnNotes(e.target.value)} placeholder="Condition notes" />
                      </div>
                      <Button size="sm" variant="secondary" loading={actionBusy} onClick={() => void runAction(() => salesExchangeApi.recordReturn(ex.id, { receivedQty: Number(returnQty), receivedDate: returnDate, collectionMode: returnMode, conditionNotes: returnNotes }), 'Return receipt recorded.')}>
                        Record Return Received
                      </Button>
                    </div>
                  )}

                  {/* 2a. Printed Product Destruction (Photos OPTIONAL!) */}
                  {ex.productCategory === 'printed_product' && ex.returnedQty > ex.destroyedQty && (
                    <div className="space-y-2 rounded-lg border border-rose-200 p-3 dark:border-rose-500/30">
                      <div className="font-semibold text-rose-800 dark:text-rose-200">
                        Formal Destruction Record (Required for Printed Products — Never Restocked)
                      </div>
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
                        <Input type="number" min="0.0001" step="any" value={destQty} onChange={e => setDestQty(e.target.value)} placeholder="Qty destroyed" />
                        <Select value={destMethod} onChange={e => setDestMethod(e.target.value)}>
                          <option value="shredding">Shredding</option>
                          <option value="pulping">Pulping</option>
                          <option value="incineration">Incineration</option>
                          <option value="cutting_and_disposal">Cutting & Disposal</option>
                          <option value="other">Other</option>
                        </Select>
                        <Input type="date" value={destDate} onChange={e => setDestDate(e.target.value)} />
                        <Input value={destResponsible} onChange={e => setDestResponsible(e.target.value)} placeholder="Responsible staff" />
                      </div>
                      <Input value={destReason} onChange={e => setDestReason(e.target.value)} placeholder="Reason for destruction" />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-2 font-medium">
                          <input type="checkbox" checked={destConfirmed} onChange={e => setDestConfirmed(e.target.checked)} />
                          I confirm these defective printed products were permanently destroyed.
                        </label>
                        <label className="text-2xs text-slate-500">
                          Optional photo (not required):{' '}
                          <input type="file" accept="image/*,.pdf" onChange={e => setDestPhotoFile(e.target.files?.[0] || null)} />
                        </label>
                      </div>
                      <Button size="sm" variant="danger" loading={actionBusy} onClick={() => void handleDestruction()}>
                        Record Destruction
                      </Button>
                    </div>
                  )}

                  {/* 2b. Printed Replacement Production */}
                  {ex.productCategory === 'printed_product' && detail.productionRun && detail.productionRun.status !== 'replacement_ready' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-purple-200 p-3 dark:border-purple-500/30">
                      <div>
                        <div className="font-semibold">Replacement Production ({detail.productionRun.productionRef})</div>
                        <div className="text-2xs text-slate-500">Same product, same quantity ({detail.productionRun.quantity}). Status: {labelStatus(detail.productionRun.status)}</div>
                      </div>
                      {detail.productionRun.status === 'awaiting_production' ? (
                        <Button size="sm" variant="primary" loading={actionBusy} onClick={() => void runAction(() => salesExchangeApi.startProduction(ex.id), 'Replacement production started.')}>
                          Start Production
                        </Button>
                      ) : (
                        <Button size="sm" variant="emerald" loading={actionBusy} onClick={() => void runAction(() => salesExchangeApi.completeProduction(ex.id), 'Replacement marked ready for delivery.')}>
                          Mark Replacement Ready
                        </Button>
                      )}
                    </div>
                  )}

                  {/* 3a. Stationery Inspection */}
                  {ex.productCategory === 'stationery' && ex.returnedQty > ex.inspectedQty && (
                    <div className="space-y-2 rounded-lg border border-amber-200 p-3 dark:border-amber-500/30">
                      <div className="font-semibold">Stationery Inspection (Required Before Any Stock Adjustment)</div>
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
                        <FormField label="Reusable (return to stock)">
                          <Input type="number" min="0" step="any" value={inspReusable} onChange={e => setInspReusable(e.target.value)} />
                        </FormField>
                        <FormField label="Damaged (quarantine)">
                          <Input type="number" min="0" step="any" value={inspDamaged} onChange={e => setInspDamaged(e.target.value)} />
                        </FormField>
                        <FormField label="Inspection date">
                          <Input type="date" value={inspDate} onChange={e => setInspDate(e.target.value)} />
                        </FormField>
                        <FormField label="Notes">
                          <Input value={inspNotes} onChange={e => setInspNotes(e.target.value)} placeholder="Inspection findings" />
                        </FormField>
                      </div>
                      <Button size="sm" variant="primary" loading={actionBusy} onClick={() => void runAction(() => salesExchangeApi.recordInspection(ex.id, { reusableQty: Number(inspReusable), damagedQty: Number(inspDamaged), inspectionDate: inspDate, notes: inspNotes }), 'Stationery inspection completed.')}>
                        Complete Inspection
                      </Button>
                    </div>
                  )}

                  {/* 3b. Stationery Replacement Stock Issue */}
                  {ex.productCategory === 'stationery' && ex.issuedQty < ex.requestedQty && (
                    <div className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-white/10">
                      <div className="font-semibold">Issue Replacement Stationery from Stock (On hand: {detail.currentStockOnHand ?? 0})</div>
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                        <Input type="number" min="0.0001" step="any" value={issueQty} onChange={e => setIssueQty(e.target.value)} placeholder="Qty to issue" />
                        <Input value={issueNotes} onChange={e => setIssueNotes(e.target.value)} placeholder="Issue notes" />
                        <Button size="sm" variant="primary" loading={actionBusy} onClick={() => void runAction(() => salesExchangeApi.issueStock(ex.id, { issuedQty: Number(issueQty), notes: issueNotes }), 'Replacement stock issued.')}>
                          Issue from Stock
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* 4. Replacement Delivery */}
                  {ex.deliveredReplacementQty < ex.requestedQty &&
                    (ex.productCategory === 'printed_product' ? ex.producedQty : ex.issuedQty) > ex.deliveredReplacementQty && (
                    <div className="space-y-2 rounded-lg border border-emerald-200 p-3 dark:border-emerald-500/30">
                      <div className="font-semibold">Record Replacement Delivery</div>
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
                        <Input type="number" min="0.0001" step="any" value={delivQty} onChange={e => setDelivQty(e.target.value)} placeholder="Qty delivered" />
                        <Input value={delivRecipient} onChange={e => setDelivRecipient(e.target.value)} placeholder="Recipient name" />
                        <Input value={delivDriver} onChange={e => setDelivDriver(e.target.value)} placeholder="Driver (optional)" />
                        <Input value={delivVehicle} onChange={e => setDelivVehicle(e.target.value)} placeholder="Vehicle reg (optional)" />
                      </div>
                      <div className="flex gap-2">
                        <Input value={delivRef} onChange={e => setDelivRef(e.target.value)} placeholder="Delivery note / ref (optional)" className="max-w-xs" />
                        <Button size="sm" variant="emerald" loading={actionBusy} onClick={() => void runAction(() => salesExchangeApi.recordDelivery(ex.id, { deliveredQty: Number(delivQty), recipientName: delivRecipient, driverName: delivDriver || undefined, vehicleReg: delivVehicle || undefined, deliveryRef: delivRef || undefined }), 'Replacement delivery recorded.')}>
                          Record Delivery
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Internal Exchange Transport Costs */}
              <div className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-white/10">
                <div className="flex items-center justify-between">
                  <div className="font-semibold">Internal Exchange Transport Costs (Company-Borne — Never Billed to School)</div>
                  <span className="font-mono font-semibold">{formatCurrency(ex.internalTransportCostTotal, currency)}</span>
                </div>
                {detail.transportCosts.length > 0 && (
                  <div className="space-y-1 text-2xs">
                    {detail.transportCosts.map(tc => (
                      <div key={tc.id} className="flex items-center justify-between border-b border-slate-100 py-1 dark:border-white/5">
                        <span>{tc.expenseDate} · {labelStatus(tc.costType)} — {tc.description}</span>
                        <span className="font-mono">{formatCurrency(tc.amount, currency)}</span>
                      </div>
                    ))}
                  </div>
                )}
                {!isReadOnly && (
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-5">
                    <Select value={tcType} onChange={e => setTcType(e.target.value)}>
                      <option value="defective_collection">Defective Collection</option>
                      <option value="replacement_delivery">Replacement Delivery</option>
                      <option value="third_party_transporter">Third-Party Transporter</option>
                      <option value="fuel">Fuel</option>
                      <option value="loading_handling">Loading / Handling</option>
                      <option value="other">Other</option>
                    </Select>
                    <Input type="number" min="0.01" step="any" value={tcAmount} onChange={e => setTcAmount(e.target.value)} placeholder="Amount" />
                    <Input value={tcTransporter} onChange={e => setTcTransporter(e.target.value)} placeholder="Transporter" />
                    <Input value={tcDesc} onChange={e => setTcDesc(e.target.value)} placeholder="Description" />
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={actionBusy}
                      onClick={async () => {
                        await runAction(
                          () =>
                            salesExchangeApi.addTransportCost(ex.id, {
                              costType: tcType,
                              amount: Number(tcAmount),
                              transporterName: tcTransporter || undefined,
                              referenceNumber: tcRef || undefined,
                              description: tcDesc,
                            }),
                          'Internal transport cost recorded (no Transport Reserve contribution created).'
                        );
                        setTcAmount('');
                        setTcDesc('');
                        setTcRef('');
                      }}
                    >
                      Add Cost
                    </Button>
                  </div>
                )}
              </div>

              {/* Closure Guard */}
              {ex.approvalStatus === 'approved' && ex.overallStatus !== 'closed' && ex.overallStatus !== 'cancelled' && (
                <div className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-white/10">
                  <div className="font-semibold">Exchange Closure</div>
                  {detail.closureBlockers.length > 0 ? (
                    <InlineAlert tone="warning">
                      <div>
                        <div className="font-semibold">Cannot close yet — remaining required steps:</div>
                        <ul className="mt-1 list-disc pl-5">
                          {detail.closureBlockers.map((b, i) => (
                            <li key={i}>{b}</li>
                          ))}
                        </ul>
                      </div>
                    </InlineAlert>
                  ) : !isReadOnly ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Input value={closureNotes} onChange={e => setClosureNotes(e.target.value)} placeholder="Optional closure notes" className="max-w-sm" />
                      <Button variant="emerald" size="sm" loading={actionBusy} onClick={() => void runAction(() => salesExchangeApi.close(ex.id, closureNotes), 'Exchange closed.')}>
                        <CheckCircle2 className="mr-1 h-4 w-4" /> Close Exchange
                      </Button>
                    </div>
                  ) : null}
                  {!isReadOnly && ex.deliveredReplacementQty === 0 && ex.issuedQty === 0 && ex.destroyedQty === 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-2">
                      <Input value={cancelReason} onChange={e => setCancelReason(e.target.value)} placeholder="Cancellation reason…" className="max-w-xs" />
                      <Button variant="ghost" size="sm" loading={actionBusy} onClick={() => void runAction(() => salesExchangeApi.cancel(ex.id, cancelReason), 'Exchange cancelled.')}>
                        Cancel Exchange
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {/* Audit History */}
              <div className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-white/10">
                <div className="flex items-center gap-1.5 font-semibold">
                  <History className="h-4 w-4" /> Audit History
                </div>
                <div className="max-h-48 space-y-1 overflow-y-auto text-2xs">
                  {detail.auditLog.map(a => (
                    <div key={a.id} className="flex items-start justify-between gap-2 border-b border-slate-100 py-1 dark:border-white/5">
                      <div>
                        <strong className="uppercase">{a.action.replace(/_/g, ' ')}</strong> by {a.actorUsername || 'system'}
                        {a.notes ? ` — ${a.notes}` : ''}
                      </div>
                      <span className="shrink-0 font-mono text-slate-400">{new Date(a.createdAt).toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </ModalBody>
        <ModalFooter
          right={
            <Button variant="ghost" onClick={() => { setSelectedId(null); setDetail(null); }}>
              Close
            </Button>
          }
        />
      </ModalShell>
    </PageShell>
  );
};
