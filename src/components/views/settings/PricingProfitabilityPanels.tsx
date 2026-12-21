import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRight, History, Percent, Plus, ShieldCheck, Tag, Trash2 } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { useAccounting } from '../../../context/AccountingContext';
import { appDialog } from '../../../design-system';
import {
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
  const { triggerShortcutNotice, companyProfile, setCurrentView } = useAccounting();
  const s = payload.settings;
  const currency = companyProfile.currency || 'K';

  const canReadReserve = hasPermission('transport_reserve:read');
  const canManageReserve = hasPermission('transport_reserve:manage');
  const canEditPolicies = canEdit || hasPermission('pricing:policies:manage');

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
                    <th>Status</th>
                    {canEdit && <th className="text-right">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {payload.tables.profitMarkupRules.length === 0 ? (
                    <tr>
                      <td colSpan={canEdit ? 7 : 6} className="py-4 text-center text-slate-400">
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
                        <td>
                          <StatusBadge tone={r.isActive ? 'success' : 'neutral'}>
                            {r.isActive ? 'Active' : 'Inactive'}
                          </StatusBadge>
                        </td>
                        {canEdit && (
                          <td className="text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={async () => {
                                  try {
                                    await settingsApi.updateProfitMarkup(r.id, { isActive: !r.isActive });
                                    triggerShortcutNotice(
                                      r.isActive
                                        ? `Markup rule "${r.name}" deactivated`
                                        : `Markup rule "${r.name}" reactivated`
                                    );
                                    await onRefresh();
                                  } catch (err: any) {
                                    triggerShortcutNotice(err?.message || 'Failed to update markup rule', 'error');
                                  }
                                }}
                              >
                                {r.isActive ? 'Deactivate' : 'Reactivate'}
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={async () => {
                                  const ok = await appDialog.confirm({
                                    title: `Delete "${r.name}"?`,
                                    message: 'Remove this markup rule? Consider deactivating instead to keep configuration history.',
                                    confirmLabel: 'Delete Rule',
                                    cancelLabel: 'Cancel',
                                    destructive: true,
                                  });
                                  if (!ok) return;
                                  try {
                                    await settingsApi.deleteProfitMarkup(r.id);
                                    triggerShortcutNotice('Markup rule deleted');
                                    await onRefresh();
                                  } catch (err: any) {
                                    triggerShortcutNotice(err?.message || 'Failed to delete markup rule', 'error');
                                  }
                                }}
                                icon={<Trash2 className="h-3.5 w-3.5 text-rose-500" />}
                              >
                                Delete
                              </Button>
                            </div>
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
    const availableRoles = ['Administrator', 'Accountant', 'Bookkeeper', 'ProductionManager'];
    const selectedRoles = Array.isArray(priceForm.exceptionalPricingRoles)
      ? priceForm.exceptionalPricingRoles
      : ['Administrator', 'Accountant'];

    const toggleRole = (role: string) => {
      if (!canEditPolicies) return;
      setPriceForm(prev => {
        const cur = Array.isArray(prev.exceptionalPricingRoles) ? prev.exceptionalPricingRoles : ['Administrator'];
        const next = cur.includes(role) ? cur.filter(r => r !== role) : [...cur, role];
        return { ...prev, exceptionalPricingRoles: next.length > 0 ? next : ['Administrator'] };
      });
    };

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#146b60] dark:text-emerald-400" />
            <div>
              <div className="text-xs font-semibold text-slate-900 dark:text-white">
                Global Pricing Policies Only
              </div>
              <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300">
                Customer segments, price lists, product/service rates, quantity tiers, promotions, bulk updates, and pricing simulation are managed operationally inside Customers Hub and Customer Detail.
              </p>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setCurrentView('segments-pricing')}
          >
            Open Segments &amp; Price Lists
            <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
          </Button>
        </div>

        <SectionCard
          title="Policy Status & Evaluation Precedence"
          subtitle="Controls whether the automated pricing engine is active and how competing rules are ranked across POS, Quotes, and Invoices."
        >
          <ToggleRow
            label="Activate Automated Pricing Policies"
            description="When suspended, only standard item selling prices apply and promotional/tier/negotiated rules are bypassed until reactivated."
            checked={priceForm.pricingPoliciesActive !== false}
            disabled={!canEditPolicies}
            onChange={v => setPriceForm({ ...priceForm, pricingPoliciesActive: v })}
          />
          <FieldRow
            label="Pricing Rule Evaluation Precedence"
            hint="Deterministic 7-tier order: (1) Valid contract-specific agreed price, (2) Approved customer negotiated price, (3) Customer-specific promo, (4) Assigned price list, (5) Standard promo, (6) Segment pricing, (7) Standard selling price."
          >
            <select
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
              value={priceForm.pricingPrecedence}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, pricingPrecedence: e.target.value as any })}
            >
              <option value="deterministic_7_tier">Deterministic 7-tier precedence (Recommended)</option>
              <option value="customer_specific">Customer-specific first</option>
              <option value="tier_volume">Promotions &amp; volume tiers first</option>
              <option value="lowest_price">Lowest eligible price for customer</option>
              <option value="product_rule">Product/service rule first</option>
              <option value="markup_default">Cost-plus markup default first</option>
            </select>
          </FieldRow>
          <FieldRow
            label="Default Pricing Behaviour (No Matching Rule)"
            hint="Determines what price is returned when no customer, contract, promo, or price-list rule applies."
          >
            <select
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
              value={priceForm.defaultPricingBehavior || 'standard_price'}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, defaultPricingBehavior: e.target.value as any })}
            >
              <option value="standard_price">Use standard item selling price</option>
              <option value="cost_plus_markup">Calculate from authoritative cost + global markup</option>
              <option value="require_price_list">Require explicit price-list assignment</option>
            </select>
          </FieldRow>
          <FieldRow
            label="Branch / Site Policy Inheritance"
            hint="Controls whether warehouse/counter-scoped pricing overrides can specialize Head Office rules."
          >
            <select
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
              value={priceForm.branchPolicyInheritance || 'inherit_head_office'}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, branchPolicyInheritance: e.target.value as any })}
            >
              <option value="inherit_head_office">Inherit Head Office pricing rules uniformly</option>
              <option value="allow_branch_override">Allow warehouse / counter-level overrides</option>
            </select>
          </FieldRow>
          <FieldRow
            label="Policy Effective Date"
            hint="Optional start date for when these global pricing policy rules take effect."
          >
            <Input
              type="date"
              value={priceForm.policyEffectiveFrom || ''}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, policyEffectiveFrom: e.target.value || null })}
            />
          </FieldRow>
        </SectionCard>

        <SectionCard
          title="Financial Protection & Margin Guardrails"
          subtitle="Enforced server-side after rule resolution. Higher-precedence contracts or promotions can never bypass these financial controls."
        >
          <ToggleRow
            label="Enforce Minimum Selling Price Floor"
            description="Automatically clamps resolved prices upward to the higher of the rule's minimum selling price or the minimum gross margin floor."
            checked={priceForm.enforceMinimumSellingPrice}
            disabled={!canEditPolicies}
            onChange={v => setPriceForm({ ...priceForm, enforceMinimumSellingPrice: v })}
          />
          <FieldRow
            label="Default Minimum Gross Margin (%)"
            hint="Calculated strictly as (Selling Price − Cost) / Selling Price × 100 — never markup."
          >
            <Input
              type="number"
              min={0}
              max={99}
              step="0.5"
              value={priceForm.defaultMinimumMarginPct}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, defaultMinimumMarginPct: Number(e.target.value) })}
            />
          </FieldRow>
          <ToggleRow
            label="Block Below-Cost Sales"
            description="Prevents POS checkouts, invoices, and bulk price updates from selling below authoritative unit cost."
            checked={priceForm.blockBelowCostSales}
            disabled={!canEditPolicies}
            onChange={v => setPriceForm({ ...priceForm, blockBelowCostSales: v })}
          />
          <ToggleRow
            label="Allow Below-Cost Exceptions with Approval"
            description="Permits creating a pending below-cost rule or contract exception only when routed through maker-checker approval."
            checked={priceForm.allowBelowCostWithApproval !== false}
            disabled={!canEditPolicies}
            onChange={v => setPriceForm({ ...priceForm, allowBelowCostWithApproval: v })}
          />
        </SectionCard>

        <SectionCard
          title="Discount Stacking, Promotions & Quantity Policies"
          subtitle="Defines how overlapping discounts, promotional campaigns, and bulk quantity tiers interact."
        >
          <FieldRow
            label="Discount Stacking Policy"
            hint="Highest precedence selects one winning rule; stack compatible applies eligible percent discounts sequentially up to the cap."
          >
            <select
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
              value={priceForm.discountStackingPolicy || 'highest_precedence'}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, discountStackingPolicy: e.target.value as any })}
            >
              <option value="highest_precedence">Apply highest-precedence rule only</option>
              <option value="best_for_customer">Apply single lowest price for customer</option>
              <option value="stack_compatible">Stack compatible discounts up to cap</option>
              <option value="no_stacking">Strict no-stacking (exclusive)</option>
            </select>
          </FieldRow>
          <FieldRow
            label="Maximum Stacked Discount Cap (%)"
            hint="Hard ceiling applied when compatible discounts or promotions stack."
          >
            <Input
              type="number"
              min={0}
              max={100}
              step="1"
              value={priceForm.maxStackedDiscountPct ?? 35}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, maxStackedDiscountPct: Number(e.target.value) })}
            />
          </FieldRow>
          <FieldRow
            label="Promotion Compatibility Policy"
            hint="Controls whether promotional campaigns replace or combine with segment and volume discounts."
          >
            <select
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
              value={priceForm.promotionCompatibility || 'exclusive'}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, promotionCompatibility: e.target.value as any })}
            >
              <option value="exclusive">Exclusive — promotion replaces other discounts</option>
              <option value="stack_with_segment">Stack with segment discount</option>
              <option value="stack_with_volume">Stack with quantity / volume tiers</option>
              <option value="stack_all_capped">Stack all compatible rules (capped)</option>
            </select>
          </FieldRow>
          <FieldRow
            label="Quantity-Discount Evaluation Policy"
            hint="Determines how volume brackets are evaluated when a customer buys qualifying quantities."
          >
            <select
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
              value={priceForm.quantityDiscountPolicy || 'apply_best_tier'}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, quantityDiscountPolicy: e.target.value as any })}
            >
              <option value="apply_best_tier">Apply best eligible quantity tier</option>
              <option value="apply_matching_bracket">Apply exact matching min/max bracket</option>
              <option value="disabled">Disable volume discounts globally</option>
            </select>
          </FieldRow>
          <FieldRow
            label="Selling-Price Adjustment Order"
            hint="Controls whether authorized selling-price adjustments apply before discounts (e.g. Base + Adj − Disc%) or after discounts."
          >
            <select
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
              value={priceForm.adjustmentApplicationOrder || 'before_discount'}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, adjustmentApplicationOrder: e.target.value as any })}
            >
              <option value="before_discount">Apply adjustments before discounts (recommended)</option>
              <option value="after_discount">Apply adjustments after discounts</option>
            </select>
          </FieldRow>
          <ToggleRow
            label="Allow Manual Document Discounts"
            description="When disabled, ad-hoc manual discounts entered on invoices or quotations are rejected server-side."
            checked={priceForm.allowManualDiscounts !== false}
            disabled={!canEditPolicies}
            onChange={v => setPriceForm({ ...priceForm, allowManualDiscounts: v })}
          />
          <FieldRow
            label="Maximum Manual Discount (%)"
            hint="Upper ceiling enforced server-side on manual transaction discounts across Quotes and Invoices."
          >
            <Input
              type="number"
              min={0}
              max={100}
              step="1"
              value={priceForm.maxManualDiscountPct ?? 25}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, maxManualDiscountPct: Number(e.target.value) })}
            />
          </FieldRow>
          <ToggleRow
            label="Allow Manual Price Overrides"
            description="When disabled, POS, Quotes, and Invoices strictly lock line rates to the authoritative pricing engine output."
            checked={priceForm.allowManualPriceOverrides !== false}
            disabled={!canEditPolicies}
            onChange={v => setPriceForm({ ...priceForm, allowManualPriceOverrides: v })}
          />
        </SectionCard>

        <SectionCard
          title="Approval Thresholds & Exceptional Pricing Permissions"
          subtitle="High-discount, low-margin, or below-cost pricing rules automatically pause in Pending Approval until reviewed."
        >
          <FieldRow
            label="Discount Approval Threshold (%)"
            hint="Percent discounts at or above this threshold require maker-checker approval before activating."
          >
            <Input
              type="number"
              min={0}
              max={100}
              step="1"
              value={priceForm.approvalThresholdDiscountPct ?? 15}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, approvalThresholdDiscountPct: Number(e.target.value) })}
            />
          </FieldRow>
          <FieldRow
            label="Low-Margin Approval Threshold (%)"
            hint="Rules yielding a gross margin below this percentage require approval before taking effect."
          >
            <Input
              type="number"
              min={0}
              max={99}
              step="0.5"
              value={priceForm.approvalThresholdBelowMarginPct ?? 15}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, approvalThresholdBelowMarginPct: Number(e.target.value) })}
            />
          </FieldRow>
          <FieldRow
            label="Price-Reduction Approval Threshold (%)"
            hint="Selling-price decreases or adjustments reducing the base selling price by this % or more require maker-checker approval."
          >
            <Input
              type="number"
              min={0}
              max={100}
              step="1"
              value={priceForm.approvalThresholdPriceReductionPct ?? 15}
              disabled={!canEditPolicies}
              onChange={e => setPriceForm({ ...priceForm, approvalThresholdPriceReductionPct: Number(e.target.value) })}
            />
          </FieldRow>
          <ToggleRow
            label="Enforce Maker-Checker Segregation"
            description="Prevents the user who proposed a pricing rule or exception from approving their own request."
            checked={priceForm.requireMakerCheckerForApprovals !== false}
            disabled={!canEditPolicies}
            onChange={v => setPriceForm({ ...priceForm, requireMakerCheckerForApprovals: v })}
          />
          <FieldRow
            label="Roles Authorized for Exceptional Pricing"
            hint="Operational roles allowed to submit exceptional pricing overrides (still subject to approval policy)."
          >
            <div className="flex flex-wrap gap-3 pt-1">
              {availableRoles.map(role => (
                <label key={role} className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={selectedRoles.includes(role)}
                    disabled={!canEditPolicies || role === 'Administrator'}
                    onChange={() => toggleRole(role)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  {role}
                </label>
              ))}
            </div>
          </FieldRow>
        </SectionCard>

        <SectionSaveBar
          dirty={dirty}
          saving={savingSection === 'pricingRules'}
          canEdit={canEditPolicies}
          onReset={() => setPriceForm(s.pricingRules)}
          onSave={() => onSaveSection('pricingRules', priceForm)}
        />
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
