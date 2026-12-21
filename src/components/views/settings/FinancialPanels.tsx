import React, { useEffect, useState } from 'react';
import { FinancialAccountSelector } from '../../common/FinancialAccountSelector';
import {
  ArrowRightLeft,
  Calendar,
  CheckCircle2,
  Coins,
  Landmark,
  Lock,
  Pencil,
  Plus,
  Star,
  Trash2,
} from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import { useAuth } from '../../../context/AuthContext';
import { appDialog } from '../../../design-system';
import type { ApiFinancialYear, FinancialYearStatus } from '../../../services/accountingApi';
import { financeControlsApi } from '../../../services/financeControlsApi';
import { commercialApi } from '../../../services/commercialApi';
import { PaymentAccountConfigRow, settingsApi } from '../../../services/settingsApi';
import { PAYMENT_TERMS_OPTIONS } from '../../../shared/settingsSchema';
import { formatCurrency } from '../../../utils/currency';
import {
  Button,
  FormField,
  InlineAlert,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  StatusBadge,
} from '../../common/ui';
import {
  FieldRow,
  SectionCard,
  SectionSaveBar,
  SettingsPanelProps,
  ToggleRow,
} from './SettingsSectionShell';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export const FinancialPanels: React.FC<SettingsPanelProps> = ({
  destinationId,
  payload,
  canEdit,
  savingSection,
  onSaveSection,
  onRefresh,
}) => {
  const {
    accounts,
    companyProfile,
    triggerShortcutNotice,
    setCurrentView,
    financialYears,
    activeFinancialYear,
    activeFinancialYearId,
    setActiveFinancialYearId,
    createFinancialYear,
    updateFinancialYear,
    setCurrentFinancialYear,
    deleteFinancialYear,
  } = useAccounting();
  const { hasPermission } = useAuth();
  const canManageYears = canEdit || hasPermission('periods:close');
  const currency = companyProfile.currency || 'K';
  const s = payload.settings;

  const [fyForm, setFyForm] = useState(s.financialYears);
  const [curForm, setCurForm] = useState(s.currencies);
  const [coaForm, setCoaForm] = useState(s.chartOfAccounts);
  const [payForm, setPayForm] = useState(s.paymentDetails);

  // Live periods & FX rates from backend
  const [periods, setPeriods] = useState<
    Array<{ id: number; period_name: string; start_date: string; end_date: string; status: string }>
  >([]);
  const [fxRates, setFxRates] = useState<any[]>([]);
  const [fxFrom, setFxFrom] = useState('USD');
  const [fxRate, setFxRate] = useState('');
  const [fxDate, setFxDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [fxBusy, setFxBusy] = useState(false);

  // New payment account form
  const [acctKind, setAcctKind] = useState<PaymentAccountConfigRow['accountKind']>('bank');
  const [providerName, setProviderName] = useState('');
  const [accountName, setAccountName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [branchOrCode, setBranchOrCode] = useState('');
  const [acctCurrency, setAcctCurrency] = useState(s.currencies.baseCurrency || 'MWK');
  const [refPrefix, setRefPrefix] = useState('');
  const [acctGlId, setAcctGlId] = useState('');
  const [acctDefault, setAcctDefault] = useState(false);
  const [acctBusy, setAcctBusy] = useState(false);

  // Financial Years CRUD modal state
  const [fyModalOpen, setFyModalOpen] = useState(false);
  const [editingFy, setEditingFy] = useState<ApiFinancialYear | null>(null);
  const [fyCode, setFyCode] = useState('');
  const [fyLabel, setFyLabel] = useState('');
  const [fyNumber, setFyNumber] = useState(1);
  const [fyStartDate, setFyStartDate] = useState('');
  const [fyEndDate, setFyEndDate] = useState('');
  const [fyStatus, setFyStatus] = useState<FinancialYearStatus>('open');
  const [fyIsCurrent, setFyIsCurrent] = useState(false);
  const [fyNotes, setFyNotes] = useState('');
  const [fyAutoPeriods, setFyAutoPeriods] = useState(true);
  const [fySaving, setFySaving] = useState(false);
  const [fyError, setFyError] = useState<string | null>(null);
  const [fyBannerError, setFyBannerError] = useState<string | null>(null);
  const [fyBusyId, setFyBusyId] = useState<number | null>(null);

  useEffect(() => {
    setFyForm(s.financialYears);
    setCurForm(s.currencies);
    setCoaForm(s.chartOfAccounts);
    setPayForm(s.paymentDetails);
  }, [s.financialYears, s.currencies, s.chartOfAccounts, s.paymentDetails]);

  useEffect(() => {
    if (destinationId === 'financial_years') {
      financeControlsApi.listPeriods().then(setPeriods).catch(() => {});
    }
    if (destinationId === 'currencies_exchange_rates') {
      commercialApi.listExchangeRates().then(setFxRates).catch(() => {});
    }
  }, [destinationId]);

  const bankAccounts = accounts.filter(
    a => a.type === 'Bank' || a.type === 'OtherCurrentAsset'
  );

  if (destinationId === 'financial_years') {
    const dirty = JSON.stringify(fyForm) !== JSON.stringify(s.financialYears);

    const buildYearRange = (startYear: number, startMonth: number) => {
      const m = Math.min(12, Math.max(1, startMonth || 1));
      const pad = (n: number) => String(n).padStart(2, '0');
      const startDate = `${startYear}-${pad(m)}-01`;
      const endYear = m === 1 ? startYear : startYear + 1;
      const endMonth = m === 1 ? 12 : m - 1;
      const lastDay = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
      const endDate = `${endYear}-${pad(endMonth)}-${pad(lastDay)}`;
      return { startDate, endDate };
    };

    const openCreateYearModal = (direction: 'next' | 'prior' = 'next') => {
      setEditingFy(null);
      setFyError(null);
      const sorted = [...financialYears].sort((a, b) => a.yearNumber - b.yearNumber);
      const startMonth = fyForm.fiscalYearStartMonth || companyProfile.fiscalYearStartMonth || 1;
      if (sorted.length === 0) {
        const y = new Date().getFullYear();
        const range = buildYearRange(y, startMonth);
        setFyNumber(1);
        setFyCode(`FY-${y}`);
        setFyLabel(`Year 1 — FY ${y}`);
        setFyStartDate(range.startDate);
        setFyEndDate(range.endDate);
      } else if (direction === 'prior') {
        const earliest = sorted[0];
        const earliestStartYear = Number(earliest.startDate.slice(0, 4)) || new Date().getFullYear();
        const targetYear = earliestStartYear - 1;
        const range = buildYearRange(targetYear, startMonth);
        const nextNum = Math.max(0, earliest.yearNumber - 1);
        setFyNumber(nextNum);
        setFyCode(`FY-${targetYear}`);
        setFyLabel(`Year ${nextNum} — FY ${targetYear}`);
        setFyStartDate(range.startDate);
        setFyEndDate(range.endDate);
      } else {
        const latest = sorted[sorted.length - 1];
        const latestStartYear = Number(latest.startDate.slice(0, 4)) || new Date().getFullYear();
        const targetYear = latestStartYear + 1;
        const range = buildYearRange(targetYear, startMonth);
        const nextNum = latest.yearNumber + 1;
        setFyNumber(nextNum);
        setFyCode(`FY-${targetYear}`);
        setFyLabel(`Year ${nextNum} — FY ${targetYear}`);
        setFyStartDate(range.startDate);
        setFyEndDate(range.endDate);
      }
      setFyStatus('open');
      setFyIsCurrent(false);
      setFyNotes('');
      setFyAutoPeriods(true);
      setFyModalOpen(true);
    };

    const openEditYearModal = (fy: ApiFinancialYear) => {
      setEditingFy(fy);
      setFyError(null);
      setFyNumber(fy.yearNumber);
      setFyCode(fy.code);
      setFyLabel(fy.label);
      setFyStartDate(fy.startDate);
      setFyEndDate(fy.endDate);
      setFyStatus(fy.status);
      setFyIsCurrent(fy.isCurrent);
      setFyNotes(fy.notes || '');
      setFyAutoPeriods(false);
      setFyModalOpen(true);
    };

    const handleSaveFinancialYear = async (e: React.FormEvent) => {
      e.preventDefault();
      setFySaving(true);
      setFyError(null);
      setFyBannerError(null);
      try {
        if (editingFy) {
          await updateFinancialYear(editingFy.id, {
            code: fyCode.trim(),
            label: fyLabel.trim(),
            yearNumber: Number(fyNumber),
            startDate: fyStartDate,
            endDate: fyEndDate,
            status: fyStatus,
            isCurrent: fyIsCurrent,
            notes: fyNotes.trim() || null,
          });
          triggerShortcutNotice(`Updated ${fyLabel.trim()}`);
        } else {
          const created = await createFinancialYear({
            code: fyCode.trim(),
            label: fyLabel.trim(),
            yearNumber: Number(fyNumber),
            startDate: fyStartDate,
            endDate: fyEndDate,
            status: fyStatus,
            isCurrent: fyIsCurrent,
            notes: fyNotes.trim() || null,
            autoCreatePeriods: fyAutoPeriods,
          });
          setActiveFinancialYearId(created.id);
          triggerShortcutNotice(`Created ${created.label}`);
        }
        setFyModalOpen(false);
        financeControlsApi.listPeriods().then(setPeriods).catch(() => {});
      } catch (err: any) {
        setFyError(err?.message || 'Unable to save financial year');
      } finally {
        setFySaving(false);
      }
    };

    const handleSetCurrent = async (fy: ApiFinancialYear) => {
      setFyBusyId(fy.id);
      setFyBannerError(null);
      try {
        await setCurrentFinancialYear(fy.id);
        triggerShortcutNotice(`${fy.label} is now the current active financial year`);
      } catch (err: any) {
        setFyBannerError(err?.message || 'Unable to set current financial year');
      } finally {
        setFyBusyId(null);
      }
    };

    const handleDeleteYear = async (fy: ApiFinancialYear) => {
      const ok = await appDialog.confirm({
        title: `Delete ${fy.label}?`,
        message: `Remove financial year ${fy.code} (${fy.startDate} to ${fy.endDate})? Underlying invoices, bills, and journals remain preserved in the ledger.`,
        confirmLabel: 'Delete Year',
        cancelLabel: 'Keep Year',
        destructive: true,
      });
      if (!ok) return;
      setFyBusyId(fy.id);
      setFyBannerError(null);
      try {
        await deleteFinancialYear(fy.id);
        triggerShortcutNotice(`Deleted ${fy.label}`);
      } catch (err: any) {
        setFyBannerError(err?.message || 'Unable to delete financial year');
      } finally {
        setFyBusyId(null);
      }
    };

    return (
      <div className="space-y-5">
        <SectionCard
          title="Financial Years & Multi-Year Switching"
          subtitle="Create, edit, close, or delete financial years and switch the workspace between Year 1, Year 2, or cumulative multi-year history."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant={activeFinancialYearId === 'all' ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => {
                  setActiveFinancialYearId('all');
                  triggerShortcutNotice('Workspace scoped to All Financial Years', 'info');
                }}
              >
                All Years View
              </Button>
              {canManageYears && (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => openCreateYearModal('next')}
                >
                  New Financial Year
                </Button>
              )}
            </div>
          }
        >
          {fyBannerError && (
            <InlineAlert tone="error" onDismiss={() => setFyBannerError(null)}>
              {fyBannerError}
            </InlineAlert>
          )}

          {financialYears.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {financialYears.map(fy => {
                const isViewing = activeFinancialYearId !== 'all' && activeFinancialYear?.id === fy.id;
                return (
                  <div
                    key={fy.id}
                    className={`rounded-lg border p-3.5 transition-colors ${
                      isViewing
                        ? 'border-brand-500/60 bg-brand-50/40 dark:border-brand-400/50 dark:bg-brand-500/10'
                        : 'border-slate-200 bg-slate-50/50 dark:border-white/10 dark:bg-white/[0.02]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-bold text-slate-900 dark:text-white">
                            {fy.label}
                          </span>
                          {fy.isCurrent && <StatusBadge tone="success">Current</StatusBadge>}
                          {isViewing && <StatusBadge tone="info">Viewing</StatusBadge>}
                        </div>
                        <div className="mt-0.5 font-mono text-2xs text-slate-500 dark:text-slate-400">
                          {fy.code} · {fy.startDate} → {fy.endDate}
                        </div>
                      </div>
                      <StatusBadge
                        tone={
                          fy.status === 'closed'
                            ? 'danger'
                            : fy.status === 'soft_closed'
                              ? 'warning'
                              : 'success'
                        }
                      >
                        {fy.status === 'soft_closed' ? 'Soft-Closed' : fy.status}
                      </StatusBadge>
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-200/80 pt-2.5 text-2xs dark:border-white/10">
                      <div>
                        <div className="text-slate-400">Revenue</div>
                        <div className="font-mono font-bold text-slate-800 dark:text-slate-100 tabular-nums">
                          {formatCurrency(fy.stats.revenueTotal, currency)}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-400">Expenses</div>
                        <div className="font-mono font-bold text-slate-800 dark:text-slate-100 tabular-nums">
                          {formatCurrency(fy.stats.expenseTotal, currency)}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-400">Net Income</div>
                        <div
                          className={`font-mono font-bold tabular-nums ${
                            fy.stats.netIncome >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {formatCurrency(fy.stats.netIncome, currency)}
                        </div>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-2xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {fy.stats.invoiceCount} inv · {fy.stats.billCount} bills · {fy.stats.journalCount} JEs
                      </span>
                      {!isViewing && (
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<ArrowRightLeft className="h-3 w-3" />}
                          onClick={() => {
                            setActiveFinancialYearId(fy.id);
                            triggerShortcutNotice(`Switched workspace to ${fy.label}`, 'info');
                          }}
                        >
                          Switch to Year {fy.yearNumber}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>Year</th>
                    <th>Code</th>
                    <th>Date Range</th>
                    <th>Activity</th>
                    <th>Status</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {financialYears.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-4 text-center text-slate-400">
                        No financial years defined yet. Create Year 1 or Year 2 above.
                      </td>
                    </tr>
                  ) : (
                    financialYears.map(fy => {
                      const isViewing = activeFinancialYearId !== 'all' && activeFinancialYear?.id === fy.id;
                      const busy = fyBusyId === fy.id;
                      return (
                        <tr key={fy.id}>
                          <td>
                            <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
                              <span>{fy.label}</span>
                              {fy.isCurrent && <StatusBadge tone="success">Current</StatusBadge>}
                              {isViewing && <StatusBadge tone="info">Viewing</StatusBadge>}
                            </div>
                            {fy.notes && (
                              <div className="text-2xs text-slate-500 dark:text-slate-400">{fy.notes}</div>
                            )}
                          </td>
                          <td className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                            {fy.code}
                          </td>
                          <td className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {fy.startDate} → {fy.endDate}
                          </td>
                          <td className="tabular-nums text-slate-600 dark:text-slate-300">
                            {fy.stats.invoiceCount} inv · {fy.stats.billCount} bills · {fy.stats.journalCount} JEs
                          </td>
                          <td>
                            <StatusBadge
                              tone={
                                fy.status === 'closed'
                                  ? 'danger'
                                  : fy.status === 'soft_closed'
                                    ? 'warning'
                                    : 'success'
                              }
                              showIcon
                            >
                              {fy.status === 'soft_closed' ? 'Soft-Closed' : fy.status}
                            </StatusBadge>
                          </td>
                          <td className="text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1">
                              {!isViewing && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => {
                                    setActiveFinancialYearId(fy.id);
                                    triggerShortcutNotice(`Switched workspace to ${fy.label}`, 'info');
                                  }}
                                >
                                  View
                                </Button>
                              )}
                              {canManageYears && !fy.isCurrent && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={busy}
                                  icon={<Star className="h-3 w-3" />}
                                  onClick={() => void handleSetCurrent(fy)}
                                >
                                  Set Current
                                </Button>
                              )}
                              {canManageYears && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={busy}
                                  icon={<Pencil className="h-3 w-3" />}
                                  onClick={() => openEditYearModal(fy)}
                                >
                                  Edit
                                </Button>
                              )}
                              {canManageYears && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={busy}
                                  icon={<Trash2 className="h-3 w-3 text-rose-500" />}
                                  onClick={() => void handleDeleteYear(fy)}
                                >
                                  Delete
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </SectionCard>

        <SectionCard
          title="Financial Year & Period Closing Policy"
          subtitle="Controls fiscal period start month, closing lock date, and mandatory period-close checklist enforcement."
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCurrentView('finance-controls')}
              icon={<Calendar className="h-3.5 w-3.5" />}
            >
              Open Period Checklist Console
            </Button>
          }
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <FieldRow label="Fiscal Year Start Month">
              <select
                className="app-input w-full"
                value={fyForm.fiscalYearStartMonth}
                disabled={!canEdit}
                onChange={e =>
                  setFyForm({ ...fyForm, fiscalYearStartMonth: Number(e.target.value) || 1 })
                }
              >
                {MONTHS.map((m, idx) => (
                  <option key={m} value={idx + 1}>
                    {m}
                  </option>
                ))}
              </select>
            </FieldRow>
            <FieldRow
              label="Closing Date Lock"
              hint="Transactions on or before this date cannot be posted or modified."
            >
              <input
                type="date"
                className="app-input w-full font-mono"
                value={fyForm.closingDate}
                disabled={!canEdit}
                onChange={e => setFyForm({ ...fyForm, closingDate: e.target.value })}
              />
            </FieldRow>
            <FieldRow
              label="Year-End Retained Earnings Account Code"
              hint="Target equity account for fiscal year-end closing entries."
            >
              <input
                type="text"
                className="app-input w-full font-mono"
                value={fyForm.yearEndRetainedEarningsAccountCode}
                disabled={!canEdit}
                onChange={e =>
                  setFyForm({ ...fyForm, yearEndRetainedEarningsAccountCode: e.target.value })
                }
              />
            </FieldRow>
          </div>
          <div className="space-y-2.5">
            <ToggleRow
              label="Enforce Period-Close Checklist Before Locking"
              description="Requires all mandatory reconciliation tasks to be complete or waived before closing an accounting period."
              checked={fyForm.enforcePeriodChecklist}
              disabled={!canEdit}
              onChange={v => setFyForm({ ...fyForm, enforcePeriodChecklist: v })}
            />
            <ToggleRow
              label="Auto-Lock Closed Fiscal Periods"
              description="Prevents backdated journal entries, bills, or invoices in any closed fiscal period."
              checked={fyForm.autoLockClosedPeriods}
              disabled={!canEdit}
              onChange={v => setFyForm({ ...fyForm, autoLockClosedPeriods: v })}
            />
          </div>
        </SectionCard>

        <SectionCard
          title="Accounting Periods Registry"
          subtitle="Live financial periods managed in the server ledger."
        >
          {periods.length === 0 ? (
            <p className="text-xs text-slate-500">No accounting periods loaded yet.</p>
          ) : (
            <div className="surface overflow-hidden">
              <div className="overflow-x-auto">
                <table className="data-table data-table-compact">
                  <thead>
                    <tr>
                      <th>Period</th>
                      <th>Opening Date</th>
                      <th>Closing Date</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {periods.map(p => (
                      <tr key={p.id}>
                        <td className="font-semibold text-slate-800 dark:text-slate-100">
                          {p.period_name}
                        </td>
                        <td className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {String(p.start_date).slice(0, 10)}
                        </td>
                        <td className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {String(p.end_date).slice(0, 10)}
                        </td>
                        <td>
                          <StatusBadge
                            tone={p.status === 'closed' ? 'warning' : 'success'}
                            showIcon
                          >
                            {p.status}
                          </StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'financialYears'}
          onReset={() => setFyForm(s.financialYears)}
          onSave={() => void onSaveSection('financialYears', fyForm)}
        />

        <ModalShell
          open={fyModalOpen}
          onClose={() => !fySaving && setFyModalOpen(false)}
          size="md"
        >
          <ModalHeader
            title={editingFy ? `Edit ${editingFy.label}` : 'Create Financial Year'}
            subtitle="Define the fiscal year boundaries, code, and status."
            icon={<Calendar className="h-4 w-4" />}
            onClose={() => !fySaving && setFyModalOpen(false)}
          />
          <form onSubmit={handleSaveFinancialYear}>
            <ModalBody className="space-y-4">
              {fyError && (
                <InlineAlert tone="error" onDismiss={() => setFyError(null)}>
                  {fyError}
                </InlineAlert>
              )}

              {!editingFy && financialYears.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-white/10 dark:bg-white/[0.03]">
                  <span className="text-slate-600 dark:text-slate-300">Quick date preset:</span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => openCreateYearModal('prior')}
                    >
                      Prior Historical Year
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => openCreateYearModal('next')}
                    >
                      Next Fiscal Year
                    </Button>
                  </div>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-3">
                <FormField label="Year #" required>
                  <input
                    type="number"
                    min={0}
                    max={999}
                    className="app-input w-full font-mono"
                    value={fyNumber}
                    onChange={e => setFyNumber(Number(e.target.value) || 1)}
                    required
                  />
                </FormField>
                <FormField label="Year Code" required>
                  <input
                    type="text"
                    className="app-input w-full font-mono"
                    placeholder="FY-2027"
                    value={fyCode}
                    onChange={e => setFyCode(e.target.value)}
                    required
                  />
                </FormField>
                <FormField label="Status" required>
                  <select
                    className="app-input w-full"
                    value={fyStatus}
                    onChange={e => setFyStatus(e.target.value as FinancialYearStatus)}
                  >
                    <option value="open">Open</option>
                    <option value="soft_closed">Soft-Closed</option>
                    <option value="closed">Closed</option>
                  </select>
                </FormField>
              </div>

              <FormField label="Display Label" required>
                <input
                  type="text"
                  className="app-input w-full"
                  placeholder="Year 3 — FY 2027"
                  value={fyLabel}
                  onChange={e => setFyLabel(e.target.value)}
                  required
                />
              </FormField>

              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label="Start Date" required>
                  <input
                    type="date"
                    className="app-input w-full font-mono"
                    value={fyStartDate}
                    onChange={e => setFyStartDate(e.target.value)}
                    required
                  />
                </FormField>
                <FormField label="End Date" required>
                  <input
                    type="date"
                    className="app-input w-full font-mono"
                    value={fyEndDate}
                    onChange={e => setFyEndDate(e.target.value)}
                    required
                  />
                </FormField>
              </div>

              <FormField label="Notes (optional)">
                <input
                  type="text"
                  className="app-input w-full"
                  placeholder="Comparative prior year, audit notes, or fiscal transition details"
                  value={fyNotes}
                  onChange={e => setFyNotes(e.target.value)}
                />
              </FormField>

              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={fyIsCurrent}
                    onChange={e => setFyIsCurrent(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>Set as the company&apos;s current active financial year</span>
                </label>
                {!editingFy && (
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fyAutoPeriods}
                      onChange={e => setFyAutoPeriods(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    <span>Auto-generate 12 monthly fiscal periods for this year</span>
                  </label>
                )}
              </div>
            </ModalBody>
            <ModalFooter
              right={
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={fySaving}
                    onClick={() => setFyModalOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    loading={fySaving}
                    icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                  >
                    {editingFy ? 'Save Changes' : 'Create Financial Year'}
                  </Button>
                </>
              }
            />
          </form>
        </ModalShell>
      </div>
    );
  }

  if (destinationId === 'currencies_exchange_rates') {
    const dirty = JSON.stringify(curForm) !== JSON.stringify(s.currencies);
    const saveFxRate = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!fxFrom.trim() || !Number(fxRate)) return;
      setFxBusy(true);
      try {
        await commercialApi.upsertExchangeRate({
          fromCurrency: fxFrom.trim().toUpperCase(),
          toCurrency: curForm.baseCurrency,
          rateDate: fxDate,
          rate: Number(fxRate),
          source: 'manual',
        });
        setFxRate('');
        triggerShortcutNotice('Exchange rate recorded');
        const list = await commercialApi.listExchangeRates();
        setFxRates(list);
      } catch (err: any) {
        triggerShortcutNotice(err?.message || 'Failed to save exchange rate', 'error');
      } finally {
        setFxBusy(false);
      }
    };

    return (
      <div className="space-y-5">
        <InlineAlert tone="warning">
          <span className="inline-flex items-center gap-1.5">
            <Lock className="h-3.5 w-3.5 shrink-0" />
            <span>
              <strong className="font-semibold">Ledger integrity guard:</strong> Base currency and accounting method are locked once journal transactions exist on the ledger to protect trial-balance integrity.
            </span>
          </span>
        </InlineAlert>

        <SectionCard
          title="Base Currency, Precision & Accounting Method"
          subtitle="Defines reporting currency formatting, decimal places, and rounding behaviour."
        >
          <div className="grid gap-4 sm:grid-cols-4">
            <FieldRow label="Base Currency (ISO)">
              <input
                type="text"
                maxLength={3}
                className="app-input w-full font-mono uppercase"
                value={curForm.baseCurrency}
                disabled={!canEdit}
                onChange={e => setCurForm({ ...curForm, baseCurrency: e.target.value.toUpperCase() })}
              />
            </FieldRow>
            <FieldRow label="Currency Symbol">
              <input
                type="text"
                maxLength={6}
                className="app-input w-full font-mono"
                value={curForm.currencySymbol}
                disabled={!canEdit}
                onChange={e => setCurForm({ ...curForm, currencySymbol: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="Decimal Precision">
              <select
                className="app-input w-full font-mono"
                value={curForm.decimalPlaces}
                disabled={!canEdit}
                onChange={e =>
                  setCurForm({ ...curForm, decimalPlaces: Number(e.target.value) as 2 | 3 | 4 })
                }
              >
                <option value={2}>2 Decimals (0.00)</option>
                <option value={3}>3 Decimals (0.000)</option>
                <option value={4}>4 Decimals (0.0000)</option>
              </select>
            </FieldRow>
            <FieldRow label="Rounding Mode">
              <select
                className="app-input w-full"
                value={curForm.roundingMode}
                disabled={!canEdit}
                onChange={e =>
                  setCurForm({
                    ...curForm,
                    roundingMode: e.target.value as typeof curForm.roundingMode,
                  })
                }
              >
                <option value="HALF_EVEN">Banker&apos;s (HALF_EVEN)</option>
                <option value="HALF_UP">Standard (HALF_UP)</option>
              </select>
            </FieldRow>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FieldRow label="Accounting Method">
              <select
                className="app-input w-full"
                value={curForm.accountingMethod}
                disabled={!canEdit}
                onChange={e =>
                  setCurForm({
                    ...curForm,
                    accountingMethod: e.target.value as 'accrual' | 'cash',
                  })
                }
              >
                <option value="accrual">Accrual Accounting</option>
                <option value="cash">Cash Accounting</option>
              </select>
            </FieldRow>
            <div className="space-y-2.5 pt-1">
              <ToggleRow
                label="Enable Multi-Currency Transactions"
                description="Allow foreign-currency invoices, vendor bills, and FX revaluation."
                checked={curForm.allowMultiCurrency}
                disabled={!canEdit}
                onChange={v => setCurForm({ ...curForm, allowMultiCurrency: v })}
              />
              <ToggleRow
                label="Auto-Apply Latest Effective Exchange Rate"
                description="Prefill foreign-currency transactions using the newest effective FX rate."
                checked={curForm.autoApplyLatestFxRate}
                disabled={!canEdit}
                onChange={v => setCurForm({ ...curForm, autoApplyLatestFxRate: v })}
              />
            </div>
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'currencies'}
          onReset={() => setCurForm(s.currencies)}
          onSave={() => void onSaveSection('currencies', curForm)}
        />

        <SectionCard
          title="Exchange Rates Registry"
          subtitle={`Manage effective exchange rates into base currency (${curForm.baseCurrency}).`}
          actions={
            <span className="inline-flex items-center gap-1 text-2xs font-mono text-slate-500">
              <Coins className="h-3.5 w-3.5" /> {fxRates.length} rate(s)
            </span>
          }
        >
          {canEdit && (
            <form onSubmit={saveFxRate} className="grid gap-3 sm:grid-cols-4 items-end">
              <FieldRow label="From Currency">
                <input
                  type="text"
                  maxLength={3}
                  className="app-input w-full font-mono uppercase"
                  value={fxFrom}
                  onChange={e => setFxFrom(e.target.value.toUpperCase())}
                />
              </FieldRow>
              <FieldRow label={`Rate (1 ${fxFrom} = ? ${curForm.baseCurrency})`}>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  placeholder="1750.00"
                  className="app-input w-full font-mono tabular-nums"
                  value={fxRate}
                  onChange={e => setFxRate(e.target.value)}
                />
              </FieldRow>
              <FieldRow label="Effective Date">
                <input
                  type="date"
                  className="app-input w-full font-mono"
                  value={fxDate}
                  onChange={e => setFxDate(e.target.value)}
                />
              </FieldRow>
              <Button type="submit" variant="secondary" size="sm" loading={fxBusy} icon={<Plus className="h-3.5 w-3.5" />}>
                Save FX Rate
              </Button>
            </form>
          )}
          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>Pair</th>
                    <th>Effective Date</th>
                    <th>Rate</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {fxRates.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-4 text-center text-slate-400">
                        No foreign exchange rates configured yet.
                      </td>
                    </tr>
                  ) : (
                    fxRates.map((r: any) => (
                      <tr key={r.id}>
                        <td className="font-mono font-semibold text-slate-800 dark:text-slate-100">
                          {r.from_currency || r.fromCurrency} → {r.to_currency || r.toCurrency}
                        </td>
                        <td className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {String(r.rate_date || r.rateDate).slice(0, 10)}
                        </td>
                        <td className="font-mono tabular-nums text-slate-800 dark:text-slate-100">
                          {Number(r.rate).toFixed(4)}
                        </td>
                        <td className="text-slate-500">{r.source || 'manual'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </SectionCard>
      </div>
    );
  }

  if (destinationId === 'chart_of_accounts') {
    const dirty = JSON.stringify(coaForm) !== JSON.stringify(s.chartOfAccounts);
    const pickAcct = (
      label: string,
      key: keyof typeof coaForm,
      hint: string,
      useId = false
    ) => {
      const options = useId ? bankAccounts : accounts;
      return (
        <FieldRow label={label} hint={hint}>
          <select
            className="app-input w-full font-mono text-xs"
            value={coaForm[key]}
            disabled={!canEdit}
            onChange={e => setCoaForm({ ...coaForm, [key]: e.target.value })}
          >
            <option value="">— Select Account —</option>
            {options.map(a => (
              <option key={a.id} value={useId ? a.id : a.code || a.id}>
                {a.code ? `${a.code} · ${a.name}` : a.name} ({a.type})
              </option>
            ))}
          </select>
        </FieldRow>
      );
    };

    return (
      <div className="space-y-5">
        <SectionCard
          title="Default Ledger & Control Account Mappings"
          subtitle="Routes automated invoices, POS tenders, inventory movements, customer wallets, and tax liabilities to authoritative GL accounts."
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCurrentView('accounts')}
              icon={<Landmark className="h-3.5 w-3.5" />}
            >
              Inspect Full Chart of Accounts
            </Button>
          }
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FieldRow label="Default Cash / Bank / Mobile Money Deposit Account" hint="Used as default deposit destination for customer payments.">
              <FinancialAccountSelector
                value={coaForm.defaultDepositAccountId}
                onChange={val => setCoaForm({ ...coaForm, defaultDepositAccountId: val })}
                accounts={accounts}
                includeUndeposited
                showCode
                disabled={!canEdit}
                placeholder="— Select Account —"
                className="app-input w-full font-mono text-xs"
              />
            </FieldRow>
            {pickAcct('Referral & Customer Wallet Liability (2310)', 'walletLiabilityAccountCode', 'Liability control account for spend-only customer & referral wallet credits.')}
            {pickAcct('Accounts Receivable Control', 'defaultArAccountCode', 'Open customer balances control account.')}
            {pickAcct('Accounts Payable Control', 'defaultApAccountCode', 'Open supplier bill balances control account.')}
            {pickAcct('Default Sales Revenue Account', 'defaultSalesAccountCode', 'Fallback revenue account for commercial & print sales.')}
            {pickAcct('Default COGS / Print Material Cost', 'defaultCogsAccountCode', 'Cost of goods sold expense account.')}
            {pickAcct('Default Inventory Asset Account', 'defaultInventoryAccountCode', 'Raw materials and stationery asset control account.')}
            {pickAcct('Default Sales Tax / VAT Payable', 'defaultTaxPayableAccountCode', 'Output tax liability control account.')}
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'chartOfAccounts'}
          onReset={() => setCoaForm(s.chartOfAccounts)}
          onSave={() => void onSaveSection('chartOfAccounts', coaForm)}
        />
      </div>
    );
  }

  // Destination 07: payment_details
  const payDirty = JSON.stringify(payForm) !== JSON.stringify(s.paymentDetails);

  const createPaymentAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!providerName.trim() || !accountName.trim() || !accountNumber.trim()) return;
    setAcctBusy(true);
    try {
      await settingsApi.createPaymentAccount({
        accountKind: acctKind,
        providerName: providerName.trim(),
        accountName: accountName.trim(),
        accountNumber: accountNumber.trim(),
        branchOrCode: branchOrCode.trim() || null,
        currencyCode: acctCurrency || 'MWK',
        referencePrefix: refPrefix.trim() || null,
        paymentInstructions: null,
        glAccountId: acctGlId ? Number(acctGlId) : null,
        showOnInvoices: true,
        isDefault: acctDefault,
        isActive: true,
      });
      setProviderName('');
      setAccountName('');
      setAccountNumber('');
      setBranchOrCode('');
      setRefPrefix('');
      setAcctDefault(false);
      triggerShortcutNotice('Payment account added');
      await onRefresh();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to add payment account', 'error');
    } finally {
      setAcctBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <SectionCard
        title="Accepted Payment Methods & Customer Payment Instructions"
        subtitle="Governs available tender buttons in POS checkout and payment guidance printed on customer invoices."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldRow label="Default Payment Terms">
            <select
              className="app-input w-full"
              value={payForm.defaultPaymentTerms}
              disabled={!canEdit}
              onChange={e => setPayForm({ ...payForm, defaultPaymentTerms: e.target.value })}
            >
              {PAYMENT_TERMS_OPTIONS.map(t => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </FieldRow>
          <FieldRow label="Payment Reference Format">
            <input
              type="text"
              className="app-input w-full font-mono"
              value={payForm.paymentReferenceFormat}
              disabled={!canEdit}
              onChange={e => setPayForm({ ...payForm, paymentReferenceFormat: e.target.value })}
            />
          </FieldRow>
          <FieldRow label="Default Payment Instructions" className="sm:col-span-2">
            <textarea
              rows={2}
              className="app-input w-full"
              value={payForm.defaultPaymentInstructions}
              disabled={!canEdit}
              onChange={e =>
                setPayForm({ ...payForm, defaultPaymentInstructions: e.target.value })
              }
            />
          </FieldRow>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-3">
          {(
            [
              ['cash', 'Cash Counter'],
              ['mobile_money', 'Mobile Money'],
              ['card', 'Card / POS Terminal'],
              ['bank_transfer', 'Bank Transfer'],
              ['wallet', 'Customer Spend-Only Wallet'],
              ['on_account', 'On Account (Credit)'],
            ] as const
          ).map(([key, label]) => (
            <ToggleRow
              key={key}
              label={label}
              checked={Boolean(payForm.acceptedMethods[key])}
              disabled={!canEdit}
              onChange={v =>
                setPayForm({
                  ...payForm,
                  acceptedMethods: { ...payForm.acceptedMethods, [key]: v },
                })
              }
            />
          ))}
        </div>
      </SectionCard>

      <SectionSaveBar
        canEdit={canEdit}
        dirty={payDirty}
        saving={savingSection === 'paymentDetails'}
        onReset={() => setPayForm(s.paymentDetails)}
        onSave={() => void onSaveSection('paymentDetails', payForm)}
      />

      <SectionCard
        title="Configured Bank & Mobile Money Payment Accounts"
        subtitle="Displayed on invoices, receipts, and POS tender selection."
      >
        {canEdit && (
          <form onSubmit={createPaymentAccount} className="grid gap-3 sm:grid-cols-4 items-end rounded-md border border-slate-200 bg-slate-50/70 p-3.5 dark:border-white/10 dark:bg-white/[0.02]">
            <FieldRow label="Channel">
              <select
                className="app-input w-full"
                value={acctKind}
                onChange={e => setAcctKind(e.target.value as any)}
              >
                <option value="bank">Bank Account</option>
                <option value="mobile_money">Mobile Money</option>
                <option value="cash_desk">Cash Desk</option>
                <option value="card_merchant">Card Merchant</option>
              </select>
            </FieldRow>
            <FieldRow label="Bank / Provider">
              <input
                type="text"
                placeholder="National Bank / Airtel Money"
                className="app-input w-full"
                value={providerName}
                onChange={e => setProviderName(e.target.value)}
              />
            </FieldRow>
            <FieldRow label="Account Name">
              <input
                type="text"
                placeholder="Prime Printing Press Ltd"
                className="app-input w-full"
                value={accountName}
                onChange={e => setAccountName(e.target.value)}
              />
            </FieldRow>
            <FieldRow label="Account / Till Number">
              <input
                type="text"
                placeholder="1002348891 / Till 402911"
                className="app-input w-full font-mono"
                value={accountNumber}
                onChange={e => setAccountNumber(e.target.value)}
              />
            </FieldRow>
            <FieldRow label="Branch / Sort / Agent Code">
              <input
                type="text"
                className="app-input w-full font-mono"
                value={branchOrCode}
                onChange={e => setBranchOrCode(e.target.value)}
              />
            </FieldRow>
            <FieldRow label="Currency">
              <input
                type="text"
                maxLength={3}
                className="app-input w-full font-mono uppercase"
                value={acctCurrency}
                onChange={e => setAcctCurrency(e.target.value.toUpperCase())}
              />
            </FieldRow>
            <FieldRow label="Linked GL Deposit Account">
              <FinancialAccountSelector
                value={acctGlId}
                onChange={val => setAcctGlId(val)}
                accounts={accounts}
                includeUndeposited
                showCode
                placeholder="— Optional GL Link —"
                className="app-input w-full font-mono text-xs"
              />
            </FieldRow>
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 text-2xs font-medium text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={acctDefault}
                  onChange={e => setAcctDefault(e.target.checked)}
                />
                Default
              </label>
              <Button type="submit" variant="primary" size="sm" loading={acctBusy} icon={<Plus className="h-3.5 w-3.5" />}>
                Add Account
              </Button>
            </div>
          </form>
        )}

        <div className="surface overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table data-table-compact">
              <thead>
                <tr>
                  <th>Kind</th>
                  <th>Provider</th>
                  <th>Account Name</th>
                  <th>Number</th>
                  <th>Currency</th>
                  <th>Status</th>
                  {canEdit && <th className="text-right">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {payload.tables.paymentAccounts.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-4 text-center text-slate-400">
                      No bank or mobile money accounts configured yet.
                    </td>
                  </tr>
                ) : (
                  payload.tables.paymentAccounts.map(pa => (
                    <tr key={pa.id}>
                      <td className="font-mono uppercase text-2xs text-slate-600 dark:text-slate-300">
                        {pa.accountKind.replace('_', ' ')}
                      </td>
                      <td className="font-semibold text-slate-900 dark:text-slate-100">
                        {pa.providerName}
                      </td>
                      <td className="text-slate-700 dark:text-slate-300">{pa.accountName}</td>
                      <td className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {pa.accountNumber}
                      </td>
                      <td className="font-mono">{pa.currencyCode}</td>
                      <td>
                        <div className="flex items-center gap-1.5">
                          <StatusBadge tone={pa.isActive ? 'success' : 'neutral'}>
                            {pa.isActive ? 'Active' : 'Inactive'}
                          </StatusBadge>
                          {pa.isDefault && <StatusBadge tone="info">Default</StatusBadge>}
                        </div>
                      </td>
                      {canEdit && (
                        <td className="text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {!pa.isDefault && pa.isActive && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={async () => {
                                  try {
                                    await settingsApi.updatePaymentAccount(pa.id, { isDefault: true });
                                    triggerShortcutNotice(`${pa.providerName} set as default payment account`);
                                    await onRefresh();
                                  } catch (err: any) {
                                    triggerShortcutNotice(err?.message || 'Failed to update default payment account', 'error');
                                  }
                                }}
                              >
                                Set Default
                              </Button>
                            )}
                            {!pa.isDefault && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={async () => {
                                  try {
                                    await settingsApi.updatePaymentAccount(pa.id, { isActive: !pa.isActive });
                                    triggerShortcutNotice(
                                      pa.isActive
                                        ? `${pa.providerName} deactivated (historical references preserved)`
                                        : `${pa.providerName} reactivated`
                                    );
                                    await onRefresh();
                                  } catch (err: any) {
                                    triggerShortcutNotice(err?.message || 'Failed to update account status', 'error');
                                  }
                                }}
                              >
                                {pa.isActive ? 'Deactivate' : 'Reactivate'}
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={async () => {
                                const ok = await appDialog.confirm({
                                  title: 'Remove Payment Account?',
                                  message: `Remove "${pa.providerName} (${pa.accountNumber})"? Prefer deactivating if historical invoices reference these instructions.`,
                                  confirmLabel: 'Remove Account',
                                  cancelLabel: 'Cancel',
                                  destructive: true,
                                });
                                if (!ok) return;
                                try {
                                  await settingsApi.deletePaymentAccount(pa.id);
                                  triggerShortcutNotice('Payment account removed');
                                  await onRefresh();
                                } catch (err: any) {
                                  triggerShortcutNotice(err?.message || 'Failed to remove payment account', 'error');
                                }
                              }}
                              icon={<Trash2 className="h-3.5 w-3.5 text-rose-500" />}
                            >
                              Remove
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </SectionCard>
    </div>
  );
};
