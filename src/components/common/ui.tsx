import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Inbox,
  Info,
  Loader2,
  Mail,
  Phone,
  Plus,
  RefreshCw,
  Search,
  X,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { DESIGN_TOKENS, type IconSizeToken } from '../../design-system/tokens';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  AnimatedCard,
  AnimatedHorizontalBar,
  AnimatedNavIndicator,
  AnimatedSvgArea,
  AnimatedSvgPath,
  ContentReveal,
  isTestEnvironment,
  useMotionLayoutId,
} from '../animation';

/**
 * Prime Printing ERP — Unified Design System Component Primitives (Standards 01–10)
 * -----------------------------------------------------------------------------
 * Reusable, accessible, theme-aware UI building blocks governing typography,
 * contrast, spacing, iconography, interactive states, and dialogs.
 */

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'purple';

const TONE_BADGE: Record<Tone, string> = {
  neutral:
    'bg-slate-100 text-slate-700 dark:bg-white/[0.08] dark:text-slate-200',
  info: 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300',
  success:
    'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
  warning: 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  danger: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
  purple: 'bg-purple-50 text-purple-700 dark:bg-purple-500/15 dark:text-purple-300',
};

const TONE_ICON: Record<Tone, LucideIcon | null> = {
  neutral: null,
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  danger: XCircle,
  purple: Info,
};

/* ---------------------------------------------------------------------------
   Standard Icon Wrapper (Standard 06: Iconography)
   --------------------------------------------------------------------------- */

export const AppIcon: React.FC<{
  icon: LucideIcon;
  size?: IconSizeToken;
  className?: string;
  decorative?: boolean;
  label?: string;
}> = ({ icon: Icon, size = 'sm', className = '', decorative = true, label }) => {
  const px = DESIGN_TOKENS.iconography.sizes[size];
  return (
    <Icon
      size={px}
      strokeWidth={DESIGN_TOKENS.iconography.strokeWidth}
      className={`shrink-0 ${className}`}
      aria-hidden={decorative && !label ? true : undefined}
      aria-label={label}
    />
  );
};

/* ---------------------------------------------------------------------------
   Status Badge (Standard 03 & 05: Never hue-only; paired with text/icon)
   --------------------------------------------------------------------------- */

export const StatusBadge: React.FC<{
  tone?: Tone;
  children: React.ReactNode;
  className?: string;
  showIcon?: boolean;
  icon?: React.ReactNode;
}> = ({ tone = 'neutral', children, className = '', showIcon = false, icon }) => {
  const ToneIcon = TONE_ICON[tone];
  return (
    <span className={`badge ${TONE_BADGE[tone]} ${className}`}>
      {icon ?? (showIcon && ToneIcon ? <ToneIcon className="h-3 w-3 shrink-0" strokeWidth={1.75} aria-hidden="true" /> : null)}
      <span>{children}</span>
    </span>
  );
};

/* ---------------------------------------------------------------------------
   Standardized Buttons & Form Controls (Standard 05 & 08)
   --------------------------------------------------------------------------- */

export type ButtonVariant = 'primary' | 'secondary' | 'emerald' | 'danger' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  loadingLabel?: string;
  icon?: React.ReactNode;
  iconRight?: React.ReactNode;
}

const BUTTON_VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: 'btn-primary',
  secondary: 'btn-secondary',
  emerald: 'btn-emerald',
  danger: 'btn-danger',
  ghost: 'btn-ghost',
};

const BUTTON_SIZE_CLASS: Record<ButtonSize, string> = {
  sm: 'btn-sm',
  md: '',
  lg: 'btn-lg',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'primary',
      size = 'md',
      loading = false,
      loadingLabel,
      icon,
      iconRight,
      disabled,
      className = '',
      type = 'button',
      children,
      ...rest
    },
    ref
  ) => (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`btn ${BUTTON_VARIANT_CLASS[variant]} ${BUTTON_SIZE_CLASS[size]} ${className}`}
      {...rest}
    >
      {loading ? (
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" strokeWidth={1.75} aria-hidden="true" />
      ) : (
        icon
      )}
      <span className="inline-flex items-center gap-1.5">{loading && loadingLabel ? loadingLabel : children}</span>
      {!loading && iconRight}
    </button>
  )
);
Button.displayName = 'Button';

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  variant?: 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ label, variant = 'ghost', size = 'md', className = '', type = 'button', children, ...rest }, ref) => {
    const dim = size === 'sm' ? 'h-8 w-8' : 'h-9 w-9';
    const look =
      variant === 'secondary'
        ? 'border border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08] dark:hover:text-white'
        : variant === 'danger'
        ? 'text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/15'
        : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.08] dark:hover:text-white';
    return (
      <button
        ref={ref}
        type={type}
        aria-label={label}
        title={rest.title || label}
        className={`inline-flex ${dim} shrink-0 items-center justify-center rounded-lg transition-colors disabled:pointer-events-none disabled:opacity-50 ${look} ${className}`}
        {...rest}
      >
        {children}
      </button>
    );
  }
);
IconButton.displayName = 'IconButton';

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  mono?: boolean;
  invalid?: boolean;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ mono = false, invalid, className = '', ...rest }, ref) => (
    <input
      ref={ref}
      aria-invalid={invalid || rest['aria-invalid']}
      className={`app-input ${mono ? 'app-input-mono' : ''} ${className}`}
      {...rest}
    />
  )
);
Input.displayName = 'Input';

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean;
}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ invalid, className = '', children, ...rest }, ref) => (
    <select
      ref={ref}
      aria-invalid={invalid || rest['aria-invalid']}
      className={`app-input ${className}`}
      {...rest}
    >
      {children}
    </select>
  )
);
Select.displayName = 'Select';

export interface SearchableSelectOption {
  value: string;
  label?: string;
  hint?: string;
}

export interface SearchableSelectProps {
  options: ReadonlyArray<SearchableSelectOption>;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  ariaLabel?: string;
  /** Accept typed values that are not present in `options` (combobox behaviour). */
  allowCustom?: boolean;
  /** Text shown when a search yields no options and no custom value applies. */
  emptyLabel?: string;
  /** Render the trigger and option values with the monospace treatment. */
  mono?: boolean;
}

/**
 * SearchableSelect — searchable dropdown (combobox) primitive.
 * A trigger button opens a popover with a search field and a filtered option
 * list. Supports keyboard navigation (↑/↓/Enter/Escape), outside-click close,
 * and optional free-form values via `allowCustom`.
 */
export const SearchableSelect: React.FC<SearchableSelectProps> = ({
  options,
  value,
  onChange,
  placeholder = 'Select…',
  disabled = false,
  className = '',
  id,
  ariaLabel,
  allowCustom = false,
  emptyLabel = 'No matches',
  mono = false,
}) => {
  const generatedId = useId();
  const triggerId = id ?? generatedId;
  const listId = `${triggerId}-list`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selected = options.find(o => o.value === value) ?? null;
  const displayLabel = selected ? selected.label ?? selected.value : value;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      o =>
        o.value.toLowerCase().includes(q) ||
        (o.label ?? '').toLowerCase().includes(q) ||
        (o.hint ?? '').toLowerCase().includes(q),
    );
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  const choose = (next: string) => {
    onChange(next);
    setOpen(false);
    setQuery('');
    setActiveIndex(-1);
  };

  const customValue = query.trim();
  const showCustom =
    allowCustom &&
    customValue.length > 0 &&
    !options.some(o => o.value.toLowerCase() === customValue.toLowerCase());

  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex(i => (filtered.length ? (i + 1) % filtered.length : -1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex(i => (filtered.length ? (i - 1 + filtered.length) % filtered.length : -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIndex >= 0 && filtered[activeIndex]) {
        choose(filtered[activeIndex].value);
      } else if (showCustom) {
        choose(customValue);
      } else if (filtered.length === 1) {
        choose(filtered[0].value);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    }
  };

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        id={triggerId}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => {
          setOpen(o => !o);
          setQuery('');
          setActiveIndex(-1);
        }}
        className={`app-input flex w-full items-center justify-between gap-2 text-left ${mono ? 'font-mono text-xs' : ''}`}
      >
        <span className={`min-w-0 flex-1 truncate ${displayLabel ? '' : 'text-slate-400 dark:text-slate-500'}`}>
          {displayLabel || placeholder}
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div className="absolute z-50 mt-1 w-full overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg dark:border-white/10 dark:bg-slate-900">
          <div className="flex items-center gap-2 border-b border-slate-100 px-2.5 py-2 dark:border-white/[0.06]">
            <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" strokeWidth={1.75} aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={e => {
                setQuery(e.target.value);
                setActiveIndex(-1);
              }}
              onKeyDown={onSearchKeyDown}
              placeholder="Search…"
              aria-label="Search options"
              className="w-full bg-transparent text-xs text-slate-900 outline-none placeholder:text-slate-400 dark:text-slate-100"
            />
          </div>
          <ul role="listbox" id={listId} className="max-h-56 overflow-y-auto py-1">
            {filtered.map((o, i) => {
              const isSelected = o.value === value;
              return (
                <li key={o.value}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setActiveIndex(i)}
                    onClick={() => choose(o.value)}
                    className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs ${
                      i === activeIndex ? 'bg-brand-50 dark:bg-brand-500/15' : ''
                    } ${
                      isSelected
                        ? 'font-semibold text-brand-700 dark:text-brand-300'
                        : 'text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <span className="min-w-0 truncate">
                      <span className={mono ? 'font-mono' : ''}>{o.label ?? o.value}</span>
                      {o.hint && <span className="ml-1.5 text-2xs text-slate-400">{o.hint}</span>}
                    </span>
                    {isSelected && <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
            {filtered.length === 0 && !showCustom && (
              <li className="px-2.5 py-2 text-2xs text-slate-400">{emptyLabel}</li>
            )}
          </ul>
          {showCustom && (
            <button
              type="button"
              onClick={() => choose(customValue)}
              className="flex w-full items-center gap-2 border-t border-slate-100 px-2.5 py-2 text-left text-xs text-brand-700 hover:bg-brand-50 dark:border-white/[0.06] dark:text-brand-300 dark:hover:bg-brand-500/15"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
              <span className="min-w-0 truncate">Use “{customValue}”</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
SearchableSelect.displayName = 'SearchableSelect';

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ invalid, className = '', ...rest }, ref) => (
    <textarea
      ref={ref}
      aria-invalid={invalid || rest['aria-invalid']}
      className={`app-input ${className}`}
      {...rest}
    />
  )
);
Textarea.displayName = 'Textarea';

/* ---------------------------------------------------------------------------
   Accessible Tabs / Segmented Control (Standard 05 & 08)
   --------------------------------------------------------------------------- */

export interface TabOption<T extends string = string> {
  id: T;
  label: string;
  icon?: React.ReactNode;
  badge?: string | number;
  disabled?: boolean;
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  ariaLabel = 'Section tabs',
  className = '',
}: {
  tabs: ReadonlyArray<TabOption<T>>;
  value: T;
  onChange: (id: T) => void;
  ariaLabel?: string;
  className?: string;
}) {
  const layoutGroupId = useMotionLayoutId('tabs');
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`inline-flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-lg border border-slate-200 bg-slate-100/80 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden min-[900px]:flex-wrap dark:border-white/[0.08] dark:bg-white/[0.04] ${className}`}
    >
      {tabs.map((tab, index) => {
        const selected = tab.id === value;
        const focusTab = (nextIndex: number) => {
          const next = tabs[(nextIndex + tabs.length) % tabs.length];
          onChange(next.id);
          requestAnimationFrame(() => {
            document.getElementById(`tab-${next.id}`)?.focus();
          });
        };
        const onKeyDown = (e: React.KeyboardEvent) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
            e.preventDefault();
            focusTab(index + 1);
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
            e.preventDefault();
            focusTab(index - 1);
          } else if (e.key === 'Home') {
            e.preventDefault();
            focusTab(0);
          } else if (e.key === 'End') {
            e.preventDefault();
            focusTab(tabs.length - 1);
          }
        };
        return (
          <button
            key={tab.id}
            id={`tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`panel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            disabled={tab.disabled}
            onClick={() => onChange(tab.id)}
            onKeyDown={onKeyDown}
            className={`relative inline-flex min-h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-caption font-semibold transition-colors disabled:pointer-events-none disabled:opacity-50 ${
              selected
                ? 'text-slate-900 dark:text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            {selected && (
              <AnimatedNavIndicator
                layoutGroupId={layoutGroupId}
                className="absolute inset-0 rounded-md bg-white shadow-xs dark:bg-slate-800"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {tab.icon}
              <span>{tab.label}</span>
              {tab.badge !== undefined && (
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-2xs font-bold tabular-nums ${
                    selected
                      ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/20 dark:text-brand-300'
                      : 'bg-slate-200/80 text-slate-700 dark:bg-white/10 dark:text-slate-300'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Page Chrome & Surfaces (Standards 01, 02, 04)
   --------------------------------------------------------------------------- */

export const PageShell: React.FC<{
  children: React.ReactNode;
  className?: string;
}> = ({ children, className = '' }) => (
  <div className={`page-shell mx-auto w-full space-y-4 min-[600px]:space-y-6 px-3 py-3 min-[600px]:px-5 min-[600px]:py-5 min-[1200px]:px-8 ${className}`}>
    {children}
  </div>
);

export const PageHeader: React.FC<{
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  actions?: React.ReactNode;
}> = ({ title, subtitle, icon, actions }) => (
  <div className="page-head">
    <div className="page-head-main">
      {icon && (
        <span className="page-head-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <div className="min-w-0">
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
    </div>
    {actions && <div className="page-actions">{actions}</div>}
  </div>
);

const TONE_ICON_TILE: Record<'neutral' | 'blue' | 'emerald' | 'amber' | 'rose', string> = {
  neutral: 'bg-slate-100 text-slate-600 dark:bg-white/[0.08] dark:text-slate-300',
  blue: 'bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-300',
  emerald: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300',
  amber: 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300',
  rose: 'bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300',
};

const TONE_TEXT: Record<'neutral' | 'blue' | 'emerald' | 'amber' | 'rose', string> = {
  neutral: 'text-slate-500 dark:text-slate-400',
  blue: 'text-brand-600 dark:text-brand-400',
  emerald: 'text-emerald-600 dark:text-emerald-400',
  amber: 'text-amber-600 dark:text-amber-400',
  rose: 'text-rose-600 dark:text-rose-400',
};

const TONE_FILL: Record<'neutral' | 'blue' | 'emerald' | 'amber' | 'rose', string> = {
  neutral: 'bg-slate-400 dark:bg-slate-500',
  blue: 'bg-brand-600 dark:bg-brand-400',
  emerald: 'bg-emerald-600 dark:bg-emerald-400',
  amber: 'bg-amber-500 dark:bg-amber-400',
  rose: 'bg-rose-600 dark:bg-rose-400',
};

/** Rounding Analytics KPI card tones (PrimeERPsystem exact design, token equivalents). */
const ROUNDING_TONE_STYLES: Record<
  'neutral' | 'blue' | 'emerald' | 'amber' | 'rose',
  { borderColor: string; iconBg: string; iconColor: string }
> = {
  neutral: {
    borderColor: 'var(--color-line-strong)',
    iconBg: 'var(--color-surface-inset)',
    iconColor: 'var(--color-fg-subtle)',
  },
  blue: { borderColor: 'var(--color-brand-500)', iconBg: 'var(--color-brand-50)', iconColor: 'var(--color-brand-500)' },
  emerald: {
    borderColor: 'var(--color-success)',
    iconBg: 'color-mix(in srgb, var(--color-success) 10%, transparent)',
    iconColor: 'var(--color-success)',
  },
  amber: { borderColor: 'var(--color-gold-500)', iconBg: 'var(--color-gold-100)', iconColor: 'var(--color-gold-500)' },
  rose: {
    borderColor: 'var(--color-danger)',
    iconBg: 'color-mix(in srgb, var(--color-danger) 8%, transparent)',
    iconColor: 'var(--color-danger)',
  },
};

/** Lightweight SVG sparkline matching PrimeERPsystem's frosted KPI sparklines. */
const KpiSparkline: React.FC<{
  data?: number[];
  tone?: 'neutral' | 'blue' | 'emerald' | 'amber' | 'rose';
}> = ({ data, tone = 'blue' }) => {
  const reactId = useId();
  if (!data || data.length < 2) return null;
  const width = 120;
  const height = 28;
  const padY = 3;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min;

  const coords = data.map((val, idx) => {
    const x = (idx / (data.length - 1)) * width;
    const y = range === 0 ? height / 2 : height - padY - ((val - min) / range) * (height - padY * 2);
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  });

  const linePath = coords.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
  const areaPath = `${linePath} L${width},${height} L0,${height} Z`;
  const gradId = `kpi-spark-${reactId.replace(/[:]/g, '')}`;

  return (
    <div className={`w-full pt-0.5 ${TONE_TEXT[tone]}`} aria-hidden="true">
      <svg viewBox={`0 0 ${width} ${height}`} className="h-[28px] w-full overflow-visible">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <AnimatedSvgArea d={areaPath} fill={`url(#${gradId})`} duration={0.65} delay={0.1} />
        <AnimatedSvgPath
          d={linePath}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          duration={0.85}
        />
      </svg>
    </div>
  );
};

/**
 * KPI tile in the PrimeERPsystem Rounding Analytics card design: horizontal
 * card with 4px tone left bar, tone icon tile (20px icon), 10px uppercase
 * label, 18px/600 value, 10px sub-text. Optional progress/sparkline/footer
 * render as a secondary row under the main row.
 */
export const MetricTile: React.FC<{
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: 'neutral' | 'blue' | 'emerald' | 'amber' | 'rose';
  compact?: boolean;
  trend?: React.ReactNode;
  sparkData?: number[];
  progressPct?: number;
  footer?: React.ReactNode;
  /** Show a skeleton in place of the value (parity with StatCard) instead of a misleading zero. */
  loading?: boolean;
}> = ({ label, value, hint, icon, tone = 'neutral', compact = false, trend, sparkData, progressPct, footer, loading }) => {
  const toneStyle = ROUNDING_TONE_STYLES[tone];
  return (
    <div
      aria-busy={loading || undefined}
      style={{
        background: 'var(--color-surface)',
        padding: compact ? '10px 12px' : '12px 16px',
        borderRadius: 12,
        boxShadow: '0 1px 3px rgb(0 0 0 / 0.04)',
        border: '1.4px solid var(--color-line)',
        borderLeft: `4px solid ${toneStyle.borderColor}`,
      }}
    >
      <div className="flex items-center" style={{ gap: compact ? 12 : 16 }}>
        {icon && (
          <div
            className="[&>svg]:h-5 [&>svg]:w-5"
            style={{ padding: 10, borderRadius: 9, background: toneStyle.iconBg, color: toneStyle.iconColor, flexShrink: 0 }}
            aria-hidden="true"
          >
            {icon}
          </div>
        )}
        <div style={{ minWidth: 0, flex: 1 }}>
          {/* Reserve two label lines so values align across tiles when a label wraps */}
          <p style={{ fontSize: 10, fontWeight: 700, color: 'var(--color-fg-subtle)', textTransform: 'uppercase', letterSpacing: -0.01, lineHeight: 1.3, minHeight: '2.6em', margin: '0 0 4px' }}>
            {label}
          </p>
          <p style={{ fontSize: compact ? 16 : 18, fontWeight: 600, color: 'var(--color-fg)', margin: 0 }}>
            {loading ? (
              <span className="skeleton loading-state-delayed block h-5 w-24" aria-label="Loading metric" />
            ) : (
              value
            )}
          </p>
          {(hint || trend) && (
            <div className="flex items-center justify-between gap-2">
              {hint && (
                <p style={{ fontSize: 10, color: 'var(--color-fg-subtle)', margin: '2px 0 0', minWidth: 0 }}>{hint}</p>
              )}
              {trend && <span className="shrink-0">{trend}</span>}
            </div>
          )}
        </div>
      </div>

      {!loading && typeof progressPct === 'number' && (
        <div className="kpi-progress-track" style={{ marginTop: 8 }} aria-hidden="true">
          <AnimatedHorizontalBar
            className={`kpi-progress-fill ${TONE_FILL[tone]}`}
            percent={progressPct}
          />
        </div>
      )}

      {!loading && sparkData && sparkData.length > 1 && (
        <div style={{ marginTop: 8 }}>
          <KpiSparkline data={sparkData} tone={tone} />
        </div>
      )}

      {footer && (
        <>
          <div className="kpi-divider" style={{ marginTop: 8 }} />
          <div className="space-y-1" style={{ marginTop: 8 }}>
            {footer}
          </div>
        </>
      )}
    </div>
  );
};

export const Panel: React.FC<{
  title?: string;
  description?: string;
  icon?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}> = ({ title, description, icon, actions, className = '', bodyClassName = '', children }) => (
  <section className={`surface overflow-hidden ${className}`}>
    {(title || actions) && (
      <div className="surface-header">
        <div className="flex min-w-0 items-start gap-3">
          {icon && (
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500 dark:bg-white/[0.06] dark:text-slate-400" aria-hidden="true">
              {icon}
            </span>
          )}
          <div className="min-w-0">
            {title && <h2 className="section-title">{title}</h2>}
            {description && (
              <p className="mt-0.5 text-caption leading-relaxed text-slate-600 dark:text-slate-400">
                {description}
              </p>
            )}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    )}
    <div className={bodyClassName || 'p-5'}>{children}</div>
  </section>
);

export const StatCard: React.FC<{
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: 'neutral' | 'blue' | 'emerald' | 'amber' | 'rose';
  loading?: boolean;
  trend?: { direction: 'up' | 'down' | 'neutral'; value: string };
  sparkData?: number[];
  progressPct?: number;
  footer?: React.ReactNode;
  onClick?: () => void;
  /**
   * Exact formatted value (e.g. full currency) included in the clickable
   * glass card's accessible name. Without it, `aria-label` would override the
   * card contents and screen readers would never hear the value — the visible
   * value is often compact (K1.4M) with the exact figure only in a hover title.
   */
  ariaValueLabel?: string;
  /** 'rounding' = PrimeERPsystem Rounding Analytics horizontal card (default); 'glass' = legacy frosted kpi-card (Dashboard). */
  variant?: 'rounding' | 'glass';
  /** Optional sequential entrance index for staggered KPI grid reveals. */
  animationIndex?: number;
}> = ({ label, value, hint, icon, tone = 'neutral', loading, trend, sparkData, progressPct, footer, onClick, ariaValueLabel, variant = 'rounding', animationIndex = 0 }) => {
  const trendClass =
    trend && trend.direction !== 'neutral'
      ? trend.direction === 'up'
        ? 'kpi-trend-pill is-up'
        : 'kpi-trend-pill is-down'
      : 'kpi-trend-pill is-neutral';

  if (variant === 'glass') {
    const clickableProps = onClick
      ? {
          role: 'button' as const,
          tabIndex: 0,
          'aria-label': ariaValueLabel ? `${label}: ${ariaValueLabel} — open details` : `${label} — open details`,
          onClick,
          onKeyDown: (e: React.KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onClick();
            }
          },
        }
      : {};
    return (
      <AnimatedCard index={animationIndex} interactive={Boolean(onClick)} className="h-full">
        <div className={`kpi-card h-full kpi-card--${tone}${onClick ? ' kpi-card--clickable' : ''}`} {...clickableProps}>
        <div className="flex items-center justify-between gap-3">
          <span className="kpi-card-label">{label}</span>
          {icon && (
            <span
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${TONE_ICON_TILE[tone]}`}
              aria-hidden="true"
            >
              {icon}
            </span>
          )}
        </div>

        <ContentReveal
          loading={Boolean(loading)}
          fallback={<div className="skeleton loading-state-delayed h-7 w-28" aria-label="Loading metric" />}
          yOffset={4}
        >
          <div className="kpi-card-value">{value}</div>
        </ContentReveal>

        {!loading && typeof progressPct === 'number' && (
          <div className="kpi-progress-track" aria-hidden="true">
            <AnimatedHorizontalBar
              className={`kpi-progress-fill ${TONE_FILL[tone]}`}
              percent={progressPct}
            />
          </div>
        )}

        {!loading && sparkData && sparkData.length > 1 && <KpiSparkline data={sparkData} tone={tone} />}

        {(hint || trend) && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] leading-snug text-slate-600 dark:text-slate-400">
            {hint && <span className="min-w-0 truncate">{hint}</span>}
            {trend && trend.direction !== 'neutral' && (
              <span className={trendClass}>
                {trend.direction === 'up' ? '▲' : '▼'} {trend.value}
              </span>
            )}
          </div>
        )}

        {footer && (
          <>
            <div className="kpi-divider" />
            <div className="space-y-1">{footer}</div>
          </>
        )}
        </div>
      </AnimatedCard>
    );
  }

  const toneStyle = ROUNDING_TONE_STYLES[tone];
  return (
    <AnimatedCard index={animationIndex} interactive={Boolean(onClick)} className="h-full">
      <div
        className="h-full transition-shadow duration-200 hover:shadow-md"
        style={{
          background: 'var(--color-surface)',
          padding: '12px 16px',
          borderRadius: 12,
          boxShadow: '0 1px 3px rgb(0 0 0 / 0.04)',
          border: '1.4px solid var(--color-line)',
          borderLeft: `4px solid ${toneStyle.borderColor}`,
        }}
      >
      <div className="flex items-center" style={{ gap: 16 }}>
        {icon && (
          <div
            className="[&>svg]:h-5 [&>svg]:w-5"
            style={{ padding: 10, borderRadius: 9, background: toneStyle.iconBg, color: toneStyle.iconColor, flexShrink: 0 }}
            aria-hidden="true"
          >
            {icon}
          </div>
        )}
        <div style={{ minWidth: 0, flex: 1 }}>
          {/* Reserve two label lines so values align across tiles when a label wraps */}
          <p style={{ fontSize: 10, fontWeight: 700, color: 'var(--color-fg-subtle)', textTransform: 'uppercase', letterSpacing: -0.01, lineHeight: 1.3, minHeight: '2.6em', margin: '0 0 4px' }}>
            {label}
          </p>
          <ContentReveal
            loading={Boolean(loading)}
            fallback={<div className="skeleton loading-state-delayed h-7 w-28" aria-label="Loading metric" />}
            yOffset={4}
          >
            <p style={{ fontSize: 18, fontWeight: 600, color: 'var(--color-fg)', margin: 0 }}>{value}</p>
          </ContentReveal>
          {(hint || trend) && (
            <div className="flex items-center justify-between gap-2">
              {hint && (
                <p style={{ fontSize: 10, color: 'var(--color-fg-subtle)', margin: '2px 0 0', minWidth: 0 }}>{hint}</p>
              )}
              {trend && trend.direction !== 'neutral' && (
                <span className={`${trendClass} shrink-0`}>
                  {trend.direction === 'up' ? '▲' : '▼'} {trend.value}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {!loading && typeof progressPct === 'number' && (
        <div className="kpi-progress-track" style={{ marginTop: 8 }} aria-hidden="true">
          <AnimatedHorizontalBar
            className={`kpi-progress-fill ${TONE_FILL[tone]}`}
            percent={progressPct}
          />
        </div>
      )}

      {!loading && sparkData && sparkData.length > 1 && (
        <div style={{ marginTop: 8 }}>
          <KpiSparkline data={sparkData} tone={tone} />
        </div>
      )}

      {footer && (
        <>
          <div className="kpi-divider" style={{ marginTop: 8 }} />
          <div className="space-y-1" style={{ marginTop: 8 }}>
            {footer}
          </div>
        </>
      )}
      </div>
    </AnimatedCard>
  );
};

/* ---------------------------------------------------------------------------
   UI States: Empty, Loading, Error, InlineAlert (Standard 09)
   --------------------------------------------------------------------------- */

export const EmptyState: React.FC<{
  title: string;
  description?: string;
  action?: React.ReactNode;
  icon?: React.ReactNode;
}> = ({ title, description, action, icon }) => (
  <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
    <div
      className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-dashed border-slate-300/80 bg-slate-50 text-slate-400 dark:border-white/15 dark:bg-white/[0.03] dark:text-slate-500"
      aria-hidden="true"
    >
      {icon || <Inbox className="h-5 w-5" strokeWidth={1.75} />}
    </div>
    <div className="text-[14px] font-semibold text-slate-900 dark:text-slate-100">{title}</div>
    {description && (
      <p className="mt-1.5 max-w-md text-body leading-relaxed text-slate-600 dark:text-slate-400">
        {description}
      </p>
    )}
    {action && <div className="mt-4">{action}</div>}
  </div>
);

export const LoadingState: React.FC<{
  label?: string;
  message?: string;
  rows?: number;
  className?: string;
  /** Bypass the 160ms anti-flash reveal delay (e.g., design-system showcase previews). */
  immediate?: boolean;
}> = ({ label, message, rows = 4, className = '', immediate = false }) => {
  const delayClass = immediate || isTestEnvironment() ? '' : 'loading-state-delayed';
  return (
    <div role="status" aria-live="polite" className={`space-y-3 p-4 ${delayClass} ${className}`.trim()}>
      <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
        <Loader2 className="h-4 w-4 animate-spin text-brand-600 dark:text-brand-400" strokeWidth={1.75} aria-hidden="true" />
        <span>{label ?? message ?? 'Loading records…'}</span>
      </div>
      <div className="space-y-2">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="skeleton h-9 w-full" />
        ))}
      </div>
    </div>
  );
};

export const TableLoadingRows: React.FC<{ colSpan: number; rows?: number }> = ({
  colSpan,
  rows = 5,
}) => (
  <>
    {Array.from({ length: rows }).map((_, idx) => (
      <tr key={idx} aria-hidden="true">
        <td colSpan={colSpan} className="px-3 py-2.5">
          <div className="skeleton h-5 w-full" />
        </td>
      </tr>
    ))}
  </>
);

export const ErrorState: React.FC<{
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}> = ({ title = 'Unable to load data', message, onRetry, retryLabel = 'Retry' }) => (
  <div
    role="alert"
    className="flex flex-col items-center justify-center rounded-lg border border-rose-200 bg-rose-50/70 px-4 py-10 text-center dark:border-rose-500/25 dark:bg-rose-500/10"
  >
    <div
      className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300"
      aria-hidden="true"
    >
      <AlertTriangle className="h-5 w-5" strokeWidth={1.75} />
    </div>
    <div className="text-sm font-semibold text-rose-900 dark:text-rose-100">{title}</div>
    <p className="mt-1 max-w-md text-body leading-relaxed text-rose-800 dark:text-rose-200">
      {message}
    </p>
    {onRetry && (
      <div className="mt-4">
        <Button variant="secondary" size="sm" onClick={onRetry} icon={<RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />}>
          {retryLabel}
        </Button>
      </div>
    )}
  </div>
);

export const InlineAlert: React.FC<{
  tone?: 'error' | 'warning' | 'success' | 'info';
  children: React.ReactNode;
  onDismiss?: () => void;
  action?: React.ReactNode;
}> = ({ tone = 'info', children, onDismiss, action }) => {
  const styles =
    tone === 'error'
      ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-200'
      : tone === 'warning'
      ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200'
      : tone === 'success'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-200'
      : 'border-brand-200 bg-brand-50 text-brand-800 dark:border-brand-500/25 dark:bg-brand-500/10 dark:text-brand-200';

  const Icon = tone === 'success' ? CheckCircle2 : tone === 'info' ? Info : AlertTriangle;

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`flex items-start justify-between gap-3 rounded-lg border p-3.5 text-body leading-relaxed ${styles}`}
    >
      <span className="flex items-start gap-2.5">
        <Icon className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <span className="min-w-0">{children}</span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {action}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-md px-2 py-1 text-2xs font-semibold underline underline-offset-2 opacity-80 transition-opacity hover:opacity-100"
          >
            Dismiss
          </button>
        )}
      </span>
    </div>
  );
};

export const DataTableShell: React.FC<{
  children: React.ReactNode;
  className?: string;
}> = ({ children, className = '' }) => (
  <div className={`overflow-x-auto ${className}`}>{children}</div>
);

/* ---------------------------------------------------------------------------
   Modal primitives — shared shell, header, footer, multi-column body, field
   --------------------------------------------------------------------------- */

interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  titleId?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl';
  children: React.ReactNode;
  className?: string;
  /**
   * `pos` is reserved for full-screen terminals that need a neutral shell;
   * `sheet` docks near the bottom edge on mobile viewports;
   * `standard` dialogs inherit the shared `.modal-themed` treatment and go fullscreen on phones (unless size="sm").
   */
  variant?: 'standard' | 'pos' | 'sheet';
  /**
   * Optional guard consulted before the modal closes via Escape, overlay click
   * or the close button. Return `false` (or Promise<false>) to keep the modal
   * open (e.g. to prompt before discarding unsaved input).
   */
  beforeClose?: () => boolean | Promise<boolean>;
  /**
   * Overlay stacking order. Defaults to the shared z-50 layer; nested
   * pickers/dialogs rendered over another modal should pass a higher value
   * (e.g. 60) so they always appear in front instead of behind it.
   */
  overlayZIndex?: number;
  /**
   * Centre the panel both axes at every viewport (instead of the default
   * top-anchored layout) and play a zoom-in-from-centre enter animation
   * instead of the standard modal slide. Intended for small nested pickers
   * shown over another modal.
   */
  centered?: boolean;
  /**
   * Backdrop treatment. `blur` (default) is the shared dark scrim +
   * backdrop blur. `dim` is a flat dark scrim with NO blur, so a nested
   * picker does not blur the modal underneath it. `none` is transparent.
   */
  backdrop?: 'blur' | 'dim' | 'none';
}

export const ModalShell: React.FC<ModalShellProps> = ({
  open,
  onClose,
  titleId,
  size = 'lg',
  children,
  className = '',
  beforeClose,
  variant = 'standard',
  overlayZIndex,
  centered = false,
  backdrop = 'blur',
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const beforeCloseRef = useRef(beforeClose);
  beforeCloseRef.current = beforeClose;
  const requestCloseRef = useRef<() => Promise<void>>(async () => onClose());
  requestCloseRef.current = async () => {
    if (beforeCloseRef.current) {
      const ok = await beforeCloseRef.current();
      if (!ok) return;
    }
    onClose();
  };

  const widthClass: Record<string, string> = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-xl',
    '2xl': 'max-w-2xl',
    '3xl': 'max-w-3xl',
    '4xl': 'max-w-4xl',
    '5xl': 'max-w-5xl',
  };

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement as HTMLElement;
    const t = window.setTimeout(() => {
      const preferred = panelRef.current?.querySelector<HTMLElement>(
        'input:not([disabled]), select:not([disabled]), textarea:not([disabled])',
      );
      const fallback = panelRef.current?.querySelector<HTMLElement>(
        'button, [tabindex]:not([tabindex="-1"])',
      );
      (preferred || fallback || panelRef.current)?.focus();
    }, 50);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        void requestCloseRef.current();
      }
      if (e.key === 'Tab' && panelRef.current) {
        const focusable = panelRef.current.querySelectorAll<HTMLElement>(
          'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = prev;
      restoreFocusRef.current?.focus?.();
    };
    // Intentionally run only when the modal opens/closes. Re-running on every
    // render (e.g. when `onClose` identity changes) would steal focus from the
    // field the user is typing in and refocus the first control.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const isCompactMobile = variant === 'standard' && size === 'sm';
  const backdropAlignClass = centered
    ? 'items-center p-4'
    : variant === 'sheet'
      ? 'items-end p-0 min-[600px]:items-start min-[600px]:p-6 min-[900px]:p-8'
      : isCompactMobile
      ? 'items-center p-3 min-[600px]:items-start min-[600px]:p-6 min-[900px]:p-8'
      : 'items-stretch p-0 min-[600px]:items-start min-[600px]:p-6 min-[900px]:p-8';

  const backdropClass =
    backdrop === 'dim'
      ? 'bg-slate-950/40'
      : backdrop === 'none'
        ? ''
        : 'bg-slate-950/60 backdrop-blur-sm';

  const mobilePanelModeClass =
    variant === 'sheet'
      ? 'modal-sheet-mobile max-h-[92dvh] rounded-t-2xl min-[600px]:rounded-2xl'
      : isCompactMobile
      ? 'modal-compact-mobile max-h-[calc(100dvh-24px)] rounded-2xl min-[600px]:max-h-[92dvh]'
      : variant === 'pos'
      ? 'h-[100dvh] max-h-[100dvh] rounded-none min-[600px]:h-auto min-[600px]:max-h-[92dvh] min-[600px]:rounded-2xl'
      : 'modal-fullscreen-mobile h-[100dvh] max-h-[100dvh] rounded-none border-0 min-[600px]:h-auto min-[600px]:max-h-[92dvh] min-[600px]:rounded-2xl min-[600px]:border';

  // Portal to body: transformed/will-change ancestors (e.g. PageTransition)
  // would otherwise become the containing block for the fixed backdrop,
  // clipping it to the page box instead of the viewport.
  return createPortal(
    <div
      data-modal-variant={variant}
      style={overlayZIndex !== undefined ? { zIndex: overlayZIndex } : undefined}
      className={`fixed inset-0 z-50 flex justify-center overflow-y-auto ${backdropClass} ${backdropAlignClass}`}
      onMouseDown={e => {
        if (e.target === e.currentTarget) void requestCloseRef.current();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`${centered ? 'animate-modal-zoom' : 'animate-modal-enter'} relative flex w-full ${widthClass[size]} flex-col overflow-hidden border border-slate-200/80 bg-white shadow-2xl outline-none dark:border-white/[0.08] dark:bg-slate-900 ${variant !== 'pos' ? 'modal-themed' : ''} ${mobilePanelModeClass} ${className}`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
};

interface ModalHeaderProps {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  tone?: 'brand' | 'emerald' | 'amber' | 'rose' | 'slate';
  onClose: () => void;
  /** Id applied to the title, matching the dialog's aria-labelledby. */
  titleId?: string;
}

export const ModalHeader: React.FC<ModalHeaderProps> = ({
  title,
  subtitle,
  icon,
  tone = 'brand',
  onClose,
  titleId,
}) => {
  const toneClass: Record<string, string> = {
    brand: 'bg-brand-50 text-brand-600 ring-brand-100 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20',
    emerald: 'bg-emerald-50 text-emerald-600 ring-emerald-100 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/20',
    amber: 'bg-amber-50 text-amber-600 ring-amber-100 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/20',
    rose: 'bg-rose-50 text-rose-600 ring-rose-100 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-500/20',
    slate: 'bg-slate-100 text-slate-600 ring-slate-200 dark:bg-white/[0.06] dark:text-slate-300 dark:ring-white/10',
  };
  return (
    <div className="modal-head flex shrink-0 items-start justify-between gap-3 border-b border-slate-200/80 bg-white px-4 py-3.5 min-[600px]:px-5 min-[600px]:py-4 dark:border-white/[0.06] dark:bg-slate-900">
      <div className="flex min-w-0 items-start gap-2.5 min-[600px]:gap-3">
        {icon && (
          <span
            className={`head-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset ${toneClass[tone]}`}
            aria-hidden="true"
          >
            {icon}
          </span>
        )}
        <div className="min-w-0">
          <h2 id={titleId} className="truncate text-base min-[600px]:text-lg font-semibold leading-tight tracking-tight text-slate-900 dark:text-white">
            {title}
          </h2>
          {subtitle && (
            <p className="mt-0.5 text-caption leading-relaxed text-slate-600 dark:text-slate-400">
              {subtitle}
            </p>
          )}
        </div>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close dialog"
        className="inline-flex h-10 w-10 min-[600px]:h-8 min-[600px]:w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
      >
        <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
};

interface ModalFooterProps {
  onCancel?: () => void;
  submitLabel?: string;
  submitIcon?: React.ReactNode;
  onSubmit?: () => void;
  form?: string;
  disabled?: boolean;
  busy?: boolean;
  left?: React.ReactNode;
  right?: React.ReactNode;
  tone?: 'brand' | 'emerald' | 'rose' | 'slate';
}

export const ModalFooter: React.FC<ModalFooterProps> = ({
  onCancel,
  submitLabel = 'Save',
  submitIcon,
  onSubmit,
  form,
  disabled,
  busy,
  left,
  right,
  tone = 'brand',
}) => {
  const submitClass: Record<string, string> = {
    brand: 'btn btn-primary modal-btn-primary',
    emerald: 'btn btn-emerald modal-btn-primary',
    rose: 'btn modal-btn-danger',
    slate: 'btn modal-btn-primary',
  };
  const showDefaultActions = Boolean(onCancel);
  return (
    <div className="modal-foot flex shrink-0 flex-col-reverse items-stretch gap-2.5 border-t border-slate-200/70 bg-slate-50/60 px-4 py-3 min-[600px]:flex-row min-[600px]:flex-wrap min-[600px]:items-center min-[600px]:justify-between min-[600px]:gap-3 min-[600px]:px-5 min-[600px]:py-3.5 dark:border-white/[0.06] dark:bg-white/[0.02]">
      {left ? <div className="min-w-0 text-center min-[600px]:text-left">{left}</div> : <div className="hidden min-[600px]:block" />}
      <div className="flex w-full flex-wrap items-center justify-end gap-2 min-[600px]:w-auto">
        {right}
        {showDefaultActions && (
          <button
            type="button"
            onClick={onCancel}
            className="btn btn-secondary modal-btn-secondary flex-1 min-[600px]:flex-initial"
          >
            Cancel
          </button>
        )}
        {showDefaultActions && (
          <button
            type="submit"
            form={form}
            onClick={onSubmit}
            disabled={disabled || busy}
            aria-busy={busy || undefined}
            className={`${submitClass[tone]} flex-1 min-[600px]:flex-initial`}
          >
            {busy ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} aria-hidden="true" />
                Saving…
              </>
            ) : (
              <>
                {submitIcon}
                {submitLabel}
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );
};

interface ModalBodyProps {
  children: React.ReactNode;
  className?: string;
  columns?: 1 | 2 | 3;
}

export const ModalBody: React.FC<ModalBodyProps> = ({ children, className = '', columns = 1 }) => {
  const colClass =
    columns === 2
      ? 'min-[900px]:grid-cols-[1fr_320px]'
      : columns === 3
      ? 'min-[900px]:grid-cols-[1fr_320px_280px]'
      : '';
  return (
    <div className={`flex-1 overflow-y-auto overscroll-contain ${className}`}>
      <div className={`grid gap-4 p-3.5 min-[600px]:gap-5 min-[600px]:p-5 ${colClass}`}>{children}</div>
    </div>
  );
};

/**
 * Uppercase micro-heading with a trailing hairline, matching the Create
 * Invoice dialog's section rhythm. Use inside any standard modal body.
 */
export const ModalSectionTitle: React.FC<{
  children: React.ReactNode;
  className?: string;
}> = ({ children, className = '' }) => (
  <div className={`modal-section-title ${className}`}>
    <span>{children}</span>
  </div>
);

/**
 * Footer status line: amber dot plus a short, factual sentence about what the
 * dialog is about to do or what is selected.
 */
export const ModalStatus: React.FC<{
  children: React.ReactNode;
  className?: string;
}> = ({ children, className = '' }) => (
  <span className={`modal-status ${className}`}>{children}</span>
);

interface FormSectionProps {
  title?: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  aside?: boolean;
}

export const FormSection: React.FC<FormSectionProps> = ({
  title,
  icon,
  children,
  className = '',
  aside = false,
}) => (
  <section className={aside ? `surface p-4 ${className}` : `space-y-3 ${className}`}>
    {title && (
      <h3
        className={`flex items-center gap-1.5 text-2xs font-bold uppercase tracking-[0.08em] text-slate-600 dark:text-slate-300 ${
          aside ? 'mb-2.5' : ''
        }`}
      >
        {icon}
        {title}
      </h3>
    )}
    {children}
  </section>
);

interface FormFieldProps {
  label: string;
  required?: boolean;
  hint?: string;
  error?: string;
  children: React.ReactNode;
  className?: string;
}

export const FormField: React.FC<FormFieldProps> = ({
  label,
  required,
  hint,
  error,
  children,
  className = '',
}) => {
  const generatedId = React.useId();
  const hintId = `${generatedId}-hint`;
  const describedBy = error || hint ? hintId : undefined;

  type ControlProps = {
    id?: string;
    'aria-describedby'?: string;
    'aria-invalid'?: boolean;
  };
  const child = React.isValidElement(children)
    ? (children as React.ReactElement<ControlProps>)
    : null;
  const controlId = child?.props.id ?? generatedId;
  const control = child
    ? React.cloneElement(child, {
        id: controlId,
        'aria-describedby': describedBy,
        ...(error ? { 'aria-invalid': true } : {}),
      })
    : children;

  return (
    <div className={className}>
      <label htmlFor={controlId} className="app-label">
        {label}
        {required && <span className="ml-0.5 text-rose-600">*</span>}
      </label>
      {control}
      {error ? (
        <p id={hintId} className="mt-1 text-2xs font-medium text-rose-600 dark:text-rose-400">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="mt-1 text-2xs text-slate-600 dark:text-slate-400">
          {hint}
        </p>
      ) : null}
    </div>
  );
};

interface SummaryRowProps {
  label: string;
  value: React.ReactNode;
  emphasis?: boolean;
  tone?: 'neutral' | 'emerald' | 'rose' | 'brand' | 'amber';
}

export const SummaryRow: React.FC<SummaryRowProps> = ({
  label,
  value,
  emphasis,
  tone = 'neutral',
}) => {
  const valueClass: Record<string, string> = {
    neutral: emphasis ? 'text-slate-900 dark:text-white' : 'text-slate-700 dark:text-slate-300',
    emerald: 'text-emerald-700 dark:text-emerald-400',
    rose: 'text-rose-700 dark:text-rose-400',
    brand: 'text-brand-700 dark:text-brand-400',
    amber: 'text-amber-700 dark:text-amber-400',
  };
  return (
    <div className={`flex items-center justify-between gap-2 py-1 ${emphasis ? 'border-t border-slate-200/70 pt-2 dark:border-white/[0.06]' : ''}`}>
      <span className="text-caption text-slate-600 dark:text-slate-400">{label}</span>
      <span className={`font-mono text-body font-semibold tabular-nums ${valueClass[tone]}`}>{value}</span>
    </div>
  );
};

/**
 * Card — canonical surface card. Alias of {@link Panel} so views can adopt a
 * single name for the standard bordered surface (Standard 01/05).
 */
export const Card = Panel;

/**
 * KpiCard — canonical KPI tile (label, value, hint, icon, tone, trend,
 * loading). Alias of {@link StatCard} (Standard 01/05/09).
 */
export const KpiCard = StatCard;

export interface DataTableProps {
  /** <thead>/<tbody> rows. */
  children: React.ReactNode;
  /** Show skeleton rows while loading. */
  loading?: boolean;
  /** When set, render the shared EmptyState instead of the table. */
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: React.ReactNode;
  /** Optional mobile card presentation rendered automatically below 768px. */
  mobileCards?: React.ReactNode;
  className?: string;
}

/**
 * DataTable — standardized table shell (Standard 04/05/07/09): horizontal
 * scroll on narrow tablet viewports, structured card presentation below 768px
 * when `mobileCards` is provided, consistent `.data-table` styling, and shared
 * loading/empty states.
 */
export const DataTable: React.FC<DataTableProps> = ({
  children,
  loading,
  emptyTitle,
  emptyDescription,
  emptyAction,
  mobileCards,
  className,
}) => {
  const { width } = useResponsiveHeader();
  return (
    <ContentReveal loading={Boolean(loading)} fallback={<LoadingState rows={6} />} yOffset={6}>
      {emptyTitle ? (
        <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />
      ) : mobileCards && width < 768 ? (
        <div className="record-card-list">{mobileCards}</div>
      ) : (
        <div className={`overflow-x-auto ${className || ''}`}>
          <table className="data-table w-full">{children}</table>
        </div>
      )}
    </ContentReveal>
  );
};

export interface MobileRecordField {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
  fullWidth?: boolean;
}

export interface MobileRecordCardProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  badge?: React.ReactNode;
  amount?: React.ReactNode;
  amountLabel?: string;
  fields?: ReadonlyArray<MobileRecordField>;
  details?: React.ReactNode;
  detailsLabel?: string;
  selected?: boolean;
  onToggleSelect?: () => void;
  selectLabel?: string;
  onClick?: () => void;
  actions?: React.ReactNode;
  footerMeta?: React.ReactNode;
  recordId?: string | number;
  className?: string;
}

/**
 * Structured mobile record card rendered below 768px in place of dense desktop tables.
 * Preserves selection checkboxes, primary financial amounts, badges, key metadata,
 * optional expandable details, and action menus without horizontal overflow.
 */
export const MobileRecordCard: React.FC<MobileRecordCardProps> = ({
  title,
  subtitle,
  badge,
  amount,
  amountLabel,
  fields,
  details,
  detailsLabel = 'Details',
  selected = false,
  onToggleSelect,
  selectLabel = 'Select record',
  onClick,
  actions,
  footerMeta,
  recordId,
  className = '',
}) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <article
      data-selected={selected ? 'true' : undefined}
      data-record-id={recordId}
      className={`record-card ${onClick ? 'cursor-pointer' : ''} ${className}`}
      onClick={onClick}
    >
      <div className="record-card-top">
        <div className="record-card-identity">
          {onToggleSelect && (
            <input
              type="checkbox"
              checked={selected}
              onChange={onToggleSelect}
              onClick={e => e.stopPropagation()}
              aria-label={selectLabel}
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
            />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="record-card-title">{title}</div>
              {badge}
            </div>
            {subtitle && <div className="record-card-subtitle">{subtitle}</div>}
          </div>
        </div>
        {(amount !== undefined || amountLabel) && (
          <div className="record-card-amount-wrap">
            {amount !== undefined && <div className="record-card-amount">{amount}</div>}
            {amountLabel && <div className="record-card-amount-label">{amountLabel}</div>}
          </div>
        )}
      </div>

      {fields && fields.length > 0 && (
        <div className="record-card-meta-grid">
          {fields.map((field, index) => (
            <div
              key={`${field.label}-${index}`}
              className={`record-card-meta-item ${field.fullWidth ? 'col-span-2' : ''}`}
            >
              <div className="record-card-meta-label">{field.label}</div>
              <div className={`record-card-meta-value ${field.mono ? 'font-mono tabular-nums' : ''}`}>
                {field.value}
              </div>
            </div>
          ))}
        </div>
      )}

      {details && (
        <div onClick={e => e.stopPropagation()}>
          <button
            type="button"
            onClick={() => setExpanded(v => !v)}
            aria-expanded={expanded}
            className="inline-flex min-h-[32px] items-center gap-1 text-2xs font-semibold text-brand-700 hover:underline dark:text-brand-300"
          >
            <ChevronRight
              className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-90' : ''}`}
              aria-hidden="true"
            />
            <span>{expanded ? `Hide ${detailsLabel.toLowerCase()}` : detailsLabel}</span>
          </button>
          {expanded && (
            <div className="mt-2 rounded-lg border border-slate-200/80 bg-slate-50/70 p-2.5 text-caption text-slate-700 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-300">
              {details}
            </div>
          )}
        </div>
      )}

      {(footerMeta || actions) && (
        <div className="record-card-footer" onClick={e => e.stopPropagation()}>
          <div className="min-w-0 text-2xs text-slate-500 dark:text-slate-400">{footerMeta}</div>
          {actions && <div className="flex flex-wrap items-center justify-end gap-1.5">{actions}</div>}
        </div>
      )}
    </article>
  );
};

export interface ResponsiveDataViewProps<T> {
  items: ReadonlyArray<T>;
  getKey: (item: T) => string | number;
  loading?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: React.ReactNode;
  renderTableHeader: () => React.ReactNode;
  renderTableRow: (item: T) => React.ReactNode;
  renderMobileCard: (item: T) => React.ReactNode;
  tableClassName?: string;
  mobileClassName?: string;
  /** Override mobile card breakpoint (< 768px by default). */
  isMobile?: boolean;
}

/**
 * Dual-mode data presenter: renders structured mobile record cards on narrow
 * viewports (< 768px) and preserves full multi-column data tables on tablets (>= 768px)
 * and desktops.
 */
export function ResponsiveDataView<T>({
  items,
  getKey,
  loading,
  emptyTitle = 'No records found',
  emptyDescription,
  emptyAction,
  renderTableHeader,
  renderTableRow,
  renderMobileCard,
  tableClassName = '',
  mobileClassName = '',
  isMobile,
}: ResponsiveDataViewProps<T>) {
  const { width } = useResponsiveHeader();
  const showMobileCards = isMobile ?? width < 768;

  return (
    <ContentReveal loading={Boolean(loading)} fallback={<LoadingState rows={6} />} yOffset={6}>
      {items.length === 0 ? (
        <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />
      ) : showMobileCards ? (
        <div className={`record-card-list ${mobileClassName}`}>
          {items.map(item => (
            <React.Fragment key={getKey(item)}>{renderMobileCard(item)}</React.Fragment>
          ))}
        </div>
      ) : (
        <div className={`overflow-x-auto ${tableClassName}`}>
          <table className="data-table w-full">
            <thead>{renderTableHeader()}</thead>
            <tbody>
              {items.map(item => (
                <React.Fragment key={getKey(item)}>{renderTableRow(item)}</React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ContentReveal>
  );
}

/* ---------------------------------------------------------------------------
   Compact 3-Line Transaction Card (Tablet & Small Devices < 1200px)
   --------------------------------------------------------------------------- */

const COMPACT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function formatCompactTxnDate(raw?: string | null): string {
  if (!raw) return '—';
  const match = String(raw).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const monthIdx = Number(match[2]) - 1;
    const day = Number(match[3]);
    if (monthIdx >= 0 && monthIdx < 12 && day >= 1 && day <= 31) {
      return `${day} ${COMPACT_MONTHS[monthIdx]}`;
    }
  }
  return String(raw);
}

export type CompactStatusTone = 'open' | 'paid' | 'partial' | 'danger' | 'info' | 'neutral';

const COMPACT_STATUS_PILL_CLASSES: Record<CompactStatusTone, string> = {
  open: 'bg-[#fdf3e1] text-[#8b5d0e] dark:bg-amber-500/15 dark:text-amber-300',
  paid: 'bg-[#e3f3ea] text-[#18603c] dark:bg-emerald-500/15 dark:text-emerald-300',
  partial: 'bg-purple-100 text-purple-800 dark:bg-purple-500/15 dark:text-purple-300',
  danger: 'bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-300',
  info: 'bg-teal-100 text-teal-800 dark:bg-teal-500/15 dark:text-teal-300',
  neutral: 'bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300',
};

export const CompactStatusPill: React.FC<{
  tone?: CompactStatusTone;
  children: React.ReactNode;
  className?: string;
}> = ({ tone = 'neutral', children, className = '' }) => (
  <span
    className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11.5px] font-medium leading-4 ${COMPACT_STATUS_PILL_CLASSES[tone]} ${className}`}
  >
    {children}
  </span>
);

export type CompactAmountTone = 'open' | 'paid' | 'positive' | 'danger' | 'neutral';

const COMPACT_AMOUNT_CLASSES: Record<CompactAmountTone, string> = {
  open: 'text-[#7a5910] dark:text-amber-300',
  paid: 'text-slate-600 dark:text-slate-400',
  positive: 'text-[#186b43] dark:text-emerald-400',
  danger: 'text-rose-700 dark:text-rose-400',
  neutral: 'text-slate-900 dark:text-white',
};

export interface CompactTransactionCardProps {
  recordId?: string | number;
  highlighted?: boolean;
  selected?: boolean;
  muted?: boolean;
  primaryId: React.ReactNode;
  badge?: React.ReactNode;
  currencyTag?: string | null;
  amount: React.ReactNode;
  amountTone?: CompactAmountTone;
  subtitle: React.ReactNode;
  meta: React.ReactNode;
  actions?: React.ReactNode;
  /** Renders a selection checkbox before the primary id (bulk-select parity with the table row). */
  onToggleSelect?: () => void;
  selectLabel?: string;
  onClick?: () => void;
  onContextMenu?: (e: React.MouseEvent<HTMLElement>) => void;
  className?: string;
}

export const CompactTransactionCard: React.FC<CompactTransactionCardProps> = ({
  recordId,
  highlighted = false,
  selected = false,
  muted = false,
  primaryId,
  badge,
  currencyTag,
  amount,
  amountTone = 'neutral',
  subtitle,
  meta,
  actions,
  onToggleSelect,
  selectLabel = 'Select record',
  onClick,
  onContextMenu,
  className = '',
}) => (
  <article
    data-record-id={recordId}
    data-highlighted={highlighted ? 'true' : undefined}
    data-selected={selected ? 'true' : undefined}
    onClick={onClick}
    onContextMenu={onContextMenu}
    className={`compact-txn-card ${onClick ? 'cursor-pointer' : ''} ${muted ? 'opacity-65' : ''} ${
      highlighted ? 'ring-2 ring-brand-500/80 dark:ring-brand-400/80' : ''
    } ${className}`}
  >
    {/* Row 1: Primary Doc # + Status Pill (left) | Amount (right) */}
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2">
        {onToggleSelect && (
          <span className="inline-flex shrink-0 items-center" onClick={(e) => e.stopPropagation()}>
            <input
              type="checkbox"
              checked={selected}
              onChange={onToggleSelect}
              aria-label={selectLabel}
              className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
            />
          </span>
        )}
        <span className="truncate font-mono text-[15px] font-medium tracking-[-0.01em] text-slate-900 dark:text-white">
          {primaryId}
        </span>
        {badge}
        {currencyTag && (
          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-2xs font-medium text-slate-600 dark:bg-white/10 dark:text-slate-300">
            {currencyTag}
          </span>
        )}
      </div>
      <div className={`shrink-0 font-mono text-[15px] font-semibold tabular-nums ${COMPACT_AMOUNT_CLASSES[amountTone]}`}>
        {amount}
      </div>
    </div>

    {/* Row 2: Party / Description single clean line */}
    <div className="mt-1 truncate text-[13px] leading-5 text-slate-600 dark:text-slate-300">
      {subtitle}
    </div>

    {/* Row 3: Date · Cost · Profit / secondary metrics (left) | ··· Actions (right) */}
    <div className="mt-1.5 flex items-center justify-between gap-2">
      <div className="min-w-0 flex flex-wrap items-center gap-x-1.5 text-[12.5px] leading-5 text-[#5a6468] dark:text-slate-400 tabular-nums">
        {meta}
      </div>
      {actions && (
        <div className="shrink-0 -mr-1.5 flex items-center" onClick={(e) => e.stopPropagation()}>
          {actions}
        </div>
      )}
    </div>
  </article>
);

/**
 * Row-3 meta for CompactTransactionCard: joins present items with `·`
 * separators (null/undefined/false items are dropped), matching the
 * hand-written fragments used by the invoice lists.
 */
export const CompactTxnMeta: React.FC<{ items: ReadonlyArray<React.ReactNode> }> = ({ items }) => (
  <>
    {items
      .filter((item) => item !== null && item !== undefined && item !== false && item !== '')
      .map((item, idx) => (
        <React.Fragment key={idx}>
          {idx > 0 && <span aria-hidden="true">·</span>}
          <span>{item}</span>
        </React.Fragment>
      ))}
  </>
);

export interface CompactEntityCardProps {
  recordId?: string | number;
  muted?: boolean;
  /** Entity name (company) — rendered as the semibold first line. */
  title: React.ReactNode;
  /** Optional node pinned next to the title (e.g. preferred-supplier star). */
  titleAccessory?: React.ReactNode;
  badge?: React.ReactNode;
  currencyTag?: string | null;
  amount: React.ReactNode;
  amountTone?: CompactAmountTone;
  /** Secondary line, typically `CODE · Contact name`. */
  subtitle: React.ReactNode;
  meta: React.ReactNode;
  actions?: React.ReactNode;
  onClick?: () => void;
  className?: string;
}

/**
 * Compact entity card for the customer/vendor directory lists on tablet
 * and small screens (<1200px): name-led 3-line layout — name (+ status
 * pill when the entity is not active) with the balance at right, then
 * `code · contact`, then `count · terms` meta with contact actions.
 * Fits roughly twice as many entities per viewport as the field-grid card.
 */
export const CompactEntityCard: React.FC<CompactEntityCardProps> = ({
  recordId,
  muted = false,
  title,
  titleAccessory,
  badge,
  currencyTag,
  amount,
  amountTone = 'neutral',
  subtitle,
  meta,
  actions,
  onClick,
  className = '',
}) => (
  <article
    data-record-id={recordId}
    onClick={onClick}
    className={`compact-txn-card compact-entity-card ${onClick ? 'cursor-pointer' : ''} ${
      muted ? 'opacity-65' : ''
    } ${className}`}
  >
    {/* Row 1: Entity name (+ non-active pill) | Balance */}
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate text-[15px] font-semibold leading-5 tracking-[-0.01em] text-slate-900 dark:text-white">
          {title}
        </span>
        {titleAccessory}
        {badge}
        {currencyTag && (
          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-2xs font-medium text-slate-600 dark:bg-white/10 dark:text-slate-300">
            {currencyTag}
          </span>
        )}
      </div>
      <div
        className={`shrink-0 font-mono text-[15px] font-semibold tabular-nums ${COMPACT_AMOUNT_CLASSES[amountTone]}`}
      >
        {amount}
      </div>
    </div>

    {/* Row 2: Code · contact name */}
    <div className="mt-0.5 truncate text-[13px] leading-5 text-slate-500 dark:text-slate-400">{subtitle}</div>

    {/* Row 3: Count · terms meta (left) | Contact actions (right) */}
    <div className="mt-2 flex items-center justify-between gap-2">
      <div className="min-w-0 flex flex-wrap items-center gap-x-1.5 text-[12.5px] leading-5 text-[#5a6468] dark:text-slate-400 tabular-nums">
        {meta}
      </div>
      {actions && (
        <div className="shrink-0 flex items-center" onClick={e => e.stopPropagation()}>
          {actions}
        </div>
      )}
    </div>
  </article>
);

const COMPACT_ENTITY_CONTACT_BTN_CLASS =
  'inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:border-brand-300 hover:text-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60 dark:border-white/10 dark:text-slate-300 dark:hover:border-brand-400/50 dark:hover:text-brand-200';

/**
 * Call / email icon buttons for {@link CompactEntityCard} row 3. Renders
 * nothing when the entity has neither a phone number nor an email on file.
 * Clicks stop propagation so activating a contact action never opens the
 * entity profile behind the card.
 */
export const CompactEntityContactActions: React.FC<{
  phone?: string | null;
  email?: string | null;
  /** Entity display name used in the accessible labels. */
  name?: string;
}> = ({ phone, email, name }) => {
  const tel = (phone || '').replace(/[^+\d]/g, '');
  const mailto = (email || '').trim();
  if (!tel && !mailto) return null;
  const label = name?.trim() || 'this contact';
  return (
    <span className="inline-flex items-center gap-2">
      {tel && (
        <a
          href={`tel:${tel}`}
          aria-label={`Call ${label}`}
          title={phone || undefined}
          className={COMPACT_ENTITY_CONTACT_BTN_CLASS}
          onClick={e => e.stopPropagation()}
        >
          <Phone className="h-4 w-4" aria-hidden="true" />
        </a>
      )}
      {mailto && (
        <a
          href={`mailto:${mailto}`}
          aria-label={`Email ${label}`}
          title={mailto}
          className={COMPACT_ENTITY_CONTACT_BTN_CLASS}
          onClick={e => e.stopPropagation()}
        >
          <Mail className="h-4 w-4" aria-hidden="true" />
        </a>
      )}
    </span>
  );
};

/**
 * Select-all strip shown above a compact card list when the desktop table
 * header checkbox is not rendered (bulk-select parity on tablet/small screens).
 */
export const CompactSelectAllBar: React.FC<{
  checked: boolean;
  onToggle: () => void;
  label: string;
  className?: string;
}> = ({ checked, onToggle, label, className = '' }) => (
  <label
    className={`surface mb-3 flex cursor-pointer items-center gap-2 px-4 py-2.5 text-xs font-medium text-slate-600 dark:text-slate-300 ${className}`}
  >
    <input
      type="checkbox"
      checked={checked}
      onChange={onToggle}
      aria-label={label}
      className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
    />
    <span>{label}</span>
  </label>
);

