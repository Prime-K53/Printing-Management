import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Pencil, Plus, Trash2 } from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import type { BomComponent } from '../../types/accounting';
import {
  FormField,
  FormSection,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  SummaryRow,
} from '../common/ui';

/**
 * Full edit form for an inventory item — mirrors the New Catalog Item modal.
 *
 * Master data only: it never touches `on_hand` or `avg_cost` (quantities are
 * owned by the perpetual stock ledger, valuation by the general ledger). Cost
 * fields are scoped by item type — a raw material carries a purchase cost and
 * unit conversion, while sellable items carry a selling price. BOM-backed items
 * (printed_product / printing_service) can edit their bill of materials here;
 * the server re-validates everything, so the gating below is a convenience.
 */

export interface EditItemModalProps {
  open: boolean;
  item: {
    id: string | number;
    sku: string;
    name: string;
    type: string;
    isStockManaged?: boolean;
    description?: string;
    reorderPoint?: number;
    cost?: number;
    purchaseUnitCost?: number;
    usageUnitCost?: number;
    salesPrice?: number;
    purchaseUnit?: string;
    usageUnit?: string;
    conversionFactor?: number;
    bomLines?: BomComponent[];
    bomComponentCount?: number;
    cogsAccountId?: string;
    incomeAccountId?: string;
    assetAccountId?: string;
  } | null;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

export const EditItemModal: React.FC<EditItemModalProps> = ({
  open,
  item,
  onClose,
  onSuccess,
}) => {
  const { inventoryItems, computeBomUnitCost, getRawUsageUnitCost, accounts } = useAccounting();

  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [reorderPoint, setReorderPoint] = useState('0');
  const [unitCost, setUnitCost] = useState('0');
  const [salesPrice, setSalesPrice] = useState('0');
  const [purchaseUnit, setPurchaseUnit] = useState('Unit');
  const [usageUnit, setUsageUnit] = useState('Unit');
  const [conversionFactor, setConversionFactor] = useState('1');
  const [costBasis, setCostBasis] = useState<'purchase' | 'usage'>('usage');
  const [bomLines, setBomLines] = useState<BomComponent[]>([]);
  const [itemVariants, setItemVariants] = useState<Array<{ id: number; name: string; sku: string; bomLines: BomComponent[] }>>([]);
  const [selectedBomTarget, setSelectedBomTarget] = useState<'base' | number>('base');
  const [variantBomMap, setVariantBomMap] = useState<Record<number, BomComponent[]>>({});
  const [modifiedVariantIds, setModifiedVariantIds] = useState<Record<number, boolean>>({});
  const [loadingBom, setLoadingBom] = useState(false);
  const [incomeAccountId, setIncomeAccountId] = useState('');
  const [cogsAccountId, setCogsAccountId] = useState('');
  const [isStockManaged, setIsStockManaged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rawMaterials = useMemo(
    () => inventoryItems.filter(i => i.type === 'raw_material'),
    [inventoryItems]
  );

  const isRaw = item?.type === 'raw_material';
  const isStationery = item?.type === 'stationery';
  const supportsUnitConversion = isRaw || isStationery;
  const supportsBom = item?.type === 'printed_product' || item?.type === 'printing_service';

  useEffect(() => {
    if (!open || !item) return;
    setSku(item.sku);
    setName(item.name);
    setDescription(item.description ?? '');
    setReorderPoint(String(item.reorderPoint ?? 0));
    const conv = Number(item.conversionFactor ?? 1) || 1;
    const hasStationeryConv =
      isStationery &&
      (conv > 1 || (Boolean(item.purchaseUnit) && Boolean(item.usageUnit) && item.purchaseUnit !== item.usageUnit));
    const initialBasis: 'purchase' | 'usage' =
      isRaw || (hasStationeryConv && (item.purchaseUnitCost ?? 0) > 0) ? 'purchase' : 'usage';
    const initialCost =
      initialBasis === 'purchase'
        ? item.purchaseUnitCost ??
          (item.usageUnitCost != null ? item.usageUnitCost * conv : Number(item.cost ?? 0) * conv)
        : Number(item.usageUnitCost ?? item.cost ?? 0);
    setCostBasis(initialBasis);
    setUnitCost(String(initialCost));
    setSalesPrice(String(item.salesPrice ?? 0));
    setPurchaseUnit(item.purchaseUnit || (isRaw ? 'Ream' : isStationery ? 'Box' : 'Unit'));
    setUsageUnit(item.usageUnit || (isRaw ? 'Sheet' : isStationery ? 'Piece' : 'Unit'));
    setConversionFactor(String(conv));
    setBomLines(item.bomLines ? [...item.bomLines] : []);
    setItemVariants([]);
    setSelectedBomTarget('base');
    setVariantBomMap({});
    setModifiedVariantIds({});
    setIncomeAccountId(item.incomeAccountId || '');
    setCogsAccountId(item.cogsAccountId || '');
    setIsStockManaged(
      Boolean(item.isStockManaged ?? (item.type === 'raw_material' || item.type === 'stationery'))
    );
    setError(null);
    setSubmitting(false);

    // Pull authoritative BOM and variants from the server.
    const backendId = Number(item.id);
    if (supportsBom && Number.isInteger(backendId) && backendId > 0) {
      setLoadingBom(true);
      Promise.all([
        commercialApi.getInventoryBom(backendId),
        item.type === 'printed_product'
          ? commercialApi.getInventoryItem(backendId).catch(() => null)
          : Promise.resolve(null),
      ])
        .then(([res, detail]) => {
          setBomLines(
            (res.components || []).map((c: any) => ({
              rawMaterialId: String(c.raw_material_item_id),
              quantityPerUnit: Number(c.quantity_per_unit ?? 0),
            }))
          );
          if (detail && Array.isArray(detail.variants)) {
            const nextVariants = detail.variants.map((v: any) => {
              const rawBom = v.bom_lines ?? v.bomLines ?? v.bom;
              return {
                id: Number(v.id),
                name: String(v.variant_name ?? v.variantName ?? v.name ?? ''),
                sku: String(v.sku ?? ''),
                bomLines: Array.isArray(rawBom)
                  ? rawBom.map((b: any) => ({
                      rawMaterialId: String(b.raw_material_item_id ?? b.rawMaterialId ?? ''),
                      quantityPerUnit: Number(b.quantity_per_unit ?? b.quantityPerUnit ?? 0),
                    }))
                  : [],
              };
            });
            setItemVariants(nextVariants);
            const map: Record<number, BomComponent[]> = {};
            for (const v of nextVariants) {
              map[v.id] = v.bomLines;
            }
            setVariantBomMap(map);
          }
        })
        .catch(() => {})
        .finally(() => setLoadingBom(false));
    } else {
      setLoadingBom(false);
    }
  }, [open, item, supportsBom, isRaw, isStationery]);

  if (!open || !item) return null;

  const backendId = Number(item.id);
  const skuChanged = sku.trim().toLowerCase() !== item.sku.toLowerCase();
  const conversionInvalid = Number(conversionFactor) <= 0;
  const numericConv = Number(conversionFactor) > 0 ? Number(conversionFactor) : 1;
  const parsedCostInput = Number(unitCost) || 0;
  const previewUsageUnitCost = supportsUnitConversion
    ? costBasis === 'purchase'
      ? parsedCostInput / numericConv
      : parsedCostInput
    : parsedCostInput;
  const previewPurchaseUnitCost = supportsUnitConversion
    ? costBasis === 'purchase'
      ? parsedCostInput
      : parsedCostInput * numericConv
    : parsedCostInput;
  const activeBomLines =
    selectedBomTarget === 'base' ? bomLines : variantBomMap[selectedBomTarget] ?? [];
  const bomUnitCost = supportsBom ? computeBomUnitCost(activeBomLines) : 0;
  const sellingPriceNum = Number(salesPrice) || 0;
  const margin = supportsBom && sellingPriceNum > 0 ? sellingPriceNum - bomUnitCost : null;
  const marginPct = supportsBom && sellingPriceNum > 0 ? ((sellingPriceNum - bomUnitCost) / sellingPriceNum) * 100 : null;

  const updateBomLine = (index: number, updates: Partial<BomComponent>) => {
    if (selectedBomTarget === 'base') {
      setBomLines(prev => prev.map((l, i) => (i === index ? { ...l, ...updates } : l)));
    } else {
      const vid = selectedBomTarget;
      setModifiedVariantIds(prev => ({ ...prev, [vid]: true }));
      setVariantBomMap(prev => ({
        ...prev,
        [vid]: (prev[vid] ?? []).map((l, i) => (i === index ? { ...l, ...updates } : l)),
      }));
    }
  };
  const addBomLine = () => {
    const newRow: BomComponent = { rawMaterialId: rawMaterials[0]?.id || '', quantityPerUnit: 1 };
    if (selectedBomTarget === 'base') {
      setBomLines(prev => [...prev, newRow]);
    } else {
      const vid = selectedBomTarget;
      setModifiedVariantIds(prev => ({ ...prev, [vid]: true }));
      setVariantBomMap(prev => ({ ...prev, [vid]: [...(prev[vid] ?? []), newRow] }));
    }
  };
  const removeBomLine = (index: number) => {
    if (selectedBomTarget === 'base') {
      setBomLines(prev => prev.filter((_, i) => i !== index));
    } else {
      const vid = selectedBomTarget;
      setModifiedVariantIds(prev => ({ ...prev, [vid]: true }));
      setVariantBomMap(prev => ({
        ...prev,
        [vid]: (prev[vid] ?? []).filter((_, i) => i !== index),
      }));
    }
  };
  const copyBaseBomToActiveVariant = () => {
    if (selectedBomTarget === 'base') return;
    const vid = selectedBomTarget;
    setModifiedVariantIds(prev => ({ ...prev, [vid]: true }));
    setVariantBomMap(prev => ({ ...prev, [vid]: bomLines.map(l => ({ ...l })) }));
  };

  const submit = async () => {
    if (submitting) return;
    if (!Number.isInteger(backendId) || backendId <= 0) {
      setError('This item is not linked to a server record yet, so it cannot be updated.');
      return;
    }
    if (!sku.trim()) {
      setError('SKU is required.');
      return;
    }
    if (!name.trim()) {
      setError('Item name is required.');
      return;
    }
    if (supportsUnitConversion && conversionInvalid) {
      setError('Conversion factor must be greater than zero.');
      return;
    }
    if (supportsBom && bomLines.some(l => !l.rawMaterialId || !(l.quantityPerUnit > 0))) {
      setError('Every base BOM line needs a raw material and a quantity greater than zero.');
      return;
    }
    for (const vIdStr of Object.keys(modifiedVariantIds)) {
      const vid = Number(vIdStr);
      if (modifiedVariantIds[vid] && (variantBomMap[vid] ?? []).some(l => !l.rawMaterialId || !(l.quantityPerUnit > 0))) {
        setError('Every variant BOM line needs a raw material and a quantity greater than zero.');
        return;
      }
    }

    setSubmitting(true);
    setError(null);
    try {
      const result = await commercialApi.updateInventoryItem(backendId, {
        sku: sku.trim(),
        name: name.trim(),
        description: description.trim() || null,
        isStockManaged:
          item.type === 'raw_material' || item.type === 'stationery'
            ? true
            : item.type === 'printed_product'
              ? isStockManaged
              : false,
        reorderPoint: reorderPoint.trim() === '' ? 0 : Number(reorderPoint),
        unitCost:
          !supportsBom && (!supportsUnitConversion || costBasis === 'usage')
            ? (unitCost.trim() === '' ? 0 : Number(unitCost))
            : undefined,
        purchaseUnitCost:
          supportsUnitConversion && costBasis === 'purchase'
            ? (unitCost.trim() === '' ? 0 : Number(unitCost))
            : undefined,
        costBasis: supportsUnitConversion ? costBasis : undefined,
        salesPrice: isRaw ? 0 : salesPrice.trim() === '' ? 0 : Number(salesPrice),
        purchaseUnit: supportsUnitConversion ? purchaseUnit.trim() || 'Unit' : undefined,
        usageUnit: supportsUnitConversion ? usageUnit.trim() || 'Unit' : undefined,
        conversionFactor: supportsUnitConversion ? Number(conversionFactor) : undefined,
        cogsAccountId: !isRaw && cogsAccountId ? Number(cogsAccountId) : undefined,
        incomeAccountId: !isRaw && incomeAccountId ? Number(incomeAccountId) : undefined,
      });
      if (supportsBom) {
        await commercialApi.setInventoryItemBom(
          backendId,
          bomLines.map(l => ({ rawMaterialItemId: Number(l.rawMaterialId), quantityPerUnit: l.quantityPerUnit }))
        );
        for (const vIdStr of Object.keys(modifiedVariantIds)) {
          const vid = Number(vIdStr);
          if (!modifiedVariantIds[vid]) continue;
          const vLines = variantBomMap[vid] ?? [];
          await commercialApi.setInventoryItemVariantBom(
            backendId,
            vid,
            vLines.map(l => ({ rawMaterialItemId: Number(l.rawMaterialId), quantityPerUnit: l.quantityPerUnit }))
          );
        }
      }
      const renamed = result.sku !== item.sku;
      onSuccess(
        renamed
          ? `Renamed ${item.sku} to ${result.sku} — ${result.name}`
          : `Updated ${result.sku} — ${result.name}`
      );
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to update the inventory item.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell open={open} onClose={onClose} titleId="edit-item-modal-title" size="2xl">
      <ModalHeader
        titleId="edit-item-modal-title"
        title="Edit Item Details"
        subtitle={`Update master data for ${item.sku}`}
        tone="brand"
        icon={<Pencil className="h-4 w-4" />}
        onClose={onClose}
      />
      <form
        id="edit-item-form"
        onSubmit={e => {
          e.preventDefault();
          submit();
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <ModalBody columns={2}>
          <FormSection title="Identity">
            <FormField
              label="SKU"
              required
              hint={skuChanged ? `Renames ${item.sku} → ${sku.trim() || '…'}` : 'Unique within the company'}
            >
              <input
                type="text"
                value={sku}
                onChange={e => setSku(e.target.value)}
                maxLength={64}
                className="app-input font-mono"
              />
            </FormField>

            <FormField label="Item name" required>
              <input
                type="text"
                value={name}
                onChange={e => setName(e.target.value)}
                maxLength={200}
                className="app-input"
              />
            </FormField>

            <FormField label="Description">
              <textarea
                value={description}
                onChange={e => setDescription(e.target.value)}
                rows={3}
                placeholder="Optional description"
                className="app-input resize-y"
              />
            </FormField>

            <FormField label="Reorder point" hint="Alert level used by low-stock reporting">
              <input
                type="number"
                min="0"
                step="0.0001"
                value={reorderPoint}
                onChange={e => setReorderPoint(e.target.value)}
                className="app-input font-mono"
              />
            </FormField>

            {item.type === 'printed_product' && (
              <label className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 text-xs dark:border-white/10 dark:bg-white/[0.03]">
                <input
                  type="checkbox"
                  checked={isStockManaged}
                  onChange={e => setIsStockManaged(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600"
                />
                <span>
                  <span className="block font-semibold text-slate-800 dark:text-slate-100">
                    Hold in stock (FIFO Finished Goods)
                  </span>
                  <span className="block text-2xs text-slate-500">
                    Tracks manufactured production lots when completed to stock.
                  </span>
                </span>
              </label>
            )}
          </FormSection>

          <FormSection
            title={
              supportsUnitConversion
                ? isRaw
                  ? 'Cost & units'
                  : 'Bulk/retail units, cost & price'
                : supportsBom
                ? 'Selling price'
                : 'Cost & selling price'
            }
          >
            {supportsUnitConversion ? (
              <>
                {isStationery && (
                  <div className="flex items-center justify-between gap-2 pb-1">
                    <span className="text-2xs font-medium text-slate-500">Enter cost per:</span>
                    <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-2xs dark:border-white/10 dark:bg-slate-900">
                      <button
                        type="button"
                        onClick={() => setCostBasis('usage')}
                        className={`rounded-md px-2 py-0.5 font-semibold ${
                          costBasis === 'usage' ? 'bg-brand-600 text-white' : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        Retail ({usageUnit || 'Unit'})
                      </button>
                      <button
                        type="button"
                        onClick={() => setCostBasis('purchase')}
                        className={`rounded-md px-2 py-0.5 font-semibold ${
                          costBasis === 'purchase' ? 'bg-brand-600 text-white' : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        Bulk ({purchaseUnit || 'Box'})
                      </button>
                    </div>
                  </div>
                )}

                <FormField
                  label={
                    costBasis === 'purchase'
                      ? `Purchase cost (per ${purchaseUnit || 'purchase unit'})`
                      : `Retail unit cost (per ${usageUnit || 'retail unit'})`
                  }
                  hint={
                    costBasis === 'purchase'
                      ? 'Bulk purchase cost; retail/inventory unit cost is derived automatically'
                      : 'Retail stock cost; bulk purchase cost is derived automatically'
                  }
                >
                  <input
                    type="number"
                    min="0"
                    step="0.0001"
                    value={unitCost}
                    onChange={e => setUnitCost(e.target.value)}
                    className="app-input font-mono"
                  />
                </FormField>

                <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
                  <FormField label={isStationery ? 'Bulk purchase unit' : 'Purchase unit'}>
                    <input
                      type="text"
                      value={purchaseUnit}
                      onChange={e => setPurchaseUnit(e.target.value)}
                      placeholder={isStationery ? 'Box' : 'Ream'}
                      className="app-input"
                    />
                  </FormField>
                  <FormField label={isStationery ? 'Retail selling unit' : 'Usage unit'}>
                    <input
                      type="text"
                      value={usageUnit}
                      onChange={e => setUsageUnit(e.target.value)}
                      placeholder={isStationery ? 'Piece' : 'Sheet'}
                      className="app-input"
                    />
                  </FormField>
                </div>

                <FormField
                  label="Conversion factor"
                  required
                  hint={`1 ${purchaseUnit || 'purchase unit'} = how many ${usageUnit || 'units'}?`}
                >
                  <input
                    type="number"
                    min="0.0001"
                    step="0.0001"
                    value={conversionFactor}
                    onChange={e => setConversionFactor(e.target.value)}
                    aria-invalid={conversionInvalid}
                    className="app-input font-mono"
                  />
                </FormField>
                {conversionInvalid && (
                  <p className="text-2xs font-semibold text-rose-600 dark:text-rose-400">
                    Conversion factor must be greater than zero.
                  </p>
                )}

                <div className="rounded-lg border border-blue-200/70 bg-blue-50/70 p-3 font-mono text-2xs text-blue-900 dark:border-blue-500/20 dark:bg-blue-500/10 dark:text-blue-200">
                  <div>
                    1 {purchaseUnit || 'unit'} = {numericConv.toLocaleString()} {usageUnit || 'unit'}s
                  </div>
                  <div className="mt-0.5 font-semibold">
                    {isStationery ? 'Retail unit cost' : 'Inventory unit cost'}: K
                    {previewUsageUnitCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} / {usageUnit || 'unit'}
                    {isStationery && numericConv > 1
                      ? ` · Bulk: K${previewPurchaseUnitCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / ${purchaseUnit || 'Box'}`
                      : ''}
                  </div>
                </div>

                {isStationery ? (
                  <FormField label={`Retail selling price (per ${usageUnit || 'Piece'})`}>
                    <input
                      type="number"
                      min="0"
                      step="0.0001"
                      value={salesPrice}
                      onChange={e => setSalesPrice(e.target.value)}
                      className="app-input font-mono"
                    />
                  </FormField>
                ) : (
                  <p className="rounded-lg bg-slate-50 p-3 text-2xs leading-relaxed text-slate-500 dark:bg-white/5 dark:text-slate-400">
                    Raw materials are never sold directly, so they carry no selling price.
                  </p>
                )}
              </>
            ) : (
              <>
                {!supportsBom && (
                  <FormField label="Unit cost" hint="Standard cost per unit">
                    <input
                      type="number"
                      min="0"
                      step="0.0001"
                      value={unitCost}
                      onChange={e => setUnitCost(e.target.value)}
                      className="app-input font-mono"
                    />
                  </FormField>
                )}
                <FormField label="Selling price">
                  <input
                    type="number"
                    min="0"
                    step="0.0001"
                    value={salesPrice}
                    onChange={e => setSalesPrice(e.target.value)}
                    className="app-input font-mono"
                  />
                </FormField>
                <p className="rounded-lg bg-slate-50 p-3 text-2xs leading-relaxed text-slate-500 dark:bg-white/5 dark:text-slate-400">
                  Selling price does not affect stock quantity or valuation.
                </p>
              </>
            )}
          </FormSection>

          {!isRaw && (
            <FormSection title="Accounts">
              <FormField label="Income account">
                <select
                  value={incomeAccountId}
                  onChange={e => setIncomeAccountId(e.target.value)}
                  className="app-input"
                >
                  <option value="">Default</option>
                  {accounts.map(a => (
                    <option key={a.id} value={String(a.id)}>
                      {a.code ? `${a.code} — ` : ''}{a.name}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label="COGS account">
                <select
                  value={cogsAccountId}
                  onChange={e => setCogsAccountId(e.target.value)}
                  className="app-input"
                >
                  <option value="">Default</option>
                  {accounts.map(a => (
                    <option key={a.id} value={String(a.id)}>
                      {a.code ? `${a.code} — ` : ''}{a.name}
                    </option>
                  ))}
                </select>
              </FormField>
            </FormSection>
          )}

          {supportsBom && (
            <div className="min-[900px]:col-span-2">
              <FormSection title="Bill of materials">
                {loadingBom ? (
                  <p className="text-body text-slate-500">Loading BOM…</p>
                ) : (
                  <div className="space-y-3">
                    {item.type === 'printed_product' && itemVariants.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 dark:border-white/10 dark:bg-white/[0.03]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedBomTarget('base')}
                            className={`rounded-md px-2.5 py-1 text-2xs font-semibold transition-colors ${
                              selectedBomTarget === 'base'
                                ? 'bg-brand-600 text-white'
                                : 'bg-white text-slate-600 hover:text-slate-900 dark:bg-slate-900 dark:text-slate-300'
                            }`}
                          >
                            Base Product ({bomLines.length})
                          </button>
                          {itemVariants.map(v => {
                            const count = (variantBomMap[v.id] ?? []).length;
                            return (
                              <button
                                key={v.id}
                                type="button"
                                onClick={() => setSelectedBomTarget(v.id)}
                                className={`rounded-md px-2.5 py-1 text-2xs font-semibold transition-colors ${
                                  selectedBomTarget === v.id
                                    ? 'bg-brand-600 text-white'
                                    : 'bg-white text-slate-600 hover:text-slate-900 dark:bg-slate-900 dark:text-slate-300'
                                }`}
                              >
                                {v.name || v.sku} ({count})
                              </button>
                            );
                          })}
                        </div>
                        {selectedBomTarget !== 'base' && bomLines.length > 0 && (
                          <button
                            type="button"
                            onClick={copyBaseBomToActiveVariant}
                            className="rounded-md border border-slate-200 bg-white px-2 py-1 text-2xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-slate-900 dark:text-slate-200"
                          >
                            Copy Base BOM
                          </button>
                        )}
                      </div>
                    )}

                    {activeBomLines.length === 0 && (
                      <p className="text-2xs text-slate-500">
                        {selectedBomTarget === 'base'
                          ? 'No base raw materials yet. Add the components consumed per unit.'
                          : 'No variant-specific materials set yet — this variant uses the Base BOM until materials are added.'}
                      </p>
                    )}
                    {activeBomLines.map((line, i) => {
                      const rm = rawMaterials.find(r => r.id === line.rawMaterialId);
                      const rmUnitCost = rm ? getRawUsageUnitCost(rm.id) : 0;
                      const extCost = rmUnitCost * (Number(line.quantityPerUnit) || 0);
                      return (
                        <div key={i} className="grid grid-cols-1 items-end gap-2 rounded-lg border border-slate-200/70 p-2.5 min-[600px]:grid-cols-12 min-[600px]:border-0 min-[600px]:p-0 dark:border-white/[0.06]">
                          <div className="min-[600px]:col-span-5">
                            <select
                              value={line.rawMaterialId}
                              onChange={e => updateBomLine(i, { rawMaterialId: e.target.value })}
                              className="app-input"
                            >
                              <option value="">Select raw material…</option>
                              {rawMaterials.map(mat => (
                                <option key={mat.id} value={mat.id}>
                                  {mat.sku} — {mat.name} (K{getRawUsageUnitCost(mat.id).toFixed(2)}/{mat.usageUnit || 'Unit'})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="flex items-center gap-1.5 min-[600px]:col-span-3">
                            <input
                              type="number"
                              min="0.0001"
                              step="0.0001"
                              value={line.quantityPerUnit}
                              onChange={e => updateBomLine(i, { quantityPerUnit: Number(e.target.value) })}
                              className="app-input font-mono text-right"
                              aria-label={`Quantity per unit for line ${i + 1}`}
                            />
                            <span className="whitespace-nowrap text-2xs text-slate-500 dark:text-slate-400">
                              {rm?.usageUnit || 'Unit'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 min-[600px]:col-span-4">
                            <div className="text-left font-mono text-xs text-slate-700 min-[600px]:flex-1 min-[600px]:text-right dark:text-slate-200">
                              <div>K{extCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                              <div className="text-[10px] text-slate-400">
                                @ K{rmUnitCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => removeBomLine(i)}
                              className="rounded-lg border border-slate-200 p-2 text-rose-600 hover:bg-rose-50 dark:border-white/10 dark:hover:bg-rose-500/10"
                              aria-label={`Remove BOM line ${i + 1}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    <button
                      type="button"
                      onClick={addBomLine}
                      className="inline-flex items-center gap-1 rounded-lg border border-dashed border-slate-300 px-3 py-1.5 text-body font-medium text-slate-600 hover:bg-slate-50 dark:border-white/15 dark:text-slate-300 dark:hover:bg-white/5"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add raw material
                    </button>
                  </div>
                )}
              </FormSection>
              <div className="mt-3 grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
                <SummaryRow
                  label={selectedBomTarget === 'base' ? 'Rolled-up unit cost' : 'Variant rolled-up cost'}
                  value={`K${bomUnitCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                />
                <SummaryRow
                  label="Unit profit"
                  value={margin == null ? '—' : `K${margin.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                />
                <SummaryRow
                  label="Gross margin"
                  value={marginPct == null ? '—' : `${Math.round(marginPct) || 0}%`}
                />
              </div>
            </div>
          )}

          <div className="min-[900px]:col-span-2">
            <SummaryRow
              label="Stock & valuation"
              value="Unchanged — quantities live in the stock ledger, not in master data"
            />
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-body text-rose-700 min-[900px]:col-span-2 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </ModalBody>
        <ModalFooter
          onCancel={onClose}
          submitLabel={skuChanged ? 'Save & Rename' : 'Save Changes'}
          submitIcon={<Pencil className="h-3.5 w-3.5" />}
          busy={submitting}
          disabled={
            !sku.trim() ||
            !name.trim() ||
            (supportsUnitConversion && conversionInvalid) ||
            !Number.isInteger(backendId) ||
            backendId <= 0
          }
        />
      </form>
    </ModalShell>
  );
};

export default EditItemModal;