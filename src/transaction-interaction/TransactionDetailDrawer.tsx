import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Building2,
  Check,
  Copy,
  FileText,
  History,
  Printer,
  Send,
  X,
} from 'lucide-react';
import type { DetailField, DetailSection, DetailTone } from './types';
import {
  SendDocumentModal,
  type SendDocumentPayload,
} from '../components/modals/SendDocumentModal';

/**
 * TransactionDetailDrawer
 * -----------------------------------------------------------------------------
 * Extensible, module-agnostic document details workspace matching the
 * Quotation Details Workspace visual architecture:
 * - Full-width workspace header with Back/Close button, document number,
 *   status badge, subtitle, and contextual action toolbar (Send, Print,
 *   Copy summary, and module actions).
 * - Responsive 3-column grid (left 2 cols for line items / allocations /
 *   primary content + activity audit timeline; right 1 col for summary,
 *   counterparty, and financial figures).
 *
 * Accessibility: portal + backdrop, role="dialog", aria-modal, Escape to close,
 * focus trap, focus restore.
 */

const TONE_CLASS: Record<DetailTone, string> = {
  default: 'text-slate-900 dark:text-white',
  emerald: 'text-emerald-600 dark:text-emerald-400',
  rose: 'text-rose-600 dark:text-rose-400',
  amber: 'text-amber-600 dark:text-amber-400',
  teal: 'text-brand-600 dark:text-brand-400',
  muted: 'text-slate-500 dark:text-slate-400',
};

const SPAN_CLASS: Record<1 | 2 | 3 | 4, string> = {
  1: 'sm:col-span-1',
  2: 'sm:col-span-2',
  3: 'sm:col-span-3',
  4: 'sm:col-span-4',
};

const Field: React.FC<{ field: DetailField }> = ({ field }) => (
  <div className={field.span ? SPAN_CLASS[field.span] : 'sm:col-span-1'}>
    <div className="text-2xs font-semibold text-slate-500 dark:text-slate-400">
      {field.label}
    </div>
    <div
      className={`mt-0.5 text-xs ${field.mono ? 'font-mono tabular-nums' : ''} ${
        TONE_CLASS[field.tone ?? 'default']
      }`}
    >
      {field.value}
    </div>
  </div>
);

export interface TransactionDetailDrawerProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  number?: React.ReactNode;
  typeLabel?: React.ReactNode;
  statusBadge?: React.ReactNode;
  subtitle?: React.ReactNode;
  sections: DetailSection[];
  /** Primary actions area (e.g. a TransactionActionMenu + custom buttons). */
  actions?: React.ReactNode;
  /** Audit timeline slot (read-only). */
  audit?: React.ReactNode;
  /** Footer slot (e.g. "Open full transaction"). */
  footer?: React.ReactNode;
  onOpenFull?: () => void;
  widthClass?: string;
  /** Optional label for the left back button (e.g. "Back to list"). */
  backLabel?: string;
  /** Optional Send payload to enable Email/WhatsApp/SMS dispatch via SendDocumentModal. */
  sendPayload?: SendDocumentPayload | null;
  /** Optional Print handler shown as a standard Print button in the header. */
  onPrint?: () => void;
}

const SIDEBAR_KEYS = new Set([
  'amounts',
  'summary',
  'totals',
  'vendor',
  'customer',
  'party',
  'counterparty',
  'account',
  'header',
  'metadata',
  'info',
  'details',
  'payment',
]);

export const TransactionDetailDrawer: React.FC<TransactionDetailDrawerProps> = ({
  open,
  onClose,
  title,
  number,
  typeLabel,
  statusBadge,
  subtitle,
  sections,
  actions,
  audit,
  footer,
  onOpenFull,
  widthClass = 'w-full max-w-5xl',
  backLabel = 'Back',
  sendPayload,
  onPrint,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);
  const [sendOpen, setSendOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) {
      setSendOpen(false);
      setCopied(false);
      return;
    }
    previouslyFocused.current = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => panelRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(t);
      previouslyFocused.current?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (sendOpen) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const root = panelRef.current;
      if (!root) return;
      const focusable = Array.from(
        root.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true');
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (active === first || !root.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, sendOpen]);

  if (!open) return null;

  // Partition sections like QuoteDetailsWorkspace: rich table/content sections go
  // to the left 2 columns; compact field/summary cards go to the right sidebar.
  const hasMultipleSections = sections.length >= 2;
  const mainSections: DetailSection[] = [];
  const sideSections: DetailSection[] = [];
  if (hasMultipleSections) {
    sections.forEach((sec) => {
      const key = String(sec.key || '').toLowerCase();
      const isRichContent = Boolean(sec.content) && (!sec.fields || sec.fields.length === 0);
      if (isRichContent || (!SIDEBAR_KEYS.has(key) && mainSections.length === 0)) {
        mainSections.push(sec);
      } else if (SIDEBAR_KEYS.has(key) || sideSections.length < Math.ceil(sections.length / 2)) {
        sideSections.push(sec);
      } else {
        mainSections.push(sec);
      }
    });
    if (mainSections.length === 0 && sideSections.length > 0) {
      mainSections.push(sideSections.shift()!);
    }
  } else {
    mainSections.push(...sections);
  }

  const handleCopySummary = async () => {
    try {
      const text = [
        typeof title === 'string' ? title : '',
        typeof number === 'string' ? `Ref: ${number}` : '',
        typeof typeLabel === 'string' ? `Type: ${typeLabel}` : '',
        typeof subtitle === 'string' ? subtitle : '',
      ]
        .filter(Boolean)
        .join(' · ');
      await navigator.clipboard.writeText(text || 'Transaction details');
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  const renderSectionCard = (section: DetailSection, isSidebar: boolean) => (
    <section
      key={section.key}
      className="surface overflow-hidden"
    >
      {section.title && (
        <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-white/10">
          {isSidebar ? (
            <Building2 className="h-3.5 w-3.5 text-slate-400" />
          ) : (
            <FileText className="h-3.5 w-3.5 text-slate-400" />
          )}
          <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
            {section.title}
          </h3>
        </div>
      )}
      <div className="p-4">
        {section.fields && section.fields.length > 0 && (
          <div
            className={`grid gap-3 ${
              isSidebar ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'
            }`}
          >
            {section.fields.map((f, i) => (
              <Field key={`${section.key}-${i}`} field={f} />
            ))}
          </div>
        )}
        {section.content && (
          <div className={section.fields && section.fields.length > 0 ? 'mt-3' : ''}>
            {section.content}
          </div>
        )}
      </div>
    </section>
  );

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[9998] flex items-center justify-center bg-slate-950/50 p-3 backdrop-blur-sm sm:p-5"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          className={`flex max-h-[calc(100dvh-2.5rem)] w-full flex-col overflow-hidden rounded-2xl border border-slate-200 bg-slate-50 shadow-2xl outline-none dark:border-white/10 dark:bg-slate-950 ${widthClass}`}
        >
          {/* ── Quotation-style Workspace Header ─────────────────────────── */}
          <div className="sticky top-0 z-10 border-b border-slate-200 bg-white px-4 py-3.5 dark:border-white/10 dark:bg-slate-900">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <button
                  type="button"
                  onClick={onClose}
                  className="btn btn-secondary shrink-0"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> {backLabel}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="truncate text-[16px] font-semibold leading-tight text-slate-900 dark:text-white">
                      {title}
                    </h2>
                    {statusBadge}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-slate-500 dark:text-slate-400">
                    {number != null && <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">{number}</span>}
                    {typeLabel != null && <span>· {typeLabel}</span>}
                  </div>
                  {subtitle != null && (
                    <p className="mt-0.5 text-caption text-slate-600 dark:text-slate-400">
                      {subtitle}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {sendPayload && (
                  <button
                    type="button"
                    onClick={() => setSendOpen(true)}
                    className="btn btn-primary btn-sm"
                  >
                    <Send className="h-3.5 w-3.5" /> Send
                  </button>
                )}
                {onPrint && (
                  <button
                    type="button"
                    onClick={onPrint}
                    className="btn btn-secondary btn-sm"
                  >
                    <Printer className="h-3.5 w-3.5" /> Print
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopySummary()}
                  title="Copy reference summary"
                  className="btn btn-secondary btn-sm"
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
                {actions}
                <button
                  type="button"
                  aria-label="Close details"
                  onClick={onClose}
                  className="ml-0.5 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-white/[0.08] dark:hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>

          {/* ── 3-Column Responsive Workspace Body ───────────────────────── */}
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {sideSections.length > 0 ? (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                <div className="flex flex-col gap-3 lg:col-span-2">
                  {mainSections.map((section) => renderSectionCard(section, false))}
                  {audit && (
                    <section className="surface overflow-hidden">
                      <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-white/10">
                        <History className="h-3.5 w-3.5 text-slate-400" />
                        <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                          Activity timeline
                        </h3>
                      </div>
                      <div className="p-4">{audit}</div>
                    </section>
                  )}
                </div>
                <div className="flex flex-col gap-3">
                  {sideSections.map((section) => renderSectionCard(section, true))}
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {mainSections.map((section) => renderSectionCard(section, false))}
                {audit && (
                  <section className="surface overflow-hidden">
                    <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-white/10">
                      <History className="h-3.5 w-3.5 text-slate-400" />
                      <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                        Activity timeline
                      </h3>
                    </div>
                    <div className="p-4">{audit}</div>
                  </section>
                )}
              </div>
            )}
          </div>

          {(footer || onOpenFull) && (
            <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-4 py-3 dark:border-white/10 dark:bg-slate-900">
              <div className="flex-1">{footer}</div>
              {onOpenFull && (
                <button
                  type="button"
                  onClick={onOpenFull}
                  className="btn btn-primary btn-sm"
                >
                  Open full transaction
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {sendPayload && (
        <SendDocumentModal
          open={sendOpen}
          onClose={() => setSendOpen(false)}
          document={sendPayload}
        />
      )}
    </>,
    document.body
  );
};
