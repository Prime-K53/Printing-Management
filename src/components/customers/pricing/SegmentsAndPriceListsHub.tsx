import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  Calculator,
  Check,
  Copy,
  Download,
  FileWarning,
  Plus,
  Power,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { useAccounting } from '../../../context/AccountingContext';
import { appDialog } from '../../../design-system';
import {
  advancedPricingApi,
  type AdvCustomerSegment,
  type AdvPriceList,
  type AdvPricingRule,
  type PricingApprovalRow,
  type PricingAuditLog,
  type PricingConflict,
} from '../../../services/advancedPricingApi';
import {
  Button,
  DataTableShell,
  EmptyState,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  StatusBadge,
  Tabs,
  Textarea,
} from '../../common/ui';

type HubSection =
  | 'segments'
  | 'price_lists'
  | 'rules'
  | 'promotions'
  | 'bulk'
  | 'simulator'
  | 'impact'
  | 'analytics'
  | 'approvals'
  | 'audit';

export const SegmentsAndPriceListsHub: React.FC = () => {
  const { hasPermission } = useAuth();
  const { customers, inventoryItems, companyProfile, triggerShortcutNotice, refreshFinancialData, setCurrentView } = useAccounting();
  const currency = companyProfile.currency || 'K';

  const canSeg = hasPermission('pricing:segments:manage');
  const canPl = hasPermission('pricing:price_lists:manage');
  const canBulk = hasPermission('pricing:bulk_update');
  const canSim = hasPermission('pricing:simulate');
  const canApprove = hasPermission('pricing:approve');
  const canAudit = hasPermission('pricing:audit:read');

  const [section, setSection] = useState<HubSection>('segments');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [segments, setSegments] = useState<AdvCustomerSegment[]>([]);
  const [priceLists, setPriceLists] = useState<AdvPriceList[]>([]);
  const [rules, setRules] = useState<AdvPricingRule[]>([]);
  const [conflicts, setConflicts] = useState<PricingConflict[]>([]);
  const [approvals, setApprovals] = useState<PricingApprovalRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<PricingAuditLog[]>([]);

  // Segment modal
  const [segModal, setSegModal] = useState(false);
  const [editingSeg, setEditingSeg] = useState<AdvCustomerSegment | null>(null);
  const [segName, setSegName] = useState('');
  const [segCode, setSegCode] = useState('');
  const [segDisc, setSegDisc] = useState('0');
  const [segTerms, setSegTerms] = useState('Net 30');
  const [segDefPl, setSegDefPl] = useState('');
  const [segFrom, setSegFrom] = useState('');
  const [segTo, setSegTo] = useState('');

  // Bulk segment assignment
  const [bulkSegTarget, setBulkSegTarget] = useState('');
  const [bulkCustIds, setBulkCustIds] = useState<number[]>([]);

  // Price list modal
  const [plModal, setPlModal] = useState(false);
  const [editingPl, setEditingPl] = useState<AdvPriceList | null>(null);
  const [plName, setPlName] = useState('');
  const [plCode, setPlCode] = useState('');
  const [plSegId, setPlSegId] = useState('');
  const [plFrom, setPlFrom] = useState('');
  const [plTo, setPlTo] = useState('');
  const [plPriority, setPlPriority] = useState('100');
  const [plDefault, setPlDefault] = useState(false);

  // Price list compare
  const [cmpLeft, setCmpLeft] = useState('');
  const [cmpRight, setCmpRight] = useState('');
  const [cmpResult, setCmpResult] = useState<Awaited<ReturnType<typeof advancedPricingApi.comparePriceLists>> | null>(null);

  // CSV Import modal
  const [importPlId, setImportPlId] = useState<number | null>(null);
  const [importCsvText, setImportCsvText] = useState('sku,rule_name,price_mode,value,min_qty,max_qty');
  const [importPreview, setImportPreview] = useState<any>(null);

  // Rule / Promo creation
  const [rName, setRName] = useState('');
  const [rType, setRType] = useState<AdvPricingRule['ruleType']>('customer_tier');
  const [rPlId, setRPlId] = useState('');
  const [rCustId, setRCustId] = useState('');
  const [rItemId, setRItemId] = useState('');
  const [rMode, setRMode] = useState<AdvPricingRule['priceMode']>('percent_discount');
  const [rVal, setRVal] = useState('10');
  const [rMinQty, setRMinQty] = useState('1');
  const [rMaxQty, setRMaxQty] = useState('');
  const [rStack, setRStack] = useState<'exclusive' | 'stackable' | 'best_price'>('exclusive');
  const [rFrom, setRFrom] = useState('');
  const [rTo, setRTo] = useState('');
  const [rReason, setRReason] = useState('');

  // Bulk price update
  const [bulkScope, setBulkScope] = useState<'price_list' | 'category' | 'selected_items'>('price_list');
  const [bulkPlId, setBulkPlId] = useState('');
  const [bulkCategory, setBulkCategory] = useState('');
  const [bulkAdjType, setBulkAdjType] = useState<'percent' | 'fixed'>('percent');
  const [bulkAdjVal, setBulkAdjVal] = useState('5');
  const [bulkReason, setBulkReason] = useState('');
  const [bulkPreview, setBulkPreview] = useState<any>(null);

  // Advanced Simulator (read-only)
  const [simItemId, setSimItemId] = useState('');
  const [simCustId, setSimCustId] = useState('');
  const [simQty, setSimQty] = useState('1');
  const [simProposedPl, setSimProposedPl] = useState('');
  const [simProposedDisc, setSimProposedDisc] = useState('');
  const [simProposedPromo, setSimProposedPromo] = useState('');
  const [simAdjMode, setSimAdjMode] = useState<'fixed_increase' | 'fixed_decrease' | 'percent_increase' | 'percent_decrease'>('fixed_increase');
  const [simAdjVal, setSimAdjVal] = useState('');
  const [simDate, setSimDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [simResult, setSimResult] = useState<Awaited<ReturnType<typeof advancedPricingApi.simulate>> | null>(null);

  // Impact Analysis
  const [impPlId, setImpPlId] = useState('');
  const [impSegId, setImpSegId] = useState('');
  const [impResult, setImpResult] = useState<Awaited<ReturnType<typeof advancedPricingApi.impactAnalysis>> | null>(null);

  // Analytics & Profitability
  const [anaFrom, setAnaFrom] = useState('');
  const [anaTo, setAnaTo] = useState('');
  const [anaResult, setAnaResult] = useState<Awaited<ReturnType<typeof advancedPricingApi.getAnalytics>>['analytics'] | null>(null);
  const [anaLoading, setAnaLoading] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sRes, pRes, rRes, aRes] = await Promise.all([
        advancedPricingApi.listSegments(true),
        advancedPricingApi.listPriceLists({ includeInactive: true, includeArchived: true }),
        advancedPricingApi.listRules(),
        advancedPricingApi.listApprovals(),
      ]);
      setSegments(sRes.segments);
      setPriceLists(pRes.priceLists);
      setRules(rRes.rules);
      setConflicts(rRes.conflicts);
      setApprovals(aRes.approvals);
      if (canAudit) {
        const logRes = await advancedPricingApi.listAudit({ limit: 60 });
        setAuditLogs(logRes.logs);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load pricing hub.');
    } finally {
      setLoading(false);
    }
  }, [canAudit]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const saveSegment = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const body = {
        name: segName.trim(),
        code: segCode.trim() || undefined,
        defaultDiscountPct: Number(segDisc) || 0,
        defaultTerms: segTerms.trim() || 'Net 30',
        defaultPriceListId: segDefPl ? Number(segDefPl) : null,
        effectiveFrom: segFrom || null,
        effectiveTo: segTo || null,
      };
      if (editingSeg) await advancedPricingApi.updateSegment(editingSeg.id, body);
      else await advancedPricingApi.createSegment(body);
      setSegModal(false);
      await loadAll();
      triggerShortcutNotice('Segment saved.', 'info');
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to save segment.', 'error');
    }
  };

  const runBulkSegmentAssign = async () => {
    if (!bulkSegTarget || bulkCustIds.length === 0) return;
    try {
      const r = await advancedPricingApi.bulkAssignSegment({
        customerIds: bulkCustIds,
        segmentId: Number(bulkSegTarget),
      });
      triggerShortcutNotice(`Assigned ${r.updated} customer(s) to ${r.segmentName}.`, 'info');
      setBulkCustIds([]);
      await loadAll();
      await refreshFinancialData('customers');
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Bulk assignment failed.', 'error');
    }
  };

  const savePriceList = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const body = {
        name: plName.trim(),
        code: plCode.trim() || undefined,
        segmentId: plSegId ? Number(plSegId) : null,
        effectiveFrom: plFrom || null,
        effectiveTo: plTo || null,
        priority: Number(plPriority) || 100,
        isDefault: plDefault,
      };
      if (editingPl) await advancedPricingApi.updatePriceList(editingPl.id, body);
      else await advancedPricingApi.createPriceList(body);
      setPlModal(false);
      await loadAll();
      triggerShortcutNotice('Price list saved.', 'info');
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to save price list.', 'error');
    }
  };

  const parseCsvRows = (text: string) => {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) return [];
    const headers = lines[0].split(',').map(h => h.trim());
    return lines.slice(1).map(line => {
      const cols = line.split(',').map(c => c.trim());
      const obj: any = {};
      headers.forEach((h, i) => {
        if (h === 'sku') obj.sku = cols[i];
        else if (h === 'rule_name') obj.ruleName = cols[i];
        else if (h === 'price_mode') obj.priceMode = cols[i];
        else if (h === 'value') obj.value = cols[i];
        else if (h === 'min_qty') obj.minQty = cols[i];
        else if (h === 'max_qty') obj.maxQty = cols[i];
      });
      return obj;
    });
  };

  const handleAddRule = async (e: React.FormEvent, isPromo: boolean) => {
    e.preventDefault();
    if (!rName.trim()) return;
    try {
      const res = await advancedPricingApi.createRule({
        name: rName.trim(),
        ruleType: isPromo ? (rCustId ? 'customer_promotional' : 'promotional') : rType,
        priceListId: rPlId ? Number(rPlId) : null,
        customerId: rCustId ? Number(rCustId) : null,
        itemId: rItemId ? Number(rItemId) : null,
        priceMode: rMode,
        ruleValue: Number(rVal) || 0,
        minQty: Number(rMinQty) || 1,
        maxQty: rMaxQty.trim() ? Number(rMaxQty) : null,
        stackingMode: rStack,
        isPromotional: isPromo,
        effectiveFrom: rFrom || null,
        effectiveTo: rTo || null,
        reason: rReason.trim() || undefined,
      });
      setRName('');
      setRReason('');
      if (res.approvalStatus === 'pending_approval') {
        triggerShortcutNotice('Rule routed to Approvals queue due to policy threshold.', 'warning');
      } else {
        triggerShortcutNotice('Pricing rule created.', 'info');
      }
      await loadAll();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to add rule.', 'error');
    }
  };

  const pendingApprovalsCount = approvals.filter(a => a.status === 'pending').length;

  if (loading) return <LoadingState label="Loading Segments & Price Lists..." rows={5} />;
  if (error) return <InlineAlert tone="error">{error}</InlineAlert>;

  const promoRules = rules.filter(r => r.isPromotional || r.ruleType === 'promotional' || r.ruleType === 'customer_promotional');
  const standardRules = rules.filter(r => !r.isPromotional && r.ruleType !== 'promotional' && r.ruleType !== 'customer_promotional');

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs<HubSection>
          ariaLabel="Segments and price lists sections"
          value={section}
          onChange={setSection}
          tabs={[
            { id: 'segments', label: 'Segments', badge: segments.length },
            { id: 'price_lists', label: 'Price Lists', badge: priceLists.filter(p => p.status !== 'archived').length },
            { id: 'rules', label: 'Prices & Tiers', badge: standardRules.length },
            { id: 'promotions', label: 'Auto-Promo Rules', badge: promoRules.length },
            ...(canBulk ? [{ id: 'bulk' as HubSection, label: 'Bulk Updates' }] : []),
            ...(canSim ? [{ id: 'simulator' as HubSection, label: 'Simulator' }] : []),
            { id: 'impact', label: 'Impact Analysis' },
            { id: 'analytics', label: 'Analytics' },
            { id: 'approvals', label: 'Approvals', badge: pendingApprovalsCount || undefined },
            ...(canAudit ? [{ id: 'audit' as HubSection, label: 'Audit History' }] : []),
          ]}
        />
        <Button variant="ghost" size="sm" onClick={() => void loadAll()}>
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
      </div>

      {conflicts.length > 0 && (
        <InlineAlert tone="warning">
          <div className="text-xs">
            <strong>{conflicts.length} rule conflict(s) detected:</strong> {conflicts[0].message}
          </div>
        </InlineAlert>
      )}

      {/* SEGMENTS */}
      {section === 'segments' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Customer Segments (Unlimited)</h3>
              <p className="text-xs text-slate-500">Initial 6 canonical segments plus any custom segments you add.</p>
            </div>
            {canSeg && (
              <Button variant="primary" size="sm" onClick={() => {
                setEditingSeg(null); setSegName(''); setSegCode(''); setSegDisc('0'); setSegTerms('Net 30'); setSegDefPl(''); setSegFrom(''); setSegTo(''); setSegModal(true);
              }}>
                <Plus className="mr-1 h-3.5 w-3.5" /> Add Segment
              </Button>
            )}
          </div>
          <DataTableShell>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-2 pr-3">Segment</th>
                  <th className="py-2 pr-3">Code</th>
                  <th className="py-2 pr-3 text-right">Default Disc.</th>
                  <th className="py-2 pr-3">Terms</th>
                  <th className="py-2 pr-3 text-right">Members</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                {segments.map(seg => (
                  <tr key={seg.id}>
                    <td className="py-2 pr-3 font-medium text-slate-900 dark:text-white">{seg.name}</td>
                    <td className="py-2 pr-3 font-mono text-[11px] text-slate-500">{seg.code}</td>
                    <td className="py-2 pr-3 text-right font-mono">{seg.defaultDiscountPct}%</td>
                    <td className="py-2 pr-3">{seg.defaultTerms}</td>
                    <td className="py-2 pr-3 text-right font-mono">{seg.customerCount ?? 0}</td>
                    <td className="py-2 pr-3"><StatusBadge tone={seg.isActive ? 'success' : 'neutral'}>{seg.isActive ? 'Active' : 'Inactive'}</StatusBadge></td>
                    <td className="py-2 text-right whitespace-nowrap">
                      {canSeg && (
                        <>
                          <Button variant="ghost" size="sm" onClick={() => {
                            setEditingSeg(seg); setSegName(seg.name); setSegCode(seg.code); setSegDisc(String(seg.defaultDiscountPct));
                            setSegTerms(seg.defaultTerms); setSegDefPl(seg.defaultPriceListId ? String(seg.defaultPriceListId) : '');
                            setSegFrom(seg.effectiveFrom || ''); setSegTo(seg.effectiveTo || ''); setSegModal(true);
                          }}>Edit</Button>
                          <button
                            type="button"
                            className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
                            onClick={async () => {
                              await advancedPricingApi.updateSegment(seg.id, { isActive: !seg.isActive });
                              await loadAll();
                            }}
                          >
                            <Power className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableShell>

          {canSeg && (
            <div className="rounded-lg border border-slate-200 p-3 dark:border-white/[0.08]">
              <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200">Bulk Customer Segment Assignment</h4>
              <div className="mt-2 flex flex-wrap items-end gap-3">
                <FormField label="Target Segment">
                  <select className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={bulkSegTarget} onChange={e => setBulkSegTarget(e.target.value)}>
                    <option value="">Select segment…</option>
                    {segments.filter(s => s.isActive).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </FormField>
                <div className="flex max-w-xl flex-wrap gap-2 text-xs">
                  {customers.slice(0, 20).map(c => {
                    const cid = Number(c.id);
                    const checked = bulkCustIds.includes(cid);
                    return (
                      <label key={c.id} className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 dark:border-white/[0.08]">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => setBulkCustIds(prev => checked ? prev.filter(x => x !== cid) : [...prev, cid])}
                        />
                        {c.companyName}
                      </label>
                    );
                  })}
                </div>
                <Button variant="secondary" size="sm" disabled={!bulkSegTarget || bulkCustIds.length === 0} onClick={runBulkSegmentAssign}>
                  Assign {bulkCustIds.length} Selected
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* PRICE LISTS */}
      {section === 'price_lists' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Price Lists</h3>
              <p className="text-xs text-slate-500">Create, duplicate, archive (preserving historical references), import/export CSV, and compare lists.</p>
            </div>
            {canPl && (
              <Button variant="primary" size="sm" onClick={() => {
                setEditingPl(null); setPlName(''); setPlCode(''); setPlSegId(''); setPlFrom(''); setPlTo(''); setPlPriority('100'); setPlDefault(false); setPlModal(true);
              }}>
                <Plus className="mr-1 h-3.5 w-3.5" /> New Price List
              </Button>
            )}
          </div>
          <DataTableShell>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-2 pr-3">Price List</th>
                  <th className="py-2 pr-3">Segment</th>
                  <th className="py-2 pr-3">Effective Window</th>
                  <th className="py-2 pr-3 text-right">Rules</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                {priceLists.map(pl => (
                  <tr key={pl.id}>
                    <td className="py-2 pr-3">
                      <div className="font-medium text-slate-900 dark:text-white">{pl.name} {pl.isDefault && <span className="text-[10px] text-teal-700">(Default)</span>}</div>
                      <div className="font-mono text-[10px] text-slate-400">{pl.code}</div>
                    </td>
                    <td className="py-2 pr-3">{pl.segmentName || '—'}</td>
                    <td className="py-2 pr-3 font-mono text-[11px] text-slate-500">{pl.effectiveFrom || pl.effectiveTo ? `${pl.effectiveFrom || '…'} → ${pl.effectiveTo || '∞'}` : 'Always active'}</td>
                    <td className="py-2 pr-3 text-right font-mono">{pl.ruleCount ?? 0}</td>
                    <td className="py-2 pr-3">
                      <StatusBadge tone={pl.status === 'active' ? 'success' : pl.status === 'archived' ? 'warning' : 'neutral'}>
                        {pl.status}
                      </StatusBadge>
                    </td>
                    <td className="py-2 text-right whitespace-nowrap space-x-1">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await advancedPricingApi.exportPriceListCsv(pl.id, pl.code);
                          } catch (err: any) {
                            triggerShortcutNotice(err?.message || 'Failed to export price list CSV', 'error');
                          }
                        }}
                        className="inline-flex items-center p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
                        title="Export CSV"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                      {canBulk && pl.status !== 'archived' && (
                        <button type="button" title="Import CSV" onClick={() => { setImportPlId(pl.id); setImportPreview(null); }} className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white">
                          <Upload className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {canPl && (
                        <>
                          <button type="button" title="Duplicate price list" onClick={async () => {
                            await advancedPricingApi.duplicatePriceList(pl.id, {});
                            await loadAll();
                            triggerShortcutNotice('Price list duplicated as inactive draft.', 'info');
                          }} className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white">
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                          {pl.status !== 'archived' && (
                            <>
                              <Button variant="ghost" size="sm" onClick={() => {
                                setEditingPl(pl); setPlName(pl.name); setPlCode(pl.code); setPlSegId(pl.segmentId ? String(pl.segmentId) : '');
                                setPlFrom(pl.effectiveFrom || ''); setPlTo(pl.effectiveTo || ''); setPlPriority(String(pl.priority)); setPlDefault(pl.isDefault); setPlModal(true);
                              }}>Edit</Button>
                              {!pl.isDefault && (
                                <button type="button" title="Archive price list" onClick={async () => {
                                  const ok = await appDialog.confirm({
                                    title: `Archive "${pl.name}"?`,
                                    message: 'Archived lists stay read-only to preserve historical references.',
                                    tone: 'amber',
                                    confirmLabel: 'Archive',
                                  });
                                  if (!ok) return;
                                  await advancedPricingApi.archivePriceList(pl.id);
                                  await loadAll();
                                }} className="p-1 text-slate-500 hover:text-amber-600">
                                  <Archive className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableShell>

          {/* Price List Comparison */}
          <div className="rounded-lg border border-slate-200 p-4 dark:border-white/[0.08]">
            <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200">Compare Price Lists</h4>
            <div className="mt-2 flex flex-wrap items-end gap-3">
              <FormField label="Left List">
                <select className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={cmpLeft} onChange={e => setCmpLeft(e.target.value)}>
                  <option value="">Select…</option>
                  {priceLists.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </FormField>
              <FormField label="Right List">
                <select className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={cmpRight} onChange={e => setCmpRight(e.target.value)}>
                  <option value="">Select…</option>
                  {priceLists.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </FormField>
              <Button variant="secondary" size="sm" disabled={!cmpLeft || !cmpRight} onClick={async () => {
                const res = await advancedPricingApi.comparePriceLists(Number(cmpLeft), Number(cmpRight));
                setCmpResult(res);
              }}>
                Compare
              </Button>
            </div>
            {cmpResult && (
              <DataTableShell className="mt-3">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[10px] font-semibold uppercase text-slate-500">
                      <th className="py-1.5 pr-3">Item</th>
                      <th className="py-1.5 pr-3 text-right">Standard</th>
                      <th className="py-1.5 pr-3 text-right">Left Price (Margin)</th>
                      <th className="py-1.5 pr-3 text-right">Right Price (Margin)</th>
                      <th className="py-1.5 text-right">Delta</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                    {cmpResult.rows.map(row => (
                      <tr key={row.itemId}>
                        <td className="py-1.5 pr-3 font-medium">{row.name}</td>
                        <td className="py-1.5 pr-3 text-right font-mono">{currency} {row.standardPrice.toLocaleString()}</td>
                        <td className="py-1.5 pr-3 text-right font-mono">{currency} {row.leftPrice.toLocaleString()} ({row.leftMarginPct.toFixed(1)}%)</td>
                        <td className="py-1.5 pr-3 text-right font-mono">{currency} {row.rightPrice.toLocaleString()} ({row.rightMarginPct.toFixed(1)}%)</td>
                        <td className="py-1.5 text-right font-mono">{row.delta >= 0 ? '+' : ''}{row.delta.toLocaleString()} ({row.deltaPct.toFixed(1)}%)</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableShell>
            )}
          </div>
        </div>
      )}

      {/* PRICES & TIERS / AUTO-PROMO RULES */}
      {(section === 'rules' || section === 'promotions') && (
        <div className="space-y-4">
          {section === 'promotions' && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600 dark:border-white/[0.08] dark:bg-white/[0.02] dark:text-slate-300">
              <span>
                <strong className="font-semibold text-slate-900 dark:text-white">Automatic Pricing Rules (no code required):</strong>{' '}
                Evaluated silently by the 7-tier pricing engine (Tiers 3 &amp; 5). For coupon codes, BOGO, and bundle offers entered at POS, use Operations Hub.
              </span>
              <Button variant="secondary" size="sm" onClick={() => setCurrentView('promotions')}>
                Open Promo Codes &amp; Offers
              </Button>
            </div>
          )}
          <DataTableShell>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-2 pr-3">Name</th>
                  <th className="py-2 pr-3">Class</th>
                  <th className="py-2 pr-3">Type</th>
                  <th className="py-2 pr-3">Scope</th>
                  <th className="py-2 pr-3">Qty</th>
                  <th className="py-2 pr-3 text-right">Value</th>
                  <th className="py-2 pr-3">Dates</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                {(section === 'promotions' ? promoRules : standardRules).map(r => (
                  <tr key={r.id}>
                    <td className="py-2 pr-3 font-medium text-slate-900 dark:text-white">{r.name}</td>
                    <td className="py-2 pr-3">
                      <StatusBadge
                        tone={
                          r.ruleClass === 'price_adjustment'
                            ? 'info'
                            : r.ruleClass === 'discount'
                            ? 'warning'
                            : 'neutral'
                        }
                      >
                        {r.ruleClass === 'price_adjustment'
                          ? 'Adjustment'
                          : r.ruleClass === 'discount'
                          ? 'Discount'
                          : 'Base Rate'}
                      </StatusBadge>
                    </td>
                    <td className="py-2 pr-3">{r.ruleType}</td>
                    <td className="py-2 pr-3 text-slate-500">
                      {[r.customerName, r.priceListName, r.itemName || 'All items'].filter(Boolean).join(' · ')}
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px]">{r.minQty}{r.maxQty ? `–${r.maxQty}` : '+'}</td>
                    <td className="py-2 pr-3 text-right font-mono font-medium">
                      {r.priceMode === 'fixed_price'
                        ? `${currency} ${r.ruleValue.toLocaleString()}`
                        : r.priceMode === 'fixed_discount'
                        ? `-${currency} ${r.ruleValue.toLocaleString()}`
                        : r.priceMode === 'fixed_increase'
                        ? `+${currency} ${r.ruleValue.toLocaleString()}`
                        : r.priceMode === 'fixed_decrease'
                        ? `-${currency} ${r.ruleValue.toLocaleString()}`
                        : r.priceMode === 'percent_discount' || r.priceMode === 'percent_decrease'
                        ? `-${r.ruleValue}%`
                        : `+${r.ruleValue}%`}
                    </td>
                    <td className="py-2 pr-3 font-mono text-[10px] text-slate-500">{r.effectiveFrom || r.effectiveTo ? `${r.effectiveFrom || '…'} → ${r.effectiveTo || '∞'}` : 'Open'}</td>
                    <td className="py-2 pr-3">
                      <StatusBadge tone={r.approvalStatus === 'pending_approval' ? 'warning' : r.isActive && r.status === 'active' ? 'success' : 'neutral'}>
                        {r.approvalStatus === 'pending_approval' ? 'Pending' : r.status}
                      </StatusBadge>
                    </td>
                    <td className="py-2 text-right">
                      <button type="button" className="p-1 text-slate-500 hover:text-slate-900" onClick={async () => {
                        await advancedPricingApi.updateRule(r.id, { isActive: !r.isActive });
                        await loadAll();
                      }}>
                        <Power className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableShell>

          <form onSubmit={e => handleAddRule(e, section === 'promotions')} className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 p-4 dark:border-white/[0.08] md:grid-cols-6">
            <div className="md:col-span-2">
              <FormField label={section === 'promotions' ? 'Auto-Promo Rule Name' : 'Rule Name'} required>
                <Input value={rName} onChange={e => setRName(e.target.value)} placeholder={section === 'promotions' ? 'e.g. Back to School Auto 10% Off' : 'e.g. Bulk A4 50+ Tier'} required />
              </FormField>
            </div>
            {section === 'rules' && (
              <FormField label="Type">
                <select className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={rType} onChange={e => setRType(e.target.value as any)}>
                  <option value="customer_tier">Price List / Segment</option>
                  <option value="volume_discount">Quantity Tier</option>
                  <option value="customer_specific">Negotiated Rate</option>
                  <option value="contract_specific">Contract-Specific</option>
                  <option value="product_pricing">Product Price</option>
                  <option value="service_pricing">Service Price</option>
                </select>
              </FormField>
            )}
            <FormField label="Price List">
              <select className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={rPlId} onChange={e => setRPlId(e.target.value)}>
                <option value="">Any list</option>
                {priceLists.filter(p => p.status !== 'archived').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </FormField>
            <FormField label="Customer">
              <select className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={rCustId} onChange={e => setRCustId(e.target.value)}>
                <option value="">All customers</option>
                {customers.map(c => <option key={c.id} value={c.id}>{c.companyName}</option>)}
              </select>
            </FormField>
            <FormField label="Product / Service">
              <select className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={rItemId} onChange={e => setRItemId(e.target.value)}>
                <option value="">All items</option>
                {inventoryItems.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
              </select>
            </FormField>
            <FormField label="Mode">
              <select className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={rMode} onChange={e => setRMode(e.target.value as any)}>
                <optgroup label="Discounts">
                  <option value="percent_discount">% Discount</option>
                  <option value="fixed_discount">Fixed Discount ({currency})</option>
                </optgroup>
                <optgroup label="Selling-Price Adjustments">
                  <option value="fixed_increase">Fixed Increase (+{currency})</option>
                  <option value="fixed_decrease">Fixed Decrease (-{currency})</option>
                  <option value="percent_increase">% Increase (+%)</option>
                  <option value="percent_decrease">% Decrease (-%)</option>
                </optgroup>
                <optgroup label="Base Rates">
                  <option value="fixed_price">Fixed Selling Price</option>
                  <option value="markup_override">Cost + Markup %</option>
                </optgroup>
              </select>
            </FormField>
            <FormField label="Value"><Input type="number" step="0.01" value={rVal} onChange={e => setRVal(e.target.value)} /></FormField>
            <FormField label="Min Qty"><Input type="number" min={1} value={rMinQty} onChange={e => setRMinQty(e.target.value)} /></FormField>
            <FormField label="Max Qty"><Input type="number" min={1} value={rMaxQty} onChange={e => setRMaxQty(e.target.value)} placeholder="∞" /></FormField>
            <FormField label="Stacking">
              <select className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={rStack} onChange={e => setRStack(e.target.value as any)}>
                <option value="exclusive">Exclusive</option>
                <option value="stackable">Stackable</option>
                <option value="best_price">Best price</option>
              </select>
            </FormField>
            <FormField label="Start Date"><Input type="date" value={rFrom} onChange={e => setRFrom(e.target.value)} /></FormField>
            <FormField label="Expiry Date"><Input type="date" value={rTo} onChange={e => setRTo(e.target.value)} /></FormField>
            <div className="md:col-span-2"><FormField label="Reason"><Input value={rReason} onChange={e => setRReason(e.target.value)} placeholder="Optional business reason" /></FormField></div>
            <div className="flex items-end"><Button type="submit" variant="primary" size="sm"><Plus className="mr-1 h-3.5 w-3.5" /> Add</Button></div>
          </form>
        </div>
      )}

      {/* BULK PRICE UPDATES */}
      {section === 'bulk' && canBulk && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 p-4 dark:border-white/[0.08] md:grid-cols-5">
            <FormField label="Scope">
              <select className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={bulkScope} onChange={e => setBulkScope(e.target.value as any)}>
                <option value="price_list">Price List Fixed Prices</option>
                <option value="category">Item Category</option>
              </select>
            </FormField>
            {bulkScope === 'price_list' ? (
              <FormField label="Price List">
                <select className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={bulkPlId} onChange={e => setBulkPlId(e.target.value)}>
                  <option value="">Select list…</option>
                  {priceLists.filter(p => p.status !== 'archived').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </FormField>
            ) : (
              <FormField label="Category Name"><Input value={bulkCategory} onChange={e => setBulkCategory(e.target.value)} placeholder="e.g. Stationery" /></FormField>
            )}
            <FormField label="Adjustment Type">
              <select className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={bulkAdjType} onChange={e => setBulkAdjType(e.target.value as any)}>
                <option value="percent">Percentage (%)</option>
                <option value="fixed">Fixed Amount ({currency})</option>
              </select>
            </FormField>
            <FormField label="Adjustment Value"><Input type="number" step="0.01" value={bulkAdjVal} onChange={e => setBulkAdjVal(e.target.value)} /></FormField>
            <div className="flex items-end">
              <Button variant="secondary" size="sm" onClick={async () => {
                try {
                  const res = await advancedPricingApi.previewBulkUpdate({
                    scope: bulkScope,
                    priceListId: bulkPlId ? Number(bulkPlId) : null,
                    category: bulkCategory || null,
                    adjustmentType: bulkAdjType,
                    adjustmentValue: Number(bulkAdjVal) || 0,
                    reason: bulkReason,
                  });
                  setBulkPreview(res);
                } catch (err: any) {
                  triggerShortcutNotice(err?.message || 'Preview failed.', 'error');
                }
              }}>
                Preview Changes
              </Button>
            </div>
          </div>

          {bulkPreview && (
            <div className="space-y-3">
              <InlineAlert tone={bulkPreview.blockedCount > 0 ? 'error' : 'info'}>
                {bulkPreview.totalRows} row(s) affected · {bulkPreview.blockedCount} blocked below cost. Execution is atomic.
              </InlineAlert>
              <DataTableShell>
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[10px] font-semibold uppercase text-slate-500">
                      <th className="py-2 pr-3">Item / Rule</th>
                      <th className="py-2 pr-3 text-right">Current</th>
                      <th className="py-2 pr-3 text-right">Proposed</th>
                      <th className="py-2 pr-3 text-right">Margin Before → After</th>
                      <th className="py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                    {bulkPreview.items.map((it: any) => (
                      <tr key={`${it.targetType}-${it.targetId}`}>
                        <td className="py-2 pr-3 font-medium">{it.name}</td>
                        <td className="py-2 pr-3 text-right font-mono">{currency} {it.currentPrice.toLocaleString()}</td>
                        <td className="py-2 pr-3 text-right font-mono">{currency} {it.newPrice.toLocaleString()}</td>
                        <td className="py-2 pr-3 text-right font-mono">{it.marginBeforePct.toFixed(1)}% → {it.marginAfterPct.toFixed(1)}%</td>
                        <td className="py-2">{it.blocked ? <StatusBadge tone="danger">Blocked</StatusBadge> : <StatusBadge tone="success">OK</StatusBadge>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableShell>
              <div className="flex items-end gap-3">
                <FormField label="Reason for Bulk Update"><Input value={bulkReason} onChange={e => setBulkReason(e.target.value)} placeholder="e.g. Paper cost index update Q2" /></FormField>
                <Button variant="primary" size="sm" disabled={bulkPreview.blockedCount > 0 || bulkPreview.totalRows === 0} onClick={async () => {
                  const ok = await appDialog.confirm({
                    title: 'Execute atomic bulk price update?',
                    message: `Update ${bulkPreview.totalRows} price(s)? All changes are logged to the immutable pricing audit trail.`,
                    confirmLabel: 'Confirm & Update',
                  });
                  if (!ok) return;
                  try {
                    const exec = await advancedPricingApi.executeBulkUpdate({
                      scope: bulkScope,
                      priceListId: bulkPlId ? Number(bulkPlId) : null,
                      category: bulkCategory || null,
                      adjustmentType: bulkAdjType,
                      adjustmentValue: Number(bulkAdjVal) || 0,
                      reason: bulkReason,
                    });
                    triggerShortcutNotice(`Updated ${exec.updatedCount} price(s) atomically.`, 'info');
                    setBulkPreview(null);
                    await loadAll();
                  } catch (err: any) {
                    triggerShortcutNotice(err?.message || 'Bulk update failed.', 'error');
                  }
                }}>
                  Confirm Atomic Execute
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ADVANCED SIMULATOR (READ-ONLY) */}
      {section === 'simulator' && canSim && (
        <div className="space-y-4">
          <form onSubmit={async e => {
            e.preventDefault();
            if (!simItemId) return;
            try {
              const out = await advancedPricingApi.simulate({
                itemId: Number(simItemId),
                customerId: simCustId ? Number(simCustId) : null,
                quantity: Math.max(1, Number(simQty) || 1),
                asOfDate: simDate,
                proposedPriceListId: simProposedPl ? Number(simProposedPl) : null,
                proposedRule: simProposedDisc ? { name: 'Proposed Negotiated Discount', priceMode: 'percent_discount', ruleValue: Number(simProposedDisc) } : null,
                proposedPromo: simProposedPromo ? { name: 'Proposed Promo', priceMode: 'percent_discount', ruleValue: Number(simProposedPromo), stackingMode: 'stackable' } : null,
                proposedAdjustment: simAdjVal ? { name: 'Proposed Price Adjustment', priceMode: simAdjMode, ruleValue: Number(simAdjVal) } : null,
              });
              setSimResult(out);
            } catch (err: any) {
              triggerShortcutNotice(err?.message || 'Simulation failed.', 'error');
            }
          }} className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 p-4 dark:border-white/[0.08] md:grid-cols-6">
            <div className="md:col-span-2">
              <FormField label="Product / Service" required>
                <select className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={simItemId} onChange={e => setSimItemId(e.target.value)}>
                  <option value="">Select item…</option>
                  {inventoryItems.map(i => <option key={i.id} value={i.id}>{i.name} ({currency} {i.salesPrice})</option>)}
                </select>
              </FormField>
            </div>
            <FormField label="Customer">
              <select className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={simCustId} onChange={e => setSimCustId(e.target.value)}>
                <option value="">Walk-in</option>
                {customers.map(c => <option key={c.id} value={c.id}>{c.companyName}</option>)}
              </select>
            </FormField>
            <FormField label="Quantity"><Input type="number" min={1} value={simQty} onChange={e => setSimQty(e.target.value)} /></FormField>
            <FormField label="Proposed Price List">
              <select className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={simProposedPl} onChange={e => setSimProposedPl(e.target.value)}>
                <option value="">Current</option>
                {priceLists.filter(p => p.status !== 'archived').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </FormField>
            <FormField label="As-of Date"><Input type="date" value={simDate} onChange={e => setSimDate(e.target.value)} /></FormField>
            <FormField label="Proposed Negotiated Disc %"><Input type="number" step="0.5" min={0} max={100} value={simProposedDisc} onChange={e => setSimProposedDisc(e.target.value)} placeholder="Optional" /></FormField>
            <FormField label="Proposed Promo Disc %"><Input type="number" step="0.5" min={0} max={100} value={simProposedPromo} onChange={e => setSimProposedPromo(e.target.value)} placeholder="Optional" /></FormField>
            <FormField label="Proposed Adj. Mode">
              <select className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={simAdjMode} onChange={e => setSimAdjMode(e.target.value as any)}>
                <option value="fixed_increase">Fixed Increase (+{currency})</option>
                <option value="fixed_decrease">Fixed Decrease (-{currency})</option>
                <option value="percent_increase">% Increase (+%)</option>
                <option value="percent_decrease">% Decrease (-%)</option>
              </select>
            </FormField>
            <FormField label="Proposed Adj. Value"><Input type="number" step="0.01" min={0} value={simAdjVal} onChange={e => setSimAdjVal(e.target.value)} placeholder="Optional" /></FormField>
            <div className="flex items-end"><Button type="submit" variant="primary" size="sm" disabled={!simItemId}><Calculator className="mr-1 h-3.5 w-3.5" /> Simulate (Read-Only)</Button></div>
          </form>

          {simResult && (
            <div className="space-y-3">
              <InlineAlert tone="info">
                Variance: <strong>{simResult.comparison.priceDelta >= 0 ? '+' : ''}{currency} {simResult.comparison.priceDelta.toLocaleString(undefined, { minimumFractionDigits: 2 })}</strong> ({simResult.comparison.priceDeltaPct.toFixed(2)}%) · Line Total Δ: {simResult.comparison.lineTotalDelta >= 0 ? '+' : ''}{currency} {simResult.comparison.lineTotalDelta.toLocaleString()} · Margin Δ: {simResult.comparison.grossMarginDeltaPct >= 0 ? '+' : ''}{simResult.comparison.grossMarginDeltaPct.toFixed(2)}%
              </InlineAlert>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {([['Current Resolved Price', simResult.current], ['Proposed Simulated Price', simResult.proposed]] as const).map(([title, res]) => (
                  <div key={title} className="rounded-lg border border-slate-200 p-4 dark:border-white/[0.08]">
                    <div className="text-xs font-semibold text-slate-500">{title}</div>
                    <div className="mt-1 font-mono text-2xl font-bold text-slate-900 dark:text-white">
                      {currency} {res.resolvedPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                      <div>Standard Price: <span className="font-mono">{currency} {res.listPrice.toLocaleString()}</span></div>
                      <div>Adjusted Base: <span className="font-mono">{currency} {(res.adjustedBasePrice ?? res.listPrice).toLocaleString()}</span></div>
                      <div>Adjustments: <span className="font-mono">{(res.adjustmentAmount ?? 0) >= 0 ? '+' : ''}{currency} {(res.adjustmentAmount ?? 0).toLocaleString()}</span></div>
                      <div>Discounts: <span className="font-mono">-{currency} {res.discountAmount.toLocaleString()} ({res.discountPct.toFixed(1)}%)</span></div>
                      <div>Authoritative Cost: <span className="font-mono">{currency} {res.unitCost.toLocaleString()}</span>{res.costMethod ? ` (${res.costMethod})` : ''}</div>
                      <div>Gross Profit: <span className="font-mono">{currency} {res.grossProfit.toLocaleString()}</span></div>
                      <div>Gross Margin: <strong>{res.grossMarginPct.toFixed(2)}%</strong></div>
                      <div>Markup: <span className="font-mono">{res.markupPct.toFixed(2)}%</span></div>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <StatusBadge tone="neutral">Tier {res.precedenceLevel}: {res.appliedRuleName || res.appliedSource}</StatusBadge>
                      {res.approvalRequired && <StatusBadge tone="warning">Approval Required</StatusBadge>}
                      {res.floorApplied && <StatusBadge tone="warning">Floor Applied</StatusBadge>}
                      {res.belowCost && <StatusBadge tone="danger">Below Cost</StatusBadge>}
                    </div>
                    <p className="mt-2 text-[11px] text-slate-500">{res.explanation.winningReason}</p>
                    {res.stackingSteps.length > 0 && (
                      <ul className="mt-2 list-disc pl-4 text-[10px] text-slate-500 space-y-0.5">
                        {res.stackingSteps.map((step, idx) => <li key={idx}>{step}</li>)}
                      </ul>
                    )}
                    {res.approvalReasons.length > 0 && (
                      <div className="mt-2 rounded bg-amber-50 p-2 text-[10px] text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
                        Approval triggers: {res.approvalReasons.join('; ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* IMPACT ANALYSIS */}
      {section === 'impact' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 p-4 dark:border-white/[0.08]">
            <FormField label="Price List">
              <select className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={impPlId} onChange={e => setImpPlId(e.target.value)}>
                <option value="">All price lists</option>
                {priceLists.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </FormField>
            <FormField label="Segment">
              <select className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={impSegId} onChange={e => setImpSegId(e.target.value)}>
                <option value="">All segments</option>
                {segments.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </FormField>
            <Button variant="primary" size="sm" onClick={async () => {
              const out = await advancedPricingApi.impactAnalysis({
                priceListId: impPlId ? Number(impPlId) : null,
                segmentId: impSegId ? Number(impSegId) : null,
              });
              setImpResult(out);
            }}>
              <FileWarning className="mr-1 h-3.5 w-3.5" /> Run Impact Analysis
            </Button>
          </div>
          {impResult && (
            <div className="space-y-3">
              <InlineAlert tone="info">{impResult.note}</InlineAlert>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {[
                  ['Affected Customers', impResult.summary.affectedCustomers],
                  ['Affected Items', impResult.summary.affectedItems],
                  ['Pending Quotations', impResult.summary.pendingQuotations],
                  ['Active Sales Orders', impResult.summary.pendingSalesOrders],
                  ['Active Negotiated Rates', impResult.summary.activeNegotiatedRates],
                  ['Active Contracts', impResult.summary.activePrintingContracts],
                  ['Upcoming Promotions', impResult.summary.upcomingPromotions],
                ].map(([label, val]) => (
                  <div key={String(label)} className="rounded-lg border border-slate-200 p-3 dark:border-white/[0.08]">
                    <div className="text-[11px] text-slate-500">{label}</div>
                    <div className="mt-0.5 font-mono text-xl font-bold text-slate-900 dark:text-white">{val}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ANALYTICS & PROFITABILITY */}
      {section === 'analytics' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 p-4 dark:border-white/[0.08]">
            <FormField label="Date From"><Input type="date" value={anaFrom} onChange={e => setAnaFrom(e.target.value)} /></FormField>
            <FormField label="Date To"><Input type="date" value={anaTo} onChange={e => setAnaTo(e.target.value)} /></FormField>
            <Button
              variant="primary"
              size="sm"
              loading={anaLoading}
              onClick={async () => {
                setAnaLoading(true);
                try {
                  const res = await advancedPricingApi.getAnalytics({
                    dateFrom: anaFrom || null,
                    dateTo: anaTo || null,
                  });
                  setAnaResult(res.analytics);
                } catch (err: any) {
                  triggerShortcutNotice(err?.message || 'Failed to load pricing analytics.', 'error');
                } finally {
                  setAnaLoading(false);
                }
              }}
            >
              Load Analytics
            </Button>
          </div>
          {anaResult && (
            <div className="space-y-4">
              {anaResult.dataCompleteness.incompleteHistoricalLines > 0 && (
                <InlineAlert tone="warning">{anaResult.dataCompleteness.note}</InlineAlert>
              )}
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {[
                  ['Gross Sales (Before Disc.)', `${currency} ${anaResult.totals.grossSalesBeforeDiscounts.toLocaleString()}`],
                  ['Total Discounts', `${currency} ${anaResult.totals.totalDiscounts.toLocaleString()}`],
                  ['Net Sales', `${currency} ${anaResult.totals.netSalesAfterDiscounts.toLocaleString()}`],
                  ['COGS / Services Cost', `${currency} ${anaResult.totals.costOfGoodsAndServices.toLocaleString()}`],
                  ['Gross Profit', `${currency} ${anaResult.totals.grossProfit.toLocaleString()}`],
                  ['Gross Margin %', anaResult.totals.grossMarginPct !== null ? `${anaResult.totals.grossMarginPct.toFixed(2)}%` : 'N/A'],
                  ['Below-Min-Margin Lines', String(anaResult.totals.belowMinMarginTransactions)],
                  ['Price Adjustments (+/-)', `+${anaResult.adjustmentsSummary.increasesCount} / -${anaResult.adjustmentsSummary.decreasesCount}`],
                ].map(([label, val]) => (
                  <div key={String(label)} className="rounded-lg border border-slate-200 p-3 dark:border-white/[0.08]">
                    <div className="text-[11px] text-slate-500">{label}</div>
                    <div className="mt-0.5 font-mono text-lg font-bold text-slate-900 dark:text-white">{val}</div>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <DataTableShell>
                  <div className="px-3 pt-2 text-[11px] font-semibold uppercase text-slate-500">By Pricing Source</div>
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[10px] font-semibold uppercase text-slate-500">
                        <th className="py-2 pr-3">Source</th>
                        <th className="py-2 pr-3 text-right">Lines</th>
                        <th className="py-2 pr-3 text-right">Discounts</th>
                        <th className="py-2 text-right">Net Sales</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                      {anaResult.byRuleSource.map(s => (
                        <tr key={s.appliedSource}>
                          <td className="py-1.5 pr-3 font-medium">
                            {s.appliedSource === 'snapshot_unavailable' ? (
                              <StatusBadge tone="neutral">Snapshot Unavailable</StatusBadge>
                            ) : s.appliedSource}
                          </td>
                          <td className="py-1.5 pr-3 text-right font-mono">{s.lineCount}</td>
                          <td className="py-1.5 pr-3 text-right font-mono">{currency} {s.totalDiscounts.toLocaleString()}</td>
                          <td className="py-1.5 text-right font-mono">{currency} {s.netSales.toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>
                <DataTableShell>
                  <div className="px-3 pt-2 text-[11px] font-semibold uppercase text-slate-500">By Segment</div>
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[10px] font-semibold uppercase text-slate-500">
                        <th className="py-2 pr-3">Segment</th>
                        <th className="py-2 pr-3 text-right">Lines</th>
                        <th className="py-2 pr-3 text-right">Discounts</th>
                        <th className="py-2 text-right">Net Sales</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                      {anaResult.bySegment.map(s => (
                        <tr key={s.segmentName}>
                          <td className="py-1.5 pr-3 font-medium">{s.segmentName}</td>
                          <td className="py-1.5 pr-3 text-right font-mono">{s.lineCount}</td>
                          <td className="py-1.5 pr-3 text-right font-mono">{currency} {s.totalDiscounts.toLocaleString()}</td>
                          <td className="py-1.5 text-right font-mono">{currency} {s.netSales.toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>
              </div>
              <div className="flex flex-wrap gap-3 text-xs text-slate-600 dark:text-slate-300">
                <span>Approvals — Pending: <strong>{anaResult.approvalsSummary.pending}</strong></span>
                <span>Approved: <strong>{anaResult.approvalsSummary.approved}</strong></span>
                <span>Rejected: <strong>{anaResult.approvalsSummary.rejected}</strong></span>
                <span>Net Adj. Delta: <strong className="font-mono">{currency} {anaResult.adjustmentsSummary.netAdjustmentDelta.toLocaleString()}</strong></span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* APPROVALS QUEUE (MAKER-CHECKER) */}
      {section === 'approvals' && (
        <div className="space-y-3">
          {approvals.length === 0 ? (
            <EmptyState title="No pricing approvals pending" description="Rules breaching discount, margin, or below-cost thresholds appear here for review." />
          ) : (
            <DataTableShell>
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[10px] font-semibold uppercase text-slate-500">
                    <th className="py-2 pr-3">Rule / Exception</th>
                    <th className="py-2 pr-3">Requested By</th>
                    <th className="py-2 pr-3">Reason</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 text-right">Decision</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                  {approvals.map(a => (
                    <tr key={a.id}>
                      <td className="py-2 pr-3 font-medium">{a.payload_json?.name || `${a.action_type} #${a.entity_id}`}</td>
                      <td className="py-2 pr-3">{a.requested_by_name || `#${a.requested_by}`}</td>
                      <td className="py-2 pr-3 text-slate-500">{a.payload_json?.reason || a.decision_note || '—'}</td>
                      <td className="py-2 pr-3">
                        <StatusBadge tone={a.status === 'approved' ? 'success' : a.status === 'rejected' ? 'danger' : 'warning'}>
                          {a.status}
                        </StatusBadge>
                      </td>
                      <td className="py-2 text-right whitespace-nowrap space-x-1">
                        {a.status === 'pending' && canApprove && (
                          <>
                            <Button variant="secondary" size="sm" onClick={async () => {
                              try {
                                await advancedPricingApi.decideApproval(a.id, 'approve', 'Approved via Pricing Hub');
                                await loadAll();
                                triggerShortcutNotice('Pricing request approved.', 'info');
                              } catch (err: any) {
                                triggerShortcutNotice(err?.message || 'Approval blocked (check maker-checker).', 'error');
                              }
                            }}>
                              <Check className="mr-1 h-3 w-3" /> Approve
                            </Button>
                            <Button variant="ghost" size="sm" onClick={async () => {
                              try {
                                await advancedPricingApi.decideApproval(a.id, 'reject', 'Rejected via Pricing Hub');
                                await loadAll();
                              } catch (err: any) {
                                triggerShortcutNotice(err?.message || 'Rejection failed.', 'error');
                              }
                            }}>
                              <X className="mr-1 h-3 w-3" /> Reject
                            </Button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableShell>
          )}
        </div>
      )}

      {/* IMMUTABLE AUDIT HISTORY */}
      {section === 'audit' && canAudit && (
        <DataTableShell>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[10px] font-semibold uppercase text-slate-500">
                <th className="py-2 pr-3">Timestamp</th>
                <th className="py-2 pr-3">Event</th>
                <th className="py-2 pr-3 text-right">Prev → New</th>
                <th className="py-2 pr-3 text-right">Margin</th>
                <th className="py-2 pr-3">Initiator / Approver</th>
                <th className="py-2">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
              {auditLogs.map(log => (
                <tr key={log.id}>
                  <td className="py-2 pr-3 font-mono text-[10px] text-slate-500">{log.createdAt.slice(0, 16).replace('T', ' ')}</td>
                  <td className="py-2 pr-3 font-medium">{log.eventType}</td>
                  <td className="py-2 pr-3 text-right font-mono text-[11px]">
                    {log.previousPrice != null ? `${currency} ${log.previousPrice.toLocaleString()}` : '—'} → {log.newPrice != null ? `${currency} ${log.newPrice.toLocaleString()}` : '—'}
                  </td>
                  <td className="py-2 pr-3 text-right font-mono text-[11px]">
                    {log.marginAfterPct != null ? `${log.marginAfterPct.toFixed(1)}%` : '—'}
                  </td>
                  <td className="py-2 pr-3">{log.initiatedByName || '—'}{log.approvedByName ? ` / ${log.approvedByName}` : ''}</td>
                  <td className="py-2 text-slate-500">{log.reason || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </DataTableShell>
      )}

      {/* Segment Modal */}
      <ModalShell open={segModal} onClose={() => setSegModal(false)} size="md">
        <form id="hub-seg-form" onSubmit={saveSegment}>
          <ModalHeader title={editingSeg ? 'Edit Segment' : 'Add Segment'} onClose={() => setSegModal(false)} />
          <ModalBody className="space-y-3">
            <FormField label="Name" required><Input value={segName} onChange={e => setSegName(e.target.value)} required /></FormField>
            {!editingSeg && <FormField label="Code"><Input value={segCode} onChange={e => setSegCode(e.target.value)} placeholder="Auto-generated" /></FormField>}
            <div className="grid grid-cols-2 gap-3">
              <FormField label="Default Discount %"><Input type="number" min={0} max={100} step="0.1" value={segDisc} onChange={e => setSegDisc(e.target.value)} /></FormField>
              <FormField label="Default Terms"><Input value={segTerms} onChange={e => setSegTerms(e.target.value)} /></FormField>
            </div>
            <FormField label="Default Price List">
              <select className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={segDefPl} onChange={e => setSegDefPl(e.target.value)}>
                <option value="">None</option>
                {priceLists.filter(p => p.status !== 'archived').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </FormField>
            <div className="grid grid-cols-2 gap-3">
              <FormField label="Effective From"><Input type="date" value={segFrom} onChange={e => setSegFrom(e.target.value)} /></FormField>
              <FormField label="Effective To"><Input type="date" value={segTo} onChange={e => setSegTo(e.target.value)} /></FormField>
            </div>
          </ModalBody>
          <ModalFooter onCancel={() => setSegModal(false)} form="hub-seg-form" submitLabel="Save Segment" />
        </form>
      </ModalShell>

      {/* Price List Modal */}
      <ModalShell open={plModal} onClose={() => setPlModal(false)} size="md">
        <form id="hub-pl-form" onSubmit={savePriceList}>
          <ModalHeader title={editingPl ? 'Edit Price List' : 'New Price List'} onClose={() => setPlModal(false)} />
          <ModalBody className="space-y-3">
            <FormField label="Name" required><Input value={plName} onChange={e => setPlName(e.target.value)} required /></FormField>
            {!editingPl && <FormField label="Code"><Input value={plCode} onChange={e => setPlCode(e.target.value)} placeholder="Auto-generated" /></FormField>}
            <FormField label="Segment">
              <select className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs dark:border-white/[0.12] dark:bg-slate-900" value={plSegId} onChange={e => setPlSegId(e.target.value)}>
                <option value="">Unlinked</option>
                {segments.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </FormField>
            <div className="grid grid-cols-3 gap-3">
              <FormField label="From"><Input type="date" value={plFrom} onChange={e => setPlFrom(e.target.value)} /></FormField>
              <FormField label="To"><Input type="date" value={plTo} onChange={e => setPlTo(e.target.value)} /></FormField>
              <FormField label="Priority"><Input type="number" value={plPriority} onChange={e => setPlPriority(e.target.value)} /></FormField>
            </div>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={plDefault} onChange={e => setPlDefault(e.target.checked)} />
              Set as default fallback price list
            </label>
          </ModalBody>
          <ModalFooter onCancel={() => setPlModal(false)} form="hub-pl-form" submitLabel="Save Price List" />
        </form>
      </ModalShell>

      {/* CSV Import Modal */}
      <ModalShell open={importPlId !== null} onClose={() => setImportPlId(null)} size="lg">
        <ModalHeader title="Import Prices (CSV)" subtitle="Preview validates SKUs, values, quantity ranges, and duplicates before executing." onClose={() => setImportPlId(null)} />
        <ModalBody className="space-y-3">
          <Textarea rows={6} value={importCsvText} onChange={e => setImportCsvText(e.target.value)} className="font-mono text-xs" />
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={async () => {
              if (!importPlId) return;
              const rows = parseCsvRows(importCsvText);
              const res = await advancedPricingApi.previewImport(importPlId, rows);
              setImportPreview(res);
            }}>
              Validate Preview
            </Button>
          </div>
          {importPreview && (
            <InlineAlert tone={importPreview.failedCount > 0 ? 'warning' : 'success'}>
              {importPreview.validCount} valid row(s), {importPreview.failedCount} failed row(s).
            </InlineAlert>
          )}
        </ModalBody>
        <ModalFooter
          onCancel={() => setImportPlId(null)}
          onSubmit={async () => {
            if (!importPlId || !importPreview || importPreview.validCount === 0) return;
            const rows = parseCsvRows(importCsvText);
            const res = await advancedPricingApi.executeImport(importPlId, rows);
            triggerShortcutNotice(`Imported ${res.imported} rule(s) (${res.failedCount} skipped).`, 'info');
            setImportPlId(null);
            await loadAll();
          }}
          submitLabel="Import Valid Rows"
        />
      </ModalShell>
    </div>
  );
};
