import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Box,
  Boxes,
  ClipboardList,
  FileText,
  History,
  Layers,
  Package,
  Printer,
  RefreshCw,
  Send,
  ShoppingCart,
  Truck,
  X,
} from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { SendDocumentModal } from '../modals/SendDocumentModal';
import { printWorkspaceWithVerifiedQr } from '../../pdf/verifiedPrint';
import { MobileRecordCard, ModalShell } from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { useAccounting } from '../../context/AccountingContext';
import { shouldShowItemPictures } from '../../shared/itemPicture';
import { ItemThumbnail } from './ItemPictureField';

/**
 * Centered detail modal for a single inventory item.
 *
 * Read-only by design: every tab fetches its data from the server so the
 * quantities and valuations shown here are exactly the ones in the general
 * ledger. Nothing is computed locally from a float.
 */

type TabId = 'overview' | 'ledger' | 'movements' | 'bom' | 'consumption' | 'transactions' | 'suppliers';

interface InventoryItemDrawerProps {
  itemId: number | null;
  sku?: string;
  name?: string;
  /** Tab to open on, so a menu item can deep-link straight to its section. */
  initialTab?: TabId;
  onClose: () => void;
  /** Called after a write operation so the caller can refresh its table. */
  onChanged?: () => void;
}

const TABS: Array<{ id: TabId; label: string; icon: React.ReactNode }> = [
  { id: 'overview', label: 'Overview', icon: <Box className="w-3.5 h-3.5" /> },
  { id: 'ledger', label: 'Stock Ledger', icon: <History className="w-3.5 h-3.5" /> },
  { id: 'movements', label: 'Movements', icon: <Boxes className="w-3.5 h-3.5" /> },
  { id: 'bom', label: 'BOM', icon: <Layers className="w-3.5 h-3.5" /> },
  { id: 'consumption', label: 'Consumption', icon: <ClipboardList className="w-3.5 h-3.5" /> },
  { id: 'transactions', label: 'Journal', icon: <FileText className="w-3.5 h-3.5" /> },
  { id: 'suppliers', label: 'Suppliers', icon: <Truck className="w-3.5 h-3.5" /> },
];

const MOVEMENT_TONES: Record<string, string> = {
  purchase: 'text-emerald-600 dark:text-emerald-400',
  sale: 'text-sky-600 dark:text-sky-400',
  production_consume: 'text-indigo-600 dark:text-indigo-400',
  adjustment: 'text-amber-600 dark:text-amber-400',
  return_in: 'text-emerald-600 dark:text-emerald-400',
  return_out: 'text-rose-600 dark:text-rose-400',
  void: 'text-slate-500 dark:text-slate-400',
  transfer: 'text-violet-600 dark:text-violet-400',
  damage: 'text-rose-600 dark:text-rose-400',
  count_adjust: 'text-amber-600 dark:text-amber-400',
};

const MOVEMENT_LABELS: Record<string, string> = {
  purchase: 'Purchase',
  sale: 'Sale',
  production_consume: 'Production use',
  adjustment: 'Adjustment',
  return_in: 'Return in',
  return_out: 'Return out',
  void: 'Void',
  transfer: 'Transfer',
  damage: 'Damage',
  count_adjust: 'Count correction',
};

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function fmt(value: unknown): string {
  return formatCurrency(num(value));
}

function signedQty(value: unknown): string {
  const n = num(value);
  return `${n > 0 ? '+' : ''}${n}`;
}

const Spinner = () => (
  <div className="flex items-center justify-center gap-2 py-10 text-body text-slate-500">
    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
    Loading from server…
  </div>
);

const ErrorBox = ({ message }: { message: string }) => (
  <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-body text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
    <span>{message}</span>
  </div>
);

const EmptyTab = ({ label }: { label: string }) => (
  <p className="py-10 text-center text-body text-slate-400">{label}</p>
);

export const InventoryItemDrawer: React.FC<InventoryItemDrawerProps> = ({
  itemId,
  sku,
  name,
  initialTab = 'overview',
  onClose,
  onChanged,
}) => {
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
  const [tab, setTab] = useState<TabId>('overview');
  const [sendOpen, setSendOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [ledger, setLedger] = useState<any>(null);
  const [movements, setMovements] = useState<any>(null);
  const [bom, setBom] = useState<any>(null);
  const [consumption, setConsumption] = useState<any>(null);
  const [transactions, setTransactions] = useState<any>(null);
  const [suppliers, setSuppliers] = useState<any>(null);
  const loadedRef = useRef<Set<string>>(new Set());

  const open = itemId != null && Number.isInteger(itemId) && itemId > 0;

  const load = useCallback(
    async (force = false) => {
      if (!itemId) return;
      const needsDetail = force || !loadedRef.current.has('detail');
      const needsTab = force || !loadedRef.current.has(tab);
      if (!needsDetail && !needsTab) return;

      setLoading(true);
      setError(null);
      try {
        // Fetch the tab that is on screen plus the overview, so switching tabs
        // never blocks on a round trip for data it does not display.
        const tasks: Array<Promise<void>> = [];
        if (needsDetail) {
          tasks.push(
            commercialApi.getInventoryItem(itemId).then(d => {
              setDetail(d);
              loadedRef.current.add('detail');
            }),
          );
        }
        if (needsTab && tab === 'ledger') {
          tasks.push(
            commercialApi.getInventoryLedger(itemId).then(d => {
              setLedger(d);
              loadedRef.current.add('ledger');
            }),
          );
        }
        if (needsTab && tab === 'movements') {
          tasks.push(
            commercialApi.getInventoryMovements(itemId, { limit: 100 }).then(d => {
              setMovements(d);
              loadedRef.current.add('movements');
            }),
          );
        }
        if (needsTab && tab === 'bom') {
          tasks.push(
            commercialApi.getInventoryBom(itemId).then(d => {
              setBom(d);
              loadedRef.current.add('bom');
            }),
          );
        }
        if (needsTab && tab === 'consumption') {
          tasks.push(
            commercialApi.getInventoryConsumption(itemId).then(d => {
              setConsumption(d);
              loadedRef.current.add('consumption');
            }),
          );
        }
        if (needsTab && tab === 'transactions') {
          tasks.push(
            commercialApi.getInventoryTransactions(itemId).then(d => {
              setTransactions(d);
              loadedRef.current.add('transactions');
            }),
          );
        }
        if (needsTab && tab === 'suppliers') {
          tasks.push(
            commercialApi.getInventorySupplierHistory(itemId).then(d => {
              setSuppliers(d);
              loadedRef.current.add('suppliers');
            }),
          );
        }
        await Promise.all(tasks);
      } catch (err: any) {
        setError(err?.message || 'Failed to load inventory detail from the server.');
      } finally {
        setLoading(false);
      }
    },
    [itemId, tab]
  );

  useEffect(() => {
    if (!open) return;
    loadedRef.current.clear();
    setTab(initialTab);
    setDetail(null);
    setLedger(null);
    setMovements(null);
    setBom(null);
    setConsumption(null);
    setTransactions(null);
    setSuppliers(null);
    setError(null);
  }, [itemId, open, initialTab]);

  useEffect(() => {
    if (!open) return;
    load();
  }, [open, tab, itemId, load]);

  const { masterSettings } = useAccounting();

  if (!open) return null;

  const showInventoryPictures = shouldShowItemPictures(masterSettings?.salesPos, 'inventory');
  const showPicturePlaceholder = Boolean(masterSettings?.salesPos?.showMissingPicturePlaceholder);
  const symbol = getCurrencySymbol();
  const item = detail?.item ?? {};
  const isStocked = Boolean(item.is_stocked);
  const isValued = Boolean(item.is_valued);

  return (
    <ModalShell open={open} onClose={onClose} titleId="item-drawer-title" size="5xl">
      {/* Header (Quotation Workspace Style) */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3.5 min-[600px]:px-5 dark:border-white/10 dark:bg-slate-900">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <button
            type="button"
            onClick={onClose}
            className="btn btn-secondary shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Inventory
          </button>
          {showInventoryPictures && (Boolean(item.image_url) || showPicturePlaceholder) && (
            <ItemThumbnail
              src={item.image_url}
              alt={item.name || name || 'Inventory item'}
              showPlaceholder={showPicturePlaceholder}
              size="md"
            />
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="item-drawer-title" className="truncate text-[16px] font-semibold text-slate-900 dark:text-white">
                {item.name || name || 'Inventory item'}
              </h2>
                {item.item_type && (
                  <span className="rounded-full bg-brand-50 px-2 py-0.5 text-2xs font-bold capitalize text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                    {String(item.item_type).replace(/_/g, ' ')}
                  </span>
                )}
              </div>
              <p className="mt-0.5 truncate font-mono text-2xs text-slate-500 dark:text-slate-400">
                SKU {item.sku || sku || '—'}
                {item.quantity_on_hand != null ? ` · On hand: ${Number(item.quantity_on_hand).toLocaleString()} ${item.unit || ''}` : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSendOpen(true)}
              className="btn btn-primary btn-sm"
            >
              <Send className="h-3.5 w-3.5" /> Send
            </button>
            <button
              type="button"
              onClick={() =>
                void printWorkspaceWithVerifiedQr({
                  documentKind: 'fiscal_report',
                  documentNumber: `INV-CARD-${String(item.sku || sku || itemId)}`,
                  title: `Inventory Stock Card (${String(item.name || name || itemId)})`,
                }).catch(err => setError(err?.message || 'Unable to print verified stock card.'))
              }
              className="btn btn-secondary btn-sm"
            >
              <Printer className="h-3.5 w-3.5" /> Print
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close detail panel"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-white/10 dark:hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <SendDocumentModal
          open={sendOpen}
          onClose={() => setSendOpen(false)}
          document={{
            documentType: 'Inventory Stock Card',
            documentNumber: String(item.sku || sku || `#${itemId}`),
            title: String(item.name || name || 'Inventory Item'),
            amountLabel: item.selling_price != null ? fmt(item.selling_price) : undefined,
            statusLabel: isStocked ? 'Stocked' : 'Non-stocked',
            summaryText: [
              item.quantity_on_hand != null ? `Quantity on hand: ${Number(item.quantity_on_hand).toLocaleString()} ${item.unit || ''}`.trim() : null,
              item.unit_cost != null ? `Unit cost: ${fmt(item.unit_cost)}` : null,
              item.reorder_point != null ? `Reorder point: ${item.reorder_point}` : null,
            ].filter(Boolean).join('\n'),
          }}
        />

        {/* Tabs */}
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200/80 px-3 py-2 dark:border-white/[0.06]">
          {TABS.map(t => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id}
              className={`flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-2xs font-semibold transition ${
                tab === t.id
                  ? 'bg-brand-600 text-white shadow-sm'
                  : 'text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-white/5 dark:hover:text-slate-200'
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 min-[600px]:p-5">
          {error && <div className="mb-4"><ErrorBox message={error} /></div>}

          {tab === 'overview' && (
            <div className="space-y-4">
              {loading && !detail ? <Spinner /> : detail ? (
                <>
                  <div className="grid grid-cols-2 gap-3 min-[600px]:grid-cols-4">
                    <div className="surface p-3">
                      <div className="text-2xs font-bold uppercase tracking-wide text-slate-500">On hand</div>
                      <div className="mt-1 font-mono text-base font-bold text-slate-900 dark:text-white">
                        {num(item.on_hand)}
                      </div>
                      <div className="text-2xs text-slate-400">{item.usage_unit || 'units'}</div>
                    </div>
                    <div className="surface p-3">
                      <div className="text-2xs font-bold uppercase tracking-wide text-slate-500">Avg cost</div>
                      <div className="mt-1 font-mono text-base font-bold text-slate-900 dark:text-white">
                        {fmt(item.avg_cost)}
                      </div>
                      <div className="text-2xs text-slate-400">{symbol} / {item.usage_unit || 'unit'}</div>
                    </div>
                    <div className="surface p-3">
                      <div className="text-2xs font-bold uppercase tracking-wide text-slate-500">Valuation</div>
                      <div className="mt-1 font-mono text-base font-bold text-slate-900 dark:text-white">
                        {fmt(item.valuation)}
                      </div>
                      <div className="text-2xs text-slate-400">on hand × avg cost</div>
                    </div>
                    <div className="surface p-3">
                      <div className="text-2xs font-bold uppercase tracking-wide text-slate-500">Reorder at</div>
                      <div className="mt-1 font-mono text-base font-bold text-slate-900 dark:text-white">
                        {num(item.reorder_point)}
                      </div>
                      <div className="text-2xs text-slate-400">
                        {num(item.on_hand) <= num(item.reorder_point) ? 'At/below level' : 'Healthy'}
                      </div>
                    </div>
                  </div>

                  {isValued && (
                    <div className="surface space-y-2 p-4 text-body">
                      <h3 className="text-2xs font-bold uppercase tracking-[0.09em] text-slate-500">Cost basis</h3>
                      <dl className="space-y-1.5">
                        {(item.item_type === 'raw_material' ||
                          (item.item_type === 'stationery' && Number(item.conversion_factor ?? 1) > 1)) &&
                          item.purchase_unit_cost != null && (
                          <div className="flex justify-between gap-3">
                            <dt className="text-slate-500 dark:text-slate-400">Purchase cost ({item.purchase_unit || 'purchase'})</dt>
                            <dd className="font-mono font-semibold text-slate-800 dark:text-slate-200">{fmt(item.purchase_unit_cost)}</dd>
                          </div>
                        )}
                        {!(detail.bom?.length > 0 && item.bom_unit_cost != null) && (
                          <div className="flex justify-between gap-3">
                            <dt className="text-slate-500 dark:text-slate-400">
                              {item.item_type === 'raw_material'
                                ? `Standard cost (${item.usage_unit || 'usage'})`
                                : item.item_type === 'stationery' && Number(item.conversion_factor ?? 1) > 1
                                ? `Retail cost (${item.usage_unit || 'Piece'})`
                                : 'Standard cost'}
                            </dt>
                            <dd className="font-mono font-semibold text-slate-800 dark:text-slate-200">{fmt(item.unit_cost)}</dd>
                          </div>
                        )}
                        {isStocked && (
                          <div className="flex justify-between gap-3">
                            <dt className="text-slate-500 dark:text-slate-400">Moving average ({item.usage_unit || 'unit'})</dt>
                            <dd className="font-mono font-semibold text-slate-800 dark:text-slate-200">{fmt(item.avg_cost)}</dd>
                          </div>
                        )}
                        {detail.bom?.length > 0 && item.bom_unit_cost != null && (
                          <div className="flex justify-between gap-3">
                            <dt className="text-slate-500 dark:text-slate-400">Rolled-up BOM cost</dt>
                            <dd className="font-mono font-semibold text-slate-800 dark:text-slate-200">{fmt(item.bom_unit_cost)}</dd>
                          </div>
                        )}
                        {isStocked && (
                          <div className="flex justify-between gap-3">
                            <dt className="text-slate-500 dark:text-slate-400">Reserved</dt>
                            <dd className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                              {num(item.reserved_qty)} {item.usage_unit || 'units'}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </div>
                  )}

                  {detail.variants?.length > 0 && (
                    <div className="surface overflow-hidden">
                      <div className="border-b border-slate-200/70 px-4 py-2 text-2xs font-bold uppercase tracking-[0.09em] text-slate-500 dark:border-white/[0.06]">
                        Variants ({detail.variants.length})
                      </div>
                      {isMobileLayout ? (
                        <div className="record-card-list p-3">
                          {detail.variants.map((v: any) => {
                            const vBomCount = Number(v.bomComponentCount ?? v.bomLines?.length ?? 0);
                            return (
                              <MobileRecordCard
                                key={v.id}
                                title={v.variant_name}
                                subtitle={`${v.sku}${vBomCount > 0 ? ` · BOM (${vBomCount})` : ''}`}
                                amount={fmt(v.unit_cost)}
                                amountLabel="Unit cost"
                                fields={[{ label: 'On hand', value: String(num(v.on_hand)), mono: true }]}
                              />
                            );
                          })}
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-body">
                            <thead className="bg-slate-50 text-2xs uppercase tracking-wide text-slate-500 dark:bg-white/[0.03]">
                              <tr>
                                <th className="px-4 py-2 text-left font-semibold">Variant</th>
                                <th className="px-4 py-2 text-right font-semibold">On hand</th>
                                <th className="px-4 py-2 text-right font-semibold">Cost</th>
                              </tr>
                            </thead>
                            <tbody>
                              {detail.variants.map((v: any) => {
                                const vBomCount = Number(v.bomComponentCount ?? v.bomLines?.length ?? 0);
                                return (
                                  <tr key={v.id} className="border-t border-slate-100 dark:border-white/[0.05]">
                                    <td className="px-4 py-2">
                                      <div className="font-medium text-slate-800 dark:text-slate-200">{v.variant_name}</div>
                                      <div className="font-mono text-2xs text-slate-400">
                                        {v.sku}
                                        {vBomCount > 0 ? ` · BOM (${vBomCount})` : ''}
                                      </div>
                                    </td>
                                    <td className="px-4 py-2 text-right font-mono">{num(v.on_hand)}</td>
                                    <td className="px-4 py-2 text-right font-mono">{fmt(v.unit_cost)}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}

                  {detail.bom?.length > 0 && (
                    <div className="surface overflow-hidden">
                      <div className="border-b border-slate-200/70 px-4 py-2 text-2xs font-bold uppercase tracking-[0.09em] text-slate-500 dark:border-white/[0.06]">
                        BOM components ({detail.bom.length})
                      </div>
                      {isMobileLayout ? (
                        <div className="record-card-list p-3">
                          {detail.bom.map((b: any) => (
                            <MobileRecordCard
                              key={b.id}
                              title={b.raw_material_name}
                              subtitle={b.raw_material_sku}
                              amount={fmt(b.extended_unit_cost)}
                              amountLabel="Extended"
                              fields={[
                                { label: 'Qty / unit', value: `${num(b.quantity_per_unit)} ${b.usage_unit || b.raw_material_usage_unit || 'Unit'}`, mono: true },
                                { label: 'Unit cost', value: fmt(b.raw_material_usage_unit_cost ?? b.raw_material_unit_cost ?? b.raw_material_avg_cost), mono: true },
                              ]}
                            />
                          ))}
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-body">
                            <thead className="bg-slate-50 text-2xs uppercase tracking-wide text-slate-500 dark:bg-white/[0.03]">
                              <tr>
                                <th className="px-4 py-2 text-left font-semibold">Raw material</th>
                                <th className="px-4 py-2 text-right font-semibold">Qty / unit</th>
                                <th className="px-4 py-2 text-right font-semibold">Unit cost</th>
                                <th className="px-4 py-2 text-right font-semibold">Ext.</th>
                              </tr>
                            </thead>
                            <tbody>
                              {detail.bom.map((b: any) => (
                                <tr key={b.id} className="border-t border-slate-100 dark:border-white/[0.05]">
                                  <td className="px-4 py-2">
                                    <div className="font-medium text-slate-800 dark:text-slate-200">{b.raw_material_name}</div>
                                    <div className="font-mono text-2xs text-slate-400">{b.raw_material_sku}</div>
                                  </td>
                                  <td className="px-4 py-2 text-right font-mono">
                                    {num(b.quantity_per_unit)} {b.usage_unit || b.raw_material_usage_unit || 'Unit'}
                                  </td>
                                  <td className="px-4 py-2 text-right font-mono">
                                    {fmt(b.raw_material_usage_unit_cost ?? b.raw_material_unit_cost ?? b.raw_material_avg_cost)}
                                  </td>
                                  <td className="px-4 py-2 text-right font-mono font-semibold">{fmt(b.extended_unit_cost)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}

                  {detail.lastMovement && (
                    <div className="surface space-y-1 p-4 text-body">
                      <h3 className="text-2xs font-bold uppercase tracking-[0.09em] text-slate-500">Last movement</h3>
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-2xs font-bold uppercase ${
                            MOVEMENT_TONES[detail.lastMovement.movement_type] ?? 'text-slate-500'
                          }`}
                        >
                          {MOVEMENT_LABELS[detail.lastMovement.movement_type] ?? detail.lastMovement.movement_type}
                        </span>
                        <span className="font-mono font-semibold">{signedQty(detail.lastMovement.quantity_delta)}</span>
                        <span className="text-slate-400">
                          {String(detail.lastMovement.movement_at).slice(0, 19).replace('T', ' ')}
                        </span>
                      </div>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          )}

          {tab === 'ledger' && (
            <div>
              {loading && !ledger ? <Spinner /> : ledger ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
                    <div className="surface p-3">
                      <div className="text-2xs font-bold uppercase tracking-wide text-slate-500">Receipts</div>
                      <div className="mt-1 font-mono text-body font-bold text-emerald-600 dark:text-emerald-400">
                        {num(ledger.summary.totalReceipts)}
                      </div>
                    </div>
                    <div className="surface p-3">
                      <div className="text-2xs font-bold uppercase tracking-wide text-slate-500">Issues</div>
                      <div className="mt-1 font-mono text-body font-bold text-rose-600 dark:text-rose-400">
                        {num(ledger.summary.totalIssues)}
                      </div>
                    </div>
                    <div className="surface p-3">
                      <div className="text-2xs font-bold uppercase tracking-wide text-slate-500">Net</div>
                      <div className="mt-1 font-mono text-body font-bold text-slate-800 dark:text-slate-200">
                        {num(ledger.summary.netMovement)}
                      </div>
                    </div>
                  </div>
                  {ledger.ledger.length === 0 ? (
                    <EmptyTab label="No stock ledger entries yet." />
                  ) : isMobileLayout ? (
                    <div className="record-card-list">
                      {ledger.ledger.map((row: any) => (
                        <MobileRecordCard
                          key={row.id}
                          title={MOVEMENT_LABELS[row.movement_type] ?? row.movement_type}
                          subtitle={String(row.movement_at).slice(0, 10)}
                          amount={row.direction === 'in' ? `+${num(row.quantity_delta)}` : `-${Math.abs(num(row.quantity_delta))}`}
                          amountLabel="Qty"
                          fields={[{ label: 'Balance', value: String(num(row.balance_qty)), mono: true }]}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="surface overflow-x-auto">
                      <table className="w-full text-body">
                        <thead className="bg-slate-50 text-2xs uppercase tracking-wide text-slate-500 dark:bg-white/[0.03]">
                          <tr>
                            <th className="px-3 py-2 text-left font-semibold">Date</th>
                            <th className="px-3 py-2 text-left font-semibold">Type</th>
                            <th className="px-3 py-2 text-right font-semibold">In</th>
                            <th className="px-3 py-2 text-right font-semibold">Out</th>
                            <th className="px-3 py-2 text-right font-semibold">Balance</th>
                          </tr>
                        </thead>
                        <tbody>
                          {ledger.ledger.map((row: any) => (
                            <tr key={row.id} className="border-t border-slate-100 dark:border-white/[0.05]">
                              <td className="px-3 py-1.5 text-slate-500">
                                {String(row.movement_at).slice(0, 10)}
                              </td>
                              <td
                                className={`px-3 py-1.5 font-semibold ${
                                  MOVEMENT_TONES[row.movement_type] ?? 'text-slate-500'
                                }`}
                              >
                                {MOVEMENT_LABELS[row.movement_type] ?? row.movement_type}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono text-emerald-600 dark:text-emerald-400">
                                {row.direction === 'in' ? num(row.quantity_delta) : ''}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono text-rose-600 dark:text-rose-400">
                                {row.direction === 'out' ? Math.abs(num(row.quantity_delta)) : ''}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono font-semibold">
                                {num(row.balance_qty)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <p className="text-2xs text-slate-400">
                    Balances are the ones stored on each movement row, not recomputed in the browser.
                  </p>
                </div>
              ) : null}
            </div>
          )}

          {tab === 'movements' && (
            <div>
              {loading && !movements ? <Spinner /> : movements ? (
                movements.movements.length === 0 ? (
                  <EmptyTab label="No movements recorded." />
                ) : (
                  <div className="space-y-2">
                    <p className="text-2xs text-slate-400">
                      Showing {movements.movements.length} of {movements.total} movements, newest first.
                    </p>
                    {movements.movements.map((m: any) => (
                      <div key={m.id} className="surface flex items-center justify-between gap-3 p-3 text-body">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`rounded px-1.5 py-0.5 text-2xs font-bold uppercase ${
                                MOVEMENT_TONES[m.movement_type] ?? 'text-slate-500'
                              }`}
                            >
                              {MOVEMENT_LABELS[m.movement_type] ?? m.movement_type}
                            </span>
                            <span className="font-mono text-2xs text-slate-400">
                              {String(m.movement_at).slice(0, 19).replace('T', ' ')}
                            </span>
                          </div>
                          <div className="mt-1 truncate text-2xs text-slate-400">
                            {m.source_type ?? '—'}
                            {m.source_id ? ` #${m.source_id}` : ''}
                            {m.location ? ` · ${m.location}` : ''}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div
                            className={`font-mono text-body font-bold ${
                              num(m.quantity_delta) >= 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {signedQty(m.quantity_delta)}
                          </div>
                          <div className="font-mono text-2xs text-slate-400">bal {num(m.balance_qty)}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : null}
            </div>
          )}

          {tab === 'bom' && (
            <div>
              {loading && !bom ? <Spinner /> : bom ? (
                bom.components.length === 0 ? (
                  <EmptyTab label="This item has no bill of materials." />
                ) : (
                  <div className="space-y-3">
                    <div className="surface flex items-center justify-between p-4 text-body">
                      <span className="font-semibold text-slate-600 dark:text-slate-300">Rolled-up unit cost</span>
                      <span className="font-mono text-base font-bold text-slate-900 dark:text-white">
                        {fmt(bom.computedUnitCost)}
                      </span>
                    </div>
                    {isMobileLayout ? (
                      <div className="record-card-list">
                        {bom.components.map((c: any) => (
                          <MobileRecordCard
                            key={c.id}
                            title={c.raw_material_name}
                            subtitle={c.raw_material_sku}
                            amount={fmt(c.extended_unit_cost)}
                            amountLabel="Extended"
                            fields={[
                              { label: 'Qty/unit', value: `${num(c.quantity_per_unit)} ${c.usage_unit || c.raw_material_usage_unit || 'Unit'}`, mono: true },
                              { label: 'Unit cost', value: fmt(c.raw_material_usage_unit_cost ?? c.raw_material_unit_cost ?? c.raw_material_avg_cost), mono: true },
                            ]}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="surface overflow-x-auto">
                        <table className="w-full text-body">
                          <thead className="bg-slate-50 text-2xs uppercase tracking-wide text-slate-500 dark:bg-white/[0.03]">
                            <tr>
                              <th className="px-3 py-2 text-left font-semibold">Raw material</th>
                              <th className="px-3 py-2 text-right font-semibold">Qty/unit</th>
                              <th className="px-3 py-2 text-right font-semibold">Unit cost</th>
                              <th className="px-3 py-2 text-right font-semibold">Ext.</th>
                            </tr>
                          </thead>
                          <tbody>
                            {bom.components.map((c: any) => (
                              <tr key={c.id} className="border-t border-slate-100 dark:border-white/[0.05]">
                                <td className="px-3 py-1.5">
                                  <div className="font-medium text-slate-800 dark:text-slate-200">{c.raw_material_name}</div>
                                  <div className="font-mono text-2xs text-slate-400">{c.raw_material_sku}</div>
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono">
                                  {num(c.quantity_per_unit)} {c.usage_unit || c.raw_material_usage_unit || 'Unit'}
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono">
                                  {fmt(c.raw_material_usage_unit_cost ?? c.raw_material_unit_cost ?? c.raw_material_avg_cost)}
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono font-semibold">
                                  {fmt(c.extended_unit_cost)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )
              ) : null}
            </div>
          )}

          {tab === 'consumption' && (
            <div>
              {loading && !consumption ? <Spinner /> : consumption ? (
                consumption.jobs.length === 0 ? (
                  <EmptyTab label="No job consumption recorded for this item." />
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3 min-[600px]:grid-cols-4">
                      <div className="surface p-3">
                        <div className="text-2xs font-bold uppercase tracking-wide text-slate-500">Issued</div>
                        <div className="mt-1 font-mono text-body font-bold">{num(consumption.summary.totalIssued)}</div>
                      </div>
                      <div className="surface p-3">
                        <div className="text-2xs font-bold uppercase tracking-wide text-slate-500">Good</div>
                        <div className="mt-1 font-mono text-body font-bold text-emerald-600 dark:text-emerald-400">
                          {num(consumption.summary.totalGood)}
                        </div>
                      </div>
                      <div className="surface p-3">
                        <div className="text-2xs font-bold uppercase tracking-wide text-slate-500">Waste</div>
                        <div className="mt-1 font-mono text-body font-bold text-rose-600 dark:text-rose-400">
                          {num(consumption.summary.totalWaste)}
                        </div>
                        <div className="text-2xs text-slate-400">{consumption.summary.wastePct}</div>
                      </div>
                      <div className="surface p-3">
                        <div className="text-2xs font-bold uppercase tracking-wide text-slate-500">Jobs</div>
                        <div className="mt-1 font-mono text-body font-bold">{consumption.summary.jobCount}</div>
                      </div>
                    </div>
                    {isMobileLayout ? (
                      <div className="record-card-list">
                        {consumption.jobs.map((j: any) => (
                          <MobileRecordCard
                            key={j.id}
                            title={j.job_number}
                            subtitle={String(j.job_status ?? '').replace('_', ' ')}
                            amount={String(num(j.issued_usage_qty))}
                            amountLabel="Issued"
                            fields={[
                              { label: 'Good', value: String(num(j.actual_good_usage_qty)), mono: true },
                              { label: 'Waste', value: String(num(j.waste_usage_qty)), mono: true },
                              { label: 'Returned', value: String(num(j.returned_usage_qty)), mono: true },
                            ]}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="surface overflow-x-auto">
                        <table className="w-full text-body">
                          <thead className="bg-slate-50 text-2xs uppercase tracking-wide text-slate-500 dark:bg-white/[0.03]">
                            <tr>
                              <th className="px-3 py-2 text-left font-semibold">Job</th>
                              <th className="px-3 py-2 text-right font-semibold">Issued</th>
                              <th className="px-3 py-2 text-right font-semibold">Good</th>
                              <th className="px-3 py-2 text-right font-semibold">Waste</th>
                              <th className="px-3 py-2 text-right font-semibold">Returned</th>
                            </tr>
                          </thead>
                          <tbody>
                            {consumption.jobs.map((j: any) => (
                              <tr key={j.id} className="border-t border-slate-100 dark:border-white/[0.05]">
                                <td className="px-3 py-1.5">
                                  <div className="font-medium text-slate-800 dark:text-slate-200">{j.job_number}</div>
                                  <div className="text-2xs capitalize text-slate-400">
                                    {String(j.job_status ?? '').replace('_', ' ')}
                                  </div>
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono">{num(j.issued_usage_qty)}</td>
                                <td className="px-3 py-1.5 text-right font-mono">{num(j.actual_good_usage_qty)}</td>
                                <td className="px-3 py-1.5 text-right font-mono text-rose-600 dark:text-rose-400">
                                  {num(j.waste_usage_qty)}
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono">{num(j.returned_usage_qty)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )
              ) : null}
            </div>
          )}

          {tab === 'transactions' && (
            <div>
              {loading && !transactions ? <Spinner /> : transactions ? (
                <div className="space-y-4">
                  <div className="surface overflow-hidden">
                    <div className="border-b border-slate-200/70 px-4 py-2 text-2xs font-bold uppercase tracking-[0.09em] text-slate-500 dark:border-white/[0.06]">
                      Journal entries
                    </div>
                    {transactions.transactions.length === 0 ? (
                      <EmptyTab label="No journal entries touch this item." />
                    ) : isMobileLayout ? (
                      <div className="record-card-list p-3">
                        {transactions.transactions.map((t: any) => (
                          <MobileRecordCard
                            key={t.id}
                            title={t.entry_number}
                            subtitle={String(t.txn_date).slice(0, 10)}
                            fields={[{ label: 'Description', value: t.description || '—' }]}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-body">
                          <thead className="bg-slate-50 text-2xs uppercase tracking-wide text-slate-500 dark:bg-white/[0.03]">
                            <tr>
                              <th className="px-3 py-2 text-left font-semibold">Entry</th>
                              <th className="px-3 py-2 text-left font-semibold">Date</th>
                              <th className="px-3 py-2 text-left font-semibold">Description</th>
                            </tr>
                          </thead>
                          <tbody>
                            {transactions.transactions.map((t: any) => (
                              <tr key={t.id} className="border-t border-slate-100 dark:border-white/[0.05]">
                                <td className="px-3 py-1.5 font-mono font-semibold">{t.entry_number}</td>
                                <td className="px-3 py-1.5 text-slate-500">
                                  {String(t.txn_date).slice(0, 10)}
                                </td>
                                <td className="px-3 py-1.5 text-slate-700 dark:text-slate-300">
                                  {t.description}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div className="surface overflow-hidden">
                    <div className="border-b border-slate-200/70 px-4 py-2 text-2xs font-bold uppercase tracking-[0.09em] text-slate-500 dark:border-white/[0.06]">
                      Damage register
                    </div>
                    {transactions.damages.length === 0 ? (
                      <EmptyTab label="No damage write-offs recorded." />
                    ) : isMobileLayout ? (
                      <div className="record-card-list p-3">
                        {transactions.damages.map((d: any) => (
                          <MobileRecordCard
                            key={d.id}
                            title={d.reason_code || 'Damage'}
                            subtitle={String(d.damage_date).slice(0, 10)}
                            amount={fmt(d.value)}
                            amountLabel="Value"
                            fields={[
                              { label: 'Qty', value: String(num(d.quantity)), mono: true },
                              ...(d.reason ? [{ label: 'Notes', value: d.reason }] : []),
                            ]}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-body">
                          <thead className="bg-slate-50 text-2xs uppercase tracking-wide text-slate-500 dark:bg-white/[0.03]">
                            <tr>
                              <th className="px-3 py-2 text-left font-semibold">Date</th>
                              <th className="px-3 py-2 text-right font-semibold">Qty</th>
                              <th className="px-3 py-2 text-right font-semibold">Value</th>
                              <th className="px-3 py-2 text-left font-semibold">Reason</th>
                            </tr>
                          </thead>
                          <tbody>
                            {transactions.damages.map((d: any) => (
                              <tr key={d.id} className="border-t border-slate-100 dark:border-white/[0.05]">
                                <td className="px-3 py-1.5 text-slate-500">{String(d.damage_date).slice(0, 10)}</td>
                                <td className="px-3 py-1.5 text-right font-mono">{num(d.quantity)}</td>
                                <td className="px-3 py-1.5 text-right font-mono text-rose-600 dark:text-rose-400">
                                  {fmt(d.value)}
                                </td>
                                <td className="px-3 py-1.5 text-slate-700 dark:text-slate-300">
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-2xs font-semibold dark:bg-white/10">
                                    {d.reason_code}
                                  </span>
                                  {d.reason ? <span className="ml-1.5 text-slate-500">{d.reason}</span> : null}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          )}

          {tab === 'suppliers' && (
            <div>
              {loading && !suppliers ? <Spinner /> : suppliers ? (
                suppliers.vendors.length === 0 ? (
                  <EmptyTab label="No purchase history for this item." />
                ) : (
                  <div className="space-y-3">
                    <div className="surface overflow-hidden">
                      <div className="border-b border-slate-200/70 px-4 py-2 text-2xs font-bold uppercase tracking-[0.09em] text-slate-500 dark:border-white/[0.06]">
                        By vendor
                      </div>
                      {isMobileLayout ? (
                        <div className="record-card-list p-3">
                          {suppliers.vendors.map((v: any) => (
                            <MobileRecordCard
                              key={v.vendorId}
                              title={v.vendorName}
                              subtitle={`${v.orders} orders · Last ${v.lastPurchaseDate ? String(v.lastPurchaseDate).slice(0, 10) : '—'}`}
                              amount={fmt(v.totalValue)}
                              amountLabel="Total"
                              fields={[{ label: 'Qty', value: String(num(v.totalQuantity)), mono: true }]}
                            />
                          ))}
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-body">
                            <thead className="bg-slate-50 text-2xs uppercase tracking-wide text-slate-500 dark:bg-white/[0.03]">
                              <tr>
                                <th className="px-3 py-2 text-left font-semibold">Vendor</th>
                                <th className="px-3 py-2 text-right font-semibold">Orders</th>
                                <th className="px-3 py-2 text-right font-semibold">Qty</th>
                                <th className="px-3 py-2 text-right font-semibold">Total</th>
                                <th className="px-3 py-2 text-left font-semibold">Last</th>
                              </tr>
                            </thead>
                            <tbody>
                              {suppliers.vendors.map((v: any) => (
                                <tr key={v.vendorId} className="border-t border-slate-100 dark:border-white/[0.05]">
                                  <td className="px-3 py-1.5 font-medium text-slate-800 dark:text-slate-200">
                                    {v.vendorName}
                                  </td>
                                  <td className="px-3 py-1.5 text-right font-mono">{v.orders}</td>
                                  <td className="px-3 py-1.5 text-right font-mono">{num(v.totalQuantity)}</td>
                                  <td className="px-3 py-1.5 text-right font-mono font-semibold">{fmt(v.totalValue)}</td>
                                  <td className="px-3 py-1.5 text-slate-500">
                                    {v.lastPurchaseDate ? String(v.lastPurchaseDate).slice(0, 10) : '—'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>

                    <div className="surface overflow-hidden">
                      <div className="border-b border-slate-200/70 px-4 py-2 text-2xs font-bold uppercase tracking-[0.09em] text-slate-500 dark:border-white/[0.06]">
                        Purchases ({suppliers.purchases.length})
                      </div>
                      {suppliers.purchases.length === 0 ? (
                        <EmptyTab label="No bills reference this item." />
                      ) : isMobileLayout ? (
                        <div className="record-card-list p-3">
                          {suppliers.purchases.map((p: any) => (
                            <MobileRecordCard
                              key={p.bill_id}
                              title={p.bill_number}
                              subtitle={`${p.vendor_name} · ${String(p.bill_date).slice(0, 10)}`}
                              amount={fmt(p.line_amount)}
                              amountLabel="Amount"
                              fields={[
                                { label: 'Qty', value: String(num(p.quantity)), mono: true },
                                { label: 'Unit cost', value: fmt(p.unit_cost), mono: true },
                              ]}
                            />
                          ))}
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-body">
                            <thead className="bg-slate-50 text-2xs uppercase tracking-wide text-slate-500 dark:bg-white/[0.03]">
                              <tr>
                                <th className="px-3 py-2 text-left font-semibold">Bill</th>
                                <th className="px-3 py-2 text-left font-semibold">Vendor</th>
                                <th className="px-3 py-2 text-right font-semibold">Qty</th>
                                <th className="px-3 py-2 text-right font-semibold">Unit cost</th>
                                <th className="px-3 py-2 text-right font-semibold">Amount</th>
                              </tr>
                            </thead>
                            <tbody>
                              {suppliers.purchases.map((p: any) => (
                                <tr key={p.bill_id} className="border-t border-slate-100 dark:border-white/[0.05]">
                                  <td className="px-3 py-1.5">
                                    <div className="font-mono font-semibold">{p.bill_number}</div>
                                    <div className="text-2xs text-slate-400">
                                      {String(p.bill_date).slice(0, 10)}
                                    </div>
                                  </td>
                                  <td className="px-3 py-1.5 text-slate-700 dark:text-slate-300">{p.vendor_name}</td>
                                  <td className="px-3 py-1.5 text-right font-mono">{num(p.quantity)}</td>
                                  <td className="px-3 py-1.5 text-right font-mono">{fmt(p.unit_cost)}</td>
                                  <td className="px-3 py-1.5 text-right font-mono font-semibold">{fmt(p.line_amount)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                )
              ) : null}
            </div>
          )}
        </div>

        {/* Footer */}
        <footer className="modal-foot justify-between">
          <p className="flex items-center gap-1.5 text-2xs text-slate-400">
            <BarChart3 className="h-3 w-3" />
            Values from the server ledger
          </p>
          <button
            type="button"
            onClick={() => {
              // Force a refetch of the current tab plus the overview so any
              // stock movement posted elsewhere is reflected immediately.
              load(true);
              onChanged?.();
            }}
            className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-body"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </footer>
    </ModalShell>
  );
};

export default InventoryItemDrawer;
