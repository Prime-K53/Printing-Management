import React, { createContext, useContext, useEffect, useId } from 'react';
import { Info, Lock, RotateCcw, Save } from 'lucide-react';
import {
  MasterSettingsBundle,
  MasterSettingsSectionKey,
  SettingsDestinationId,
} from '../../../shared/settingsSchema';
import { getOwnershipMeta } from '../../../shared/settingsOwnership';
import { MasterSettingsPayload } from '../../../services/settingsApi';
import { Button, StatusBadge } from '../../common/ui';

export interface SettingsPanelProps {
  destinationId: SettingsDestinationId;
  payload: MasterSettingsPayload;
  canEdit: boolean;
  savingSection: string | null;
  onSaveSection: <K extends MasterSettingsSectionKey>(
    section: K,
    patch: Partial<MasterSettingsBundle[K]>
  ) => Promise<void>;
  onRefresh: () => Promise<void>;
}

const SettingsDirtyContext = createContext<(key: string, dirty: boolean) => void>(() => {});

export const SettingsDirtyProvider = SettingsDirtyContext.Provider;

export function useReportSettingsDirty(dirty: boolean): void {
  const report = useContext(SettingsDirtyContext);
  const id = useId();
  useEffect(() => {
    report(id, dirty);
    return () => report(id, false);
  }, [id, dirty, report]);
}

export const OwnershipMetadataBanner: React.FC<{
  destinationId: SettingsDestinationId;
}> = ({ destinationId }) => {
  const meta = getOwnershipMeta(destinationId);
  const statusTone =
    meta.wiringStatus === 'wired'
      ? 'success'
      : meta.wiringStatus === 'centrally_managed'
        ? 'info'
        : 'warning';
  const statusLabel =
    meta.wiringStatus === 'wired'
      ? 'Wired'
      : meta.wiringStatus === 'centrally_managed'
        ? 'Centrally managed'
        : 'Not wired';

  return (
    <details className="group rounded-lg border border-slate-200/90 bg-slate-50/70 px-4 py-2.5 text-2xs text-slate-600 dark:border-white/10 dark:bg-white/[0.02] dark:text-slate-300">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <StatusBadge tone={statusTone} showIcon>
            {statusLabel}
          </StatusBadge>
          <span className="font-semibold text-slate-700 dark:text-slate-200">{meta.scope}</span>
          <span className="text-slate-400">·</span>
          <span className="font-medium text-slate-700 dark:text-slate-200">{meta.sensitivity}</span>
          <span className="text-slate-400">·</span>
          <span className="truncate font-mono text-slate-500 dark:text-slate-400">
            {meta.authoritativeOwner}
          </span>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-brand-700 group-open:text-brand-600 dark:text-brand-300">
          <Info className="h-3 w-3" />
          Ownership &amp; Consumers
        </span>
      </summary>
      <div className="mt-2.5 grid gap-2 border-t border-slate-200/80 pt-2.5 sm:grid-cols-2 dark:border-white/10">
        <div>
          <span className="font-semibold text-slate-700 dark:text-slate-200">Canonical Read: </span>
          <span className="font-mono text-slate-500 dark:text-slate-400">{meta.canonicalReader}</span>
        </div>
        <div>
          <span className="font-semibold text-slate-700 dark:text-slate-200">Canonical Write: </span>
          <span className="font-mono text-slate-500 dark:text-slate-400">{meta.canonicalWriter}</span>
        </div>
        <div className="sm:col-span-2">
          <span className="font-semibold text-slate-700 dark:text-slate-200">Active Consumers: </span>
          <span className="text-slate-600 dark:text-slate-300">
            {meta.consumers.length > 0 ? meta.consumers.join(' · ') : 'None'}
          </span>
        </div>
        {meta.gapNote && (
          <div className="sm:col-span-2 rounded border border-amber-300/60 bg-amber-50/70 px-2.5 py-1.5 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            <span className="font-semibold">Wiring Scope Note: </span>
            {meta.gapNote}
          </div>
        )}
      </div>
    </details>
  );
};

export const SectionCard: React.FC<{
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, subtitle, actions, children }) => (
  <section className="rounded-lg border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-3.5 dark:border-white/10">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
        {subtitle && (
          <p className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
    <div className="p-5 space-y-4">{children}</div>
  </section>
);

export const FieldRow: React.FC<{
  label: string;
  hint?: string;
  required?: boolean;
  children: React.ReactNode;
  className?: string;
}> = ({ label, hint, required, children, className = '' }) => (
  <div className={`space-y-1.5 ${className}`}>
    <label className="block text-2xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
      {label}
      {required && <span className="ml-0.5 text-rose-500">*</span>}
    </label>
    {children}
    {hint && <p className="text-2xs text-slate-500 dark:text-slate-400">{hint}</p>}
  </div>
);

export const ToggleRow: React.FC<{
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  lockedNotice?: string;
  onChange: (next: boolean) => void;
}> = ({ label, description, checked, disabled = false, lockedNotice, onChange }) => (
  <div className="flex items-start justify-between gap-4 rounded-md border border-slate-200/90 bg-slate-50/70 px-3.5 py-2.5 dark:border-white/10 dark:bg-white/[0.02]">
    <div className="min-w-0 space-y-0.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">{label}</span>
        {lockedNotice && (
          <span className="inline-flex items-center gap-1 rounded border border-amber-300/70 bg-amber-50 px-1.5 py-0.5 font-mono text-2xs font-semibold text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            <Lock className="h-2.5 w-2.5 shrink-0" />
            {lockedNotice}
          </span>
        )}
      </div>
      {description && (
        <p className="text-2xs text-slate-500 dark:text-slate-400">{description}</p>
      )}
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors focus:outline-none focus:ring-2 focus:ring-brand-500/40 disabled:cursor-not-allowed disabled:opacity-60 ${
        checked
          ? 'border-brand-600 bg-brand-600 dark:border-brand-500 dark:bg-brand-500'
          : 'border-slate-300 bg-slate-200 dark:border-white/20 dark:bg-slate-700'
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
          checked ? 'translate-x-4' : 'translate-x-0.5'
        }`}
      />
    </button>
  </div>
);

export const SectionSaveBar: React.FC<{
  canEdit: boolean;
  dirty: boolean;
  saving: boolean;
  onReset: () => void;
  onSave: () => void;
  saveLabel?: string;
}> = ({ canEdit, dirty, saving, onReset, onSave, saveLabel = 'Save Section Changes' }) => {
  useReportSettingsDirty(canEdit && dirty);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/80 px-4 py-3 dark:border-white/10 dark:bg-white/[0.03]">
      <div className="text-2xs text-slate-500 dark:text-slate-400">
        {!canEdit ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-300">
            <Lock className="h-3.5 w-3.5 shrink-0" />
            Read-only access — administrator settings write permission is required to save changes.
          </span>
        ) : dirty ? (
          <span className="font-semibold text-amber-700 dark:text-amber-300">
            Unsaved changes ready to persist to the server ledger.
          </span>
        ) : (
          <span>All settings in this destination match the authoritative server configuration.</span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {dirty && canEdit && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onReset}
            disabled={saving}
            icon={<RotateCcw className="h-3.5 w-3.5" />}
          >
            Revert
          </Button>
        )}
        <Button
          variant="primary"
          size="sm"
          disabled={!canEdit || !dirty}
          loading={saving}
          onClick={onSave}
          icon={<Save className="h-3.5 w-3.5" />}
        >
          {saveLabel}
        </Button>
      </div>
    </div>
  );
};
