import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileWarning,
  Layers,
  MapPin,
  Percent,
  RefreshCw,
  Scale,
  School,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { MetricTile } from '../common/ui';
import {
  customerAgreementsApi,
  type CustomerAgreementSummary,
  type SigRecoveryKpiSummary,
} from '../../services/customerAgreementsApi';
import { SigRecoveryPanel } from './SigRecoveryPanel';
import { MultiZoneSigReceiptPanel } from './MultiZoneSigReceiptPanel';
import { ContractApprovalsPanel } from './ContractApprovalsPanel';
import { SchoolLocationsAdminPanel } from './SchoolLocationsAdminPanel';
import { formatCurrency } from '../../utils/currency';
import { useAccounting } from '../../context/AccountingContext';

type SubTab = 'monitoring' | 'batches' | 'approvals' | 'locations';

export const FinanceSigRecoveryWorkspace: React.FC = () => {
  const { companyProfile } = useAccounting();
  const currency = companyProfile.currency || 'MWK';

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
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            SIG &amp; Recovery Control Center
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Track multi-zone SIG authorisations, 14-calendar-day payment clocks from Actual Zone Receipt Date, 10% p.a. simple interest, demands, escalations, and approvals.
          </p>
        </div>
        <button type="button" onClick={loadHeaderData} className="btn btn-secondary btn-sm">
          <RefreshCw className={`h-3.5 w-3.5 ${loadingKpis ? 'animate-spin' : ''}`} /> Refresh KPIs
        </button>
      </div>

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

      {/* KPI Grid — Reuses the exact Finance hub MetricTile component & styling */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <MetricTile
          label="Covered Schools"
          value={kpis ? kpis.totalCoveredSchools : '—'}
          hint={
            kpis
              ? `${kpis.selectedZonesCount} zone(s) · ${kpis.confirmedBatchesCount} confirmed / ${kpis.draftBatchesCount} draft`
              : 'Loading…'
          }
          tone="blue"
          icon={<School className="h-5 w-5" />}
        />
        <MetricTile
          label="Within 14-Day Window"
          value={kpis ? kpis.schoolsWithin14Days : '—'}
          hint={
            kpis
              ? `${kpis.upcomingDeadlinesCount} upcoming deadline(s) (≤5 days)`
              : 'From Actual Zone Receipt Date'
          }
          tone={kpis && kpis.upcomingDeadlinesCount > 0 ? 'amber' : 'emerald'}
          icon={<CalendarClock className="h-5 w-5" />}
        />
        <MetricTile
          label="Overdue Schools"
          value={kpis ? kpis.overdueSchoolsCount : '—'}
          hint={
            kpis
              ? `${kpis.demandsPreparedOrIssuedCount} demand(s) · ${kpis.managementEscalationsCount} escalation(s)`
              : 'Past 14-day payment window'
          }
          tone={kpis && kpis.overdueSchoolsCount > 0 ? 'rose' : 'neutral'}
          icon={<AlertTriangle className="h-5 w-5" />}
        />
        <MetricTile
          label="Outstanding Principal"
          value={kpis ? formatCurrency(kpis.outstandingEligiblePrincipal, currency) : '—'}
          hint={
            kpis
              ? `${kpis.partiallySettledCount} partial · ${kpis.fullySettledCount} settled`
              : 'Eligible unpaid SIG principal'
          }
          tone="blue"
          icon={<Banknote className="h-5 w-5" />}
        />
        <MetricTile
          label="Accrued Interest (10% p.a.)"
          value={kpis ? formatCurrency(kpis.accruedInterestTotal, currency) : '—'}
          hint={
            kpis
              ? `${kpis.pendingApprovalsCount} pending approval(s) · ${kpis.incompleteSchoolsCount} unverified school(s)`
              : 'Simple interest, ACT/365'
          }
          tone={kpis && kpis.accruedInterestTotal > 0 ? 'amber' : 'neutral'}
          icon={<Percent className="h-5 w-5" />}
        />
      </div>

      {/* Secondary status bar matching MetricTile rhythm */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <MetricTile
          compact
          label="Selected Zones"
          value={kpis ? kpis.selectedZonesCount : '—'}
          hint="Confirmed batch coverage"
          tone="neutral"
          icon={<MapPin className="h-4 w-4" />}
        />
        <MetricTile
          compact
          label="Formal Demands"
          value={kpis ? kpis.demandsPreparedOrIssuedCount : '—'}
          hint="Prepared / issued"
          tone={kpis && kpis.demandsPreparedOrIssuedCount > 0 ? 'amber' : 'neutral'}
          icon={<FileWarning className="h-4 w-4" />}
        />
        <MetricTile
          compact
          label="Escalations"
          value={kpis ? kpis.managementEscalationsCount : '—'}
          hint="60+ day management review"
          tone={kpis && kpis.managementEscalationsCount > 0 ? 'rose' : 'neutral'}
          icon={<ShieldAlert className="h-4 w-4" />}
        />
        <MetricTile
          compact
          label="Pending Approvals"
          value={kpis ? kpis.pendingApprovalsCount : '—'}
          hint={
            kpis && kpis.incompleteSchoolsCount > 0
              ? `${kpis.incompleteSchoolsCount} school(s) need location`
              : 'Maker-checker queue'
          }
          tone={kpis && kpis.pendingApprovalsCount > 0 ? 'amber' : 'emerald'}
          icon={<Clock className="h-4 w-4" />}
        />
      </div>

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
