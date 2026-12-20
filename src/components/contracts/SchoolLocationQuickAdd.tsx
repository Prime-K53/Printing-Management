import React, { useState } from 'react';
import { Loader2, Plus, X } from 'lucide-react';
import {
  schoolLocationsApi,
  type SchoolDistrictItem,
  type SchoolZoneItem,
} from '../../services/schoolLocationsApi';

interface SchoolLocationQuickAddProps {
  /** Which entity the inline form creates. */
  mode: 'district' | 'zone';
  /** Currently selected district id (used as parent district when creating a zone). */
  selectedDistrictId?: string;
  /** Active districts list for picking a parent district when adding a zone without one selected. */
  districts: SchoolDistrictItem[];
  canWrite: boolean;
  onDistrictCreated?: (district: SchoolDistrictItem) => void;
  onZoneCreated?: (zone: SchoolZoneItem) => void;
  onError?: (message: string) => void;
  className?: string;
}

/**
 * Reusable inline manual creator for School Districts and Zones.
 * Uses a non-form container so it can safely render inside existing customer forms
 * (NewCustomerModal, CustomersView) without nested <form> elements.
 */
export const SchoolLocationQuickAdd: React.FC<SchoolLocationQuickAddProps> = ({
  mode,
  selectedDistrictId = '',
  districts,
  canWrite,
  onDistrictCreated,
  onZoneCreated,
  onError,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [region, setRegion] = useState('');
  const [parentDistrictId, setParentDistrictId] = useState(selectedDistrictId);
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  if (!canWrite) return null;

  const isDistrict = mode === 'district';
  const effectiveDistrictId = selectedDistrictId || parentDistrictId;

  const reset = () => {
    setName('');
    setCode('');
    setRegion('');
    setLocalError(null);
    setParentDistrictId(selectedDistrictId);
  };

  const handleOpen = () => {
    setParentDistrictId(selectedDistrictId);
    setLocalError(null);
    setOpen(true);
  };

  const handleClose = () => {
    reset();
    setOpen(false);
  };

  const handleSave = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setLocalError(isDistrict ? 'Enter a district name.' : 'Enter a zone name.');
      return;
    }
    if (!isDistrict && !effectiveDistrictId) {
      setLocalError('Select a parent district first.');
      return;
    }

    setSaving(true);
    setLocalError(null);
    try {
      if (isDistrict) {
        const created = await schoolLocationsApi.createDistrict({
          name: trimmedName,
          code: code.trim() || undefined,
          region: region.trim() || undefined,
        });
        onDistrictCreated?.(created);
      } else {
        const created = await schoolLocationsApi.createZone({
          districtId: Number(effectiveDistrictId),
          name: trimmedName,
          code: code.trim() || undefined,
        });
        onZoneCreated?.(created);
      }
      reset();
      setOpen(false);
    } catch (err: any) {
      const msg =
        err?.message || (isDistrict ? 'Could not create district.' : 'Could not create zone.');
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      void handleSave();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      handleClose();
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={handleOpen}
        className={`inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:text-blue-900 dark:text-blue-300 dark:hover:text-blue-100 ${className}`}
      >
        <Plus className="h-3 w-3" aria-hidden="true" />
        {isDistrict ? 'Add district' : 'Add zone'}
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label={isDistrict ? 'Add new district' : 'Add new zone'}
      onKeyDown={handleKeyDown}
      className="mt-1.5 space-y-2 rounded-lg border border-blue-200 bg-white p-2.5 shadow-sm dark:border-blue-800/70 dark:bg-slate-900"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
          {isDistrict ? 'New District' : 'New Zone'}
        </span>
        <button
          type="button"
          onClick={handleClose}
          aria-label={isDistrict ? 'Cancel adding district' : 'Cancel adding zone'}
          className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {!isDistrict && !selectedDistrictId && (
        <select
          aria-label="Parent district for new zone"
          className="app-input !py-1.5 text-xs"
          value={parentDistrictId}
          onChange={e => setParentDistrictId(e.target.value)}
        >
          <option value="">Select parent district…</option>
          {districts.map(d => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      )}

      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
        <input
          type="text"
          autoFocus
          placeholder={isDistrict ? 'District name *' : 'Zone name *'}
          aria-label={isDistrict ? 'District name' : 'Zone name'}
          className="app-input !py-1.5 text-xs sm:col-span-2"
          value={name}
          onChange={e => setName(e.target.value)}
          disabled={saving}
        />
        <input
          type="text"
          placeholder="Code (opt)"
          aria-label={isDistrict ? 'District code' : 'Zone code'}
          className="app-input !py-1.5 text-xs"
          value={code}
          onChange={e => setCode(e.target.value)}
          disabled={saving}
        />
      </div>

      {isDistrict && (
        <input
          type="text"
          placeholder="Region (optional, e.g. Northern / Central / Southern)"
          aria-label="District region"
          className="app-input !py-1.5 text-xs"
          value={region}
          onChange={e => setRegion(e.target.value)}
          disabled={saving}
        />
      )}

      {localError && (
        <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400" role="alert">
          {localError}
        </p>
      )}

      <div className="flex items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={handleClose}
          disabled={saving}
          className="btn btn-secondary btn-sm !py-1 !text-[11px]"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving}
          className="btn btn-primary btn-sm !py-1 !text-[11px]"
        >
          {saving ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Plus className="h-3 w-3" aria-hidden="true" />}
          {isDistrict ? 'Save District' : 'Save Zone'}
        </button>
      </div>
    </div>
  );
};
