import React, { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import { appDialog } from '../../../design-system';
import { FinishingOptionRow, settingsApi, UnitOfMeasureRow, WarehouseRow } from '../../../services/settingsApi';
import {
  ContractAssessmentTypeSetting,
  DEFAULT_MASTER_SETTINGS,
} from '../../../shared/settingsSchema';
import { Button, StatusBadge } from '../../common/ui';
import {
  FieldRow,
  SectionCard,
  SectionSaveBar,
  SettingsPanelProps,
  ToggleRow,
} from './SettingsSectionShell';

export const InventoryAndProductionPanels: React.FC<SettingsPanelProps> = ({
  destinationId,
  payload,
  canEdit,
  savingSection,
  onSaveSection,
  onRefresh,
}) => {
  const { triggerShortcutNotice, companyProfile, openSettingsDestination } = useAccounting();
  const s = payload.settings;
  const currency = companyProfile.currency || 'K';

  const [invForm, setInvForm] = useState(s.inventory);
  const [locForm, setLocForm] = useState(s.locations);
  const [prodForm, setProdForm] = useState(s.production);
  const [finForm, setFinForm] = useState(s.finishing);

  // UOM create state
  const [uomCode, setUomCode] = useState('');
  const [uomName, setUomName] = useState('');
  const [uomCat, setUomCat] = useState<UnitOfMeasureRow['category']>('quantity');
  const [uomBase, setUomBase] = useState('');
  const [uomFactor, setUomFactor] = useState('1');
  const [uomBusy, setUomBusy] = useState(false);

  // Warehouse create state
  const [whCode, setWhCode] = useState('');
  const [whName, setWhName] = useState('');
  const [whSite, setWhSite] = useState('HQ');
  const [whType, setWhType] = useState<WarehouseRow['locationType']>('warehouse');
  const [whDefault, setWhDefault] = useState(false);
  const [whBusy, setWhBusy] = useState(false);

  // Finishing option create state
  const [finCode, setFinCode] = useState('');
  const [finName, setFinName] = useState('');
  const [finCat, setFinCat] = useState<FinishingOptionRow['category']>('binding');
  const [finBasis, setFinBasis] = useState<FinishingOptionRow['pricingBasis']>('per_unit');
  const [finPrice, setFinPrice] = useState('0');
  const [finWaste, setFinWaste] = useState('1');
  const [finQc, setFinQc] = useState(false);
  const [finBusy, setFinBusy] = useState(false);

  useEffect(() => {
    setInvForm(s.inventory);
    setLocForm(s.locations);
    setProdForm(s.production);
    setFinForm(s.finishing);
  }, [s.inventory, s.locations, s.production, s.finishing]);

  if (destinationId === 'inventory') {
    const dirty = JSON.stringify(invForm) !== JSON.stringify(s.inventory);
    const createUom = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!uomCode.trim() || !uomName.trim()) return;
      setUomBusy(true);
      try {
        await settingsApi.createUom({
          code: uomCode.trim().toUpperCase(),
          name: uomName.trim(),
          category: uomCat,
          baseUnitCode: uomBase.trim().toUpperCase() || uomCode.trim().toUpperCase(),
          conversionFactor: Math.max(0.0001, Number(uomFactor) || 1),
          isDefault: false,
          isActive: true,
        });
        setUomCode('');
        setUomName('');
        setUomBase('');
        setUomFactor('1');
        triggerShortcutNotice('Unit of measure added');
        await onRefresh();
      } catch (err: any) {
        triggerShortcutNotice(err?.message || 'Failed to add UOM', 'error');
      } finally {
        setUomBusy(false);
      }
    };

    return (
      <div className="space-y-5">
        <SectionCard
          title="Inventory Costing & Stock Thresholds"
          subtitle="Defines inventory valuation method, negative stock guardrails, and material consumption behaviour."
        >
          <div className="grid gap-4 sm:grid-cols-4">
            <FieldRow label="Valuation Method">
              <select
                className="app-input w-full"
                value={invForm.valuationMethod || 'fifo'}
                disabled={!canEdit}
                onChange={e =>
                  setInvForm({ ...invForm, valuationMethod: e.target.value as any })
                }
              >
                <option value="fifo">Perpetual FIFO (Authoritative)</option>
              </select>
            </FieldRow>
            <FieldRow label="Default Consumption Posting">
              <select
                className="app-input w-full"
                value={invForm.defaultConsumptionPosting}
                disabled={!canEdit}
                onChange={e =>
                  setInvForm({ ...invForm, defaultConsumptionPosting: e.target.value as any })
                }
              >
                <option value="immediate_issue">Immediate Material Issue</option>
                <option value="on_completion">Backflush on Job Completion</option>
              </select>
            </FieldRow>
            <FieldRow label="Default Low Stock Threshold">
              <input
                type="number"
                min={0}
                className="app-input w-full font-mono tabular-nums"
                value={invForm.defaultLowStockThreshold}
                disabled={!canEdit}
                onChange={e =>
                  setInvForm({
                    ...invForm,
                    defaultLowStockThreshold: Math.max(0, Number(e.target.value) || 0),
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Default Reorder Point">
              <input
                type="number"
                min={0}
                className="app-input w-full font-mono tabular-nums"
                value={invForm.defaultReorderPoint}
                disabled={!canEdit}
                onChange={e =>
                  setInvForm({
                    ...invForm,
                    defaultReorderPoint: Math.max(0, Number(e.target.value) || 0),
                  })
                }
              />
            </FieldRow>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-3">
            <ToggleRow
              label="Allow Negative Stock"
              description="Permit issuing stock when location balance is zero."
              checked={invForm.allowNegativeStock}
              disabled={!canEdit}
              onChange={v => setInvForm({ ...invForm, allowNegativeStock: v })}
            />
            <ToggleRow
              label="Require Approval for Stock Counts"
              description="Require supervisor sign-off before posting count adjustments."
              checked={invForm.enforceStockCountApproval}
              disabled={!canEdit}
              onChange={v => setInvForm({ ...invForm, enforceStockCountApproval: v })}
            />
            <ToggleRow
              label="Auto-Classify Raw Print Consumables"
              description="Flag paper, plates, ink, and toner as consumable press materials."
              checked={invForm.autoClassifyConsumables}
              disabled={!canEdit}
              onChange={v => setInvForm({ ...invForm, autoClassifyConsumables: v })}
            />
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'inventory'}
          onReset={() => setInvForm(s.inventory)}
          onSave={() => void onSaveSection('inventory', invForm)}
        />

        <SectionCard
          title="Item Pictures & Catalog Visibility"
          subtitle="Control whether item pictures display only on POS, in both POS & Inventory, or stay hidden."
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => openSettingsDestination('sales_pos')}
            >
              Configure Picture Settings
            </Button>
          }
        >
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <span>Current display scope:</span>
            <StatusBadge tone="neutral">
              {s.salesPos?.itemPictureDisplayMode === 'pos_only'
                ? 'POS Only'
                : s.salesPos?.itemPictureDisplayMode === 'inventory_only'
                ? 'Inventory Only'
                : s.salesPos?.itemPictureDisplayMode === 'hidden'
                ? 'Hidden'
                : 'Both POS & Inventory'}
            </StatusBadge>
          </div>
        </SectionCard>

        <SectionCard
          title="Units of Measure & Conversion Factors"
          subtitle="Standardized purchase and press usage units (e.g., Ream = 500 Sheets)."
        >
          {canEdit && (
            <form onSubmit={createUom} className="grid gap-3 sm:grid-cols-6 items-end">
              <FieldRow label="Code">
                <input
                  type="text"
                  placeholder="CTN"
                  className="app-input w-full font-mono uppercase"
                  value={uomCode}
                  onChange={e => setUomCode(e.target.value.toUpperCase())}
                />
              </FieldRow>
              <FieldRow label="Name" className="sm:col-span-2">
                <input
                  type="text"
                  placeholder="Carton (2,500 Sheets)"
                  className="app-input w-full"
                  value={uomName}
                  onChange={e => setUomName(e.target.value)}
                />
              </FieldRow>
              <FieldRow label="Category">
                <select
                  className="app-input w-full"
                  value={uomCat}
                  onChange={e => setUomCat(e.target.value as any)}
                >
                  <option value="sheet">Sheet</option>
                  <option value="quantity">Quantity</option>
                  <option value="weight">Weight</option>
                  <option value="volume">Volume</option>
                  <option value="length">Length</option>
                  <option value="area">Area</option>
                  <option value="time">Time</option>
                </select>
              </FieldRow>
              <FieldRow label="Factor">
                <input
                  type="number"
                  step="0.01"
                  min="0.0001"
                  className="app-input w-full font-mono tabular-nums"
                  value={uomFactor}
                  onChange={e => setUomFactor(e.target.value)}
                />
              </FieldRow>
              <Button type="submit" variant="secondary" size="sm" loading={uomBusy} icon={<Plus className="h-3.5 w-3.5" />}>
                Add UOM
              </Button>
            </form>
          )}
          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Name</th>
                    <th>Category</th>
                    <th>Base</th>
                    <th>Conversion</th>
                    <th>Status</th>
                    {canEdit && <th className="text-right">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {payload.tables.unitsOfMeasure.map(u => (
                    <tr key={u.id}>
                      <td className="font-mono font-semibold">{u.code}</td>
                      <td>{u.name}</td>
                      <td className="uppercase text-2xs text-slate-500">{u.category}</td>
                      <td className="font-mono">{u.baseUnitCode || u.code}</td>
                      <td className="font-mono tabular-nums">{u.conversionFactor}</td>
                      <td>
                        <div className="flex items-center gap-1.5">
                          <StatusBadge tone={u.isActive ? 'success' : 'neutral'}>
                            {u.isActive ? 'Active' : 'Inactive'}
                          </StatusBadge>
                          {u.isDefault && <StatusBadge tone="info">Default</StatusBadge>}
                        </div>
                      </td>
                      {canEdit && (
                        <td className="text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {!u.isDefault && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={async () => {
                                  try {
                                    await settingsApi.updateUom(u.id, { isActive: !u.isActive });
                                    triggerShortcutNotice(
                                      u.isActive
                                        ? `Unit ${u.code} deactivated`
                                        : `Unit ${u.code} reactivated`
                                    );
                                    await onRefresh();
                                  } catch (err: any) {
                                    triggerShortcutNotice(err?.message || 'Failed to update UOM status', 'error');
                                  }
                                }}
                              >
                                {u.isActive ? 'Deactivate' : 'Reactivate'}
                              </Button>
                            )}
                            {!u.isDefault && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={async () => {
                                  const ok = await appDialog.confirm({
                                    title: `Remove UOM ${u.code}?`,
                                    message: `Remove "${u.name}" (${u.code})? Units referenced by inventory items cannot be deleted and should be deactivated instead.`,
                                    confirmLabel: 'Remove UOM',
                                    cancelLabel: 'Cancel',
                                    destructive: true,
                                  });
                                  if (!ok) return;
                                  try {
                                    await settingsApi.deleteUom(u.id);
                                    triggerShortcutNotice(`Unit ${u.code} removed`);
                                    await onRefresh();
                                  } catch (err: any) {
                                    triggerShortcutNotice(err?.message || 'Failed to remove UOM', 'error');
                                  }
                                }}
                                icon={<Trash2 className="h-3.5 w-3.5 text-rose-500" />}
                              >
                                Remove
                              </Button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </SectionCard>
      </div>
    );
  }

  if (destinationId === 'locations_warehouses') {
    const dirty = JSON.stringify(locForm) !== JSON.stringify(s.locations);
    const createWarehouse = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!whCode.trim() || !whName.trim()) return;
      setWhBusy(true);
      try {
        await settingsApi.createWarehouse({
          code: whCode.trim().toUpperCase(),
          name: whName.trim(),
          siteCode: whSite.trim() || 'HQ',
          locationType: whType,
          address: null,
          managerName: null,
          allowNegativeStock: false,
          isDefault: whDefault,
          isActive: true,
        });
        setWhCode('');
        setWhName('');
        setWhDefault(false);
        triggerShortcutNotice('Warehouse / storage location added');
        await onRefresh();
      } catch (err: any) {
        triggerShortcutNotice(err?.message || 'Failed to add warehouse', 'error');
      } finally {
        setWhBusy(false);
      }
    };

    return (
      <div className="space-y-5">
        <SectionCard
          title="Multi-Location & Transfer Rules"
          subtitle="Default storage location used by stock counts, damage write-offs, transfers, and multi-site expansion."
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FieldRow label="Default Storage Warehouse">
              <select
                className="app-input w-full font-mono"
                value={locForm.defaultWarehouseCode}
                disabled={!canEdit}
                onChange={e => setLocForm({ ...locForm, defaultWarehouseCode: e.target.value })}
              >
                {payload.tables.warehouses.map(w => (
                  <option key={w.id} value={w.code}>
                    {w.code} · {w.name}
                  </option>
                ))}
              </select>
            </FieldRow>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-3">
            <ToggleRow
              label="Require Explicit Source & Target Location on Transfers"
              checked={locForm.requireLocationOnTransfers}
              disabled={!canEdit}
              onChange={v => setLocForm({ ...locForm, requireLocationOnTransfers: v })}
            />
            <ToggleRow
              label="Allow Cross-Location Order Fulfillment"
              checked={locForm.allowCrossLocationFulfillment}
              disabled={!canEdit}
              onChange={v => setLocForm({ ...locForm, allowCrossLocationFulfillment: v })}
            />
            <ToggleRow
              label="Multi-Site Branch Configuration Readiness"
              checked={locForm.multiSiteEnabled}
              disabled={!canEdit}
              onChange={v => setLocForm({ ...locForm, multiSiteEnabled: v })}
            />
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'locations'}
          onReset={() => setLocForm(s.locations)}
          onSave={() => void onSaveSection('locations', locForm)}
        />

        <SectionCard
          title="Warehouses & Storage Locations"
          subtitle="Authoritative stock locations replacing hardcoded default fallbacks across inventory operations."
        >
          {canEdit && (
            <form onSubmit={createWarehouse} className="grid gap-3 sm:grid-cols-5 items-end">
              <FieldRow label="Code">
                <input
                  type="text"
                  placeholder="PRESS-01"
                  className="app-input w-full font-mono uppercase"
                  value={whCode}
                  onChange={e => setWhCode(e.target.value.toUpperCase())}
                />
              </FieldRow>
              <FieldRow label="Location Name" className="sm:col-span-2">
                <input
                  type="text"
                  placeholder="Digital Press Floor Store"
                  className="app-input w-full"
                  value={whName}
                  onChange={e => setWhName(e.target.value)}
                />
              </FieldRow>
              <FieldRow label="Type">
                <select
                  className="app-input w-full"
                  value={whType}
                  onChange={e => setWhType(e.target.value as any)}
                >
                  <option value="warehouse">Warehouse</option>
                  <option value="press_floor">Press Floor</option>
                  <option value="retail_counter">Retail Counter</option>
                  <option value="dispatch_bay">Dispatch Bay</option>
                  <option value="store_room">Store Room</option>
                </select>
              </FieldRow>
              <div className="flex items-center justify-between gap-2">
                <input
                  type="text"
                  placeholder="HQ"
                  className="app-input w-16 font-mono uppercase"
                  value={whSite}
                  onChange={e => setWhSite(e.target.value.toUpperCase())}
                />
                <Button type="submit" variant="primary" size="sm" loading={whBusy} icon={<Plus className="h-3.5 w-3.5" />}>
                  Add
                </Button>
              </div>
            </form>
          )}
          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Name</th>
                    <th>Site</th>
                    <th>Type</th>
                    <th>Status</th>
                    {canEdit && <th className="text-right">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {payload.tables.warehouses.map(w => (
                    <tr key={w.id}>
                      <td className="font-mono font-semibold">{w.code}</td>
                      <td>{w.name}</td>
                      <td className="font-mono">{w.siteCode || 'HQ'}</td>
                      <td className="uppercase text-2xs text-slate-500">
                        {w.locationType.replace('_', ' ')}
                      </td>
                      <td>
                        <div className="flex items-center gap-1.5">
                          <StatusBadge tone={w.isActive ? 'success' : 'neutral'}>
                            {w.isActive ? 'Active' : 'Inactive'}
                          </StatusBadge>
                          {w.isDefault && <StatusBadge tone="info">Default</StatusBadge>}
                        </div>
                      </td>
                      {canEdit && (
                        <td className="text-right whitespace-nowrap">
                          {!w.isDefault && (
                            <div className="inline-flex items-center gap-1.5">
                              {w.isActive && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={async () => {
                                    try {
                                      await settingsApi.updateWarehouse(w.id, { isDefault: true });
                                      triggerShortcutNotice(`${w.name} set as default warehouse`);
                                      await onRefresh();
                                    } catch (err: any) {
                                      triggerShortcutNotice(err?.message || 'Failed to set default warehouse', 'error');
                                    }
                                  }}
                                >
                                  Make Default
                                </Button>
                              )}
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={async () => {
                                  try {
                                    await settingsApi.updateWarehouse(w.id, { isActive: !w.isActive });
                                    triggerShortcutNotice(
                                      w.isActive
                                        ? `Warehouse ${w.code} deactivated`
                                        : `Warehouse ${w.code} reactivated`
                                    );
                                    await onRefresh();
                                  } catch (err: any) {
                                    triggerShortcutNotice(err?.message || 'Failed to update warehouse status', 'error');
                                  }
                                }}
                              >
                                {w.isActive ? 'Deactivate' : 'Reactivate'}
                              </Button>
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </SectionCard>
      </div>
    );
  }

  if (destinationId === 'production_manufacturing') {
    const dirty = JSON.stringify(prodForm) !== JSON.stringify(s.production);
    return (
      <div className="space-y-5">
        <SectionCard
          title="Production Workflow, BOM, Wastage & QC Checkpoints"
          subtitle="Centralizes press job costing, exam teacher-copy rules, print desk rates, and wastage tolerance."
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <FieldRow label="Default Wastage Allowance (%)">
              <input
                type="number"
                step="0.5"
                min={0}
                max={50}
                className="app-input w-full font-mono tabular-nums"
                value={prodForm.defaultWastageAllowancePct}
                disabled={!canEdit}
                onChange={e =>
                  setProdForm({
                    ...prodForm,
                    defaultWastageAllowancePct: Math.max(0, Math.min(50, Number(e.target.value) || 0)),
                  })
                }
              />
            </FieldRow>
            <FieldRow label="QC Sample Inspection Rate (%)">
              <input
                type="number"
                min={1}
                max={100}
                className="app-input w-full font-mono tabular-nums"
                value={prodForm.qcSampleRatePct}
                disabled={!canEdit}
                onChange={e =>
                  setProdForm({
                    ...prodForm,
                    qcSampleRatePct: Math.max(1, Math.min(100, Number(e.target.value) || 10)),
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Default Exam Teacher Copies">
              <input
                type="number"
                min={0}
                max={10}
                className="app-input w-full font-mono tabular-nums"
                value={prodForm.defaultExamTeacherCopies}
                disabled={!canEdit}
                onChange={e =>
                  setProdForm({
                    ...prodForm,
                    defaultExamTeacherCopies: Math.max(0, Math.min(10, Number(e.target.value) || 0)),
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Job Costing Method">
              <select
                className="app-input w-full"
                value={prodForm.jobCostingMethod}
                disabled={!canEdit}
                onChange={e =>
                  setProdForm({ ...prodForm, jobCostingMethod: e.target.value as any })
                }
              >
                <option value="actual">Actual Issued Materials &amp; Spoilage</option>
                <option value="standard">Standard BOM Cost + Variance</option>
              </select>
            </FieldRow>
            <FieldRow label={`Extra Typing / Finishing Rate (${currency}/page)`}>
              <input
                type="number"
                step="0.01"
                min={0}
                className="app-input w-full font-mono tabular-nums"
                value={prodForm.extraTypingFinishingPerPage}
                disabled={!canEdit}
                onChange={e =>
                  setProdForm({
                    ...prodForm,
                    extraTypingFinishingPerPage: Math.max(0, Number(e.target.value) || 0),
                  })
                }
              />
            </FieldRow>
            <FieldRow label={`Manual Sheet Selling Rate (${currency}/sheet)`}>
              <input
                type="number"
                step="0.01"
                min={0}
                className="app-input w-full font-mono tabular-nums"
                value={prodForm.manualSellingPricePerSheet}
                disabled={!canEdit}
                onChange={e =>
                  setProdForm({
                    ...prodForm,
                    manualSellingPricePerSheet: Math.max(0, Number(e.target.value) || 0),
                  })
                }
              />
            </FieldRow>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <ToggleRow
              label="Require BOM Verification Before Press Start"
              checked={prodForm.requireBomCheckBeforeStart}
              disabled={!canEdit}
              onChange={v => setProdForm({ ...prodForm, requireBomCheckBeforeStart: v })}
            />
            <ToggleRow
              label="Require QC Checkpoint Before Marking Job Complete"
              checked={prodForm.requireQcBeforeCompletion}
              disabled={!canEdit}
              onChange={v => setProdForm({ ...prodForm, requireQcBeforeCompletion: v })}
            />
            <ToggleRow
              label="Auto-Consume Reserved Materials on Completion"
              checked={prodForm.autoConsumeMaterialOnCompletion}
              disabled={!canEdit}
              onChange={v => setProdForm({ ...prodForm, autoConsumeMaterialOnCompletion: v })}
            />
          </div>
        </SectionCard>

        <SectionCard
          title="Contract Assessment Types (Page-Based Pricing)"
          subtitle="Define assessment sizes in pages per learner and the fixed amount charged per learner. New Printing Contracts pick from this list."
          actions={
            canEdit ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => {
                  const existing = prodForm.assessmentTypes ?? DEFAULT_MASTER_SETTINGS.production.assessmentTypes;
                  const nextIdx = existing.length + 1;
                  const added: ContractAssessmentTypeSetting = {
                    id: `assess_${Date.now()}_${nextIdx}`,
                    name: `${nextIdx * 2 + 2} pages`,
                    pagesPerLearner: Math.max(4, nextIdx * 2 + 2),
                    amountPerLearner: 1000,
                  };
                  setProdForm({
                    ...prodForm,
                    assessmentTypes: [...existing, added],
                  });
                }}
              >
                Add Assessment Type
              </Button>
            ) : undefined
          }
        >
          {(() => {
            const rows: ContractAssessmentTypeSetting[] =
              prodForm.assessmentTypes ?? DEFAULT_MASTER_SETTINGS.production.assessmentTypes;
            return (
              <div className="surface overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="data-table data-table-compact">
                    <thead>
                      <tr>
                        <th>Assessment Type Name</th>
                        <th className="w-36 text-right">Pages / Learner</th>
                        <th className="w-44 text-right">Amount / Learner ({currency})</th>
                        {canEdit && <th className="w-16 text-right">Remove</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.length === 0 ? (
                        <tr>
                          <td colSpan={canEdit ? 4 : 3} className="py-6 text-center text-xs text-slate-500">
                            No assessment types configured. Click “Add Assessment Type” to add one.
                          </td>
                        </tr>
                      ) : (
                        rows.map((item, idx) => (
                          <tr key={item.id || idx}>
                            <td>
                              <input
                                type="text"
                                aria-label={`Assessment type name ${idx + 1}`}
                                value={item.name}
                                disabled={!canEdit}
                                placeholder="e.g. Four pages"
                                onChange={e => {
                                  const next = rows.map((r, i) =>
                                    i === idx ? { ...r, name: e.target.value } : r
                                  );
                                  setProdForm({ ...prodForm, assessmentTypes: next });
                                }}
                                className="app-input w-full"
                              />
                            </td>
                            <td>
                              <input
                                type="number"
                                min={1}
                                step={1}
                                aria-label={`Pages per learner ${idx + 1}`}
                                value={item.pagesPerLearner}
                                disabled={!canEdit}
                                onChange={e => {
                                  const pages = Math.max(1, Math.trunc(Number(e.target.value) || 1));
                                  const next = rows.map((r, i) =>
                                    i === idx ? { ...r, pagesPerLearner: pages } : r
                                  );
                                  setProdForm({ ...prodForm, assessmentTypes: next });
                                }}
                                className="app-input w-full text-right font-mono tabular-nums"
                              />
                            </td>
                            <td>
                              <input
                                type="number"
                                min={0}
                                step="0.01"
                                aria-label={`Amount per learner ${idx + 1}`}
                                value={item.amountPerLearner}
                                disabled={!canEdit}
                                onChange={e => {
                                  const amt = Math.max(0, Number(e.target.value) || 0);
                                  const next = rows.map((r, i) =>
                                    i === idx ? { ...r, amountPerLearner: amt } : r
                                  );
                                  setProdForm({ ...prodForm, assessmentTypes: next });
                                }}
                                className="app-input w-full text-right font-mono tabular-nums"
                              />
                            </td>
                            {canEdit && (
                              <td className="text-right">
                                <button
                                  type="button"
                                  aria-label={`Remove assessment type ${item.name || idx + 1}`}
                                  onClick={() => {
                                    const next = rows.filter((_, i) => i !== idx);
                                    setProdForm({ ...prodForm, assessmentTypes: next });
                                  }}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded text-slate-400 hover:bg-danger/10 hover:text-danger"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </td>
                            )}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'production'}
          onReset={() => setProdForm(s.production)}
          onSave={() => void onSaveSection('production', prodForm)}
        />
      </div>
    );
  }

  // Destination 15: finishing_options
  const finDirty = JSON.stringify(finForm) !== JSON.stringify(s.finishing);
  const createFinishing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!finCode.trim() || !finName.trim()) return;
    setFinBusy(true);
    try {
      await settingsApi.createFinishingOption({
        code: finCode.trim().toUpperCase(),
        name: finName.trim(),
        category: finCat,
        pricingBasis: finBasis,
        defaultPrice: Math.max(0, Number(finPrice) || 0),
        minCharge: 0,
        defaultWastePct: Math.max(0, Number(finWaste) || 0),
        requiresQc: finQc,
        description: null,
        isActive: true,
      });
      setFinCode('');
      setFinName('');
      setFinPrice('0');
      triggerShortcutNotice('Finishing option added');
      await onRefresh();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to add finishing option', 'error');
    } finally {
      setFinBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <SectionCard
        title="Finishing Workflow Policies"
        subtitle="Global turnaround and custom finishing approval rules."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldRow label="Default Finishing Turnaround (Hours)">
            <input
              type="number"
              min={1}
              max={240}
              className="app-input w-full font-mono tabular-nums"
              value={finForm.defaultFinishingTurnaroundHours}
              disabled={!canEdit}
              onChange={e =>
                setFinForm({
                  ...finForm,
                  defaultFinishingTurnaroundHours: Math.max(1, Number(e.target.value) || 8),
                })
              }
            />
          </FieldRow>
          <div className="pt-4">
            <ToggleRow
              label="Require Supervisor Approval for Custom Finishing"
              checked={finForm.requireFinishingApprovalForCustom}
              disabled={!canEdit}
              onChange={v => setFinForm({ ...finForm, requireFinishingApprovalForCustom: v })}
            />
          </div>
        </div>
      </SectionCard>

      <SectionSaveBar
        canEdit={canEdit}
        dirty={finDirty}
        saving={savingSection === 'finishing'}
        onReset={() => setFinForm(s.finishing)}
        onSave={() => void onSaveSection('finishing', finForm)}
      />

      <SectionCard
        title="Finishing Operations Catalog"
        subtitle="Binding, cutting, laminating, folding, and packaging services with default prices and wastage allowances."
      >
        {canEdit && (
          <form onSubmit={createFinishing} className="grid gap-3 sm:grid-cols-6 items-end">
            <FieldRow label="Code">
              <input
                type="text"
                placeholder="WIRE-O"
                className="app-input w-full font-mono uppercase"
                value={finCode}
                onChange={e => setFinCode(e.target.value.toUpperCase())}
              />
            </FieldRow>
            <FieldRow label="Service Name" className="sm:col-span-2">
              <input
                type="text"
                placeholder="Wire-O Book Binding"
                className="app-input w-full"
                value={finName}
                onChange={e => setFinName(e.target.value)}
              />
            </FieldRow>
            <FieldRow label="Category">
              <select
                className="app-input w-full"
                value={finCat}
                onChange={e => setFinCat(e.target.value as any)}
              >
                <option value="binding">Binding</option>
                <option value="cutting">Cutting</option>
                <option value="laminating">Laminating</option>
                <option value="folding">Folding</option>
                <option value="collating">Collating</option>
                <option value="stapling">Stapling</option>
                <option value="packaging">Packaging</option>
                <option value="other">Other</option>
              </select>
            </FieldRow>
            <FieldRow label="Basis / Default Price">
              <div className="flex gap-1.5">
                <select
                  className="app-input w-24 text-2xs"
                  value={finBasis}
                  onChange={e => setFinBasis(e.target.value as any)}
                >
                  <option value="per_unit">/unit</option>
                  <option value="per_page">/page</option>
                  <option value="per_sheet">/sheet</option>
                  <option value="flat_job">flat</option>
                </select>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  className="app-input w-20 font-mono tabular-nums"
                  value={finPrice}
                  onChange={e => setFinPrice(e.target.value)}
                />
              </div>
            </FieldRow>
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1 text-2xs">
                <input
                  type="checkbox"
                  checked={finQc}
                  onChange={e => setFinQc(e.target.checked)}
                />
                QC
              </label>
              <Button type="submit" variant="primary" size="sm" loading={finBusy} icon={<Plus className="h-3.5 w-3.5" />}>
                Add
              </Button>
            </div>
          </form>
        )}

        <div className="surface overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table data-table-compact">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Operation</th>
                  <th>Category</th>
                  <th>Basis</th>
                  <th>Default Price</th>
                  <th>Waste %</th>
                  <th>QC Gate</th>
                  <th>Status</th>
                  {canEdit && <th className="text-right">Action</th>}
                </tr>
              </thead>
              <tbody>
                {payload.tables.finishingOptions.map(fo => (
                  <tr key={fo.id}>
                    <td className="font-mono font-semibold">{fo.code}</td>
                    <td className="font-medium">{fo.name}</td>
                    <td className="uppercase text-2xs text-slate-500">{fo.category}</td>
                    <td className="font-mono text-2xs">{fo.pricingBasis.replace('_', ' ')}</td>
                    <td className="font-mono tabular-nums">
                      {currency}
                      {fo.defaultPrice.toFixed(2)}
                    </td>
                    <td className="font-mono tabular-nums">{fo.defaultWastePct}%</td>
                    <td>
                      <StatusBadge tone={fo.requiresQc ? 'warning' : 'neutral'}>
                        {fo.requiresQc ? 'QC Required' : 'Optional'}
                      </StatusBadge>
                    </td>
                    <td>
                      <StatusBadge tone={fo.isActive ? 'success' : 'neutral'}>
                        {fo.isActive ? 'Active' : 'Inactive'}
                      </StatusBadge>
                    </td>
                    {canEdit && (
                      <td className="text-right whitespace-nowrap">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={async () => {
                            try {
                              await settingsApi.updateFinishingOption(fo.id, { isActive: !fo.isActive });
                              triggerShortcutNotice(
                                fo.isActive
                                  ? `Finishing option ${fo.code} deactivated`
                                  : `Finishing option ${fo.code} reactivated`
                              );
                              await onRefresh();
                            } catch (err: any) {
                              triggerShortcutNotice(err?.message || 'Failed to update finishing option', 'error');
                            }
                          }}
                        >
                          {fo.isActive ? 'Deactivate' : 'Reactivate'}
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </SectionCard>
    </div>
  );
};
