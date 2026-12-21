import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { AiAssistPanel } from '../ai/AiAssistPanel';
import { useAccounting } from '../../context/AccountingContext';
import { downloadSafeCsv } from '../../utils/csv';
import { useAuth } from '../../context/AuthContext';
import { commercialApi } from '../../services/commercialApi';
import { financeControlsApi } from '../../services/financeControlsApi';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import {
  BomComponent,
  INVOICEABLE_ITEM_TYPES,
  InventoryItem,
  ItemVariant,
  ITEM_TYPE_LABELS,
  STOCKED_ITEM_TYPES,
} from '../../types/accounting';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { appDialog } from '../../design-system';
import { AdvancedActionsMenu } from '../actions/AdvancedActionsMenu';
import { resolveActions } from '../../actions/evaluateActions';
import type { ActionEligibilityContext, AdvancedActionDefinition } from '../../actions/types';
import {
  TransactionDetailDrawer,
  TransactionActionMenu,
  TransactionContextMenu,
  TransactionSelectionProvider,
  useTransactionSelection,
  type DetailSection,
} from '../../transaction-interaction';
import {
  Package,
  Plus,
  Search,
  AlertTriangle,
  CheckCircle2,
  Layers,
  X,
  FileText,
  Copy,
  SlidersHorizontal,
  Trash2,
  Save,
  Tags,
  Calculator,
  PackageMinus,
  Truck,
  ClipboardList,
  History,
  Boxes,
  BarChart3,
  ShoppingCart,
  Pencil,
  Download,
  Upload,
  Loader2,
  ChevronDown,
} from 'lucide-react';
import { InventoryItemDrawer } from '../inventory/InventoryItemDrawer';
import { ItemDetailsWorkspace } from '../inventory/ItemDetailsWorkspace';
import { ItemThumbnail } from '../inventory/ItemPictureField';
import { shouldShowItemPictures } from '../../shared/itemPicture';
import { NewItemModal } from '../modals/NewItemModal';
import { ExcelImportModal } from '../modals/ExcelImportModal';
import { excelApi } from '../../services/excelApi';
import { Button, CompactStatusPill, CompactTransactionCard, CompactTxnMeta, ModalHeader, ModalShell, PageHeader, PageShell, Tabs } from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { TableSelectionBar } from '../common/TableSelectionBar';
import { RecordNumberLink } from '../common/RecordNumberLink';
import {
  OPEN_INVENTORY_EVENT,
  consumePendingInventoryTarget,
  type GenericRecordOpenTarget,
} from '../../services/recordNavigation';

type DrawerTabId =
  | 'overview'
  | 'ledger'
  | 'movements'
  | 'bom'
  | 'consumption'
  | 'transactions'
  | 'suppliers';

/**
 * Open the detail drawer on a specific tab. Every drill-down menu item funnels
 * through here so a "View Stock Ledger" action lands on the ledger, not on a
 * generic overview.
 */
const openDetail = (
  itemId: number | string,
  sku: string,
  name: string,
  tab: DrawerTabId,
  setItem: (id: number | null) => void,
  setLabel: (v: { sku?: string; name?: string }) => void,
  setTab: (t: DrawerTabId) => void
) => {
  setLabel({ sku, name });
  setTab(tab);
  setItem(Number(itemId));
};
import { StockDamageModal } from '../inventory/StockDamageModal';
import { StockTransferModal } from '../inventory/StockTransferModal';
import { StockCountModal } from '../inventory/StockCountModal';
import { TransferReceiveModal } from '../inventory/TransferReceiveModal';

interface InventoryTableProps<TRow extends { id: string | number }> {
  rows: TRow[];
  colSpan: number;
  emptyMessage: string;
  renderHeader: () => React.ReactNode;
  renderCells: (row: TRow) => React.ReactNode;
  renderMobileCard?: (
    row: TRow,
    helpers: {
      isSelected: boolean;
      isHighlighted: boolean;
      toggleSelect: (shiftKey?: boolean) => void;
    }
  ) => React.ReactNode;
  onRowClick: (row: TRow) => void;
  onRowContextMenu: (row: TRow, point: { x: number; y: number }) => void;
  selectedId: string | number | null;
  highlightedId?: string | number | null;
  notify: (message: string, tone?: 'success' | 'error' | 'warning' | 'info') => void;
  exportName: string;
  exportHeader: string[];
  exportRows: (rows: TRow[]) => any[][];
}

function InventoryTableInner<TRow extends { id: string | number }>({
  rows,
  colSpan,
  emptyMessage,
  renderHeader,
  renderCells,
  renderMobileCard,
  onRowClick,
  onRowContextMenu,
  selectedId,
  highlightedId = null,
  notify,
  exportName,
  exportHeader,
  exportRows,
}: InventoryTableProps<TRow>) {
  const { width } = useResponsiveHeader();
  const isMobileLayout = Boolean(renderMobileCard) && width < 1200;
  const selection = useTransactionSelection();
  useEffect(() => {
    selection.setOrderedIds(rows.map((r) => r.id));
  }, [rows, selection]);
  const selectedRows = rows.filter((r) => selection.isSelected(r.id));
  const allSelected = rows.length > 0 && rows.every((r) => selection.isSelected(r.id));

  const exportSelected = () => {
    downloadSafeCsv(exportName, exportHeader, exportRows(selectedRows));
    notify(`Exported ${selectedRows.length} item(s)`);
  };

  return (
    <>
      <TableSelectionBar
        count={selectedRows.length}
        onExportCsv={exportSelected}
        onClear={() => selection.clear()}
        className="mx-1"
      />
      {isMobileLayout && renderMobileCard ? (
        <div className="space-y-3 p-3">
          {rows.length > 0 && (
            <label className="inline-flex min-h-[36px] items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                aria-label="Select all items"
                checked={allSelected}
                onChange={() => (allSelected ? selection.clear() : selection.selectAll(rows.map((r) => r.id)))}
                className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
              />
              <span>Select all items ({rows.length})</span>
            </label>
          )}
          {rows.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-slate-500 font-sans">
              {emptyMessage}
            </div>
          ) : (
            <div className="compact-txn-list">
              {rows.map((row) => {
                const isSelected = selection.isSelected(row.id);
                const isHighlighted = highlightedId != null && String(highlightedId) === String(row.id);
                return (
                  <React.Fragment key={row.id}>
                    {renderMobileCard(row, {
                      isSelected,
                      isHighlighted,
                      toggleSelect: (shiftKey?: boolean) => selection.toggle(row.id, { shiftKey }),
                    })}
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th className="w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all items"
                    checked={allSelected}
                    onChange={() => (allSelected ? selection.clear() : selection.selectAll(rows.map((r) => r.id)))}
                  />
                </th>
                {renderHeader()}
              </tr>
            </thead>
            <tbody className="font-mono">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={colSpan + 1} className="px-4 py-10 text-center text-slate-500 font-sans">
                    {emptyMessage}
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const isSelected = selection.isSelected(row.id);
                  const isHighlighted = highlightedId != null && String(highlightedId) === String(row.id);
                  return (
                    <tr
                      key={row.id}
                      data-record-id={`inv-item-${row.id}`}
                      data-highlighted={isHighlighted ? 'true' : undefined}
                      onClick={() => onRowClick(row)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        onRowContextMenu(row, { x: e.clientX, y: e.clientY });
                      }}
                      className={`cursor-pointer ${
                        isHighlighted
                          ? 'bg-brand-50/95 dark:bg-brand-900/35 ring-2 ring-inset ring-brand-500/80 dark:ring-brand-400/80'
                          : isSelected
                          ? 'bg-blue-50/70 dark:bg-blue-900/20'
                          : selectedId === row.id
                          ? 'bg-blue-50/70 dark:bg-blue-900/20 ring-1 ring-inset ring-blue-200 dark:ring-blue-800'
                          : ''
                      }`}
                    >
                      <td className="align-top" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${row.id}`}
                          checked={isSelected}
                          onChange={(e) => selection.toggle(row.id, { shiftKey: (e.nativeEvent as MouseEvent).shiftKey })}
                        />
                      </td>
                      {renderCells(row)}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function InventoryTable<TRow extends { id: string | number }>(props: InventoryTableProps<TRow>) {
  return (
    <TransactionSelectionProvider>
      <InventoryTableInner {...props} />
    </TransactionSelectionProvider>
  );
}

export const InventoryView: React.FC = () => {
  const {
    companyProfile,
    masterSettings,
    inventoryItems,
    setIsNewItemOpen,
    setIsNewInvoiceOpen,
    getRawUsageUnitCost,
    computeBomUnitCost,
    getItemUnitCost,
    refreshFinancialData,
    triggerShortcutNotice,
    setCurrentView,
  } = useAccounting();
  const showInventoryPictures = shouldShowItemPictures(masterSettings?.salesPos, 'inventory');
  const showPicturePlaceholder = Boolean(masterSettings?.salesPos?.showMissingPicturePlaceholder);
  const { hasPermission, authenticated, permissions, activeCompany } = useAuth();
  const canWriteInventory = hasPermission('inventory:write');
  const canAdjustStock = hasPermission('inventory:adjust');
  const canTransferStock = hasPermission('inventory:transfer');
  const canRunStockCount = hasPermission('inventory:count');
  const canRecordDamage = hasPermission('inventory:damage');
  const canDeactivateItem = hasPermission('inventory:deactivate');
  const currency = companyProfile.currency || 'K';
  const currencySymbol = getCurrencySymbol(currency);
  const { width: viewportWidth } = useResponsiveHeader();
  const isPhoneViewport = viewportWidth < 600;

  // Advanced operations: detail drawer plus the stock damage / transfer / count dialogs.
  const [detailItemId, setDetailItemId] = useState<number | null>(null);
  const [detailItemLabel, setDetailItemLabel] = useState<{ sku?: string; name?: string }>({});
  const [detailTab, setDetailTab] = useState<DrawerTabId>('overview');
  const [damageItem, setDamageItem] = useState<InventoryItem | null>(null);
  const [editItem, setEditItem] = useState<InventoryItem | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferItemId, setTransferItemId] = useState<string | number | null>(null);
  const [countOpen, setCountOpen] = useState(false);
  const [countItemId, setCountItemId] = useState<string | number | null>(null);
  const [receiveTransferOpen, setReceiveTransferOpen] = useState(false);
  const [importExcelOpen, setImportExcelOpen] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [selectedItemId, setSelectedItemId] = useState<string | number | null>(null);
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; item: InventoryItem } | null>(null);

  const handleExportExcel = useCallback(async () => {
    setExportingExcel(true);
    try {
      await excelApi.exportEntity('inventory');
      triggerShortcutNotice('Exported inventory items to Excel (.xlsx).', 'success');
    } catch (err) {
      triggerShortcutNotice(
        err instanceof Error ? err.message : 'Failed to export inventory items to Excel.',
        'error'
      );
    } finally {
      setExportingExcel(false);
    }
  }, [triggerShortcutNotice]);

  // Unified full-page Item Details Workspace state (with double-click guard)
  const [workspaceItemId, setWorkspaceItemId] = useState<number | null>(null);
  const [workspaceData, setWorkspaceData] = useState<any | null>(null);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const openingWorkspaceRef = useRef<{ id: number; at: number } | null>(null);

  const openItemWorkspace = useCallback(async (id: number, opts?: { force?: boolean }) => {
    const numId = Number(id);
    if (!Number.isFinite(numId) || numId <= 0) return;
    const now = Date.now();
    if (
      !opts?.force &&
      openingWorkspaceRef.current &&
      openingWorkspaceRef.current.id === numId &&
      now - openingWorkspaceRef.current.at < 450
    ) {
      return;
    }
    openingWorkspaceRef.current = { id: numId, at: now };
    setWorkspaceItemId(numId);
    setWorkspaceLoading(true);
    setWorkspaceError(null);
    try {
      const payload = await commercialApi.getInventoryItemWorkspace(numId);
      setWorkspaceData(payload);
    } catch (err: any) {
      setWorkspaceError(err?.message || 'Failed to load item details workspace.');
    } finally {
      setWorkspaceLoading(false);
    }
  }, []);

  const refreshActiveWorkspace = useCallback(() => {
    if (workspaceItemId != null) {
      void openItemWorkspace(workspaceItemId, { force: true });
    }
  }, [workspaceItemId, openItemWorkspace]);

  const activeWorkspaceInventoryItem = useMemo<InventoryItem | null>(() => {
    if (workspaceItemId == null) return null;
    return inventoryItems.find(i => Number(i.id) === Number(workspaceItemId)) ?? null;
  }, [inventoryItems, workspaceItemId]);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterType, setFilterType] = useState<string>('all');

  const applyInventoryTarget = React.useCallback(
    (target: GenericRecordOpenTarget) => {
      const match = inventoryItems.find((item) => {
        if (target.recordId && String(item.id) === String(target.recordId)) return true;
        if (target.recordNumber && item.sku.toLowerCase() === target.recordNumber.toLowerCase()) return true;
        return false;
      });
      if (!match) return;
      setSearchQuery('');
      setFilterType('all');
      setSelectedItemId(Number(match.id));
      setHighlightedItemId(String(match.id));
      window.setTimeout(() => {
        const el = document.querySelector(`[data-record-id="inv-item-${match.id}"]`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 80);
    },
    [inventoryItems]
  );

  useEffect(() => {
    const pending = consumePendingInventoryTarget();
    if (pending) applyInventoryTarget(pending);
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<GenericRecordOpenTarget>).detail;
      if (detail) applyInventoryTarget(detail);
    };
    window.addEventListener(OPEN_INVENTORY_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_INVENTORY_EVENT, onOpen);
  }, [applyInventoryTarget]);
  const [itemToAdjust, setItemToAdjust] = useState<InventoryItem | null>(null);
  const [adjustmentQty, setAdjustmentQty] = useState<number>(0);
  const [adjustmentQtyUnit, setAdjustmentQtyUnit] = useState<'inventory' | 'purchase'>('inventory');
  const [adjustmentReason, setAdjustmentReason] = useState('Physical count audit adjustment');
  const [adjusting, setAdjusting] = useState(false);
  const [adjustError, setAdjustError] = useState<string | null>(null);
  const [savingItem, setSavingItem] = useState(false);

  // BOM Inspector / Editor state (for Printed Products & Printing Services)
  const [bomEditItem, setBomEditItem] = useState<InventoryItem | null>(null);
  const [draftBomLines, setDraftBomLines] = useState<BomComponent[]>([]);
  const [draftBomTarget, setDraftBomTarget] = useState<'base' | number>('base');
  const [draftBomMap, setDraftBomMap] = useState<Record<string, BomComponent[]>>({});
  const [draftSalesPrice, setDraftSalesPrice] = useState<number>(0);
  const [draftVariantPrices, setDraftVariantPrices] = useState<Record<string, number>>({});

  // Raw Material & Stationery Conversion & Cost Editor
  const [rawEditItem, setRawEditItem] = useState<InventoryItem | null>(null);
  const [draftRawCost, setDraftRawCost] = useState<number>(0);
  const [draftPurchaseUnit, setDraftPurchaseUnit] = useState('Ream');
  const [draftUsageUnit, setDraftUsageUnit] = useState('Sheet');
  const [draftConversionFactor, setDraftConversionFactor] = useState<number>(500);

  // Variants Manager Modal (for Stationery & Printed Products)
  const [variantEditItem, setVariantEditItem] = useState<InventoryItem | null>(null);
  const [draftVariants, setDraftVariants] = useState<ItemVariant[]>([]);
  const [expandedVariantIdx, setExpandedVariantIdx] = useState<number | null>(null);

  const rawMaterials = useMemo(
    () => inventoryItems.filter(i => i.type === 'raw_material'),
    [inventoryItems]
  );

  const filteredItems = inventoryItems.filter(item => {
    const q = searchQuery.toLowerCase();
    const matchesSearch =
      item.name.toLowerCase().includes(q) ||
      item.sku.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      (item.variants || []).some(
        v => v.name.toLowerCase().includes(q) || v.sku.toLowerCase().includes(q)
      );

    if (!matchesSearch) return false;
    if (filterType === 'low_stock') return STOCKED_ITEM_TYPES.includes(item.type) && item.onHand <= item.reorderPoint;
    if (filterType !== 'all') return item.type === filterType;
    return true;
  });

  // Only raw_material and stationery hold physical stock valuation
  const clientValuation = inventoryItems
    .filter(i => STOCKED_ITEM_TYPES.includes(i.type))
    .reduce((sum, i) => {
      if (i.type === 'stationery' && i.variants && i.variants.length > 0) {
        return sum + i.variants.reduce((vs, v) => vs + v.onHand * v.cost, 0);
      }
      return sum + i.onHand * i.cost;
    }, 0);

  // Canonical FIFO valuation from the backend (same figures as Finance
  // Controls → Inventory Valuation); client calc is only a fallback when the
  // user lacks reports:read or the request fails.
  const [backendValuation, setBackendValuation] = useState<{ value: number; difference: number | null } | null>(null);
  useEffect(() => {
    if (!hasPermission('reports:read')) return;
    let cancelled = false;
    const loadValuation = () => {
      financeControlsApi
        .getReport('inventoryValuation')
        .then(r => {
          if (cancelled || !r?.totals) return;
          setBackendValuation({
            value: Number(r.totals.inventoryValue) || 0,
            difference: r.totals.difference !== undefined ? Number(r.totals.difference) : null,
          });
        })
        .catch(() => {});
    };
    loadValuation();
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, loadValuation);
    return () => {
      cancelled = true;
      window.removeEventListener(ACCOUNTING_UPDATED_EVENT, loadValuation);
    };
  }, [hasPermission]);
  const totalValuation = backendValuation ? backendValuation.value : clientValuation;

  const lowStockItems = inventoryItems.filter(
    i => STOCKED_ITEM_TYPES.includes(i.type) && i.onHand <= i.reorderPoint
  );

  const printedProductCount = inventoryItems.filter(i => i.type === 'printed_product').length;
  const invoiceableCount = inventoryItems.filter(i => INVOICEABLE_ITEM_TYPES.includes(i.type)).length;

  const handleApplyAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!itemToAdjust || adjustmentQty === 0) return;
    if (!canWriteInventory) {
      setAdjustError('Your role cannot post inventory adjustments (inventory:write).');
      return;
    }

    setAdjusting(true);
    setAdjustError(null);
    try {
      const backendId = Number(itemToAdjust.id);
      if (!Number.isInteger(backendId) || backendId <= 0) {
        throw new Error(
          'This item is not linked to a server record yet. Create it in the catalog so the adjustment can be posted.'
        );
      }
      const supportsPurchaseUnitAdjust =
        itemToAdjust.type === 'raw_material' ||
        (itemToAdjust.type === 'stationery' &&
          ((itemToAdjust.conversionFactor || 1) > 1 ||
            (Boolean(itemToAdjust.purchaseUnit) &&
              Boolean(itemToAdjust.usageUnit) &&
              itemToAdjust.purchaseUnit !== itemToAdjust.usageUnit)));
      const result = await commercialApi.adjustInventoryStock(backendId, {
        adjustmentQty,
        quantityUnit: supportsPurchaseUnitAdjust ? adjustmentQtyUnit : 'inventory',
        reason: adjustmentReason,
      });
      if (result.approvalRequired) {
        const requestId = result.approvalRequest?.id;
        triggerShortcutNotice(
          result.message ||
            `This write-off requires approval${
              requestId ? ` (request #${requestId})` : ''
            }. It will post once an approver signs off.`,
          'error'
        );
        setItemToAdjust(null);
        refreshActiveWorkspace();
        return;
      }
      const adjustment = result.adjustment;
      triggerShortcutNotice(
        `Adjusted ${adjustment.sku} by ${
          Number(adjustment.quantityDelta) > 0 ? '+' : ''
        }${adjustment.quantityDelta} · posted ${adjustment.entryNumber} (new on hand ${adjustment.onHandAfter})`
      );
      setItemToAdjust(null);
    } catch (err: any) {
      const message = err?.message || 'Failed to post the stock adjustment';
      setAdjustError(message);
      triggerShortcutNotice(message, 'error');
    } finally {
      setAdjusting(false);
    }
  };

  /**
   * Deactivate an item. The server refuses when stock remains or the item is
   * referenced by bills, invoices or job material requirements, so a bad
   * deactivation surfaces as a message rather than silently orphaning history.
   */
  const handleDeactivate = async (item: InventoryItem) => {
    if (!canDeactivateItem) {
      triggerShortcutNotice('Your role cannot deactivate inventory items (inventory:deactivate).', 'error');
      return;
    }
    const backendId = Number(item.id);
    if (!Number.isInteger(backendId) || backendId <= 0) {
      triggerShortcutNotice('This item is not linked to a server record yet.', 'error');
      return;
    }
    const confirmed = await appDialog.confirm({
      title: `Deactivate ${item.sku}`,
      message: `Deactivate ${item.sku} — ${item.name}?\n\nThe item will no longer appear in the active catalog. This cannot be undone from the UI.`,
      confirmLabel: 'Deactivate Item',
      destructive: true,
    });
    if (!confirmed) return;
    try {
      const result = await commercialApi.deactivateInventoryItem(backendId);
      triggerShortcutNotice(`Deactivated ${result.sku} — ${result.name}`);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to deactivate the item.', 'error');
    }
  };

  /**
   * Duplicate an inventory item cleanly: creates a brand-new item with a newly
   * generated SKU (never copying the source SKU or appending -COPY), while
   * preserving BOM components, active variants (with new SKUs), and material specs.
   */
  const handleDuplicate = async (item: InventoryItem) => {
    if (!canWriteInventory) {
      triggerShortcutNotice('Your role cannot create or duplicate inventory items (inventory:write).', 'error');
      return;
    }
    const backendId = Number(item.id);
    if (!Number.isInteger(backendId) || backendId <= 0) {
      triggerShortcutNotice('This item is not linked to a server record yet.', 'error');
      return;
    }
    const enteredName = await appDialog.prompt({
      title: `Duplicate Item — New SKU`,
      message: `Create a new inventory item from "${item.name}" (${item.sku}) with a freshly generated unique SKU. Existing BOMs, variants (each given a new SKU), and specifications will be preserved with 0 opening stock.`,
      label: 'New Item Name',
      defaultValue: `${item.name} (New)`,
      required: true,
      confirmLabel: 'Create New Item',
    });
    if (enteredName === null) return;
    const trimmedName = enteredName.trim();
    if (!trimmedName) return;

    try {
      const res = await commercialApi.duplicateInventoryItem(backendId, { name: trimmedName });
      await refreshFinancialData();
      const newId = Number(res?.item?.id);
      const summaryParts: string[] = [];
      if (res.copiedBomCount > 0) summaryParts.push(`${res.copiedBomCount} BOM item(s)`);
      if (res.copiedVariantCount > 0) summaryParts.push(`${res.copiedVariantCount} variant(s)`);
      const detailText = summaryParts.length > 0 ? ` with ${summaryParts.join(' and ')}` : '';
      triggerShortcutNotice(`Created new SKU ${res.item.sku}${detailText}`);
      if (Number.isInteger(newId) && newId > 0) {
        setSelectedItemId(newId);
        if (workspaceItemId != null) {
          void openItemWorkspace(newId, { force: true });
        } else {
          setHighlightedItemId(String(newId));
        }
      }
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to duplicate inventory item.', 'error');
    }
  };

  const mapApiBomRows = (rows: any[]): BomComponent[] =>
    (rows || []).map((c: any) => ({
      rawMaterialId: String(c.raw_material_item_id ?? c.rawMaterialItemId ?? c.rawMaterialId),
      quantityPerUnit: Number(c.quantity_per_unit ?? c.quantityPerUnit ?? 0),
    }));

  const openBomEditor = (item: InventoryItem, initialTarget: 'base' | number = 'base') => {
    const baseLines = item.bomLines ? item.bomLines.map(b => ({ ...b })) : [];
    const initialMap: Record<string, BomComponent[]> = { base: baseLines };
    const initialVarPrices: Record<string, number> = {};
    for (const v of item.variants || []) {
      const vid = Number(v.id);
      if (Number.isInteger(vid) && vid > 0) {
        initialVarPrices[String(vid)] = Number(v.salesPrice ?? 0);
        if (Array.isArray(v.bomLines)) {
          initialMap[String(vid)] = v.bomLines.map(b => ({ ...b }));
        }
      }
    }
    const safeTarget: 'base' | number =
      initialTarget !== 'base' &&
      (item.variants || []).some(v => Number(v.id) === Number(initialTarget))
        ? Number(initialTarget)
        : 'base';
    setBomEditItem(item);
    setDraftBomTarget(safeTarget);
    setDraftBomMap(initialMap);
    setDraftBomLines(
      safeTarget === 'base'
        ? baseLines
        : (initialMap[String(safeTarget)] || []).map(b => ({ ...b }))
    );
    setDraftSalesPrice(item.salesPrice);
    setDraftVariantPrices(initialVarPrices);

    const bid = Number(item.id);
    if (Number.isInteger(bid) && bid > 0) {
      commercialApi
        .getInventoryItem(bid)
        .then(res => {
          const serverBase = mapApiBomRows(res?.bom || []);
          const nextMap: Record<string, BomComponent[]> = { base: serverBase };
          const nextVarPrices: Record<string, number> = {};
          const serverVariants: ItemVariant[] = Array.isArray(res?.variants)
            ? res.variants.map((v: any) => {
                const vid = Number(v.id);
                const rawVBom = v.bomLines ?? v.bom_lines ?? v.bom ?? [];
                const vBom = mapApiBomRows(rawVBom);
                const vSalesPrice = Number(v.sales_price ?? v.salesPrice ?? 0);
                if (Number.isInteger(vid) && vid > 0) {
                  nextMap[String(vid)] = vBom;
                  nextVarPrices[String(vid)] = vSalesPrice;
                }
                return {
                  id: String(v.id),
                  name: v.variant_name || v.name || '',
                  sku: v.sku || '',
                  cost: Number(v.unit_cost ?? v.cost ?? 0),
                  salesPrice: vSalesPrice,
                  onHand: Number(v.on_hand ?? v.onHand ?? 0),
                  reorderPoint: Number(v.reorder_point ?? v.reorderPoint ?? 0),
                  bomComponentCount: Number(v.bomComponentCount ?? v.bom_component_count ?? vBom.length),
                  bomLines: vBom,
                };
              })
            : item.variants || [];
          setBomEditItem(prev => (prev && Number(prev.id) === bid ? { ...prev, variants: serverVariants } : prev));
          setDraftBomMap(nextMap);
          setDraftVariantPrices(nextVarPrices);
          setDraftBomTarget(curr => {
            const key = curr === 'base' ? 'base' : String(curr);
            setDraftBomLines((nextMap[key] || (curr === 'base' ? serverBase : [])).map(b => ({ ...b })));
            return curr;
          });
        })
        .catch(() => {
          commercialApi
            .getInventoryBom(bid)
            .then(res => {
              const serverBase = mapApiBomRows(res.components || []);
              setDraftBomMap(prev => ({ ...prev, base: serverBase }));
              setDraftBomTarget(curr => {
                if (curr === 'base') setDraftBomLines(serverBase);
                return curr;
              });
            })
            .catch(() => {});
        });
    }
  };

  const switchBomTarget = (nextTarget: 'base' | number) => {
    const currentKey = draftBomTarget === 'base' ? 'base' : String(draftBomTarget);
    const updatedMap = {
      ...draftBomMap,
      [currentKey]: draftBomLines.map(l => ({ ...l })),
    };
    setDraftBomMap(updatedMap);
    setDraftBomTarget(nextTarget);
    const nextKey = nextTarget === 'base' ? 'base' : String(nextTarget);
    setDraftBomLines((updatedMap[nextKey] || []).map(l => ({ ...l })));
  };

  const handleSaveBom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bomEditItem) return;
    if (!canWriteInventory) {
      triggerShortcutNotice('Your role cannot edit inventory (inventory:write).', 'error');
      return;
    }
    setSavingItem(true);
    try {
      const backendId = Number(bomEditItem.id);
      if (!Number.isInteger(backendId) || backendId <= 0) {
        throw new Error('This item is not linked to a server record yet.');
      }
      const currentKey = draftBomTarget === 'base' ? 'base' : String(draftBomTarget);
      const finalMap: Record<string, BomComponent[]> = {
        ...draftBomMap,
        [currentKey]: draftBomLines.map(l => ({ ...l })),
      };

      await commercialApi.updateInventoryItem(backendId, {
        salesPrice: draftSalesPrice,
      });

      const cleanBaseLines = (finalMap.base || []).filter(
        l => Number(l.rawMaterialId) > 0 && Number(l.quantityPerUnit) > 0
      );
      if (cleanBaseLines.length > 0 || (bomEditItem.type === 'printing_service' && draftBomTarget === 'base')) {
        await commercialApi.setInventoryItemBom(
          backendId,
          cleanBaseLines.map(l => ({
            rawMaterialItemId: Number(l.rawMaterialId),
            quantityPerUnit: Number(l.quantityPerUnit),
          }))
        );
      }

      if (bomEditItem.type === 'printed_product' && bomEditItem.variants && bomEditItem.variants.length > 0) {
        for (const variant of bomEditItem.variants) {
          const vid = Number(variant.id);
          if (!Number.isInteger(vid) || vid <= 0) continue;
          const vLines = finalMap[String(vid)];
          if (!vLines) continue;
          const cleanVLines = vLines.filter(
            l => Number(l.rawMaterialId) > 0 && Number(l.quantityPerUnit) > 0
          );
          if (cleanVLines.length > 0 || vid === draftBomTarget) {
            await commercialApi.setInventoryItemVariantBom(
              backendId,
              vid,
              cleanVLines.map(l => ({
                rawMaterialItemId: Number(l.rawMaterialId),
                quantityPerUnit: Number(l.quantityPerUnit),
              }))
            );
          }
        }

        const variantPriceChanged = bomEditItem.variants.some(v => {
          const vid = Number(v.id);
          return (
            Number.isInteger(vid) &&
            vid > 0 &&
            draftVariantPrices[String(vid)] !== undefined &&
            Number(draftVariantPrices[String(vid)]) !== Number(v.salesPrice)
          );
        });
        if (variantPriceChanged) {
          await commercialApi.setInventoryItemVariants(
            backendId,
            bomEditItem.variants.map(v => {
              const vid = Number(v.id);
              const nextPrice =
                Number.isInteger(vid) && vid > 0 && draftVariantPrices[String(vid)] !== undefined
                  ? Number(draftVariantPrices[String(vid)])
                  : Number(v.salesPrice) || 0;
              return {
                id: Number.isInteger(vid) && vid > 0 ? vid : undefined,
                sku: v.sku,
                name: v.name,
                unitCost: Number(v.cost) || 0,
                salesPrice: nextPrice,
                onHand: Number(v.onHand) || 0,
                reorderPoint: Number(v.reorderPoint) || 0,
              };
            })
          );
        }
      }

      triggerShortcutNotice(`Updated BOM & selling price for ${bomEditItem.sku} on the server`);
      setBomEditItem(null);
      refreshActiveWorkspace();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to update the item', 'error');
    } finally {
      setSavingItem(false);
    }
  };

  const openRawEditor = (item: InventoryItem) => {
    const conv = Number(item.conversionFactor ?? 1) || 1;
    const isStationery = item.type === 'stationery';
    const purchaseCost =
      item.purchaseUnitCost ??
      (item.usageUnitCost != null ? item.usageUnitCost * conv : Number(item.cost ?? 0) * conv);
    setRawEditItem(item);
    setDraftRawCost(purchaseCost);
    setDraftPurchaseUnit(item.purchaseUnit || (isStationery ? 'Box' : 'Ream'));
    setDraftUsageUnit(item.usageUnit || (isStationery ? 'Piece' : 'Sheet'));
    setDraftConversionFactor(conv);
  };

  const handleSaveRawEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawEditItem) return;
    if (!canWriteInventory) {
      triggerShortcutNotice('Your role cannot edit inventory (inventory:write).', 'error');
      return;
    }
    if (!(draftConversionFactor > 0)) {
      triggerShortcutNotice('Conversion factor must be greater than zero.', 'error');
      return;
    }
    setSavingItem(true);
    try {
      const backendId = Number(rawEditItem.id);
      if (!Number.isInteger(backendId) || backendId <= 0) {
        throw new Error('This item is not linked to a server record yet.');
      }
      await commercialApi.updateInventoryItem(backendId, {
        purchaseUnitCost: draftRawCost,
        costBasis: 'purchase',
        purchaseUnit: draftPurchaseUnit,
        usageUnit: draftUsageUnit,
        conversionFactor: draftConversionFactor,
      });
      triggerShortcutNotice(`Updated ${rawEditItem.sku} cost & units on the server`);
      setRawEditItem(null);
      refreshActiveWorkspace();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to update the item', 'error');
    } finally {
      setSavingItem(false);
    }
  };

  const openVariantsEditor = (item: InventoryItem) => {
    setVariantEditItem(item);
    setExpandedVariantIdx(null);
    setDraftVariants(
      item.variants
        ? item.variants.map(v => ({
            ...v,
            bomLines: v.bomLines ? v.bomLines.map(b => ({ ...b })) : [],
          }))
        : []
    );
    const bid = Number(item.id);
    if (Number.isInteger(bid) && bid > 0) {
      commercialApi
        .getInventoryItem(bid)
        .then(res => {
          if (Array.isArray(res?.variants)) {
            setDraftVariants(
              res.variants.map((v: any) => {
                const rawVBom = v.bomLines ?? v.bom_lines ?? v.bom ?? [];
                const vBom = mapApiBomRows(rawVBom);
                return {
                  id: String(v.id),
                  name: v.variant_name || v.name || '',
                  sku: v.sku || '',
                  cost: Number(v.unit_cost ?? v.cost ?? 0),
                  salesPrice: Number(v.sales_price ?? v.salesPrice ?? 0),
                  onHand: Number(v.on_hand ?? v.onHand ?? 0),
                  reorderPoint: Number(v.reorder_point ?? v.reorderPoint ?? 0),
                  bomComponentCount: Number(v.bomComponentCount ?? v.bom_component_count ?? vBom.length),
                  bomLines: vBom,
                };
              })
            );
          }
        })
        .catch(() => {});
    }
  };

  const handleSaveVariants = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!variantEditItem) return;
    if (!canWriteInventory) {
      triggerShortcutNotice('Your role cannot edit inventory (inventory:write).', 'error');
      return;
    }
    setSavingItem(true);
    try {
      const backendId = Number(variantEditItem.id);
      if (!Number.isInteger(backendId) || backendId <= 0) {
        throw new Error('This item is not linked to a server record yet.');
      }
      await commercialApi.setInventoryItemVariants(
        backendId,
        draftVariants.map(v => {
          const parsedId = Number(v.id);
          const cleanBomLines =
            variantEditItem.type === 'printed_product'
              ? (v.bomLines || [])
                  .filter(b => Number(b.rawMaterialId) > 0 && Number(b.quantityPerUnit) > 0)
                  .map(b => ({
                    rawMaterialItemId: Number(b.rawMaterialId),
                    quantityPerUnit: Number(b.quantityPerUnit),
                  }))
              : undefined;
          const computedCost =
            variantEditItem.type === 'printed_product' && v.bomLines && v.bomLines.length > 0
              ? computeBomUnitCost(v.bomLines)
              : Number(v.cost) || 0;
          return {
            id: Number.isInteger(parsedId) && parsedId > 0 ? parsedId : undefined,
            sku: v.sku,
            name: v.name,
            unitCost: computedCost,
            salesPrice: Number(v.salesPrice) || 0,
            onHand: Number(v.onHand) || 0,
            reorderPoint: Number(v.reorderPoint) || 0,
            bomLines: cleanBomLines,
          };
        })
      );
      triggerShortcutNotice(`Saved ${draftVariants.length} variant(s) for ${variantEditItem.sku}`);
      setVariantEditItem(null);
      refreshActiveWorkspace();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to save the variants', 'error');
    } finally {
      setSavingItem(false);
    }
  };

  const buildInventoryActionContext = (item: InventoryItem, pendingId?: string | null): ActionEligibilityContext<InventoryItem> => ({
    authenticated,
    permissions,
    role: activeCompany?.role || null,
    companyId: activeCompany?.id ?? null,
    moduleKey: 'inventory',
    entityType: 'inventory_item',
    record: item,
    recordStatus: item.type,
    pendingActionIds: pendingId ? [pendingId] : [],
  });

  const buildInventoryActionDefinitions = (item: InventoryItem): AdvancedActionDefinition<InventoryItem>[] => {
    const defs: AdvancedActionDefinition<InventoryItem>[] = [];
    const isStocked = STOCKED_ITEM_TYPES.includes(item.type);
    const isInvoiceable = INVOICEABLE_ITEM_TYPES.includes(item.type);
    defs.push({
      id: 'inv.view-item',
      label: 'View Item & Stock Detail',
      icon: <Package className="w-3.5 h-3.5 text-blue-600" />,
      group: 'view',
      groupLabel: 'Item',
      requiredPermission: 'inventory:read',
      execute: async () => openDetail(item.id, item.sku, item.name, 'overview', setDetailItemId, setDetailItemLabel, setDetailTab),
    });
    if (isStocked && canAdjustStock) {
      defs.push({ id: 'inv.adjust-stock', label: 'Adjust Stock Qty', icon: <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600" />, group: 'process', groupLabel: 'Stock', requiredPermission: 'inventory:adjust', execute: async () => { setItemToAdjust(item); setAdjustmentQty(0); setAdjustmentQtyUnit('inventory'); } });
    }
    if (isStocked && canTransferStock) {
      defs.push({ id: 'inv.transfer-stock', label: 'Transfer Stock', icon: <Truck className="w-3.5 h-3.5 text-violet-600" />, group: 'process', groupLabel: 'Stock', requiredPermission: 'inventory:transfer', execute: async () => { setTransferItemId(item.id); setTransferOpen(true); } });
    }
    if (isStocked && canRunStockCount) {
      defs.push({ id: 'inv.stock-count', label: 'Count Stock', icon: <ClipboardList className="w-3.5 h-3.5 text-amber-600" />, group: 'process', groupLabel: 'Stock', requiredPermission: 'inventory:count', execute: async () => { setCountItemId(item.id); setCountOpen(true); } });
    }
    if (isStocked && canRecordDamage) {
      defs.push({ id: 'inv.record-damage', label: 'Record Damage / Write-Off', icon: <PackageMinus className="w-3.5 h-3.5 text-rose-600" />, group: 'process', groupLabel: 'Stock', requiredPermission: 'inventory:damage', execute: async () => setDamageItem(item) });
      defs.push({
        id: 'inv.scrap-writeoff',
        label: 'Scrap Write-Off (Job/Reason)',
        icon: <PackageMinus className="w-3.5 h-3.5 text-orange-600" />,
        group: 'process',
        groupLabel: 'Stock',
        requiredPermission: 'inventory:damage',
        execute: async () => {
          const qty = await appDialog.prompt({
            title: `Scrap Write-Off — ${item.sku}`,
            message: `Enter the scrap quantity for ${item.sku} (${item.name}).`,
            label: 'Scrap quantity',
            defaultValue: '1',
            inputType: 'number',
            required: true,
          });
          if (qty === null) return;
          const reason = await appDialog.prompt({
            title: `Scrap Reason — ${item.sku}`,
            message: 'Provide the scrap reason or job reference.',
            label: 'Scrap reason / job reference',
            defaultValue: 'Production spoilage',
            required: true,
            destructive: true,
          });
          if (reason === null) return;
          if (!reason.trim()) throw new Error('Reason is required');
          await commercialApi.recordScrapWriteOff(Number(item.id), { quantity: Number(qty), reason: reason.trim(), reasonCode: 'scrap', jobReference: reason.trim() });
          triggerShortcutNotice(`Scrap write-off recorded for ${item.sku}`);
        },
      });
    }
    defs.push({ id: 'inv.view-ledger', label: 'View Stock Ledger', icon: <History className="w-3.5 h-3.5 text-slate-500" />, group: 'view', groupLabel: 'Detail', requiredPermission: 'inventory:read', execute: async () => openDetail(item.id, item.sku, item.name, 'ledger', setDetailItemId, setDetailItemLabel, setDetailTab) });
    defs.push({ id: 'inv.view-movements', label: 'View Movements', icon: <Boxes className="w-3.5 h-3.5 text-slate-500" />, group: 'view', groupLabel: 'Detail', requiredPermission: 'inventory:read', execute: async () => openDetail(item.id, item.sku, item.name, 'movements', setDetailItemId, setDetailItemLabel, setDetailTab) });
    defs.push({ id: 'inv.view-consumption', label: 'Material Consumption', icon: <BarChart3 className="w-3.5 h-3.5 text-slate-500" />, group: 'view', groupLabel: 'Detail', requiredPermission: 'inventory:read', execute: async () => openDetail(item.id, item.sku, item.name, 'consumption', setDetailItemId, setDetailItemLabel, setDetailTab) });
    defs.push({ id: 'inv.view-suppliers', label: 'Supplier History', icon: <ShoppingCart className="w-3.5 h-3.5 text-slate-500" />, group: 'view', groupLabel: 'Detail', requiredPermission: 'inventory:read', execute: async () => openDetail(item.id, item.sku, item.name, 'suppliers', setDetailItemId, setDetailItemLabel, setDetailTab) });
    defs.push({ id: 'inv.view-transactions', label: 'Journal Transactions', icon: <FileText className="w-3.5 h-3.5 text-slate-500" />, group: 'view', groupLabel: 'Detail', requiredPermission: 'inventory:read', execute: async () => openDetail(item.id, item.sku, item.name, 'transactions', setDetailItemId, setDetailItemLabel, setDetailTab) });
    if (canWriteInventory) {
      defs.push({ id: 'inv.edit-item', label: 'Edit Item Details / Rename', icon: <Pencil className="w-3.5 h-3.5 text-blue-600" />, group: 'admin', groupLabel: 'Master data', requiredPermission: 'inventory:write', execute: async () => setEditItem(item) });
      defs.push({ id: 'inv.duplicate-item', label: 'Duplicate Item (New SKU)', icon: <Copy className="w-3.5 h-3.5 text-emerald-600" />, group: 'admin', groupLabel: 'Master data', requiredPermission: 'inventory:write', execute: async () => handleDuplicate(item) });
    }
    if (item.type === 'raw_material' || item.type === 'stationery') {
      defs.push({ id: 'inv.edit-raw-conversion', label: item.type === 'stationery' ? 'Edit Bulk / Retail Units & Cost' : 'Edit Cost & Unit Conversion', icon: <Calculator className="w-3.5 h-3.5 text-indigo-600" />, group: 'admin', groupLabel: 'Master data', requiredPermission: 'inventory:write', execute: async () => openRawEditor(item) });
    }
    if (item.type === 'printed_product' || item.type === 'printing_service') {
      defs.push({ id: 'inv.edit-bom', label: 'Edit BOM & Selling Price', icon: <Layers className="w-3.5 h-3.5 text-indigo-600" />, group: 'admin', groupLabel: 'Master data', requiredPermission: 'inventory:write', execute: async () => openBomEditor(item) });
    }
    if (item.type === 'stationery' || item.type === 'printed_product') {
      defs.push({ id: 'inv.manage-variants', label: `Manage Variants (${item.variants?.length || 0})`, icon: <Tags className="w-3.5 h-3.5 text-purple-600" />, group: 'admin', groupLabel: 'Master data', requiredPermission: 'inventory:write', execute: async () => openVariantsEditor(item) });
    }
    if (isInvoiceable) {
      defs.push({ id: 'inv.create-invoice', label: 'Create Invoice', icon: <FileText className="w-3.5 h-3.5 text-emerald-600" />, group: 'process', groupLabel: 'Actions', requiredPermission: 'invoices:write', execute: async () => setIsNewInvoiceOpen(true) });
    }
    if (canDeactivateItem) {
      defs.push({ id: 'inv.deactivate-item', label: 'Deactivate Item', icon: <Trash2 className="w-3.5 h-3.5 text-rose-500" />, group: 'danger', groupLabel: 'Sensitive operations', destructive: true, risk: 'destructive', requiredPermission: 'inventory:deactivate', confirmation: { title: `Deactivate ${item.sku}`, message: 'Deactivate this item?', confirmLabel: 'Deactivate', destructive: true }, execute: async () => handleDeactivate(item) });
    }
    defs.push({ id: 'inv.copy-sku', label: 'Copy SKU', icon: <Copy className="w-3.5 h-3.5" />, group: 'admin', groupLabel: 'Other', requiredPermission: 'inventory:read', execute: async () => { await navigator.clipboard?.writeText(item.sku); triggerShortcutNotice(`Copied SKU ${item.sku}`); } });
    return defs;
  };

  const renderInventoryActions = (item: InventoryItem) => {
    const defs = buildInventoryActionDefinitions(item);
    const ctx = buildInventoryActionContext(item, null);
    const resolved = resolveActions(defs, ctx);
    if (resolved.length === 0) return null;
    return (
      <TransactionActionMenu<InventoryItem>
        label={`Actions for ${item.sku}`}
        actions={resolved}
        executionContext={ctx}
        idempotencyRecordKey={item.id}
        notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
        onExecuteAction={async (action) => {
          const def = action.definition;
          if (typeof def.execute === 'function') {
            await def.execute(ctx, { notify: (m, t) => triggerShortcutNotice(m, t) });
          }
        }}
      />
    );
  };

  const isWorkspaceOpen = workspaceItemId !== null;

  return (
    <PageShell>
      {isWorkspaceOpen ? (
        <ItemDetailsWorkspace
          workspace={workspaceData}
          loading={workspaceLoading}
          error={workspaceError}
          onBack={() => {
            setWorkspaceItemId(null);
            setWorkspaceData(null);
            setWorkspaceError(null);
          }}
          onRefresh={refreshActiveWorkspace}
          onSelectItem={(nextId) => {
            setSelectedItemId(nextId);
            void openItemWorkspace(nextId);
          }}
          onEdit={activeWorkspaceInventoryItem ? () => setEditItem(activeWorkspaceInventoryItem) : undefined}
          onDuplicate={activeWorkspaceInventoryItem ? () => void handleDuplicate(activeWorkspaceInventoryItem) : undefined}
          onEditRawConversion={
            activeWorkspaceInventoryItem &&
            (activeWorkspaceInventoryItem.type === 'raw_material' ||
              activeWorkspaceInventoryItem.type === 'stationery')
              ? () => openRawEditor(activeWorkspaceInventoryItem)
              : undefined
          }
          onAdjustStock={
            activeWorkspaceInventoryItem
              ? () => {
                  setItemToAdjust(activeWorkspaceInventoryItem);
                  setAdjustmentQty(0);
                  setAdjustmentQtyUnit('inventory');
                }
              : undefined
          }
          onTransferStock={
            activeWorkspaceInventoryItem
              ? () => {
                  setTransferItemId(activeWorkspaceInventoryItem.id);
                  setTransferOpen(true);
                }
              : undefined
          }
          onRecordDamage={
            activeWorkspaceInventoryItem ? () => setDamageItem(activeWorkspaceInventoryItem) : undefined
          }
          onManageBom={
            activeWorkspaceInventoryItem ? (target) => openBomEditor(activeWorkspaceInventoryItem, target ?? 'base') : undefined
          }
          onManageVariants={
            activeWorkspaceInventoryItem ? () => openVariantsEditor(activeWorkspaceInventoryItem) : undefined
          }
          onCreatePO={() => setCurrentView('purchase-orders')}
          onCreateQuote={() => setCurrentView('quotes')}
          onOpenProduction={() => setCurrentView('production-schedule')}
        />
      ) : (
        <>
      <PageHeader
        title="Printing Inventory, BOMs, Unit Conversions & Variants"
        subtitle="Raw materials convert purchase units to usage units and drive costs for printed products & printing services; selling prices are entered manually to track real profit."
        icon={<Package className="h-5 w-5" />}
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              icon={
                exportingExcel ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )
              }
              onClick={handleExportExcel}
              disabled={exportingExcel}
            >
              Export Excel
            </Button>
            {canWriteInventory && (
              <Button
                variant="secondary"
                size="sm"
                icon={<Upload className="h-4 w-4" />}
                onClick={() => setImportExcelOpen(true)}
              >
                Import Excel
              </Button>
            )}
            {canTransferStock && (
              <Button
                variant="secondary"
                size="sm"
                icon={<Truck className="h-4 w-4" />}
                onClick={() => setReceiveTransferOpen(true)}
              >
                Receive Transfers
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              icon={<Plus className="h-4 w-4" />}
              onClick={() => setIsNewItemOpen(true)}
            >
              New Catalog Item
            </Button>
          </>
        }
      />

      {/* KPI strip — PrimeERPsystem Rounding Analytics card design */}
      <div className="kpi-strip">
        {[
          {
            label: 'Stock Asset Valuation',
            value: formatCurrency(totalValuation, currency),
            sub: backendValuation
              ? `FIFO subledger${backendValuation.difference !== null && backendValuation.difference !== 0 ? ` · GL variance ${formatCurrency(backendValuation.difference, currency)}` : ' · GL reconciled'}`
              : 'Raw Materials & Stationery on hand (local estimate)',
            Icon: Package,
            borderColor: 'var(--color-brand-500)',
            iconBg: 'var(--color-brand-50)',
            iconColor: 'var(--color-brand-500)',
            onClick: undefined,
            active: false,
          },
          {
            label: 'Printed Products (BOM)',
            value: printedProductCount,
            sub: 'Zero shelf stock · Raw-cost driven',
            Icon: Layers,
            borderColor: 'var(--color-line-strong)',
            iconBg: 'var(--color-surface-inset)',
            iconColor: 'var(--color-fg-subtle)',
            onClick: undefined,
            active: false,
          },
          {
            label: 'Invoiceable Items',
            value: `${invoiceableCount} / ${inventoryItems.length}`,
            sub: 'Printed, Stationery & Print Services',
            Icon: CheckCircle2,
            borderColor: 'var(--color-success)',
            iconBg: 'color-mix(in srgb, var(--color-success) 10%, transparent)',
            iconColor: 'var(--color-success)',
            onClick: undefined,
            active: false,
          },
          {
            label: 'Low Stock Warnings',
            value: `${lowStockItems.length} SKUs`,
            sub: 'Below reorder threshold · Click to filter',
            Icon: AlertTriangle,
            borderColor: 'var(--color-danger)',
            iconBg: 'color-mix(in srgb, var(--color-danger) 8%, transparent)',
            iconColor: 'var(--color-danger)',
            onClick: () => setFilterType(prev => prev === 'low_stock' ? 'all' : 'low_stock'),
            active: filterType === 'low_stock',
          },
        ].map(card => (
          <div
            key={card.label}
            onClick={card.onClick}
            style={{
              background: 'var(--color-surface)',
              padding: '12px 16px',
              borderRadius: 12,
              boxShadow: card.active
                ? `0 1px 3px rgb(0 0 0 / 0.04), 0 0 0 2px ${card.borderColor}`
                : '0 1px 3px rgb(0 0 0 / 0.04)',
              border: '1.4px solid var(--color-line)',
              borderLeft: `4px solid ${card.borderColor}`,
              display: 'flex',
              alignItems: 'center',
              gap: 16,
              cursor: card.onClick ? 'pointer' : undefined,
            }}
          >
            <div style={{ padding: 10, borderRadius: 9, background: card.iconBg, color: card.iconColor, flexShrink: 0 }}>
              <card.Icon size={20} />
            </div>
            <div style={{ minWidth: 0 }}>
              <p style={{ fontSize: 10, fontWeight: 700, color: 'var(--color-fg-subtle)', textTransform: 'uppercase', letterSpacing: -0.01, margin: '0 0 4px' }}>
                {card.label}
              </p>
              <p style={{ fontSize: 18, fontWeight: 600, color: 'var(--color-fg)', margin: 0 }}>{card.value}</p>
              <p style={{ fontSize: 10, color: 'var(--color-fg-subtle)', margin: '2px 0 0' }}>{card.sub}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Items Table — category filters + search in the shared register-toolbar header */}
      <div className="surface overflow-hidden">
        <div className="register-toolbar justify-between gap-3">
          <Tabs
            ariaLabel="Filter items by category"
            value={filterType}
            onChange={setFilterType}
            tabs={[
              { id: 'all', label: 'All', badge: inventoryItems.length },
              { id: 'low_stock', label: '⚠️ Low Stock', badge: lowStockItems.length },
              { id: 'raw_material', label: 'Raw Materials', badge: inventoryItems.filter(i => i.type === 'raw_material').length },
              { id: 'printed_product', label: 'Printed Products', badge: inventoryItems.filter(i => i.type === 'printed_product').length },
              { id: 'stationery', label: 'Stationary Items', badge: inventoryItems.filter(i => i.type === 'stationery').length },
              { id: 'printing_service', label: 'Printing Services', badge: inventoryItems.filter(i => i.type === 'printing_service').length },
            ]}
          />
          <div className="relative w-full min-[600px]:w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" strokeWidth={1.75} aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search SKU, variant, item, or BOM..."
              aria-label="Search inventory items"
              className="app-input pl-9"
            />
          </div>
        </div>
        <InventoryTable<InventoryItem>
          rows={filteredItems}
          colSpan={9}
          emptyMessage="No inventory items match the current filter."
          selectedId={selectedItemId}
          highlightedId={highlightedItemId}
          notify={(m, t) => triggerShortcutNotice(m, t)}
          exportName="inventory-selection.csv"
          exportHeader={['SKU', 'Item', 'Category', 'Selling', 'On Hand', 'Reorder']}
          exportRows={(rows) =>
            rows.map((i) => [i.sku, i.name, ITEM_TYPE_LABELS[i.type], i.salesPrice, i.onHand, i.reorderPoint])
          }
          onRowClick={(item) => {
            setHighlightedItemId(null);
            setSelectedItemId(Number(item.id));
            void openItemWorkspace(Number(item.id));
          }}
          onRowContextMenu={(item, pt) => {
            setSelectedItemId(Number(item.id));
            setContextMenu({ x: pt.x, y: pt.y, item });
          }}
          renderMobileCard={(item, { isSelected, isHighlighted, toggleSelect }) => {
            const isStocked = STOCKED_ITEM_TYPES.includes(item.type);
            const isInvoiceable = INVOICEABLE_ITEM_TYPES.includes(item.type);
            const variantOnHandTotal = item.variants?.reduce((sum, v) => sum + (Number(v.onHand) || 0), 0) ?? 0;
            const effectiveOnHand =
              item.type === 'stationery' && item.variants?.length ? variantOnHandTotal : (Number(item.onHand) || 0);
            const isLow = isStocked && effectiveOnHand <= item.reorderPoint;
            const liveUnitCost = getItemUnitCost(item);
            const variantEconomics = (item.variants || []).map(v => {
              const vCost = getItemUnitCost(item, v.id);
              const vPrice = Number(v.salesPrice) > 0 ? Number(v.salesPrice) : (Number(item.salesPrice) || 0);
              const vProfit = vPrice - vCost;
              const vMargin = vPrice > 0 ? (vProfit / vPrice) * 100 : 0;
              return { vCost, vPrice, vProfit, vMargin };
            });
            const hasVariantEcon = variantEconomics.length > 0 && (item.type === 'printed_product' || item.variants!.some(v => Number(v.salesPrice) > 0 || (v.bomComponentCount ?? v.bomLines?.length ?? 0) > 0));
            const effectivePrices = hasVariantEcon ? variantEconomics.map(e => e.vPrice) : [Number(item.salesPrice) || 0];
            const effectiveCosts = hasVariantEcon ? variantEconomics.map(e => e.vCost) : [liveUnitCost];
            const effectiveProfits = hasVariantEcon ? variantEconomics.map(e => e.vProfit) : [isInvoiceable ? (Number(item.salesPrice) || 0) - liveUnitCost : 0];
            const effectiveMargins = hasVariantEcon ? variantEconomics.map(e => e.vMargin) : [isInvoiceable && Number(item.salesPrice) > 0 ? (((Number(item.salesPrice) || 0) - liveUnitCost) / Number(item.salesPrice)) * 100 : 0];
            const minVariantPrice = Math.min(...effectivePrices);
            const maxVariantPrice = Math.max(...effectivePrices);
            const hasVariantPriceRange = hasVariantEcon && Math.abs(maxVariantPrice - minVariantPrice) >= 0.0001;
            const minVariantCost = Math.min(...effectiveCosts);
            const maxVariantCost = Math.max(...effectiveCosts);
            const hasVariantCostRange = hasVariantEcon && Math.abs(maxVariantCost - minVariantCost) >= 0.0001;
            const minVariantProfit = Math.min(...effectiveProfits);
            const maxVariantProfit = Math.max(...effectiveProfits);
            const hasVariantProfitRange = hasVariantEcon && Math.abs(maxVariantProfit - minVariantProfit) >= 0.0001;
            const minVariantMargin = Math.min(...effectiveMargins);
            const maxVariantMargin = Math.max(...effectiveMargins);
            const unitProfit = effectiveProfits[0] ?? 0;
            const unitMarginPct = effectiveMargins[0] ?? 0;
            const conv = item.conversionFactor && item.conversionFactor > 0 ? item.conversionFactor : 1;
            const isStationeryMultiUnit =
              item.type === 'stationery' &&
              (conv > 1 ||
                (Boolean(item.purchaseUnit) && Boolean(item.usageUnit) && item.purchaseUnit !== item.usageUnit));
            const usageCost = item.type === 'raw_material' ? getRawUsageUnitCost(item.id) : liveUnitCost;
            const onHandLabel =
              item.type === 'raw_material' || isStationeryMultiUnit
                ? `${Number(effectiveOnHand || 0).toLocaleString()} ${item.usageUnit || (item.type === 'stationery' ? 'Pieces' : 'Units')}`
                : item.type === 'stationery'
                  ? Number(effectiveOnHand || 0).toLocaleString()
                  : 'No Stock';

            return (
              <CompactTransactionCard
                recordId={`inv-item-${item.id}`}
                selected={isSelected || selectedItemId === item.id}
                highlighted={isHighlighted}
                selectLabel={`Select ${item.id}`}
                onToggleSelect={() => toggleSelect()}
                onClick={() => {
                  setHighlightedItemId(null);
                  setSelectedItemId(Number(item.id));
                  void openItemWorkspace(Number(item.id));
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setSelectedItemId(Number(item.id));
                  setContextMenu({ x: e.clientX, y: e.clientY, item });
                }}
                primaryId={item.sku}
                subtitle={
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    {showInventoryPictures && (Boolean(item.imageUrl) || showPicturePlaceholder) && (
                      <ItemThumbnail
                        src={item.imageUrl}
                        alt={item.name}
                        showPlaceholder={showPicturePlaceholder}
                        size="xs"
                      />
                    )}
                    <span className="truncate">
                      {item.name} · {ITEM_TYPE_LABELS[item.type]}
                    </span>
                  </span>
                }
                badge={
                  isLow ? (
                    <CompactStatusPill tone="danger">Low Stock</CompactStatusPill>
                  ) : item.variants && item.variants.length > 0 ? (
                    <CompactStatusPill tone="neutral">{item.variants.length} variants</CompactStatusPill>
                  ) : null
                }
                amount={
                  isInvoiceable
                    ? hasVariantPriceRange
                      ? `From ${formatCurrency(minVariantPrice, currency)}`
                      : formatCurrency(minVariantPrice, currency)
                    : formatCurrency(usageCost, currency)
                }
                amountTone="neutral"
                meta={
                  <CompactTxnMeta
                    items={[
                      `On hand ${onHandLabel}`,
                      item.reorderPoint != null && item.reorderPoint !== undefined ? `Reorder ${item.reorderPoint}` : null,
                      item.usageUnit ? `Unit ${item.usageUnit}` : null,
                      `Cost price ${
                        item.type === 'raw_material' || isStationeryMultiUnit
                          ? `${formatCurrency(usageCost, currency)}`
                          : hasVariantCostRange
                            ? `${formatCurrency(minVariantCost, currency)} – ${formatCurrency(maxVariantCost, currency)}`
                            : `${formatCurrency(minVariantCost, currency)}`
                      }`,
                      isInvoiceable
                        ? `Unit profit ${
                            hasVariantProfitRange
                              ? `${formatCurrency(minVariantProfit, currency)} – ${formatCurrency(maxVariantProfit, currency)}`
                              : `${formatCurrency(unitProfit, currency)} (${unitMarginPct.toFixed(1)}%)`
                          }`
                        : null,
                      item.type === 'raw_material' || isStationeryMultiUnit
                        ? `Unit conversion: 1 ${item.purchaseUnit || (item.type === 'stationery' ? 'Box' : 'Unit')} = ${conv.toLocaleString()} ${item.usageUnit || (item.type === 'stationery' ? 'Piece' : 'Unit')}s`
                        : null,
                    ]}
                  />
                }
                actions={renderInventoryActions(item)}
              />
            );
          }}
          renderHeader={() => (
            <>
              <th>SKU</th>
              <th>ITEM / CONVERSION / VARIANTS</th>
              <th className="hidden min-[900px]:table-cell">CATEGORY</th>
              <th className="text-right">COST PRICE</th>
              <th className="text-right">SELLING PRICE</th>
              <th className="text-right hidden min-[900px]:table-cell">UNIT PROFIT</th>
              <th className="text-right">ON HAND</th>
              <th className="text-center hidden min-[900px]:table-cell">STOCK / BILLING</th>
              <th className="text-right">ACTIONS</th>
            </>
          )}
          renderCells={(item) => {
            const isStocked = STOCKED_ITEM_TYPES.includes(item.type);
            const isInvoiceable = INVOICEABLE_ITEM_TYPES.includes(item.type);
            const variantOnHandTotal = item.variants?.reduce((sum, v) => sum + (Number(v.onHand) || 0), 0) ?? 0;
            const effectiveOnHand =
              item.type === 'stationery' && item.variants?.length ? variantOnHandTotal : (Number(item.onHand) || 0);
            const isLow = isStocked && effectiveOnHand <= item.reorderPoint;
            const liveUnitCost = getItemUnitCost(item);
            const variantEconomics = (item.variants || []).map(v => {
              const vCost = getItemUnitCost(item, v.id);
              const vPrice = Number(v.salesPrice) > 0 ? Number(v.salesPrice) : (Number(item.salesPrice) || 0);
              const vProfit = vPrice - vCost;
              const vMargin = vPrice > 0 ? (vProfit / vPrice) * 100 : 0;
              return { vCost, vPrice, vProfit, vMargin };
            });
            const hasVariantEcon =
              variantEconomics.length > 0 &&
              (item.type === 'printed_product' ||
                item.variants!.some(
                  v => Number(v.salesPrice) > 0 || (v.bomComponentCount ?? v.bomLines?.length ?? 0) > 0
                ));
            const effectivePrices = hasVariantEcon ? variantEconomics.map(e => e.vPrice) : [Number(item.salesPrice) || 0];
            const effectiveCosts = hasVariantEcon ? variantEconomics.map(e => e.vCost) : [liveUnitCost];
            const effectiveProfits = hasVariantEcon
              ? variantEconomics.map(e => e.vProfit)
              : [isInvoiceable ? (Number(item.salesPrice) || 0) - liveUnitCost : 0];
            const effectiveMargins = hasVariantEcon
              ? variantEconomics.map(e => e.vMargin)
              : [
                  isInvoiceable && Number(item.salesPrice) > 0
                    ? (((Number(item.salesPrice) || 0) - liveUnitCost) / Number(item.salesPrice)) * 100
                    : 0,
                ];
            const minVariantPrice = Math.min(...effectivePrices);
            const maxVariantPrice = Math.max(...effectivePrices);
            const hasVariantPriceRange = hasVariantEcon && Math.abs(maxVariantPrice - minVariantPrice) >= 0.0001;
            const minVariantCost = Math.min(...effectiveCosts);
            const maxVariantCost = Math.max(...effectiveCosts);
            const hasVariantCostRange = hasVariantEcon && Math.abs(maxVariantCost - minVariantCost) >= 0.0001;
            const minVariantProfit = Math.min(...effectiveProfits);
            const maxVariantProfit = Math.max(...effectiveProfits);
            const hasVariantProfitRange = hasVariantEcon && Math.abs(maxVariantProfit - minVariantProfit) >= 0.0001;
            const minVariantMargin = Math.min(...effectiveMargins);
            const maxVariantMargin = Math.max(...effectiveMargins);
            const hasVariantMarginRange = hasVariantEcon && Math.abs(maxVariantMargin - minVariantMargin) >= 0.005;
            const unitProfit = effectiveProfits[0] ?? 0;
            const unitMarginPct = effectiveMargins[0] ?? 0;
            const conv = item.conversionFactor && item.conversionFactor > 0 ? item.conversionFactor : 1;
            const isStationeryMultiUnit =
              item.type === 'stationery' &&
              (conv > 1 ||
                (Boolean(item.purchaseUnit) && Boolean(item.usageUnit) && item.purchaseUnit !== item.usageUnit));
            const usageCost = item.type === 'raw_material' ? getRawUsageUnitCost(item.id) : liveUnitCost;
            const purchaseCost =
              item.type === 'raw_material' || isStationeryMultiUnit
                ? item.purchaseUnitCost ?? usageCost * conv
                : liveUnitCost;
            const onHandPurchaseEquiv =
              item.type === 'raw_material'
                ? item.onHandPurchaseEquivalent ?? Number(item.onHand || 0) / conv
                : isStationeryMultiUnit
                ? Number(effectiveOnHand || 0) / conv
                : Number(item.onHand || 0);
            const variantBomCount = (item.variants || []).filter(
              v => (v.bomComponentCount ?? v.bomLines?.length ?? 0) > 0
            ).length;
            return (
              <>
                <td className="font-bold text-slate-900 dark:text-white whitespace-nowrap">
                  <RecordNumberLink
                    number={item.sku}
                    title={`Open workspace for ${item.sku}`}
                    onClick={() => {
                      setSelectedItemId(Number(item.id));
                      void openItemWorkspace(Number(item.id));
                    }}
                  />
                </td>
                <td className="font-sans">
                  <div className="flex items-start gap-2.5">
                    {showInventoryPictures && (Boolean(item.imageUrl) || showPicturePlaceholder) && (
                      <ItemThumbnail
                        src={item.imageUrl}
                        alt={item.name}
                        showPlaceholder={showPicturePlaceholder}
                        size="sm"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-slate-900 dark:text-white">{item.name}</span>
                        {item.variants && item.variants.length > 0 && (
                          <span
                            className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300"
                            title={`${item.variants.length} variant${item.variants.length === 1 ? '' : 's'}`}
                          >
                            {item.variants.length} variants
                          </span>
                        )}
                      </div>
                      {item.type !== 'raw_material' && item.description ? (
                        <div className="text-2xs text-slate-500">{item.description}</div>
                      ) : null}
                    </div>
                  </div>
                  {(item.type === 'raw_material' || isStationeryMultiUnit) && (
                    <div className="mt-1 text-2xs font-mono text-blue-700 dark:text-blue-400 font-semibold">
                      1 {item.purchaseUnit || (item.type === 'stationery' ? 'Box' : 'Unit')} = {conv.toLocaleString()} {item.usageUnit || (item.type === 'stationery' ? 'Piece' : 'Unit')}s
                    </div>
                  )}
                  {(item.type === 'printed_product' || item.type === 'printing_service') && item.bomLines && item.bomLines.length > 0 && (
                    <div className="mt-1 text-2xs text-indigo-600 dark:text-indigo-400 font-medium">
                      BOM:{' '}
                      {item.bomLines.map(b => { const rm = inventoryItems.find(r => r.id === b.rawMaterialId); return `${b.quantityPerUnit} ${rm?.usageUnit || 'Unit'} ${rm?.sku || b.rawMaterialId}`; }).join(' + ')}
                    </div>
                  )}
                  {item.type === 'printed_product' && variantBomCount > 0 && (!item.bomLines || item.bomLines.length === 0) && (
                    <div className="mt-1 text-2xs text-indigo-600 dark:text-indigo-400 font-medium">
                      Variant BOMs configured across {variantBomCount} edition{variantBomCount === 1 ? '' : 's'}
                    </div>
                  )}
                  {!item.variants?.length && item.type !== 'raw_material' && !isStationeryMultiUnit && (item.type === 'stationery' || item.type === 'printed_product' || item.type === 'printing_service') && (
                    <div className="mt-1 text-2xs text-slate-400">Standard</div>
                  )}
                </td>
                <td className="font-sans text-slate-700 dark:text-slate-300 text-2xs font-medium whitespace-nowrap hidden min-[900px]:table-cell">{ITEM_TYPE_LABELS[item.type]}</td>
                <td className="text-right tabular-nums text-slate-600 dark:text-slate-400">
                  {item.type === 'raw_material' || isStationeryMultiUnit ? (
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-white">
                        {formatCurrency(usageCost, currency)} / {item.usageUnit || (item.type === 'stationery' ? 'Piece' : 'Unit')}
                      </div>
                      <div className="text-2xs text-slate-400">
                        {formatCurrency(purchaseCost, currency)} / {item.purchaseUnit || (item.type === 'stationery' ? 'Box' : 'Unit')}
                      </div>
                    </div>
                  ) : hasVariantCostRange ? (
                    <div>
                      <div className="font-medium text-slate-800 dark:text-slate-200">
                        {formatCurrency(minVariantCost, currency)} – {formatCurrency(maxVariantCost, currency)}
                      </div>
                      <div className="text-2xs text-slate-400">Across editions</div>
                    </div>
                  ) : (
                    <div>{formatCurrency(hasVariantEcon ? minVariantCost : liveUnitCost, currency)}</div>
                  )}
                </td>
                <td className="text-right font-bold tabular-nums text-slate-900 dark:text-white">
                  {isInvoiceable ? (
                    hasVariantPriceRange ? (
                      <span className="inline-flex items-center justify-end gap-1">
                        <span>From {formatCurrency(minVariantPrice, currency)}</span>
                        <ChevronDown className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                      </span>
                    ) : (
                      formatCurrency(hasVariantEcon ? minVariantPrice : item.salesPrice, currency)
                    )
                  ) : '—'}
                </td>
                <td className="text-right tabular-nums hidden min-[900px]:table-cell">
                  {isInvoiceable ? (
                    hasVariantProfitRange ? (
                      <div>
                        <div className={`font-bold ${maxVariantProfit < 0 ? 'text-rose-600 dark:text-rose-400' : minVariantProfit < 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                          {formatCurrency(minVariantProfit, currency)} – {formatCurrency(maxVariantProfit, currency)}
                        </div>
                        <div className="text-2xs text-slate-500">
                          {hasVariantMarginRange
                            ? `${minVariantMargin.toFixed(2)}% – ${maxVariantMargin.toFixed(2)}%`
                            : `${minVariantMargin.toFixed(2)}%`}
                        </div>
                      </div>
                    ) : (
                      <div>
                        <div className={`font-bold ${unitProfit >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>{formatCurrency(unitProfit, currency)}</div>
                        <div className="text-2xs text-slate-500">{unitMarginPct.toFixed(2)}%</div>
                      </div>
                    )
                  ) : (<span className="text-slate-400">—</span>)}
                </td>
                <td className="text-right font-bold text-slate-900 dark:text-white tabular-nums">
                  {item.type === 'raw_material' || isStationeryMultiUnit ? (
                    <div>
                      <div>{Number(effectiveOnHand || 0).toLocaleString()} {item.usageUnit || (item.type === 'stationery' ? 'Pieces' : 'Units')}</div>
                      <div className="text-2xs font-normal text-slate-500">
                        {Number(onHandPurchaseEquiv.toFixed(4)).toLocaleString()} {item.purchaseUnit || (item.type === 'stationery' ? 'Boxes' : 'Units')}
                      </div>
                    </div>
                  ) : item.type === 'stationery' ? Number(effectiveOnHand || 0).toLocaleString() : 'No Stock'}
                </td>
                <td className="text-center font-sans text-2xs hidden min-[900px]:table-cell">
                  {item.type === 'raw_material' ? (
                    <div className="space-y-0.5">
                      <div className={isLow ? 'font-bold text-rose-600 dark:text-rose-400' : 'font-semibold text-emerald-700 dark:text-emerald-400'}>{isLow ? `Reorder (${item.reorderPoint} min)` : 'Stock OK'}</div>
                      <div className="text-2xs text-slate-400">Internal Only</div>
                    </div>
                  ) : item.type === 'stationery' ? (
                    <div className="space-y-0.5">
                      <div className={isLow ? 'font-bold text-rose-600 dark:text-rose-400' : 'font-semibold text-emerald-700 dark:text-emerald-400'}>{isLow ? `Reorder (${item.reorderPoint} min)` : 'In Stock'}</div>
                      <div className="text-2xs text-slate-400">{item.variants?.length ? `${item.variants.length} variants` : isStationeryMultiUnit ? `Retail ${item.usageUnit || 'Piece'}` : 'Invoiceable'}</div>
                    </div>
                  ) : item.type === 'printed_product' ? (
                    <div className="space-y-0.5">
                      <div className="font-semibold text-indigo-600 dark:text-indigo-400">
                        {variantBomCount > 0 ? `${variantBomCount} Variant BOM${variantBomCount === 1 ? '' : 's'}` : `BOM (${(item.bomComponentCount ?? item.bomLines?.length) || 0} inputs)`}
                      </div>
                      <div className="text-2xs text-slate-400">{item.variants?.length ? `${item.variants.length} variants` : 'Invoiceable'}</div>
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      <div className="font-medium text-blue-700 dark:text-blue-400">{(item.bomComponentCount ?? item.bomLines?.length) ? `BOM (${item.bomComponentCount ?? item.bomLines?.length} raw)` : 'Service'}</div>
                      <div className="text-2xs text-slate-400">Invoiceable</div>
                    </div>
                  )}
                </td>
                <td className="text-right font-sans">{renderInventoryActions(item)}</td>
              </>
            );
          }}
        />
      </div>
        </>
      )}

      {/* Adjust Inventory Stock Modal (Raw Materials & Stationary Items only) */}
      {itemToAdjust && (
        <ModalShell open onClose={() => setItemToAdjust(null)} titleId="stock-adjust-title" size="md">
          <ModalHeader
            titleId="stock-adjust-title"
            title="Adjust Stock Quantity"
            subtitle="Post a counted correction to the stock ledger"
            icon={<Boxes className="h-5 w-5" />}
            tone="brand"
            onClose={() => setItemToAdjust(null)}
          />

            <form onSubmit={handleApplyAdjustment} className="min-h-0 flex-1 overflow-y-auto space-y-4 p-5 text-body">
              <div className="modal-paper space-y-1 p-3">
                <div className="font-semibold text-slate-900 dark:text-white">
                  {itemToAdjust.name}
                </div>
                <div className="font-mono text-2xs text-slate-600 dark:text-slate-500">
                  SKU {itemToAdjust.sku} · {ITEM_TYPE_LABELS[itemToAdjust.type]}
                </div>
                <div className="pt-1 text-2xs font-semibold text-slate-600 dark:text-slate-500">
                  Current on hand{' '}
                  <span className="font-mono font-semibold text-slate-900 dark:text-white">
                    {itemToAdjust.onHand.toLocaleString()} {itemToAdjust.usageUnit || 'units'}
                    {itemToAdjust.type === 'raw_material' && (itemToAdjust.conversionFactor || 1) > 1
                      ? ` (${Number((itemToAdjust.onHand / (itemToAdjust.conversionFactor || 1)).toFixed(4)).toLocaleString()} ${itemToAdjust.purchaseUnit || 'units'})`
                      : ''}
                  </span>
                </div>
              </div>

              {(() => {
                const supportsPurchaseUnit =
                  itemToAdjust.type === 'raw_material' ||
                  (itemToAdjust.type === 'stationery' &&
                    ((itemToAdjust.conversionFactor || 1) > 1 ||
                      (Boolean(itemToAdjust.purchaseUnit) &&
                        Boolean(itemToAdjust.usageUnit) &&
                        itemToAdjust.purchaseUnit !== itemToAdjust.usageUnit)));
                const conv = supportsPurchaseUnit ? (itemToAdjust.conversionFactor || 1) : 1;
                const deltaUsage = supportsPurchaseUnit && adjustmentQtyUnit === 'purchase'
                  ? adjustmentQty * conv
                  : adjustmentQty;
                const nextUsage = Math.max(0, Math.round((itemToAdjust.onHand + deltaUsage) * 10000) / 10000);
                return (
                  <>
                    {supportsPurchaseUnit && (
                      <div className="space-y-1">
                        <label htmlFor="stock-adjust-unit" className="app-label">Adjustment unit</label>
                        <select
                          id="stock-adjust-unit"
                          value={adjustmentQtyUnit}
                          onChange={e => setAdjustmentQtyUnit(e.target.value as 'inventory' | 'purchase')}
                          className="app-input"
                        >
                          <option value="inventory">
                            {itemToAdjust.type === 'stationery' ? 'Retail / shelf unit' : 'Inventory / usage unit'} ({itemToAdjust.usageUnit || 'Unit'})
                          </option>
                          <option value="purchase">
                            Purchase unit ({itemToAdjust.purchaseUnit || 'Box'} = {conv} {itemToAdjust.usageUnit || 'Unit'}s)
                          </option>
                        </select>
                      </div>
                    )}

                    <div className="space-y-1">
                      <label htmlFor="stock-adjust-qty" className="app-label">
                        Adjustment quantity ({supportsPurchaseUnit
                          ? (adjustmentQtyUnit === 'purchase' ? (itemToAdjust.purchaseUnit || 'purchase units') : (itemToAdjust.usageUnit || 'retail units'))
                          : (itemToAdjust.usageUnit || 'units')}) <span className="text-rose-600">*</span>
                      </label>
                      <input
                        id="stock-adjust-qty"
                        type="number"
                        step="0.01"
                        value={adjustmentQty}
                        onChange={e => setAdjustmentQty(parseFloat(e.target.value) || 0)}
                        placeholder="Use a negative value to subtract"
                        className="app-input text-right font-mono font-semibold tabular-nums"
                        required
                      />
                      <div className="text-2xs text-slate-600 dark:text-slate-500">
                        New quantity will be{' '}
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          {nextUsage.toLocaleString()} {itemToAdjust.usageUnit || 'units'}
                        </span>
                        {supportsPurchaseUnit && conv > 1 && (
                          <span className="ml-1 font-mono">
                            ({Number((nextUsage / conv).toFixed(4)).toLocaleString()} {itemToAdjust.purchaseUnit || 'units'})
                          </span>
                        )}
                      </div>
                    </div>
                  </>
                );
              })()}

              <div className="space-y-1">
                <label htmlFor="stock-adjust-reason" className="app-label">Adjustment reason</label>
                <select
                  id="stock-adjust-reason"
                  value={adjustmentReason}
                  onChange={e => setAdjustmentReason(e.target.value)}
                  className="app-input"
                >
                  <option value="Physical count audit adjustment">Physical count audit adjustment</option>
                  <option value="Supplier purchase delivery">Supplier purchase delivery</option>
                  <option value="Damaged / spoiled paper or toner write-off">Damaged or spoiled paper / toner write-off</option>
                  <option value="Press room internal production usage">Press room internal production usage</option>
                </select>
              </div>

              {adjustError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-caption text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{adjustError}</span>
                </div>
              )}

              <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-white/10">
                <span className="modal-status">Stock ledger and GL post together</span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setItemToAdjust(null)}
                    className="btn btn-secondary modal-btn-secondary"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={adjusting || !canWriteInventory}
                    className="btn modal-btn-primary"
                    title={
                      canWriteInventory
                        ? 'Post the adjustment to the server stock ledger and general ledger'
                        : 'Requires inventory:write permission'
                    }
                  >
                    {adjusting ? (
                      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                    ) : null}
                    Apply Adjustment
                  </button>
                </div>
              </div>
            </form>
        </ModalShell>
      )}

      {/* Raw Material Cost & Unit Conversion Editor Modal */}
      {rawEditItem && (
        <ModalShell open onClose={() => setRawEditItem(null)} titleId="raw-edit-title" size="md">
          <ModalHeader
            titleId="raw-edit-title"
            title={rawEditItem.type === 'stationery' ? 'Stationery Bulk & Retail Units' : 'Raw Material Units'}
            subtitle={`Update unit conversion and cost for ${rawEditItem.sku}`}
            icon={<Calculator className="h-5 w-5" />}
            tone="brand"
            onClose={() => setRawEditItem(null)}
          />
            <form onSubmit={handleSaveRawEdit} className="min-h-0 flex-1 overflow-y-auto space-y-4 p-5 text-body">
              <div className="font-semibold text-slate-900 dark:text-white">
                {rawEditItem.name}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="app-label">Purchase unit</label>
                  <input
                    type="text"
                    value={draftPurchaseUnit}
                    onChange={e => setDraftPurchaseUnit(e.target.value)}
                    className="app-input"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="app-label">
                    {rawEditItem.type === 'stationery' ? 'Retail / shelf unit' : 'Usage unit'}
                  </label>
                  <input
                    type="text"
                    value={draftUsageUnit}
                    onChange={e => setDraftUsageUnit(e.target.value)}
                    className="app-input"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="app-label">
                    Purchase cost ({currencySymbol} / {draftPurchaseUnit})
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={draftRawCost}
                    onChange={e => setDraftRawCost(parseFloat(e.target.value) || 0)}
                    className="app-input text-right font-mono font-semibold tabular-nums"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="app-label">
                    {draftUsageUnit}s per {draftPurchaseUnit}
                  </label>
                  <input
                    type="number"
                    step="0.0001"
                    min="0.0001"
                    value={draftConversionFactor}
                    onChange={e => setDraftConversionFactor(parseFloat(e.target.value) || 0)}
                    className="app-input text-right font-mono font-semibold tabular-nums"
                    required
                  />
                </div>
              </div>

              <div className="modal-paper space-y-1 p-3 font-mono text-2xs">
                <div>
                  1 {draftPurchaseUnit} = {draftConversionFactor.toLocaleString()} {draftUsageUnit}s
                </div>
                <div className="font-semibold">
                  {rawEditItem.type === 'stationery' ? 'Retail cost' : 'Usage cost'} {currencySymbol}
                  {(draftRawCost / Math.max(0.0001, draftConversionFactor)).toFixed(4)} per {draftUsageUnit}
                </div>
                <div className="mt-1 font-sans text-2xs text-slate-600 dark:text-slate-500">
                  {rawEditItem.type === 'stationery'
                    ? 'Bulk supplier deliveries convert into individual retail units at this derived unit cost.'
                    : 'Saving recalculates every printed product and printing service that uses this material.'}
                </div>
              </div>

              <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-white/10">
                <span className="modal-status">Costs stay tied to this material</span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setRawEditItem(null)}
                    className="btn btn-secondary modal-btn-secondary"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn modal-btn-primary"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>Save &amp; Sync Costs</span>
                  </button>
                </div>
              </div>
            </form>
        </ModalShell>
      )}

      {/* Bill of Materials & Selling Price Editor Modal (Printed Products & Printing Services) */}
      {bomEditItem && (
        <ModalShell open onClose={() => setBomEditItem(null)} titleId="bom-edit-title" size="xl">
          <ModalHeader
            titleId="bom-edit-title"
            title="BOM & Selling Price"
            subtitle={`Set the material build-up and price for ${bomEditItem.sku}`}
            icon={<Layers className="h-5 w-5" />}
            tone="brand"
            onClose={() => setBomEditItem(null)}
          />
            <form onSubmit={handleSaveBom} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-body">
              <div className="modal-paper p-3">
                <div className="font-semibold text-slate-900 dark:text-white">
                  {bomEditItem.name}
                </div>
                <div className="mt-0.5 text-2xs text-slate-600 dark:text-slate-500">
                  Cost is calculated automatically from raw material usage units. Enter the manual selling price below.
                </div>
              </div>

              {bomEditItem.type === 'printed_product' && (bomEditItem.variants?.length ?? 0) > 0 && (
                <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-white/[0.03]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-2xs font-bold uppercase tracking-wider text-slate-500">
                      BOM Target
                    </span>
                    {draftBomTarget !== 'base' && (draftBomMap.base?.length ?? 0) > 0 && (
                      <button
                        type="button"
                        onClick={() => setDraftBomLines((draftBomMap.base || []).map(l => ({ ...l })))}
                        className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300"
                      >
                        Copy Base BOM
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => switchBomTarget('base')}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                        draftBomTarget === 'base'
                          ? 'bg-indigo-600 text-white'
                          : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300'
                      }`}
                    >
                      Base Default ({(draftBomTarget === 'base' ? draftBomLines.length : (draftBomMap.base?.length ?? 0))})
                    </button>
                    {(bomEditItem.variants || []).map(v => {
                      const vid = Number(v.id);
                      if (!Number.isInteger(vid) || vid <= 0) return null;
                      const count =
                        draftBomTarget === vid
                          ? draftBomLines.length
                          : (draftBomMap[String(vid)]?.length ?? v.bomComponentCount ?? v.bomLines?.length ?? 0);
                      return (
                        <button
                          key={vid}
                          type="button"
                          onClick={() => switchBomTarget(vid)}
                          className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                            draftBomTarget === vid
                              ? 'bg-indigo-600 text-white'
                              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300'
                          }`}
                        >
                          {v.name} ({count})
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-700 dark:text-slate-300">
                    {draftBomTarget === 'base'
                      ? 'Base Raw Material Inputs (in Usage Units)'
                      : `${bomEditItem.variants?.find(v => Number(v.id) === draftBomTarget)?.name || 'Variant'} Raw Material Inputs`}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      rawMaterials[0] &&
                      setDraftBomLines(prev => [
                        ...prev,
                        { rawMaterialId: rawMaterials[0].id, quantityPerUnit: 1 },
                      ])
                    }
                    className="flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white font-semibold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Material</span>
                  </button>
                </div>

                {draftBomLines.map((row, idx) => {
                  const rm = rawMaterials.find(r => r.id === row.rawMaterialId);
                  const usageCost = rm ? getRawUsageUnitCost(rm.id) : 0;
                  return (
                    <div key={idx} className="grid grid-cols-1 min-[600px]:grid-cols-12 gap-2 items-center rounded-lg border border-slate-200/70 p-2 min-[600px]:border-0 min-[600px]:p-0 dark:border-white/[0.06]">
                      <div className="min-[600px]:col-span-6">
                        <select
                          value={row.rawMaterialId}
                          onChange={e =>
                            setDraftBomLines(prev =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, rawMaterialId: e.target.value } : r
                              )
                            )
                          }
                          className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100 outline-none"
                        >
                          {rawMaterials.map(mat => (
                            <option key={mat.id} value={mat.id}>
                              {mat.sku} · {mat.name} ({currencySymbol}{getRawUsageUnitCost(mat.id).toFixed(4)}/{mat.usageUnit || 'Unit'})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex items-center justify-between gap-2 min-[600px]:col-span-6 min-[600px]:grid min-[600px]:grid-cols-6 min-[600px]:gap-2">
                        <div className="min-[600px]:col-span-3 flex flex-1 items-center gap-1">
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            value={row.quantityPerUnit}
                            onChange={e =>
                              setDraftBomLines(prev =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? { ...r, quantityPerUnit: parseFloat(e.target.value) || 0 }
                                    : r
                                )
                              )
                            }
                            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded px-2 py-1.5 text-xs text-right font-mono text-slate-900 dark:text-slate-100 outline-none"
                          />
                          <span className="text-2xs text-slate-500 shrink-0">{rm?.usageUnit || 'Unit'}s</span>
                        </div>
                        <div className="min-[600px]:col-span-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          <div>{formatCurrency(usageCost * row.quantityPerUnit, currency)}</div>
                          <div className="text-[10px] text-slate-400">
                            @ {formatCurrency(usageCost, currency)}/{rm?.usageUnit || 'Unit'}
                          </div>
                        </div>
                        <div className="min-[600px]:col-span-1 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setDraftBomLines(prev => prev.filter((_, i) => i !== idx))
                            }
                            className="p-1 text-slate-400 hover:text-rose-500"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {(() => {
                const bomCost = computeBomUnitCost(draftBomLines);
                const selectedVariant =
                  draftBomTarget !== 'base'
                    ? bomEditItem.variants?.find(v => Number(v.id) === draftBomTarget)
                    : undefined;
                const activePrice = selectedVariant
                  ? (draftVariantPrices[String(selectedVariant.id)] ?? selectedVariant.salesPrice)
                  : draftSalesPrice;
                const unitProfit = activePrice - bomCost;
                const marginPct = activePrice > 0 ? (unitProfit / activePrice) * 100 : 0;
                return (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 rounded-lg bg-slate-50 dark:bg-slate-850 border border-slate-200 dark:border-slate-800">
                    <div>
                      <div className="text-2xs font-bold uppercase text-slate-500">
                        {selectedVariant ? `${selectedVariant.name} BOM Cost` : 'Driven BOM Cost'}
                      </div>
                      <div className="text-base font-mono font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                        {formatCurrency(bomCost, currency)}
                      </div>
                    </div>
                    <div>
                      <label className="text-2xs font-bold uppercase text-slate-500 block">
                        {selectedVariant
                          ? `${selectedVariant.name} Selling Price (${currencySymbol})`
                          : `Manual Selling Price (${currencySymbol})`}
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={activePrice}
                        onChange={e => {
                          const val = parseFloat(e.target.value) || 0;
                          if (selectedVariant) {
                            setDraftVariantPrices(prev => ({
                              ...prev,
                              [String(selectedVariant.id)]: val,
                            }));
                          } else {
                            setDraftSalesPrice(val);
                          }
                        }}
                        className="w-full mt-0.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-sm font-mono font-bold text-right outline-none"
                      />
                    </div>
                    <div className="text-right">
                      <div className="text-2xs font-bold uppercase text-slate-500">Real Unit Profit &amp; Margin</div>
                      <div
                        className={`text-base font-mono font-bold mt-0.5 tabular-nums ${
                          unitProfit >= 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {formatCurrency(unitProfit, currency)}
                      </div>
                      <div className="text-2xs font-mono text-slate-500">{marginPct.toFixed(2)}% GM</div>
                    </div>
                  </div>
                );
              })()}

              <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-white/10">
                <span className="modal-status">BOM drives the unit cost</span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setBomEditItem(null)}
                    className="btn btn-secondary modal-btn-secondary"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={
                      savingItem ||
                      (bomEditItem.type === 'printed_product' &&
                        draftBomLines.length === 0 &&
                        Object.values(draftBomMap).every(lines => lines.length === 0))
                    }
                    className="btn modal-btn-primary"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>Save BOM &amp; Price</span>
                  </button>
                </div>
              </div>
            </form>
        </ModalShell>
      )}

      {/* Manage Variants Modal (for Stationery & Printed Products) */}
      {variantEditItem && (
        <ModalShell open onClose={() => setVariantEditItem(null)} titleId="variant-edit-title" size="2xl">
          <ModalHeader
            titleId="variant-edit-title"
            title="Manage Variants"
            subtitle={`${variantEditItem.name} · ${variantEditItem.sku}`}
            icon={<Tags className="h-5 w-5" />}
            tone="brand"
            onClose={() => setVariantEditItem(null)}
          />
            <form onSubmit={handleSaveVariants} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-body">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-2xs text-slate-500">
                  {variantEditItem.type === 'stationery'
                    ? 'Stationery variants track separate SKUs, purchase costs, manual selling prices, and shelf stock.'
                    : 'Printed Product variants carry zero stock and derive cost from BOM raw materials while selling prices are manually entered.'}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setDraftVariants(prev => [
                      ...prev,
                      {
                        id: `var-${Date.now()}-${prev.length + 1}`,
                        name: `New Variant ${prev.length + 1}`,
                        sku: `${variantEditItem.sku}-V${prev.length + 1}`,
                        cost: variantEditItem.cost,
                        salesPrice: variantEditItem.salesPrice,
                        onHand: variantEditItem.type === 'stationery' ? 10 : 0,
                        reorderPoint: variantEditItem.type === 'stationery' ? 5 : 0,
                        bomLines:
                          variantEditItem.type === 'printed_product'
                            ? variantEditItem.bomLines
                              ? [...variantEditItem.bomLines]
                              : []
                            : undefined,
                      },
                    ])
                  }
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-semibold whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Variant</span>
                </button>
              </div>

              {isPhoneViewport ? (
                <div className="space-y-2.5">
                  {draftVariants.map((v, idx) => {
                    const vBomLines = v.bomLines || [];
                    const vCost =
                      variantEditItem.type === 'printed_product' && vBomLines.length > 0
                        ? computeBomUnitCost(vBomLines)
                        : v.cost;
                    const vProfit = v.salesPrice - vCost;
                    const isExpanded = variantEditItem.type === 'printed_product' && expandedVariantIdx === idx;
                    return (
                      <div key={v.id} className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-2.5">
                        <div className="grid grid-cols-2 gap-2">
                          <label className="col-span-2 text-2xs font-semibold text-slate-600 dark:text-slate-300">
                            Variant name
                            <input
                              type="text"
                              value={v.name}
                              onChange={e =>
                                setDraftVariants(prev =>
                                  prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row))
                                )
                              }
                              className="app-input mt-1"
                              required
                            />
                          </label>
                          <label className="text-2xs font-semibold text-slate-600 dark:text-slate-300">
                            SKU
                            <input
                              type="text"
                              value={v.sku}
                              onChange={e =>
                                setDraftVariants(prev =>
                                  prev.map((row, i) => (i === idx ? { ...row, sku: e.target.value } : row))
                                )
                              }
                              className="app-input mt-1 font-mono"
                              required
                            />
                          </label>
                          <label className="text-2xs font-semibold text-slate-600 dark:text-slate-300">
                            Unit cost
                            <input
                              type="number"
                              step="0.01"
                              value={Number(vCost.toFixed(4))}
                              readOnly={variantEditItem.type === 'printed_product'}
                              onChange={e =>
                                setDraftVariants(prev =>
                                  prev.map((row, i) =>
                                    i === idx ? { ...row, cost: parseFloat(e.target.value) || 0 } : row
                                  )
                                )
                              }
                              className="app-input mt-1 font-mono text-right"
                            />
                          </label>
                          <label className="text-2xs font-semibold text-slate-600 dark:text-slate-300">
                            Selling price
                            <input
                              type="number"
                              step="0.01"
                              value={v.salesPrice}
                              onChange={e =>
                                setDraftVariants(prev =>
                                  prev.map((row, i) =>
                                    i === idx ? { ...row, salesPrice: parseFloat(e.target.value) || 0 } : row
                                  )
                                )
                              }
                              className="app-input mt-1 font-mono font-bold text-right"
                            />
                          </label>
                          {variantEditItem.type === 'stationery' ? (
                            <label className="text-2xs font-semibold text-slate-600 dark:text-slate-300">
                              On hand
                              <input
                                type="number"
                                min="0"
                                value={v.onHand}
                                onChange={e =>
                                  setDraftVariants(prev =>
                                    prev.map((row, i) =>
                                      i === idx ? { ...row, onHand: parseFloat(e.target.value) || 0 } : row
                                    )
                                  )
                                }
                                className="app-input mt-1 font-mono text-right"
                              />
                            </label>
                          ) : (
                            <div className="flex items-end">
                              <button
                                type="button"
                                onClick={() => setExpandedVariantIdx(isExpanded ? null : idx)}
                                className={`w-full rounded-md px-2 py-2 text-2xs font-semibold transition-colors ${
                                  isExpanded
                                    ? 'bg-indigo-600 text-white'
                                    : 'border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300'
                                }`}
                              >
                                BOM ({vBomLines.length})
                              </button>
                            </div>
                          )}
                        </div>
                        <div className="flex items-center justify-between border-t border-slate-100 pt-2 dark:border-slate-800">
                          <span className="font-mono text-xs font-bold text-emerald-600 dark:text-emerald-400">
                            Profit {formatCurrency(vProfit, currency)}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setDraftVariants(prev => prev.filter((_, i) => i !== idx));
                              setExpandedVariantIdx(prev => (prev === idx ? null : prev));
                            }}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-rose-600 hover:bg-rose-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Remove
                          </button>
                        </div>
                        {isExpanded && (
                          <div className="space-y-2 rounded-lg bg-slate-50/90 p-2.5 dark:bg-slate-800/40">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-2xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                                Materials · {formatCurrency(vCost, currency)}
                              </span>
                              <div className="flex items-center gap-2">
                                {variantEditItem.bomLines && variantEditItem.bomLines.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDraftVariants(prev =>
                                        prev.map((row, i) =>
                                          i === idx ? { ...row, bomLines: (variantEditItem.bomLines || []).map(b => ({ ...b })) } : row
                                        )
                                      )
                                    }
                                    className="rounded border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-700 dark:border-indigo-500/30 dark:bg-slate-900 dark:text-indigo-300"
                                  >
                                    Copy Base BOM
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    rawMaterials[0] &&
                                    setDraftVariants(prev =>
                                      prev.map((row, i) =>
                                        i === idx
                                          ? { ...row, bomLines: [...(row.bomLines || []), { rawMaterialId: rawMaterials[0].id, quantityPerUnit: 1 }] }
                                          : row
                                      )
                                    )
                                  }
                                  className="flex items-center gap-1 rounded bg-indigo-600 px-2 py-0.5 text-[11px] font-semibold text-white"
                                >
                                  <Plus className="h-3 w-3" /> Add
                                </button>
                              </div>
                            </div>
                            {vBomLines.map((bLine, bIdx) => {
                              const rm = rawMaterials.find(r => r.id === bLine.rawMaterialId);
                              const uCost = rm ? getRawUsageUnitCost(rm.id) : 0;
                              return (
                                <div key={bIdx} className="space-y-1.5 rounded border border-slate-200/70 bg-white p-2 dark:border-slate-700 dark:bg-slate-900">
                                  <select
                                    value={bLine.rawMaterialId}
                                    onChange={e =>
                                      setDraftVariants(prev =>
                                        prev.map((row, i) =>
                                          i === idx
                                            ? { ...row, bomLines: (row.bomLines || []).map((b, bi) => (bi === bIdx ? { ...b, rawMaterialId: e.target.value } : b)) }
                                            : row
                                        )
                                      )
                                    }
                                    className="app-input text-xs"
                                  >
                                    {rawMaterials.map(mat => (
                                      <option key={mat.id} value={mat.id}>
                                        {mat.sku} · {mat.name} ({currencySymbol}{getRawUsageUnitCost(mat.id).toFixed(4)}/{mat.usageUnit || 'Unit'})
                                      </option>
                                    ))}
                                  </select>
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex flex-1 items-center gap-1">
                                      <input
                                        type="number"
                                        step="0.01"
                                        min="0.01"
                                        value={bLine.quantityPerUnit}
                                        onChange={e =>
                                          setDraftVariants(prev =>
                                            prev.map((row, i) =>
                                              i === idx
                                                ? { ...row, bomLines: (row.bomLines || []).map((b, bi) => (bi === bIdx ? { ...b, quantityPerUnit: parseFloat(e.target.value) || 0 } : b)) }
                                                : row
                                            )
                                          )
                                        }
                                        className="app-input text-right font-mono text-xs"
                                      />
                                      <span className="text-2xs text-slate-500">{rm?.usageUnit || 'Unit'}s</span>
                                    </div>
                                    <span className="font-mono text-2xs text-slate-700 dark:text-slate-300">{formatCurrency(uCost * bLine.quantityPerUnit, currency)}</span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setDraftVariants(prev =>
                                          prev.map((row, i) =>
                                            i === idx ? { ...row, bomLines: (row.bomLines || []).filter((_, bi) => bi !== bIdx) } : row
                                          )
                                        )
                                      }
                                      className="p-1 text-slate-400 hover:text-rose-500"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
                <table className="data-table data-table-compact">
                  <thead>
                    <tr>
                      <th>VARIANT NAME</th>
                      <th>SKU</th>
                      <th className="text-right">UNIT COST</th>
                      <th className="text-right">SELLING PRICE</th>
                      <th className="text-right">PROFIT</th>
                      <th className="text-right">
                        {variantEditItem.type === 'printed_product' ? 'VARIANT BOM' : 'ON HAND'}
                      </th>
                      <th className="text-right">ACTION</th>
                    </tr>
                  </thead>
                  <tbody>
                    {draftVariants.map((v, idx) => {
                      const vBomLines = v.bomLines || [];
                      const vCost =
                        variantEditItem.type === 'printed_product' && vBomLines.length > 0
                          ? computeBomUnitCost(vBomLines)
                          : v.cost;
                      const vProfit = v.salesPrice - vCost;
                      const isExpanded = variantEditItem.type === 'printed_product' && expandedVariantIdx === idx;
                      return (
                        <React.Fragment key={v.id}>
                          <tr>
                            <td>
                              <input
                                type="text"
                                value={v.name}
                                onChange={e =>
                                  setDraftVariants(prev =>
                                    prev.map((row, i) =>
                                      i === idx ? { ...row, name: e.target.value } : row
                                    )
                                  )
                                }
                                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-xs outline-none"
                                required
                              />
                            </td>
                            <td>
                              <input
                                type="text"
                                value={v.sku}
                                onChange={e =>
                                  setDraftVariants(prev =>
                                    prev.map((row, i) =>
                                      i === idx ? { ...row, sku: e.target.value } : row
                                    )
                                  )
                                }
                                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-xs font-mono outline-none"
                                required
                              />
                            </td>
                            <td className="text-right">
                              <input
                                type="number"
                                step="0.01"
                                value={Number(vCost.toFixed(4))}
                                readOnly={variantEditItem.type === 'printed_product'}
                                onChange={e =>
                                  setDraftVariants(prev =>
                                    prev.map((row, i) =>
                                      i === idx
                                        ? { ...row, cost: parseFloat(e.target.value) || 0 }
                                        : row
                                    )
                                  )
                                }
                                className="w-20 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-xs font-mono text-right outline-none"
                              />
                            </td>
                            <td className="text-right">
                              <input
                                type="number"
                                step="0.01"
                                value={v.salesPrice}
                                onChange={e =>
                                  setDraftVariants(prev =>
                                    prev.map((row, i) =>
                                      i === idx
                                        ? { ...row, salesPrice: parseFloat(e.target.value) || 0 }
                                        : row
                                    )
                                  )
                                }
                                className="w-20 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-xs font-mono font-bold text-right outline-none"
                              />
                            </td>
                            <td className="text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">
                              {formatCurrency(vProfit, currency)}
                            </td>
                            <td className="text-right">
                              {variantEditItem.type === 'stationery' ? (
                                <input
                                  type="number"
                                  min="0"
                                  value={v.onHand}
                                  onChange={e =>
                                    setDraftVariants(prev =>
                                      prev.map((row, i) =>
                                        i === idx
                                          ? { ...row, onHand: parseFloat(e.target.value) || 0 }
                                          : row
                                      )
                                    )
                                  }
                                  className="w-16 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded px-2 py-1 text-xs font-mono text-right outline-none"
                                />
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setExpandedVariantIdx(isExpanded ? null : idx)}
                                  className={`rounded-md px-2 py-1 text-2xs font-semibold transition-colors ${
                                    isExpanded
                                      ? 'bg-indigo-600 text-white'
                                      : 'border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300'
                                  }`}
                                >
                                  BOM ({vBomLines.length})
                                </button>
                              )}
                            </td>
                            <td className="text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  setDraftVariants(prev => prev.filter((_, i) => i !== idx));
                                  setExpandedVariantIdx(prev => (prev === idx ? null : prev));
                                }}
                                className="p-1 text-rose-600 hover:bg-rose-50 rounded"
                                title="Remove Variant"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr className="bg-slate-50/90 dark:bg-slate-800/40">
                              <td colSpan={7} className="px-3 py-3">
                                <div className="space-y-2">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-2xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                                      Materials for {v.name} · Derived cost {formatCurrency(vCost, currency)}
                                    </span>
                                    <div className="flex items-center gap-2">
                                      {variantEditItem.bomLines && variantEditItem.bomLines.length > 0 && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setDraftVariants(prev =>
                                              prev.map((row, i) =>
                                                i === idx
                                                  ? {
                                                      ...row,
                                                      bomLines: (variantEditItem.bomLines || []).map(b => ({ ...b })),
                                                    }
                                                  : row
                                              )
                                            )
                                          }
                                          className="rounded border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50 dark:border-indigo-500/30 dark:bg-slate-900 dark:text-indigo-300"
                                        >
                                          Copy Base BOM
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() =>
                                          rawMaterials[0] &&
                                          setDraftVariants(prev =>
                                            prev.map((row, i) =>
                                              i === idx
                                                ? {
                                                    ...row,
                                                    bomLines: [
                                                      ...(row.bomLines || []),
                                                      { rawMaterialId: rawMaterials[0].id, quantityPerUnit: 1 },
                                                    ],
                                                  }
                                                : row
                                            )
                                          )
                                        }
                                        className="flex items-center gap-1 rounded bg-indigo-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-indigo-500"
                                      >
                                        <Plus className="h-3 w-3" />
                                        <span>Add Material</span>
                                      </button>
                                    </div>
                                  </div>

                                  {vBomLines.length === 0 ? (
                                    <div className="text-2xs text-slate-500">
                                      No variant-specific materials added yet — falls back to Base BOM unless configured here.
                                    </div>
                                  ) : (
                                    vBomLines.map((bLine, bIdx) => {
                                      const rm = rawMaterials.find(r => r.id === bLine.rawMaterialId);
                                      const uCost = rm ? getRawUsageUnitCost(rm.id) : 0;
                                      return (
                                        <div key={bIdx} className="grid grid-cols-12 items-center gap-2">
                                          <div className="col-span-6">
                                            <select
                                              value={bLine.rawMaterialId}
                                              onChange={e =>
                                                setDraftVariants(prev =>
                                                  prev.map((row, i) =>
                                                    i === idx
                                                      ? {
                                                          ...row,
                                                          bomLines: (row.bomLines || []).map((b, bi) =>
                                                            bi === bIdx ? { ...b, rawMaterialId: e.target.value } : b
                                                          ),
                                                        }
                                                      : row
                                                  )
                                                )
                                              }
                                              className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                                            >
                                              {rawMaterials.map(mat => (
                                                <option key={mat.id} value={mat.id}>
                                                  {mat.sku} · {mat.name} ({currencySymbol}
                                                  {getRawUsageUnitCost(mat.id).toFixed(4)}/{mat.usageUnit || 'Unit'})
                                                </option>
                                              ))}
                                            </select>
                                          </div>
                                          <div className="col-span-3 flex items-center gap-1">
                                            <input
                                              type="number"
                                              step="0.01"
                                              min="0.01"
                                              value={bLine.quantityPerUnit}
                                              onChange={e =>
                                                setDraftVariants(prev =>
                                                  prev.map((row, i) =>
                                                    i === idx
                                                      ? {
                                                          ...row,
                                                          bomLines: (row.bomLines || []).map((b, bi) =>
                                                            bi === bIdx
                                                              ? { ...b, quantityPerUnit: parseFloat(e.target.value) || 0 }
                                                              : b
                                                          ),
                                                        }
                                                      : row
                                                  )
                                                )
                                              }
                                              className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                                            />
                                            <span className="text-2xs text-slate-500">{rm?.usageUnit || 'Unit'}s</span>
                                          </div>
                                          <div className="col-span-2 text-right font-mono text-2xs text-slate-700 dark:text-slate-300">
                                            {formatCurrency(uCost * bLine.quantityPerUnit, currency)}
                                          </div>
                                          <div className="col-span-1 text-right">
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setDraftVariants(prev =>
                                                  prev.map((row, i) =>
                                                    i === idx
                                                      ? {
                                                          ...row,
                                                          bomLines: (row.bomLines || []).filter((_, bi) => bi !== bIdx),
                                                        }
                                                      : row
                                                  )
                                                )
                                              }
                                              className="p-1 text-slate-400 hover:text-rose-500"
                                            >
                                              <Trash2 className="h-3.5 w-3.5" />
                                            </button>
                                          </div>
                                        </div>
                                      );
                                    })
                                  )}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              )}

              <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-white/10">
                <span className="modal-status">{draftVariants.length} variant{draftVariants.length === 1 ? '' : 's'}</span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setVariantEditItem(null)}
                    className="btn btn-secondary modal-btn-secondary"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn modal-btn-primary"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>Save Variants</span>
                  </button>
                </div>
              </div>
            </form>
        </ModalShell>
      )}

      {/* Advanced inventory operations */}
      <InventoryItemDrawer
        itemId={detailItemId}
        sku={detailItemLabel.sku}
        name={detailItemLabel.name}
        initialTab={detailTab}
        onClose={() => setDetailItemId(null)}
      />

      <NewItemModal
        key={editItem ? `edit-${editItem.id}` : 'edit-closed'}
        editItem={editItem}
        onClose={() => setEditItem(null)}
        onSuccess={msg => {
          triggerShortcutNotice(msg);
          setEditItem(null);
          refreshActiveWorkspace();
        }}
      />

      <StockDamageModal
        open={damageItem != null}
        item={
          damageItem
            ? {
                id: damageItem.id,
                sku: damageItem.sku,
                name: damageItem.name,
                onHand: damageItem.onHand,
                avgCost: damageItem.cost,
              }
            : null
        }
        onClose={() => setDamageItem(null)}
        onSuccess={msg => {
          triggerShortcutNotice(msg);
          setDamageItem(null);
          refreshActiveWorkspace();
        }}
      />

      <StockTransferModal
        open={transferOpen}
        items={inventoryItems
          .filter(i => STOCKED_ITEM_TYPES.includes(i.type))
          .map(i => ({
            id: i.id,
            sku: i.sku,
            name: i.name,
            onHand: i.onHand,
            usageUnit: i.usageUnit,
            avgCost: i.cost,
          }))}
        initialItemId={transferItemId}
        onClose={() => {
          setTransferOpen(false);
          setTransferItemId(null);
        }}
        onSuccess={msg => {
          triggerShortcutNotice(msg);
          setTransferOpen(false);
          setTransferItemId(null);
          refreshActiveWorkspace();
        }}
      />

      <StockCountModal
        open={countOpen}
        items={inventoryItems
          .filter(i => STOCKED_ITEM_TYPES.includes(i.type))
          .map(i => ({
            id: i.id,
            sku: i.sku,
            name: i.name,
            onHand: i.onHand,
            usageUnit: i.usageUnit,
            avgCost: i.cost,
          }))}
        initialItemId={countItemId}
        onClose={() => {
          setCountOpen(false);
          setCountItemId(null);
        }}
        onSuccess={msg => {
          triggerShortcutNotice(msg);
          setCountOpen(false);
          setCountItemId(null);
        }}
      />

      <TransferReceiveModal
        open={receiveTransferOpen}
        onClose={() => setReceiveTransferOpen(false)}
        onSuccess={msg => {
          triggerShortcutNotice(msg);
          setReceiveTransferOpen(false);
        }}
      />

      <ExcelImportModal
        open={importExcelOpen}
        onClose={() => setImportExcelOpen(false)}
        entity="inventory"
        onImported={() => {
          triggerShortcutNotice('Inventory items updated from Excel import.', 'success');
        }}
      />

      {contextMenu && (() => {
        const defs = buildInventoryActionDefinitions(contextMenu.item);
        const ctx = buildInventoryActionContext(contextMenu.item, null);
        const resolved = resolveActions(defs, ctx);
        return resolved.length > 0 ? (
          <TransactionContextMenu<InventoryItem>
            label={`Actions for ${contextMenu.item.sku}`}
            actions={resolved}
            executionContext={ctx}
            idempotencyRecordKey={contextMenu.item.id}
            notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
            point={{ x: contextMenu.x, y: contextMenu.y }}
            onClose={() => setContextMenu(null)}
            onExecuteAction={async (action) => {
              const def = action.definition;
              if (typeof def.execute === 'function') {
                await def.execute(ctx, { notify: (m, t) => triggerShortcutNotice(m, t) });
              }
            }}
          />
        ) : null;
      })()}
      <div className="mt-4">
        <AiAssistPanel
          title="Prime Intelligence — Inventory & Paper"
          moduleName="inventory"
          entityType={detailItemId ? 'inventory_item' : undefined}
          entityId={detailItemId ?? undefined}
          context={
            detailItemId
              ? `Item ${detailItemLabel.sku || ''} ${detailItemLabel.name || `#${detailItemId}`}`.trim()
              : 'Inventory & Raw Materials Workspace'
          }
          suggestions={[
            'Which raw materials are below reorder level?',
            'Forecast paper and ink requirements for the next 30 days',
            'Analyze material wastage and stock variance',
          ]}
        />
      </div>
    </PageShell>
  );
};
