import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import {
  Button,
  CompactStatusPill,
  CompactTransactionCard,
  CompactTxnMeta,
  EmptyState,
  InlineAlert,
  LoadingState,
  MetricTile,
  PageHeader,
  PageShell,
  StatusBadge,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { fixedAssetApi, ApiFixedAsset, ApiFixedAssetType, ApiRollForward } from '../../services/fixedAssetApi';
import { appDialog } from '../../design-system';
import { useAuth } from '../../context/AuthContext';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { Plus, PlayCircle, Archive, CheckCircle2, Layers, TrendingDown } from 'lucide-react';

/**
 * Fixed-asset register: asset types, capitalised assets, a monthly depreciation
 * run (Dr depreciation expense / Cr accumulated depreciation) and disposal.
 */
export const FixedAssetsView: React.FC = () => {
  const { width } = useResponsiveHeader();
  const isCompactCardLayout = width < 1200;
  const { accounts, companyProfile, triggerShortcutNotice } = useAccounting();
  const { activeCompany } = useAuth();
  const currency = companyProfile.currency || 'K';

  const initialFaCache = useMemo(
    () =>
      getViewCache<{ types: ApiFixedAssetType[]; assets: ApiFixedAsset[]; rollForward: ApiRollForward | null }>(
        'fixed-assets:list',
        activeCompany?.id
      ),
    [activeCompany?.id]
  );

  const [types, setTypes] = useState<ApiFixedAssetType[]>(() => initialFaCache?.types ?? []);
  const [assets, setAssets] = useState<ApiFixedAsset[]>(() => initialFaCache?.assets ?? []);
  const [rollForward, setRollForward] = useState<ApiRollForward | null>(() => initialFaCache?.rollForward ?? null);
  const [loading, setLoading] = useState(() => !initialFaCache);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // New asset type form
  const [showTypeForm, setShowTypeForm] = useState(false);
  const [typeName, setTypeName] = useState('');
  const [typeMethod, setTypeMethod] = useState<'straight_line' | 'declining_balance'>('straight_line');
  const [typeLife, setTypeLife] = useState('5');
  const [typeAssetAcc, setTypeAssetAcc] = useState('');
  const [typeAccumAcc, setTypeAccumAcc] = useState('');
  const [typeExpenseAcc, setTypeExpenseAcc] = useState('');

  // Register asset form
  const [assetTypeId, setAssetTypeId] = useState(() => (initialFaCache?.types?.[0] ? String(initialFaCache.types[0].id) : ''));
  const [assetNumber, setAssetNumber] = useState('');
  const [assetName, setAssetName] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [purchasePrice, setPurchasePrice] = useState('');
  const [salvageValue, setSalvageValue] = useState('0');
  const [assetDescription, setAssetDescription] = useState('');

  // Depreciation run
  const [depPeriod, setDepPeriod] = useState(() => new Date().toISOString().slice(0, 10));

  const load = useCallback(async () => {
    const cached = getViewCache<{ types: ApiFixedAssetType[]; assets: ApiFixedAsset[]; rollForward: ApiRollForward | null }>(
      'fixed-assets:list',
      activeCompany?.id
    );
    if (!cached) setLoading(true);
    setError(null);
    try {
      const [t, a, rf] = await Promise.all([
        fixedAssetApi.listTypes(),
        fixedAssetApi.listAssets(),
        fixedAssetApi.rollForward(),
      ]);
      setTypes(t);
      setAssets(a);
      setRollForward(rf);
      setViewCache('fixed-assets:list', { types: t, assets: a, rollForward: rf }, activeCompany?.id);
      setAssetTypeId(prev => prev || (t[0] ? String(t[0].id) : ''));
    } catch (err: any) {
      setError(err?.message || 'Failed to load fixed assets');
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id]);

  useEffect(() => {
    load();
  }, [load]);

  const activeAccounts = useMemo(() => accounts, [accounts]);

  const handleCreateType = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await fixedAssetApi.createType({
        name: typeName,
        depreciationMethod: typeMethod,
        effectiveLifeYears: Number(typeLife) || 5,
        assetAccountId: typeAssetAcc ? Number(typeAssetAcc) : null,
        accumDeprAccountId: typeAccumAcc ? Number(typeAccumAcc) : null,
        deprExpenseAccountId: typeExpenseAcc ? Number(typeExpenseAcc) : null,
      });
      triggerShortcutNotice(`Asset type "${typeName}" created`);
      setTypeName('');
      setShowTypeForm(false);
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to create asset type');
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await fixedAssetApi.createAsset({
        assetTypeId: Number(assetTypeId),
        assetNumber,
        name: assetName,
        purchaseDate,
        purchasePrice,
        salvageValue,
        description: assetDescription || null,
      });
      triggerShortcutNotice(`Asset ${assetNumber} registered`);
      setAssetNumber('');
      setAssetName('');
      setPurchasePrice('');
      setAssetDescription('');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Failed to register asset');
    } finally {
      setBusy(false);
    }
  };

  const handleRunDepreciation = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fixedAssetApi.runDepreciation(depPeriod);
      if (res.idempotentReplay) {
        triggerShortcutNotice(`Depreciation for ${res.periodDate} was already posted`);
      } else {
        triggerShortcutNotice(
          `Posted ${formatCurrency(Number(res.totalDepreciation) || 0, currency)} depreciation across ${res.assetsDepreciated} asset(s)`
        );
      }
      await load();
    } catch (err: any) {
      setError(err?.message || 'Depreciation run failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDispose = async (asset: ApiFixedAsset) => {
    const proceedsRaw = await appDialog.prompt({
      title: `Dispose Asset ${asset.asset_number}`,
      message: `Dispose "${asset.asset_number} — ${asset.name}"\nNet book value: ${formatCurrency(Number(asset.net_book_value), currency)}\nEnter disposal proceeds (0 if scrapped).`,
      label: 'Disposal proceeds',
      defaultValue: '0',
      inputType: 'number',
      confirmLabel: 'Dispose Asset',
      destructive: true,
    });
    if (proceedsRaw === null) return;
    const proceeds = Number(proceedsRaw) || 0;
    setBusy(true);
    setError(null);
    try {
      const disposal = await fixedAssetApi.dispose(asset.id, { proceeds });
      const outcome =
        disposal.gain > 0
          ? `gain of ${formatCurrency(disposal.gain, currency)}`
          : disposal.loss > 0
          ? `loss of ${formatCurrency(disposal.loss, currency)}`
          : 'no gain or loss';
      triggerShortcutNotice(`Disposed ${asset.asset_number} (${outcome})`);
      await load();
    } catch (err: any) {
      setError(err?.message || 'Disposal failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="Fixed Assets"
        subtitle="Register capitalised assets, run depreciation and retire assets with gain/loss."
        icon={<Archive className="h-5 w-5" />}
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowTypeForm(v => !v)}
              disabled={busy}
              icon={<Plus className="h-3.5 w-3.5" />}
            >
              Asset Type
            </Button>
            <input
              type="date"
              aria-label="Depreciation period date"
              value={depPeriod}
              onChange={e => setDepPeriod(e.target.value)}
              className="app-input w-auto"
            />
            <Button
              variant="primary"
              size="sm"
              onClick={handleRunDepreciation}
              loading={busy}
              loadingLabel="Posting…"
              disabled={loading}
              icon={<PlayCircle className="h-3.5 w-3.5" />}
            >
              Run Depreciation
            </Button>
          </>
        }
      />

      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      {showTypeForm && (
        <form onSubmit={handleCreateType} className="surface grid grid-cols-1 gap-3 p-4 min-[600px]:grid-cols-2 min-[900px]:grid-cols-3">
          <label className="block">
            <span className="app-label">Asset type name</span>
            <input value={typeName} onChange={e => setTypeName(e.target.value)} required className="app-input" />
          </label>
          <label className="block">
            <span className="app-label">Method</span>
            <select value={typeMethod} onChange={e => setTypeMethod(e.target.value as any)} className="app-input">
              <option value="straight_line">Straight line</option>
              <option value="declining_balance">Declining balance</option>
            </select>
          </label>
          <label className="block">
            <span className="app-label">Useful life (years)</span>
            <input type="number" min="1" step="0.5" value={typeLife} onChange={e => setTypeLife(e.target.value)} className="app-input app-input-mono" />
          </label>
          <label className="block">
            <span className="app-label">Asset account</span>
            <select value={typeAssetAcc} onChange={e => setTypeAssetAcc(e.target.value)} className="app-input">
              <option value="">(default 1500)</option>
              {activeAccounts.map(a => (
                <option key={a.id} value={a.id}>
                  {a.code} · {a.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="app-label">Accumulated depreciation account</span>
            <select value={typeAccumAcc} onChange={e => setTypeAccumAcc(e.target.value)} className="app-input">
              <option value="">(default 1590)</option>
              {activeAccounts.map(a => (
                <option key={a.id} value={a.id}>
                  {a.code} · {a.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="app-label">Depreciation expense account</span>
            <select value={typeExpenseAcc} onChange={e => setTypeExpenseAcc(e.target.value)} className="app-input">
              <option value="">(default 6300)</option>
              {activeAccounts.map(a => (
                <option key={a.id} value={a.id}>
                  {a.code} · {a.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-end">
            <Button type="submit" variant="primary" loading={busy} loadingLabel="Saving…" className="w-full">
              Save Asset Type
            </Button>
          </div>
        </form>
      )}

      {/* Roll-forward KPIs */}
      <div className="kpi-strip">
        <MetricTile
          compact
          label="Total Cost"
          value={formatCurrency(Number(rollForward?.totalCost ?? 0), currency)}
          tone="blue"
          icon={<Layers className="h-4 w-4" />}
        />
        <MetricTile
          compact
          label="Accumulated Depreciation"
          value={formatCurrency(Number(rollForward?.totalAccumulatedDepreciation ?? 0), currency)}
          tone="amber"
          icon={<TrendingDown className="h-4 w-4" />}
        />
        <MetricTile
          compact
          label="Net Book Value"
          value={formatCurrency(Number(rollForward?.totalNetBookValue ?? 0), currency)}
          tone="emerald"
          icon={<CheckCircle2 className="h-4 w-4" />}
        />
        <MetricTile
          compact
          label="Active / Disposed"
          value={`${rollForward?.activeCount ?? 0} / ${rollForward?.disposedCount ?? 0}`}
          tone="neutral"
          icon={<Archive className="h-4 w-4" />}
        />
      </div>

      {/* Register asset */}
      <form onSubmit={handleRegister} className="surface grid grid-cols-1 gap-3 p-4 min-[600px]:grid-cols-2 min-[900px]:grid-cols-3">
        <label className="block">
          <span className="app-label">Asset type</span>
          <select value={assetTypeId} onChange={e => setAssetTypeId(e.target.value)} required className="app-input">
            {types.length === 0 && <option value="">(create an asset type first)</option>}
            {types.map(t => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="app-label">Asset number</span>
          <input value={assetNumber} onChange={e => setAssetNumber(e.target.value)} required className="app-input app-input-mono" />
        </label>
        <label className="block">
          <span className="app-label">Name</span>
          <input value={assetName} onChange={e => setAssetName(e.target.value)} required className="app-input" />
        </label>
        <label className="block">
          <span className="app-label">Purchase date</span>
          <input type="date" value={purchaseDate} onChange={e => setPurchaseDate(e.target.value)} className="app-input" />
        </label>
        <label className="block">
          <span className="app-label">Purchase price</span>
          <input type="number" min="0" step="0.01" value={purchasePrice} onChange={e => setPurchasePrice(e.target.value)} required className="app-input app-input-mono" />
        </label>
        <label className="block">
          <span className="app-label">Salvage value</span>
          <input type="number" min="0" step="0.01" value={salvageValue} onChange={e => setSalvageValue(e.target.value)} className="app-input app-input-mono" />
        </label>
        <div className="flex items-end min-[900px]:col-span-3">
          <Button type="submit" variant="primary" disabled={types.length === 0} loading={busy} loadingLabel="Registering…" icon={<Plus className="h-3.5 w-3.5" />} className="w-full min-[600px]:w-auto">
            Register Asset
          </Button>
        </div>
      </form>

      {/* Assets table */}
      <div className="register-shell">
        <ContentReveal
          loading={loading && assets.length === 0}
          fallback={<LoadingState label="Loading fixed assets…" />}
          revealKey={isCompactCardLayout ? 'mobile' : 'table'}
        >
        {assets.length === 0 ? (
          <EmptyState
            title="No fixed assets registered yet"
            description="Create an asset type and register capitalised equipment to track depreciation."
            icon={<Archive className="h-5 w-5" />}
          />
        ) : isCompactCardLayout ? (
          <div className="compact-txn-list p-3">
            {assets.map(a => (
              <CompactTransactionCard
                key={a.id}
                muted={a.status === 'disposed'}
                primaryId={a.asset_number}
                badge={
                  a.status === 'disposed' ? (
                    <CompactStatusPill tone="neutral">Disposed</CompactStatusPill>
                  ) : (
                    <CompactStatusPill tone="paid">Active</CompactStatusPill>
                  )
                }
                amount={formatCurrency(Number(a.net_book_value), currency)}
                amountTone="paid"
                subtitle={`${a.name} · ${a.asset_type_name}`}
                meta={
                  <CompactTxnMeta
                    items={[
                      `Cost ${formatCurrency(Number(a.purchase_price), currency)}`,
                      `Accum. Dep. ${formatCurrency(Number(a.accumulated_depreciation), currency)}`,
                    ]}
                  />
                }
                actions={
                  a.status === 'registered' ? (
                    <Button variant="danger" size="sm" onClick={() => handleDispose(a)} disabled={busy}>
                      Dispose
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Number</th>
                  <th>Name</th>
                  <th>Type</th>
                  <th className="numeric-cell">Cost</th>
                  <th className="numeric-cell">Accum. Dep.</th>
                  <th className="numeric-cell">NBV</th>
                  <th>Status</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {assets.map(a => (
                  <tr key={a.id}>
                    <td className="font-mono font-bold">{a.asset_number}</td>
                    <td className="font-medium">{a.name}</td>
                    <td className="text-slate-500 dark:text-slate-400">{a.asset_type_name}</td>
                    <td className="numeric-cell font-mono">{formatCurrency(Number(a.purchase_price), currency)}</td>
                    <td className="numeric-cell font-mono text-amber-700 dark:text-amber-400">
                      {formatCurrency(Number(a.accumulated_depreciation), currency)}
                    </td>
                    <td className="numeric-cell font-mono font-semibold">{formatCurrency(Number(a.net_book_value), currency)}</td>
                    <td>
                      {a.status === 'disposed' ? (
                        <StatusBadge tone="neutral" icon={<CheckCircle2 className="h-3 w-3" />}>
                          Disposed
                        </StatusBadge>
                      ) : (
                        <StatusBadge tone="success">Active</StatusBadge>
                      )}
                    </td>
                    <td className="text-right">
                      {a.status === 'registered' && (
                        <Button variant="danger" size="sm" onClick={() => handleDispose(a)} disabled={busy}>
                          Dispose
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        </ContentReveal>
      </div>
    </PageShell>
  );
};