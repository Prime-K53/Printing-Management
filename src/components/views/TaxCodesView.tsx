import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency } from '../../utils/currency';
import { Button, InlineAlert, LoadingState, MobileRecordCard, PageHeader, PageShell, Panel, StatusBadge } from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { taxApi, ApiTaxCode } from '../../services/taxApi';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { Percent, Settings } from 'lucide-react';

/**
 * Tax codes & rates: manage the per-company tax code registry (rate +
 * jurisdiction) and review the tax collected by jurisdiction for a period.
 */
export const TaxCodesView: React.FC = () => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200;
  const { companyProfile, triggerShortcutNotice, openSettingsDestination } = useAccounting();
  const { activeCompany } = useAuth();
  const currency = companyProfile.currency || 'K';

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [rate, setRate] = useState('');
  const [jurisdiction, setJurisdiction] = useState('');

  const [startDate, setStartDate] = useState(() => `${new Date().getFullYear()}-01-01`);
  const [endDate, setEndDate] = useState(() => new Date().toISOString().slice(0, 10));

  const cacheKey = `tax-codes:${startDate}:${endDate}`;
  const initialTaxCache = useMemo(
    () => getViewCache<{ codes: ApiTaxCode[]; summary: any }>(cacheKey, activeCompany?.id),
    [cacheKey, activeCompany?.id]
  );

  const [codes, setCodes] = useState<ApiTaxCode[]>(() => initialTaxCache?.codes ?? []);
  const [summary, setSummary] = useState<any | null>(() => initialTaxCache?.summary ?? null);
  const [loading, setLoading] = useState(() => !initialTaxCache);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const cached = getViewCache<{ codes: ApiTaxCode[]; summary: any }>(cacheKey, activeCompany?.id);
    if (!cached) {
      setLoading(true);
    } else {
      setCodes(cached.codes);
      setSummary(cached.summary);
    }
    setError(null);
    try {
      const [c, s] = await Promise.all([taxApi.listCodes(), taxApi.summary(startDate, endDate)]);
      setCodes(c);
      setSummary(s);
      setViewCache(cacheKey, { codes: c, summary: s }, activeCompany?.id);
    } catch (err: any) {
      setError(err?.message || 'Failed to load tax codes');
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id, cacheKey, startDate, endDate]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await taxApi.createCode({ code, name, rate, jurisdiction: jurisdiction || 'General' });
      triggerShortcutNotice(`Tax code ${code.toUpperCase()} created`);
      setCode('');
      setName('');
      setRate('');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to create tax code');
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="Tax Codes & Rates"
        subtitle="Define tax codes (rate + jurisdiction) and review tax collected by jurisdiction."
        icon={<Percent className="h-5 w-5" />}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openSettingsDestination('discount_pricing_rules')}
            icon={<Settings className="h-3.5 w-3.5" />}
          >
            Configure Tax &amp; Discount Rules
          </Button>
        }
      />

      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      {/* Create tax code */}
      <form onSubmit={handleCreate} className="surface grid grid-cols-1 items-end gap-3 p-4 min-[600px]:grid-cols-2 min-[900px]:grid-cols-5">
        <label className="block">
          <span className="app-label">Code</span>
          <input value={code} onChange={e => setCode(e.target.value)} required className="app-input app-input-mono" />
        </label>
        <label className="block">
          <span className="app-label">Name</span>
          <input value={name} onChange={e => setName(e.target.value)} required className="app-input" />
        </label>
        <label className="block">
          <span className="app-label">Rate (%)</span>
          <input type="number" min="0" step="0.0001" value={rate} onChange={e => setRate(e.target.value)} required className="app-input app-input-mono" />
        </label>
        <label className="block">
          <span className="app-label">Jurisdiction</span>
          <input value={jurisdiction} onChange={e => setJurisdiction(e.target.value)} placeholder="General" className="app-input" />
        </label>
        <Button type="submit" variant="primary" loading={busy} loadingLabel="Adding…" icon={<Percent className="h-3.5 w-3.5" />} className="w-full min-[900px]:w-auto">
          Add Code
        </Button>
      </form>

      {/* Codes table */}
      <div className="register-shell">
        <ContentReveal
          loading={loading && codes.length === 0}
          fallback={<LoadingState label="Loading tax codes…" />}
          revealKey={isMobileLayout ? 'mobile' : 'table'}
        >
        {isMobileLayout ? (
          <div className="p-3 space-y-2.5">
            {codes.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">No tax codes defined.</div>
            ) : (
              codes.map(c => (
                <MobileRecordCard
                  key={c.id}
                  title={`${c.code} · ${c.name}`}
                  subtitle={c.jurisdiction}
                  badge={
                    <StatusBadge tone={c.is_active ? 'success' : 'neutral'}>
                      {c.is_active ? 'Active' : 'Inactive'}
                    </StatusBadge>
                  }
                  amount={`${(Number(c.rate) || 0).toFixed(4)}%`}
                  amountLabel="Tax Rate"
                />
              ))
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Name</th>
                  <th className="numeric-cell">Rate</th>
                  <th>Jurisdiction</th>
                  <th>Active</th>
                </tr>
              </thead>
              <tbody>
                {codes.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400">
                      No tax codes defined.
                    </td>
                  </tr>
                ) : (
                  codes.map(c => (
                    <tr key={c.id}>
                      <td className="font-mono font-bold">{c.code}</td>
                      <td className="font-medium">{c.name}</td>
                      <td className="numeric-cell font-mono">{(Number(c.rate) || 0).toFixed(4)}%</td>
                      <td className="text-slate-500 dark:text-slate-400">{c.jurisdiction}</td>
                      <td>
                        <StatusBadge tone={c.is_active ? 'success' : 'neutral'}>
                          {c.is_active ? 'Yes' : 'No'}
                        </StatusBadge>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
        </ContentReveal>
      </div>

      {/* Tax summary by jurisdiction */}
      <Panel
        title="Tax Collected by Jurisdiction"
        bodyClassName="p-0"
        actions={
          <div className="flex flex-wrap items-center gap-2 w-full min-[600px]:w-auto">
            <input
              type="date"
              aria-label="Tax summary start date"
              value={startDate}
              onChange={e => setStartDate(e.target.value)}
              className="app-input w-full min-[600px]:w-auto"
            />
            <input
              type="date"
              aria-label="Tax summary end date"
              value={endDate}
              onChange={e => setEndDate(e.target.value)}
              className="app-input w-full min-[600px]:w-auto"
            />
          </div>
        }
      >
        {isMobileLayout ? (
          <div className="p-3 space-y-2.5">
            {(summary?.rows || []).length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">No invoices in this period.</div>
            ) : (
              <>
                {(summary?.rows || []).map((r: any) => (
                  <MobileRecordCard
                    key={r.jurisdiction}
                    title={r.jurisdiction}
                    subtitle={`${r.invoiceCount} invoice(s)`}
                    amount={formatCurrency(Number(r.taxCollected), currency)}
                    amountLabel="Tax Collected"
                    fields={[
                      { label: 'Taxable Sales', value: formatCurrency(Number(r.taxableSales), currency), mono: true },
                    ]}
                  />
                ))}
                {summary?.totals && (
                  <div className="rounded-lg border border-slate-200 dark:border-white/[0.08] bg-slate-50/70 dark:bg-white/[0.03] p-3 text-xs space-y-1">
                    <div className="font-bold text-slate-900 dark:text-white">Period Totals ({summary.totals.invoiceCount} invoices)</div>
                    <div className="flex items-center justify-between font-mono tabular-nums">
                      <span className="text-slate-500">Taxable Sales</span>
                      <span>{formatCurrency(Number(summary.totals.taxableSales), currency)}</span>
                    </div>
                    <div className="flex items-center justify-between font-mono tabular-nums font-bold">
                      <span className="text-slate-700 dark:text-slate-200">Tax Collected</span>
                      <span>{formatCurrency(Number(summary.totals.taxCollected), currency)}</span>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Jurisdiction</th>
                  <th className="numeric-cell">Invoices</th>
                  <th className="numeric-cell">Taxable Sales</th>
                  <th className="numeric-cell">Tax Collected</th>
                </tr>
              </thead>
              <tbody>
                {(summary?.rows || []).length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-400">
                      No invoices in this period.
                    </td>
                  </tr>
                ) : (
                  (summary?.rows || []).map((r: any) => (
                    <tr key={r.jurisdiction}>
                      <td className="font-semibold">{r.jurisdiction}</td>
                      <td className="numeric-cell font-mono">{r.invoiceCount}</td>
                      <td className="numeric-cell font-mono">{formatCurrency(Number(r.taxableSales), currency)}</td>
                      <td className="numeric-cell font-mono font-semibold">{formatCurrency(Number(r.taxCollected), currency)}</td>
                    </tr>
                  ))
                )}
              </tbody>
              {summary?.totals && (
                <tfoot className="bg-slate-50/70 font-bold dark:bg-white/[0.03]">
                  <tr>
                    <td>Total</td>
                    <td className="numeric-cell font-mono">{summary.totals.invoiceCount}</td>
                    <td className="numeric-cell font-mono">{formatCurrency(Number(summary.totals.taxableSales), currency)}</td>
                    <td className="numeric-cell font-mono">{formatCurrency(Number(summary.totals.taxCollected), currency)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </Panel>
    </PageShell>
  );
};