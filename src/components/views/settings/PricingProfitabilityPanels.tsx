import React, { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import {
  PricingRuleRow,
  ProfitMarkupRuleRow,
  settingsApi,
  TransportCostRateRow,
} from '../../../services/settingsApi';
import { Button, StatusBadge } from '../../common/ui';
import {
  FieldRow,
  SectionCard,
  SectionSaveBar,
  SettingsPanelProps,
  ToggleRow,
} from './SettingsSectionShell';

export const PricingProfitabilityPanels: React.FC<SettingsPanelProps> = ({
  destinationId,
  payload,
  canEdit,
  savingSection,
  onSaveSection,
  onRefresh,
}) => {
  const { triggerShortcutNotice, companyProfile, customers, inventoryItems } = useAccounting();
  const s = payload.settings;
  const currency = companyProfile.currency || 'K';

  const [markupForm, setMarkupForm] = useState(s.profitMarkups);
  const [priceForm, setPriceForm] = useState(s.pricingRules);
  const [transForm, setTransForm] = useState(s.transport);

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

  // Transport rate add
  const [tName, setTName] = useState('');
  const [tMethod, setTMethod] = useState<TransportCostRateRow['allocationMethod']>('flat_per_job');
  const [tZone, setTZone] = useState('');
  const [tAmount, setTAmount] = useState('0');
  const [tMin, setTMin] = useState('0');
  const [tFree, setTFree] = useState('');
  const [tEffective, setTEffective] = useState(() => new Date().toISOString().slice(0, 10));
  const [tBusy, setTBusy] = useState(false);

  useEffect(() => {
    setMarkupForm(s.profitMarkups);
    setPriceForm(s.pricingRules);
    setTransForm(s.transport);
  }, [s.profitMarkups, s.pricingRules, s.transport]);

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

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-2xs uppercase text-slate-500 dark:border-white/10 dark:text-slate-400">
                  <th className="py-2 pr-3 font-semibold">Rule</th>
                  <th className="py-2 pr-3 font-semibold">Scope</th>
                  <th className="py-2 pr-3 font-semibold">Method</th>
                  <th className="py-2 pr-3 font-semibold">Markup %</th>
                  <th className="py-2 pr-3 font-semibold">Min Margin</th>
                  {canEdit && <th className="py-2 text-right font-semibold">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                {payload.tables.profitMarkupRules.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-4 text-center text-slate-400">
                      No custom markup overrides added. Global markup applies.
                    </td>
                  </tr>
                ) : (
                  payload.tables.profitMarkupRules.map(r => (
                    <tr key={r.id}>
                      <td className="py-2 pr-3 font-medium">{r.name}</td>
                      <td className="py-2 pr-3 uppercase text-2xs text-slate-500">
                        {r.scope} {r.categoryName ? `· ${r.categoryName}` : ''}
                      </td>
                      <td className="py-2 pr-3">{r.calculationMethod.replace('_', ' ')}</td>
                      <td className="py-2 pr-3 font-mono tabular-nums">{r.markupPercent}%</td>
                      <td className="py-2 pr-3 font-mono tabular-nums">{r.minMarginPercent}%</td>
                      {canEdit && (
                        <td className="py-2 text-right">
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
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-2xs uppercase text-slate-500 dark:border-white/10 dark:text-slate-400">
                  <th className="py-2 pr-3 font-semibold">Rule</th>
                  <th className="py-2 pr-3 font-semibold">Type</th>
                  <th className="py-2 pr-3 font-semibold">Target</th>
                  <th className="py-2 pr-3 font-semibold">Mode</th>
                  <th className="py-2 pr-3 font-semibold">Value</th>
                  {canEdit && <th className="py-2 text-right font-semibold">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                {payload.tables.pricingRules.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-4 text-center text-slate-400">
                      No pricing rules registered yet.
                    </td>
                  </tr>
                ) : (
                  payload.tables.pricingRules.map(r => (
                    <tr key={r.id}>
                      <td className="py-2 pr-3 font-medium">{r.name}</td>
                      <td className="py-2 pr-3 text-2xs uppercase text-slate-500">{r.ruleType.replace('_', ' ')}</td>
                      <td className="py-2 pr-3 text-2xs">{r.customerTier || (r.customerId ? `Customer #${r.customerId}` : 'All')}</td>
                      <td className="py-2 pr-3 text-2xs">{r.priceMode.replace('_', ' ')}</td>
                      <td className="py-2 pr-3 font-mono tabular-nums">{r.ruleValue}</td>
                      {canEdit && (
                        <td className="py-2 text-right">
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
        </SectionCard>
      </div>
    );
  }

  // Destination 18: transport_cost_allocation
  const transDirty = JSON.stringify(transForm) !== JSON.stringify(s.transport);
  const addTransportRate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tName.trim()) return;
    setTBusy(true);
    try {
      await settingsApi.createTransportRate({
        name: tName.trim(),
        allocationMethod: tMethod,
        zoneName: tZone.trim() || null,
        rateAmount: Math.max(0, Number(tAmount) || 0),
        minCharge: Math.max(0, Number(tMin) || 0),
        freeThreshold: tFree ? Math.max(0, Number(tFree)) : null,
        effectiveFrom: tEffective,
        effectiveTo: null,
        isActive: true,
      });
      setTName('');
      setTZone('');
      triggerShortcutNotice('Transport rate saved');
      await onRefresh();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to add transport rate', 'error');
    } finally {
      setTBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <SectionCard
        title="Transport & Cost Allocation Policy"
        subtitle="Controls job-level transport costing, allocation methods, and default delivery fees."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldRow label="Default Allocation Method">
            <select
              className="app-input w-full"
              value={transForm.defaultAllocationMethod}
              disabled={!canEdit}
              onChange={e =>
                setTransForm({ ...transForm, defaultAllocationMethod: e.target.value as any })
              }
            >
              <option value="flat_per_job">Flat Charge Per Job / Dispatch</option>
              <option value="per_km">Per Kilometre Distance</option>
              <option value="per_kg">Per Kilogram Weight</option>
              <option value="percent_of_subtotal">Percent of Order Subtotal</option>
              <option value="zone">Delivery Zone Matrix</option>
            </select>
          </FieldRow>
          <FieldRow label={`Default Delivery Fee (${currency})`}>
            <input
              type="number"
              min={0}
              step="0.01"
              className="app-input w-full font-mono tabular-nums"
              value={transForm.defaultDeliveryFee}
              disabled={!canEdit}
              onChange={e =>
                setTransForm({
                  ...transForm,
                  defaultDeliveryFee: Math.max(0, Number(e.target.value) || 0),
                })
              }
            />
          </FieldRow>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <ToggleRow
            label="Enable Internal Transport Cost Allocation"
            checked={transForm.enableTransportAllocation}
            disabled={!canEdit}
            onChange={v => setTransForm({ ...transForm, enableTransportAllocation: v })}
          />
          <ToggleRow
            label="Allocate Transport Cost Into Printing Job Margin"
            checked={transForm.allocateTransportToJobCost}
            disabled={!canEdit}
            onChange={v => setTransForm({ ...transForm, allocateTransportToJobCost: v })}
          />
        </div>
      </SectionCard>

      <SectionSaveBar
        canEdit={canEdit}
        dirty={transDirty}
        saving={savingSection === 'transport'}
        onReset={() => setTransForm(s.transport)}
        onSave={() => void onSaveSection('transport', transForm)}
      />

      <SectionCard
        title="Scheduled & Zone Transport Cost Rates"
        subtitle="Effective-dated transport rates applied to delivery dispatches and job costing."
      >
        {canEdit && (
          <form onSubmit={addTransportRate} className="grid gap-3 sm:grid-cols-6 items-end">
            <FieldRow label="Rate Name" className="sm:col-span-2">
              <input
                type="text"
                placeholder="Metro Lilongwe Van Dispatch"
                className="app-input w-full"
                value={tName}
                onChange={e => setTName(e.target.value)}
              />
            </FieldRow>
            <FieldRow label="Method">
              <select
                className="app-input w-full"
                value={tMethod}
                onChange={e => setTMethod(e.target.value as any)}
              >
                <option value="flat_per_job">Flat / Job</option>
                <option value="per_km">Per Km</option>
                <option value="per_kg">Per Kg</option>
                <option value="percent_of_subtotal">% Subtotal</option>
                <option value="zone">Zone</option>
              </select>
            </FieldRow>
            <FieldRow label="Zone">
              <input
                type="text"
                placeholder="Zone A"
                className="app-input w-full"
                value={tZone}
                onChange={e => setTZone(e.target.value)}
              />
            </FieldRow>
            <FieldRow label="Rate / Effective">
              <div className="flex gap-1.5">
                <input
                  type="number"
                  step="0.01"
                  className="app-input w-20 font-mono tabular-nums"
                  value={tAmount}
                  onChange={e => setTAmount(e.target.value)}
                />
                <input
                  type="date"
                  className="app-input flex-1 font-mono text-2xs"
                  value={tEffective}
                  onChange={e => setTEffective(e.target.value)}
                />
              </div>
            </FieldRow>
            <Button type="submit" variant="primary" size="sm" loading={tBusy} icon={<Plus className="h-3.5 w-3.5" />}>
              Schedule Rate
            </Button>
          </form>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-2xs uppercase text-slate-500 dark:border-white/10 dark:text-slate-400">
                <th className="py-2 pr-3 font-semibold">Name</th>
                <th className="py-2 pr-3 font-semibold">Method</th>
                <th className="py-2 pr-3 font-semibold">Zone</th>
                <th className="py-2 pr-3 font-semibold">Rate</th>
                <th className="py-2 pr-3 font-semibold">Effective From</th>
                <th className="py-2 pr-3 font-semibold">Status</th>
                {canEdit && <th className="py-2 text-right font-semibold">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/5">
              {payload.tables.transportCostRates.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-4 text-center text-slate-400">
                    No scheduled transport rates configured yet.
                  </td>
                </tr>
              ) : (
                payload.tables.transportCostRates.map(r => (
                  <tr key={r.id}>
                    <td className="py-2 pr-3 font-medium">{r.name}</td>
                    <td className="py-2 pr-3 text-2xs uppercase text-slate-500">{r.allocationMethod.replace('_', ' ')}</td>
                    <td className="py-2 pr-3">{r.zoneName || 'All Zones'}</td>
                    <td className="py-2 pr-3 font-mono tabular-nums">
                      {r.allocationMethod === 'percent_of_subtotal'
                        ? `${r.rateAmount}%`
                        : `${currency}${r.rateAmount.toFixed(2)}`}
                    </td>
                    <td className="py-2 pr-3 font-mono tabular-nums">{r.effectiveFrom}</td>
                    <td className="py-2 pr-3">
                      <StatusBadge tone={r.isActive ? 'success' : 'neutral'}>
                        {r.isActive ? 'Active' : 'Inactive'}
                      </StatusBadge>
                    </td>
                    {canEdit && (
                      <td className="py-2 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={async () => {
                            await settingsApi.deleteTransportRate(r.id);
                            await onRefresh();
                          }}
                          icon={<Trash2 className="h-3.5 w-3.5 text-rose-500" />}
                        >
                          Remove
                        </Button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </SectionCard>
    </div>
  );
};
