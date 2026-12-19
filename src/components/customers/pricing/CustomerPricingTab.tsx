import React, { useCallback, useEffect, useState } from 'react';
import { Calculator, FileWarning, Plus, Power, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { useAccounting } from '../../../context/AccountingContext';
import {
  advancedPricingApi,
  type AdvCustomerSegment,
  type AdvPriceList,
  type AdvPricingRule,
  type AdvResolvedPrice,
  type PricingAuditLog,
} from '../../../services/advancedPricingApi';
import {
  Button,
  DataTableShell,
  EmptyState,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  StatusBadge,
} from '../../common/ui';

interface CustomerPricingTabProps {
  customerId: number;
  customerName: string;
  currency: string;
  onUpdated?: () => void;
}

export const CustomerPricingTab: React.FC<CustomerPricingTabProps> = ({
  customerId,
  customerName,
  currency,
  onUpdated,
}) => {
  const { hasPermission } = useAuth();
  const { inventoryItems, triggerShortcutNotice, updateCustomer } = useAccounting();

  const canManageNegotiated = hasPermission('pricing:negotiated_rates:manage');
  const canAssignSegment = hasPermission('customers:write') || hasPermission('pricing:segments:manage');
  const canSimulate = hasPermission('pricing:simulate');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [profile, setProfile] = useState<Awaited<ReturnType<typeof advancedPricingApi.getCustomerProfile>> | null>(null);

  const [editSegId, setEditSegId] = useState('');
  const [editPlId, setEditPlId] = useState('');
  const [assignBusy, setAssignBusy] = useState(false);

  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [ruleName, setRuleName] = useState('');
  const [ruleType, setRuleType] = useState<'customer_specific' | 'contract_specific' | 'customer_promotional'>('customer_specific');
  const [ruleItemId, setRuleItemId] = useState('');
  const [ruleMode, setRuleMode] = useState<'fixed_price' | 'percent_discount' | 'markup_override'>('fixed_price');
  const [ruleVal, setRuleVal] = useState('');
  const [ruleMinQty, setRuleMinQty] = useState('1');
  const [ruleContractId, setRuleContractId] = useState('');
  const [ruleFrom, setRuleFrom] = useState('');
  const [ruleTo, setRuleTo] = useState('');
  const [ruleReason, setRuleReason] = useState('');
  const [ruleBusy, setRuleBusy] = useState(false);

  const [simItemId, setSimItemId] = useState('');
  const [simQty, setSimQty] = useState('1');
  const [simBusy, setSimBusy] = useState(false);
  const [simRes, setSimRes] = useState<AdvResolvedPrice | null>(null);

  const [impact, setImpact] = useState<Awaited<ReturnType<typeof advancedPricingApi.impactAnalysis>> | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await advancedPricingApi.getCustomerProfile(customerId);
      setProfile(data);
      setEditSegId(data.customer.segmentId ? String(data.customer.segmentId) : '');
      setEditPlId(data.customer.priceListId ? String(data.customer.priceListId) : '');
    } catch (err: any) {
      setError(err?.message || 'Could not load customer pricing profile.');
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveAssignment = async () => {
    if (!profile) return;
    setAssignBusy(true);
    try {
      await updateCustomer(String(customerId), {
        customerSegmentId: editSegId ? Number(editSegId) : null,
        priceListId: editPlId ? Number(editPlId) : null,
      } as any);
      triggerShortcutNotice('Customer segment and price list updated.', 'info');
      await load();
      onUpdated?.();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to update assignment.', 'error');
    } finally {
      setAssignBusy(false);
    }
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleName.trim() || !ruleReason.trim()) return;
    setRuleBusy(true);
    try {
      const res = await advancedPricingApi.createRule({
        name: ruleName.trim(),
        ruleType,
        customerId,
        itemId: ruleItemId ? Number(ruleItemId) : null,
        contractId: ruleType === 'contract_specific' && ruleContractId ? Number(ruleContractId) : null,
        priceMode: ruleMode,
        ruleValue: Number(ruleVal) || 0,
        minQty: Number(ruleMinQty) || 1,
        isPromotional: ruleType === 'customer_promotional',
        effectiveFrom: ruleFrom || null,
        effectiveTo: ruleTo || null,
        reason: ruleReason.trim(),
      });
      setRuleModalOpen(false);
      setRuleName('');
      setRuleVal('');
      setRuleReason('');
      if (res.approvalStatus === 'pending_approval') {
        triggerShortcutNotice('Submitted for maker-checker approval due to policy thresholds.', 'warning');
      } else {
        triggerShortcutNotice('Customer pricing rule saved and active.', 'info');
      }
      await load();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Could not create pricing rule.', 'error');
    } finally {
      setRuleBusy(false);
    }
  };

  const handleToggleRule = async (rule: AdvPricingRule) => {
    try {
      await advancedPricingApi.updateRule(rule.id, {
        isActive: !rule.isActive,
        reason: rule.isActive ? `Suspended from Customer Detail (${customerName})` : `Reactivated from Customer Detail (${customerName})`,
      });
      await load();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Could not toggle rule.', 'error');
    }
  };

  const handlePreviewImpact = async () => {
    try {
      const res = await advancedPricingApi.impactAnalysis({ customerId });
      setImpact(res);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Could not run impact analysis.', 'error');
    }
  };

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!simItemId) return;
    setSimBusy(true);
    try {
      const out = await advancedPricingApi.simulate({
        customerId,
        itemId: Number(simItemId),
        quantity: Math.max(1, Number(simQty) || 1),
      });
      setSimRes(out.current);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Simulation failed.', 'error');
    } finally {
      setSimBusy(false);
    }
  };

  if (loading) return <LoadingState label="Loading customer pricing profile..." rows={4} />;
  if (error || !profile) return <InlineAlert tone="error">{error || 'Pricing profile unavailable.'}</InlineAlert>;

  const renderRuleRow = (r: AdvPricingRule) => (
    <tr key={r.id}>
      <td className="py-2 pr-3">
        <div className="font-medium text-slate-900 dark:text-white">{r.name}</div>
        <div className="text-[11px] text-slate-500">
          {r.itemName ? `${r.itemName}${r.itemSku ? ` (${r.itemSku})` : ''}` : 'All catalog items'}
          {r.contractNumber ? ` · Contract ${r.contractNumber}` : ''}
        </div>
      </td>
      <td className="py-2 pr-3 font-mono text-[11px]">
        {r.minQty}{r.maxQty ? `–${r.maxQty}` : '+'}
      </td>
      <td className="py-2 pr-3 text-right font-mono font-medium">
        {r.priceMode === 'fixed_price'
          ? `${currency} ${r.ruleValue.toLocaleString()}`
          : r.priceMode === 'percent_discount'
          ? `-${r.ruleValue}%`
          : `+${r.ruleValue}% markup`}
      </td>
      <td className="py-2 pr-3 font-mono text-[10px] text-slate-500">
        {r.effectiveFrom || r.effectiveTo ? `${r.effectiveFrom || '…'} → ${r.effectiveTo || '∞'}` : 'Open'}
      </td>
      <td className="py-2 pr-3">
        <StatusBadge
          tone={
            r.approvalStatus === 'pending_approval'
              ? 'warning'
              : r.approvalStatus === 'rejected'
              ? 'danger'
              : r.isActive && r.status === 'active'
              ? 'success'
              : 'neutral'
          }
        >
          {r.approvalStatus === 'pending_approval'
            ? 'Pending Approval'
            : r.approvalStatus === 'rejected'
            ? 'Rejected'
            : r.status}
        </StatusBadge>
      </td>
      <td className="py-2 text-right">
        {canManageNegotiated && (
          <button
            type="button"
            title={r.isActive ? 'Suspend rate' : 'Reactivate rate'}
            onClick={() => handleToggleRule(r)}
            className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
          >
            <Power className="h-3.5 w-3.5" />
          </button>
        )}
      </td>
    </tr>
  );

  return (
    <div className="space-y-5 p-4">
      {/* Segment & Price List Assignment */}
      <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-4 dark:border-white/[0.08] dark:bg-white/[0.02]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Assigned Segment &amp; Price List</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Effective hierarchy: Contract → Negotiated → Customer Promo → Assigned Price List → Standard Promo → Segment → Standard Price.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={handlePreviewImpact}>
              <FileWarning className="mr-1 h-3.5 w-3.5" />
              Impact Preview
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void load()}>
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          <FormField label="Customer Segment">
            <select
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
              value={editSegId}
              disabled={!canAssignSegment}
              onChange={e => setEditSegId(e.target.value)}
            >
              <option value="">Unassigned</option>
              {profile.segments.map((seg: AdvCustomerSegment) => (
                <option key={seg.id} value={seg.id}>
                  {seg.name} {seg.defaultDiscountPct > 0 ? `(-${seg.defaultDiscountPct}%)` : ''}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Assigned Price List">
            <select
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
              value={editPlId}
              disabled={!canAssignSegment}
              onChange={e => setEditPlId(e.target.value)}
            >
              <option value="">Inherit from segment</option>
              {profile.priceLists.map((pl: AdvPriceList) => (
                <option key={pl.id} value={pl.id}>
                  {pl.name} ({pl.currencyCode})
                </option>
              ))}
            </select>
          </FormField>
          <div className="flex items-end">
            {canAssignSegment && (
              <Button variant="primary" size="sm" disabled={assignBusy} onClick={handleSaveAssignment}>
                {assignBusy ? 'Saving…' : 'Update Assignment'}
              </Button>
            )}
          </div>
        </div>
      </div>

      {impact && (
        <InlineAlert tone="info" onDismiss={() => setImpact(null)}>
          <div className="text-xs">
            <strong>Open Document Impact for {customerName}:</strong>{' '}
            {impact.summary.pendingQuotations} pending quotation(s), {impact.summary.pendingSalesOrders} active sales order(s),{' '}
            {impact.summary.activePrintingContracts} active printing contract(s), {impact.summary.activeNegotiatedRates} negotiated rate(s).{' '}
            Historical issued invoices &amp; signed contracts are never modified.
          </div>
        </InlineAlert>
      )}

      {/* Negotiated & Contract Rates */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Contract &amp; Negotiated Product / Service Rates
          </h3>
          {canManageNegotiated && (
            <Button variant="secondary" size="sm" onClick={() => setRuleModalOpen(true)}>
              <Plus className="mr-1 h-3.5 w-3.5" />
              Add Negotiated / Contract Rate
            </Button>
          )}
        </div>
        {profile.contractRates.length === 0 && profile.negotiatedRates.length === 0 && profile.promotions.length === 0 ? (
          <EmptyState
            title="No customer-specific rates configured"
            description={`Prices for ${customerName} currently resolve from ${profile.customer.priceListName || 'standard catalog pricing'}.`}
          />
        ) : (
          <DataTableShell>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-2 pr-3">Rule / Item</th>
                  <th className="py-2 pr-3">Qty</th>
                  <th className="py-2 pr-3 text-right">Value</th>
                  <th className="py-2 pr-3">Effective Window</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Toggle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                {[...profile.contractRates, ...profile.negotiatedRates, ...profile.promotions].map(renderRuleRow)}
              </tbody>
            </table>
          </DataTableShell>
        )}
      </div>

      {/* Inherited Price List Rules */}
      {profile.applicablePriceListRules.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Inherited Price-List &amp; Segment Rules ({profile.customer.priceListName || profile.customer.segmentName})
          </h3>
          <DataTableShell>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-2 pr-3">Rule / Item</th>
                  <th className="py-2 pr-3">Qty</th>
                  <th className="py-2 pr-3 text-right">Value</th>
                  <th className="py-2 pr-3">Window</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">—</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                {profile.applicablePriceListRules.map(renderRuleRow)}
              </tbody>
            </table>
          </DataTableShell>
        </div>
      )}

      {/* Quick Customer-Scoped Simulator */}
      {canSimulate && (
        <div className="rounded-lg border border-slate-200 p-4 dark:border-white/[0.08]">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Quick Price Check for {customerName}</h3>
          <form onSubmit={handleSimulate} className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-4">
            <div className="md:col-span-2">
              <FormField label="Product / Service">
                <select
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
                  value={simItemId}
                  onChange={e => setSimItemId(e.target.value)}
                >
                  <option value="">Select item…</option>
                  {inventoryItems.map(i => (
                    <option key={i.id} value={i.id}>{i.name} ({currency} {i.salesPrice})</option>
                  ))}
                </select>
              </FormField>
            </div>
            <FormField label="Quantity">
              <Input type="number" min={1} value={simQty} onChange={e => setSimQty(e.target.value)} />
            </FormField>
            <div className="flex items-end">
              <Button type="submit" variant="secondary" size="sm" disabled={simBusy || !simItemId}>
                <Calculator className="mr-1 h-3.5 w-3.5" />
                {simBusy ? 'Checking…' : 'Resolve Price'}
              </Button>
            </div>
          </form>
          {simRes && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded bg-slate-50 px-3 py-2 text-xs dark:bg-white/[0.03]">
              <div>
                <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                  {currency} {simRes.resolvedPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                </span>{' '}
                <span className="text-slate-500">
                  (Cost {currency} {simRes.unitCost.toLocaleString()} · Margin {simRes.grossMarginPct.toFixed(1)}% · Markup {simRes.markupPct.toFixed(1)}%)
                </span>
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge tone={simRes.approvalRequired ? 'warning' : 'success'}>
                  Tier {simRes.precedenceLevel}: {simRes.appliedRuleName || simRes.appliedSource}
                </StatusBadge>
                {simRes.approvalRequired && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                    <ShieldAlert className="h-3.5 w-3.5" /> Approval threshold
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Customer Pricing Audit History */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Pricing Change History (Immutable)</h3>
        {profile.history.length === 0 ? (
          <p className="text-xs text-slate-500">No pricing changes recorded for this customer yet.</p>
        ) : (
          <DataTableShell>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Event</th>
                  <th className="py-2 pr-3 text-right">Prev → New</th>
                  <th className="py-2 pr-3">By / Approver</th>
                  <th className="py-2 pr-3">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                {profile.history.map((h: PricingAuditLog) => (
                  <tr key={h.id}>
                    <td className="py-2 pr-3 font-mono text-[10px] text-slate-500">{h.createdAt.slice(0, 10)}</td>
                    <td className="py-2 pr-3 font-medium text-slate-800 dark:text-slate-200">{h.eventType}</td>
                    <td className="py-2 pr-3 text-right font-mono text-[11px]">
                      {h.previousPrice != null ? `${currency} ${h.previousPrice.toLocaleString()}` : '—'} →{' '}
                      {h.newPrice != null ? `${currency} ${h.newPrice.toLocaleString()}` : '—'}
                    </td>
                    <td className="py-2 pr-3 text-slate-600 dark:text-slate-300">
                      {h.initiatedByName || '—'}
                      {h.approvedByName ? ` / Approved: ${h.approvedByName}` : ''}
                    </td>
                    <td className="py-2 pr-3 text-slate-500">{h.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableShell>
        )}
      </div>

      {/* Add Negotiated / Contract / Promo Modal */}
      <ModalShell open={ruleModalOpen} onClose={() => setRuleModalOpen(false)} size="md">
        <form id="customer-pricing-rule-form" onSubmit={handleCreateRule}>
          <ModalHeader
            title={`Add Pricing Rate — ${customerName}`}
            subtitle="Changes breaching global discount or margin thresholds automatically route to maker-checker approval."
            onClose={() => setRuleModalOpen(false)}
          />
          <ModalBody className="space-y-3">
            <FormField label="Rule Name" required>
              <Input value={ruleName} onChange={e => setRuleName(e.target.value)} placeholder="e.g. Annual Contract A4 Rate" required />
            </FormField>
            <div className="grid grid-cols-2 gap-3">
              <FormField label="Rule Type">
                <select
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
                  value={ruleType}
                  onChange={e => setRuleType(e.target.value as any)}
                >
                  <option value="customer_specific">Negotiated Product/Service Price</option>
                  <option value="contract_specific">Contract-Specific Price (Tier 1)</option>
                  <option value="customer_promotional">Customer-Specific Auto-Promo Rule (Tier 3)</option>
                </select>
              </FormField>
              <FormField label="Item / Service">
                <select
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
                  value={ruleItemId}
                  onChange={e => setRuleItemId(e.target.value)}
                >
                  <option value="">All catalog items</option>
                  {inventoryItems.map(i => (
                    <option key={i.id} value={i.id}>{i.name} ({currency} {i.salesPrice})</option>
                  ))}
                </select>
              </FormField>
            </div>
            {ruleType === 'contract_specific' && profile.contracts.length > 0 && (
              <FormField label="Linked Printing Contract">
                <select
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
                  value={ruleContractId}
                  onChange={e => setRuleContractId(e.target.value)}
                >
                  <option value="">Select contract (optional)</option>
                  {profile.contracts.map(k => (
                    <option key={k.id} value={k.id}>{k.contractNumber} — {k.title}</option>
                  ))}
                </select>
              </FormField>
            )}
            <div className="grid grid-cols-3 gap-3">
              <FormField label="Price Mode">
                <select
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900 dark:text-slate-100"
                  value={ruleMode}
                  onChange={e => setRuleMode(e.target.value as any)}
                >
                  <option value="fixed_price">Fixed Price</option>
                  <option value="percent_discount">% Discount</option>
                  <option value="markup_override">Markup %</option>
                </select>
              </FormField>
              <FormField label="Value" required>
                <Input type="number" step="0.01" min={0} value={ruleVal} onChange={e => setRuleVal(e.target.value)} required />
              </FormField>
              <FormField label="Min Qty">
                <Input type="number" min={1} value={ruleMinQty} onChange={e => setRuleMinQty(e.target.value)} />
              </FormField>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <FormField label="Effective From">
                <Input type="date" value={ruleFrom} onChange={e => setRuleFrom(e.target.value)} />
              </FormField>
              <FormField label="Effective To">
                <Input type="date" value={ruleTo} onChange={e => setRuleTo(e.target.value)} />
              </FormField>
            </div>
            <FormField label="Authorization Reason" required>
              <Input value={ruleReason} onChange={e => setRuleReason(e.target.value)} placeholder="e.g. Approved 2026 academic term supply agreement" required />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setRuleModalOpen(false)}
            form="customer-pricing-rule-form"
            submitLabel="Save Rate"
            busy={ruleBusy}
          />
        </form>
      </ModalShell>
    </div>
  );
};
