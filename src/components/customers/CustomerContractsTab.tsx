import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileDown,
  FileText,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  customerAgreementsApi,
  type CustomerAgreementSummary,
  type SigAuthorisationItem,
} from '../../services/customerAgreementsApi';

interface CustomerContractsTabProps {
  customerId: number;
  customerName: string;
  customerPhone?: string | null;
  customerEmail?: string | null;
  branches?: Array<{ id: number; branchName: string }>;
}

const STATUS_STYLES: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-white/10',
  pending_signature: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/30',
  partially_signed: 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-500/10 dark:text-sky-300 dark:border-sky-500/30',
  executed: 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/30',
  expired: 'bg-orange-50 text-orange-800 border-orange-200 dark:bg-orange-500/10 dark:text-orange-300 dark:border-orange-500/30',
  terminated: 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-500/10 dark:text-rose-300 dark:border-rose-500/30',
  superseded: 'bg-slate-100 text-slate-500 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-white/10',
};

const SIG_STATUS_STYLES: Record<string, string> = {
  not_available: 'bg-slate-100 text-slate-600 border-slate-200',
  available_not_received: 'bg-amber-50 text-amber-800 border-amber-200',
  received: 'bg-sky-50 text-sky-800 border-sky-200',
  window_running: 'bg-sky-50 text-sky-800 border-sky-200',
  window_expired: 'bg-orange-50 text-orange-800 border-orange-200',
  overdue: 'bg-rose-50 text-rose-800 border-rose-200',
  partially_settled: 'bg-amber-50 text-amber-800 border-amber-200',
  fully_settled: 'bg-emerald-50 text-emerald-800 border-emerald-200',
};

export const CustomerContractsTab: React.FC<CustomerContractsTabProps> = ({
  customerId,
  customerName,
}) => {
  const [agreements, setAgreements] = useState<CustomerAgreementSummary[]>([]);
  const [sigItems, setSigItems] = useState<SigAuthorisationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<number | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [integrityResults, setIntegrityResults] = useState<
    Record<number, { ok: boolean; text: string }>
  >({});

  const loadFiles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [agrRes, sigRes] = await Promise.all([
        customerAgreementsApi.list({ customerId }),
        customerAgreementsApi.listSig({ customerId }).catch(() => ({ items: [] })),
      ]);
      setAgreements(agrRes.agreements);
      setSigItems(sigRes.items || []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load contract files');
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  useEffect(() => {
    setIntegrityResults({});
    void loadFiles();
  }, [customerId, loadFiles]);

  const handleVerifyHash = async (id: number) => {
    setVerifyingId(id);
    try {
      const res = await customerAgreementsApi.verifyIntegrity(id);
      const ok = res.contentIntact && (res.pdfIntact === null || res.pdfIntact);
      setIntegrityResults(prev => ({
        ...prev,
        [id]: {
          ok,
          text: `${res.integrityStatus.replace(/_/g, ' ').toUpperCase()} — Content ${
            res.contentIntact ? 'intact' : 'MISMATCH'
          }${res.pdfIntact !== null ? ` • PDF ${res.pdfIntact ? 'intact' : 'MISMATCH'}` : ''}`,
        },
      }));
    } catch (err: any) {
      setIntegrityResults(prev => ({
        ...prev,
        [id]: { ok: false, text: err?.message || 'Integrity verification failed.' },
      }));
    } finally {
      setVerifyingId(null);
    }
  };

  const handleDownloadPdf = async (a: CustomerAgreementSummary) => {
    if (downloadingId === a.id) return;
    setDownloadingId(a.id);
    setError(null);
    try {
      const suffix = a.status === 'executed' ? 'EXECUTED' : 'DRAFT';
      await customerAgreementsApi.downloadPdf(a.id, `${a.contractReference}-${suffix}.pdf`);
    } catch (err: any) {
      setError(err?.message || 'Failed to download contract PDF.');
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
            <FileText className="h-4 w-4 text-[#0f4c81]" />
            Contracts on File
          </h3>
          <p className="text-xs text-slate-500">
            Saved contract files, execution status, and SIG tracking records for{' '}
            <strong className="text-slate-700 dark:text-slate-200">{customerName}</strong>. Create
            agreements, manage digital signing, and run recovery actions in{' '}
            <strong className="text-slate-700 dark:text-slate-200">Customer Contracts</strong>.
          </p>
        </div>
        <button type="button" onClick={loadFiles} className="btn btn-secondary text-xs">
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh Files
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-8 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading contract files...
        </div>
      ) : agreements.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-xs text-slate-500 dark:border-white/15">
          No contract files saved for this customer yet. Open{' '}
          <strong>Customer Contracts</strong> in the navigation menu to create a new agreement and
          send it for digital signing.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500 dark:border-white/10 dark:bg-slate-800/50">
              <tr>
                <th className="px-3.5 py-2.5">Contract File</th>
                <th className="px-3.5 py-2.5">Version</th>
                <th className="px-3.5 py-2.5">Status</th>
                <th className="px-3.5 py-2.5">SIG / Payment Status</th>
                <th className="px-3.5 py-2.5">Saved / Executed</th>
                <th className="px-3.5 py-2.5 text-right">File Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/5">
              {agreements.map(a => {
                const matchingSigs = sigItems.filter(s => s.agreementId === a.id);
                const latestSig = matchingSigs[0] || null;
                const integrity = integrityResults[a.id];
                return (
                  <React.Fragment key={a.id}>
                    <tr className="hover:bg-slate-50 dark:hover:bg-white/[0.02]">
                      <td className="px-3.5 py-2.5">
                        <div className="flex items-center gap-2">
                          <FileText className="h-4 w-4 shrink-0 text-[#0f4c81]" />
                          <div>
                            <div className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                              {a.contractReference}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {a.title}
                              {a.branchName ? ` • ${a.branchName}` : ''}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-600 dark:text-slate-300">
                        <div>{a.versionLabel}</div>
                        <div className="text-[10px] text-slate-400">
                          {a.supplyArrangement.replace(/_/g, ' ')}
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5">
                        <span
                          className={`inline-block rounded-md border px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                            STATUS_STYLES[a.status] || STATUS_STYLES.draft
                          }`}
                        >
                          {a.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="px-3.5 py-2.5">
                        {latestSig ? (
                          <div className="space-y-0.5">
                            <span
                              className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                                SIG_STATUS_STYLES[latestSig.liveStatus] || SIG_STATUS_STYLES.not_available
                              }`}
                            >
                              {latestSig.liveStatus.replace(/_/g, ' ')}
                            </span>
                            <div className="text-[10px] text-slate-500">
                              {latestSig.paymentDeadlineDate
                                ? `Due ${latestSig.extendedDeadlineDate || latestSig.paymentDeadlineDate}`
                                : 'Awaiting receipt date'}
                              {latestSig.overdueDays > 0
                                ? ` • ${latestSig.overdueDays}d overdue`
                                : ''}
                            </div>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 text-[11px] text-slate-500">
                        {a.executedAt
                          ? `Executed ${new Date(a.executedAt).toLocaleDateString()}`
                          : `Draft ${new Date(a.createdAt).toLocaleDateString()}`}
                      </td>
                      <td className="px-3.5 py-2.5 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleDownloadPdf(a)}
                            disabled={downloadingId === a.id}
                            className="btn btn-secondary py-1 text-[11px]"
                          >
                            {downloadingId === a.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <FileDown className="h-3.5 w-3.5" />
                            )}
                            {downloadingId === a.id
                              ? 'Downloading...'
                              : a.status === 'executed'
                                ? 'Executed PDF'
                                : 'Draft PDF'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleVerifyHash(a.id)}
                            disabled={verifyingId === a.id}
                            className="btn btn-secondary py-1 text-[11px]"
                          >
                            <ShieldCheck className="h-3.5 w-3.5" />
                            {verifyingId === a.id ? 'Checking...' : 'Verify'}
                          </button>
                          {a.publicVerifyRef && (
                            <span
                              className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
                              title="Public verification reference (full QR verification link is embedded in the executed PDF)"
                            >
                              {a.publicVerifyRef}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                    {integrity && (
                      <tr className="bg-slate-50/70 dark:bg-slate-800/30">
                        <td colSpan={6} className="px-4 py-1.5">
                          <div
                            className={`flex items-center gap-1.5 font-mono text-[11px] ${
                              integrity.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'
                            }`}
                          >
                            {integrity.ok ? (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                            ) : (
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                            )}
                            <span>{integrity.text}</span>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
