import React, { useCallback, useEffect, useState } from 'react';
import { CreditCard, RefreshCw, ShieldCheck, AlertTriangle } from 'lucide-react';
import { InlineAlert, Panel, StatCard, StatusBadge } from '../common/ui';

interface SubscriptionOverviewData {
  classification: 'test_demo' | 'production';
  isTestDemo: boolean;
  status: string;
  isWritable: boolean;
  isReadOnly: boolean;
  planSlug: string | null;
  planDisplayName: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  graceEndsAt: string | null;
  allowances: {
    maxUsers?: number | null;
    maxPresses?: number | null;
    maxOpenPosShifts?: number | null;
    maxVehicles?: number | null;
    maxWarehouses?: number | null;
    maxStorageBytes?: number | null;
    monthlyPrimeAiTokens?: number | null;
  };
  authority: {
    isOwner: boolean;
    isBillingAdmin: boolean;
    isPlatformAdmin: boolean;
    canManageBilling: boolean;
    canCancelOrDelegate: boolean;
  };
  usage: {
    activeSeats: number;
    presses: number;
    openPosShifts: number;
    vehicles: number;
    warehouses: number;
    storageBytes: number;
    primeAiPeriod: string;
    primeAiUsedTokens: number;
    primeAiReservedTokens: number;
    primeAiTotalTokens: number;
  };
}

function formatLimit(used: number, max: number | null | undefined, suffix = ''): string {
  if (max === null || max === undefined) return `${used}${suffix} / Unlimited`;
  return `${used}${suffix} / ${max}${suffix}`;
}

function formatBytesMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const SubscriptionOverviewPanel: React.FC = () => {
  const [data, setData] = useState<SubscriptionOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/subscriptions/current', { credentials: 'include' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || `Failed to load subscription (${res.status})`);
      }
      setData(await res.json());
    } catch (err: any) {
      setError(err?.message || 'Unable to load subscription details');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const statusTone =
    data?.status === 'active' || data?.status === 'test_demo'
      ? 'success'
      : data?.status === 'trial'
        ? 'info'
        : data?.status === 'grace'
          ? 'warning'
          : 'danger';

  return (
    <div className="space-y-4">
      {error && <InlineAlert tone="error">{error}</InlineAlert>}

      {data?.isTestDemo && (
        <InlineAlert tone="info">
          This workspace is classified as a <strong>Test / Demo</strong> company. Full ERP functionality is preserved without commercial billing.
        </InlineAlert>
      )}

      {data?.isReadOnly && (
        <InlineAlert tone="error">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Your subscription is currently in <strong>read-only mode</strong> ({data.status}). Existing data, reports, exports, and renewal options remain available.
            </span>
          </div>
        </InlineAlert>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Active plan"
          value={data?.planDisplayName || (data?.isTestDemo ? 'Test / Demo' : 'None')}
          hint={data?.classification === 'test_demo' ? 'Exempt from billing' : 'One company per subscription'}
          icon={<CreditCard className="h-4 w-4" />}
          tone="blue"
          loading={loading}
        />
        <StatCard
          label="Status"
          value={data?.status || '—'}
          hint={
            data?.trialEndsAt
              ? `Trial ends ${new Date(data.trialEndsAt).toLocaleDateString()}`
              : data?.currentPeriodEnd
                ? `Renews ${new Date(data.currentPeriodEnd).toLocaleDateString()}`
                : data?.graceEndsAt
                  ? `Grace ends ${new Date(data.graceEndsAt).toLocaleDateString()}`
                  : ''
          }
          icon={<ShieldCheck className="h-4 w-4" />}
          tone={data?.isReadOnly ? 'rose' : 'emerald'}
          loading={loading}
        />
        <StatCard
          label="Active seats"
          value={data ? formatLimit(data.usage.activeSeats, data.allowances.maxUsers) : '—'}
          hint="Pending invites not counted"
          icon={<CreditCard className="h-4 w-4" />}
          tone="amber"
          loading={loading}
        />
        <StatCard
          label="Prime AI usage"
          value={
            data
              ? formatLimit(data.usage.primeAiTotalTokens, data.allowances.monthlyPrimeAiTokens, ' tok')
              : '—'
          }
          hint={data ? `Period ${data.usage.primeAiPeriod} (BYOK excluded)` : ''}
          icon={<CreditCard className="h-4 w-4" />}
          tone="blue"
          loading={loading}
        />
      </div>

      <Panel
        title="Subscription & resource allowances"
        description="Authoritative subscription state and current usage measured from server records."
        icon={<CreditCard className="h-4 w-4 text-brand-600" />}
        actions={
          <button type="button" onClick={load} disabled={loading} className="btn btn-secondary py-1.5 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        }
      >
        {!data ? (
          <p className="py-6 text-center text-xs text-slate-500">
            {loading ? 'Loading subscription overview…' : 'No subscription details available.'}
          </p>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <StatusBadge tone={statusTone}>{data.status}</StatusBadge>
              <StatusBadge tone="neutral">{data.classification}</StatusBadge>
              {data.authority.isOwner && <StatusBadge tone="info">Business Owner</StatusBadge>}
              {data.authority.isBillingAdmin && <StatusBadge tone="info">Billing Admin</StatusBadge>}
              {data.authority.isPlatformAdmin && <StatusBadge tone="warning">Platform Super Admin</StatusBadge>}
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs">
              <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
                <div className="text-slate-500">Printing presses</div>
                <div className="mt-1 font-mono font-semibold">
                  {formatLimit(data.usage.presses, data.allowances.maxPresses)}
                </div>
                <div className="mt-0.5 text-2xs text-slate-400">Excludes finishing equipment</div>
              </div>
              <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
                <div className="text-slate-500">Open POS tills</div>
                <div className="mt-1 font-mono font-semibold">
                  {formatLimit(data.usage.openPosShifts, data.allowances.maxOpenPosShifts)}
                </div>
                <div className="mt-0.5 text-2xs text-slate-400">Concurrent open cashier shifts</div>
              </div>
              <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
                <div className="text-slate-500">Vehicles</div>
                <div className="mt-1 font-mono font-semibold">
                  {formatLimit(data.usage.vehicles, data.allowances.maxVehicles)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
                <div className="text-slate-500">Warehouses</div>
                <div className="mt-1 font-mono font-semibold">
                  {formatLimit(data.usage.warehouses, data.allowances.maxWarehouses)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
                <div className="text-slate-500">Document storage</div>
                <div className="mt-1 font-mono font-semibold">
                  {data.allowances.maxStorageBytes
                    ? `${formatBytesMb(data.usage.storageBytes)} / ${formatBytesMb(data.allowances.maxStorageBytes)}`
                    : `${formatBytesMb(data.usage.storageBytes)} / Unlimited`}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
                <div className="text-slate-500">Billing authority</div>
                <div className="mt-1 font-medium">
                  {data.authority.canCancelOrDelegate
                    ? 'Owner / Platform Admin'
                    : data.authority.canManageBilling
                      ? 'Delegated Billing Admin'
                      : 'Read-only access'}
                </div>
              </div>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
};
