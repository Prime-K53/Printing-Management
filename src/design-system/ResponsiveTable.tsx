import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, X } from 'lucide-react';

export type ResponsiveTableAlign = 'left' | 'right' | 'center';
export type ResponsiveTablePriority = 'identity' | 'value' | 'state' | 'secondary' | 'hidden';
export type ResponsiveTableDetailMode = 'auto' | 'inline' | 'sheet';
export type ResponsiveSortDirection = 'asc' | 'desc';

export interface ResponsiveTableSortOption {
  value: string;
  label: string;
  defaultDir?: ResponsiveSortDirection;
}

export interface ResponsiveTableColumn<T> {
  id: string;
  header: React.ReactNode;
  priority: ResponsiveTablePriority;
  align?: ResponsiveTableAlign;
  numeric?: boolean;
  sortKey?: string;
  headerClassName?: string;
  cellClassName?: string;
  renderCell: (row: T) => React.ReactNode;
}

export interface ResponsiveTableDetailField {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}

export interface ResponsiveTableRowDetails {
  /** Primary identity shown at the top of the bottom sheet (e.g. customer or vendor name). */
  title: React.ReactNode;
  /** Optional raw ID / secondary reference revealed inside the sheet (never shown on collapsed card). */
  subtitle?: React.ReactNode;
  /** Fixed top-right amount inside the bottom sheet (no label needed). */
  amount?: React.ReactNode;
  /** Optional unboxed status text inside the sheet. */
  status?: React.ReactNode;
  /** Labeled hidden fields revealed on expand or inside the bottom sheet. */
  fields: ResponsiveTableDetailField[];
  /** Optional notes block for full records. */
  notes?: React.ReactNode;
  /** Optional row action buttons/controls revealed inside the sheet. */
  actions?: React.ReactNode;
  /** Optional button to navigate to the full record workspace. */
  onOpenFull?: () => void;
  /** Label for the full-record button (defaults to "Open full record"). */
  openFullLabel?: string;
}

export interface ResponsiveTableSelectionState {
  selected: boolean;
  onToggle: (opts?: { shiftKey?: boolean }) => void;
}

export interface ResponsiveTableCardProps<T> {
  row: T;
  rowKey: string | number;
  selected?: boolean;
  highlighted?: boolean;
  muted?: boolean;
  onToggleSelect?: (opts?: { shiftKey?: boolean }) => void;
  selectLabel?: string;
  /** Line 1 left — identity (name/party, never raw ID). */
  title: React.ReactNode;
  /** Line 1 right — value (fixed top-right slot, tabular-nums, no label). */
  amount?: React.ReactNode;
  /** Optional color class for amount (defaults to neutral foreground). */
  amountClassName?: string;
  /** Line 2 left — state (unboxed colored text, never pill clutter). */
  status?: React.ReactNode;
  /** Line 2 trailing — labeled ambiguous metadata (e.g. "Due Mar 4", "Issued Feb 12"). */
  meta?: React.ReactNode;
  /** Hidden details revealed on tap (inline if <=2 fields & no notes/actions, otherwise bottom sheet). */
  details?: ResponsiveTableRowDetails;
  detailMode?: ResponsiveTableDetailMode;
  onOpenSheet?: (details: ResponsiveTableRowDetails, triggerEl: HTMLElement | null) => void;
  onContextMenu?: (e: React.MouseEvent<HTMLElement>) => void;
  recordId?: string;
  dataAttributes?: Record<string, string | undefined>;
}

/** Format an ISO/date string concisely for labeled card metadata (e.g. "Mar 4"). */
export function formatShortCardDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const datePart = trimmed.slice(0, 10);
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(datePart)
    ? new Date(`${datePart}T00:00:00`)
    : new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return datePart;
  const currentYear = new Date().getFullYear();
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(parsed.getFullYear() !== currentYear ? { year: 'numeric' } : {}),
  });
}

function shouldExpandInline(
  details: ResponsiveTableRowDetails | undefined,
  mode: ResponsiveTableDetailMode,
): boolean {
  if (!details) return false;
  if (mode === 'inline') return true;
  if (mode === 'sheet') return false;
  return details.fields.length <= 2 && !details.notes && !details.actions && !details.onOpenFull;
}

export interface ResponsiveCardSortBarProps {
  sortOptions: ResponsiveTableSortOption[];
  sortKey: string;
  sortDir: ResponsiveSortDirection;
  onSortChange: (key: string, dir: ResponsiveSortDirection) => void;
  selectAll?: {
    checked: boolean;
    onToggle: () => void;
    label: string;
  };
  sortLabel?: string;
  className?: string;
}

export const ResponsiveCardSortBar: React.FC<ResponsiveCardSortBarProps> = ({
  sortOptions,
  sortKey,
  sortDir,
  onSortChange,
  selectAll,
  sortLabel = 'Sort records',
  className = '',
}) => {
  const selectId = useId();
  const handleFieldChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextKey = e.target.value;
    const option = sortOptions.find((o) => o.value === nextKey);
    onSortChange(nextKey, option?.defaultDir ?? sortDir);
  };

  return (
    <div
      data-rt-sort-bar="true"
      className={`flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/60 ${className}`}
    >
      {selectAll ? (
        <label className="flex min-h-[40px] cursor-pointer items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
          <input
            type="checkbox"
            checked={selectAll.checked}
            onChange={selectAll.onToggle}
            aria-label={selectAll.label}
            className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500 dark:border-slate-600 dark:bg-slate-800"
          />
          <span>Select all</span>
        </label>
      ) : (
        <span className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          Sort
        </span>
      )}
      <div className="ml-auto flex items-center gap-1.5">
        <label htmlFor={selectId} className="sr-only">
          {sortLabel}
        </label>
        <select
          id={selectId}
          aria-label={sortLabel}
          value={sortKey}
          onChange={handleFieldChange}
          className="h-10 min-w-[128px] rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-800 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        >
          {sortOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          aria-label={`Sort ${sortDir === 'asc' ? 'descending' : 'ascending'}`}
          title={sortDir === 'asc' ? 'Ascending (tap for descending)' : 'Descending (tap for ascending)'}
          onClick={() => onSortChange(sortKey, sortDir === 'asc' ? 'desc' : 'asc')}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          {sortDir === 'asc' ? (
            <ArrowUp className="h-4 w-4" aria-hidden="true" />
          ) : (
            <ArrowDown className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
};

export interface ResponsiveDetailSheetProps {
  open: boolean;
  details: ResponsiveTableRowDetails | null;
  onClose: () => void;
}

export const ResponsiveDetailSheet: React.FC<ResponsiveDetailSheetProps> = ({
  open,
  details,
  onClose,
}) => {
  const titleId = useId();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => closeBtnRef.current?.focus(), 0);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!open || !details) return null;

  const sheetNode = (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center"
      role="presentation"
    >
      <div
        className="rt-sheet-backdrop fixed inset-0 bg-slate-950/45 backdrop-blur-[1px]"
        aria-hidden="true"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-rt-sheet="true"
        className="rt-sheet-panel relative z-10 flex max-h-[85vh] w-full max-w-xl flex-col rounded-t-2xl border border-b-0 border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
      >
        <div className="flex justify-center pt-2.5 pb-1" aria-hidden="true">
          <div className="h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        {/* Header: identity left, fixed top-right tabular amount */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 px-5 pt-2 pb-4 dark:border-slate-800">
          <div className="min-w-0 flex-1">
            <h2
              id={titleId}
              className="truncate text-base font-semibold tracking-tight text-slate-900 dark:text-slate-50"
            >
              {details.title}
            </h2>
            {(details.subtitle || details.status) && (
              <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                {details.subtitle && (
                  <span className="font-mono text-slate-600 dark:text-slate-300">
                    {details.subtitle}
                  </span>
                )}
                {details.subtitle && details.status && (
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                    ·
                  </span>
                )}
                {details.status && <span>{details.status}</span>}
              </div>
            )}
          </div>
          <div className="flex shrink-0 items-start gap-2.5">
            {details.amount != null && (
              <div className="pt-0.5 text-right font-sans text-base font-semibold tabular-nums whitespace-nowrap text-slate-900 dark:text-slate-50">
                {details.amount}
              </div>
            )}
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              aria-label="Close details"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Scrollable hidden details body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {details.fields.length > 0 && (
            <dl className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {details.fields.map((field, idx) => (
                <div
                  key={`${field.label}-${idx}`}
                  className="flex items-baseline justify-between gap-4 py-2.5 text-sm"
                >
                  <dt className="shrink-0 text-xs font-medium text-slate-500 dark:text-slate-400">
                    {field.label}
                  </dt>
                  <dd
                    className={`min-w-0 text-right text-slate-900 dark:text-slate-100 ${
                      field.mono ? 'font-mono text-xs tabular-nums' : 'font-medium'
                    }`}
                  >
                    {field.value}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {details.notes && (
            <div className="mt-4 border-t border-slate-200/80 pt-3.5 dark:border-slate-800">
              <div className="mb-1 text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Notes
              </div>
              <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                {details.notes}
              </div>
            </div>
          )}
        </div>

        {/* Actions footer */}
        {(details.actions || details.onOpenFull) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 bg-slate-50/70 px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] dark:border-slate-800 dark:bg-slate-900/90">
            <div className="flex flex-wrap items-center gap-2">
              {details.actions}
            </div>
            {details.onOpenFull && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  details.onOpenFull?.();
                }}
                className="ml-auto inline-flex min-h-[40px] items-center justify-center rounded-md bg-brand-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-brand-700 focus:outline-none focus:ring-2 focus:ring-brand-500/40"
              >
                {details.openFullLabel || 'Open full record'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(sheetNode, document.body) : sheetNode;
};

/**
 * Single thumb-sized card row (2 lines: name left / amount right, status + labeled date underneath).
 * Tapping reveals hidden details inline (<=2 fields, no notes/actions) or via bottom sheet (full record).
 */
export function ResponsiveTableCard<T>({
  selected = false,
  highlighted = false,
  muted = false,
  onToggleSelect,
  selectLabel,
  title,
  amount,
  amountClassName = 'text-slate-900 dark:text-slate-50',
  status,
  meta,
  details,
  detailMode = 'auto',
  onOpenSheet,
  onContextMenu,
  recordId,
  dataAttributes,
}: ResponsiveTableCardProps<T>) {
  const [expanded, setExpanded] = useState(false);
  const inlineMode = shouldExpandInline(details, detailMode);
  const interactive = Boolean(details && (inlineMode || onOpenSheet));
  const triggerRef = useRef<HTMLDivElement | null>(null);

  const handleActivate = () => {
    if (!details) return;
    if (inlineMode) {
      setExpanded((prev) => !prev);
      return;
    }
    onOpenSheet?.(details, triggerRef.current);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!interactive) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleActivate();
    }
  };

  return (
    <div
      ref={triggerRef}
      data-rt-card="true"
      data-record-id={recordId}
      data-highlighted={highlighted ? 'true' : undefined}
      {...dataAttributes}
      onContextMenu={onContextMenu}
      className={`border-b border-slate-200/80 last:border-b-0 transition-colors dark:border-slate-800 ${
        muted ? 'opacity-65' : ''
      } ${
        highlighted
          ? 'bg-brand-50/90 ring-2 ring-inset ring-brand-500/70 dark:bg-brand-900/30 dark:ring-brand-400/70'
          : selected
            ? 'bg-blue-50/60 dark:bg-blue-950/25'
            : 'bg-white dark:bg-slate-950/30'
      }`}
    >
      <div className="flex min-h-[64px] items-stretch">
        {onToggleSelect && (
          <div
            className="flex shrink-0 items-center pl-3 pr-1"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              type="checkbox"
              aria-label={selectLabel || 'Select row'}
              checked={selected}
              onChange={(e) =>
                onToggleSelect({ shiftKey: (e.nativeEvent as MouseEvent).shiftKey })
              }
              className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500 dark:border-slate-600 dark:bg-slate-800"
            />
          </div>
        )}
        <div
          role={interactive ? 'button' : undefined}
          tabIndex={interactive ? 0 : undefined}
          aria-expanded={interactive && inlineMode ? expanded : undefined}
          aria-haspopup={interactive && !inlineMode ? 'dialog' : undefined}
          onClick={interactive ? handleActivate : undefined}
          onKeyDown={handleKeyDown}
          className={`flex min-w-0 flex-1 items-center gap-2 px-3.5 py-3 text-left ${
            interactive
              ? 'cursor-pointer hover:bg-slate-50/90 active:bg-slate-100/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 dark:hover:bg-slate-900/70 dark:active:bg-slate-800/70'
              : ''
          }`}
        >
          <div className="min-w-0 flex-1">
            {/* Line 1: Identity left, fixed-slot tabular amount right (no label) */}
            <div className="flex items-baseline justify-between gap-3">
              <div className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900 dark:text-slate-50">
                {title}
              </div>
              {amount != null && (
                <div
                  data-rt-amount="true"
                  className={`shrink-0 whitespace-nowrap text-right text-sm font-semibold tabular-nums ${amountClassName}`}
                >
                  {amount}
                </div>
              )}
            </div>
            {/* Line 2: State + labeled ambiguous metadata underneath */}
            {(status || meta) && (
              <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                {status && <span className="shrink-0">{status}</span>}
                {status && meta && (
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                    ·
                  </span>
                )}
                {meta && <span className="min-w-0 truncate">{meta}</span>}
              </div>
            )}
          </div>
          {interactive && (
            <span className="shrink-0 text-slate-400 dark:text-slate-500" aria-hidden="true">
              {inlineMode ? (
                <ChevronDown
                  className={`h-4 w-4 transition-transform duration-150 ${
                    expanded ? 'rotate-180' : ''
                  }`}
                />
              ) : (
                <ChevronRight className="h-4 w-4" />
              )}
            </span>
          )}
        </div>
      </div>

      {/* Simple record (<= 2 hidden fields): expand in place */}
      {inlineMode && expanded && details && (
        <dl
          data-rt-inline-details="true"
          className={`grid grid-cols-2 gap-x-4 gap-y-2 border-t border-slate-100 bg-slate-50/60 py-2.5 pr-4 dark:border-slate-800/80 dark:bg-slate-900/50 ${
            onToggleSelect ? 'pl-11' : 'pl-3.5'
          }`}
        >
          {details.fields.map((field, idx) => (
            <div key={`${field.label}-${idx}`} className="min-w-0">
              <dt className="text-2xs font-medium text-slate-500 dark:text-slate-400">
                {field.label}
              </dt>
              <dd
                className={`mt-0.5 truncate text-xs text-slate-900 dark:text-slate-100 ${
                  field.mono ? 'font-mono tabular-nums' : 'font-medium'
                }`}
              >
                {field.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

export interface ResponsiveTableProps<T> {
  data: T[];
  getRowKey: (row: T) => string | number;
  columns: ResponsiveTableColumn<T>[];
  /** Card line 1 left: identity (never raw ID). */
  cardTitle: (row: T) => React.ReactNode;
  /** Card line 1 right: value (fixed top-right tabular slot, no label). */
  cardAmount?: (row: T) => React.ReactNode;
  cardAmountClassName?: (row: T) => string;
  /** Card line 2 left: state (unboxed semantic colored text). */
  cardStatus?: (row: T) => React.ReactNode;
  /** Card line 2 trailing: labeled ambiguous context (e.g. "Due Mar 4"). */
  cardMeta?: (row: T) => React.ReactNode;
  /** Hidden details revealed on tap (inline if <=2 fields, else bottom sheet). */
  getDetails?: (row: T) => ResponsiveTableRowDetails;
  detailMode?: ResponsiveTableDetailMode;
  /** Sort control wired to both desktop headers and card-mode sort dropdown. */
  sortOptions?: ResponsiveTableSortOption[];
  sortKey?: string;
  sortDir?: ResponsiveSortDirection;
  onSortChange?: (key: string, dir: ResponsiveSortDirection) => void;
  sortLabel?: string;
  /** Optional bulk selection. */
  selectedKeys?: Set<string | number>;
  onToggleSelect?: (key: string | number, opts?: { shiftKey?: boolean }) => void;
  onToggleSelectAll?: () => void;
  getSelectLabel?: (row: T) => string;
  /** Desktop row interaction. */
  onRowClick?: (row: T) => void;
  onRowContextMenu?: (row: T, point: { x: number; y: number }) => void;
  isRowMuted?: (row: T) => boolean;
  isRowHighlighted?: (row: T) => boolean;
  getRecordId?: (row: T) => string;
  loading?: boolean;
  emptyMessage?: React.ReactNode;
  toolbar?: React.ReactNode;
  footer?: React.ReactNode;
  compact?: boolean;
  className?: string;
}

/**
 * Container-query responsive table:
 * - >= 700px container width: full multi-column `.data-table`.
 * - < 700px container width (phone, tablet, or narrow desktop side panel):
 *   2-line stacked cards with fixed top-right tabular amount, labeled dates,
 *   sort dropdown control, and tap-to-reveal inline details or bottom sheet.
 */
export function ResponsiveTable<T>({
  data,
  getRowKey,
  columns,
  cardTitle,
  cardAmount,
  cardAmountClassName,
  cardStatus,
  cardMeta,
  getDetails,
  detailMode = 'auto',
  sortOptions,
  sortKey,
  sortDir = 'desc',
  onSortChange,
  sortLabel,
  selectedKeys,
  onToggleSelect,
  onToggleSelectAll,
  getSelectLabel,
  onRowClick,
  onRowContextMenu,
  isRowMuted,
  isRowHighlighted,
  getRecordId,
  loading = false,
  emptyMessage = 'No records found.',
  toolbar,
  footer,
  compact = false,
  className = '',
}: ResponsiveTableProps<T>) {
  const [sheetDetails, setSheetDetails] = useState<ResponsiveTableRowDetails | null>(null);
  const sheetTriggerRef = useRef<HTMLElement | null>(null);

  const allSelected =
    Boolean(selectedKeys && onToggleSelectAll) &&
    data.length > 0 &&
    data.every((row) => selectedKeys!.has(getRowKey(row)));

  const handleOpenSheet = (details: ResponsiveTableRowDetails, triggerEl: HTMLElement | null) => {
    sheetTriggerRef.current = triggerEl;
    setSheetDetails(details);
  };

  const handleCloseSheet = () => {
    setSheetDetails(null);
    window.setTimeout(() => sheetTriggerRef.current?.focus(), 0);
  };

  const handleHeaderSort = (col: ResponsiveTableColumn<T>) => {
    if (!col.sortKey || !onSortChange) return;
    if (sortKey === col.sortKey) {
      onSortChange(col.sortKey, sortDir === 'asc' ? 'desc' : 'asc');
    } else {
      const opt = sortOptions?.find((o) => o.value === col.sortKey);
      onSortChange(col.sortKey, opt?.defaultDir ?? (col.numeric ? 'desc' : 'asc'));
    }
  };

  return (
    <div className={`responsive-table-shell surface overflow-hidden ${className}`}>
      {toolbar}

      {/* Card view (< 700px container width) */}
      <div className="rt-card-view" data-rt-view="cards">
        {sortOptions && sortOptions.length > 0 && sortKey && onSortChange && (
          <ResponsiveCardSortBar
            sortOptions={sortOptions}
            sortKey={sortKey}
            sortDir={sortDir}
            onSortChange={onSortChange}
            sortLabel={sortLabel}
            selectAll={
              onToggleSelectAll
                ? { checked: allSelected, onToggle: onToggleSelectAll, label: 'Select all rows' }
                : undefined
            }
          />
        )}
        {loading && data.length === 0 ? (
          <div className="divide-y divide-slate-100 dark:divide-slate-800" aria-busy="true">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex min-h-[64px] flex-col justify-center gap-2 px-3.5 py-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="h-3.5 w-2/5 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                  <div className="h-3.5 w-20 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                </div>
                <div className="h-3 w-1/2 animate-pulse rounded bg-slate-100 dark:bg-slate-800/70" />
              </div>
            ))}
          </div>
        ) : data.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
            {emptyMessage}
          </div>
        ) : (
          <div>
            {data.map((row) => {
              const key = getRowKey(row);
              const details = getDetails?.(row);
              return (
                <ResponsiveTableCard
                  key={key}
                  row={row}
                  rowKey={key}
                  recordId={getRecordId?.(row)}
                  selected={selectedKeys?.has(key) ?? false}
                  highlighted={isRowHighlighted?.(row) ?? false}
                  muted={isRowMuted?.(row) ?? false}
                  onToggleSelect={
                    onToggleSelect ? (opts) => onToggleSelect(key, opts) : undefined
                  }
                  selectLabel={getSelectLabel ? getSelectLabel(row) : `Select row ${key}`}
                  title={cardTitle(row)}
                  amount={cardAmount?.(row)}
                  amountClassName={cardAmountClassName?.(row)}
                  status={cardStatus?.(row)}
                  meta={cardMeta?.(row)}
                  details={details}
                  detailMode={detailMode}
                  onOpenSheet={handleOpenSheet}
                  onContextMenu={
                    onRowContextMenu
                      ? (e) => {
                          e.preventDefault();
                          onRowContextMenu(row, { x: e.clientX, y: e.clientY });
                        }
                      : undefined
                  }
                />
              );
            })}
          </div>
        )}
      </div>

      {/* Desktop table view (>= 700px container width) */}
      <div className="rt-desktop-view overflow-x-auto" data-rt-view="table">
        <table className={`data-table ${compact ? 'data-table-compact' : ''}`}>
          <thead>
            <tr>
              {onToggleSelect && (
                <th className="w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all rows"
                    checked={allSelected}
                    onChange={() => onToggleSelectAll?.()}
                  />
                </th>
              )}
              {columns.map((col) => {
                const alignClass =
                  col.align === 'right' || col.numeric
                    ? 'text-right'
                    : col.align === 'center'
                      ? 'text-center'
                      : 'text-left';
                const sortable = Boolean(col.sortKey && onSortChange);
                const active = sortable && sortKey === col.sortKey;
                return (
                  <th key={col.id} className={`${alignClass} ${col.headerClassName || ''}`}>
                    {sortable ? (
                      <button
                        type="button"
                        onClick={() => handleHeaderSort(col)}
                        className={`inline-flex items-center gap-1 ${
                          col.align === 'right' || col.numeric ? 'ml-auto' : ''
                        }`}
                      >
                        <span>{col.header}</span>
                        {active &&
                          (sortDir === 'asc' ? (
                            <ArrowUp className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <ArrowDown className="h-3 w-3" aria-hidden="true" />
                          ))}
                      </button>
                    ) : (
                      col.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {loading && data.length === 0 ? (
              [0, 1, 2, 3].map((i) => (
                <tr key={i} aria-busy="true">
                  <td colSpan={columns.length + (onToggleSelect ? 1 : 0)} className="px-3 py-3">
                    <div className="h-3.5 w-full animate-pulse rounded bg-slate-100 dark:bg-slate-800/70" />
                  </td>
                </tr>
              ))
            ) : data.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length + (onToggleSelect ? 1 : 0)}
                  className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400"
                >
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              data.map((row) => {
                const key = getRowKey(row);
                const isSelected = selectedKeys?.has(key) ?? false;
                const isHighlighted = isRowHighlighted?.(row) ?? false;
                const muted = isRowMuted?.(row) ?? false;
                return (
                  <tr
                    key={key}
                    data-record-id={getRecordId?.(row)}
                    data-highlighted={isHighlighted ? 'true' : undefined}
                    data-selected={isSelected ? 'true' : undefined}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    onContextMenu={
                      onRowContextMenu
                        ? (e) => {
                            e.preventDefault();
                            onRowContextMenu(row, { x: e.clientX, y: e.clientY });
                          }
                        : undefined
                    }
                    className={`${onRowClick ? 'cursor-pointer' : ''} ${
                      muted ? 'opacity-60' : ''
                    } ${
                      isHighlighted
                        ? 'bg-brand-50/95 ring-2 ring-inset ring-brand-500/80 dark:bg-brand-900/35 dark:ring-brand-400/80'
                        : ''
                    }`}
                  >
                    {onToggleSelect && (
                      <td className="align-middle" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={getSelectLabel ? getSelectLabel(row) : `Select row ${key}`}
                          checked={isSelected}
                          onChange={(e) =>
                            onToggleSelect(key, {
                              shiftKey: (e.nativeEvent as MouseEvent).shiftKey,
                            })
                          }
                        />
                      </td>
                    )}
                    {columns.map((col) => {
                      const alignClass =
                        col.numeric
                          ? 'numeric-cell'
                          : col.align === 'right'
                            ? 'text-right'
                            : col.align === 'center'
                              ? 'text-center'
                              : 'text-left';
                      return (
                        <td key={col.id} className={`${alignClass} ${col.cellClassName || ''}`}>
                          {col.renderCell(row)}
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {footer}

      <ResponsiveDetailSheet
        open={Boolean(sheetDetails)}
        details={sheetDetails}
        onClose={handleCloseSheet}
      />
    </div>
  );
}
