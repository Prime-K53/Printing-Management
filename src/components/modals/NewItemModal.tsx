import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { commercialApi } from '../../services/commercialApi';
import { BomComponent, InventoryItem, ItemType, ItemVariant } from '../../types/accounting';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { Info, Layers, Loader2, Package, Plus, Save, Tags, Trash2, X } from 'lucide-react';

export interface NewItemModalProps {
  /** When set, the modal edits this item instead of creating a new one. */
  editItem?: InventoryItem | null;
  onClose?: () => void;
  onSuccess?: (message: string) => void;
}

export const NewItemModal: React.FC<NewItemModalProps> = ({ editItem = null, onClose, onSuccess }) => {
  const {
    isNewItemOpen,
    setIsNewItemOpen,
    inventoryItems,
    accounts,
    companyProfile,
    getRawUsageUnitCost,
    computeBomUnitCost,
    triggerShortcutNotice,
  } = useAccounting();
  const { hasPermission } = useAuth();
  const canWriteInventory = hasPermission('inventory:write');
  const currency = companyProfile.currency || 'K';
  const currencySymbol = getCurrencySymbol(currency);
  const isEdit = !!editItem;
  const open = isNewItemOpen || isEdit;

  const rawMaterials = useMemo(
    () => inventoryItems.filter(i => i.type === 'raw_material'),
    [inventoryItems]
  );

  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [type, setType] = useState<ItemType>('printed_product');
  const [description, setDescription] = useState('');
  const [cost, setCost] = useState<number>(45.0);
  const [salesPrice, setSalesPrice] = useState<number>(100.0);
  const [onHand, setOnHand] = useState<number>(25);
  const [reorderPoint, setReorderPoint] = useState<number>(10);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Stock-managed toggle (mandatory for raw_material & stationery, opt-in for manufactured printed_product)
  const [isStockManaged, setIsStockManaged] = useState(false);

  // Bulk purchase -> retail / usage unit conversion (raw_material & stationery)
  const [purchaseUnit, setPurchaseUnit] = useState('Ream');
  const [usageUnit, setUsageUnit] = useState('Sheet');
  const [conversionFactor, setConversionFactor] = useState<number>(500);
  const [costBasis, setCostBasis] = useState<'purchase' | 'usage'>('purchase');
  const [onHandUnit, setOnHandUnit] = useState<'purchase' | 'inventory'>('purchase');

  // BOM components (for printed_product AND printing_service)
  const [bomLines, setBomLines] = useState<BomComponent[]>(() =>
    rawMaterials[0] ? [{ rawMaterialId: rawMaterials[0].id, quantityPerUnit: 1 }] : []
  );

  // Variants (for stationery AND printed_product)
  const [variants, setVariants] = useState<ItemVariant[]>([]);
  const [expandedVariantIdx, setExpandedVariantIdx] = useState<number | null>(null);

  // Live preview of the next auto-generated SKU. Always re-fetched on open
  // and whenever the item category changes; SKU is never entered manually.
  const lastSkuPreview = useRef('');
  useEffect(() => {
    if (!open || isEdit) return;
    let cancelled = false;
    setSku('');
    Promise.resolve(commercialApi.getNextNumber?.('sku', { itemType: type }))
      .then(n => {
        if (cancelled) return;
        const nextSku = n || '';
        lastSkuPreview.current = nextSku;
        setSku(nextSku);
      })
      .catch(() => {
        if (!cancelled) setSku('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, type, isEdit]);

  const assetAccounts = accounts.filter(a => a.type === 'Inventory' || a.type === 'OtherCurrentAsset');
  const cogsAccounts = accounts.filter(a => a.type === 'CostOfGoodsSold');
  const incomeAccounts = accounts.filter(a => a.type === 'Income');

  const [assetAccountId] = useState(assetAccounts[0]?.id || 'acc-1300');
  const [cogsAccountId, setCogsAccountId] = useState(cogsAccounts[0]?.id || 'acc-5010');
  const [incomeAccountId, setIncomeAccountId] = useState(incomeAccounts[0]?.id || 'acc-4010');

  // Edit mode: prefill every field from the item being edited.
  useEffect(() => {
    if (!editItem) return;
    setType(editItem.type as ItemType);
    setIsStockManaged(
      Boolean(
        editItem.isStockManaged ??
          (editItem.type === 'raw_material' || editItem.type === 'stationery')
      )
    );
    setSku(editItem.sku);
    setName(editItem.name);
    setDescription(editItem.description || '');
    const conv = Number(editItem.conversionFactor ?? 1) || 1;
    const isRawEdit = editItem.type === 'raw_material';
    const isStationeryEdit = editItem.type === 'stationery';
    const hasPurchaseConversion =
      isStationeryEdit &&
      (conv > 1 ||
        (Boolean(editItem.purchaseUnit) &&
          Boolean(editItem.usageUnit) &&
          editItem.purchaseUnit !== editItem.usageUnit));
    const initialCost = isRawEdit
      ? editItem.purchaseUnitCost ??
        (editItem.usageUnitCost != null ? editItem.usageUnitCost * conv : Number(editItem.cost ?? 0))
      : hasPurchaseConversion && editItem.purchaseUnitCost != null && editItem.purchaseUnitCost > 0
      ? Number(editItem.purchaseUnitCost)
      : Number(editItem.usageUnitCost ?? editItem.cost ?? 0);
    setCost(initialCost);
    setCostBasis(
      isRawEdit || (hasPurchaseConversion && (editItem.purchaseUnitCost ?? 0) > 0)
        ? 'purchase'
        : 'usage'
    );
    setOnHandUnit(isRawEdit ? 'purchase' : 'inventory');
    setSalesPrice(Number(editItem.salesPrice ?? 0));
    setOnHand(
      isRawEdit
        ? Number(editItem.onHandPurchaseEquivalent ?? (Number(editItem.onHand ?? 0) / conv))
        : Number(editItem.onHand ?? 0)
    );
    setReorderPoint(Number(editItem.reorderPoint ?? 0));
    setPurchaseUnit(editItem.purchaseUnit || (isRawEdit ? 'Ream' : isStationeryEdit ? 'Box' : 'Unit'));
    setUsageUnit(editItem.usageUnit || (isRawEdit ? 'Sheet' : isStationeryEdit ? 'Piece' : 'Unit'));
    setConversionFactor(conv);
    setBomLines(editItem.bomLines ? [...editItem.bomLines] : []);
    setVariants(editItem.variants ? editItem.variants.map(v => ({ ...v, bomLines: v.bomLines ? [...v.bomLines] : undefined })) : []);
    setExpandedVariantIdx(null);
    if (editItem.cogsAccountId) setCogsAccountId(String(editItem.cogsAccountId));
    if (editItem.incomeAccountId) setIncomeAccountId(String(editItem.incomeAccountId));
    setErrorMsg(null);
  }, [editItem]);

  if (!open) return null;

  const isStocked =
    type === 'raw_material' ||
    type === 'stationery' ||
    (type === 'printed_product' && isStockManaged);
  const supportsUnitConversion = type === 'raw_material' || type === 'stationery';
  const isInvoiceable = type !== 'raw_material';
  const supportsBom = type === 'printed_product' || type === 'printing_service';
  const supportsVariants = type === 'stationery' || type === 'printed_product';

  const safeConv = conversionFactor > 0 ? conversionFactor : 1;
  const bomUnitCost = supportsBom ? computeBomUnitCost(bomLines) : cost;
  const effectiveRetailOrUsageCost =
    type === 'raw_material'
      ? cost / safeConv
      : type === 'stationery'
      ? costBasis === 'purchase'
        ? cost / safeConv
        : cost
      : supportsBom && bomLines.length > 0
      ? bomUnitCost
      : cost;
  const effectivePurchaseCost =
    type === 'raw_material'
      ? cost
      : type === 'stationery'
      ? costBasis === 'purchase'
        ? cost
        : cost * safeConv
      : cost;
  const effectiveUnitCost =
    supportsBom && bomLines.length > 0 ? bomUnitCost : effectiveRetailOrUsageCost;
  const unitProfit = salesPrice - effectiveUnitCost;
  const unitMarginPct = salesPrice > 0 ? (unitProfit / salesPrice) * 100 : 0;

  const handleCategoryChange = (nextType: ItemType) => {
    setType(nextType);
    setExpandedVariantIdx(null);
    if (!isEdit) {
      if (nextType === 'raw_material') {
        setPurchaseUnit('Ream');
        setUsageUnit('Sheet');
        setConversionFactor(500);
        setCostBasis('purchase');
        setOnHandUnit('purchase');
      } else if (nextType === 'stationery') {
        setPurchaseUnit('Box');
        setUsageUnit('Piece');
        setConversionFactor(1);
        setCostBasis('usage');
        setOnHandUnit('inventory');
      } else {
        setPurchaseUnit('Unit');
        setUsageUnit('Unit');
        setConversionFactor(1);
        setCostBasis('usage');
        setOnHandUnit('inventory');
      }
    }
  };

  const handleAddBomRow = () => {
    if (rawMaterials.length === 0) return;
    setBomLines(prev => [
      ...prev,
      { rawMaterialId: rawMaterials[0].id, quantityPerUnit: 1 },
    ]);
  };

  const handleUpdateBomRow = (index: number, field: keyof BomComponent, value: string | number) => {
    setBomLines(prev =>
      prev.map((row, idx) => (idx === index ? { ...row, [field]: value } : row))
    );
  };

  const handleRemoveBomRow = (index: number) => {
    setBomLines(prev => prev.filter((_, idx) => idx !== index));
  };

  const getVariantUnitCost = (v: ItemVariant) => {
    if (type === 'printed_product') {
      if (v.bomLines && v.bomLines.length > 0) return computeBomUnitCost(v.bomLines);
      if (bomLines.length > 0) return bomUnitCost;
      return Number(v.cost ?? 0);
    }
    return Number(v.cost ?? 0);
  };

  const handleAddVariant = () => {
    const idx = variants.length + 1;
    const starterBom =
      type === 'printed_product'
        ? bomLines.length > 0
          ? bomLines.map(b => ({ ...b }))
          : rawMaterials[0]
          ? [{ rawMaterialId: rawMaterials[0].id, quantityPerUnit: 1 }]
          : []
        : undefined;
    setVariants(prev => [
      ...prev,
      {
        id: `var-${Date.now()}-${idx}`,
        name: type === 'printed_product' ? `Edition ${idx}` : `Variant ${idx}`,
        sku: `${sku || 'SKU'}-V${idx}`,
        cost:
          type === 'printed_product'
            ? starterBom && starterBom.length > 0
              ? computeBomUnitCost(starterBom)
              : bomUnitCost
            : effectiveRetailOrUsageCost,
        salesPrice,
        onHand: type === 'stationery' ? 20 : 0,
        reorderPoint: type === 'stationery' ? 5 : 0,
        bomLines: starterBom,
      },
    ]);
    if (type === 'printed_product') {
      setExpandedVariantIdx(variants.length);
    }
  };

  const handleUpdateVariant = (index: number, updates: Partial<ItemVariant>) => {
    setVariants(prev =>
      prev.map((v, i) => (i === index ? { ...v, ...updates } : v))
    );
  };

  const handleAddVariantBomRow = (variantIdx: number) => {
    if (rawMaterials.length === 0) return;
    setVariants(prev =>
      prev.map((v, i) =>
        i === variantIdx
          ? {
              ...v,
              bomLines: [
                ...(v.bomLines || []),
                { rawMaterialId: rawMaterials[0].id, quantityPerUnit: 1 },
              ],
            }
          : v
      )
    );
  };

  const handleUpdateVariantBomRow = (
    variantIdx: number,
    bomIdx: number,
    field: keyof BomComponent,
    value: string | number
  ) => {
    setVariants(prev =>
      prev.map((v, i) => {
        if (i !== variantIdx) return v;
        const nextLines = (v.bomLines || []).map((row, j) =>
          j === bomIdx ? { ...row, [field]: value } : row
        );
        return {
          ...v,
          bomLines: nextLines,
          cost: computeBomUnitCost(nextLines),
        };
      })
    );
  };

  const handleRemoveVariantBomRow = (variantIdx: number, bomIdx: number) => {
    setVariants(prev =>
      prev.map((v, i) => {
        if (i !== variantIdx) return v;
        const nextLines = (v.bomLines || []).filter((_, j) => j !== bomIdx);
        return {
          ...v,
          bomLines: nextLines,
          cost: nextLines.length > 0 ? computeBomUnitCost(nextLines) : bomUnitCost,
        };
      })
    );
  };

  const handleCopyBaseBomToVariant = (variantIdx: number) => {
    const copied = bomLines.map(b => ({ ...b }));
    setVariants(prev =>
      prev.map((v, i) =>
        i === variantIdx
          ? {
              ...v,
              bomLines: copied,
              cost: copied.length > 0 ? computeBomUnitCost(copied) : 0,
            }
          : v
      )
    );
  };

  const handleRemoveVariant = (index: number) => {
    setVariants(prev => prev.filter((_, i) => i !== index));
    setExpandedVariantIdx(prev => (prev === index ? null : prev != null && prev > index ? prev - 1 : prev));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name) return;
    const hasAnyVariantBom = variants.some(v => (v.bomLines?.length ?? 0) > 0);
    if (type === 'printed_product' && bomLines.length === 0 && variants.length === 0) return;
    if (type === 'printed_product' && variants.length > 0 && bomLines.length === 0 && !hasAnyVariantBom) {
      setErrorMsg('Configure raw material BOM inputs on the base product or on at least one variant.');
      return;
    }
    if (!canWriteInventory) {
      setErrorMsg('Your role cannot create catalog items (inventory:write).');
      return;
    }

    if (supportsUnitConversion && !(conversionFactor > 0)) {
      setErrorMsg('Conversion factor must be greater than zero.');
      return;
    }

    const mappedVariantsPayload = (type === 'stationery' || type === 'printed_product')
      ? variants.map(v => {
          const parsedId = Number(v.id);
          return {
            ...(Number.isInteger(parsedId) && parsedId > 0 ? { id: parsedId } : {}),
            sku: v.sku,
            name: v.name,
            unitCost: type === 'printed_product' ? getVariantUnitCost(v) : (Number(v.cost) || 0),
            salesPrice: Number(v.salesPrice) || 0,
            onHand: type === 'stationery' ? (Number(v.onHand) || 0) : 0,
            reorderPoint: type === 'stationery' ? (Number(v.reorderPoint) || 0) : 0,
            bomLines:
              type === 'printed_product' && v.bomLines && v.bomLines.length > 0
                ? v.bomLines.map(l => ({
                    rawMaterialItemId: Number(l.rawMaterialId),
                    quantityPerUnit: l.quantityPerUnit,
                  }))
                : undefined,
          };
        })
      : undefined;

    if (isEdit && editItem) {
      setSubmitting(true);
      setErrorMsg(null);
      try {
        const backendId = Number(editItem.id);
        if (!Number.isInteger(backendId) || backendId <= 0) {
          throw new Error('This item is not linked to a server record yet, so it cannot be updated.');
        }
        const cid = Number(cogsAccountId);
        const iid = Number(incomeAccountId);
        await commercialApi.updateInventoryItem(backendId, {
          sku: sku.trim(),
          name: name.trim(),
          description: description.trim() || null,
          isStockManaged: isStocked,
          reorderPoint: isStocked ? reorderPoint : 0,
          unitCost: type === 'stationery' && costBasis === 'usage' ? effectiveRetailOrUsageCost : undefined,
          purchaseUnitCost:
            supportsUnitConversion && costBasis === 'purchase'
              ? effectivePurchaseCost
              : undefined,
          costBasis: supportsUnitConversion ? costBasis : undefined,
          salesPrice: isInvoiceable ? salesPrice : 0,
          purchaseUnit: supportsUnitConversion ? purchaseUnit : undefined,
          usageUnit: supportsUnitConversion ? usageUnit : undefined,
          conversionFactor: supportsUnitConversion ? conversionFactor : undefined,
          cogsAccountId: Number.isFinite(cid) && cid > 0 ? cid : undefined,
          incomeAccountId: Number.isFinite(iid) && iid > 0 ? iid : undefined,
        });
        if (supportsBom) {
          await commercialApi.setInventoryItemBom(
            backendId,
            bomLines.map(l => ({ rawMaterialItemId: Number(l.rawMaterialId), quantityPerUnit: l.quantityPerUnit }))
          );
        }
        if ((type === 'stationery' || type === 'printed_product') && mappedVariantsPayload) {
          await commercialApi.setInventoryItemVariants(backendId, mappedVariantsPayload);
        }
        const msg = `Updated ${sku.trim()} — ${name.trim()}`;
        triggerShortcutNotice(msg);
        onSuccess?.(msg);
        onClose?.();
        setIsNewItemOpen(false);
      } catch (err: any) {
        const message = err?.message || 'Failed to update the catalog item';
        setErrorMsg(message);
        triggerShortcutNotice(message, 'error');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const assetId = assetAccountId ? Number(assetAccountId) : null;
      const cogsId = cogsAccountId ? Number(cogsAccountId) : null;
      const incomeId = incomeAccountId ? Number(incomeAccountId) : null;

      const created = await commercialApi.createInventoryItem({
        name: name.trim(),
        sku: sku.trim(),
        autoGenerateSku: true,
        itemType: type,
        isStockManaged: isStocked,
        description,
        unitCost:
          type === 'raw_material'
            ? undefined
            : type === 'stationery' && costBasis === 'purchase'
            ? undefined
            : effectiveUnitCost,
        purchaseUnitCost:
          supportsUnitConversion && costBasis === 'purchase'
            ? effectivePurchaseCost
            : undefined,
        costBasis: supportsUnitConversion ? costBasis : undefined,
        salesPrice: isInvoiceable ? salesPrice : 0,
        onHand: isStocked ? onHand : 0,
        quantityUnit: type === 'raw_material' ? 'purchase' : type === 'stationery' ? onHandUnit : 'inventory',
        reorderPoint: isStocked ? reorderPoint : 0,
        reorderPointUnit: 'inventory',
        purchaseUnit: supportsUnitConversion ? purchaseUnit : 'Unit',
        usageUnit: supportsUnitConversion ? usageUnit : 'Unit',
        conversionFactor: supportsUnitConversion ? conversionFactor : 1,
        assetAccountId: assetId && assetId > 0 ? assetId : undefined,
        cogsAccountId: cogsId && cogsId > 0 ? cogsId : undefined,
        incomeAccountId: incomeId && incomeId > 0 ? incomeId : undefined,
        bomLines:
          (type === 'printed_product' || type === 'printing_service') && bomLines.length > 0
            ? bomLines.map(l => ({ rawMaterialItemId: Number(l.rawMaterialId), quantityPerUnit: l.quantityPerUnit }))
            : undefined,
        variants: mappedVariantsPayload && mappedVariantsPayload.length > 0 ? mappedVariantsPayload : undefined,
      });

      triggerShortcutNotice(`Created catalog item ${created.sku} (${created.name})`);
      setName('');
      setSku('');
      setDescription('');
      setVariants([]);
      setExpandedVariantIdx(null);
      setIsNewItemOpen(false);
    } catch (err: any) {
      const message = err?.message || 'Failed to create the catalog item';
      setErrorMsg(message);
      triggerShortcutNotice(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-item-title"
        className="modal-themed flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900"
      >
        <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
          <div className="flex min-w-0 items-start gap-3">
            <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
              <Package className="h-5 w-5" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <h2 id="new-item-title" className="text-[22px] leading-tight tracking-[0.2px]">
                {isEdit ? 'Edit Catalog Item' : 'New Catalog Item'}
              </h2>
              <p className="mt-0.5 text-caption leading-relaxed opacity-80">
                {isEdit
                  ? `Update ${editItem?.sku || 'this item'} — all fields are editable except category`
                  : 'Add a product, raw material or printing service to the catalog'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setIsNewItemOpen(false);
              onClose?.();
            }}
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-white transition-colors"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-body">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="app-label" htmlFor="item-category">Item category</label>
              <select
                id="item-category"
                value={type}
                onChange={e => handleCategoryChange(e.target.value as ItemType)}
                className="app-input"
                disabled={isEdit}
              >
                <option value="raw_material">Raw material (unit conversion · internal only)</option>
                <option value="printed_product">Printed product (no stock · BOM and variants)</option>
                <option value="stationery">Stationery item (stocked · bulk to retail units · variants)</option>
                <option value="printing_service">Printing service (BOM costing · manual price)</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="app-label" htmlFor="item-sku">SKU / item code</label>
              <input
                id="item-sku"
                type="text"
                value={sku}
                readOnly
                placeholder="Auto-generated by numbering system"
                className="app-input font-mono font-semibold text-brand-700 dark:text-brand-300 bg-slate-50 dark:bg-slate-800/60 cursor-default"
              />
              <p className="text-2xs text-slate-600 dark:text-slate-400">
                {sku ? (
                  <>
                    Auto-generated SKU: <span className="font-mono font-bold text-slate-700 dark:text-slate-200">{sku}</span>
                  </>
                ) : (
                  'SKU is automatically generated by the numbering system.'
                )}
              </p>
            </div>
          </div>

          <div className="modal-paper flex items-start gap-2 p-3 text-2xs text-slate-600 dark:text-slate-500">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-700 dark:text-brand-600" />
            <span>
              {type === 'raw_material' &&
                'Raw materials are bought in bulk units (reams/cartridges), converted into usage units, and tracked across perpetual FIFO lots. Internal use only.'}
              {type === 'printed_product' &&
                (isStockManaged
                  ? 'Stock-managed manufactured goods track finished-goods FIFO lots created from production completions and are issued on FIFO cost when sold.'
                  : 'Made-to-order printed products hold zero stock. Advisory cost is driven by raw-material BOMs while actual job costing uses FIFO raw material lots.')}
              {type === 'stationery' &&
                'Stationery items can be purchased in bulk units (e.g. Box or Pack), stocked and sold individually in retail units with FIFO lot costing.'}
              {type === 'printing_service' &&
                'Non-stock printing services derive optional material estimates from raw materials while the selling price is entered manually.'}
            </span>
          </div>

          {type === 'printed_product' && (
            <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-white/10 dark:bg-white/[0.03]">
              <input
                type="checkbox"
                checked={isStockManaged}
                onChange={e => setIsStockManaged(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600"
              />
              <div>
                <div className="font-semibold text-slate-900 dark:text-white">
                  Hold in stock as FIFO finished goods
                </div>
                <div className="text-2xs text-slate-500 dark:text-slate-400">
                  Enable when this manufactured product is produced into finished-goods inventory lots before sale. Keep unchecked for made-to-order jobs.
                </div>
              </div>
            </label>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="app-label" htmlFor="item-name">Item name</label>
              <input
                id="item-name"
                type="text"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="e.g. Printed 24-page mock booklet pack"
                className="app-input"
                required
              />
            </div>
            <div className="space-y-1">
              <label className="app-label" htmlFor="item-description">Description</label>
              <input
                id="item-description"
                type="text"
                value={description}
                onChange={e => setDescription(e.target.value)}
                placeholder="Specifications or invoice line description"
                className="app-input"
              />
            </div>
          </div>

          {/* Unit Conversion Builder (Raw Materials & Stationery Bulk->Retail) */}
          {supportsUnitConversion && (
            <div className="modal-paper space-y-3 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="modal-section-title">
                  <span>{type === 'stationery' ? 'Bulk purchase → retail unit conversion' : 'Unit conversion'}</span>
                </div>
                {type === 'stationery' && (
                  <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-2xs dark:border-white/10 dark:bg-slate-900">
                    <button
                      type="button"
                      onClick={() => setCostBasis('usage')}
                      className={`rounded-md px-2 py-1 font-semibold transition-colors ${
                        costBasis === 'usage'
                          ? 'bg-brand-600 text-white'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                      }`}
                    >
                      Cost per retail ({usageUnit || 'Unit'})
                    </button>
                    <button
                      type="button"
                      onClick={() => setCostBasis('purchase')}
                      className={`rounded-md px-2 py-1 font-semibold transition-colors ${
                        costBasis === 'purchase'
                          ? 'bg-brand-600 text-white'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                      }`}
                    >
                      Cost per bulk ({purchaseUnit || 'Box'})
                    </button>
                  </div>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="app-label" htmlFor="item-purchase-unit">
                    {type === 'stationery' ? 'Bulk purchase unit' : 'Purchase unit'}
                  </label>
                  <input
                    id="item-purchase-unit"
                    type="text"
                    value={purchaseUnit}
                    onChange={e => setPurchaseUnit(e.target.value)}
                    placeholder={type === 'stationery' ? 'e.g. Box, Pack, Dozen' : 'e.g. Ream, Cartridge'}
                    className="app-input"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="app-label" htmlFor="item-usage-unit">
                    {type === 'stationery' ? 'Retail selling unit' : 'Usage unit'}
                  </label>
                  <input
                    id="item-usage-unit"
                    type="text"
                    value={usageUnit}
                    onChange={e => setUsageUnit(e.target.value)}
                    placeholder={type === 'stationery' ? 'e.g. Piece, Pen, Book' : 'e.g. Sheet, Impression'}
                    className="app-input"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="app-label" htmlFor="item-conversion-factor">
                    {usageUnit || 'Unit'}s per {purchaseUnit || 'purchase unit'}
                  </label>
                  <input
                    id="item-conversion-factor"
                    type="number"
                    min="0.0001"
                    step="0.0001"
                    value={conversionFactor}
                    onChange={e => setConversionFactor(parseFloat(e.target.value) || 0)}
                    className="app-input text-right font-mono tabular-nums"
                    required
                  />
                </div>
              </div>
              <div className="font-mono text-2xs font-semibold text-brand-700 dark:text-brand-600">
                1 {purchaseUnit || 'unit'} = {safeConv.toLocaleString()} {usageUnit || 'units'} ·{' '}
                {type === 'stationery' ? 'Retail unit cost' : `Cost per ${usageUnit || 'unit'}`} ={' '}
                {currencySymbol}
                {effectiveRetailOrUsageCost.toFixed(4)} / {usageUnit || 'unit'}
                {type === 'stationery' && safeConv > 1
                  ? ` · Bulk cost = ${currencySymbol}${effectivePurchaseCost.toFixed(2)} / ${purchaseUnit || 'unit'}`
                  : ''}
              </div>
            </div>
          )}

          {/* Cost & Manual Selling Price */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1">
              <label className="app-label" htmlFor="item-unit-cost">
                {supportsBom && bomLines.length > 0
                  ? `Driven BOM cost (${currencySymbol})`
                  : type === 'raw_material'
                  ? `Cost per ${purchaseUnit || 'unit'} (${currencySymbol})`
                  : type === 'stationery' && costBasis === 'purchase'
                  ? `Bulk cost per ${purchaseUnit || 'unit'} (${currencySymbol})`
                  : type === 'stationery'
                  ? `Retail cost per ${usageUnit || 'unit'} (${currencySymbol})`
                  : `Unit cost (${currencySymbol})`}
              </label>
              <input
                id="item-unit-cost"
                type="number"
                step="0.01"
                min="0"
                value={supportsBom && bomLines.length > 0 ? bomUnitCost : cost}
                onChange={e => setCost(parseFloat(e.target.value) || 0)}
                readOnly={supportsBom && bomLines.length > 0}
                className={`app-input text-right font-mono tabular-nums ${
                  supportsBom && bomLines.length > 0 ? 'cursor-not-allowed opacity-70' : ''
                }`}
                required
              />
            </div>

            {isInvoiceable ? (
              <>
                <div className="space-y-1">
                  <label className="app-label" htmlFor="item-selling-price">
                    {type === 'stationery'
                      ? `Retail price per ${usageUnit || 'unit'} (${currencySymbol})`
                      : `Manual selling price (${currencySymbol})`}
                  </label>
                  <input
                    id="item-selling-price"
                    type="number"
                    step="0.01"
                    min="0"
                    value={salesPrice}
                    onChange={e => setSalesPrice(parseFloat(e.target.value) || 0)}
                    className="app-input text-right font-mono font-semibold tabular-nums"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <span className="app-label">Unit profit and margin</span>
                  <div
                    className={`flex h-8 items-center justify-between rounded-[9px] border px-2.5 font-mono text-caption font-semibold tabular-nums ${
                      unitProfit >= 0
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300'
                        : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300'
                    }`}
                  >
                    <span>{formatCurrency(unitProfit, currency)}</span>
                    <span className="text-2xs">{Math.round(unitMarginPct) || 0}%</span>
                  </div>
                </div>
              </>
            ) : (
              <div className="sm:col-span-2 space-y-1">
                <span className="app-label">Customer invoicing</span>
                <div className="flex h-8 items-center rounded-[9px] border border-slate-200 bg-slate-50 px-2.5 text-2xs text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-500">
                  Disabled — internal raw material only
                </div>
              </div>
            )}
          </div>

          {/* Stock fields ONLY for raw_material and stationery (or stock-managed printed goods) */}
          {isStocked && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-white/[0.03]">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="app-label" htmlFor="item-initial-on-hand">
                    {isEdit ? 'Stock on hand' : 'Initial on hand'} (
                    {type === 'raw_material' || (type === 'stationery' && onHandUnit === 'purchase')
                      ? `${purchaseUnit || 'unit'}s`
                      : `${usageUnit || 'unit'}s`}
                    )
                  </label>
                  {!isEdit && type === 'stationery' && (safeConv > 1 || purchaseUnit !== usageUnit) && (
                    <select
                      aria-label="Opening stock unit"
                      value={onHandUnit}
                      onChange={e => setOnHandUnit(e.target.value as 'purchase' | 'inventory')}
                      className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-2xs font-semibold text-slate-700 dark:border-white/10 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <option value="inventory">{usageUnit || 'Piece'}s (retail)</option>
                      <option value="purchase">{purchaseUnit || 'Box'}s (bulk)</option>
                    </select>
                  )}
                </div>
                <input
                  id="item-initial-on-hand"
                  type="number"
                  min="0"
                  step="0.01"
                  value={onHand}
                  readOnly={isEdit}
                  onChange={e => setOnHand(parseFloat(e.target.value) || 0)}
                  className={`app-input text-right font-mono tabular-nums ${isEdit ? 'cursor-not-allowed opacity-70' : ''}`}
                />
                {(type === 'raw_material' || (type === 'stationery' && safeConv > 1)) && (
                  <div className="text-2xs font-mono text-slate-600 dark:text-slate-500">
                    {type === 'raw_material' || onHandUnit === 'purchase'
                      ? `= ${(onHand * safeConv).toLocaleString()} ${usageUnit || 'unit'}s in stock`
                      : `≈ ${(onHand / safeConv).toFixed(2)} ${purchaseUnit || 'unit'}s`}
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <label className="app-label" htmlFor="item-reorder-point">
                  Reorder alert point ({usageUnit || 'unit'}s)
                </label>
                <input
                  id="item-reorder-point"
                  type="number"
                  min="0"
                  step="1"
                  value={reorderPoint}
                  onChange={e => setReorderPoint(parseInt(e.target.value) || 0)}
                  className="app-input text-right font-mono tabular-nums"
                />
              </div>
            </div>
          )}

          {/* BOM Builder for Printed Products & Printing Services */}
          {supportsBom && (
            <div className="modal-paper space-y-3 p-3.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                  <Layers className="h-4 w-4 text-brand-700 dark:text-brand-600" />
                  <span>Bill of materials — consumed in raw-material usage units</span>
                </div>
                <button
                  type="button"
                  onClick={handleAddBomRow}
                  disabled={rawMaterials.length === 0}
                  className="btn btn-secondary !h-7 !px-2.5 !text-2xs"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add material</span>
                </button>
              </div>

              {rawMaterials.length === 0 ? (
                <div className="text-2xs font-medium text-rose-600 dark:text-rose-400">
                  Create at least one raw material item first to calculate BOM material cost.
                </div>
              ) : (
                <div className="space-y-2">
                  {bomLines.map((row, idx) => {
                    const rm = rawMaterials.find(r => r.id === row.rawMaterialId);
                    const usageUnitPrice = rm ? getRawUsageUnitCost(rm.id) : 0;
                    const lineCost = usageUnitPrice * row.quantityPerUnit;
                    return (
                      <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                        <div className="col-span-6">
                          <select
                            value={row.rawMaterialId}
                            onChange={e => handleUpdateBomRow(idx, 'rawMaterialId', e.target.value)}
                            className="app-input"
                            aria-label="Raw material"
                          >
                            {rawMaterials.map(mat => (
                              <option key={mat.id} value={mat.id}>
                                {mat.sku} · {mat.name} ({currencySymbol}{getRawUsageUnitCost(mat.id).toFixed(4)}/{mat.usageUnit || 'Unit'})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="col-span-3 flex min-w-0 items-center gap-1">
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            value={row.quantityPerUnit}
                            onChange={e =>
                              handleUpdateBomRow(idx, 'quantityPerUnit', parseFloat(e.target.value) || 0)
                            }
                            placeholder="Qty"
                            aria-label="Quantity per unit"
                            className="app-input min-w-0 flex-1 text-right font-mono tabular-nums"
                            required
                          />
                          <span className="shrink-0 whitespace-nowrap text-2xs text-slate-600 dark:text-slate-500">
                            {rm?.usageUnit || 'unit'}s
                          </span>
                        </div>
                        <div className="col-span-2 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                          {formatCurrency(lineCost, currency)}
                        </div>
                        <div className="col-span-1 text-right">
                          <button
                            type="button"
                            onClick={() => handleRemoveBomRow(idx)}
                            className="rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                            aria-label="Remove component"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  <div className="flex justify-between border-t border-dashed border-slate-200 pt-2 font-mono text-2xs font-semibold text-slate-900 dark:border-white/10 dark:text-white">
                    <span className="font-sans">Raw-material-driven unit cost</span>
                    <span className="tabular-nums text-brand-700 dark:text-brand-600">
                      {formatCurrency(bomUnitCost, currency)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Variants Builder for Stationery & Printed Products */}
          {supportsVariants && (
            <div className="modal-paper space-y-3 p-3.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                  <Tags className="h-4 w-4 text-brand-700 dark:text-brand-600" />
                  <span>Item variants (optional)</span>
                </div>
                <button
                  type="button"
                  onClick={handleAddVariant}
                  className="btn btn-secondary !h-7 !px-2.5 !text-2xs"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add variant</span>
                </button>
              </div>

              {variants.length === 0 ? (
                <div className="text-2xs text-slate-600 dark:text-slate-500">
                  No variants added yet. Add variants if this{' '}
                  {type === 'stationery'
                    ? 'stationery item'
                    : 'printed product comes in multiple page counts or editions (e.g. 20p / 30p / 50p), each with its own BOM'}.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {variants.map((v, idx) => {
                    const vCost = getVariantUnitCost(v);
                    const vBomCount = v.bomLines?.length ?? 0;
                    const isBomExpanded = type === 'printed_product' && expandedVariantIdx === idx;
                    return (
                      <div
                        key={v.id}
                        className="rounded-lg border border-slate-200 bg-white/80 p-2.5 dark:border-white/10 dark:bg-slate-900/40"
                      >
                        <div className="grid grid-cols-12 gap-2 items-center">
                          <div className="col-span-3 min-w-0">
                            <input
                              type="text"
                              value={v.name}
                              onChange={e => handleUpdateVariant(idx, { name: e.target.value })}
                              placeholder={type === 'printed_product' ? 'e.g. 20 Pages' : 'Variant name'}
                              aria-label="Variant name"
                              className="app-input"
                              required
                            />
                          </div>
                          <div className="col-span-2 min-w-0">
                            <input
                              type="text"
                              value={v.sku}
                              onChange={e => handleUpdateVariant(idx, { sku: e.target.value })}
                              placeholder="Variant SKU"
                              aria-label="Variant SKU"
                              className="app-input font-mono"
                              required
                            />
                          </div>
                          <div className="col-span-2 min-w-0">
                            <input
                              type="number"
                              step="0.01"
                              value={vCost}
                              readOnly={type === 'printed_product'}
                              onChange={e =>
                                handleUpdateVariant(idx, { cost: parseFloat(e.target.value) || 0 })
                              }
                              title="Unit cost"
                              placeholder="Cost"
                              aria-label="Variant unit cost"
                              className={`app-input text-right font-mono tabular-nums ${
                                type === 'printed_product' ? 'cursor-not-allowed opacity-75' : ''
                              }`}
                            />
                          </div>
                          <div className="col-span-2 min-w-0">
                            <input
                              type="number"
                              step="0.01"
                              value={v.salesPrice}
                              onChange={e =>
                                handleUpdateVariant(idx, {
                                  salesPrice: parseFloat(e.target.value) || 0,
                                })
                              }
                              title="Manual selling price"
                              placeholder="Price"
                              aria-label="Variant selling price"
                              className="app-input text-right font-mono font-semibold tabular-nums"
                            />
                          </div>
                          {type === 'stationery' ? (
                            <div className="col-span-2 min-w-0">
                              <input
                                type="number"
                                min="0"
                                value={v.onHand}
                                onChange={e =>
                                  handleUpdateVariant(idx, { onHand: parseFloat(e.target.value) || 0 })
                                }
                                title="Stock on hand"
                                aria-label="Variant stock on hand"
                                className="app-input px-1.5 text-right font-mono tabular-nums"
                              />
                            </div>
                          ) : (
                            <div className="col-span-2 text-right">
                              <button
                                type="button"
                                onClick={() => setExpandedVariantIdx(isBomExpanded ? null : idx)}
                                className={`rounded-md border px-2 py-1 text-2xs font-semibold transition-colors ${
                                  isBomExpanded
                                    ? 'border-brand-600 bg-brand-600 text-white'
                                    : 'border-slate-200 bg-white text-slate-700 hover:border-brand-500 dark:border-white/10 dark:bg-slate-800 dark:text-slate-200'
                                }`}
                                title="Configure material quantities for this variant"
                              >
                                BOM ({vBomCount})
                              </button>
                            </div>
                          )}
                          <div className="col-span-1 text-right">
                            <button
                              type="button"
                              onClick={() => handleRemoveVariant(idx)}
                              className="rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                              aria-label="Remove variant"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {isBomExpanded && (
                          <div className="mt-2.5 space-y-2 border-t border-dashed border-slate-200 pt-2.5 dark:border-white/10">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-2xs font-semibold text-slate-700 dark:text-slate-200">
                                Variant BOM — {v.name || v.sku} (consumed in usage units)
                              </span>
                              <div className="flex items-center gap-1.5">
                                {bomLines.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => handleCopyBaseBomToVariant(idx)}
                                    className="btn btn-secondary !h-6 !px-2 !text-[11px]"
                                  >
                                    Copy base BOM
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={rawMaterials.length === 0}
                                  onClick={() => handleAddVariantBomRow(idx)}
                                  className="btn btn-secondary !h-6 !px-2 !text-[11px]"
                                >
                                  <Plus className="h-3 w-3" />
                                  <span>Add material</span>
                                </button>
                              </div>
                            </div>
                            {(v.bomLines || []).length === 0 ? (
                              <div className="text-2xs text-slate-500 dark:text-slate-400">
                                No variant-specific materials set yet — falls back to base BOM unless materials are added above.
                              </div>
                            ) : (
                              <div className="space-y-1.5">
                                {(v.bomLines || []).map((row, bIdx) => {
                                  const rm = rawMaterials.find(r => r.id === row.rawMaterialId);
                                  const usagePrice = rm ? getRawUsageUnitCost(rm.id) : 0;
                                  return (
                                    <div key={bIdx} className="grid grid-cols-12 items-center gap-2">
                                      <div className="col-span-6">
                                        <select
                                          value={row.rawMaterialId}
                                          onChange={e =>
                                            handleUpdateVariantBomRow(idx, bIdx, 'rawMaterialId', e.target.value)
                                          }
                                          className="app-input"
                                          aria-label="Variant raw material"
                                        >
                                          {rawMaterials.map(mat => (
                                            <option key={mat.id} value={mat.id}>
                                              {mat.sku} · {mat.name} ({currencySymbol}{getRawUsageUnitCost(mat.id).toFixed(4)}/{mat.usageUnit || 'Unit'})
                                            </option>
                                          ))}
                                        </select>
                                      </div>
                                      <div className="col-span-3 flex min-w-0 items-center gap-1">
                                        <input
                                          type="number"
                                          step="0.01"
                                          min="0.01"
                                          value={row.quantityPerUnit}
                                          onChange={e =>
                                            handleUpdateVariantBomRow(
                                              idx,
                                              bIdx,
                                              'quantityPerUnit',
                                              parseFloat(e.target.value) || 0
                                            )
                                          }
                                          className="app-input min-w-0 flex-1 text-right font-mono tabular-nums"
                                          aria-label="Variant material quantity per unit"
                                        />
                                        <span className="shrink-0 whitespace-nowrap text-2xs text-slate-500">
                                          {rm?.usageUnit || 'unit'}s
                                        </span>
                                      </div>
                                      <div className="col-span-2 text-right font-mono text-2xs font-semibold tabular-nums text-slate-900 dark:text-white">
                                        {formatCurrency(usagePrice * row.quantityPerUnit, currency)}
                                      </div>
                                      <div className="col-span-1 text-right">
                                        <button
                                          type="button"
                                          onClick={() => handleRemoveVariantBomRow(idx, bIdx)}
                                          className="rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10"
                                          aria-label="Remove variant material"
                                        >
                                          <Trash2 className="h-3 w-3" />
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                                <div className="flex justify-between pt-1 text-2xs font-semibold text-slate-700 dark:text-slate-200">
                                  <span>Variant BOM unit cost</span>
                                  <span className="font-mono tabular-nums text-brand-700 dark:text-brand-300">
                                    {formatCurrency(vCost, currency)}
                                  </span>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="app-label" htmlFor="item-income-account">Income account</label>
              <select
                id="item-income-account"
                value={incomeAccountId}
                onChange={e => setIncomeAccountId(e.target.value)}
                className="app-input"
              >
                {incomeAccounts.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.code} - {a.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="app-label" htmlFor="item-cogs-account">COGS account</label>
              <select
                id="item-cogs-account"
                value={cogsAccountId}
                onChange={e => setCogsAccountId(e.target.value)}
                className="app-input"
              >
                {cogsAccounts.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.code} - {a.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          </div>

          <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
            <span className="modal-status">
              {errorMsg ? errorMsg : `${type === 'raw_material' ? 'Raw material' : type === 'stationery' ? 'Stationery' : type === 'printing_service' ? 'Printing service' : 'Printed product'} · ${currency}`}
            </span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setIsNewItemOpen(false);
                  onClose?.();
                }}
                className="btn btn-secondary modal-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  submitting ||
                  !canWriteInventory ||
                  (!isEdit &&
                    type === 'printed_product' &&
                    bomLines.length === 0 &&
                    !variants.some(v => (v.bomLines?.length ?? 0) > 0))
                }
                className="btn modal-btn-primary"
                title={
                  canWriteInventory
                    ? 'Create this item in the server catalog'
                    : 'Requires inventory:write permission'
                }
              >
                {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                <span>{submitting ? 'Saving…' : isEdit ? 'Save Changes' : 'Save Item'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
