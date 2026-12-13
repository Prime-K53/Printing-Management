import React, { useEffect, useState } from 'react';
import { Check, CheckCircle2, Copy, Eye, FileText, Send, Sparkles, X } from 'lucide-react';
import { ModalShell } from '../common/ui';
import { SendDocumentModal, type SendDocumentPayload } from './SendDocumentModal';

export interface TransactionSuccessDetail {
  label: string;
  value: string;
  mono?: boolean;
  emphasis?: boolean;
}

export interface TransactionSuccessPayload {
  /** Primary success headline, e.g. "Invoice Created Successfully". */
  title: string;
  /** Short supporting message, e.g. "Posted to Accounts Receivable & General Ledger". */
  subtitle?: string;
  /** Document type badge text, e.g. "Invoice", "Payment Receipt", "Quotation". */
  documentType?: string;
  /** Reference or document number, e.g. "INV-0042". */
  documentNumber?: string;
  /** Formatted amount string displayed prominently when applicable. */
  amountLabel?: string;
  /** Status label pill, e.g. "Posted", "Draft", "Queued". */
  statusLabel?: string;
  /** Key/value detail rows shown in the summary card. */
  details: TransactionSuccessDetail[];
  /** Optional callback to open the document's printable preview modal. */
  onPreview?: () => void;
  previewLabel?: string;
  /** Optional callback to navigate to / open the document details workspace. */
  onViewDetails?: () => void;
  viewDetailsLabel?: string;
  /** Optional Send modal payload so operators can immediately email/WhatsApp/SMS. */
  sendPayload?: SendDocumentPayload;
}

const CONFETTI_SPECS: Array<{
  tx: number;
  ty: number;
  w: number;
  h: number;
  rot: number;
  delay: number;
  colorClass: string;
  round?: boolean;
}> = [
  { tx: -76, ty: -42, w: 6, h: 6, rot: -140, delay: 90, colorClass: 'bg-emerald-500', round: true },
  { tx: -58, ty: -62, w: 7, h: 3, rot: -210, delay: 110, colorClass: 'bg-brand-600' },
  { tx: -34, ty: -72, w: 5, h: 5, rot: 120, delay: 80, colorClass: 'bg-amber-400', round: true },
  { tx: -12, ty: -78, w: 6, h: 3, rot: -95, delay: 130, colorClass: 'bg-emerald-400' },
  { tx: 16, ty: -76, w: 5, h: 5, rot: 165, delay: 95, colorClass: 'bg-brand-500', round: true },
  { tx: 42, ty: -68, w: 7, h: 3, rot: 220, delay: 120, colorClass: 'bg-emerald-500' },
  { tx: 64, ty: -52, w: 6, h: 6, rot: 145, delay: 85, colorClass: 'bg-sky-400', round: true },
  { tx: 82, ty: -28, w: 7, h: 3, rot: 190, delay: 140, colorClass: 'bg-amber-400' },
  { tx: -86, ty: -14, w: 7, h: 3, rot: -175, delay: 135, colorClass: 'bg-sky-400' },
  { tx: -72, ty: 20, w: 5, h: 5, rot: -110, delay: 150, colorClass: 'bg-brand-500', round: true },
  { tx: 76, ty: 12, w: 5, h: 5, rot: 135, delay: 145, colorClass: 'bg-emerald-400', round: true },
  { tx: 54, ty: 34, w: 6, h: 3, rot: 240, delay: 160, colorClass: 'bg-brand-600' },
  { tx: -46, ty: 36, w: 6, h: 3, rot: -230, delay: 155, colorClass: 'bg-emerald-500' },
  { tx: 0, ty: -64, w: 4, h: 4, rot: 90, delay: 105, colorClass: 'bg-sky-500', round: true },
];

export const TransactionSuccessModal: React.FC<{
  payload: TransactionSuccessPayload | null;
  onClose: () => void;
}> = ({ payload, onClose }) => {
  const [sendOpen, setSendOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
    setSendOpen(false);
  }, [payload]);

  if (!payload) return null;

  const visibleDetails = payload.details.filter(d => d.value && d.value.trim().length > 0);
  const animKey = `${payload.documentType || ''}-${payload.documentNumber || ''}-${payload.title}`;

  const handleCopyRef = () => {
    if (!payload.documentNumber || !navigator.clipboard) return;
    void navigator.clipboard.writeText(payload.documentNumber).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }).catch(() => {});
  };

  return (
    <>
      <ModalShell
        open={Boolean(payload) && !sendOpen}
        onClose={onClose}
        size="lg"
        titleId="txn-success-title"
      >
        <div key={animKey} className="flex min-h-0 flex-1 flex-col">
          {/* Celebratory Hero Header */}
          <div className="txn-success-hero border-b border-slate-200/80 dark:border-white/[0.08]">
            <div className="txn-success-bar" aria-hidden="true" />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close confirmation"
              className="absolute right-3 top-3 z-10 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100/90 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>

            <div className="flex flex-col items-center px-6 pb-5 pt-6 text-center">
              {/* Animated Emblem + Micro-Confetti */}
              <div className="txn-success-emblem mb-3.5">
                <span className="txn-success-ring txn-success-ring-1" aria-hidden="true" />
                <span className="txn-success-ring txn-success-ring-2" aria-hidden="true" />

                {CONFETTI_SPECS.map((p, i) => (
                  <span
                    key={i}
                    aria-hidden="true"
                    className={`txn-confetti ${p.round ? 'txn-confetti-round' : ''} ${p.colorClass}`}
                    style={
                      {
                        width: `${p.w}px`,
                        height: `${p.h}px`,
                        '--tx': `${p.tx}px`,
                        '--ty': `${p.ty}px`,
                        '--rot': `${p.rot}deg`,
                        '--c-delay': `${p.delay}ms`,
                      } as React.CSSProperties
                    }
                  />
                ))}

                <span className="txn-success-circle-bg" aria-hidden="true">
                  <svg
                    viewBox="0 0 48 48"
                    className="h-7 w-7"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                  >
                    <circle
                      cx="24"
                      cy="24"
                      r="20"
                      stroke="currentColor"
                      strokeOpacity="0.35"
                      strokeWidth="2.5"
                      className="txn-success-svg-ring"
                    />
                    <path
                      d="M15.5 24.5L21.5 30.5L33.5 18"
                      stroke="currentColor"
                      strokeWidth="3.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="txn-success-svg-check"
                    />
                  </svg>
                </span>
              </div>

              {(payload.documentType || payload.statusLabel) && (
                <div
                  className="txn-fade-up mb-1.5 flex flex-wrap items-center justify-center gap-1.5"
                  style={{ '--t-delay': '120ms' } as React.CSSProperties}
                >
                  {payload.documentType && (
                    <span className="inline-flex items-center gap-1 text-2xs font-bold uppercase tracking-[0.1em] text-emerald-700 dark:text-emerald-300">
                      <Sparkles className="h-3 w-3" aria-hidden="true" />
                      {payload.documentType}
                    </span>
                  )}
                  {payload.statusLabel && (
                    <span className="rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300">
                      {payload.statusLabel}
                    </span>
                  )}
                </div>
              )}

              <h2
                id="txn-success-title"
                className="txn-fade-up text-lg font-bold leading-tight tracking-tight text-slate-900 dark:text-white"
                style={{ '--t-delay': '170ms' } as React.CSSProperties}
              >
                {payload.title}
              </h2>
              {payload.subtitle && (
                <p
                  className="txn-fade-up mt-1 max-w-md text-caption text-slate-600 dark:text-slate-400"
                  style={{ '--t-delay': '220ms' } as React.CSSProperties}
                >
                  {payload.subtitle}
                </p>
              )}
            </div>
          </div>

          {/* Summary Receipt Card with Shimmer & Staggered Rows */}
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            <div
              className="modal-paper txn-paper-shimmer txn-fade-up space-y-3 p-4"
              style={{ '--t-delay': '230ms' } as React.CSSProperties}
            >
              {(payload.documentNumber || payload.amountLabel) && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dashed border-slate-200 pb-3 dark:border-white/10">
                  <div>
                    <div className="text-2xs font-semibold uppercase tracking-[0.08em] text-slate-400">
                      Reference
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5">
                      <span className="font-mono text-base font-bold text-slate-900 dark:text-white">
                        {payload.documentNumber || 'Recorded'}
                      </span>
                      {payload.documentNumber && (
                        <button
                          type="button"
                          onClick={handleCopyRef}
                          title={copied ? 'Copied reference' : 'Copy reference number'}
                          aria-label={copied ? 'Copied reference' : 'Copy reference number'}
                          className={`inline-flex h-6 items-center gap-1 rounded-md border px-1.5 text-[10px] font-medium transition-all ${
                            copied
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300'
                              : 'border-slate-200 bg-white text-slate-500 hover:border-brand-400 hover:text-brand-600 dark:border-white/10 dark:bg-slate-900 dark:text-slate-400 dark:hover:text-brand-400'
                          }`}
                        >
                          {copied ? (
                            <>
                              <Check className="h-3 w-3" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                  {payload.amountLabel && (
                    <div className="txn-amount-pop text-right">
                      <div className="text-2xs font-semibold uppercase tracking-[0.08em] text-slate-400">
                        Amount
                      </div>
                      <div className="mt-0.5 font-mono text-xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                        {payload.amountLabel}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {visibleDetails.length > 0 && (
                <dl className="space-y-2 text-body">
                  {visibleDetails.map((item, idx) => (
                    <div
                      key={`${item.label}-${idx}`}
                      className="txn-fade-up flex items-start justify-between gap-4"
                      style={{ '--t-delay': `${280 + idx * 45}ms` } as React.CSSProperties}
                    >
                      <dt className="shrink-0 text-caption text-slate-500 dark:text-slate-400">
                        {item.label}
                      </dt>
                      <dd
                        className={`text-right ${
                          item.mono ? 'font-mono text-xs tabular-nums' : 'text-caption'
                        } ${
                          item.emphasis
                            ? 'font-semibold text-slate-900 dark:text-white'
                            : 'font-medium text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {item.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </div>

          <footer className="modal-foot">
            <div className="flex flex-wrap items-center gap-2">
              {payload.sendPayload && (
                <button
                  type="button"
                  onClick={() => setSendOpen(true)}
                  className="btn btn-secondary modal-btn-secondary"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>Send</span>
                </button>
              )}
              {payload.onPreview && (
                <button
                  type="button"
                  onClick={() => {
                    const fn = payload.onPreview;
                    onClose();
                    fn?.();
                  }}
                  className="btn btn-secondary modal-btn-secondary"
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>{payload.previewLabel || 'Preview'}</span>
                </button>
              )}
              {payload.onViewDetails && (
                <button
                  type="button"
                  onClick={() => {
                    const fn = payload.onViewDetails;
                    onClose();
                    fn?.();
                  }}
                  className="btn btn-secondary modal-btn-secondary"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>{payload.viewDetailsLabel || 'Open Details'}</span>
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="btn modal-btn-primary"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Done</span>
            </button>
          </footer>
        </div>
      </ModalShell>

      {payload.sendPayload && (
        <SendDocumentModal
          open={sendOpen}
          onClose={() => {
            setSendOpen(false);
            onClose();
          }}
          document={payload.sendPayload}
        />
      )}
    </>
  );
};
