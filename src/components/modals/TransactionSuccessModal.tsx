import React, { useEffect, useState } from 'react';
import { Check, Copy, Eye, FileText, Send } from 'lucide-react';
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

  useEffect(() => {
    if (!payload || sendOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [payload, sendOpen, onClose]);

  if (!payload) return null;

  const visibleDetails = payload.details.filter(d => d.value && d.value.trim().length > 0);
  const hasSecondaryActions = Boolean(
    payload.onPreview || payload.onViewDetails || payload.sendPayload
  );

  const handleCopyRef = () => {
    if (!payload.documentNumber || !navigator.clipboard) return;
    void navigator.clipboard
      .writeText(payload.documentNumber)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      })
      .catch(() => {});
  };

  return (
    <>
      {!sendOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-brand-950/55 p-4"
          onClick={e => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="txn-success-title"
            className="max-h-[90vh] w-full max-w-[392px] overflow-y-auto rounded-2xl border border-hairline bg-paper px-7 pb-6 pt-8 text-center shadow-2xl"
          >
            {/* Success Emblem — matches PosPaymentSuccessModal */}
            <div className="mx-auto mb-5 flex h-20 w-20 items-center justify-center rounded-full bg-emerald-600 text-white ring-[10px] ring-emerald-50 dark:bg-emerald-500 dark:ring-emerald-500/15">
              <Check className="h-10 w-10 stroke-[3]" aria-hidden="true" />
            </div>

            <h2
              id="txn-success-title"
              className="text-2xl font-bold tracking-tight text-ink-heading"
            >
              {payload.title}
            </h2>

            {payload.amountLabel && (
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                {payload.amountLabel}
              </div>
            )}

            {payload.subtitle && (
              <p className="mt-1.5 text-xs text-ink-3">{payload.subtitle}</p>
            )}

            <div className="my-5 border-t border-hairline" />

            {/* Summary Rows */}
            <div className="space-y-2.5 text-sm">
              {payload.documentNumber && (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-ink-3">Reference</span>
                  <span className="inline-flex items-center gap-1.5 font-semibold tabular-nums text-ink-heading">
                    <span>{payload.documentNumber}</span>
                    <button
                      type="button"
                      onClick={handleCopyRef}
                      title={copied ? 'Copied reference' : 'Copy reference number'}
                      aria-label={copied ? 'Copied reference' : 'Copy reference number'}
                      className={`inline-flex h-5 w-5 items-center justify-center rounded transition-colors ${
                        copied
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-ink-4 hover:bg-paper-subtle hover:text-ink-heading'
                      }`}
                    >
                      {copied ? (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3 w-3" aria-hidden="true" />
                      )}
                    </button>
                  </span>
                </div>
              )}

              {payload.statusLabel && (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-ink-3">Status</span>
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                    {payload.statusLabel}
                  </span>
                </div>
              )}

              {visibleDetails.map((item, idx) => (
                <div
                  key={`${item.label}-${idx}`}
                  className={`flex items-center justify-between gap-3 ${
                    item.emphasis ? 'border-t border-dashed border-hairline pt-2.5' : ''
                  }`}
                >
                  <span
                    className={`shrink-0 ${
                      item.emphasis
                        ? 'font-medium text-emerald-700 dark:text-emerald-400'
                        : 'text-ink-3'
                    }`}
                  >
                    {item.label}
                  </span>
                  <span
                    className={`text-right ${item.mono ? 'tabular-nums' : ''} ${
                      item.emphasis
                        ? 'font-bold text-emerald-700 dark:text-emerald-400'
                        : 'font-semibold text-ink-heading'
                    }`}
                  >
                    {item.value}
                  </span>
                </div>
              ))}
            </div>

            {/* Primary Action */}
            <button
              type="button"
              onClick={onClose}
              className="mt-6 flex h-11 w-full items-center justify-center rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white shadow-xs transition hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
            >
              Done
            </button>

            {/* Secondary Actions */}
            {hasSecondaryActions && (
              <div className="mt-3.5 flex flex-col gap-1">
                {payload.onPreview && (
                  <button
                    type="button"
                    onClick={() => {
                      const fn = payload.onPreview;
                      onClose();
                      fn?.();
                    }}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg py-2 text-sm font-semibold text-ink-heading transition hover:bg-paper-subtle hover:text-emerald-700 dark:hover:text-emerald-400"
                  >
                    <Eye className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    {payload.previewLabel || 'Preview'}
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
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg py-2 text-sm font-semibold text-ink-heading transition hover:bg-paper-subtle hover:text-emerald-700 dark:hover:text-emerald-400"
                  >
                    <FileText className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    {payload.viewDetailsLabel || 'Open Details'}
                  </button>
                )}
                {payload.sendPayload && (
                  <button
                    type="button"
                    onClick={() => setSendOpen(true)}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg py-2 text-sm font-semibold text-ink-heading transition hover:bg-paper-subtle hover:text-emerald-700 dark:hover:text-emerald-400"
                  >
                    <Send className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    Send
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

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
