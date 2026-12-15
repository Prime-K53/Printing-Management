import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Boxes,
  CheckCircle2,
  ClipboardList,
  Factory,
  FileText,
  History,
  Layers,
  Loader2,
  Lock,
  MapPin,
  Package,
  PackageMinus,
  Pencil,
  RefreshCw,
  Scale,
  Search,
  Send,
  ShoppingCart,
  SlidersHorizontal,
  Tag,
  TrendingUp,
  Truck,
  XCircle,
} from 'lucide-react';
import {
  getItemAvailabilityBadge,
  type ItemCapabilities,
} from '../../shared/itemCapabilities';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { requestJson } from '../../services/http';
import {
  navigateByRecordReference,
  openCustomerRecord,
  openInvoiceRecord,
  openVendorRecord,
} from '../../services/recordNavigation';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { SendDocumentModal } from '../modals/SendDocumentModal';
import { fmtDate, fmtDateTime, fmtQty } from '../documents/DocumentWorkspaceParts';
import {
  TransactionAuditTimeline,
  useTransactionAudit,
  type TransactionRef,
} from '../../transaction-interaction';
import {
  Button,
  EmptyState,
  InlineAlert,
  MobileRecordCard,
  StatusBadge,
  Tabs,
  type TabOption,
  type Tone,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { shouldShowItemPictures } from '../../shared/itemPicture';
import { ItemThumbnail } from './ItemPictureField';

export interface ItemDetailsWorkspaceProps {
  workspace: any | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onSelectItem: (itemId: number) => void;
  onEdit?: () => void;
  onEditRawConversion?: () => void;
  onAdjustStock?: () => void;
  onTransferStock?: () => void;
  onRecordDamage?: () => void;
  onManageBom?: (target?: 'base' | number) => void;
  onManageVariants?: () => void;
  onCreatePO?: () => void;
  onCreateQuote?: () => void;
  onOpenProduction?: () => void;
}

type WorkspaceTabId =
  | 'ledger'
  | 'consumption'
  | 'where_used'
  | 'purchasing'
  | 'bom'
  | 'production'
  | 'sales'
  | 'profitability'
  | 'activity';

function mapCapabilityTone(badgeTone: ItemCapabilities['badgeTone']): Tone {
  if (badgeTone === 'brand') return 'purple';
  return badgeTone;
}

function fmtStatusTone(status: string | null | undefined): Tone {
  const s = String(status || '').toLowerCase();
  if (['paid', 'completed', 'delivered', 'received', 'accepted', 'approved', 'posted'].includes(s)) return 'success';
  if (['partial', 'partially_received', 'in_progress', 'in_production', 'sent', 'pending', 'ordered'].includes(s)) return 'info';
  if (['overdue', 'draft', 'on_hold', 'below_reorder'].includes(s)) return 'warning';
  if (['voided', 'cancelled', 'rejected', 'out_of_stock'].includes(s)) return 'danger';
  return 'neutral';
}

export const ItemDetailsWorkspace: React.FC<ItemDetailsWorkspaceProps> = ({
  workspace,
  loading,
  error,
  onBack,
  onRefresh,
  onSelectItem,
  onEdit,
  onEditRawConversion,
  onAdjustStock,
  onTransferStock,
  onRecordDamage,
  onManageBom,
  onManageVariants,
  onCreatePO,
  onCreateQuote,
  onOpenProduction,
}) => {
  const { companyProfile, masterSettings, setCurrentView } = useAccounting();
  const showInventoryPictures = shouldShowItemPictures(masterSettings?.salesPos, 'inventory');
  const showPicturePlaceholder = Boolean(masterSettings?.salesPos?.showMissingPicturePlaceholder);
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
  const currencyCode = companyProfile.currency || 'ZMW';

  const navRef = useCallback(
    (num: string, recordType?: string, recordId?: number) => {
      navigateByRecordReference({ number: num, recordType, recordId, setCurrentView });
    },
    [setCurrentView]
  );

  const openCustomer = useCallback(
    (customerId: number) => {
      openCustomerRecord(customerId);
      setCurrentView('customers');
    },
    [setCurrentView]
  );

  const openVendor = useCallback(
    (vendorId: number) => {
      openVendorRecord(vendorId);
      setCurrentView('vendors');
    },
    [setCurrentView]
  );

  const fmtMoney = useCallback(
    (value: string | number | null | undefined): string => {
      if (value === null || value === undefined || value === '') return '—';
      const num = Number(value);
      if (!Number.isFinite(num)) return String(value);
      return formatCurrency(num, currencyCode);
    },
    [currencyCode]
  );

  const fmtMoneyRange = useCallback(
    (minVal: string | number | null | undefined, maxVal: string | number | null | undefined): string => {
      if (minVal === null || minVal === undefined || minVal === '') return '—';
      if (maxVal === null || maxVal === undefined || maxVal === '') return fmtMoney(minVal);
      const minN = Number(minVal);
      const maxN = Number(maxVal);
      if (!Number.isFinite(minN) || !Number.isFinite(maxN)) return fmtMoney(minVal);
      if (Math.abs(maxN - minN) < 0.0001) return fmtMoney(minN);
      return `${fmtMoney(minN)} – ${fmtMoney(maxN)}`;
    },
    [fmtMoney]
  );

  const item = workspace?.item ?? null;
  const capabilities: ItemCapabilities | null = workspace?.capabilities ?? null;
  const permissions = workspace?.permissions ?? {};
  const stock = workspace?.stock ?? null;
  const bom = workspace?.bom ?? null;
  const bomWhereUsed: any[] = workspace?.bomWhereUsed ?? [];
  const consumption = workspace?.consumption ?? null;
  const purchasing = workspace?.purchasing ?? null;
  const productionHistory: any[] = workspace?.productionHistory ?? [];
  const salesHistory: any[] = workspace?.salesHistory ?? [];
  const quoteHistory: any[] = workspace?.quoteHistory ?? [];
  const pricingRules: any[] = workspace?.pricingRules ?? [];
  const profitability = workspace?.profitability ?? null;
  const variants: any[] = workspace?.variants ?? [];

  const [ledgerSearch, setLedgerSearch] = useState('');
  const [purchasingSubTab, setPurchasingSubTab] = useState<'vendors' | 'pos' | 'receipts' | 'bills'>('vendors');
  const [salesSubTab, setSalesSubTab] = useState<'invoices' | 'quotes'>('invoices');
  const [sendModalOpen, setSendModalOpen] = useState(false);
  const [selectedBomTarget, setSelectedBomTarget] = useState<'base' | number>('base');

  useEffect(() => {
    setSelectedBomTarget('base');
  }, [item?.id]);

  const availableTabs = useMemo<TabOption<WorkspaceTabId>[]>(() => {
    if (!capabilities) return [];
    const tabs: TabOption<WorkspaceTabId>[] = [];
    if (capabilities.itemType === 'raw_material') {
      tabs.push({ id: 'ledger', label: 'Stock Ledger', badge: stock?.ledger?.length ?? 0 });
      if (permissions.canReadProduction) {
        tabs.push({ id: 'consumption', label: 'Consumption & Waste', badge: consumption?.jobs?.length ?? 0 });
      }
      tabs.push({ id: 'where_used', label: 'BOM Usage', badge: bomWhereUsed.length });
      if (permissions.canReadPurchasing) {
        const pCount =
          (purchasing?.purchaseOrders?.length ?? 0) +
          (purchasing?.bills?.length ?? 0);
        tabs.push({ id: 'purchasing', label: 'Purchasing', badge: pCount });
      }
    } else if (capabilities.itemType === 'printed_product') {
      const variantBomCount = variants.reduce(
        (sum: number, v: any) => sum + Number(v.bomComponentCount ?? v.bomLines?.length ?? 0),
        0
      );
      tabs.push({ id: 'bom', label: 'BOM & Specs', badge: (bom?.components?.length ?? 0) || variantBomCount });
      if (permissions.canReadProduction) {
        tabs.push({ id: 'production', label: 'Production History', badge: productionHistory.length });
      }
      if (permissions.canReadSales) {
        tabs.push({
          id: 'sales',
          label: 'Sales & Quotes',
          badge: salesHistory.length + quoteHistory.length,
        });
        tabs.push({ id: 'profitability', label: 'Profitability' });
      }
    } else if (capabilities.itemType === 'stationery') {
      tabs.push({ id: 'ledger', label: 'Stock Ledger', badge: stock?.ledger?.length ?? 0 });
      if (permissions.canReadPurchasing) {
        const pCount =
          (purchasing?.purchaseOrders?.length ?? 0) +
          (purchasing?.bills?.length ?? 0);
        tabs.push({ id: 'purchasing', label: 'Purchasing', badge: pCount });
      }
      if (permissions.canReadSales) {
        tabs.push({
          id: 'sales',
          label: 'Sales & Quotes',
          badge: salesHistory.length + quoteHistory.length,
        });
      }
    } else {
      // printing_service
      if (permissions.canReadSales) {
        tabs.push({ id: 'profitability', label: 'Profitability & Pricing' });
        tabs.push({
          id: 'sales',
          label: 'Sales & Quotes',
          badge: salesHistory.length + quoteHistory.length,
        });
      }
      if (permissions.canReadProduction && productionHistory.length > 0) {
        tabs.push({ id: 'production', label: 'Production History', badge: productionHistory.length });
      }
      if ((bom?.components?.length ?? 0) > 0 || permissions.canWrite) {
        tabs.push({ id: 'bom', label: 'Optional BOM', badge: bom?.components?.length ?? 0 });
      }
    }
    tabs.push({ id: 'activity', label: 'Activity' });
    return tabs;
  }, [
    capabilities,
    permissions.canReadProduction,
    permissions.canReadPurchasing,
    permissions.canReadSales,
    permissions.canWrite,
    stock?.ledger?.length,
    consumption?.jobs?.length,
    bomWhereUsed.length,
    purchasing?.purchaseOrders?.length,
    purchasing?.bills?.length,
    bom?.components?.length,
    productionHistory.length,
    salesHistory.length,
    quoteHistory.length,
    variants,
  ]);

  const [activeTab, setActiveTab] = useState<WorkspaceTabId>('ledger');

  useEffect(() => {
    if (availableTabs.length > 0 && !availableTabs.some(t => t.id === activeTab)) {
      setActiveTab(availableTabs[0].id);
    }
  }, [availableTabs, activeTab, item?.id]);

  // Reset search & BOM target when switching items
  useEffect(() => {
    setLedgerSearch('');
    setSelectedBomTarget('base');
    if (availableTabs.length > 0) {
      setActiveTab(availableTabs[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id]);

  const auditRef = useMemo<TransactionRef>(
    () => ({
      id: item?.id ?? 0,
      number: item?.sku ?? '',
      moduleKey: 'inventory',
      entityType: 'inventory_item',
      status: item?.isActive ? 'active' : 'inactive',
    }),
    [item?.id, item?.sku, item?.isActive]
  );

  const auditLoader = useCallback(async (ref: TransactionRef) => {
    const data = await requestJson<any>(`/api/audit/logs?limit=200`);
    const rows = (data.logs || []).filter(
      (l: any) =>
        (l.tableName === 'inventory_items' && String(l.recordId) === String(ref.id)) ||
        (l.newValues && String(l.newValues.itemId ?? l.newValues.item_id ?? '') === String(ref.id))
    );
    return rows.map((l: any) => ({
      id: l.id,
      occurredAt: l.occurredAt,
      actorUsername: l.actorUsername,
      action: String(l.action || 'Event').replace(/[._]/g, ' '),
      tableName: l.tableName,
      recordId: l.recordId,
      source: l.source,
      newValues: l.newValues,
    }));
  }, []);

  const audit = useTransactionAudit(
    permissions.canReadAudit && item?.id ? auditLoader : undefined,
    auditRef
  );
  const auditNotice = permissions.canReadAudit
    ? audit.notice
    : 'Viewing the activity timeline requires permission to read audit logs.';

  const filteredLedger = useMemo(() => {
    const rows: any[] = stock?.ledger ?? [];
    const q = ledgerSearch.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(r =>
      [r.movement_type, r.reference, r.reference_type, r.notes, r.location, r.movement_date]
        .filter(Boolean)
        .some(v => String(v).toLowerCase().includes(q))
    );
  }, [stock?.ledger, ledgerSearch]);

  if (loading && !workspace) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Inventory & Items
        </button>
        <div className="flex min-h-[360px] flex-col items-center justify-center rounded-2xl border border-slate-200/80 bg-white p-12 text-center shadow-sm dark:border-white/[0.08] dark:bg-slate-900/60">
          <Loader2 className="h-7 w-7 animate-spin text-blue-600 dark:text-blue-400" />
          <p className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-200">
            Loading item workspace…
          </p>
        </div>
      </div>
    );
  }

  if (error && !workspace) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Inventory & Items
        </button>
        <InlineAlert tone="error">
          <strong>Unable to load item details:</strong> {error}
        </InlineAlert>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onRefresh}>
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </Button>
          <Button variant="ghost" onClick={onBack}>
            Return to list
          </Button>
        </div>
      </div>
    );
  }

  if (!item || !capabilities) return null;

  const availability = getItemAvailabilityBadge(
    item.itemType,
    Number(item.onHand ?? 0),
    Number(item.reservedQty ?? 0),
    Number(item.reorderPoint ?? 0)
  );

  const canReadCosts = Boolean(permissions.canReadCosts);
  const conversionNum = Number(item.conversionFactor ?? 1);
  const showConversion =
    (capabilities.itemType === 'raw_material' || capabilities.itemType === 'stationery') &&
    (item.purchaseUnit !== item.usageUnit || conversionNum !== 1);
  const baseBomCount = bom?.components?.length ?? 0;
  const hasBaseBom = baseBomCount > 0;
  const variantsWithBom = variants.filter(
    (v: any) => Number(v.bomComponentCount ?? v.bomLines?.length ?? 0) > 0
  );
  const hasAnyVariantBom = variantsWithBom.length > 0;
  const variantSummary = profitability?.variantSummary ?? null;
  const selectedKpiVariant =
    selectedBomTarget !== 'base'
      ? variants.find((v: any) => Number(v.id) === Number(selectedBomTarget)) ?? null
      : null;

  const isVariantBomOnlyProduct =
    capabilities.itemType === 'printed_product' && !hasBaseBom && hasAnyVariantBom;

  // Resolve printed_product KPIs cleanly across Base Default, Variant-BOM-only overview, or inspected Edition.
  const printedKpi = (() => {
    if (selectedKpiVariant) {
      const vCount = Number(selectedKpiVariant.bomComponentCount ?? selectedKpiVariant.bomLines?.length ?? 0);
      const effPrice =
        selectedKpiVariant.effectiveSalesPrice ??
        (Number(selectedKpiVariant.salesPrice ?? 0) > 0 ? selectedKpiVariant.salesPrice : item.salesPrice);
      const effCost = selectedKpiVariant.bomUnitCost ?? selectedKpiVariant.unitCost ?? item.bomUnitCost;
      const effProfit =
        selectedKpiVariant.expectedUnitProfit ??
        (effPrice != null && effCost != null ? Number(effPrice) - Number(effCost) : null);
      const effMargin =
        selectedKpiVariant.expectedMarginPct ??
        (effProfit != null && Number(effPrice) > 0
          ? `${((Number(effProfit) / Number(effPrice)) * 100).toFixed(2)}%`
          : '—');
      const profitNum = effProfit != null ? Number(effProfit) : null;
      return {
        priceLabel: `Selling Price (${selectedKpiVariant.variantName})`,
        priceValue: fmtMoney(effPrice),
        priceSub: `Per ${item.usageUnit} · ${selectedKpiVariant.sku}`,
        costLabel: `BOM Roll-Up Cost (${selectedKpiVariant.variantName})`,
        costValue: canReadCosts ? fmtMoney(effCost) : 'Restricted',
        costSub:
          vCount > 0
            ? `${vCount} variant BOM component${vCount === 1 ? '' : 's'}`
            : hasBaseBom
              ? 'Inherits Base Default BOM'
              : '0 raw material components',
        marginLabel: `Expected Unit Margin (${selectedKpiVariant.variantName})`,
        marginValue: canReadCosts ? (effMargin || '—') : 'Restricted',
        marginSub: canReadCosts ? `Profit: ${fmtMoney(effProfit)}` : 'Cost permission required',
        marginTone: (
          canReadCosts && profitNum != null && profitNum < 0 ? 'danger' : 'default'
        ) as 'default' | 'warning' | 'danger',
        sidebarPrice: fmtMoney(effPrice),
        sidebarCost: fmtMoney(effCost),
        sidebarProfit: fmtMoney(effProfit),
        sidebarMargin: effMargin || '—',
      };
    }

    if (isVariantBomOnlyProduct) {
      const prices = variantsWithBom.map((v: any) =>
        Number(v.effectiveSalesPrice ?? (Number(v.salesPrice ?? 0) > 0 ? v.salesPrice : item.salesPrice ?? 0))
      );
      const costs = variantsWithBom.map((v: any) => Number(v.bomUnitCost ?? v.unitCost ?? 0));
      const profits = variantsWithBom.map((v: any, idx: number) =>
        v.expectedUnitProfit != null ? Number(v.expectedUnitProfit) : prices[idx] - costs[idx]
      );
      const minPrice = variantSummary?.minSalesPrice ?? Math.min(...prices);
      const maxPrice = variantSummary?.maxSalesPrice ?? Math.max(...prices);
      const minCost = variantSummary?.minUnitCost ?? Math.min(...costs);
      const maxCost = variantSummary?.maxUnitCost ?? Math.max(...costs);
      const minProfit = variantSummary?.minUnitProfit ?? Math.min(...profits);
      const maxProfit = variantSummary?.maxUnitProfit ?? Math.max(...profits);
      const minProfitNum = Number(minProfit);
      const maxProfitNum = Number(maxProfit);
      const marginVals = variantsWithBom
        .map((v: any, idx: number) => {
          if (v.expectedMarginPct) return v.expectedMarginPct;
          return prices[idx] > 0 ? `${((profits[idx] / prices[idx]) * 100).toFixed(2)}%` : null;
        })
        .filter(Boolean) as string[];
      const minM = variantSummary?.minMarginPct ?? marginVals[0] ?? '—';
      const maxM = variantSummary?.maxMarginPct ?? marginVals[marginVals.length - 1] ?? minM;
      const marginRange = minM === maxM ? minM : `${minM} – ${maxM}`;
      const priceRange = fmtMoneyRange(minPrice, maxPrice);
      const costRange = fmtMoneyRange(minCost, maxCost);
      const profitRange = fmtMoneyRange(minProfit, maxProfit);
      return {
        priceLabel: Number(minPrice) === Number(maxPrice) ? 'Standard Selling Price' : 'Edition Selling Price',
        priceValue: priceRange,
        priceSub: `Per ${item.usageUnit} · ${variantsWithBom.length} edition${variantsWithBom.length === 1 ? '' : 's'} · Made to Order`,
        costLabel: 'BOM Roll-Up Cost',
        costValue: canReadCosts ? costRange : 'Restricted',
        costSub: `Variant-specific BOMs (${variantsWithBom.length} edition${variantsWithBom.length === 1 ? '' : 's'})`,
        marginLabel: 'Expected Unit Margin',
        marginValue: canReadCosts ? marginRange : 'Restricted',
        marginSub: canReadCosts ? `Profit: ${profitRange}` : 'Cost permission required',
        marginTone: (
          !canReadCosts
            ? 'default'
            : maxProfitNum < 0
              ? 'danger'
              : minProfitNum < 0
                ? 'warning'
                : 'default'
        ) as 'default' | 'warning' | 'danger',
        sidebarPrice: priceRange,
        sidebarCost: costRange,
        sidebarProfit: profitRange,
        sidebarMargin: marginRange,
      };
    }

    const baseProfitNum = profitability?.expectedUnitProfit != null ? Number(profitability.expectedUnitProfit) : null;
    return {
      priceLabel: 'Standard Selling Price',
      priceValue: fmtMoney(item.salesPrice),
      priceSub: `Per ${item.usageUnit} · Made to Order`,
      costLabel: 'BOM Roll-Up Cost',
      costValue: canReadCosts ? fmtMoney(item.bomUnitCost) : 'Restricted',
      costSub: hasBaseBom
        ? `${baseBomCount} raw material component${baseBomCount === 1 ? '' : 's'}`
        : '0 raw material components',
      marginLabel: 'Expected Unit Margin',
      marginValue: canReadCosts ? (profitability?.expectedMarginPct ?? '—') : 'Restricted',
      marginSub: canReadCosts ? `Profit: ${fmtMoney(profitability?.expectedUnitProfit)}` : 'Cost permission required',
      marginTone: (
        canReadCosts && baseProfitNum != null && baseProfitNum < 0 ? 'danger' : 'default'
      ) as 'default' | 'warning' | 'danger',
      sidebarPrice: fmtMoney(item.salesPrice),
      sidebarCost: fmtMoney(item.bomUnitCost),
      sidebarProfit: fmtMoney(profitability?.expectedUnitProfit),
      sidebarMargin: profitability?.expectedMarginPct ?? '—',
    };
  })();

  const sendSummaryLines = [
    `Item: ${item.name} (${item.sku})`,
    `Classification: ${capabilities.label}`,
    `Status: ${item.isActive ? 'Active' : 'Inactive'} · ${availability.label}`,
    `Unit: ${showConversion ? `${item.purchaseUnit} (${capabilities.itemType === 'stationery' ? 'Retail' : 'Usage'}: ${item.usageUnit})` : item.usageUnit}`,
    capabilities.directSaleEligible ? `Selling Price: ${fmtMoney(item.salesPrice)}` : null,
    capabilities.tracksInventory ? `Available Stock: ${fmtQty(item.availableQty)} ${item.usageUnit}` : null,
    item.paperSpec ? `Paper Spec: ${item.paperSpec}` : null,
    item.description ? `Description: ${item.description}` : null,
  ].filter(Boolean);

  return (
    <div className="space-y-5 pb-10">
      {/* Top Breadcrumb + Sticky-ready Header */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-slate-900/70">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.06] dark:hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Inventory & Items
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              title="Refresh workspace"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-white/[0.1] dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-4 min-[900px]:flex-row min-[900px]:items-start min-[900px]:justify-between">
          <div className="flex min-w-0 items-start gap-3.5">
            {showInventoryPictures && (Boolean(item.imageUrl) || showPicturePlaceholder) && (
              <ItemThumbnail
                src={item.imageUrl}
                alt={item.name}
                showPlaceholder={showPicturePlaceholder}
                size="lg"
              />
            )}
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-xl font-bold tracking-tight text-slate-900 dark:text-white min-[600px]:text-2xl">
                  {item.name}
                </h1>
                <span className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-slate-700 dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-slate-200">
                  {item.sku}
                </span>
              </div>

            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone={mapCapabilityTone(capabilities.badgeTone)}>
                {capabilities.label}
              </StatusBadge>
              <StatusBadge tone={item.isActive ? 'success' : 'neutral'}>
                {item.isActive ? 'Active' : 'Inactive'}
              </StatusBadge>
              <StatusBadge tone={availability.tone}>{availability.label}</StatusBadge>
              {!capabilities.directSaleEligible && (
                <StatusBadge tone="neutral">Internal Use Only</StatusBadge>
              )}
              {item.isTaxable && <StatusBadge tone="neutral">Taxable</StatusBadge>}
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400">
              {item.createdBy ? `Created by ${item.createdBy}` : 'Master item record'}
              {item.updatedAt ? ` · Updated ${fmtDateTime(item.updatedAt)}` : ''}
              {showConversion
                ? ` · Purchase UOM: ${item.purchaseUnit} · ${capabilities.itemType === 'stationery' ? 'Retail' : 'Usage'} UOM: ${item.usageUnit}`
                : ` · Unit: ${item.usageUnit}`}
              {capabilities.tracksInventory && item.location ? ` · Location: ${item.location}` : ''}
            </p>
            </div>
          </div>

          {/* Contextual, permission-gated action bar */}
          <div className="flex flex-wrap items-center gap-2">
            {permissions.canWrite && onEdit && (
              <Button size="sm" variant="primary" onClick={onEdit}>
                <Pencil className="h-3.5 w-3.5" />
                Edit Item
              </Button>
            )}

            {(capabilities.itemType === 'raw_material' || capabilities.itemType === 'stationery') &&
              permissions.canWrite &&
              onEditRawConversion && (
                <Button size="sm" variant="secondary" onClick={onEditRawConversion}>
                  <Scale className="h-3.5 w-3.5" />
                  UOM &amp; Cost
                </Button>
              )}

            {capabilities.tracksInventory && permissions.canAdjust && onAdjustStock && (
              <Button size="sm" variant="secondary" onClick={onAdjustStock}>
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Adjust Stock
              </Button>
            )}

            {capabilities.tracksInventory && permissions.canTransfer && onTransferStock && (
              <Button size="sm" variant="secondary" onClick={onTransferStock}>
                <Truck className="h-3.5 w-3.5" />
                Transfer
              </Button>
            )}

            {capabilities.tracksInventory && permissions.canDamage && onRecordDamage && (
              <Button size="sm" variant="secondary" onClick={onRecordDamage}>
                <PackageMinus className="h-3.5 w-3.5" />
                Record Damage
              </Button>
            )}

            {capabilities.bomEligible && permissions.canWrite && onManageBom && (
              <Button size="sm" variant="secondary" onClick={() => onManageBom('base')}>
                <Layers className="h-3.5 w-3.5" />
                {capabilities.bomMode === 'required' ? 'Manage BOM' : 'Optional BOM'}
              </Button>
            )}

            {(capabilities.itemType === 'stationery' || capabilities.itemType === 'printed_product') &&
              permissions.canWrite &&
              onManageVariants && (
                <Button size="sm" variant="secondary" onClick={onManageVariants}>
                  <Boxes className="h-3.5 w-3.5" />
                  Variants
                </Button>
              )}

            {capabilities.procurementEligible && permissions.canReadPurchasing && onCreatePO && (
              <Button size="sm" variant="secondary" onClick={onCreatePO}>
                <ShoppingCart className="h-3.5 w-3.5" />
                Purchase Orders
              </Button>
            )}

            {capabilities.directSaleEligible && permissions.canReadSales && onCreateQuote && (
              <Button size="sm" variant="secondary" onClick={onCreateQuote}>
                <FileText className="h-3.5 w-3.5" />
                New Quote
              </Button>
            )}

            {capabilities.productionEligible &&
              capabilities.itemType !== 'raw_material' &&
              permissions.canReadProduction &&
              onOpenProduction && (
                <Button size="sm" variant="secondary" onClick={onOpenProduction}>
                  <Factory className="h-3.5 w-3.5" />
                  Production
                </Button>
              )}

            <Button size="sm" variant="secondary" onClick={() => setSendModalOpen(true)}>
              <Send className="h-3.5 w-3.5" />
              Send
            </Button>
          </div>
        </div>

        {/* Dynamic KPI Strip */}
        <div className="mt-5 grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 dark:border-white/[0.06] min-[360px]:grid-cols-2 min-[768px]:grid-cols-4">
          {capabilities.itemType === 'raw_material' && (
            <>
              <KpiTile
                label="On Hand"
                value={`${fmtQty(item.onHand)} ${item.usageUnit}`}
                sub={
                  showConversion
                    ? `≈ ${fmtQty(item.onHandPurchaseEquivalent ?? (Number(item.onHand ?? 0) / Math.max(1, conversionNum)))} ${item.purchaseUnit}`
                    : item.location
                }
              />
              <KpiTile
                label="Available"
                value={`${fmtQty(item.availableQty)} ${item.usageUnit}`}
                sub={`Reserved: ${fmtQty(item.reservedQty)} ${item.usageUnit}`}
                tone={stock?.reorderStatus === 'out_of_stock' ? 'danger' : stock?.reorderStatus === 'below_reorder' ? 'warning' : 'default'}
              />
              <KpiTile
                label="Reorder Point"
                value={`${fmtQty(item.reorderPoint)} ${item.usageUnit}`}
                sub={Number(stock?.shortfall ?? 0) > 0 ? `Shortfall: ${fmtQty(stock?.shortfall)}` : 'Healthy level'}
              />
              <KpiTile
                label="Inventory Valuation"
                value={canReadCosts ? fmtMoney(item.valuation) : 'Restricted'}
                sub={
                  canReadCosts
                    ? `Avg: ${fmtMoney(item.usageUnitCost ?? item.avgCost)} / ${item.usageUnit}${showConversion && item.purchaseUnitCost != null ? ` · ${fmtMoney(item.avgPurchaseUnitCost ?? item.purchaseUnitCost)} / ${item.purchaseUnit}` : ''}`
                    : 'Cost permission required'
                }
                restricted={!canReadCosts}
              />
            </>
          )}

          {capabilities.itemType === 'printed_product' && (
            <>
              <KpiTile
                label={printedKpi.priceLabel}
                value={printedKpi.priceValue}
                sub={printedKpi.priceSub}
              />
              <KpiTile
                label={printedKpi.costLabel}
                value={printedKpi.costValue}
                sub={printedKpi.costSub}
                restricted={!canReadCosts}
              />
              <KpiTile
                label={printedKpi.marginLabel}
                value={printedKpi.marginValue}
                sub={printedKpi.marginSub}
                tone={printedKpi.marginTone}
                restricted={!canReadCosts}
              />
              <KpiTile
                label="Realized Sales"
                value={fmtMoney(profitability?.realizedRevenue)}
                sub={`${fmtQty(profitability?.realizedUnits)} ${item.usageUnit} · ${productionHistory.length} work order${productionHistory.length === 1 ? '' : 's'}`}
              />
            </>
          )}

          {capabilities.itemType === 'stationery' && (
            <>
              <KpiTile
                label="On Hand"
                value={`${fmtQty(item.onHand)} ${item.usageUnit}`}
                sub={
                  showConversion
                    ? `≈ ${fmtQty(item.onHandPurchaseEquivalent ?? (Number(item.onHand ?? 0) / Math.max(1, conversionNum)))} ${item.purchaseUnit} · Reserved: ${fmtQty(item.reservedQty)}`
                    : `Reserved: ${fmtQty(item.reservedQty)}`
                }
              />
              <KpiTile
                label="Available to Sell"
                value={`${fmtQty(item.availableQty)} ${item.usageUnit}`}
                sub={`Reorder at ${fmtQty(item.reorderPoint)}`}
                tone={stock?.reorderStatus === 'out_of_stock' ? 'danger' : stock?.reorderStatus === 'below_reorder' ? 'warning' : 'default'}
              />
              <KpiTile
                label="Selling Price"
                value={fmtMoney(item.salesPrice)}
                sub={canReadCosts && profitability?.expectedMarginPct ? `Margin: ${profitability.expectedMarginPct}` : `Per ${item.usageUnit}`}
              />
              <KpiTile
                label="Inventory Valuation"
                value={canReadCosts ? fmtMoney(item.valuation) : 'Restricted'}
                sub={
                  canReadCosts
                    ? `Avg: ${fmtMoney(item.avgCost)} / ${item.usageUnit}${showConversion && item.purchaseUnitCost != null ? ` · ${fmtMoney(item.avgPurchaseUnitCost ?? item.purchaseUnitCost)} / ${item.purchaseUnit}` : ''}`
                    : 'Cost permission required'
                }
                restricted={!canReadCosts}
              />
            </>
          )}

          {capabilities.itemType === 'printing_service' && (
            <>
              <KpiTile
                label="Service Rate"
                value={fmtMoney(item.salesPrice)}
                sub={`Per ${item.usageUnit} · Non-Stock`}
              />
              <KpiTile
                label="Effective Unit Cost"
                value={canReadCosts ? fmtMoney(item.effectiveUnitCost) : 'Restricted'}
                sub={
                  canReadCosts
                    ? (bom?.components?.length ?? 0) > 0
                      ? 'Includes optional BOM'
                      : 'Standard service cost'
                    : 'Cost permission required'
                }
                restricted={!canReadCosts}
              />
              <KpiTile
                label="Expected Margin"
                value={canReadCosts ? (profitability?.expectedMarginPct ?? '—') : 'Restricted'}
                sub={canReadCosts ? `Profit: ${fmtMoney(profitability?.expectedUnitProfit)}` : 'Cost permission required'}
                restricted={!canReadCosts}
              />
              <KpiTile
                label="Realized Revenue"
                value={fmtMoney(profitability?.realizedRevenue)}
                sub={`${fmtQty(profitability?.realizedUnits)} ${item.usageUnit} billed`}
              />
            </>
          )}
        </div>
      </div>

      {error && (
        <InlineAlert tone="warning">
          <strong>Refresh warning:</strong> {error}
        </InlineAlert>
      )}

      {/* Alerts for missing required BOM or low stock */}
      {capabilities.itemType === 'printed_product' && (bom?.components?.length ?? 0) === 0 && !hasAnyVariantBom && (
        <InlineAlert tone="warning">
          <strong>Bill of Materials not configured:</strong> This printed product is BOM-based and requires at least one raw material component for accurate roll-up costing and press material allocation.
        </InlineAlert>
      )}

      {capabilities.tracksInventory && stock?.reorderStatus === 'out_of_stock' && (
        <InlineAlert tone="error">
          <strong>Out of stock:</strong> On-hand quantity is depleted ({fmtQty(stock.onHand)} {item.usageUnit}). Raise a purchase order or post a stock receipt before issuing.
        </InlineAlert>
      )}

      {capabilities.tracksInventory && stock?.reorderStatus === 'below_reorder' && (
        <InlineAlert tone="warning">
          <strong>Below reorder point:</strong> Available quantity ({fmtQty(stock.available)} {item.usageUnit}) is below the reorder threshold ({fmtQty(stock.reorderPoint)} {item.usageUnit}). Shortfall: {fmtQty(stock.shortfall)}.
        </InlineAlert>
      )}

      {/* Main 12-column Workspace */}
      <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-12">
        {/* Left Sidebar Summary Column */}
        <aside className="space-y-5 min-[900px]:col-span-4">
          {/* Overview & Specifications */}
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-slate-900/70">
            <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Package className="h-3.5 w-3.5" />
              Overview & Specification
            </div>
            <p className="mb-4 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              {item.description || capabilities.description}
            </p>
            <dl className="divide-y divide-slate-100 text-xs dark:divide-white/[0.06]">
              <SpecRow label="Classification" value={capabilities.label} />
              <SpecRow label="SKU / Code" value={item.sku} mono />
              <SpecRow label="Costing Method" value={capabilities.costingMethodLabel} />
              {showConversion ? (
                <>
                  <SpecRow label="Purchase Unit" value={item.purchaseUnit} />
                  <SpecRow
                    label={capabilities.itemType === 'stationery' ? 'Retail / Shelf Unit' : 'Usage Unit'}
                    value={item.usageUnit}
                  />
                  <SpecRow
                    label="Conversion Factor"
                    value={`1 ${item.purchaseUnit} = ${fmtQty(item.conversionFactor, 4)} ${item.usageUnit}`}
                  />
                </>
              ) : (
                <SpecRow label="Unit of Measure" value={item.usageUnit} />
              )}
              {item.paperSpec && <SpecRow label="Paper Spec" value={item.paperSpec} />}
              <SpecRow label="Tax Treatment" value={item.isTaxable ? 'Taxable' : 'Tax Exempt'} />
              {item.accounts?.asset && <SpecRow label="Asset Account" value={item.accounts.asset} />}
              {item.accounts?.cogs && <SpecRow label="COGS Account" value={item.accounts.cogs} />}
              {item.accounts?.income && <SpecRow label="Income Account" value={item.accounts.income} />}
              <SpecRow label="Created" value={fmtDate(item.createdAt)} />
              <SpecRow label="Last Modified" value={fmtDateTime(item.updatedAt)} />
            </dl>

            {/* Operational Capability Matrix */}
            <div className="mt-4 border-t border-slate-100 pt-3 dark:border-white/[0.06]">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Enabled Capabilities
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                <CapabilityFlag label="Tracks Inventory" enabled={capabilities.tracksInventory} />
                <CapabilityFlag label="Direct Sale" enabled={capabilities.directSaleEligible} />
                <CapabilityFlag label="Procurement" enabled={capabilities.procurementEligible} />
                <CapabilityFlag label="Production" enabled={capabilities.productionEligible} />
                <CapabilityFlag
                  label={capabilities.bomMode === 'where_used' ? 'BOM Where-Used' : 'Bill of Materials'}
                  enabled={capabilities.bomEligible || capabilities.bomMode === 'where_used'}
                />
                <CapabilityFlag label="Consumes Stock" enabled={capabilities.consumesMaterials} />
              </div>
            </div>
          </div>

          {/* Commercial & Pricing Card */}
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-slate-900/70">
            <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Tag className="h-3.5 w-3.5" />
              Commercial & Costing
            </div>

            {!capabilities.directSaleEligible && (
              <div className="mb-3 rounded-xl border border-amber-200/80 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-200">
                Raw materials cannot be added directly to customer invoices. Issue via production jobs or BOM roll-ups.
              </div>
            )}

            <dl className="divide-y divide-slate-100 text-xs dark:divide-white/[0.06]">
              {capabilities.directSaleEligible && (
                <SpecRow
                  label={selectedKpiVariant ? `Selling Price (${selectedKpiVariant.variantName})` : 'Selling Price'}
                  value={capabilities.itemType === 'printed_product' ? printedKpi.sidebarPrice : fmtMoney(item.salesPrice)}
                  strong
                />
              )}

              {canReadCosts ? (
                <>
                  {capabilities.tracksInventory && (
                    <>
                      <SpecRow
                        label={`Moving Avg. Cost (${item.usageUnit})`}
                        value={fmtMoney(item.avgCost)}
                      />
                      <SpecRow
                        label={capabilities.itemType === 'raw_material' ? `Standard Usage Cost (${item.usageUnit})` : 'Standard / Last Cost'}
                        value={fmtMoney(item.usageUnitCost ?? item.unitCost)}
                      />
                    </>
                  )}
                  {showConversion && (
                    <>
                      <SpecRow
                        label={`Purchase Unit Cost (${item.purchaseUnit})`}
                        value={fmtMoney(item.purchaseUnitCost)}
                      />
                      {item.avgPurchaseUnitCost != null && (
                        <SpecRow
                          label={`Moving Avg. Purchase Cost (${item.purchaseUnit})`}
                          value={fmtMoney(item.avgPurchaseUnitCost)}
                        />
                      )}
                    </>
                  )}
                  {capabilities.bomEligible && (
                    <SpecRow
                      label={selectedKpiVariant ? `BOM Roll-Up Cost (${selectedKpiVariant.variantName})` : 'BOM Roll-Up Cost'}
                      value={capabilities.itemType === 'printed_product' ? printedKpi.sidebarCost : fmtMoney(item.bomUnitCost)}
                    />
                  )}
                  {!capabilities.tracksInventory && !(capabilities.bomEligible && (hasBaseBom || hasAnyVariantBom)) && (
                    <SpecRow label="Standard Unit Cost" value={fmtMoney(item.unitCost)} />
                  )}
                  {capabilities.directSaleEligible && profitability && (
                    <>
                      <SpecRow
                        label="Expected Unit Profit"
                        value={capabilities.itemType === 'printed_product' ? printedKpi.sidebarProfit : fmtMoney(profitability.expectedUnitProfit)}
                        strong
                      />
                      <SpecRow
                        label="Expected Gross Margin"
                        value={capabilities.itemType === 'printed_product' ? printedKpi.sidebarMargin : (profitability.expectedMarginPct ?? '—')}
                      />
                    </>
                  )}
                </>
              ) : (
                <div className="flex items-center gap-2 py-3 text-xs text-slate-500 dark:text-slate-400">
                  <Lock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span>Cost and margin figures are redacted for your role.</span>
                </div>
              )}
            </dl>

            {/* Active Pricing Rules */}
            {capabilities.directSaleEligible && pricingRules.length > 0 && (
              <div className="mt-4 border-t border-slate-100 pt-3 dark:border-white/[0.06]">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Active Pricing Rules ({pricingRules.length})
                </div>
                <div className="space-y-1.5">
                  {pricingRules.map(rule => (
                    <div
                      key={rule.id}
                      className="rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-2 text-[11px] dark:border-white/[0.06] dark:bg-white/[0.03]"
                    >
                      <div className="flex items-center justify-between gap-2 font-semibold text-slate-800 dark:text-slate-100">
                        <span className="truncate">{rule.name}</span>
                        <span className="shrink-0 font-mono text-blue-600 dark:text-blue-400">
                          {rule.priceMode === 'fixed_price'
                            ? fmtMoney(rule.ruleValue)
                            : rule.priceMode === 'discount_percent'
                              ? `-${fmtQty(rule.ruleValue)}%`
                              : `${rule.ruleValue}`}
                        </span>
                      </div>
                      <div className="mt-0.5 text-slate-500 dark:text-slate-400">
                        {rule.customerName ? `Customer: ${rule.customerName}` : rule.customerTier ? `Tier: ${rule.customerTier}` : 'All customers'}
                        {Number(rule.minQty) > 0 ? ` · Min qty: ${fmtQty(rule.minQty)}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Stock & Locations Card — ONLY for tracked inventory items */}
          {capabilities.tracksInventory && stock && (
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-slate-900/70">
              <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <MapPin className="h-3.5 w-3.5" />
                Stock & Warehouse Balances
              </div>

              <dl className="divide-y divide-slate-100 text-xs dark:divide-white/[0.06]">
                <SpecRow
                  label="Total On Hand"
                  value={
                    showConversion
                      ? `${fmtQty(stock.onHand)} ${item.usageUnit} (${fmtQty(item.onHandPurchaseEquivalent ?? (Number(stock.onHand ?? 0) / Math.max(1, conversionNum)))} ${item.purchaseUnit})`
                      : `${fmtQty(stock.onHand)} ${item.usageUnit}`
                  }
                  strong
                />
                <SpecRow label="Reserved" value={`${fmtQty(stock.reserved)} ${item.usageUnit}`} />
                <SpecRow label="Available" value={`${fmtQty(stock.available)} ${item.usageUnit}`} strong />
                <SpecRow label="Reorder Point" value={`${fmtQty(stock.reorderPoint)} ${item.usageUnit}`} />
                {canReadCosts && (
                  <SpecRow label="Total Valuation" value={fmtMoney(stock.valuation)} strong />
                )}
              </dl>

              {stock.locations.length > 0 && (
                <div className="mt-4 border-t border-slate-100 pt-3 dark:border-white/[0.06]">
                  <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    By Location
                  </div>
                  <div className="space-y-1.5">
                    {stock.locations.map((loc: any, idx: number) => (
                      <div
                        key={`${loc.location}-${loc.variantId ?? 'base'}-${idx}`}
                        className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-1.5 text-xs dark:border-white/[0.06] dark:bg-white/[0.03]"
                      >
                        <span className="font-medium text-slate-700 dark:text-slate-200">
                          {loc.location}
                        </span>
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          {fmtQty(loc.qty)} {item.usageUnit}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Variants Card (if item has variants) */}
          {variants.length > 0 && (
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm dark:border-white/[0.08] dark:bg-slate-900/70">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <Boxes className="h-3.5 w-3.5" />
                  Variants ({variants.length})
                </div>
                <div className="flex items-center gap-3">
                  {selectedBomTarget !== 'base' && (
                    <button
                      type="button"
                      onClick={() => setSelectedBomTarget('base')}
                      className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                    >
                      All editions
                    </button>
                  )}
                  {permissions.canWrite && onManageVariants && (
                    <button
                      type="button"
                      onClick={onManageVariants}
                      className="text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      Manage
                    </button>
                  )}
                </div>
              </div>
              <div className="space-y-1.5">
                {variants.map(v => {
                  const vid = Number(v.id);
                  const isSelectedVariant = selectedBomTarget !== 'base' && Number(selectedBomTarget) === vid;
                  const effPrice =
                    v.effectiveSalesPrice ??
                    (Number(v.salesPrice ?? 0) > 0 ? v.salesPrice : item.salesPrice);
                  const hasOwnPrice = Number(v.salesPrice ?? 0) > 0;
                  const vProfit =
                    v.expectedUnitProfit ??
                    (v.unitCost != null && effPrice != null ? Number(effPrice) - Number(v.unitCost) : null);
                  const vBomCount = Number(v.bomComponentCount ?? v.bomLines?.length ?? 0);
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setSelectedBomTarget(prev => (Number(prev) === vid ? 'base' : vid))}
                      className={`w-full rounded-lg border px-2.5 py-2 text-left text-xs transition-colors ${
                        isSelectedVariant
                          ? 'border-blue-500/60 bg-blue-50/70 ring-1 ring-blue-500/30 dark:border-blue-400/50 dark:bg-blue-500/10'
                          : 'border-slate-100 bg-slate-50/70 hover:border-slate-200 hover:bg-slate-100/70 dark:border-white/[0.06] dark:bg-white/[0.03] dark:hover:bg-white/[0.06]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 truncate font-semibold text-slate-800 dark:text-slate-100">
                            <span className="truncate">{v.variantName}</span>
                            {isSelectedVariant && (
                              <span className="rounded bg-blue-600 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">
                                Inspecting
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">{v.sku}</div>
                        </div>
                        {capabilities.tracksInventory && (
                          <div className="shrink-0 text-right font-mono text-[11px] font-semibold text-slate-900 dark:text-white">
                            {fmtQty(v.onHand)} on hand
                          </div>
                        )}
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {canReadCosts && v.unitCost != null && (
                          <span>
                            CP <span className="font-mono font-medium text-slate-700 dark:text-slate-200">{fmtMoney(v.unitCost)}</span>
                          </span>
                        )}
                        {capabilities.directSaleEligible && effPrice != null && (
                          <span>
                            SP{' '}
                            <span className="font-mono font-medium text-slate-700 dark:text-slate-200">
                              {fmtMoney(effPrice)}
                            </span>
                            {!hasOwnPrice && <span className="ml-0.5 text-[10px] text-slate-400">(Base)</span>}
                          </span>
                        )}
                        {canReadCosts && capabilities.directSaleEligible && vProfit != null && (
                          <span>
                            Profit{' '}
                            <span className={`font-mono font-medium ${Number(vProfit) >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                              {fmtMoney(vProfit)}
                            </span>
                          </span>
                        )}
                        {vBomCount > 0 && (
                          <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                            BOM ({vBomCount})
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </aside>

        {/* Right Primary Tabbed Column */}
        <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm min-[600px]:p-5 dark:border-white/[0.08] dark:bg-slate-900/70 min-[900px]:col-span-8">
          <div className="mb-4 border-b border-slate-200/80 pb-3 dark:border-white/[0.08]">
            <Tabs<WorkspaceTabId>
              tabs={availableTabs}
              value={activeTab}
              onChange={setActiveTab}
            />
          </div>

          {/* TAB: STOCK LEDGER (raw_material & stationery) */}
          {activeTab === 'ledger' && capabilities.tracksInventory && stock && (
            <div className="space-y-4">
              <div className="flex flex-col gap-3 min-[600px]:flex-row min-[600px]:items-center min-[600px]:justify-between">
                <div className="flex flex-wrap gap-4 text-xs text-slate-600 dark:text-slate-300">
                  <span>
                    Receipts: <strong className="font-mono text-emerald-700 dark:text-emerald-400">+{fmtQty(stock.ledgerSummary?.totalReceipts)}</strong>
                  </span>
                  <span>
                    Issues: <strong className="font-mono text-rose-700 dark:text-rose-400">-{fmtQty(stock.ledgerSummary?.totalIssues)}</strong>
                  </span>
                  <span>
                    Net: <strong className="font-mono text-slate-900 dark:text-white">{fmtQty(stock.ledgerSummary?.netMovement)}</strong>
                  </span>
                </div>
                <div className="relative w-full min-[600px]:w-64">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="text"
                    value={ledgerSearch}
                    onChange={e => setLedgerSearch(e.target.value)}
                    placeholder="Filter ledger by ref or type…"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-800 placeholder-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-white/[0.1] dark:bg-slate-800 dark:text-slate-100"
                  />
                </div>
              </div>

              {filteredLedger.length === 0 ? (
                <EmptyState
                  icon={<History className="h-7 w-7" />}
                  title="No stock movements found"
                  description={ledgerSearch ? 'Try adjusting your search query.' : 'Stock receipts, adjustments, transfers, and issues will appear here.'}
                />
              ) : isMobileLayout ? (
                <div className="record-card-list">
                  {filteredLedger.map((m: any, idx: number) => {
                    const qty = Number(m.quantity ?? 0);
                    return (
                      <MobileRecordCard
                        key={m.id ?? idx}
                        title={String(m.movement_type || 'movement').replace(/_/g, ' ')}
                        subtitle={
                          <span className="inline-flex flex-wrap items-center gap-1.5">
                            <span>{fmtDate(m.movement_date || m.created_at)}</span>
                            {m.reference ? (
                              <RecordNumberLink
                                number={m.reference}
                                onClick={() => navRef(m.reference, m.reference_type)}
                              />
                            ) : null}
                          </span>
                        }
                        badge={
                          <StatusBadge tone={qty >= 0 ? 'success' : 'warning'}>
                            {qty > 0 ? 'Receipt' : qty < 0 ? 'Issue' : 'Adjustment'}
                          </StatusBadge>
                        }
                        amount={qty > 0 ? `+${fmtQty(qty)}` : fmtQty(qty)}
                        amountLabel="Qty Δ"
                        fields={[
                          { label: 'Balance', value: fmtQty(m.balance_after ?? m.running_balance), mono: true },
                          ...(canReadCosts ? [{ label: 'Unit cost', value: fmtMoney(m.unit_cost), mono: true }] : []),
                          ...(m.notes ? [{ label: 'Notes', value: m.notes }] : []),
                        ]}
                      />
                    );
                  })}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                      <tr>
                        <th className="px-3 py-2.5">Date</th>
                        <th className="px-3 py-2.5">Type</th>
                        <th className="px-3 py-2.5">Reference</th>
                        <th className="px-3 py-2.5 text-right">Qty Δ</th>
                        <th className="px-3 py-2.5 text-right">Balance</th>
                        {canReadCosts && <th className="px-3 py-2.5 text-right">Unit Cost</th>}
                        <th className="px-3 py-2.5">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                      {filteredLedger.map((m: any, idx: number) => {
                        const qty = Number(m.quantity ?? 0);
                        return (
                          <tr key={m.id ?? idx} className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]">
                            <td className="whitespace-nowrap px-3 py-2 text-slate-600 dark:text-slate-300">
                              {fmtDate(m.movement_date || m.created_at)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <StatusBadge tone={qty >= 0 ? 'success' : 'warning'}>
                                {String(m.movement_type || 'movement').replace(/_/g, ' ')}
                              </StatusBadge>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono">
                              {m.reference ? (
                                <RecordNumberLink
                                  number={m.reference}
                                  onClick={() => navRef(m.reference, m.reference_type)}
                                />
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td
                              className={`whitespace-nowrap px-3 py-2 text-right font-mono font-semibold ${
                                qty > 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : qty < 0
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : 'text-slate-600'
                              }`}
                            >
                              {qty > 0 ? `+${fmtQty(qty)}` : fmtQty(qty)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-slate-800 dark:text-slate-100">
                              {fmtQty(m.balance_after ?? m.running_balance)}
                            </td>
                            {canReadCosts && (
                              <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-slate-600 dark:text-slate-300">
                                {fmtMoney(m.unit_cost)}
                              </td>
                            )}
                            <td className="max-w-[200px] truncate px-3 py-2 text-slate-500 dark:text-slate-400" title={m.notes || ''}>
                              {m.notes || '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Recorded Damages / Write-Offs */}
              {stock.damages && stock.damages.length > 0 && (
                <div className="pt-2">
                  <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Recorded Damages & Write-Offs ({stock.damages.length})
                  </h3>
                  {isMobileLayout ? (
                    <div className="record-card-list">
                      {stock.damages.map((d: any) => (
                        <MobileRecordCard
                          key={d.id}
                          title={`${d.reason_code ? `${d.reason_code}: ` : ''}${d.reason || 'Write-off'}`}
                          subtitle={fmtDate(d.damage_date)}
                          amount={`-${fmtQty(d.quantity)}`}
                          amountLabel="Qty"
                          fields={canReadCosts ? [{ label: 'Value', value: fmtMoney(d.value), mono: true }] : []}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-rose-200/70 dark:border-rose-500/20">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-rose-50/70 text-[11px] font-semibold uppercase tracking-wider text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
                          <tr>
                            <th className="px-3 py-2">Date</th>
                            <th className="px-3 py-2">Reason</th>
                            <th className="px-3 py-2 text-right">Qty</th>
                            {canReadCosts && <th className="px-3 py-2 text-right">Value</th>}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-rose-100 dark:divide-rose-500/10">
                          {stock.damages.map((d: any) => (
                            <tr key={d.id}>
                              <td className="whitespace-nowrap px-3 py-2 text-slate-600 dark:text-slate-300">
                                {fmtDate(d.damage_date)}
                              </td>
                              <td className="px-3 py-2 text-slate-700 dark:text-slate-200">
                                {d.reason_code ? `${d.reason_code}: ` : ''}{d.reason || 'Write-off'}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-semibold text-rose-700 dark:text-rose-400">
                                -{fmtQty(d.quantity)}
                              </td>
                              {canReadCosts && (
                                <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-slate-700 dark:text-slate-200">
                                  {fmtMoney(d.value)}
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB: CONSUMPTION & WASTE (raw_material) */}
          {activeTab === 'consumption' && capabilities.itemType === 'raw_material' && (
            <div className="space-y-4">
              {consumption?.summary && (
                <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 min-[600px]:grid-cols-4">
                  <MiniStat label="Planned Usage" value={`${fmtQty(consumption.summary.totalPlanned)} ${item.usageUnit}`} />
                  <MiniStat label="Issued" value={`${fmtQty(consumption.summary.totalIssued)} ${item.usageUnit}`} />
                  <MiniStat label="Returned" value={`${fmtQty(consumption.summary.totalReturned)} ${item.usageUnit}`} />
                  <MiniStat
                    label="Net Variance"
                    value={`${Number(consumption.summary.totalVariance) > 0 ? '+' : ''}${fmtQty(consumption.summary.totalVariance)} ${item.usageUnit}`}
                    sub={canReadCosts && consumption.summary.wasteValue ? `Waste: ${fmtMoney(consumption.summary.wasteValue)}` : undefined}
                  />
                </div>
              )}

              {!consumption || consumption.jobs.length === 0 ? (
                <EmptyState
                  icon={<BarChart3 className="h-7 w-7" />}
                  title="No production consumption recorded"
                  description="When this raw material is allocated or issued to press jobs, planned vs. actual consumption and variance will appear here."
                />
              ) : isMobileLayout ? (
                <div className="record-card-list">
                  {consumption.jobs.map((j: any, idx: number) => {
                    const v = Number(j.variance_qty ?? 0);
                    return (
                      <MobileRecordCard
                        key={j.id ?? j.job_id ?? idx}
                        title={
                          j.job_number ? (
                            <RecordNumberLink
                              number={j.job_number}
                              onClick={() => navRef(j.job_number, 'printing_job', j.job_id)}
                            />
                          ) : (
                            `#${j.job_id}`
                          )
                        }
                        badge={
                          <StatusBadge tone={fmtStatusTone(j.status || j.job_status)}>
                            {String(j.status || j.job_status || 'open').replace(/_/g, ' ')}
                          </StatusBadge>
                        }
                        amount={v > 0 ? `+${fmtQty(v)}` : fmtQty(v)}
                        amountLabel="Variance"
                        fields={[
                          { label: 'Planned', value: fmtQty(j.planned_usage_qty), mono: true },
                          { label: 'Issued', value: fmtQty(j.issued_usage_qty), mono: true },
                          { label: 'Returned', value: fmtQty(j.returned_usage_qty), mono: true },
                          ...(canReadCosts ? [{ label: 'Planned Cost', value: fmtMoney(j.planned_total_cost), mono: true }] : []),
                        ]}
                      />
                    );
                  })}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                      <tr>
                        <th className="px-3 py-2.5">Job #</th>
                        <th className="px-3 py-2.5">Status</th>
                        <th className="px-3 py-2.5 text-right">Planned</th>
                        <th className="px-3 py-2.5 text-right">Issued</th>
                        <th className="px-3 py-2.5 text-right">Returned</th>
                        <th className="px-3 py-2.5 text-right">Variance</th>
                        {canReadCosts && <th className="px-3 py-2.5 text-right">Planned Cost</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                      {consumption.jobs.map((j: any, idx: number) => {
                        const v = Number(j.variance_qty ?? 0);
                        return (
                          <tr key={j.id ?? j.job_id ?? idx} className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]">
                            <td className="whitespace-nowrap px-3 py-2 font-mono">
                              {j.job_number ? (
                                <RecordNumberLink
                                  number={j.job_number}
                                  onClick={() => navRef(j.job_number, 'printing_job', j.job_id)}
                                />
                              ) : (
                                `#${j.job_id}`
                              )}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <StatusBadge tone={fmtStatusTone(j.status || j.job_status)}>
                                {String(j.status || j.job_status || 'open').replace(/_/g, ' ')}
                              </StatusBadge>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-right font-mono">{fmtQty(j.planned_usage_qty)}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-right font-mono">{fmtQty(j.issued_usage_qty)}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-right font-mono">{fmtQty(j.returned_usage_qty)}</td>
                            <td
                              className={`whitespace-nowrap px-3 py-2 text-right font-mono font-semibold ${
                                v > 0 ? 'text-rose-600 dark:text-rose-400' : v < 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-600'
                              }`}
                            >
                              {v > 0 ? `+${fmtQty(v)}` : fmtQty(v)}
                            </td>
                            {canReadCosts && (
                              <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-slate-600 dark:text-slate-300">
                                {fmtMoney(j.planned_total_cost)}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB: BOM WHERE USED (raw_material) */}
          {activeTab === 'where_used' && capabilities.bomMode === 'where_used' && (
            <div className="space-y-3">
              {bomWhereUsed.length === 0 ? (
                <EmptyState
                  icon={<Layers className="h-7 w-7" />}
                  title="Not referenced in any BOM"
                  description="Printed products and services that include this raw material in their Bill of Materials will be listed here."
                />
              ) : isMobileLayout ? (
                <div className="record-card-list">
                  {bomWhereUsed.map((wu, idx) => (
                    <MobileRecordCard
                      key={`${wu.parentItemId}-${wu.parentVariantId ?? 'base'}-${idx}`}
                      onClick={() => onSelectItem(wu.parentItemId)}
                      title={`${wu.parentName}${wu.variantName ? ` (${wu.variantName})` : ''}`}
                      subtitle={wu.variantSku || wu.parentSku}
                      badge={
                        <StatusBadge tone={wu.isActive ? 'success' : 'neutral'}>
                          {wu.isActive ? 'Active' : 'Inactive'}
                        </StatusBadge>
                      }
                      amount={`${fmtQty(wu.quantityPerUnit, 4)} ${item.usageUnit}`}
                      amountLabel="Qty / unit"
                      fields={[
                        { label: 'Type', value: wu.parentType === 'printed_product' ? 'Printed Product' : 'Service' },
                        ...(wu.notes ? [{ label: 'Notes', value: wu.notes }] : []),
                      ]}
                    />
                  ))}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                      <tr>
                        <th className="px-3 py-2.5">Parent Item</th>
                        <th className="px-3 py-2.5">SKU</th>
                        <th className="px-3 py-2.5">Type</th>
                        <th className="px-3 py-2.5 text-right">Qty / Unit</th>
                        <th className="px-3 py-2.5">Status</th>
                        <th className="px-3 py-2.5">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                      {bomWhereUsed.map((wu, idx) => (
                        <tr
                          key={`${wu.parentItemId}-${wu.parentVariantId ?? 'base'}-${idx}`}
                          onClick={() => onSelectItem(wu.parentItemId)}
                          className="cursor-pointer transition-colors hover:bg-blue-50/50 dark:hover:bg-blue-500/10"
                        >
                          <td className="px-3 py-2.5 font-semibold text-blue-700 dark:text-blue-400">
                            <div className="inline-flex items-center gap-1.5">
                              <span>{wu.parentName}</span>
                              {wu.variantName && (
                                <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                                  {wu.variantName}
                                </span>
                              )}
                              <ArrowUpRight className="h-3 w-3" />
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-600 dark:text-slate-300">
                            {wu.variantSku || wu.parentSku}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5">
                            <StatusBadge tone={wu.parentType === 'printed_product' ? 'purple' : 'success'}>
                              {wu.parentType === 'printed_product' ? 'Printed Product' : 'Service'}
                            </StatusBadge>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold text-slate-900 dark:text-white">
                            {fmtQty(wu.quantityPerUnit, 4)} {item.usageUnit}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5">
                            <StatusBadge tone={wu.isActive ? 'success' : 'neutral'}>
                              {wu.isActive ? 'Active' : 'Inactive'}
                            </StatusBadge>
                          </td>
                          <td className="px-3 py-2.5 text-slate-500 dark:text-slate-400">
                            {wu.notes || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB: FORWARD BOM (printed_product & printing_service) */}
          {activeTab === 'bom' && capabilities.bomEligible && (() => {
            const activeVariant =
              selectedBomTarget !== 'base'
                ? variants.find((v: any) => Number(v.id) === Number(selectedBomTarget)) ?? null
                : null;
            const rawDisplayedComponents: any[] = activeVariant
              ? (activeVariant.bomLines || activeVariant.bom_lines || activeVariant.bom || [])
              : (bom?.components || []);
            const displayedComponents = rawDisplayedComponents.map((c: any) => ({
              id: c.id,
              rawMaterialId: c.rawMaterialId ?? c.raw_material_item_id,
              rawMaterialName: c.rawMaterialName ?? c.raw_material_name ?? c.name ?? '',
              rawMaterialSku: c.rawMaterialSku ?? c.raw_material_sku ?? c.sku ?? '',
              quantityPerUnit: c.quantityPerUnit ?? c.quantity_per_unit,
              usageUnit: c.usageUnit ?? c.usage_unit ?? c.raw_material_usage_unit ?? c.purchase_unit ?? 'Unit',
              usageUnitCost:
                c.usageUnitCost ??
                c.raw_material_usage_unit_cost ??
                c.raw_material_unit_cost ??
                c.raw_material_avg_cost ??
                null,
              extendedUnitCost: c.extendedUnitCost ?? c.extended_unit_cost ?? null,
            }));
            const displayedRollupCost = activeVariant
              ? (activeVariant.bomUnitCost ??
                  (canReadCosts
                    ? displayedComponents.reduce(
                        (sum: number, c: any) => sum + Number(c.extendedUnitCost ?? 0),
                        0
                      )
                    : null))
              : bom?.computedUnitCost;

            return (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-slate-600 dark:text-slate-300">
                    {capabilities.bomMode === 'required'
                      ? 'Required Bill of Materials. Each printed product edition can define its own material quantities or fall back to Base Default.'
                      : 'Optional Bill of Materials for services that consume press materials.'}
                  </div>
                  {permissions.canWrite && onManageBom && (
                    <Button size="sm" variant="secondary" onClick={() => onManageBom(selectedBomTarget)}>
                      <Layers className="h-3.5 w-3.5" />
                      Edit BOM
                    </Button>
                  )}
                </div>

                {capabilities.itemType === 'printed_product' && variants.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSelectedBomTarget('base')}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                        selectedBomTarget === 'base'
                          ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
                      }`}
                    >
                      Base Default ({bom?.components?.length ?? 0})
                    </button>
                    {variants.map((v: any) => {
                      const vid = Number(v.id);
                      const vCount = Number(v.bomComponentCount ?? v.bomLines?.length ?? 0);
                      return (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => setSelectedBomTarget(vid)}
                          className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                            selectedBomTarget === vid
                              ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
                          }`}
                        >
                          {v.variantName} ({vCount})
                        </button>
                      );
                    })}
                  </div>
                )}

                {displayedComponents.length === 0 ? (
                  <EmptyState
                    icon={<Layers className="h-7 w-7" />}
                    title={
                      activeVariant
                        ? `No variant-specific BOM for ${activeVariant.variantName}`
                        : isVariantBomOnlyProduct
                          ? 'Variant-specific BOMs configured'
                          : 'No BOM components defined'
                    }
                    description={
                      activeVariant
                        ? hasBaseBom
                          ? 'This edition currently uses the Base Default BOM when produced or quoted. Click Edit BOM to give it its own quantities.'
                          : 'This edition has no BOM components yet. Click Edit BOM to configure its raw materials.'
                        : isVariantBomOnlyProduct
                          ? `This printed product defines separate Bills of Materials across ${variantsWithBom.length} edition${variantsWithBom.length === 1 ? '' : 's'}. Select an edition tab above to view or edit its components.`
                          : capabilities.bomMode === 'required'
                            ? 'Add raw materials (paper, toner, cover, binding) to compute authoritative roll-up costs.'
                            : 'This service currently has no attached material components.'
                    }
                  />
                ) : isMobileLayout ? (
                  <div className="space-y-3">
                    <div className="record-card-list">
                      {displayedComponents.map((c: any) => (
                        <MobileRecordCard
                          key={c.id ?? `${selectedBomTarget}-${c.rawMaterialId}`}
                          onClick={c.rawMaterialId ? () => onSelectItem(Number(c.rawMaterialId)) : undefined}
                          title={c.rawMaterialName || '—'}
                          subtitle={c.rawMaterialSku || '—'}
                          amount={canReadCosts ? fmtMoney(c.extendedUnitCost) : `${fmtQty(c.quantityPerUnit, 4)} ${c.usageUnit}`}
                          amountLabel={canReadCosts ? 'Extended cost' : 'Qty / unit'}
                          fields={[
                            { label: 'Qty / unit', value: `${fmtQty(c.quantityPerUnit, 4)} ${c.usageUnit}`, mono: true },
                            ...(canReadCosts ? [{ label: 'Unit cost', value: fmtMoney(c.usageUnitCost), mono: true }] : []),
                          ]}
                        />
                      ))}
                    </div>
                    {canReadCosts && (
                      <div className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50/80 px-3.5 py-2.5 text-xs font-semibold dark:border-white/[0.1] dark:bg-white/[0.04]">
                        <span className="text-slate-700 dark:text-slate-200">Total BOM Roll-Up Cost</span>
                        <span className="font-mono text-slate-900 dark:text-white">{fmtMoney(displayedRollupCost)}</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-2.5">Raw Material</th>
                          <th className="px-3 py-2.5">SKU</th>
                          <th className="px-3 py-2.5 text-right">Qty / Unit</th>
                          <th className="px-3 py-2.5">UOM</th>
                          {canReadCosts && <th className="px-3 py-2.5 text-right">Unit Cost</th>}
                          {canReadCosts && <th className="px-3 py-2.5 text-right">Extended Cost</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {displayedComponents.map((c: any) => (
                          <tr
                            key={c.id ?? `${selectedBomTarget}-${c.rawMaterialId}`}
                            onClick={() => c.rawMaterialId && onSelectItem(Number(c.rawMaterialId))}
                            className="cursor-pointer transition-colors hover:bg-blue-50/50 dark:hover:bg-blue-500/10"
                          >
                            <td className="px-3 py-2.5 font-semibold text-blue-700 dark:text-blue-400">
                              <span className="inline-flex items-center gap-1">
                                {c.rawMaterialName || '—'}
                                <ArrowUpRight className="h-3 w-3" />
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-600 dark:text-slate-300">
                              {c.rawMaterialSku || '—'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold text-slate-900 dark:text-white">
                              {fmtQty(c.quantityPerUnit, 4)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-slate-500 dark:text-slate-400">
                              {c.usageUnit}
                            </td>
                            {canReadCosts && (
                              <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-slate-600 dark:text-slate-300">
                                {fmtMoney(c.usageUnitCost)}
                              </td>
                            )}
                            {canReadCosts && (
                              <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold text-slate-900 dark:text-white">
                                {fmtMoney(c.extendedUnitCost)}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                      {canReadCosts && (
                        <tfoot className="border-t border-slate-200 bg-slate-50/80 font-semibold dark:border-white/[0.1] dark:bg-white/[0.04]">
                          <tr>
                            <td colSpan={5} className="px-3 py-2.5 text-right text-slate-700 dark:text-slate-200">
                              Total BOM Roll-Up Cost ({activeVariant ? activeVariant.variantName : item.usageUnit})
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-slate-900 dark:text-white">
                              {fmtMoney(displayedRollupCost)}
                            </td>
                          </tr>
                        </tfoot>
                      )}
                    </table>
                  </div>
                )}
              </div>
            );
          })()}

          {/* TAB: PURCHASING (raw_material & stationery) */}
          {activeTab === 'purchasing' && capabilities.procurementEligible && purchasing && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'vendors', label: `Suppliers (${purchasing.vendors.length})` },
                    { id: 'pos', label: `Purchase Orders (${purchasing.purchaseOrders.length})` },
                    { id: 'receipts', label: `Goods Receipts (${purchasing.goodsReceipts.length})` },
                    { id: 'bills', label: `Bills (${purchasing.bills.length})` },
                  ] as const
                ).map(st => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setPurchasingSubTab(st.id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                      purchasingSubTab === st.id
                        ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300 dark:hover:bg-white/[0.1]'
                    }`}
                  >
                    {st.label}
                  </button>
                ))}
              </div>

              {purchasingSubTab === 'vendors' &&
                (purchasing.vendors.length === 0 ? (
                  <EmptyState
                    icon={<ShoppingCart className="h-7 w-7" />}
                    title="No supplier history yet"
                    description="Vendors that bill this SKU will appear here with cumulative volume and spend."
                  />
                ) : isMobileLayout ? (
                  <div className="record-card-list">
                    {purchasing.vendors.map((v: any) => (
                      <MobileRecordCard
                        key={v.vendorId}
                        onClick={() => openVendor(Number(v.vendorId))}
                        title={v.vendorName}
                        subtitle={`${v.orders} bills · Last ${fmtDate(v.lastPurchaseDate)}`}
                        amount={canReadCosts ? fmtMoney(v.totalValue) : fmtQty(v.totalQuantity)}
                        amountLabel={canReadCosts ? 'Total spend' : 'Total qty'}
                        fields={[{ label: 'Total qty', value: fmtQty(v.totalQuantity), mono: true }]}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-2.5">Supplier</th>
                          <th className="px-3 py-2.5 text-right">Bills</th>
                          <th className="px-3 py-2.5 text-right">Total Qty</th>
                          {canReadCosts && <th className="px-3 py-2.5 text-right">Total Spend</th>}
                          <th className="px-3 py-2.5">Last Purchase</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {purchasing.vendors.map((v: any) => (
                          <tr key={v.vendorId} className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]">
                            <td className="px-3 py-2.5 font-semibold">
                              <button
                                type="button"
                                onClick={() => openVendor(Number(v.vendorId))}
                                className="text-blue-700 hover:underline dark:text-blue-400"
                              >
                                {v.vendorName}
                              </button>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{v.orders}</td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{fmtQty(v.totalQuantity)}</td>
                            {canReadCosts && (
                              <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold">
                                {fmtMoney(v.totalValue)}
                              </td>
                            )}
                            <td className="whitespace-nowrap px-3 py-2.5 text-slate-500">{fmtDate(v.lastPurchaseDate)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}

              {purchasingSubTab === 'pos' &&
                (purchasing.purchaseOrders.length === 0 ? (
                  <EmptyState
                    icon={<ClipboardList className="h-7 w-7" />}
                    title="No purchase orders"
                    description="Purchase orders containing this item will appear here."
                  />
                ) : isMobileLayout ? (
                  <div className="record-card-list">
                    {purchasing.purchaseOrders.map((po: any, idx: number) => (
                      <MobileRecordCard
                        key={`${po.poId}-${idx}`}
                        title={
                          <RecordNumberLink
                            number={po.poNumber}
                            onClick={() => navRef(po.poNumber, 'purchase_order', po.poId)}
                          />
                        }
                        subtitle={`${po.vendorName} · ${fmtDate(po.poDate)}`}
                        badge={<StatusBadge tone={fmtStatusTone(po.status)}>{po.status}</StatusBadge>}
                        amount={canReadCosts ? fmtMoney(po.amount) : `${fmtQty(po.receivedQty)}/${fmtQty(po.quantity)}`}
                        amountLabel={canReadCosts ? 'Amount' : 'Received'}
                        fields={[
                          { label: 'Ordered', value: fmtQty(po.quantity), mono: true },
                          { label: 'Received', value: fmtQty(po.receivedQty), mono: true },
                        ]}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-2.5">PO #</th>
                          <th className="px-3 py-2.5">Supplier</th>
                          <th className="px-3 py-2.5">Date</th>
                          <th className="px-3 py-2.5">Status</th>
                          <th className="px-3 py-2.5 text-right">Ordered</th>
                          <th className="px-3 py-2.5 text-right">Received</th>
                          {canReadCosts && <th className="px-3 py-2.5 text-right">Amount</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {purchasing.purchaseOrders.map((po: any, idx: number) => (
                          <tr key={`${po.poId}-${idx}`} className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]">
                            <td className="whitespace-nowrap px-3 py-2.5 font-mono">
                              <RecordNumberLink
                                number={po.poNumber}
                                onClick={() => navRef(po.poNumber, 'purchase_order', po.poId)}
                              />
                            </td>
                            <td className="px-3 py-2.5">
                              <button
                                type="button"
                                onClick={() => openVendor(Number(po.vendorId))}
                                className="font-medium text-blue-700 hover:underline dark:text-blue-400"
                              >
                                {po.vendorName}
                              </button>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-slate-500">{fmtDate(po.poDate)}</td>
                            <td className="whitespace-nowrap px-3 py-2.5">
                              <StatusBadge tone={fmtStatusTone(po.status)}>{po.status}</StatusBadge>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{fmtQty(po.quantity)}</td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{fmtQty(po.receivedQty)}</td>
                            {canReadCosts && (
                              <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold">
                                {fmtMoney(po.amount)}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}

              {purchasingSubTab === 'receipts' &&
                (purchasing.goodsReceipts.length === 0 ? (
                  <EmptyState
                    icon={<Truck className="h-7 w-7" />}
                    title="No goods receipts"
                    description="Warehouse receipts against purchase orders for this item will appear here."
                  />
                ) : isMobileLayout ? (
                  <div className="record-card-list">
                    {purchasing.goodsReceipts.map((gr: any, idx: number) => (
                      <MobileRecordCard
                        key={`${gr.receiptId}-${idx}`}
                        title={gr.receiptNumber}
                        subtitle={`${gr.vendorName} · ${fmtDate(gr.receiptDate)}`}
                        badge={<StatusBadge tone={fmtStatusTone(gr.status)}>{gr.status}</StatusBadge>}
                        amount={fmtQty(gr.quantityReceived)}
                        amountLabel="Received"
                        fields={canReadCosts ? [{ label: 'Unit cost', value: fmtMoney(gr.unitCost), mono: true }] : []}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-2.5">GRN #</th>
                          <th className="px-3 py-2.5">Supplier</th>
                          <th className="px-3 py-2.5">Date</th>
                          <th className="px-3 py-2.5">Status</th>
                          <th className="px-3 py-2.5 text-right">Received Qty</th>
                          {canReadCosts && <th className="px-3 py-2.5 text-right">Unit Cost</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {purchasing.goodsReceipts.map((gr: any, idx: number) => (
                          <tr key={`${gr.receiptId}-${idx}`} className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]">
                            <td className="whitespace-nowrap px-3 py-2.5 font-mono">{gr.receiptNumber}</td>
                            <td className="px-3 py-2.5 text-slate-800 dark:text-slate-100">{gr.vendorName}</td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-slate-500">{fmtDate(gr.receiptDate)}</td>
                            <td className="whitespace-nowrap px-3 py-2.5">
                              <StatusBadge tone={fmtStatusTone(gr.status)}>{gr.status}</StatusBadge>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold">
                              {fmtQty(gr.quantityReceived)}
                            </td>
                            {canReadCosts && (
                              <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">
                                {fmtMoney(gr.unitCost)}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}

              {purchasingSubTab === 'bills' &&
                (purchasing.bills.length === 0 ? (
                  <EmptyState
                    icon={<FileText className="h-7 w-7" />}
                    title="No vendor bills"
                    description="Posted vendor bills referencing this item will appear here."
                  />
                ) : isMobileLayout ? (
                  <div className="record-card-list">
                    {purchasing.bills.map((b: any, idx: number) => (
                      <MobileRecordCard
                        key={`${b.bill_id}-${idx}`}
                        title={
                          <RecordNumberLink
                            number={b.bill_number}
                            onClick={() => navRef(b.bill_number, 'bill', b.bill_id)}
                          />
                        }
                        subtitle={`${b.vendor_name} · ${fmtDate(b.bill_date)}`}
                        badge={<StatusBadge tone={fmtStatusTone(b.bill_status)}>{b.bill_status}</StatusBadge>}
                        amount={canReadCosts ? fmtMoney(b.line_amount) : fmtQty(b.quantity)}
                        amountLabel={canReadCosts ? 'Amount' : 'Qty'}
                        fields={[
                          { label: 'Qty', value: fmtQty(b.quantity), mono: true },
                          ...(canReadCosts ? [{ label: 'Unit cost', value: fmtMoney(b.unit_cost), mono: true }] : []),
                        ]}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-2.5">Bill #</th>
                          <th className="px-3 py-2.5">Supplier</th>
                          <th className="px-3 py-2.5">Date</th>
                          <th className="px-3 py-2.5">Status</th>
                          <th className="px-3 py-2.5 text-right">Qty</th>
                          {canReadCosts && <th className="px-3 py-2.5 text-right">Unit Cost</th>}
                          {canReadCosts && <th className="px-3 py-2.5 text-right">Amount</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {purchasing.bills.map((b: any, idx: number) => (
                          <tr key={`${b.bill_id}-${idx}`} className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]">
                            <td className="whitespace-nowrap px-3 py-2.5 font-mono">
                              <RecordNumberLink
                                number={b.bill_number}
                                onClick={() => navRef(b.bill_number, 'bill', b.bill_id)}
                              />
                            </td>
                            <td className="px-3 py-2.5">
                              <button
                                type="button"
                                onClick={() => openVendor(Number(b.vendor_id))}
                                className="font-medium text-blue-700 hover:underline dark:text-blue-400"
                              >
                                {b.vendor_name}
                              </button>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-slate-500">{fmtDate(b.bill_date)}</td>
                            <td className="whitespace-nowrap px-3 py-2.5">
                              <StatusBadge tone={fmtStatusTone(b.bill_status)}>{b.bill_status}</StatusBadge>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{fmtQty(b.quantity)}</td>
                            {canReadCosts && (
                              <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{fmtMoney(b.unit_cost)}</td>
                            )}
                            {canReadCosts && (
                              <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold">
                                {fmtMoney(b.line_amount)}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
            </div>
          )}

          {/* TAB: PRODUCTION HISTORY (printed_product & printing_service) */}
          {activeTab === 'production' && (
            <div className="space-y-3">
              {productionHistory.length === 0 ? (
                <EmptyState
                  icon={<Factory className="h-7 w-7" />}
                  title="No production work orders yet"
                  description="Work orders and press jobs created for this item will appear here with BOM snapshots and delivery progress."
                />
              ) : isMobileLayout ? (
                <div className="record-card-list">
                  {productionHistory.map(wo => (
                    <MobileRecordCard
                      key={wo.id}
                      title={
                        <RecordNumberLink
                          number={wo.workOrderNumber}
                          onClick={() => navRef(wo.workOrderNumber, 'work_order', wo.id)}
                        />
                      }
                      subtitle={`${wo.customerName} · Due ${fmtDate(wo.dueDate)}`}
                      badge={
                        <StatusBadge tone={fmtStatusTone(wo.status)}>
                          {String(wo.status || '').replace(/_/g, ' ')}
                        </StatusBadge>
                      }
                      amount={`${fmtQty(wo.quantityCompleted)}/${fmtQty(wo.quantityOrdered)}`}
                      amountLabel="Completed"
                      fields={[
                        { label: 'Outstanding', value: fmtQty(wo.quantityOutstanding), mono: true },
                        { label: 'Press Job', value: wo.printingJobNumber || '—', mono: true },
                      ]}
                    />
                  ))}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                      <tr>
                        <th className="px-3 py-2.5">Work Order</th>
                        <th className="px-3 py-2.5">Customer</th>
                        <th className="px-3 py-2.5">Due Date</th>
                        <th className="px-3 py-2.5">Status</th>
                        <th className="px-3 py-2.5 text-right">Ordered</th>
                        <th className="px-3 py-2.5 text-right">Completed</th>
                        <th className="px-3 py-2.5 text-right">Outstanding</th>
                        <th className="px-3 py-2.5">Press Job</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                      {productionHistory.map(wo => (
                        <tr key={wo.id} className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]">
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono">
                            <RecordNumberLink
                              number={wo.workOrderNumber}
                              onClick={() => navRef(wo.workOrderNumber, 'work_order', wo.id)}
                            />
                          </td>
                          <td className="px-3 py-2.5">
                            {wo.customerId ? (
                              <button
                                type="button"
                                onClick={() => openCustomer(wo.customerId)}
                                className="font-medium text-blue-700 hover:underline dark:text-blue-400"
                              >
                                {wo.customerName}
                              </button>
                            ) : (
                              wo.customerName
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-slate-500">{fmtDate(wo.dueDate)}</td>
                          <td className="whitespace-nowrap px-3 py-2.5">
                            <StatusBadge tone={fmtStatusTone(wo.status)}>
                              {String(wo.status || '').replace(/_/g, ' ')}
                            </StatusBadge>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{fmtQty(wo.quantityOrdered)}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{fmtQty(wo.quantityCompleted)}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold">
                            {fmtQty(wo.quantityOutstanding)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-500">
                            {wo.printingJobNumber ? (
                              <RecordNumberLink
                                number={wo.printingJobNumber}
                                onClick={() => navRef(wo.printingJobNumber, 'printing_job', wo.printingJobId)}
                              />
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB: SALES & QUOTES (printed_product, stationery, printing_service) */}
          {activeTab === 'sales' && capabilities.directSaleEligible && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setSalesSubTab('invoices')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                    salesSubTab === 'invoices'
                      ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
                  }`}
                >
                  Invoices & Receipts ({salesHistory.length})
                </button>
                <button
                  type="button"
                  onClick={() => setSalesSubTab('quotes')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                    salesSubTab === 'quotes'
                      ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
                  }`}
                >
                  Quotations ({quoteHistory.length})
                </button>
              </div>

              {salesSubTab === 'invoices' &&
                (salesHistory.length === 0 ? (
                  <EmptyState
                    icon={<FileText className="h-7 w-7" />}
                    title="No invoices recorded"
                    description="Customer invoices and sales receipts containing this item will appear here."
                  />
                ) : isMobileLayout ? (
                  <div className="record-card-list">
                    {salesHistory.map((s: any, idx: number) => (
                      <MobileRecordCard
                        key={`${s.invoiceId}-${idx}`}
                        title={
                          <RecordNumberLink
                            number={s.invoiceNumber}
                            onClick={() => {
                              openInvoiceRecord({
                                invoiceId: s.invoiceId,
                                invoiceNumber: s.invoiceNumber,
                                mode: 'workspace',
                              });
                              setCurrentView('invoices');
                            }}
                          />
                        }
                        subtitle={`${s.customerName} · ${fmtDate(s.invoiceDate)}`}
                        badge={<StatusBadge tone={fmtStatusTone(s.status)}>{s.status}</StatusBadge>}
                        amount={fmtMoney(s.amount)}
                        amountLabel="Amount"
                        fields={[
                          { label: 'Qty', value: fmtQty(s.quantity), mono: true },
                          { label: 'Rate', value: fmtMoney(s.rate), mono: true },
                          ...(canReadCosts ? [{ label: 'Cost', value: fmtMoney(s.totalCost), mono: true }] : []),
                        ]}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-2.5">Invoice #</th>
                          <th className="px-3 py-2.5">Customer</th>
                          <th className="px-3 py-2.5">Date</th>
                          <th className="px-3 py-2.5">Status</th>
                          <th className="px-3 py-2.5 text-right">Qty</th>
                          <th className="px-3 py-2.5 text-right">Rate</th>
                          <th className="px-3 py-2.5 text-right">Amount</th>
                          {canReadCosts && <th className="px-3 py-2.5 text-right">Cost</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {salesHistory.map((s: any, idx: number) => (
                          <tr key={`${s.invoiceId}-${idx}`} className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]">
                            <td className="whitespace-nowrap px-3 py-2.5 font-mono">
                              <RecordNumberLink
                                number={s.invoiceNumber}
                                onClick={() => {
                                  openInvoiceRecord({
                                    invoiceId: s.invoiceId,
                                    invoiceNumber: s.invoiceNumber,
                                    mode: 'workspace',
                                  });
                                  setCurrentView('invoices');
                                }}
                              />
                            </td>
                            <td className="px-3 py-2.5">
                              <button
                                type="button"
                                onClick={() => openCustomer(s.customerId)}
                                className="font-medium text-blue-700 hover:underline dark:text-blue-400"
                              >
                                {s.customerName}
                              </button>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-slate-500">{fmtDate(s.invoiceDate)}</td>
                            <td className="whitespace-nowrap px-3 py-2.5">
                              <StatusBadge tone={fmtStatusTone(s.status)}>{s.status}</StatusBadge>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{fmtQty(s.quantity)}</td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{fmtMoney(s.rate)}</td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold text-slate-900 dark:text-white">
                              {fmtMoney(s.amount)}
                            </td>
                            {canReadCosts && (
                              <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-slate-500">
                                {fmtMoney(s.totalCost)}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}

              {salesSubTab === 'quotes' &&
                (quoteHistory.length === 0 ? (
                  <EmptyState
                    icon={<FileText className="h-7 w-7" />}
                    title="No quotations recorded"
                    description="Customer quotations referencing this item will appear here."
                  />
                ) : isMobileLayout ? (
                  <div className="record-card-list">
                    {quoteHistory.map((q: any) => (
                      <MobileRecordCard
                        key={q.quoteId}
                        title={
                          <RecordNumberLink
                            number={q.quoteNumber}
                            onClick={() => navRef(q.quoteNumber, 'quote', q.quoteId)}
                          />
                        }
                        subtitle={`${q.customerName} · Valid until ${fmtDate(q.validUntil)}`}
                        badge={<StatusBadge tone={fmtStatusTone(q.status)}>{q.status}</StatusBadge>}
                        amount={fmtMoney(q.lineAmount)}
                        amountLabel="Line amount"
                        fields={[{ label: 'Qty', value: fmtQty(q.quantity), mono: true }]}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-2.5">Quote #</th>
                          <th className="px-3 py-2.5">Customer</th>
                          <th className="px-3 py-2.5">Valid Until</th>
                          <th className="px-3 py-2.5">Status</th>
                          <th className="px-3 py-2.5 text-right">Qty</th>
                          <th className="px-3 py-2.5 text-right">Line Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                        {quoteHistory.map((q: any) => (
                          <tr key={q.quoteId} className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]">
                            <td className="whitespace-nowrap px-3 py-2.5 font-mono">
                              <RecordNumberLink
                                number={q.quoteNumber}
                                onClick={() => navRef(q.quoteNumber, 'quote', q.quoteId)}
                              />
                            </td>
                            <td className="px-3 py-2.5">
                              <button
                                type="button"
                                onClick={() => openCustomer(q.customerId)}
                                className="font-medium text-blue-700 hover:underline dark:text-blue-400"
                              >
                                {q.customerName}
                              </button>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-slate-500">{fmtDate(q.validUntil)}</td>
                            <td className="whitespace-nowrap px-3 py-2.5">
                              <StatusBadge tone={fmtStatusTone(q.status)}>{q.status}</StatusBadge>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{fmtQty(q.quantity)}</td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold text-slate-900 dark:text-white">
                              {fmtMoney(q.lineAmount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
            </div>
          )}

          {/* TAB: PROFITABILITY & PRICING (printed_product & printing_service) */}
          {activeTab === 'profitability' && capabilities.directSaleEligible && profitability && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-4 min-[600px]:grid-cols-2">
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-4 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500">
                    <TrendingUp className="h-3.5 w-3.5" />
                    {capabilities.itemType === 'printed_product' && selectedKpiVariant
                      ? `Unit Economics (${selectedKpiVariant.variantName})`
                      : isVariantBomOnlyProduct
                        ? 'Unit Economics (Across Editions)'
                        : 'Unit Economics (Standard)'}
                  </div>
                  <dl className="divide-y divide-slate-200/60 text-xs dark:divide-white/[0.06]">
                    <SpecRow
                      label={selectedKpiVariant ? `Selling Price (${selectedKpiVariant.variantName})` : 'Standard Selling Price'}
                      value={capabilities.itemType === 'printed_product' ? printedKpi.sidebarPrice : fmtMoney(item.salesPrice)}
                      strong
                    />
                    <SpecRow
                      label="Authoritative Unit Cost"
                      value={
                        canReadCosts
                          ? capabilities.itemType === 'printed_product'
                            ? printedKpi.sidebarCost
                            : fmtMoney(item.effectiveUnitCost)
                          : 'Restricted'
                      }
                    />
                    <SpecRow
                      label="Expected Unit Profit"
                      value={
                        canReadCosts
                          ? capabilities.itemType === 'printed_product'
                            ? printedKpi.sidebarProfit
                            : fmtMoney(profitability.expectedUnitProfit)
                          : 'Restricted'
                      }
                      strong
                    />
                    <SpecRow
                      label="Expected Gross Margin"
                      value={
                        canReadCosts
                          ? capabilities.itemType === 'printed_product'
                            ? printedKpi.sidebarMargin
                            : (profitability.expectedMarginPct ?? '—')
                          : 'Restricted'
                      }
                    />
                  </dl>
                </div>

                <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-4 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500">
                    <BarChart3 className="h-3.5 w-3.5" />
                    Realized Performance (Non-Voided)
                  </div>
                  <dl className="divide-y divide-slate-200/60 text-xs dark:divide-white/[0.06]">
                    <SpecRow label="Units Sold" value={`${fmtQty(profitability.realizedUnits)} ${item.usageUnit}`} />
                    <SpecRow label="Realized Revenue" value={fmtMoney(profitability.realizedRevenue)} strong />
                    <SpecRow
                      label="Realized COGS / Cost"
                      value={canReadCosts ? fmtMoney(profitability.realizedCost) : 'Restricted'}
                    />
                    <SpecRow
                      label="Realized Gross Profit"
                      value={canReadCosts ? fmtMoney(profitability.realizedProfit) : 'Restricted'}
                      strong
                    />
                    <SpecRow
                      label="Realized Margin"
                      value={canReadCosts ? (profitability.realizedMarginPct ?? '—') : 'Restricted'}
                    />
                  </dl>
                </div>
              </div>

              {variants.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <Boxes className="h-3.5 w-3.5" />
                      Per-Edition Unit Economics ({variants.length})
                    </div>
                    {selectedBomTarget !== 'base' && (
                      <button
                        type="button"
                        onClick={() => setSelectedBomTarget('base')}
                        className="text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
                      >
                        Reset to all editions
                      </button>
                    )}
                  </div>

                  {isMobileLayout ? (
                    <div className="record-card-list">
                      {variants.map((v: any) => {
                        const vid = Number(v.id);
                        const vBomCount = Number(v.bomComponentCount ?? v.bomLines?.length ?? 0);
                        const effPrice =
                          v.effectiveSalesPrice ??
                          (Number(v.salesPrice ?? 0) > 0 ? v.salesPrice : item.salesPrice);
                        const effCost = v.bomUnitCost ?? v.unitCost;
                        const effProfit =
                          v.expectedUnitProfit ??
                          (effPrice != null && effCost != null ? Number(effPrice) - Number(effCost) : null);
                        const effMargin =
                          v.expectedMarginPct ??
                          (effProfit != null && Number(effPrice) > 0
                            ? `${((Number(effProfit) / Number(effPrice)) * 100).toFixed(2)}%`
                            : '—');
                        return (
                          <MobileRecordCard
                            key={v.id}
                            onClick={() => setSelectedBomTarget(prev => (Number(prev) === vid ? 'base' : vid))}
                            selected={Number(selectedBomTarget) === vid}
                            title={v.variantName}
                            subtitle={v.sku}
                            badge={
                              <StatusBadge tone={vBomCount > 0 ? 'info' : hasBaseBom ? 'neutral' : 'warning'}>
                                {vBomCount > 0 ? `Variant BOM (${vBomCount})` : hasBaseBom ? 'Base Default BOM' : 'No BOM'}
                              </StatusBadge>
                            }
                            amount={canReadCosts ? effMargin : 'Restricted'}
                            amountLabel="Gross margin"
                            fields={[
                              { label: 'Selling price', value: fmtMoney(effPrice), mono: true },
                              ...(canReadCosts ? [{ label: 'BOM / unit cost', value: fmtMoney(effCost), mono: true }] : []),
                              ...(canReadCosts ? [{ label: 'Unit profit', value: fmtMoney(effProfit), mono: true }] : []),
                            ]}
                          />
                        );
                      })}
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-slate-200/80 dark:border-white/[0.08]">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
                          <tr>
                            <th className="px-3 py-2.5">Edition</th>
                            <th className="px-3 py-2.5">SKU</th>
                            <th className="px-3 py-2.5">BOM Basis</th>
                            <th className="px-3 py-2.5 text-right">Selling Price</th>
                            {canReadCosts && <th className="px-3 py-2.5 text-right">BOM / Unit Cost</th>}
                            {canReadCosts && <th className="px-3 py-2.5 text-right">Unit Profit</th>}
                            {canReadCosts && <th className="px-3 py-2.5 text-right">Gross Margin</th>}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                          {variants.map((v: any) => {
                            const vid = Number(v.id);
                            const isSelected = selectedBomTarget !== 'base' && Number(selectedBomTarget) === vid;
                            const vBomCount = Number(v.bomComponentCount ?? v.bomLines?.length ?? 0);
                            const hasOwnPrice = Number(v.salesPrice ?? 0) > 0;
                            const effPrice =
                              v.effectiveSalesPrice ??
                              (hasOwnPrice ? v.salesPrice : item.salesPrice);
                            const effCost = v.bomUnitCost ?? v.unitCost;
                            const effProfit =
                              v.expectedUnitProfit ??
                              (effPrice != null && effCost != null ? Number(effPrice) - Number(effCost) : null);
                            const effMargin =
                              v.expectedMarginPct ??
                              (effProfit != null && Number(effPrice) > 0
                                ? `${((Number(effProfit) / Number(effPrice)) * 100).toFixed(2)}%`
                                : '—');
                            const profitNum = effProfit != null ? Number(effProfit) : 0;
                            return (
                              <tr
                                key={v.id}
                                onClick={() => setSelectedBomTarget(prev => (Number(prev) === vid ? 'base' : vid))}
                                className={`cursor-pointer transition-colors ${
                                  isSelected
                                    ? 'bg-blue-50/70 dark:bg-blue-500/10'
                                    : 'hover:bg-slate-50/80 dark:hover:bg-white/[0.02]'
                                }`}
                              >
                                <td className="px-3 py-2.5 font-semibold text-slate-900 dark:text-white">
                                  {v.variantName}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 font-mono text-slate-500 dark:text-slate-400">
                                  {v.sku}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5">
                                  <StatusBadge tone={vBomCount > 0 ? 'info' : hasBaseBom ? 'neutral' : 'warning'}>
                                    {vBomCount > 0 ? `Variant BOM (${vBomCount})` : hasBaseBom ? 'Base Default' : 'No BOM'}
                                  </StatusBadge>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold text-slate-900 dark:text-white">
                                  {fmtMoney(effPrice)}
                                  {!hasOwnPrice && (
                                    <span className="ml-1 text-[10px] font-normal text-slate-400">Base</span>
                                  )}
                                </td>
                                {canReadCosts && (
                                  <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-slate-700 dark:text-slate-200">
                                    {fmtMoney(effCost)}
                                  </td>
                                )}
                                {canReadCosts && (
                                  <td
                                    className={`whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold ${
                                      profitNum >= 0
                                        ? 'text-emerald-700 dark:text-emerald-400'
                                        : 'text-rose-700 dark:text-rose-400'
                                    }`}
                                  >
                                    {fmtMoney(effProfit)}
                                  </td>
                                )}
                                {canReadCosts && (
                                  <td
                                    className={`whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold ${
                                      profitNum >= 0
                                        ? 'text-slate-800 dark:text-slate-200'
                                        : 'text-rose-700 dark:text-rose-400'
                                    }`}
                                  >
                                    {effMargin}
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {!canReadCosts && (
                <InlineAlert tone="info">
                  <strong>Cost metrics restricted:</strong> Your current role can view revenue and standard pricing, while unit costs, COGS, and gross margins are restricted server-side.
                </InlineAlert>
              )}
            </div>
          )}

          {/* TAB: ACTIVITY / AUDIT TIMELINE */}
          {activeTab === 'activity' && (
            <div className="rounded-xl border border-slate-200/80 p-4 dark:border-white/[0.08]">
              <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <History className="h-3.5 w-3.5" />
                Item Audit & Activity Timeline
              </div>
              <TransactionAuditTimeline
                entries={audit.entries}
                loading={audit.loading}
                error={audit.error}
                notice={auditNotice}
                emptyMessage="No audit activity has been recorded for this item yet."
              />
            </div>
          )}
        </section>
      </div>

      {/* Send Item Spec Modal */}
      <SendDocumentModal
        open={sendModalOpen}
        onClose={() => setSendModalOpen(false)}
        document={{
          documentType: capabilities.label,
          documentNumber: item.sku,
          title: item.name,
          statusLabel: availability.label,
          amountLabel: capabilities.directSaleEligible ? fmtMoney(item.salesPrice) : undefined,
          dateLabel: fmtDate(item.updatedAt || item.createdAt),
          summaryText: sendSummaryLines.join('\n'),
        }}
      />
    </div>
  );
};

/** KPI tile in the PrimeERPsystem Rounding Analytics card design (text-only variant). */
const KpiTile: React.FC<{
  label: string;
  value: string;
  sub?: string;
  tone?: 'default' | 'warning' | 'danger';
  restricted?: boolean;
}> = ({ label, value, sub, tone = 'default', restricted }) => {
  const borderColor =
    tone === 'danger'
      ? 'var(--color-danger)'
      : tone === 'warning'
        ? 'var(--color-gold-500)'
        : 'var(--color-line-strong)';
  return (
    <div
      style={{
        background: 'var(--color-surface)',
        padding: '12px 16px',
        borderRadius: 12,
        boxShadow: '0 1px 3px rgb(0 0 0 / 0.04)',
        border: '1.4px solid var(--color-line)',
        borderLeft: `4px solid ${borderColor}`,
      }}
    >
      <p style={{ fontSize: 10, fontWeight: 700, color: 'var(--color-fg-subtle)', textTransform: 'uppercase', letterSpacing: -0.01, margin: '0 0 4px' }}>
        {label}
      </p>
      <div className="flex items-center gap-1.5">
        {restricted && <Lock className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--color-fg-disabled)' }} />}
        <p
          style={{
            fontSize: 18,
            fontWeight: 600,
            color: restricted ? 'var(--color-fg-disabled)' : 'var(--color-fg)',
            margin: 0,
          }}
        >
          {value}
        </p>
      </div>
      {sub && <p style={{ fontSize: 10, color: 'var(--color-fg-subtle)', margin: '2px 0 0' }}>{sub}</p>}
    </div>
  );
};

/** KPI tile in the PrimeERPsystem Rounding Analytics card design (text-only variant). */
const MiniStat: React.FC<{ label: string; value: string; sub?: string }> = ({ label, value, sub }) => (
  <div
    style={{
      background: 'var(--color-surface)',
      padding: '12px 16px',
      borderRadius: 12,
      boxShadow: '0 1px 3px rgb(0 0 0 / 0.04)',
      border: '1.4px solid var(--color-line)',
      borderLeft: '4px solid var(--color-line-strong)',
    }}
  >
    <p style={{ fontSize: 10, fontWeight: 700, color: 'var(--color-fg-subtle)', textTransform: 'uppercase', letterSpacing: -0.01, margin: '0 0 4px' }}>
      {label}
    </p>
    <p style={{ fontSize: 18, fontWeight: 600, color: 'var(--color-fg)', margin: 0 }}>{value}</p>
    {sub && <p style={{ fontSize: 10, color: 'var(--color-fg-subtle)', margin: '2px 0 0' }}>{sub}</p>}
  </div>
);

const SpecRow: React.FC<{ label: string; value: string; mono?: boolean; strong?: boolean }> = ({
  label,
  value,
  mono,
  strong,
}) => (
  <div className="flex items-start justify-between gap-3 py-2">
    <dt className="text-slate-500 dark:text-slate-400">{label}</dt>
    <dd
      className={`text-right ${mono ? 'font-mono' : ''} ${
        strong
          ? 'font-bold text-slate-900 dark:text-white'
          : 'font-medium text-slate-800 dark:text-slate-200'
      }`}
    >
      {value}
    </dd>
  </div>
);

const CapabilityFlag: React.FC<{ label: string; enabled: boolean }> = ({ label, enabled }) => (
  <div
    className={`flex items-center gap-1.5 rounded-md px-2 py-1 ${
      enabled
        ? 'bg-emerald-50/80 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300'
        : 'bg-slate-100/80 text-slate-400 dark:bg-white/[0.03] dark:text-slate-500'
    }`}
  >
    {enabled ? <CheckCircle2 className="h-3 w-3 shrink-0" /> : <XCircle className="h-3 w-3 shrink-0" />}
    <span className="truncate font-medium">{label}</span>
  </div>
);
