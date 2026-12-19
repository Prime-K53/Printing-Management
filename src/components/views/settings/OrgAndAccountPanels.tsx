import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Globe, Image as ImageIcon, Layers, Moon, Sun, Trash2, Upload } from 'lucide-react';
import { DESIGN_TOKENS } from '../../../design-system';
import { Button, InlineAlert, LoadingState, EmptyState, ErrorState, StatusBadge } from '../../common/ui';
import {
  FieldRow,
  SectionCard,
  SectionSaveBar,
  SettingsPanelProps,
  ToggleRow,
} from './SettingsSectionShell';

const TIMEZONES = [
  'Africa/Blantyre',
  'Africa/Johannesburg',
  'Africa/Lusaka',
  'Africa/Harare',
  'Africa/Nairobi',
  'Africa/Lagos',
  'UTC',
  'Europe/London',
  'America/New_York',
];

const LOCALES = ['en-MW', 'en-ZA', 'en-ZM', 'en-KE', 'en-GB', 'en-US'];
const DATE_FORMATS = ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD MMM YYYY'] as const;

export const OrgAndAccountPanels: React.FC<SettingsPanelProps> = ({
  destinationId,
  payload,
  canEdit,
  savingSection,
  onSaveSection,
}) => {
  const s = payload.settings;

  const [orgForm, setOrgForm] = useState(s.organization);
  const [appForm, setAppForm] = useState(s.appearance);
  const [opsForm, setOpsForm] = useState(s.operations);
  const [imageError, setImageError] = useState('');

  const logoInputRef = useRef<HTMLInputElement>(null);
  const signatureInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setOrgForm(s.organization);
    setAppForm(s.appearance);
    setOpsForm(s.operations);
  }, [s.organization, s.appearance, s.operations]);

  const orgDirty = JSON.stringify(orgForm) !== JSON.stringify(s.organization);
  const appDirty = JSON.stringify(appForm) !== JSON.stringify(s.appearance);
  const opsDirty = JSON.stringify(opsForm) !== JSON.stringify(s.operations);

  const previewDateFormatted = useMemo(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    switch (orgForm.dateFormat) {
      case 'DD/MM/YYYY':
        return `${d}/${m}/${y}`;
      case 'MM/DD/YYYY':
        return `${m}/${d}/${y}`;
      case 'DD MMM YYYY':
        return now.toLocaleDateString(orgForm.locale || 'en-MW', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        });
      default:
        return `${y}-${m}-${d}`;
    }
  }, [orgForm.dateFormat, orgForm.locale]);

  const handleImagePick = (
    file: File | undefined,
    field: 'logoBase64' | 'signatureBase64'
  ) => {
    if (!file) return;
    if (file.size > 500_000) {
      setImageError(
        `${field === 'logoBase64' ? 'Logo' : 'Signature'} image is ${Math.round(
          file.size / 1024
        )} KB — please choose an image of 500 KB or smaller.`
      );
      return;
    }
    setImageError('');
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAppForm(prev => ({ ...prev, [field]: reader.result as string }));
      }
    };
    reader.readAsDataURL(file);
  };

  if (destinationId === 'organization_profile') {
    return (
      <div className="space-y-5">
        <SectionCard
          title="Company Legal Identity"
          subtitle="Registered name, tax identification, and official letterhead tagline stored on the server company record."
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FieldRow label="Trading / Display Name" required>
              <input
                type="text"
                className="app-input w-full"
                value={orgForm.name}
                disabled={!canEdit}
                onChange={e => setOrgForm({ ...orgForm, name: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="Registered Legal Name">
              <input
                type="text"
                className="app-input w-full"
                value={orgForm.legalName}
                disabled={!canEdit}
                onChange={e => setOrgForm({ ...orgForm, legalName: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="Company Registration Number">
              <input
                type="text"
                className="app-input w-full font-mono"
                placeholder="e.g. COY-2026-00412"
                value={orgForm.registrationNumber}
                disabled={!canEdit}
                onChange={e => setOrgForm({ ...orgForm, registrationNumber: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="Tax ID / TPIN / EIN">
              <input
                type="text"
                className="app-input w-full font-mono"
                value={orgForm.ein}
                disabled={!canEdit}
                onChange={e => setOrgForm({ ...orgForm, ein: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="Business Tagline" className="sm:col-span-2">
              <input
                type="text"
                className="app-input w-full"
                placeholder="Commercial Litho, Digital & Examination Printing Press"
                value={orgForm.tagline}
                disabled={!canEdit}
                onChange={e => setOrgForm({ ...orgForm, tagline: e.target.value })}
              />
            </FieldRow>
          </div>
        </SectionCard>

        <SectionCard
          title="Contact Information & Addresses"
          subtitle="Printed on customer invoices, quotations, delivery notes, and PO headers."
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <FieldRow label="Business Phone">
              <input
                type="text"
                className="app-input w-full"
                value={orgForm.phone}
                disabled={!canEdit}
                onChange={e => setOrgForm({ ...orgForm, phone: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="Primary Email">
              <input
                type="email"
                className="app-input w-full"
                value={orgForm.email}
                disabled={!canEdit}
                onChange={e => setOrgForm({ ...orgForm, email: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="Website">
              <input
                type="text"
                className="app-input w-full"
                value={orgForm.website}
                disabled={!canEdit}
                onChange={e => setOrgForm({ ...orgForm, website: e.target.value })}
              />
            </FieldRow>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FieldRow label="Physical Street Address">
              <input
                type="text"
                className="app-input w-full"
                value={orgForm.address}
                disabled={!canEdit}
                onChange={e => setOrgForm({ ...orgForm, address: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="City / Region / Country">
              <input
                type="text"
                className="app-input w-full"
                value={orgForm.cityStateZip}
                disabled={!canEdit}
                onChange={e => setOrgForm({ ...orgForm, cityStateZip: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="Postal / P.O. Box Address" className="sm:col-span-2">
              <input
                type="text"
                className="app-input w-full"
                placeholder="P.O. Box 1234, Lilongwe"
                value={orgForm.postalAddress}
                disabled={!canEdit}
                onChange={e => setOrgForm({ ...orgForm, postalAddress: e.target.value })}
              />
            </FieldRow>
          </div>
        </SectionCard>

        <SectionCard
          title="Regional, Timezone & Date Formatting"
          subtitle="Governs audit timestamps, scheduling windows, and document date presentation."
          actions={
            <span className="inline-flex items-center gap-1.5 rounded border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-2xs font-semibold text-slate-700 dark:border-white/10 dark:bg-white/5 dark:text-slate-200">
              <Globe className="h-3 w-3" />
              Preview: {previewDateFormatted}
            </span>
          }
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <FieldRow label="Default Timezone">
              <select
                className="app-input w-full"
                value={orgForm.timezone}
                disabled={!canEdit}
                onChange={e => setOrgForm({ ...orgForm, timezone: e.target.value })}
              >
                {TIMEZONES.map(tz => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </FieldRow>
            <FieldRow label="Regional Locale">
              <select
                className="app-input w-full"
                value={orgForm.locale}
                disabled={!canEdit}
                onChange={e => setOrgForm({ ...orgForm, locale: e.target.value })}
              >
                {LOCALES.map(loc => (
                  <option key={loc} value={loc}>
                    {loc}
                  </option>
                ))}
              </select>
            </FieldRow>
            <FieldRow label="Standard Date Format">
              <select
                className="app-input w-full font-mono"
                value={orgForm.dateFormat}
                disabled={!canEdit}
                onChange={e =>
                  setOrgForm({
                    ...orgForm,
                    dateFormat: e.target.value as typeof orgForm.dateFormat,
                  })
                }
              >
                {DATE_FORMATS.map(fmt => (
                  <option key={fmt} value={fmt}>
                    {fmt}
                  </option>
                ))}
              </select>
            </FieldRow>
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={orgDirty}
          saving={savingSection === 'organization'}
          onReset={() => setOrgForm(s.organization)}
          onSave={() => void onSaveSection('organization', orgForm)}
        />
      </div>
    );
  }

  if (destinationId === 'appearance') {
    return (
      <div className="space-y-5">
        <SectionCard
          title="Workspace Theme & Interface Preferences"
          subtitle="Applied across the application shell and synchronized to user preference profiles."
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <FieldRow label="Application Theme">
              <div className="grid grid-cols-2 gap-2">
                {(['light', 'dark'] as const).map(mode => {
                  const selected = (appForm.theme === 'dark' || appForm.theme === 'midnight' ? 'dark' : 'light') === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      disabled={!canEdit}
                      onClick={() => setAppForm({ ...appForm, theme: mode })}
                      className={`flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-xs font-semibold transition-colors ${
                        selected
                          ? 'border-brand-600 bg-brand-50 text-brand-700 dark:border-brand-400 dark:bg-brand-500/15 dark:text-brand-300'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {mode === 'dark' ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
                      {mode === 'dark' ? 'Dark' : 'Light'}
                    </button>
                  );
                })}
              </div>
            </FieldRow>
            <FieldRow label="Brand Accent Color" hint="Used in UI highlights and PDF headers.">
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  disabled={!canEdit}
                  value={appForm.accentColor || '#146b60'}
                  onChange={e => setAppForm({ ...appForm, accentColor: e.target.value })}
                  className="h-9 w-12 cursor-pointer rounded border border-slate-200 bg-transparent p-0.5 dark:border-white/10"
                />
                <input
                  type="text"
                  disabled={!canEdit}
                  className="app-input flex-1 font-mono"
                  value={appForm.accentColor}
                  onChange={e => setAppForm({ ...appForm, accentColor: e.target.value })}
                />
              </div>
            </FieldRow>
            <FieldRow label="Default Document Header Style">
              <select
                className="app-input w-full"
                value={appForm.brandHeaderStyle}
                disabled={!canEdit}
                onChange={e =>
                  setAppForm({
                    ...appForm,
                    brandHeaderStyle: e.target.value as typeof appForm.brandHeaderStyle,
                  })
                }
              >
                <option value="classic">Classic Letterhead</option>
                <option value="modern">Modern Accent Bar</option>
                <option value="minimal">Minimalist Mono</option>
              </select>
            </FieldRow>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <ToggleRow
              label="Compact Table Density"
              description="Prefer denser data rows across ledger registers, job queues, and stock tables."
              checked={appForm.compactDensity}
              disabled={!canEdit}
              onChange={v => setAppForm({ ...appForm, compactDensity: v })}
            />
            <ToggleRow
              label="Show Document Status Watermark"
              description="Render DRAFT / VOID watermarks across unposted or reversed documents."
              checked={appForm.showDocumentWatermark}
              disabled={!canEdit}
              onChange={v => setAppForm({ ...appForm, showDocumentWatermark: v })}
            />
          </div>
        </SectionCard>

        <SectionCard
          title="Logo & Authorised Signature Assets"
          subtitle="Embedded directly into official PDF invoices, quotations, statements, and contracts (max 500 KB)."
        >
          {imageError && <InlineAlert tone="error">{imageError}</InlineAlert>}
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="space-y-3 rounded-lg border border-slate-200 p-4 dark:border-white/10">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">Company Logo</span>
                {appForm.logoBase64 && canEdit && (
                  <button
                    type="button"
                    onClick={() => setAppForm({ ...appForm, logoBase64: '' })}
                    className="inline-flex items-center gap-1 text-2xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                  >
                    <Trash2 className="h-3 w-3" /> Remove
                  </button>
                )}
              </div>
              <div className="flex h-24 items-center justify-center rounded border border-dashed border-slate-300 bg-slate-50 p-2 dark:border-white/15 dark:bg-slate-800/40">
                {appForm.logoBase64 ? (
                  <img
                    src={appForm.logoBase64}
                    alt="Company logo"
                    className="max-h-20 max-w-full object-contain"
                  />
                ) : (
                  <span className="flex items-center gap-1.5 text-2xs text-slate-400">
                    <ImageIcon className="h-4 w-4" /> No logo uploaded
                  </span>
                )}
              </div>
              <input
                ref={logoInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                className="hidden"
                onChange={e => handleImagePick(e.target.files?.[0], 'logoBase64')}
              />
              <Button
                variant="secondary"
                size="sm"
                disabled={!canEdit}
                onClick={() => logoInputRef.current?.click()}
                icon={<Upload className="h-3.5 w-3.5" />}
              >
                Upload Logo Image
              </Button>
            </div>

            <div className="space-y-3 rounded-lg border border-slate-200 p-4 dark:border-white/10">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">Authorised Signature</span>
                {appForm.signatureBase64 && canEdit && (
                  <button
                    type="button"
                    onClick={() => setAppForm({ ...appForm, signatureBase64: '' })}
                    className="inline-flex items-center gap-1 text-2xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                  >
                    <Trash2 className="h-3 w-3" /> Remove
                  </button>
                )}
              </div>
              <div className="flex h-24 items-center justify-center rounded border border-dashed border-slate-300 bg-slate-50 p-2 dark:border-white/15 dark:bg-slate-800/40">
                {appForm.signatureBase64 ? (
                  <img
                    src={appForm.signatureBase64}
                    alt="Authorised signature"
                    className="max-h-20 max-w-full object-contain"
                  />
                ) : (
                  <span className="flex items-center gap-1.5 text-2xs text-slate-400">
                    <ImageIcon className="h-4 w-4" /> No signature uploaded
                  </span>
                )}
              </div>
              <input
                ref={signatureInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={e => handleImagePick(e.target.files?.[0], 'signatureBase64')}
              />
              <Button
                variant="secondary"
                size="sm"
                disabled={!canEdit}
                onClick={() => signatureInputRef.current?.click()}
                icon={<Upload className="h-3.5 w-3.5" />}
              >
                Upload Signature
              </Button>
            </div>
          </div>
        </SectionCard>

        <SectionCard
          title="Design System Token Reference"
          subtitle="Live Prime Printing ERP UI tokens and standard feedback patterns."
        >
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="rounded-md border border-slate-200 p-3 dark:border-white/10">
              <div className="text-2xs font-semibold text-slate-500">Iconography Stroke</div>
              <div className="mt-1 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                {DESIGN_TOKENS.iconography.strokeWidth}px · Lucide
              </div>
            </div>
            <div className="rounded-md border border-slate-200 p-3 dark:border-white/10">
              <div className="text-2xs font-semibold text-slate-500">Semantic Tone</div>
              <div className="mt-1 flex items-center gap-1.5">
                <StatusBadge tone="success" showIcon>Verified</StatusBadge>
              </div>
            </div>
            <div className="rounded-md border border-slate-200 p-3 dark:border-white/10">
              <div className="text-2xs font-semibold text-slate-500">Notice Pattern</div>
              <div className="mt-1 text-2xs text-slate-700 dark:text-slate-300">InlineAlert &amp; StatusBadge</div>
            </div>
            <div className="rounded-md border border-slate-200 p-3 dark:border-white/10">
              <div className="text-2xs font-semibold text-slate-500">Numeric Format</div>
              <div className="mt-1 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100">12,450.00</div>
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <div className="rounded-md border border-slate-200 dark:border-white/10">
              <LoadingState label="Standard loading state" rows={2} immediate />
            </div>
            <div className="rounded-md border border-slate-200 dark:border-white/10">
              <EmptyState title="Empty state" description="Shown cleanly when no rows match." />
            </div>
            <ErrorState title="Recoverable error" message="Non-blocking retry notice." onRetry={() => {}} />
          </div>
          <InlineAlert tone="info">
            <span className="inline-flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5 shrink-0" />
              <span>
                <strong className="font-semibold">Design tokens active:</strong> Single-elevation borders, tabular monospace figures, and light/dark CSS variables are unified.
              </span>
            </span>
          </InlineAlert>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={appDirty}
          saving={savingSection === 'appearance'}
          onReset={() => setAppForm(s.appearance)}
          onSave={() => void onSaveSection('appearance', appForm)}
        />
      </div>
    );
  }

  // Destination 03: general_operations
  return (
    <div className="space-y-5">
      <SectionCard
        title="Business Operating Hours"
        subtitle="Displayed in customer portals, quote validity notes, and delivery dispatch scheduling."
        actions={
          <span className="inline-flex items-center gap-1 text-2xs font-mono text-slate-500 dark:text-slate-400">
            <Clock className="h-3.5 w-3.5" /> Schedule Defaults
          </span>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldRow label="Weekday Operating Hours">
            <input
              type="text"
              className="app-input w-full font-mono"
              value={opsForm.businessHoursWeekday}
              disabled={!canEdit}
              onChange={e => setOpsForm({ ...opsForm, businessHoursWeekday: e.target.value })}
            />
          </FieldRow>
          <FieldRow label="Saturday Operating Hours">
            <input
              type="text"
              className="app-input w-full font-mono"
              value={opsForm.businessHoursSaturday}
              disabled={!canEdit}
              onChange={e => setOpsForm({ ...opsForm, businessHoursSaturday: e.target.value })}
            />
          </FieldRow>
        </div>
        <ToggleRow
          label="Closed on Sundays & Public Holidays"
          description="Exclude Sundays when computing promised job completion dates and dispatch ETAs."
          checked={opsForm.closedOnSundays}
          disabled={!canEdit}
          onChange={v => setOpsForm({ ...opsForm, closedOnSundays: v })}
        />
      </SectionCard>

      <SectionCard
        title="Default Job Handling & Delivery Behaviour"
        subtitle="Applied as initial defaults when creating Quick Print jobs, Exam batches, and Dispatch notes."
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <FieldRow label="Default Job Priority">
            <select
              className="app-input w-full"
              value={opsForm.defaultJobPriority}
              disabled={!canEdit}
              onChange={e =>
                setOpsForm({
                  ...opsForm,
                  defaultJobPriority: e.target.value as typeof opsForm.defaultJobPriority,
                })
              }
            >
              <option value="low">Low</option>
              <option value="normal">Normal</option>
              <option value="high">High</option>
              <option value="urgent">Urgent</option>
            </select>
          </FieldRow>
          <FieldRow label="Default Turnaround (Hours)">
            <input
              type="number"
              min={1}
              max={720}
              className="app-input w-full font-mono tabular-nums"
              value={opsForm.defaultTurnaroundHours}
              disabled={!canEdit}
              onChange={e =>
                setOpsForm({
                  ...opsForm,
                  defaultTurnaroundHours: Math.max(1, Number(e.target.value) || 24),
                })
              }
            />
          </FieldRow>
          <FieldRow label="Default Delivery Method">
            <select
              className="app-input w-full"
              value={opsForm.defaultDeliveryMethod}
              disabled={!canEdit}
              onChange={e =>
                setOpsForm({
                  ...opsForm,
                  defaultDeliveryMethod: e.target.value as typeof opsForm.defaultDeliveryMethod,
                })
              }
            >
              <option value="pickup">Counter Pickup</option>
              <option value="local_delivery">Local Fleet Delivery</option>
              <option value="courier">External Courier</option>
            </select>
          </FieldRow>
        </div>
        <div className="space-y-2.5">
          <ToggleRow
            label="Auto-Assign Incoming Print Jobs to Next Available Press"
            description="Automatically routes newly confirmed production jobs to available machine capacity."
            checked={opsForm.autoAssignJobs}
            disabled={!canEdit}
            onChange={v => setOpsForm({ ...opsForm, autoAssignJobs: v })}
          />
          <ToggleRow
            label="Require Customer PO Reference for Credit Jobs"
            description="Prompts operators to capture an official Purchase Order number before invoicing on credit."
            checked={opsForm.requireCustomerPoForCreditJobs}
            disabled={!canEdit}
            onChange={v => setOpsForm({ ...opsForm, requireCustomerPoForCreditJobs: v })}
          />
          <ToggleRow
            label="Allow Walk-In Quick Desk Jobs Without Prior Quote"
            description="Allows direct creation of Quick Print jobs without requiring an approved estimate first."
            checked={opsForm.allowWalkInQuickJobs}
            disabled={!canEdit}
            onChange={v => setOpsForm({ ...opsForm, allowWalkInQuickJobs: v })}
          />
        </div>
      </SectionCard>

      <SectionSaveBar
        canEdit={canEdit}
        dirty={opsDirty}
        saving={savingSection === 'operations'}
        onReset={() => setOpsForm(s.operations)}
        onSave={() => void onSaveSection('operations', opsForm)}
      />
    </div>
  );
};
