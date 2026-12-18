import React, { useCallback, useEffect, useState } from 'react';
import { History, Percent, Plus, Tag, Trash2 } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { useAccounting } from '../../../context/AccountingContext';
import { appDialog } from '../../../design-system';
import {
  PricingRuleRow,
  ProfitMarkupRuleRow,
  settingsApi,
} from '../../../services/settingsApi';
import {
  transportReserveApi,
  type TransportExpenseCategoryRecord,
  type TransportReserveRateHistoryRecord,
  type TransportReserveSettingsRecord,
} from '../../../services/transportReserveApi';
import {
  Button,
  DataTableShell,
  EmptyState,
  ErrorState,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  StatusBadge,
  Textarea,
} from '../../common/ui';
import {
  FieldRow,
  SectionCard,
  SectionSaveBar,
  SettingsPanelProps,
  ToggleRow,
  useReportSettingsDirty,
} from './SettingsSectionShell';

const todayIso = () => new Date().toISOString().slice(0, 10);

export const PricingProfitabilityPanels: React.FC<SettingsPanelProps> = ({
  destinationId,
  payload,
  canEdit,
  savingSection,
  onSaveSection,
  onRefresh,
}) => {
  const { hasPermission } = useAuth();
  const { triggerShortcutNotice, companyProfile, customers, inventoryItems } = useAccounting();
  const s = payload.settings;
  const currency = companyProfile.currency || 'K';

  const canReadReserve = hasPermission('transport_reserve:read');
  const canManageReserve = hasPermission('transport_reserve:manage');

  const [markupForm, setMarkupForm] = useState(s.profitMarkups);
  const [priceForm, setPriceForm] = useState(s.pricingRules);

  // Markup rule add
  const [mName, setMName] = useState('');
  const [mScope, setMScope] = useState<ProfitMarkupRuleRow['scope']>('category');
  const [mCategory, setMCategory] = useState('');
  const [mMethod, setMMethod] = useState<ProfitMarkupRuleRow['calculationMethod']>('cost_plus');
  const [mPct, setMPct] = useState('35');
  const [mMinMargin, setMMinMargin] = useState('15');
  const [mBusy, setMBusy] = useState(false);

  // Pricing rule add
  const [pName, setPName] = useState('');
  const [pType, setPType] = useState<PricingRuleRow['ruleType']>('customer_tier');
  const [pTier, setPTier] = useState('school');
  const [pCustId, setPCustId] = useState('');
  const [pItemId, setPItemId] = useState('');
  const [pMinQty, setPMinQty] = useState('1');
  const [pMode, setPMode] = useState<PricingRuleRow['priceMode']>('percent_discount');
  const [pVal, setPVal] = useState('10');
  const [pFloor, setPFloor] = useState('');
  const [pBusy, setPBusy] = useState(false);

  // Transport Reserve Settings & Categories (Destination 18)
  const [reserveLoading, setReserveLoading] = useState(false);
  const [reserveError, setReserveError] = useState<string | null>(null);
  const [reserveSettingsData, setReserveSettingsData] = useState<{
    settings: TransportReserveSettingsRecord;
    history: TransportReserveRateHistoryRecord[];
  } | null>(null);
  const [categories, setCategories] = useState<TransportExpenseCategoryRecord[]>([]);
  const [rateInput, setRateInput] = useState('');
  const [effectiveDateInput, setEffectiveDateInput] = useState(todayIso);
  const [rateNotesInput, setRateNotesInput] = useState('');
  const [savingRate, setSavingRate] = useState(false);

  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<TransportExpenseCategoryRecord | null>(null);
  const [catNameInput, setCatNameInput] = useState('');
  const [catDescInput, setCatDescInput] = useState('');
  const [savingCategory, setSavingCategory] = useState(false);

  const loadReserveSettings = useCallback(async () => {
    if (!canReadReserve) return;
    setReserveLoading(true);
    setReserveError(null);
    try {
      const [settingsRes, catsRes] = await Promise.all([
        transportReserveApi.getSettings(),
        transportReserveApi.listCategories(true),
      ]);
      setReserveSettingsData(settingsRes);
      setRateInput(String(settingsRes.settings.reservePercentage));
      setCategories(catsRes.categories);
    } catch (err: any) {
      setReserveError(err?.message || 'Failed to load transport reserve settings');
    } finally {
      setReserveLoading(false);
    }
  }, [canReadReserve]);

  useEffect(() => {
    setMarkupForm(s.profitMarkups);
    setPriceForm(s.pricingRules);
  }, [s.profitMarkups, s.pricingRules]);

  useEffect(() => {
    if (destinationId === 'transport_cost_allocation' && canReadReserve) {
      void loadReserveSettings();
    }
  }, [destinationId, canReadReserve, loadReserveSettings]);

  const reserveDirty =
    destinationId === 'transport_cost_allocation' &&
    reserveSettingsData != null &&
    (rateInput !== String(reserveSettingsData.settings.reservePercentage) ||
      Boolean(rateNotesInput.trim()));
  useReportSettingsDirty(reserveDirty);

  if (destinationId === 'profit_markups') {
    const dirty = JSON.stringify(markupForm) !== JSON.stringify(s.profitMarkups);
    const addMarkupRule = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!mName.trim()) return;
      setMBusy(true);
      try {
        await settingsApi.createProfitMarkup({
          name: mName.trim(),
          scope: mScope,
          itemType: null,
          itemId: null,
          categoryName: mCategory.trim() || null,
          calculationMethod: mMethod,
          markupPercent: Number(mPct) || 0,
          minMarginPercent: Number(mMinMargin) || 0,
          allowLineOverride: true,
          priority: 100,
          isActive: true,
        });
        setMName('');
        setMCategory('');
        triggerShortcutNotice('Markup rule saved');
        await onRefresh();
      } catch (err: any) {
        triggerShortcutNotice(err?.message || 'Failed to add markup rule', 'error');
      } finally {
        setMBusy(false);
      }
    };

    return (
      <div className="space-y-5">
        <SectionCard
          title="Global Profit Markup Policy"
          subtitle="Sets company-wide cost-plus or gross-margin targets and warns operators when estimates drop below floor margins."
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FieldRow label="Default Global Markup (%)">
              <input
                type="number"
                step="0.5"
                min={0}
                max={500}
                className="app-input w-full font-mono tabular-nums"
                value={markupForm.defaultGlobalMarkupPct}
                disabled={!canEdit}
                onChange={e =>
                  setMarkupForm({
                    ...markupForm,
                    defaultGlobalMarkupPct: Math.max(0, Number(e.target.value) || 0),
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Markup Calculation Method">
              <select
                className="app-input w-full"
                value={markupForm.defaultCalculationMethod}
                disabled={!canEdit}
                onChange={e =>
                  setMarkupForm({ ...markupForm, defaultCalculationMethod: e.target.value as any })
                }
              >
                <option value="cost_plus">Cost-Plus (Cost × (1 + Markup%))</option>
                <option value="gross_margin">Target Gross Margin (Cost / (1 - Margin%))</option>
              </select>
            </FieldRow>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <ToggleRow
              label="Allow Line-Item Markup Overrides"
              checked={markupForm.allowLineItemMarkupOverride}
              disabled={!canEdit}
              onChange={v => setMarkupForm({ ...markupForm, allowLineItemMarkupOverride: v })}
            />
            <ToggleRow
              label="Warn When Quote or Job Falls Below Target Margin"
              checked={markupForm.warnBelowTargetMargin}
              disabled={!canEdit}
              onChange={v => setMarkupForm({ ...markupForm, warnBelowTargetMargin: v })}
            />
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'profitMarkups'}
          onReset={() => setMarkupForm(s.profitMarkups)}
          onSave={() => void onSaveSection('profitMarkups', markupForm)}
        />

        <SectionCard
          title="Category, Product & Service Markup Rules"
          subtitle="Granular markup rules evaluated by priority."
        >
          {canEdit && (
            <form onSubmit={addMarkupRule} className="grid gap-3 sm:grid-cols-6 items-end">
              <FieldRow label="Rule Name" className="sm:col-span-2">
                <input
                  type="text"
                  placeholder="Exam Printing Target"
                  className="app-input w-full"
                  value={mName}
                  onChange={e => setMName(e.target.value)}
                />
              </FieldRow>
              <FieldRow label="Scope">
                <select
                  className="app-input w-full"
                  value={mScope}
                  onChange={e => setMScope(e.target.value as any)}
                >
                  <option value="global">Global</option>
                  <option value="category">Category</option>
                  <option value="product">Product</option>
                  <option value="service">Service</option>
                </select>
              </FieldRow>
              <FieldRow label="Category / Tag">
                <input
                  type="text"
                  placeholder="printing_service"
                  className="app-input w-full"
                  value={mCategory}
                  onChange={e => setMCategory(e.target.value)}
                />
              </FieldRow>
              <FieldRow label="Markup % / Floor %">
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    className="app-input w-20 font-mono tabular-nums"
                    value={mPct}
                    onChange={e => setMPct(e.target.value)}
                  />
                  <input
                    type="number"
                    className="app-input w-20 font-mono tabular-nums"
                    value={mMinMargin}
                    onChange={e => setMMinMargin(e.target.value)}
                  />
                </div>
              </FieldRow>
              <Button type="submit" variant="primary" size="sm" loading={mBusy} icon={<Plus className="h-3.5 w-3.5" />}>
                Add Rule
              </Button>
            </form>
          )}

          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="data-table data-table-compact">
                <thead>
                  <tr>
                    <th>Rule</th>
                    <th>Scope</th>
                    <th>Method</th>
                    <th>Markup %</th>
                    <th>Min Margin</th>
                    {canEdit && <th className="text-right">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {payload.tables.profitMarkupRules.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-4 text-center text-slate-400">
                        No custom markup overrides added. Global markup applies.
                      </td>
                    </tr>
                  ) : (
                    payload.tables.profitMarkupRules.map(r => (
                      <tr key={r.id}>
                        <td className="font-medium">{r.name}</td>
                        <td className="uppercase text-2xs text-slate-500">
                          {r.scope} {r.categoryName ? `· ${r.categoryName}` : ''}
                        </td>
                        <td>{r.calculationMethod.replace('_', ' ')}</td>
                        <td className="font-mono tabular-nums">{r.markupPercent}%</td>
                        <td className="font-mono tabular-nums">{r.minMarginPercent}%</td>
                        {canEdit && (
                          <td className="text-right">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={async () => {
                                await settingsApi.deleteProfitMarkup(r.id);
                                await onRefresh();
                              }}
                              icon={<Trash2 className="h-3.5 w-3.5 text-rose-500" />}
                            >
                              Delete
                            </Button>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </SectionCard>
      </div>
    );
  }

  if (destinationId === 'pricing_rules') {
    const dirty = JSON.stringify(priceForm) !== JSON.stringify(s.pricingRules);
    const addPricingRule = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!pName.trim()) return;
      setPBusy(true);
      try {
        await settingsApi.createPricingRule({
          name: pName.trim(),
          ruleType: pType,
          customerId: pCustId ? Number(pCustId) : null,
          customerTier: pTier.trim() || null,
          itemId: pItemId ? Number(pItemId) : null,
          itemType: null,
          minQty: Math.max(1, Number(pMinQty) || 1),
          priceMode: pMode,
          ruleValue: Number(pVal) || 0,
          minSellingPrice: pFloor ? Number(pFloor) : null,
          priority: 100,
          effectiveFrom: null,
          effectiveTo: null,
          isActive: true,
        });
        setPName('');
        triggerShortcutNotice('Pricing rule saved');
        await onRefresh();
      } catch (err: any) {
        triggerShortcutNotice(err?.message || 'Failed to add pricing rule', 'error');
      } finally {
        setPBusy(false);
      }
    };

    return (
      <div className="space-y-5">
        <SectionCard
          title="Margin Protection & Pricing Precedence"
          subtitle="Protects profitability by enforcing minimum margins and defining which pricing rule wins."
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FieldRow label="Rule Evaluation Precedence">
              <select
                className="app-input w-full"
                value={priceForm.pricingPrecedence}
                disabled={!canEdit}
                onChange={e =>
                  setPriceForm({ ...priceForm, pricingPrecedence: e.target.value as any })
                }
              >
                <option value="customer_specific">Customer-Specific Rate First</option>
                <option value="tier_volume">Customer Tier &amp; Volume Break First</option>
                <option value="product_rule">Product / Service Rate Card First</option>
                <option value="markup_default">Global Profit Markup Fallback</option>
              </select>
            </FieldRow>
            <FieldRow label="Default Minimum Margin Floor (%)">
              <input
                type="number"
                step="0.5"
                min={0}
                max={95}
                className="app-input w-full font-mono tabular-nums"
                value={priceForm.defaultMinimumMarginPct}
                disabled={!canEdit}
                onChange={e =>
                  setPriceForm({
                    ...priceForm,
                    defaultMinimumMarginPct: Math.max(0, Number(e.target.value) || 0),
                  })
                }
              />
            </FieldRow>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <ToggleRow
              label="Enforce Minimum Selling Prices"
              checked={priceForm.enforceMinimumSellingPrice}
              disabled={!canEdit}
              onChange={v => setPriceForm({ ...priceForm, enforceMinimumSellingPrice: v })}
            />
            <ToggleRow
              label="Block Below-Cost Sales"
              description="Hard block invoices/POS lines priced below recorded item unit cost."
              checked={priceForm.blockBelowCostSales}
              disabled={!canEdit}
              onChange={v => setPriceForm({ ...priceForm, blockBelowCostSales: v })}
            />
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'pricingRules'}
          onReset={() => setPriceForm(s.pricingRules)}
          onSave={() => void onSaveSection('pricingRules', priceForm)}
        />

        <SectionCard
          title="Customer, Volume & Product Pricing Rules"
          subtitle="Structured commercial price overrides and minimum selling floors."
        >
          {canEdit && (
            <form onSubmit={addPricingRule} className="grid gap-3 sm:grid-cols-6 items-end">
              <FieldRow label="Rule Name" className="sm:col-span-2">
                <input
                  type="text"
                  placeholder="Secondary School Bulk Rate"
                  className="app-input w-full"
                  value={pName}
                  onChange={e => setPName(e.target.value)}
                />
              </FieldRow>
              <FieldRow label="Rule Type">
                <select
                  className="app-input w-full"
                  value={pType}
                  onChange={e => setPType(e.target.value as any)}
                >
                  <option value="customer_tier">Customer Tier</option>
                  <option value="customer_specific">Customer Specific</option>
                  <option value="volume_discount">Volume Discount</option>
                  <option value="product_pricing">Product Pricing</option>
                  <option value="service_pricing">Service Pricing</option>
                </select>
              </FieldRow>
              <FieldRow label="Customer / Tier">
                {pType === 'customer_specific' ? (
                  <select
                    className="app-input w-full"
                    value={pCustId}
                    onChange={e => setPCustId(e.target.value)}
                  >
                    <option value="">Any customer</option>
                    {customers.slice(0, 60).map(c => (
                      <option key={c.id} value={c.id}>{c.companyName || c.name}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    placeholder="school / corporate"
                    className="app-input w-full"
                    value={pTier}
                    onChange={e => setPTier(e.target.value)}
                  />
                )}
              </FieldRow>
              <FieldRow label="Item (Optional)">
                <select
                  className="app-input w-full"
                  value={pItemId}
                  onChange={e => setPItemId(e.target.value)}
                >
                  <option value="">All items</option>
                  {inventoryItems.slice(0, 60).map(i => (
                    <option key={i.id} value={i.id}>{i.name}</option>
                  ))}
                </select>
              </FieldRow>
              <div className="flex gap-1.5 items-end">
                <FieldRow label="Value" className="flex-1">
                  <input
                    type="number"
                    step="0.01"
                    className="app-input w-full font-mono tabular-nums"
                    value={pVal}
                    onChange={e => setPVal(e.target.value)}
                  />
                </FieldRow>
                <Button type="submit" variant="primary" size="sm" loading={pBusy} icon={<Plus className="h-3.5 w-3.5" />}>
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
                    <th>Rule</th>
                    <th>Type</th>
                    <th>Target</th>
                    <th>Mode</th>
                    <th>Value</th>
                    {canEdit && <th className="text-right">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {payload.tables.pricingRules.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-4 text-center text-slate-400">
                        No pricing rules registered yet.
                      </td>
                    </tr>
                  ) : (
                    payload.tables.pricingRules.map(r => (
                      <tr key={r.id}>
                        <td className="font-medium">{r.name}</td>
                        <td className="text-2xs uppercase text-slate-500">{r.ruleType.replace('_', ' ')}</td>
                        <td className="text-2xs">{r.customerTier || (r.customerId ? `Customer #${r.customerId}` : 'All')}</td>
                        <td className="text-2xs">{r.priceMode.replace('_', ' ')}</td>
                        <td className="font-mono tabular-nums">{r.ruleValue}</td>
                        {canEdit && (
                          <td className="text-right">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={async () => {
                                await settingsApi.deletePricingRule(r.id);
                                await onRefresh();
                              }}
                              icon={<Trash2 className="h-3.5 w-3.5 text-rose-500" />}
                            >
                              Delete
                            </Button>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </SectionCard>
      </div>
    );
  }

  // Destination 18: transport_cost_allocation (Transport Reserve Settings)
  const handleSaveReserveRate = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(rateInput);
    if (!Number.isFinite(num) || num < 0 || num > 100) {
      triggerShortcutNotice('Reserve percentage must be between 0 and 100.', 'warning');
      return;
    }

    const ok = await appDialog.confirm({
      title: `Set Transport Reserve Rate to ${num}%?`,
      message:
        'Changing the reserve percentage applies ONLY to new sales invoices created after this change. Previously created invoices and contributions will not be recalculated.',
      confirmLabel: 'Save New Percentage',
      tone: 'brand',
    });
    if (!ok) return;

    setSavingRate(true);
    try {
      const updated = await transportReserveApi.updateSettings({
        reservePercentage: rateInput,
        effectiveDate: effectiveDateInput,
        notes: rateNotesInput.trim() || undefined,
      });
      setReserveSettingsData(updated);
      setRateInput(String(updated.settings.reservePercentage));
      setRateNotesInput('');
      triggerShortcutNotice(`Reserve percentage updated to ${updated.settings.reservePercentage}%`, 'success');
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to update reserve percentage', 'error');
    } finally {
      setSavingRate(false);
    }
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCategory(true);
    try {
      if (editingCategory) {
        await transportReserveApi.updateCategory(editingCategory.id, {
          name: catNameInput.trim(),
          description: catDescInput.trim() || null,
        });
        triggerShortcutNotice('Transport expense category updated.', 'success');
      } else {
        await transportReserveApi.createCategory({
          name: catNameInput.trim(),
          description: catDescInput.trim() || undefined,
        });
        triggerShortcutNotice('Transport expense category added.', 'success');
      }
      setCategoryModalOpen(false);
      await loadReserveSettings();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to save category', 'error');
    } finally {
      setSavingCategory(false);
    }
  };

  const handleToggleCategoryActive = async (cat: TransportExpenseCategoryRecord) => {
    try {
      await transportReserveApi.updateCategory(cat.id, { isActive: !cat.isActive });
      triggerShortcutNotice(
        cat.isActive
          ? `Category "${cat.name}" deactivated (historical records preserved).`
          : `Category "${cat.name}" reactivated.`,
        'success'
      );
      await loadReserveSettings();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to update category status', 'error');
    }
  };

  if (!canReadReserve) {
    return (
      <InlineAlert tone="warning">
        You do not have permission to view Transport Reserve settings.
      </InlineAlert>
    );
  }

  if (reserveLoading && !reserveSettingsData) {
    return <LoadingState label="Loading Transport Reserve settings..." rows={4} />;
  }

  if (reserveError && !reserveSettingsData) {
    return (
      <ErrorState
        title="Could not load Transport Reserve settings"
        message={reserveError}
        onRetry={() => void loadReserveSettings()}
      />
    );
  }

  return (
    <div className="space-y-5">
      {reserveSettingsData && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <SectionCard
              title="Sales Reserve Percentage"
              subtitle="Configured uniform percentage reserved internally from every sales invoice subtotal excluding tax."
              actions={<Percent className="h-4 w-4 text-slate-400" />}
            >
              {!canManageReserve && (
                <div className="mb-4">
                  <InlineAlert tone="info">
                    Only Administrators may change the transport reserve percentage. You have read-only access.
                  </InlineAlert>
                </div>
              )}
              <form onSubmit={e => void handleSaveReserveRate(e)} className="space-y-4">
                <FormField
                  label="Reserve Percentage (%)"
                  hint="Enter a value from 0 to 100. Applies only to future sales invoices created after saving."
                  required
                >
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    disabled={!canManageReserve}
                    value={rateInput}
                    onChange={e => setRateInput(e.target.value)}
                  />
                </FormField>

                <FormField label="Effective Date" required>
                  <Input
                    type="date"
                    disabled={!canManageReserve}
                    value={effectiveDateInput}
                    onChange={e => setEffectiveDateInput(e.target.value)}
                  />
                </FormField>

                <FormField label="Change Reason / Audit Note">
                  <Textarea
                    rows={2}
                    disabled={!canManageReserve}
                    placeholder="Reason for adjusting reserve percentage..."
                    value={rateNotesInput}
                    onChange={e => setRateNotesInput(e.target.value)}
                  />
                </FormField>

                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-2xs text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-400">
                  <div>
                    <strong>Active Rate:</strong> {reserveSettingsData.settings.reservePercentage}% (effective{' '}
                    {reserveSettingsData.settings.effectiveDate})
                  </div>
                  <div>
                    <strong>Formula:</strong> Invoice Subtotal (Excl. Tax) × {reserveSettingsData.settings.reservePercentage}%
                  </div>
                </div>

                {canManageReserve && (
                  <Button type="submit" variant="primary" loading={savingRate}>
                    Save Reserve Percentage
                  </Button>
                )}
              </form>
            </SectionCard>
          </div>

          <div className="lg:col-span-7">
            <SectionCard
              title="Reserve Rate Change History"
              subtitle="Immutable audit log of all administrator percentage updates."
              actions={<History className="h-4 w-4 text-slate-400" />}
            >
              {reserveSettingsData.history.length === 0 ? (
                <EmptyState
                  title="No percentage changes recorded"
                  description="Updates to the reserve percentage will appear here with user, date, and effective date."
                />
              ) : (
                <DataTableShell>
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10">
                        <th className="py-2 pr-3">Recorded At</th>
                        <th className="py-2 pr-3">Effective Date</th>
                        <th className="py-2 pr-3 text-right">Previous %</th>
                        <th className="py-2 pr-3 text-right">New %</th>
                        <th className="py-2 pr-3">Changed By</th>
                        <th className="py-2">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                      {reserveSettingsData.history.map(h => (
                        <tr key={h.id}>
                          <td className="py-2 pr-3 whitespace-nowrap text-slate-500">
                            {h.createdAt.slice(0, 16).replace('T', ' ')}
                          </td>
                          <td className="py-2 pr-3 font-mono">{h.effectiveDate}</td>
                          <td className="py-2 pr-3 text-right font-mono">
                            {h.previousPercentage != null ? `${h.previousPercentage}%` : '—'}
                          </td>
                          <td className="py-2 pr-3 text-right font-mono font-bold text-brand-600 dark:text-brand-400">
                            {h.newPercentage}%
                          </td>
                          <td className="py-2 pr-3">{h.changedByUsername || 'system'}</td>
                          <td className="py-2 text-slate-600 dark:text-slate-400">{h.notes || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>
              )}
            </SectionCard>
          </div>
        </div>
      )}

      <SectionCard
        title="Transport Expense Categories"
        subtitle="Manage categories available when recording transport expenses. Deactivating preserves historical expense records."
        actions={
          canManageReserve ? (
            <Button
              variant="primary"
              size="sm"
              icon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => {
                setEditingCategory(null);
                setCatNameInput('');
                setCatDescInput('');
                setCategoryModalOpen(true);
              }}
            >
              Add Category
            </Button>
          ) : undefined
        }
      >
        <DataTableShell>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10">
                <th className="py-2 pr-3">Category Name</th>
                <th className="py-2 pr-3">Description</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3 text-right">Expenses Used</th>
                {canManageReserve && <th className="py-2 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
              {categories.length === 0 ? (
                <tr>
                  <td colSpan={canManageReserve ? 5 : 4} className="py-4 text-center text-slate-400">
                    No transport expense categories configured yet.
                  </td>
                </tr>
              ) : (
                categories.map(cat => (
                  <tr key={cat.id}>
                    <td className="py-2.5 pr-3 font-medium text-slate-900 dark:text-white">
                      {cat.name}{' '}
                      {cat.isDefault && (
                        <span className="ml-1 text-2xs text-slate-400">(Default)</span>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-600 dark:text-slate-400">{cat.description || '—'}</td>
                    <td className="py-2.5 pr-3">
                      <StatusBadge tone={cat.isActive ? 'success' : 'neutral'}>
                        {cat.isActive ? 'Active' : 'Inactive'}
                      </StatusBadge>
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono">{cat.usageCount}</td>
                    {canManageReserve && (
                      <td className="py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              setEditingCategory(cat);
                              setCatNameInput(cat.name);
                              setCatDescInput(cat.description || '');
                              setCategoryModalOpen(true);
                            }}
                          >
                            Edit
                          </Button>
                          <Button
                            variant={cat.isActive ? 'ghost' : 'emerald'}
                            size="sm"
                            onClick={() => void handleToggleCategoryActive(cat)}
                          >
                            {cat.isActive ? 'Deactivate' : 'Reactivate'}
                          </Button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </DataTableShell>
      </SectionCard>

      <ModalShell open={categoryModalOpen} onClose={() => setCategoryModalOpen(false)} size="md" centered>
        <ModalHeader
          title={editingCategory ? 'Edit Transport Category' : 'New Transport Category'}
          icon={<Tag className="h-4 w-4" />}
          onClose={() => setCategoryModalOpen(false)}
        />
        <form id="settings-tr-cat-form" onSubmit={e => void handleSaveCategory(e)}>
          <ModalBody>
            <FormField label="Category Name" required>
              <Input
                required
                placeholder="e.g. Weighbridge fees"
                value={catNameInput}
                onChange={e => setCatNameInput(e.target.value)}
              />
            </FormField>
            <FormField label="Description">
              <Textarea
                rows={2}
                placeholder="Optional description of expenses covered by this category..."
                value={catDescInput}
                onChange={e => setCatDescInput(e.target.value)}
              />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setCategoryModalOpen(false)}
            form="settings-tr-cat-form"
            submitLabel={editingCategory ? 'Save Category' : 'Create Category'}
            busy={savingCategory}
          />
        </form>
      </ModalShell>
    </div>
  );
};
