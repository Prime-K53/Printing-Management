import React, { useEffect, useState } from 'react';
import { Gift, Lock } from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import { Button, InlineAlert, StatusBadge } from '../../common/ui';
import {
  FieldRow,
  SectionCard,
  SectionSaveBar,
  SettingsPanelProps,
  ToggleRow,
} from './SettingsSectionShell';

export const ReferralProgramPanels: React.FC<SettingsPanelProps> = ({
  destinationId,
  payload,
  canEdit,
  savingSection,
  onSaveSection,
}) => {
  const { setCurrentView, companyProfile } = useAccounting();
  const s = payload.settings;
  const currency = companyProfile.currency || 'K';

  const [form, setForm] = useState(s.referral);

  useEffect(() => {
    setForm(s.referral);
  }, [s.referral]);

  const dirty = JSON.stringify(form) !== JSON.stringify(s.referral);

  if (destinationId === 'referral_configuration') {
    return (
      <div className="space-y-5">
        <InlineAlert tone="info">
          <strong className="font-semibold">Locked Program Policy:</strong> Prime Printing ERP enforces fixed commercial referral terms: <strong>5%</strong> new-customer referee discount,{' '}
          <strong>5%</strong> referrer wallet reward, and strictly <strong>spend-only, non-withdrawable</strong> customer wallet credits (GL 2310).
        </InlineAlert>

        <SectionCard
          title="Referral Program Core Rules"
          subtitle="Master switch and immutable percentage & wallet governance."
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCurrentView('smart-operations')}
              icon={<Gift className="h-3.5 w-3.5" />}
            >
              Open Referral Campaigns &amp; Analytics
            </Button>
          }
        >
          <ToggleRow
            label="Enable Customer Referral Program"
            description="Allow referral codes at POS checkout, commercial invoices, and smart links."
            checked={form.enabled}
            disabled={!canEdit}
            onChange={v => setForm({ ...form, enabled: v })}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="flex items-center justify-between">
                <span className="text-2xs font-semibold uppercase tracking-wide text-slate-500">
                  New-Customer Referee Discount
                </span>
                <span className="inline-flex items-center gap-1 font-mono text-2xs text-amber-700 dark:text-amber-300">
                  <Lock className="h-3 w-3" /> Locked
                </span>
              </div>
              <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                5.00%
              </div>
              <p className="mt-1 text-2xs text-slate-500 dark:text-slate-400">
                Automatically discounted on eligible qualifying first orders for referred customers.
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="flex items-center justify-between">
                <span className="text-2xs font-semibold uppercase tracking-wide text-slate-500">
                  Referrer Wallet Reward
                </span>
                <span className="inline-flex items-center gap-1 font-mono text-2xs text-amber-700 dark:text-amber-300">
                  <Lock className="h-3 w-3" /> Locked
                </span>
              </div>
              <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                5.00%
              </div>
              <p className="mt-1 text-2xs text-slate-500 dark:text-slate-400">
                Credited to the referrer&apos;s customer wallet upon qualifying settlement.
              </p>
            </div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <ToggleRow
              label="Spend-Only Wallet Balance"
              description="Wallet credits may only be redeemed against printing and stationery purchases."
              checked={true}
              disabled={true}
              lockedNotice="Invariant"
              onChange={() => {}}
            />
            <ToggleRow
              label="Non-Withdrawable Wallet Policy"
              description="Cash payouts and bank withdrawals from referral wallet rewards are disabled."
              checked={true}
              disabled={true}
              lockedNotice="Invariant"
              onChange={() => {}}
            />
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'referral'}
          onReset={() => setForm(s.referral)}
          onSave={() => void onSaveSection('referral', form)}
        />
      </div>
    );
  }

  // Destination 24: rewards_eligibility
  const toggleItemType = (itemType: string) => {
    const exists = form.eligibleItemTypes.includes(itemType);
    const next = exists
      ? form.eligibleItemTypes.filter(t => t !== itemType)
      : [...form.eligibleItemTypes, itemType];
    if (next.length > 0) setForm({ ...form, eligibleItemTypes: next });
  };

  return (
    <div className="space-y-5">
      <SectionCard
        title="Qualification Thresholds, Caps & Attribution Window"
        subtitle="Controls minimum qualifying order totals, per-order caps, and reward trigger timing."
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <FieldRow label={`Minimum Qualifying Spend (${currency})`}>
            <input
              type="number"
              min={0}
              step="1"
              className="app-input w-full font-mono tabular-nums"
              value={form.minQualifyingSpend}
              disabled={!canEdit}
              onChange={e =>
                setForm({
                  ...form,
                  minQualifyingSpend: Math.max(0, Number(e.target.value) || 0),
                })
              }
            />
          </FieldRow>
          <FieldRow label={`Max Referee Discount / Order (${currency})`}>
            <input
              type="number"
              min={0}
              className="app-input w-full font-mono tabular-nums"
              value={form.maxRefereeDiscountPerOrder ?? ''}
              placeholder="No cap"
              disabled={!canEdit}
              onChange={e =>
                setForm({
                  ...form,
                  maxRefereeDiscountPerOrder: e.target.value === '' ? null : Math.max(0, Number(e.target.value) || 0),
                })
              }
            />
          </FieldRow>
          <FieldRow label={`Max Referrer Reward / Order (${currency})`}>
            <input
              type="number"
              min={0}
              className="app-input w-full font-mono tabular-nums"
              value={form.maxReferrerRewardPerOrder ?? ''}
              placeholder="No cap"
              disabled={!canEdit}
              onChange={e =>
                setForm({
                  ...form,
                  maxReferrerRewardPerOrder: e.target.value === '' ? null : Math.max(0, Number(e.target.value) || 0),
                })
              }
            />
          </FieldRow>
          <FieldRow label="Attribution Window (Days)">
            <input
              type="number"
              min={1}
              max={365}
              className="app-input w-full font-mono tabular-nums"
              value={form.attributionWindowDays}
              disabled={!canEdit}
              onChange={e =>
                setForm({
                  ...form,
                  attributionWindowDays: Math.min(365, Math.max(1, Number(e.target.value) || 90)),
                })
              }
            />
          </FieldRow>
          <FieldRow label={`Maker-Checker Approval Threshold (${currency})`}>
            <input
              type="number"
              min={0}
              className="app-input w-full font-mono tabular-nums"
              value={form.rewardApprovalThreshold ?? ''}
              placeholder="Auto-credit all"
              disabled={!canEdit}
              onChange={e =>
                setForm({
                  ...form,
                  rewardApprovalThreshold: e.target.value === '' ? null : Math.max(0, Number(e.target.value) || 0),
                })
              }
            />
          </FieldRow>
          <FieldRow label="Reward Accrual Trigger">
            <select
              className="app-input w-full"
              value={form.rewardTrigger}
              disabled={!canEdit}
              onChange={e => setForm({ ...form, rewardTrigger: e.target.value as any })}
            >
              <option value="on_paid">On Payment Settlement (Recommended)</option>
              <option value="on_invoiced">On Invoice Issue</option>
            </select>
          </FieldRow>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <ToggleRow
            label="Require First Order Only for New-Customer Discount"
            description="Limits the 5% referee discount to first-time customer accounts."
            checked={form.requireFirstOrderOnly}
            disabled={!canEdit}
            onChange={v => setForm({ ...form, requireFirstOrderOnly: v })}
          />
          <ToggleRow
            label="Prevent Self-Referral Fraud"
            description="Blocks matching customer ID, phone, or email between referrer and referee."
            checked={form.preventSelfReferral}
            disabled={!canEdit}
            onChange={v => setForm({ ...form, preventSelfReferral: v })}
          />
        </div>

        <div className="pt-2 space-y-2">
          <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500">
            Eligible Item Categories
          </div>
          <div className="flex flex-wrap gap-2">
            {[
              ['stationery', 'Stationery Retail'],
              ['printing_service', 'Printing Services'],
              ['printed_product', 'Printed Products'],
            ].map(([id, label]) => {
              const active = form.eligibleItemTypes.includes(id);
              return (
                <button
                  key={id}
                  type="button"
                  disabled={!canEdit}
                  onClick={() => toggleItemType(id)}
                  className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? 'border-brand-600 bg-brand-50 text-brand-700 dark:border-brand-400 dark:bg-brand-500/15 dark:text-brand-300'
                      : 'border-slate-200 bg-white text-slate-600 dark:border-white/10 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {label} · <StatusBadge tone={active ? 'success' : 'neutral'}>{active ? 'Eligible' : 'Excluded'}</StatusBadge>
                </button>
              );
            })}
          </div>
        </div>
      </SectionCard>

      <SectionSaveBar
        canEdit={canEdit}
        dirty={dirty}
        saving={savingSection === 'referral'}
        onReset={() => setForm(s.referral)}
        onSave={() => void onSaveSection('referral', form)}
      />
    </div>
  );
};
