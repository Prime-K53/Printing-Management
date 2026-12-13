import React from 'react';
import { Gift, Settings } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { PageHeader, PageShell } from '../common/ui';
import { ReferralsTab } from './smart-ops/ReferralsTab';

/** Standalone Referrals module (Operations Hub). */
export const ReferralsView: React.FC = () => {
  const { openSettingsDestination } = useAccounting();

  return (
    <PageShell>
      <PageHeader
        title="Referrals"
        subtitle="Manage referral programs, rewards, payouts, and analytics."
        icon={<Gift className="h-4 w-4" strokeWidth={1.75} />}
      />
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/80 px-4 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
          <span className="text-xs text-slate-600 dark:text-slate-300">
            Authoritative 5% discount / 5% reward &amp; spend-only wallet rules are governed in{' '}
            <strong className="text-slate-900 dark:text-white">Master Settings Centre (07 · Referral Program)</strong>.
          </span>
          <button
            type="button"
            onClick={() => openSettingsDestination('referral_configuration')}
            className="btn btn-secondary btn-sm shrink-0 whitespace-nowrap"
          >
            <Settings className="h-3.5 w-3.5" />
            Configure in Master Settings Centre
          </button>
        </div>
        <ReferralsTab />
      </div>
    </PageShell>
  );
};

export default ReferralsView;
