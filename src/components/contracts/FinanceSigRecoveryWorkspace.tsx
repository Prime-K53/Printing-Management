import React, { useCallback, useEffect, useState } from 'react';
import {
  Layers,
  MapPin,
  RefreshCw,
  Scale,
  ShieldCheck,
} from 'lucide-react';
import {
  customerAgreementsApi,
  type CustomerAgreementSummary,
  type SigRecoveryKpiSummary,
} from '../../services/customerAgreementsApi';
import { Button, PageHeader } from '../common/ui';
import { SigRecoveryPanel } from './SigRecoveryPanel';
import { MultiZoneSigReceiptPanel } from './MultiZoneSigReceiptPanel';
import { ContractApprovalsPanel } from './ContractApprovalsPanel';
import { SchoolLocationsAdminPanel } from './SchoolLocationsAdminPanel';

type SubTab = 'monitoring' | 'batches' | 'approvals' | 'locations';

export const FinanceSigRecoveryWorkspace: React.FC = () => {
  const [subTab, setSubTab] = useState<SubTab>('monitoring');
  const [kpis, setKpis] = useState<SigRecoveryKpiSummary | null>(null);
  const [agreements, setAgreements] = useState<CustomerAgreementSummary[]>([]);
  const [loadingKpis, setLoadingKpis] = useState(true);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; msg: string } | null>(null);

  const loadHeaderData = useCallback(async () => {
    setLoadingKpis(true);
    try {
      const [kpiRes, agrRes] = await Promise.all([
        customerAgreementsApi.getSigKpis(),
        customerAgreementsApi.list(),
      ]);
      setKpis(kpiRes.kpis);
      setAgreements(agrRes.agreements || []);
    } catch (err: any) {
      setFeedback({
        kind: 'err',
        msg: err?.message || 'Failed to load SIG & Recovery overview.',
      });
    } finally {
      setLoadingKpis(false);
    }
  }, []);

  useEffect(() => {
    void loadHeaderData();
  }, [loadHeaderData]);

  return (
    <div className="space-y-5">
      <PageHeader
        title="SIG & Recovery Control Center"
        subtitle="Track multi-zone SIG authorisations, 14-calendar-day payment clocks from Actual Zone Receipt Date, configurable simple interest (default 20% p.a.), demands, escalations, and approvals."
        icon={<Scale className="h-5 w-5" />}
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw className={`h-3.5 w-3.5 ${loadingKpis ? 'animate-spin' : ''}`} />}
            onClick={() => void loadHeaderData()}
          >
            Refresh
          </Button>
        }
      />

      {feedback && (
        <div
          className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
            feedback.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
              : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300'
          }`}
        >
          <span>{feedback.msg}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="ml-4 font-semibold underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Sub-navigation inside SIG & Recovery */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
        {(
          [
            ['monitoring', 'SIG Monitoring & Interest', Scale],
            ['batches', 'Record SIG Receipt (Multi-Zone)', Layers],
            ['approvals', `Approvals (${kpis?.pendingApprovalsCount ?? 0})`, ShieldCheck],
            [
              'locations',
              `Districts & Zones${kpis && kpis.incompleteSchoolsCount > 0 ? ` (${kpis.incompleteSchoolsCount} incomplete)` : ''}`,
              MapPin,
            ],
          ] as Array<[SubTab, string, React.ElementType]>
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              subTab === id
                ? 'bg-[#0f4c81] text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {subTab === 'monitoring' && (
        <SigRecoveryPanel
          agreements={agreements}
          onFeedback={setFeedback}
          onRefreshAll={loadHeaderData}
        />
      )}
      {subTab === 'batches' && (
        <MultiZoneSigReceiptPanel
          onFeedback={setFeedback}
          onChanged={loadHeaderData}
        />
      )}
      {subTab === 'approvals' && (
        <ContractApprovalsPanel
          onFeedback={setFeedback}
          onRefreshAll={loadHeaderData}
        />
      )}
      {subTab === 'locations' && (
        <SchoolLocationsAdminPanel
          onFeedback={setFeedback}
          onChanged={loadHeaderData}
        />
      )}
    </div>
  );
};
