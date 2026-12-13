import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, FilePlus, FileText, Plus, X } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useFxRates } from '../../hooks/useFxRates';
import { accountingApi, type ApiAccount } from '../../services/accountingApi';
import { commercialApi, type ApiPurchaseOrder, type ApiVendor } from '../../services/commercialApi';
import { formatCurrency } from '../../utils/currency';
import { appDialog } from '../../design-system';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { Button, InlineAlert, ModalHeader, ModalShell } from '../common/ui';

type PoLine = {
  id: string;
  itemId: string;
  accountId: string;
  description: string;
  quantity: number;
  rate: number;
  onHand: number | null;
  isStockable: boolean;
  purchaseUnit?: string;
  usageUnit?: string;
  conversionFactor?: number;
};

type SearchPoItem = {
  id: string;
  name: string;
  sku: string;
  unitCost: number;
  onHand: number | null;
  reorderPoint: number | null;
  itemType: string;
  isStockable: boolean;
  purchaseUnit: string;
  usageUnit: string;
  conversionFactor: number;
};

const LEAD_TIME_OPTIONS: Array<{ label: string; days: number | null }> = [
  { label: '7 days', days: 7 },
  { label: '14 days', days: 14 },
  { label: '30 days', days: 30 },
  { label: '45 days', days: 45 },
  { label: 'Custom', days: null },
];

const addDays = (iso: string, days: number): string => {
  const d = new Date(iso || new Date().toISOString().slice(0, 10));
  if (!Number.isNaN(d.getTime())) d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

const SCALE = 10000;
const to4 = (n: number): number => Math.round((Number.isFinite(n) ? n : 0) * SCALE);

function allocateByLargestRemainder(weights: number[], total4: number): number[] {
  const sumW = weights.reduce((a, b) => a + b, 0);
  if (sumW <= 0 || total4 <= 0) return weights.map(() => 0);
  const raw = weights.map(w => (total4 * w) / sumW);
  const floors = raw.map(Math.floor);
  const remainder = total4 - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < remainder; k++) floors[order[k % order.length].i] += 1;
  return floors;
}

const SearchDropdown: React.FC<{
  label: string;
  placeholder: string;
  items: SearchPoItem[];
  onPick: (item: SearchPoItem) => void;
  formatMoney: (n: number) => string;
}> = ({ label, placeholder, items, onPick, formatMoney }) => {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const blurRef = useRef<number | null>(null);

  const filtered = useMemo(() => {
    const s = query.trim().toLowerCase();
    const list = s
      ? items.filter(
          i =>
            i.name.toLowerCase().includes(s) ||
            (i.sku && i.sku.toLowerCase().includes(s))
        )
      : items;
    return list.slice(0, 12);
  }, [query, items]);

  const pick = (item: SearchPoItem) => {
    onPick(item);
    setQuery('');
    setOpen(false);
  };

  return (
    <div className="relative flex h-[34px] items-center gap-2 rounded-[9px] border border-slate-200 bg-white px-2.5 focus-within:border-brand-600 focus-within:ring-[3px] focus-within:ring-slate-100 dark:border-white/10 dark:bg-slate-900 dark:focus-within:ring-brand-600/30">
      <span className="whitespace-nowrap text-2xs font-semibold uppercase tracking-[0.1em] text-brand-700 dark:text-brand-400">
        {label}
      </span>
      <input
        value={query}
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        onFocus={() => {
          if (blurRef.current) window.clearTimeout(blurRef.current);
          setOpen(true);
        }}
        onBlur={() => {
          blurRef.current = window.setTimeout(() => setOpen(false), 150);
        }}
        onChange={e => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onKeyDown={e => {
          if (e.key === 'Enter' && open && filtered[0]) {
            e.preventDefault();
            pick(filtered[0]);
          }
          if (e.key === 'Escape') setOpen(false);
        }}
        className="w-full min-w-0 flex-1 border-0 bg-transparent px-0 py-1.5 text-body text-slate-900 outline-none placeholder:text-slate-500 focus:ring-0 dark:text-white dark:placeholder:text-slate-400"
      />
      {open && (
        <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-auto rounded-lg border border-slate-200 bg-white py-1 shadow-pop dark:border-white/10 dark:bg-slate-900">
          {filtered.length === 0 && (
            <div className="px-3 py-2 text-caption text-slate-400">No matches</div>
          )}
          {filtered.map((it, i) => (
            <button
              type="button"
              key={it.id}
              onMouseDown={e => {
                e.preventDefault();
                pick(it);
              }}
              className={`flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-body transition-colors hover:bg-brand-50 dark:hover:bg-white/[0.06] ${
                i === 0 ? 'bg-slate-50 dark:bg-white/[0.03]' : ''
              }`}
            >
              <span className="min-w-0 truncate text-slate-700 dark:text-slate-200">
                {it.name}
                {it.onHand != null && (
                  <span className="ml-1.5 font-mono text-2xs text-slate-400">
                    ({it.onHand} {it.usageUnit} on hand)
                  </span>
                )}
              </span>
              <span className="shrink-0 font-mono text-2xs text-slate-500 dark:text-slate-400">
                {formatMoney(it.unitCost)}
                {(it.conversionFactor > 1 || it.purchaseUnit !== it.usageUnit) ? ` / ${it.purchaseUnit}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export interface NewPurchaseOrderModalProps {
  open: boolean;
  onClose: () => void;
  initialVendorId?: number | null;
  vendors?: ApiVendor[];
  inventoryItems?: any[];
  accounts?: ApiAccount[];
  onCreated?: (po: ApiPurchaseOrder) => void | Promise<void>;
  onNewVendor?: () => void;
}

export const NewPurchaseOrderModal: React.FC<NewPurchaseOrderModalProps> = ({
  open,
  onClose,
  initialVendorId = null,
  vendors: vendorsProp,
  inventoryItems: itemsProp,
  accounts: accountsProp,
  onCreated,
  onNewVendor,
}) => {
  const { companyProfile, triggerShortcutNotice, showTransactionSuccess } = useAccounting();
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
  const { baseCurrency } = useFxRates();

  const [vendors, setVendors] = useState<ApiVendor[]>(vendorsProp ?? []);
  const [items, setItems] = useState<any[]>(itemsProp ?? []);
  const [accounts, setAccounts] = useState<ApiAccount[]>(accountsProp ?? []);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [vendorId, setVendorId] = useState<string>('');
  const [poNumber, setPoNumber] = useState('');
  const [poDate, setPoDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [leadTime, setLeadTime] = useState<string>('14 days');
  const [expectedDate, setExpectedDate] = useState(() => addDays(new Date().toISOString().slice(0, 10), 14));
  const [shipTo, setShipTo] = useState('');
  const [notes, setNotes] = useState('');

  const [lines, setLines] = useState<PoLine[]>([]);
  const [lineNumberDrafts, setLineNumberDrafts] = useState<
    Record<string, Partial<Record<'quantity' | 'rate', string>>>
  >({});
  const [lastAdded, setLastAdded] = useState<SearchPoItem | null>(null);
  const [showAccountColumn, setShowAccountColumn] = useState(false);

  const [discountMode, setDiscountMode] = useState<'K' | '%'>('K');
  const [discountValue, setDiscountValue] = useState('');
  const [freightEnabled, setFreightEnabled] = useState(false);
  const [freightAmount, setFreightAmount] = useState('');

  const expenseAndInventoryAccounts = useMemo(
    () =>
      accounts.filter(
        a =>
          a.is_active &&
          (a.account_type === 'Expense' ||
            a.account_type === 'CostOfGoodsSold' ||
            a.account_type === 'OtherCurrentAsset' ||
            a.account_type === 'Inventory')
      ),
    [accounts]
  );

  const catalog: SearchPoItem[] = useMemo(
    () =>
      items.map(i => {
        const itemType = String(i.item_type || i.type || '').toLowerCase();
        const isStockable =
          i.is_stockable != null
            ? Boolean(i.is_stockable)
            : !itemType.includes('service');
        const conversionFactor = Math.max(
          0.0001,
          Number(i.conversion_factor ?? i.conversionFactor ?? 1) || 1
        );
        const purchaseUnit = String(
          i.purchase_unit ?? i.purchaseUnit ?? (itemType.includes('raw_material') ? 'Ream' : 'Unit')
        );
        const usageUnit = String(
          i.usage_unit ?? i.usageUnit ?? (itemType.includes('raw_material') ? 'Sheet' : 'Unit')
        );
        const isMultiUnit =
          (itemType.includes('raw_material') || itemType.includes('stationery')) &&
          (conversionFactor > 1 || purchaseUnit !== usageUnit);
        const retailUnitCost = Number(
          i.unit_cost ?? i.unitCost ?? i.purchase_cost ?? i.cost ?? 0
        );
        const explicitPurchaseCost = Number(i.purchase_unit_cost ?? i.purchaseUnitCost ?? 0);
        const unitCost = isMultiUnit
          ? explicitPurchaseCost > 0
            ? explicitPurchaseCost
            : retailUnitCost * conversionFactor
          : retailUnitCost;
        return {
          id: String(i.id),
          name: i.name || i.sku || 'Item',
          sku: String(i.sku || ''),
          unitCost,
          onHand:
            i.on_hand != null
              ? Number(i.on_hand)
              : i.onHand != null
              ? Number(i.onHand)
              : null,
          reorderPoint:
            i.reorder_point != null
              ? Number(i.reorder_point)
              : i.reorderPoint != null
              ? Number(i.reorderPoint)
              : null,
          itemType,
          isStockable,
          purchaseUnit,
          usageUnit,
          conversionFactor,
        };
      }),
    [items]
  );

  const rawMaterialCatalog = useMemo(
    () => catalog.filter(c => c.itemType.includes('raw_material') || c.itemType.includes('raw')),
    [catalog]
  );
  const stockCatalog = useMemo(
    () => catalog.filter(c => c.isStockable && !c.itemType.includes('raw_material')),
    [catalog]
  );
  const serviceCatalog = useMemo(() => {
    const svc = catalog.filter(c => !c.isStockable || c.itemType.includes('service'));
    return svc.length > 0 ? svc : catalog;
  }, [catalog]);

  const lowStockItems = useMemo(
    () =>
      catalog.filter(
        c =>
          c.isStockable &&
          c.onHand != null &&
          c.reorderPoint != null &&
          c.reorderPoint > 0 &&
          c.onHand <= c.reorderPoint
      ),
    [catalog]
  );

  useEffect(() => {
    const opt = LEAD_TIME_OPTIONS.find(o => o.label === leadTime);
    if (opt && opt.days != null) {
      setExpectedDate(addDays(poDate, opt.days));
    }
  }, [poDate, leadTime]);

  useEffect(() => {
    if (!open) return;
    const today = new Date().toISOString().slice(0, 10);
    setLines([]);
    setLineNumberDrafts({});
    setPoNumber('');
    setPoDate(today);
    setLeadTime('14 days');
    setExpectedDate(addDays(today, 14));
    setShipTo(companyProfile?.address || '');
    setNotes('');
    setLastAdded(null);
    setShowAccountColumn(false);
    setDiscountMode('K');
    setDiscountValue('');
    setFreightEnabled(false);
    setFreightAmount('');
    setError(null);

    Promise.resolve(commercialApi.getNextNumber?.('purchase_order'))
      .then(n => setPoNumber(n || ''))
      .catch(() => setPoNumber(''));

    const needVendors = !vendorsProp || vendorsProp.length === 0;
    const needItems = !itemsProp || itemsProp.length === 0;
    const needAccounts = !accountsProp || accountsProp.length === 0;

    if (!needVendors && !needItems && !needAccounts) {
      setVendors(vendorsProp);
      setItems(itemsProp);
      setAccounts(accountsProp);
      const preferred =
        (initialVendorId
          ? vendorsProp.find(v => Number(v.id) === Number(initialVendorId))
          : null) ??
        vendorsProp.find(v => v.status === 'active') ??
        vendorsProp[0] ??
        null;
      setVendorId(preferred ? String(preferred.id) : '');
      return;
    }

    setLoading(true);
    Promise.all([
      needVendors ? commercialApi.listVendors().catch(() => [] as ApiVendor[]) : Promise.resolve(vendorsProp!),
      needItems ? commercialApi.listInventory().catch(() => [] as any[]) : Promise.resolve(itemsProp!),
      needAccounts ? accountingApi.listAccounts(true).catch(() => [] as ApiAccount[]) : Promise.resolve(accountsProp!),
    ])
      .then(([vList, iList, aList]) => {
        setVendors(vList);
        setItems(iList);
        setAccounts(aList);
        const preferred =
          (initialVendorId
            ? vList.find(v => Number(v.id) === Number(initialVendorId))
            : null) ??
          vList.find(v => v.status === 'active') ??
          vList[0] ??
          null;
        setVendorId(preferred ? String(preferred.id) : '');
      })
      .catch(err => {
        setError(err?.message || 'Failed to load purchasing catalog');
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const selectedVendor = vendors.find(v => String(v.id) === vendorId);
  const vendorNotOrderable = Boolean(
    selectedVendor && (selectedVendor.status === 'inactive' || selectedVendor.status === 'blocked')
  );
  const vendorOnHold = Boolean(selectedVendor && selectedVendor.status === 'on_hold');

  const currency = selectedVendor?.currencyCode || baseCurrency || companyProfile?.currency || 'MWK';
  const fmt = (n: number) => formatCurrency(Number.isFinite(n) ? n : 0, currency);

  const addItem = (item: SearchPoItem) => {
    setLines(prev => {
      const existing = prev.find(l => l.itemId === item.id);
      if (existing) {
        return prev.map(l => (l.id === existing.id ? { ...l, quantity: l.quantity + 1 } : l));
      }
      return [
        ...prev,
        {
          id: `po-l-${Date.now()}-${item.id}`,
          itemId: item.id,
          accountId: selectedVendor?.defaultExpenseAccountId
            ? String(selectedVendor.defaultExpenseAccountId)
            : '',
          description: item.name,
          quantity: 1,
          rate: item.unitCost,
          onHand: item.onHand,
          isStockable: item.isStockable,
          purchaseUnit: item.purchaseUnit,
          usageUnit: item.usageUnit,
          conversionFactor: item.conversionFactor,
        },
      ];
    });
    setLastAdded(item);
  };

  const addCustomLine = () => {
    setLines(prev => [
      ...prev,
      {
        id: `po-c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        itemId: '',
        accountId: selectedVendor?.defaultExpenseAccountId
          ? String(selectedVendor.defaultExpenseAccountId)
          : '',
        description: '',
        quantity: 1,
        rate: 0,
        onHand: null,
        isStockable: false,
      },
    ]);
  };

  const addLowStockLines = () => {
    if (lowStockItems.length === 0) return;
    setLines(prev => {
      const next = [...prev];
      for (const item of lowStockItems) {
        if (next.some(l => l.itemId === item.id)) continue;
        const conv = Math.max(1, item.conversionFactor || 1);
        const suggestedQty = Math.max(
          1,
          Math.ceil((((item.reorderPoint ?? 1) * 2) - (item.onHand ?? 0)) / conv)
        );
        next.push({
          id: `po-ls-${Date.now()}-${item.id}`,
          itemId: item.id,
          accountId: selectedVendor?.defaultExpenseAccountId
            ? String(selectedVendor.defaultExpenseAccountId)
            : '',
          description: item.name,
          quantity: suggestedQty,
          rate: item.unitCost,
          onHand: item.onHand,
          isStockable: item.isStockable,
          purchaseUnit: item.purchaseUnit,
          usageUnit: item.usageUnit,
          conversionFactor: item.conversionFactor,
        });
      }
      return next;
    });
    setLastAdded(lowStockItems[0]);
  };

  const updateLine = (id: string, patch: Partial<PoLine>) => {
    setLines(prev => prev.map(l => (l.id === id ? { ...l, ...patch } : l)));
  };

  const setLineNumberDraft = (id: string, field: 'quantity' | 'rate', value: string) => {
    setLineNumberDrafts(prev => ({
      ...prev,
      [id]: { ...prev[id], [field]: value },
    }));
  };

  const commitLineNumber = (id: string, field: 'quantity' | 'rate', fallback: number) => {
    const raw = lineNumberDrafts[id]?.[field];
    if (raw === undefined) return;
    const parsed = Number(raw);
    const value =
      field === 'quantity'
        ? Math.max(0.01, Number.isFinite(parsed) && parsed > 0 ? parsed : fallback)
        : Math.max(0, Number.isFinite(parsed) ? parsed : fallback);
    updateLine(id, { [field]: value });
    setLineNumberDrafts(prev => {
      const next = { ...prev };
      const draft = { ...next[id] };
      delete draft[field];
      if (Object.keys(draft).length === 0) delete next[id];
      else next[id] = draft;
      return next;
    });
  };

  const removeLine = (id: string) => {
    setLines(prev => prev.filter(l => l.id !== id));
  };

  // Totals (deterministic fixed precision)
  const lineAmounts4 = lines.map(l => to4((Number(l.quantity) || 0) * (Number(l.rate) || 0)));
  const subtotal4 = lineAmounts4.reduce((a, b) => a + b, 0);
  const subtotal = subtotal4 / SCALE;

  const rawDiscount = Number(discountValue) || 0;
  const discountAmount =
    rawDiscount <= 0
      ? 0
      : Math.min(
          subtotal,
          Math.max(0, discountMode === '%' ? (subtotal * rawDiscount) / 100 : rawDiscount)
        );
  const discount4 = to4(discountAmount);
  const discountedTotal4 = Math.max(0, subtotal4 - discount4);
  const allocated4 = allocateByLargestRemainder(lineAmounts4, discountedTotal4);

  const freightValue = freightEnabled ? Math.max(0, Number(freightAmount) || 0) : 0;
  const total = Math.max(0, subtotal - discountAmount) + freightValue;

  const validLines = lines.filter(l => l.description.trim().length > 0 && (Number(l.quantity) || 0) > 0);
  const validLineCount = validLines.length;
  const stockedLineCount = validLines.filter(l => l.itemId && l.isStockable).length;
  const nonStockLineCount = validLineCount - stockedLineCount;
  const totalQty = validLines.reduce((s, l) => s + (Number(l.quantity) || 0), 0);

  const projectedAfterReceipt = (() => {
    if (!lastAdded || lastAdded.onHand == null) return null;
    const conv = Math.max(1, lastAdded.conversionFactor || 1);
    const ordered = lines
      .filter(l => l.itemId === lastAdded.id)
      .reduce((s, l) => s + (Number(l.quantity) || 0) * conv, 0);
    return `${lastAdded.onHand + ordered} ${lastAdded.usageUnit}`;
  })();

  const isDirty =
    lines.length > 0 ||
    notes.trim().length > 0 ||
    rawDiscount > 0 ||
    freightValue > 0;

  const beforeClose = async (): Promise<boolean> => {
    if (!isDirty || submitting) return true;
    const confirmed = await appDialog.confirm({
      title: 'Discard draft purchase order?',
      message: 'You have unsaved line items or notes. Closing will discard them.',
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
      destructive: true,
    });
    return confirmed;
  };

  const canSave = Boolean(vendorId) && !vendorNotOrderable && validLineCount > 0 && !loading;

  const handleSave = async () => {
    if (!canSave || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const payloadLines = lines
        .map((l, idx) => ({ l, idx }))
        .filter(({ l }) => l.description.trim().length > 0 && (Number(l.quantity) || 0) > 0)
        .map(({ l, idx }) => {
          const qty = Number(l.quantity) || 0;
          const effectiveRate = qty > 0 ? allocated4[idx] / qty / SCALE : 0;
          return {
            itemId: l.itemId ? Number(l.itemId) : null,
            accountId: l.accountId ? Number(l.accountId) : null,
            description: l.description.trim(),
            quantity: String(qty),
            rate: String(Number(Math.max(0, effectiveRate).toFixed(4))),
          };
        });

      if (freightValue > 0) {
        payloadLines.push({
          itemId: null,
          accountId: selectedVendor?.defaultExpenseAccountId ?? null,
          description: 'Freight / Delivery charges',
          quantity: '1',
          rate: String(Number(freightValue.toFixed(4))),
        });
      }

      const po = await commercialApi.createPurchaseOrder({
        vendorId: Number(vendorId),
        poDate,
        expectedDate: expectedDate || undefined,
        shipTo: shipTo.trim() || undefined,
        notes: notes.trim() || undefined,
        lines: payloadLines,
      });

      const finalAmount = fmt(Number((po as any).total) || total);
      const vendorName = selectedVendor?.companyName || '—';
      triggerShortcutNotice?.(`Created Purchase Order ${po.poNumber} · ${finalAmount}`);
      showTransactionSuccess?.({
        title: 'Purchase Order Created Successfully',
        subtitle: 'Saved as open and ready to issue to the supplier.',
        documentType: 'Purchase Order',
        documentNumber: po.poNumber,
        amountLabel: finalAmount,
        statusLabel: 'Open',
        details: [
          { label: 'Supplier', value: vendorName, emphasis: true },
          { label: 'PO Date', value: poDate, mono: true },
          ...(expectedDate ? [{ label: 'Expected Delivery', value: expectedDate, mono: true }] : []),
          ...(shipTo.trim() ? [{ label: 'Ship To', value: shipTo.trim() }] : []),
          { label: 'Line Items', value: `${payloadLines.length} item${payloadLines.length === 1 ? '' : 's'}` },
          ...(notes.trim() ? [{ label: 'Notes', value: notes.trim() }] : []),
        ],
        sendPayload: {
          documentType: 'Purchase Order',
          documentNumber: po.poNumber,
          documentKind: 'purchase_order',
          documentId: po.id,
          vendorId: Number(vendorId),
          sourceModule: 'bills_po_created',
          recipientName: vendorName,
          recipientEmail: selectedVendor?.email || undefined,
          recipientPhone: selectedVendor?.phone || undefined,
          amountLabel: finalAmount,
          statusLabel: 'Open',
          dateLabel: poDate,
        },
      });
      onClose();
      await onCreated?.(po);
    } catch (err: any) {
      setError(err?.message || 'Failed to create purchase order');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      beforeClose={beforeClose}
      size="4xl"
      titleId="po-modal-title"
      className="max-w-[1040px]"
    >
      <ModalHeader
        title="Create Purchase Order"
        subtitle="Issue a formal purchase order to a supplier"
        icon={<FilePlus className="h-4 w-4" />}
        tone="brand"
        onClose={() => {
          void (async () => {
            if (await beforeClose()) onClose();
          })();
        }}
        titleId="po-modal-title"
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto min-[900px]:flex-row min-[900px]:overflow-hidden">
        {/* Left Sidebar — matches NewInvoiceModal */}
        <aside className="space-y-5 border-b border-slate-200 bg-slate-50/70 p-4 min-[600px]:p-5 text-body dark:border-white/[0.08] dark:bg-slate-900/50 min-[900px]:min-h-0 min-[900px]:w-[290px] min-[900px]:shrink-0 min-[900px]:overflow-y-auto min-[900px]:border-b-0 min-[900px]:border-r">
          {/* Supplier section */}
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 text-2xs font-bold uppercase tracking-[0.1em] text-brand-600 dark:text-brand-400">
              <span>Supplier</span>
              <span className="h-px flex-1 bg-slate-200 dark:bg-white/[0.08]" />
            </div>
            <div>
              <label
                className="mb-1.5 block text-2xs font-medium text-slate-600 dark:text-slate-300"
                htmlFor="po-vendor"
              >
                Order from <span className="text-rose-600 dark:text-rose-400">*</span>
              </label>
              <select
                id="po-vendor"
                value={vendorId}
                onChange={e => setVendorId(e.target.value)}
                className="app-input"
                required
                disabled={loading}
              >
                {vendors.length === 0 && <option value="">No suppliers</option>}
                {vendors.map(v => (
                  <option key={v.id} value={v.id}>
                    {v.companyName}
                    {v.status && v.status !== 'active' ? ` (${v.status.replace('_', ' ')})` : ''}
                  </option>
                ))}
              </select>
            </div>

            {selectedVendor && (
              <div className="surface border-l-[3px] border-l-brand-600 p-3.5 text-caption">
                <div className="flex items-start justify-between gap-2">
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {selectedVendor.companyName}
                  </div>
                  {selectedVendor.status && selectedVendor.status !== 'active' && (
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-2xs font-semibold uppercase ${
                        vendorNotOrderable
                          ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                      }`}
                    >
                      {selectedVendor.status.replace('_', ' ')}
                    </span>
                  )}
                </div>
                {selectedVendor.phone && (
                  <div className="mt-0.5 text-slate-500 dark:text-slate-400">{selectedVendor.phone}</div>
                )}
                {selectedVendor.email && (
                  <div className="truncate text-2xs text-slate-500 dark:text-slate-400">
                    {selectedVendor.email}
                  </div>
                )}
                <div className="mt-2.5 flex items-center justify-between border-t border-dashed border-slate-200 pt-2 text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
                  <span>Payables balance</span>
                  <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                    {fmt(selectedVendor.balance || 0)}
                  </span>
                </div>
                {selectedVendor.terms && (
                  <div className="mt-1 flex items-center justify-between text-2xs text-slate-500 dark:text-slate-400">
                    <span>Terms</span>
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      {selectedVendor.terms}
                    </span>
                  </div>
                )}
              </div>
            )}

            {vendors.length === 0 && !loading && (
              <div className="space-y-1.5">
                <p className="text-caption text-slate-500 dark:text-slate-400">Add a supplier first.</p>
                {onNewVendor && (
                  <Button variant="secondary" size="sm" onClick={onNewVendor}>
                    New supplier
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* Order details section */}
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-2xs font-bold uppercase tracking-[0.1em] text-brand-600 dark:text-brand-400">
              <span>Order details</span>
              <span className="h-px flex-1 bg-slate-200 dark:bg-white/[0.08]" />
            </div>
            <div>
              <label
                className="mb-1.5 block text-2xs font-medium text-slate-600 dark:text-slate-300"
                htmlFor="po-number"
              >
                PO number
              </label>
              <input
                id="po-number"
                value={poNumber}
                readOnly
                placeholder="Auto-generated"
                className="app-input cursor-default bg-slate-50 font-mono font-semibold text-brand-700 dark:bg-slate-800/60 dark:text-brand-300"
              />
              <p className="mt-1 text-2xs text-slate-500 dark:text-slate-400">
                Auto-generated number:{' '}
                <span className="font-mono font-bold text-slate-700 dark:text-slate-200">
                  {poNumber || 'Fetching…'}
                </span>
              </p>
            </div>
            <div>
              <label
                className="mb-1.5 block text-2xs font-medium text-slate-600 dark:text-slate-300"
                htmlFor="po-date"
              >
                Order date <span className="text-rose-600 dark:text-rose-400">*</span>
              </label>
              <input
                id="po-date"
                type="date"
                value={poDate}
                onChange={e => setPoDate(e.target.value)}
                className="app-input font-mono"
                required
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label
                  className="mb-1.5 block text-2xs font-medium text-slate-600 dark:text-slate-300"
                  htmlFor="po-lead-time"
                >
                  Lead time
                </label>
                <select
                  id="po-lead-time"
                  value={leadTime}
                  onChange={e => setLeadTime(e.target.value)}
                  className="app-input"
                >
                  {LEAD_TIME_OPTIONS.map(o => (
                    <option key={o.label} value={o.label}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  className="mb-1.5 block text-2xs font-medium text-slate-600 dark:text-slate-300"
                  htmlFor="po-expected"
                >
                  Expected date
                </label>
                <input
                  id="po-expected"
                  type="date"
                  value={expectedDate}
                  onChange={e => {
                    setExpectedDate(e.target.value);
                    setLeadTime('Custom');
                  }}
                  className="app-input font-mono"
                />
              </div>
            </div>
            <div>
              <label
                className="mb-1.5 block text-2xs font-medium text-slate-600 dark:text-slate-300"
                htmlFor="po-ship-to"
              >
                Ship to / Delivery location
              </label>
              <input
                id="po-ship-to"
                type="text"
                value={shipTo}
                onChange={e => setShipTo(e.target.value)}
                placeholder="Warehouse or press room address"
                className="app-input"
              />
            </div>
          </div>

          {/* Notes section */}
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-2xs font-bold uppercase tracking-[0.1em] text-brand-600 dark:text-brand-400">
              <span>Notes</span>
              <span className="h-px flex-1 bg-slate-200 dark:bg-white/[0.08]" />
            </div>
            <textarea
              id="po-notes"
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={3}
              placeholder="Delivery instructions, packing, or terms note…"
              className="app-input resize-none py-2"
            />
          </div>
        </aside>

        {/* Right Main Section — matches NewInvoiceModal */}
        <section className="min-w-0 space-y-4 p-4 min-[600px]:p-6 min-[900px]:min-h-0 min-[900px]:flex-1 min-[900px]:overflow-y-auto">
          <div className="flex items-center gap-2 text-2xs font-bold uppercase tracking-[0.1em] text-brand-600 dark:text-brand-400">
            <span>Line items</span>
            <span className="h-px flex-1 bg-slate-200 dark:bg-white/[0.08]" />
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={addCustomLine}
              className="inline-flex h-[34px] items-center gap-[7px] rounded-full border border-slate-200 bg-white px-[13px] text-body font-medium text-slate-900 transition-colors hover:border-brand-600 hover:bg-brand-50 dark:border-white/10 dark:bg-slate-900 dark:text-white dark:hover:bg-brand-500/15"
            >
              <Plus className="h-3.5 w-3.5" /> Add Custom Line
            </button>
            {lowStockItems.length > 0 && (
              <button
                type="button"
                onClick={addLowStockLines}
                className="inline-flex h-[34px] items-center gap-[7px] rounded-full border border-amber-300 bg-amber-50 px-[13px] text-body font-medium text-amber-900 transition-colors hover:border-amber-500 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
              >
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                Add Low-Stock ({lowStockItems.length})
              </button>
            )}
          </div>

          <div className="relative z-20 grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
            <SearchDropdown
              label="Raw stock"
              placeholder="Paper, toner, ink…"
              items={rawMaterialCatalog.length > 0 ? rawMaterialCatalog : catalog}
              onPick={addItem}
              formatMoney={fmt}
            />
            <SearchDropdown
              label="Inventory"
              placeholder="Search stock items…"
              items={stockCatalog.length > 0 ? stockCatalog : catalog}
              onPick={addItem}
              formatMoney={fmt}
            />
            <SearchDropdown
              label="Services"
              placeholder="Search services / other…"
              items={serviceCatalog}
              onPick={addItem}
              formatMoney={fmt}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-slate-500 dark:text-slate-400">
            <div className="flex items-center gap-2.5">
              <span>
                On hand:{' '}
                <span className="font-mono font-medium text-slate-700 dark:text-slate-200">
                  {lastAdded?.onHand == null ? '—' : lastAdded.onHand}
                </span>
              </span>
              <span className="text-slate-300 dark:text-slate-700">|</span>
              <span>
                After receipt:{' '}
                <span className="font-mono font-medium text-brand-600 dark:text-brand-400">
                  {projectedAfterReceipt == null ? '—' : projectedAfterReceipt}
                </span>
              </span>
            </div>
            <label className="flex cursor-pointer items-center gap-1.5 text-2xs text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={showAccountColumn}
                onChange={e => setShowAccountColumn(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 accent-brand-600"
              />
              Assign GL account per line
            </label>
          </div>

          <div className="surface relative z-0 overflow-hidden">
            {isMobileLayout ? (
              <div className="divide-y divide-slate-200 dark:divide-white/[0.06]">
                {lines.map((line, idx) => (
                  <div key={line.id} className="space-y-2.5 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-2xs font-bold text-slate-500 dark:text-slate-400">
                        #{idx + 1} · {fmt((Number(line.quantity) || 0) * (Number(line.rate) || 0))}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeLine(line.id)}
                        aria-label={`Remove line ${idx + 1}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <input
                      value={line.description}
                      aria-label={`Description for line ${idx + 1}`}
                      onChange={e => updateLine(line.id, { description: e.target.value })}
                      placeholder="Item or purchase description"
                      className="app-input"
                    />
                    {line.purchaseUnit && line.usageUnit && ((line.conversionFactor || 1) > 1 || line.purchaseUnit !== line.usageUnit) && (
                      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        Ordering in {line.purchaseUnit} · Receives {((Number(line.quantity) || 0) * (line.conversionFactor || 1)).toLocaleString()} {line.usageUnit} (1 {line.purchaseUnit} = {line.conversionFactor} {line.usageUnit})
                      </div>
                    )}
                    {showAccountColumn && (
                      <select
                        aria-label={`GL account for line ${idx + 1}`}
                        value={line.accountId}
                        onChange={e => updateLine(line.id, { accountId: e.target.value })}
                        className="app-input text-2xs"
                      >
                        <option value="">Default account</option>
                        {expenseAndInventoryAccounts.map(a => (
                          <option key={a.id} value={a.id}>
                            {a.code} · {a.name}
                          </option>
                        ))}
                      </select>
                    )}
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="app-label !text-2xs">Qty</label>
                        <input
                          type="text"
                          inputMode="decimal"
                          pattern="[0-9]*[.]?[0-9]*"
                          aria-label={`Quantity for line ${idx + 1}`}
                          value={lineNumberDrafts[line.id]?.quantity ?? String(line.quantity)}
                          onChange={e => {
                            if (/^\d*(?:\.\d*)?$/.test(e.target.value)) {
                              setLineNumberDraft(line.id, 'quantity', e.target.value);
                            }
                          }}
                          onBlur={() => commitLineNumber(line.id, 'quantity', line.quantity)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') e.currentTarget.blur();
                          }}
                          className="app-input text-right font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="app-label !text-2xs">Unit Cost</label>
                        <input
                          type="text"
                          inputMode="decimal"
                          pattern="[0-9]*[.]?[0-9]*"
                          aria-label={`Unit cost for line ${idx + 1}`}
                          value={lineNumberDrafts[line.id]?.rate ?? String(line.rate)}
                          onChange={e => {
                            if (/^\d*(?:\.\d*)?$/.test(e.target.value)) {
                              setLineNumberDraft(line.id, 'rate', e.target.value);
                            }
                          }}
                          onBlur={() => commitLineNumber(line.id, 'rate', line.rate)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') e.currentTarget.blur();
                          }}
                          className="app-input text-right font-mono tabular-nums"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table min-w-[620px]">
                  <thead>
                    <tr>
                      <th className="w-11 text-center">SN</th>
                      <th>Description</th>
                      {showAccountColumn && <th className="w-44">GL Account</th>}
                      <th className="w-24 text-right numeric-cell">Qty</th>
                      <th className="w-28 text-right numeric-cell">Unit Cost</th>
                      <th className="w-32 text-right numeric-cell">Amount</th>
                      <th className="w-12" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line, idx) => (
                      <tr key={line.id}>
                        <td className="w-11 text-center font-mono tabular-nums text-slate-500">
                          {idx + 1}
                        </td>
                        <td>
                          <input
                            value={line.description}
                            aria-label={`Description for line ${idx + 1}`}
                            onChange={e => updateLine(line.id, { description: e.target.value })}
                            placeholder="Item or purchase description"
                            className="w-full rounded border-0 bg-transparent px-1.5 py-1 text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-brand-500 dark:text-slate-100"
                          />
                          {line.purchaseUnit && line.usageUnit && ((line.conversionFactor || 1) > 1 || line.purchaseUnit !== line.usageUnit) && (
                            <div className="px-1.5 pb-1 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              Ordering in {line.purchaseUnit} · Receives {((Number(line.quantity) || 0) * (line.conversionFactor || 1)).toLocaleString()} {line.usageUnit} (1 {line.purchaseUnit} = {line.conversionFactor} {line.usageUnit})
                            </div>
                          )}
                        </td>
                        {showAccountColumn && (
                          <td className="w-44">
                            <select
                              aria-label={`GL account for line ${idx + 1}`}
                              value={line.accountId}
                              onChange={e => updateLine(line.id, { accountId: e.target.value })}
                              className="w-full rounded border-0 bg-transparent px-1 py-1 text-2xs text-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 dark:text-slate-200"
                            >
                              <option value="">Default account</option>
                              {expenseAndInventoryAccounts.map(a => (
                                <option key={a.id} value={a.id}>
                                  {a.code} · {a.name}
                                </option>
                              ))}
                            </select>
                          </td>
                        )}
                        <td className="w-24 text-right numeric-cell">
                          <input
                            type="text"
                            inputMode="decimal"
                            pattern="[0-9]*[.]?[0-9]*"
                            aria-label={`Quantity for line ${idx + 1}`}
                            value={lineNumberDrafts[line.id]?.quantity ?? String(line.quantity)}
                            onChange={e => {
                              if (/^\d*(?:\.\d*)?$/.test(e.target.value)) {
                                setLineNumberDraft(line.id, 'quantity', e.target.value);
                              }
                            }}
                            onBlur={() => commitLineNumber(line.id, 'quantity', line.quantity)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') e.currentTarget.blur();
                            }}
                            className="w-full rounded border-0 bg-transparent px-0 py-1 text-right font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-1 focus:ring-brand-500 dark:text-slate-100"
                          />
                        </td>
                        <td className="w-28 text-right numeric-cell">
                          <input
                            type="text"
                            inputMode="decimal"
                            pattern="[0-9]*[.]?[0-9]*"
                            aria-label={`Unit cost for line ${idx + 1}`}
                            value={lineNumberDrafts[line.id]?.rate ?? String(line.rate)}
                            onChange={e => {
                              if (/^\d*(?:\.\d*)?$/.test(e.target.value)) {
                                setLineNumberDraft(line.id, 'rate', e.target.value);
                              }
                            }}
                            onBlur={() => commitLineNumber(line.id, 'rate', line.rate)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') e.currentTarget.blur();
                            }}
                            className="w-full rounded border-0 bg-transparent px-0 py-1 text-right font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-1 focus:ring-brand-500 dark:text-slate-100"
                          />
                        </td>
                        <td className="w-32 whitespace-nowrap text-right numeric-cell font-mono font-medium tabular-nums text-slate-900 dark:text-white">
                          {fmt((Number(line.quantity) || 0) * (Number(line.rate) || 0))}
                        </td>
                        <td className="text-center">
                          <button
                            type="button"
                            onClick={() => removeLine(line.id)}
                            aria-label={`Remove line ${idx + 1}`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {lines.length === 0 && (
              <div className="border-t border-slate-200/80 px-3 py-3 text-center text-caption text-slate-500 dark:border-white/[0.06] dark:text-slate-400">
                Search for raw stock or inventory above, or click Add Custom Line to start the purchase order
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="rounded-md bg-brand-50 px-2.5 py-1 font-mono text-2xs font-medium text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">
                {validLineCount} item{validLineCount === 1 ? '' : 's'}
              </span>
              <span className="rounded-md bg-brand-50 px-2.5 py-1 font-mono text-2xs font-medium text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">
                {Number(totalQty.toFixed(2))} qty
              </span>
            </div>
            <div className="text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500 dark:text-slate-400">
              SUBTOTAL{' '}
              <span className="ml-2 font-mono text-[16px] font-semibold tabular-nums text-slate-900 dark:text-white">
                {fmt(subtotal)}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 items-start gap-5 min-[768px]:grid-cols-[1fr_320px]">
            <div className="flex flex-col gap-3">
              <label className="flex cursor-pointer items-center gap-2 text-body text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={freightEnabled}
                  onChange={e => setFreightEnabled(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 accent-brand-600"
                />
                Freight / Other charges
              </label>
              {freightEnabled && (
                <div className="flex items-center gap-2.5">
                  <label htmlFor="po-freight" className="w-16 text-caption text-slate-500 dark:text-slate-400">
                    Amount
                  </label>
                  <input
                    id="po-freight"
                    type="number"
                    min={0}
                    step="0.01"
                    value={freightAmount}
                    onChange={e => setFreightAmount(e.target.value)}
                    placeholder="0.00"
                    className="app-input w-28 text-right font-mono tabular-nums"
                  />
                </div>
              )}

              <div className="flex items-center gap-2.5">
                <span className="w-16 text-caption text-slate-500 dark:text-slate-400">Discount</span>
                <div className="seg" role="group" aria-label="Discount type">
                  {(['K', '%'] as const).map(m => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={discountMode === m}
                      onClick={() => setDiscountMode(m)}
                      className={discountMode === m ? 'on' : ''}
                    >
                      {m}
                    </button>
                  ))}
                </div>
                <input
                  id="po-discount"
                  type="number"
                  min={0}
                  step="0.01"
                  aria-label="Discount value"
                  value={discountValue}
                  onChange={e => setDiscountValue(e.target.value)}
                  placeholder="0.00"
                  className="app-input w-28 text-right font-mono tabular-nums"
                />
              </div>

              {vendorNotOrderable && selectedVendor && (
                <InlineAlert tone="error">
                  <strong className="font-semibold">Supplier unavailable.</strong>{' '}
                  {selectedVendor.companyName} is marked{' '}
                  <span className="font-semibold">{selectedVendor.status.replace('_', ' ')}</span> and cannot receive purchase orders.
                </InlineAlert>
              )}

              {vendorOnHold && selectedVendor && (
                <InlineAlert tone="warning">
                  <strong className="font-semibold">Supplier on hold.</strong>{' '}
                  Verify approval before releasing this purchase order to {selectedVendor.companyName}.
                </InlineAlert>
              )}
            </div>

            <div className="modal-paper space-y-2 p-3.5 text-caption">
              <div className="modal-section-title">
                <span>Order summary</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Supplier</span>
                <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                  {selectedVendor?.companyName || '—'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Expected delivery</span>
                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                  {expectedDate || '—'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Stock / Non-stock</span>
                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                  {stockedLineCount} / {nonStockLineCount}
                </span>
              </div>
              {discountAmount > 0 && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">
                    Discount{discountMode === '%' ? ` (${rawDiscount}%)` : ''}
                  </span>
                  <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                    -{fmt(discountAmount)}
                  </span>
                </div>
              )}
              {freightValue > 0 && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Freight / Charges</span>
                  <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                    {fmt(freightValue)}
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-2 border-t border-slate-200 pt-2 font-semibold dark:border-white/[0.08]">
                <span className="text-slate-600 dark:text-slate-300">Order Total</span>
                <span className="font-mono text-[15px] tabular-nums text-brand-600 dark:text-brand-400">
                  {fmt(total)}
                </span>
              </div>
              <p className="flex items-start gap-1.5 pt-1 text-2xs text-slate-500 dark:text-slate-400">
                <FileText className="mt-0.5 h-3 w-3 shrink-0" />
                Issued as an open Purchase Order. No GL posting occurs until goods are received or billed.
              </p>
            </div>
          </div>
        </section>
      </div>

      {error && (
        <div
          role="alert"
          aria-live="assertive"
          className="border-t border-rose-200 bg-rose-50 px-5 py-2 text-caption text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300"
        >
          {error}
        </div>
      )}

      <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 min-[600px]:px-[22px] py-3.5 dark:border-white/10">
        <span className="modal-status">
          {loading
            ? 'Loading suppliers & items…'
            : `${fmt(total)} · ${selectedVendor?.companyName || 'No supplier selected'}`}
        </span>
        <div className="flex w-full min-[600px]:w-auto items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              void (async () => {
                if (await beforeClose()) onClose();
              })();
            }}
            className="btn btn-secondary modal-btn-secondary flex-1 min-[600px]:flex-initial"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={submitting || !canSave}
            className="btn modal-btn-primary flex-1 min-[600px]:flex-initial"
          >
            {submitting ? 'Saving PO…' : 'Save Purchase Order'}
          </button>
        </div>
      </footer>
    </ModalShell>
  );
};
