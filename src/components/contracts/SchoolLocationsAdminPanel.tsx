import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  History,
  Loader2,
  MapPin,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  schoolLocationsApi,
  type IncompleteSchoolItem,
  type LocationAuditItem,
  type SchoolDistrictItem,
  type SchoolZoneItem,
} from '../../services/schoolLocationsApi';
import { useAuth } from '../../context/AuthContext';

interface SchoolLocationsAdminPanelProps {
  onFeedback: (fb: { kind: 'ok' | 'err'; msg: string }) => void;
  onChanged?: () => void;
}

export const SchoolLocationsAdminPanel: React.FC<SchoolLocationsAdminPanelProps> = ({
  onFeedback,
  onChanged,
}) => {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('customers:write');

  const [districts, setDistricts] = useState<SchoolDistrictItem[]>([]);
  const [zones, setZones] = useState<SchoolZoneItem[]>([]);
  const [incomplete, setIncomplete] = useState<IncompleteSchoolItem[]>([]);
  const [audit, setAudit] = useState<LocationAuditItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAudit, setShowAudit] = useState(false);

  // Add District
  const [distName, setDistName] = useState('');
  const [distCode, setDistCode] = useState('');
  const [distRegion, setDistRegion] = useState('');
  const [savingDist, setSavingDist] = useState(false);

  // Add Zone
  const [zoneDistrictId, setZoneDistrictId] = useState('');
  const [zoneName, setZoneName] = useState('');
  const [zoneCode, setZoneCode] = useState('');
  const [savingZone, setSavingZone] = useState(false);

  // Incomplete school inline assignment map
  const [assignDrafts, setAssignDrafts] = useState<
    Record<number, { districtId: string; zoneId: string; reason: string }>
  >({});
  const [assignBusyId, setAssignBusyId] = useState<number | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [dList, zList, incList, audList] = await Promise.all([
        schoolLocationsApi.listDistricts(true),
        schoolLocationsApi.listZones({ includeInactive: true }),
        schoolLocationsApi.listIncompleteSchools(),
        schoolLocationsApi.listLocationAudit(),
      ]);
      setDistricts(dList);
      setZones(zList);
      setIncomplete(incList);
      setAudit(audList);
      if (!zoneDistrictId && dList.length > 0) {
        setZoneDistrictId(String(dList[0].id));
      }
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Failed to load districts and zones.' });
    } finally {
      setLoading(false);
    }
  }, [onFeedback, zoneDistrictId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateDistrict = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!distName.trim()) return;
    setSavingDist(true);
    try {
      const created = await schoolLocationsApi.createDistrict({
        name: distName.trim(),
        code: distCode.trim() || undefined,
        region: distRegion.trim() || undefined,
      });
      setDistName('');
      setDistCode('');
      setDistRegion('');
      setZoneDistrictId(String(created.id));
      onFeedback({ kind: 'ok', msg: `District "${created.name}" added.` });
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Could not create district.' });
    } finally {
      setSavingDist(false);
    }
  };

  const handleCreateZone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!zoneDistrictId || !zoneName.trim()) return;
    setSavingZone(true);
    try {
      await schoolLocationsApi.createZone({
        districtId: Number(zoneDistrictId),
        name: zoneName.trim(),
        code: zoneCode.trim() || undefined,
      });
      setZoneName('');
      setZoneCode('');
      onFeedback({ kind: 'ok', msg: 'Zone added.' });
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Could not create zone.' });
    } finally {
      setSavingZone(false);
    }
  };

  const handleDeleteDistrict = async (d: SchoolDistrictItem) => {
    try {
      await schoolLocationsApi.deleteDistrict(d.id);
      onFeedback({ kind: 'ok', msg: `District "${d.name}" deleted.` });
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Cannot delete district in use.' });
    }
  };

  const handleDeleteZone = async (z: SchoolZoneItem) => {
    try {
      await schoolLocationsApi.deleteZone(z.id);
      onFeedback({ kind: 'ok', msg: `Zone "${z.name}" deleted.` });
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Cannot delete zone in use.' });
    }
  };

  const handleToggleDistrictActive = async (d: SchoolDistrictItem) => {
    try {
      await schoolLocationsApi.updateDistrict(d.id, { isActive: !d.isActive });
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Failed to update district.' });
    }
  };

  const handleToggleZoneActive = async (z: SchoolZoneItem) => {
    try {
      await schoolLocationsApi.updateZone(z.id, { isActive: !z.isActive });
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Failed to update zone.' });
    }
  };

  const handleAssignSchool = async (school: IncompleteSchoolItem) => {
    const draft = assignDrafts[school.id];
    if (!draft?.districtId || !draft?.zoneId) {
      onFeedback({ kind: 'err', msg: `Select both District and Zone for ${school.companyName}.` });
      return;
    }
    setAssignBusyId(school.id);
    try {
      await schoolLocationsApi.assignSchoolLocation(school.id, {
        districtId: Number(draft.districtId),
        zoneId: Number(draft.zoneId),
        reason: draft.reason?.trim() || 'Location populated and verified',
      });
      onFeedback({ kind: 'ok', msg: `Verified location saved for ${school.companyName}.` });
      setAssignDrafts(prev => {
        const next = { ...prev };
        delete next[school.id];
        return next;
      });
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Failed to verify school location.' });
    } finally {
      setAssignBusyId(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-xs text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading Districts &amp; Zones...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            School Districts &amp; Zones Master Data
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Each Zone belongs to exactly one District. Referenced Districts and Zones cannot be deleted.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAudit(s => !s)}
            className="btn btn-secondary btn-sm"
          >
            <History className="h-3.5 w-3.5" />
            {showAudit ? 'Hide Location Audit' : `Location Audit (${audit.length})`}
          </button>
          <button type="button" onClick={loadAll} className="btn btn-secondary btn-sm">
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {/* Incomplete School Locations Alert & Assignment Queue */}
      {incomplete.length > 0 ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-500/30 dark:bg-amber-500/10">
          <div className="mb-3 flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              <div className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                {incomplete.length} School{incomplete.length === 1 ? '' : 's'} Missing Verified District &amp; Zone
              </div>
              <p className="text-[11px] text-amber-800/90 dark:text-amber-300/90">
                No locations are invented automatically. Schools without verified District and Zone are excluded from zone-based SIG receipt processing until assigned below.
              </p>
            </div>
          </div>
          <div className="overflow-x-auto rounded-lg border border-amber-200/80 bg-white dark:border-slate-700 dark:bg-slate-900">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-800/60">
                <tr>
                  <th className="px-3 py-2">School</th>
                  <th className="px-3 py-2">Code</th>
                  <th className="px-3 py-2">District</th>
                  <th className="px-3 py-2">Zone</th>
                  <th className="px-3 py-2">Note / Reason</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {incomplete.map(s => {
                  const draft = assignDrafts[s.id] || {
                    districtId: s.districtId ? String(s.districtId) : '',
                    zoneId: s.zoneId ? String(s.zoneId) : '',
                    reason: '',
                  };
                  const filteredZones = zones.filter(
                    z => z.isActive && String(z.districtId) === draft.districtId
                  );
                  return (
                    <tr key={s.id}>
                      <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100">
                        {s.companyName}
                        {s.openInvoiceCount > 0 && (
                          <div className="text-[10px] text-slate-500">
                            {s.openInvoiceCount} open invoice(s)
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                        {s.customerCode || `#${s.id}`}
                      </td>
                      <td className="px-3 py-2">
                        <select
                          className="app-input !py-1 text-xs"
                          disabled={!canWrite}
                          value={draft.districtId}
                          onChange={e => {
                            const nextDist = e.target.value;
                            setAssignDrafts(prev => ({
                              ...prev,
                              [s.id]: {
                                ...draft,
                                districtId: nextDist,
                                zoneId:
                                  zones.some(
                                    z =>
                                      String(z.id) === draft.zoneId &&
                                      String(z.districtId) === nextDist
                                  )
                                    ? draft.zoneId
                                    : '',
                              },
                            }));
                          }}
                        >
                          <option value="">Select district…</option>
                          {districts
                            .filter(d => d.isActive)
                            .map(d => (
                              <option key={d.id} value={d.id}>
                                {d.name}
                              </option>
                            ))}
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <select
                          className="app-input !py-1 text-xs"
                          disabled={!canWrite || !draft.districtId}
                          value={draft.zoneId}
                          onChange={e =>
                            setAssignDrafts(prev => ({
                              ...prev,
                              [s.id]: { ...draft, zoneId: e.target.value },
                            }))
                          }
                        >
                          <option value="">Select zone…</option>
                          {filteredZones.map(z => (
                            <option key={z.id} value={z.id}>
                              {z.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="text"
                          disabled={!canWrite}
                          className="app-input !py-1 text-xs"
                          placeholder="Verification note"
                          value={draft.reason}
                          onChange={e =>
                            setAssignDrafts(prev => ({
                              ...prev,
                              [s.id]: { ...draft, reason: e.target.value },
                            }))
                          }
                        />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          disabled={!canWrite || !draft.districtId || !draft.zoneId || assignBusyId === s.id}
                          onClick={() => handleAssignSchool(s)}
                          className="btn btn-primary btn-sm"
                        >
                          {assignBusyId === s.id ? 'Saving…' : 'Verify & Save'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          All active school customer records have verified District and Zone assignments.
        </div>
      )}

      {/* Districts & Zones Side-by-Side Administration */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Districts */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex items-center gap-2">
            <MapPin className="h-4 w-4 text-slate-500" />
            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200">
              Districts ({districts.length})
            </h4>
          </div>
          {canWrite && (
            <form onSubmit={handleCreateDistrict} className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-4">
              <input
                type="text"
                placeholder="District name *"
                className="app-input !py-1.5 text-xs sm:col-span-2"
                value={distName}
                onChange={e => setDistName(e.target.value)}
                required
              />
              <input
                type="text"
                placeholder="Code (opt)"
                className="app-input !py-1.5 text-xs"
                value={distCode}
                onChange={e => setDistCode(e.target.value)}
              />
              <button type="submit" disabled={savingDist} className="btn btn-primary btn-sm">
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
              <input
                type="text"
                placeholder="Region (optional, e.g. Northern / Central / Southern)"
                className="app-input !py-1.5 text-xs sm:col-span-4"
                value={distRegion}
                onChange={e => setDistRegion(e.target.value)}
              />
            </form>
          )}
          <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-800">
                <tr>
                  <th className="px-3 py-2">District</th>
                  <th className="px-3 py-2">Zones</th>
                  <th className="px-3 py-2">Schools</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {districts.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center text-slate-400">
                      No districts defined yet. Add your first district above.
                    </td>
                  </tr>
                ) : (
                  districts.map(d => (
                    <tr key={d.id}>
                      <td className="px-3 py-2">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{d.name}</div>
                        <div className="font-mono text-[10px] text-slate-400">
                          {d.code}{d.region ? ` · ${d.region}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2 font-mono">{d.zoneCount}</td>
                      <td className="px-3 py-2 font-mono">{d.schoolCount}</td>
                      <td className="px-3 py-2">
                        <button
                          type="button"
                          disabled={!canWrite}
                          onClick={() => handleToggleDistrictActive(d)}
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            d.isActive
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                              : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                          }`}
                        >
                          {d.isActive ? 'Active' : 'Inactive'}
                        </button>
                      </td>
                      <td className="px-3 py-2 text-right">
                        {canWrite && (
                          <button
                            type="button"
                            title={
                              d.zoneCount > 0 || d.schoolCount > 0 || d.batchReferenceCount > 0
                                ? 'In use — cannot delete'
                                : 'Delete district'
                            }
                            onClick={() => handleDeleteDistrict(d)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/30"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Zones */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex items-center gap-2">
            <MapPin className="h-4 w-4 text-slate-500" />
            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200">
              Zones ({zones.length})
            </h4>
          </div>
          {canWrite && (
            <form onSubmit={handleCreateZone} className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-4">
              <select
                className="app-input !py-1.5 text-xs sm:col-span-4"
                value={zoneDistrictId}
                onChange={e => setZoneDistrictId(e.target.value)}
                required
              >
                <option value="">Select parent district *</option>
                {districts.map(d => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.code})
                  </option>
                ))}
              </select>
              <input
                type="text"
                placeholder="Zone name *"
                className="app-input !py-1.5 text-xs sm:col-span-2"
                value={zoneName}
                onChange={e => setZoneName(e.target.value)}
                required
              />
              <input
                type="text"
                placeholder="Code (opt)"
                className="app-input !py-1.5 text-xs"
                value={zoneCode}
                onChange={e => setZoneCode(e.target.value)}
              />
              <button type="submit" disabled={savingZone || !zoneDistrictId} className="btn btn-primary btn-sm">
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </form>
          )}
          <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-800">
                <tr>
                  <th className="px-3 py-2">Zone</th>
                  <th className="px-3 py-2">District</th>
                  <th className="px-3 py-2">Schools</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {zones.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center text-slate-400">
                      No zones defined yet. Create a district first, then add its zones.
                    </td>
                  </tr>
                ) : (
                  zones.map(z => (
                    <tr key={z.id}>
                      <td className="px-3 py-2">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{z.name}</div>
                        <div className="font-mono text-[10px] text-slate-400">{z.code}</div>
                      </td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{z.districtName}</td>
                      <td className="px-3 py-2 font-mono">{z.schoolCount}</td>
                      <td className="px-3 py-2">
                        <button
                          type="button"
                          disabled={!canWrite}
                          onClick={() => handleToggleZoneActive(z)}
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            z.isActive
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                              : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                          }`}
                        >
                          {z.isActive ? 'Active' : 'Inactive'}
                        </button>
                      </td>
                      <td className="px-3 py-2 text-right">
                        {canWrite && (
                          <button
                            type="button"
                            title={
                              z.schoolCount > 0 || z.batchReferenceCount > 0
                                ? 'In use — cannot delete'
                                : 'Delete zone'
                            }
                            onClick={() => handleDeleteZone(z)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/30"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Location Audit History */}
      {showAudit && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200">
            School Location Change Audit Log (Append-Only)
          </h4>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-[10px] font-semibold uppercase text-slate-500 dark:border-slate-800">
                <tr>
                  <th className="px-2 py-1.5">When</th>
                  <th className="px-2 py-1.5">School</th>
                  <th className="px-2 py-1.5">Action</th>
                  <th className="px-2 py-1.5">Previous</th>
                  <th className="px-2 py-1.5">New</th>
                  <th className="px-2 py-1.5">By</th>
                  <th className="px-2 py-1.5">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {audit.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-2 py-4 text-center text-slate-400">
                      No school location changes recorded yet.
                    </td>
                  </tr>
                ) : (
                  audit.map(a => (
                    <tr key={a.id}>
                      <td className="px-2 py-1.5 font-mono text-[10px] text-slate-500">
                        {a.createdAt.slice(0, 16).replace('T', ' ')}
                      </td>
                      <td className="px-2 py-1.5 font-medium">{a.schoolName}</td>
                      <td className="px-2 py-1.5 capitalize">{a.action}</td>
                      <td className="px-2 py-1.5 text-slate-500">
                        {a.previousDistrictName ? `${a.previousDistrictName} / ${a.previousZoneName}` : '—'}
                      </td>
                      <td className="px-2 py-1.5 font-medium">
                        {a.newDistrictName ? `${a.newDistrictName} / ${a.newZoneName}` : '—'}
                      </td>
                      <td className="px-2 py-1.5 text-slate-500">{a.actorUsername || 'system'}</td>
                      <td className="px-2 py-1.5 text-slate-500">{a.reason || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
