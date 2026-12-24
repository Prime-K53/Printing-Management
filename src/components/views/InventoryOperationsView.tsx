import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { formatCurrency } from '../../utils/currency';
import { commercialApi } from '../../services/commercialApi';
import { Loader2, Package, Settings } from 'lucide-react';
import { Button, InlineAlert, MobileRecordCard, PageHeader, PageShell, Tabs } from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { StockCountWorkspace } from '../inventory/StockCountWorkspace';

type Tab = 'movements' | 'ledger' | 'bom' | 'consumption' | 'suppliers' | 'actions' | 'counts';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'movements', label: 'Movements' },
  { id: 'ledger', label: 'Stock Ledger' },
  { id: 'bom', label: 'BOM' },
  { id: 'consumption', label: 'Consumption' },
  { id: 'suppliers', label: 'Supplier History' },
  { id: 'actions', label: 'Adjust / Transfer' },
  { id: 'counts', label: 'Stock Counts' },
];

/**
 * Inventory operations console: per-item movement stream, running-balance
 * ledger, bill of materials, job consumption, supplier history, and the
 * write actions (damage write-off, internal transfer) that were previously
 * headless. Also shows company-wide reorder levels.
 */
export const InventoryOperationsView: React.FC = () => {
  const { inventoryItems, companyProfile, triggerShortcutNotice, openSettingsDestination } = useAccounting();
  const { activeCompany } = useAuth();
  const currency = companyProfile.currency || 'K';
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200;

  const [selectedId, setSelectedId] = useState<string>(() => (inventoryItems[0] ? String(inventoryItems[0].id) : ''));
  const [tab, setTab] = useState<Tab>('movements');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<any>(null);

  // Reorder levels (company-wide)
  const [reorder, setReorder] = useState<any>(() =>
    getViewCache<any>('inv-ops:reorder', activeCompany?.id) ?? null
  );

  // Damage form
  const [dmgQty, setDmgQty] = useState('');
  const [dmgReason, setDmgReason] = useState('');
  // Transfer form
  const [xferQty, setXferQty] = useState('');
  const [xferFrom, setXferFrom] = useState('');
  const [xferTo, setXferTo] = useState('');

  const backendId = useMemo(() => (selectedId ? Number(selectedId) : 0), [selectedId]);
  const selectedItem = useMemo(() => inventoryItems.find(i => String(i.id) === selectedId), [inventoryItems, selectedId]);

  const loadTab = useCallback(async () => {
    if (tab === 'counts') {
      setData(null);
      setLoading(false);
      return;
    }
    if (!backendId) {
      setData(null);
      return;
    }
    // Per-item/per-tab cache: revisiting an item+tab paints instantly and
    // revalidates in the background; a cache miss clears stale data so the
    // reveal fallback (not the previous item's rows) shows while loading.
    const cacheKey = tab === 'actions' ? null : `inv-ops:${backendId}:${tab}`;
    const cached = cacheKey ? getViewCache<any>(cacheKey, activeCompany?.id) : undefined;
    if (cached !== undefined) {
      setData(cached);
    } else {
      setData(null);
      setLoading(true);
    }
    setError(null);
    try {
      let result: any = null;
      switch (tab) {
        case 'movements':
          result = await commercialApi.getInventoryMovements(backendId, { limit: 100 });
          break;
        case 'ledger':
          result = await commercialApi.getInventoryLedger(backendId);
          break;
        case 'bom':
          result = await commercialApi.getInventoryBom(backendId);
          break;
        case 'consumption':
          result = await commercialApi.getInventoryConsumption(backendId);
          break;
        case 'suppliers':
          result = await commercialApi.getInventorySupplierHistory(backendId);
          break;
        default:
          result = null;
      }
      setData(result);
      if (cacheKey && result != null) {
        setViewCache(cacheKey, result, activeCompany?.id);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load inventory data');
    } finally {
      setLoading(false);
    }
  }, [backendId, tab, activeCompany?.id]);

  useEffect(() => {
    void loadTab();
  }, [loadTab]);

  useEffect(() => {
    commercialApi
      .getReorderLevels()
      .then(next => {
        setReorder(next);
        setViewCache('inv-ops:reorder', next, activeCompany?.id);
      })
      .catch(() => setReorder(null));
  }, [activeCompany?.id]);

  const handleDamage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!backendId) return;
    setError(null);
    try {
      await commercialApi.recordStockDamage(backendId, { quantity: dmgQty, reason: dmgReason || null });
      triggerShortcutNotice(`Recorded damage of ${dmgQty} for ${selectedItem?.sku ?? 'item'}`);
      setDmgQty('');
      setDmgReason('');
      loadTab();
    } catch (err: any) {
      setError(err?.message || 'Damage write-off failed');
    }
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!backendId) return;
    setError(null);
    try {
      await commercialApi.transferStock({
        fromLocation: xferFrom || null,
        toLocation: xferTo || null,
        lines: [{ itemId: backendId, quantity: xferQty }],
      });
      triggerShortcutNotice(`Transferred ${xferQty} of ${selectedItem?.sku ?? 'item'} to ${xferTo || 'target'}`);
      setXferQty('');
      loadTab();
    } catch (err: any) {
      setError(err?.message || 'Stock transfer failed');
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="Inventory Operations"
        subtitle="Movement audit, stock ledger, BOM, consumption and write actions for every stocked item."
        icon={<Package className="w-5 h-5" strokeWidth={1.75} />}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openSettingsDestination('locations_warehouses')}
            icon={<Settings className="h-3.5 w-3.5" />}
          >
            Configure Warehouses &amp; Inventory
          </Button>
        }
      />

      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      {/* Reorder levels (hidden during blind stock counts so counters do not see on-hand quantities) */}
      {tab !== 'counts' && reorder && Array.isArray(reorder.items) && reorder.items.length > 0 && (
        <div className="surface overflow-hidden">
          <div className="surface-header">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Below Reorder Point</h3>
          </div>
          {isMobileLayout ? (
            <div className="record-card-list p-3">
              {reorder.items.filter((r: any) => r.needsReorder).slice(0, 10).map((r: any, i: number) => (
                <MobileRecordCard
                  key={i}
                  title={r.name}
                  subtitle={r.sku}
                  amount={Number(r.on_hand ?? 0)}
                  amountLabel="On Hand"
                  fields={[
                    { label: 'Reorder Point', value: Number(r.reorder_point ?? 0), mono: true },
                  ]}
                />
              ))}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>Item</th>
                    <th className="text-right">On Hand</th>
                    <th className="text-right">Reorder Point</th>
                  </tr>
                </thead>
                <tbody>
                  {reorder.items.filter((r: any) => r.needsReorder).slice(0, 10).map((r: any, i: number) => (
                    <tr key={i}>
                      <td className="font-mono font-semibold">{r.sku}</td>
                      <td>{r.name}</td>
                      <td className="text-right font-mono tabular-nums">{Number(r.on_hand ?? 0)}</td>
                      <td className="text-right font-mono tabular-nums">{Number(r.reorder_point ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Item selector + tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {tab !== 'counts' ? (
          <div className="flex w-full min-[600px]:w-auto flex-wrap items-center gap-2">
            <label htmlFor="inv-ops-item" className="text-xs font-semibold text-slate-600 dark:text-slate-300">Item:</label>
            <select
              id="inv-ops-item"
              value={selectedId}
              onChange={e => setSelectedId(e.target.value)}
              className="app-input w-full min-[600px]:!w-auto min-[600px]:min-w-[240px] text-xs font-semibold"
            >
              {inventoryItems.length === 0 && <option value="">(no inventory items)</option>}
              {inventoryItems.map(i => (
                <option key={i.id} value={i.id}>
                  {i.sku} — {i.name}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            Location-scoped blind stock counts &amp; write-off approvals
          </div>
        )}

        <Tabs
          ariaLabel="Inventory operation views"
          value={tab}
          onChange={(id) => setTab(id as Tab)}
          tabs={TABS}
        />
      </div>

      {tab === 'counts' ? (
        <StockCountWorkspace />
      ) : (
      <ContentReveal
        loading={loading && data == null}
        fallback={
          <div className="surface p-10 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading…
          </div>
        }
        revealKey={`${backendId}:${tab}`}
      >
      {tab === 'actions' ? (
        <div className="grid grid-cols-1 min-[900px]:grid-cols-2 gap-4">
          <form onSubmit={handleDamage} className="surface p-5 space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Record Damage / Spoilage</h3>
            <label className="block space-y-1">
              <span className="app-label">Quantity</span>
              <input
                type="number"
                min="0"
                step="0.0001"
                value={dmgQty}
                onChange={e => setDmgQty(e.target.value)}
                required
                className="app-input app-input-mono"
              />
            </label>
            <label className="block space-y-1">
              <span className="app-label">Reason</span>
              <input
                value={dmgReason}
                onChange={e => setDmgReason(e.target.value)}
                className="app-input"
              />
            </label>
            <Button type="submit" variant="danger" className="w-full">Write Off Damaged Stock</Button>
          </form>

          <form onSubmit={handleTransfer} className="surface p-5 space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Transfer Stock Between Locations</h3>
            <label className="block space-y-1">
              <span className="app-label">Quantity</span>
              <input
                type="number"
                min="0"
                step="0.0001"
                value={xferQty}
                onChange={e => setXferQty(e.target.value)}
                required
                className="app-input app-input-mono"
              />
            </label>
            <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="app-label">From location</span>
                <input
                  value={xferFrom}
                  onChange={e => setXferFrom(e.target.value)}
                  className="app-input"
                />
              </label>
              <label className="space-y-1">
                <span className="app-label">To location</span>
                <input
                  value={xferTo}
                  onChange={e => setXferTo(e.target.value)}
                  className="app-input"
                />
              </label>
            </div>
            <Button type="submit" variant="primary" className="w-full">Transfer Stock</Button>
          </form>
        </div>
      ) : (
        <div className="surface overflow-hidden">
          {isMobileLayout ? (
            <div className="p-3">
              {tab === 'movements' && (data?.movements || []).length > 0 && (
                <div className="record-card-list">
                  {(data?.movements || []).map((m: any, i: number) => (
                    <MobileRecordCard
                      key={i}
                      title={m.movement_type ?? m.type}
                      subtitle={String(m.movement_at ?? m.created_at ?? m.date ?? '').slice(0, 10)}
                      amount={Number(m.quantity_delta ?? 0)}
                      amountLabel="Qty Δ"
                      fields={[
                        { label: 'Unit Cost', value: formatCurrency(Number(m.unit_cost ?? 0), currency), mono: true },
                        { label: 'Balance', value: Number(m.balance_qty ?? 0), mono: true },
                        ...(m.source_type ? [{ label: 'Source', value: m.source_type }] : []),
                      ]}
                    />
                  ))}
                </div>
              )}
              {tab === 'ledger' && (data?.ledger || []).length > 0 && (
                <div className="record-card-list">
                  {(data?.ledger || []).map((m: any, i: number) => (
                    <MobileRecordCard
                      key={i}
                      title={m.movement_type ?? m.type}
                      subtitle={String(m.movement_at ?? m.created_at ?? m.date ?? '').slice(0, 10)}
                      amount={Number(m.quantity_delta ?? 0)}
                      amountLabel="Qty Δ"
                      fields={[{ label: 'Balance', value: Number(m.balance_qty ?? 0), mono: true }]}
                    />
                  ))}
                </div>
              )}
              {tab === 'bom' && (data?.components || []).length > 0 && (
                <div className="record-card-list">
                  {(data?.components || []).map((c: any, i: number) => (
                    <MobileRecordCard
                      key={i}
                      title={c.raw_material_name ?? c.name ?? c.component_name}
                      subtitle={c.raw_material_sku ?? c.sku ?? c.component_sku}
                      amount={formatCurrency(Number(c.raw_material_avg_cost ?? c.unit_cost ?? 0), currency)}
                      amountLabel="Unit Cost"
                      fields={[{ label: 'Qty / Unit', value: Number(c.quantity_per_unit ?? c.quantity ?? 0), mono: true }]}
                    />
                  ))}
                </div>
              )}
              {tab === 'consumption' && (data?.jobs || []).length > 0 && (
                <div className="record-card-list">
                  {(data?.jobs || []).map((j: any, i: number) => (
                    <MobileRecordCard
                      key={i}
                      title={j.title ?? j.name}
                      subtitle={j.job_number ?? j.jobNumber}
                      amount={Number(j.issued_usage_qty ?? j.quantity ?? j.qty_used ?? 0)}
                      amountLabel="Qty Used"
                      fields={[{ label: 'Date', value: String(j.date ?? j.created_at ?? '').slice(0, 10), mono: true }]}
                    />
                  ))}
                </div>
              )}
              {tab === 'suppliers' && (data?.vendors || []).length > 0 && (
                <div className="record-card-list">
                  {(data?.vendors || []).map((v: any, i: number) => (
                    <MobileRecordCard
                      key={i}
                      title={v.vendorName ?? v.name ?? v.vendor_name}
                      subtitle={`Last: ${String(v.lastPurchaseDate ?? v.last_purchase ?? v.lastDate ?? '').slice(0, 10) || '—'}`}
                      amount={formatCurrency(Number(v.totalValue ?? v.total ?? 0), currency)}
                      amountLabel="Purchases"
                      fields={[{ label: 'Qty', value: Number(v.totalQuantity ?? v.quantity ?? 0), mono: true }]}
                    />
                  ))}
                </div>
              )}
              {((tab === 'movements' && (data?.movements || []).length === 0) ||
                (tab === 'ledger' && (data?.ledger || []).length === 0) ||
                (tab === 'bom' && (data?.components || []).length === 0) ||
                (tab === 'consumption' && (data?.jobs || []).length === 0) ||
                (tab === 'suppliers' && (data?.vendors || []).length === 0)) && (
                <div className="px-4 py-8 text-center text-slate-400 text-xs">
                  <Package className="w-6 h-6 mx-auto mb-1" />
                  No records for this item.
                </div>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  {tab === 'movements' && (
                    <tr>
                      <th>Date</th>
                      <th>Type</th>
                      <th className="text-right">Qty Δ</th>
                      <th className="text-right">Unit Cost</th>
                      <th className="text-right">Balance</th>
                      <th>Source</th>
                    </tr>
                  )}
                  {tab === 'ledger' && (
                    <tr>
                      <th>Date</th>
                      <th>Type</th>
                      <th className="text-right">Qty Δ</th>
                      <th className="text-right">Balance</th>
                    </tr>
                  )}
                  {tab === 'bom' && (
                    <tr>
                      <th>SKU</th>
                      <th>Component</th>
                      <th className="text-right">Qty</th>
                      <th className="text-right">Unit Cost</th>
                    </tr>
                  )}
                  {tab === 'consumption' && (
                    <tr>
                      <th>Job</th>
                      <th>Title</th>
                      <th className="text-right">Qty Used</th>
                      <th>Date</th>
                    </tr>
                  )}
                  {tab === 'suppliers' && (
                    <tr>
                      <th>Vendor</th>
                      <th className="text-right">Purchases</th>
                      <th className="text-right">Qty</th>
                      <th>Last Purchase</th>
                    </tr>
                  )}
                </thead>
                <tbody>
                  {tab === 'movements' &&
                    (data?.movements || []).map((m: any, i: number) => (
                      <tr key={i}>
                        <td className="font-mono">{String(m.movement_at ?? m.created_at ?? m.date ?? '').slice(0, 10)}</td>
                        <td>{m.movement_type ?? m.type}</td>
                        <td className="text-right font-mono tabular-nums">{Number(m.quantity_delta ?? 0)}</td>
                        <td className="text-right font-mono tabular-nums">{formatCurrency(Number(m.unit_cost ?? 0), currency)}</td>
                        <td className="text-right font-mono tabular-nums">{Number(m.balance_qty ?? 0)}</td>
                        <td className="text-slate-500">{m.source_type ?? ''}</td>
                      </tr>
                    ))}
                  {tab === 'ledger' &&
                    (data?.ledger || []).map((m: any, i: number) => (
                      <tr key={i}>
                        <td className="font-mono">{String(m.movement_at ?? m.created_at ?? m.date ?? '').slice(0, 10)}</td>
                        <td>{m.movement_type ?? m.type}</td>
                        <td className="text-right font-mono tabular-nums">{Number(m.quantity_delta ?? 0)}</td>
                        <td className="text-right font-mono tabular-nums">{Number(m.balance_qty ?? 0)}</td>
                      </tr>
                    ))}
                  {tab === 'bom' &&
                    (data?.components || []).map((c: any, i: number) => (
                      <tr key={i}>
                        <td className="font-mono font-semibold">{c.raw_material_sku ?? c.sku ?? c.component_sku}</td>
                        <td>{c.raw_material_name ?? c.name ?? c.component_name}</td>
                        <td className="text-right font-mono tabular-nums">{Number(c.quantity_per_unit ?? c.quantity ?? 0)}</td>
                        <td className="text-right font-mono tabular-nums">{formatCurrency(Number(c.raw_material_avg_cost ?? c.unit_cost ?? 0), currency)}</td>
                      </tr>
                    ))}
                  {tab === 'consumption' &&
                    (data?.jobs || []).map((j: any, i: number) => (
                      <tr key={i}>
                        <td className="font-mono font-semibold">{j.job_number ?? j.jobNumber}</td>
                        <td>{j.title ?? j.name}</td>
                        <td className="text-right font-mono tabular-nums">{Number(j.issued_usage_qty ?? j.quantity ?? j.qty_used ?? 0)}</td>
                        <td className="font-mono">{String(j.date ?? j.created_at ?? '').slice(0, 10)}</td>
                      </tr>
                    ))}
                  {tab === 'suppliers' &&
                    (data?.vendors || []).map((v: any, i: number) => (
                      <tr key={i}>
                        <td>{v.vendorName ?? v.name ?? v.vendor_name}</td>
                        <td className="text-right font-mono tabular-nums">{formatCurrency(Number(v.totalValue ?? v.total ?? 0), currency)}</td>
                        <td className="text-right font-mono tabular-nums">{Number(v.totalQuantity ?? v.quantity ?? 0)}</td>
                        <td className="font-mono">{String(v.lastPurchaseDate ?? v.last_purchase ?? v.lastDate ?? '').slice(0, 10)}</td>
                      </tr>
                    ))}
                  {((tab === 'movements' && (data?.movements || []).length === 0) ||
                    (tab === 'ledger' && (data?.ledger || []).length === 0) ||
                    (tab === 'bom' && (data?.components || []).length === 0) ||
                    (tab === 'consumption' && (data?.jobs || []).length === 0) ||
                    (tab === 'suppliers' && (data?.vendors || []).length === 0)) && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                        <Package className="w-6 h-6 mx-auto mb-1" />
                        No records for this item.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          {tab === 'bom' && data?.computedUnitCost != null && (
            <div className="px-4 py-2 border-t border-slate-200 dark:border-white/[0.08] text-xs">
              Rolled-up unit cost: <strong className="font-mono tabular-nums">{formatCurrency(Number(data.computedUnitCost), currency)}</strong>
            </div>
          )}
        </div>
      )}
      </ContentReveal>
      )}
    </PageShell>
  );
};