import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { commercialApi } from '../../services/commercialApi';
import { appDialog, StatusBadge } from '../../design-system';
import {
  Button,
  FormField,
  InlineAlert,
  LoadingState,
  CompactStatusPill,
  CompactTransactionCard,
  CompactTxnMeta,
  formatCompactTxnDate,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  PageHeader,
  PageShell,
  Panel,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { useAuth } from '../../context/AuthContext';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { Layers, Pencil, Plus, Search, X } from 'lucide-react';

function getLotStatus(lot: any): { label: string; tone: 'danger' | 'warning' | 'success' | 'neutral' } {
  const fifoStatus = String(lot.lot_status || lot.lotStatus || '').toLowerCase();
  if (fifoStatus === 'voided') return { label: 'Voided', tone: 'danger' };
  if (fifoStatus === 'quarantined') return { label: 'Quarantined', tone: 'warning' };
  const qty = Number(lot.remaining_qty_base ?? lot.remainingQtyBase ?? lot.quantity_on_hand ?? 0);
  if (qty <= 0 || fifoStatus === 'depleted') return { label: 'Depleted', tone: 'neutral' };
  const rawExp = String(lot.expiry_date || '').slice(0, 10);
  if (!rawExp) return { label: 'Active (FIFO)', tone: 'success' };
  const expTime = new Date(`${rawExp}T23:59:59`).getTime();
  if (Number.isNaN(expTime)) return { label: 'Active (FIFO)', tone: 'success' };
  const now = Date.now();
  if (expTime < now) return { label: 'Expired', tone: 'danger' };
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
  if (expTime - now <= thirtyDaysMs) return { label: 'Expiring Soon', tone: 'warning' };
  return { label: 'Active (FIFO)', tone: 'success' };
}

export const LotsView: React.FC = () => {
  const { triggerShortcutNotice, companyProfile } = useAccounting();
  const { activeCompany } = useAuth();
  const currency = companyProfile.currency || 'ZMW';
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200;

  const initialLotsCache = useMemo(
    () => getViewCache<{ lots: any[]; items: any[] }>('lots:list', activeCompany?.id),
    [activeCompany?.id]
  );

  const [lots, setLots] = useState<any[]>(() => initialLotsCache?.lots ?? []);
  const [items, setItems] = useState<any[]>(() => initialLotsCache?.items ?? []);
  const [loading, setLoading] = useState(() => !initialLotsCache);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [form, setForm] = useState({ itemId: '', lotNumber: '', quantityOnHand: '', receiptDate: '', expiryDate: '' });

  // Edit modal state
  const [editingLot, setEditingLot] = useState<any | null>(null);
  const [editForm, setEditForm] = useState({ lotNumber: '', quantityOnHand: '', expiryDate: '' });
  const [editError, setEditError] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);

  const load = useCallback(async () => {
    const cached = getViewCache<{ lots: any[]; items: any[] }>('lots:list', activeCompany?.id);
    if (!cached) setLoading(true);
    setError(null);
    try {
      const [ls, its] = await Promise.all([
        commercialApi.listInventoryLots().catch(() => [] as any[]),
        commercialApi.listInventory().catch(() => [] as any[]),
      ]);
      const nextLots = ls || [];
      const nextItems = Array.isArray(its) ? its : (its as any)?.items || [];
      setLots(nextLots);
      setItems(nextItems);
      setViewCache('lots:list', { lots: nextLots, items: nextItems }, activeCompany?.id);
    } catch (e: any) {
      setError(e?.message || 'Failed to load lots');
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async () => {
    if (!form.itemId || !form.lotNumber.trim()) {
      setError('Item and lot number are required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await commercialApi.createInventoryLot({
        itemId: Number(form.itemId),
        lotNumber: form.lotNumber.trim(),
        quantityOnHand: form.quantityOnHand || undefined,
        receiptDate: form.receiptDate || undefined,
        expiryDate: form.expiryDate || undefined,
      });
      triggerShortcutNotice(`Lot ${form.lotNumber} created`);
      setForm({ itemId: '', lotNumber: '', quantityOnHand: '', receiptDate: '', expiryDate: '' });
      await load();
    } catch (e: any) {
      setError(e?.message || 'Failed to create lot');
    } finally {
      setSaving(false);
    }
  };

  const openEditModal = (lot: any) => {
    setEditingLot(lot);
    setEditForm({
      lotNumber: lot.lot_number || lot.lotNumber || '',
      quantityOnHand: String(lot.remaining_qty_base ?? lot.quantity_on_hand ?? 0),
      expiryDate: String(lot.expiry_date || '').slice(0, 10),
    });
    setEditError(null);
  };

  const editingLotIsPosted = Boolean(editingLot?.is_posted ?? editingLot?.isPosted ?? false);

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLot) return;
    const trimmed = editForm.lotNumber.trim();
    if (!trimmed) {
      setEditError('Lot number is required.');
      return;
    }
    const qtyNum = Number(editForm.quantityOnHand);
    if (!editingLotIsPosted && (editForm.quantityOnHand === '' || !Number.isFinite(qtyNum) || qtyNum < 0)) {
      setEditError('Quantity on hand must be a valid non-negative number.');
      return;
    }
    setEditSaving(true);
    setEditError(null);
    try {
      await commercialApi.updateInventoryLot(editingLot.id, {
        lotNumber: trimmed,
        ...(editingLotIsPosted ? {} : { quantityOnHand: qtyNum }),
        expiryDate: editForm.expiryDate || null,
      });
      triggerShortcutNotice(`Lot ${trimmed} updated`);
      setEditingLot(null);
      await load();
    } catch (err: any) {
      setEditError(err?.message || 'Failed to update lot');
    } finally {
      setEditSaving(false);
    }
  };

  const handleVoidLot = async (lot: any) => {
    const label = lot.lot_number || lot.lotNumber || `#${lot.id}`;
    const confirmed = await appDialog.confirm({
      title: 'Void Inventory Lot',
      message: `Void lot ${label}? Only empty lots (quantity 0) can be voided.`,
      confirmLabel: 'Void Lot',
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await commercialApi.voidInventoryLot(lot.id);
      triggerShortcutNotice(`Lot ${label} voided`);
      await load();
    } catch (e: any) {
      triggerShortcutNotice(e?.message || 'Void failed', 'error');
    }
  };

  const itemName = useCallback(
    (id: any) => items.find(i => String(i.id) === String(id))?.name || `#${id}`,
    [items]
  );

  const filteredLots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return lots;
    return lots.filter(l => {
      const lotNum = String(l.lot_number || l.lotNumber || '').toLowerCase();
      const name = String(l.item_name || itemName(l.item_id) || '').toLowerCase();
      const status = getLotStatus(l).label.toLowerCase();
      return lotNum.includes(q) || name.includes(q) || status.includes(q);
    });
  }, [lots, searchQuery, itemName]);

  return (
    <PageShell>
      <PageHeader
        title="Inventory Lots"
        subtitle="Lot / batch tracking for stocked materials"
        icon={<Layers className="h-5 w-5" />}
      />
      {error && <InlineAlert tone="error">{error}</InlineAlert>}

      <Panel className="p-4">
        <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2 min-[900px]:grid-cols-5">
          <FormField label="Item" required>
            <select value={form.itemId} onChange={e => setForm(f => ({ ...f, itemId: e.target.value }))} className="app-input">
              <option value="">Select item…</option>
              {items.map(i => (
                <option key={i.id} value={i.id}>{i.sku} — {i.name}</option>
              ))}
            </select>
          </FormField>
          <FormField label="Lot number" required>
            <input value={form.lotNumber} onChange={e => setForm(f => ({ ...f, lotNumber: e.target.value }))} className="app-input font-mono" placeholder="e.g. LOT-2026-001" />
          </FormField>
          <FormField label="Quantity on hand">
            <input type="number" min="0" step="0.0001" value={form.quantityOnHand} onChange={e => setForm(f => ({ ...f, quantityOnHand: e.target.value }))} className="app-input font-mono" />
          </FormField>
          <FormField label="Receipt date">
            <input type="date" value={form.receiptDate} onChange={e => setForm(f => ({ ...f, receiptDate: e.target.value }))} className="app-input" />
          </FormField>
          <FormField label="Expiry date">
            <input type="date" value={form.expiryDate} onChange={e => setForm(f => ({ ...f, expiryDate: e.target.value }))} className="app-input" />
          </FormField>
        </div>
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
          Registers lot/batch metadata only. Add stock quantities via Goods Receipt or Stock Adjustment so inventory and GL stay reconciled.
        </p>
        <div className="mt-3 flex justify-end">
          <Button onClick={submit} disabled={saving} icon={<Plus className="h-4 w-4" />}>
            {saving ? 'Saving…' : 'Register Lot'}
          </Button>
        </div>
      </Panel>

      <Panel className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-white/[0.08]">
          <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            {filteredLots.length} of {lots.length} lot{lots.length === 1 ? '' : 's'}
          </div>
          <div className="relative w-full min-[600px]:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search lot #, item, status…"
              className="app-input pl-8 pr-7 text-xs"
              aria-label="Search inventory lots"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <ContentReveal
          loading={loading && lots.length === 0}
          fallback={<div className="p-5"><LoadingState rows={5} /></div>}
          revealKey={isMobileLayout ? 'mobile' : 'table'}
        >
        {filteredLots.length === 0 ? (
          <div className="p-10 text-center text-body text-slate-500 dark:text-slate-400">
            {lots.length === 0 ? 'No lots yet. Create one above.' : 'No lots match your search.'}
          </div>
        ) : isMobileLayout ? (
          <div className="compact-txn-list p-3">
            {filteredLots.map(l => {
              const status = getLotStatus(l);
              const remaining = Number(l.remaining_qty_base ?? l.remainingQtyBase ?? l.quantity_on_hand ?? 0);
              const orig = Number(l.original_qty_base ?? l.originalQtyBase ?? remaining);
              const reserved = Number(l.reserved_qty_base ?? l.reservedQtyBase ?? 0);
              const unitCost = l.landed_unit_cost_base ?? l.landedUnitCostBase;
              const receivedDate = String(l.receipt_date || l.receiptDate || '').slice(0, 10);
              const expiryDate = String(l.expiry_date || l.expiryDate || '').slice(0, 10);
              return (
                <CompactTransactionCard
                  key={l.id}
                  primaryId={l.lot_number || l.lotNumber}
                  subtitle={`${l.item_name || itemName(l.item_id)} · #${l.receipt_seq ?? l.receiptSeq ?? l.id}`}
                  badge={
                    <CompactStatusPill
                      tone={
                        status.tone === 'success'
                          ? 'paid'
                          : status.tone === 'warning'
                            ? 'open'
                            : status.tone === 'danger'
                              ? 'danger'
                              : 'neutral'
                      }
                    >
                      {status.label}
                    </CompactStatusPill>
                  }
                  amount={remaining}
                  amountTone="neutral"
                  meta={
                    <CompactTxnMeta
                      items={[
                        receivedDate ? formatCompactTxnDate(receivedDate) : null,
                        expiryDate ? `Expires ${formatCompactTxnDate(expiryDate)}` : null,
                        l.location || 'Main',
                        `Orig Qty ${orig}`,
                        reserved > 0 ? `Reserved ${reserved}` : null,
                        unitCost != null ? `${currency} ${Number(unitCost).toFixed(4)}` : null,
                      ]}
                    />
                  }
                  actions={
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => openEditModal(l)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm text-rose-600"
                        onClick={() => void handleVoidLot(l)}
                      >
                        Void
                      </button>
                    </>
                  }
                />
              );
            })}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table w-full">
              <thead>
                <tr>
                  <th className="text-left hidden min-[900px]:table-cell">Seq</th>
                  <th className="text-left">Lot #</th>
                  <th className="text-left">Item</th>
                  <th className="text-left hidden min-[900px]:table-cell">Location</th>
                  <th className="text-right hidden min-[900px]:table-cell">Orig Qty</th>
                  <th className="text-right">Remaining</th>
                  <th className="text-right hidden min-[900px]:table-cell">Reserved</th>
                  <th className="text-right hidden min-[900px]:table-cell">Landed Unit Cost</th>
                  <th className="text-left hidden min-[900px]:table-cell">Received</th>
                  <th className="text-left">Expires</th>
                  <th className="text-left">Status</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredLots.map(l => {
                  const status = getLotStatus(l);
                  const remaining = Number(l.remaining_qty_base ?? l.remainingQtyBase ?? l.quantity_on_hand ?? 0);
                  const orig = Number(l.original_qty_base ?? l.originalQtyBase ?? remaining);
                  const reserved = Number(l.reserved_qty_base ?? l.reservedQtyBase ?? 0);
                  const unitCost = l.landed_unit_cost_base ?? l.landedUnitCostBase;
                  return (
                    <tr key={l.id}>
                      <td className="font-mono text-xs text-slate-500 hidden min-[900px]:table-cell">#{l.receipt_seq ?? l.receiptSeq ?? l.id}</td>
                      <td className="font-mono font-semibold">{l.lot_number || l.lotNumber}</td>
                      <td>{l.item_name || itemName(l.item_id)}</td>
                      <td className="text-xs hidden min-[900px]:table-cell">{l.location || 'Main'}</td>
                      <td className="text-right font-mono tabular-nums text-slate-500 hidden min-[900px]:table-cell">{orig}</td>
                      <td className="text-right font-mono font-semibold tabular-nums">{remaining}</td>
                      <td className="text-right font-mono tabular-nums text-amber-600 hidden min-[900px]:table-cell">{reserved > 0 ? reserved : '—'}</td>
                      <td className="text-right font-mono tabular-nums hidden min-[900px]:table-cell">
                        {unitCost != null ? `${currency} ${Number(unitCost).toFixed(4)}` : '—'}
                      </td>
                      <td className="font-mono hidden min-[900px]:table-cell">{String(l.receipt_date || l.receiptDate || '').slice(0, 10) || '—'}</td>
                      <td className="font-mono">{String(l.expiry_date || l.expiryDate || '').slice(0, 10) || '—'}</td>
                      <td>
                        <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                      </td>
                      <td className="text-right">
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => openEditModal(l)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm text-rose-600"
                            onClick={() => void handleVoidLot(l)}
                          >
                            Void
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        </ContentReveal>
      </Panel>

      <ModalShell open={Boolean(editingLot)} onClose={() => !editSaving && setEditingLot(null)} size="sm">
        <ModalHeader
          title="Edit Inventory Lot"
          subtitle={editingLot ? editingLot.item_name || itemName(editingLot.item_id) : undefined}
          icon={<Pencil className="h-4 w-4" />}
          tone="brand"
          onClose={() => !editSaving && setEditingLot(null)}
        />
        <form onSubmit={handleSaveEdit}>
          <ModalBody className="space-y-3">
            {editError && <InlineAlert tone="error">{editError}</InlineAlert>}
            <FormField label="Lot number" required>
              <input
                type="text"
                value={editForm.lotNumber}
                onChange={e => setEditForm(f => ({ ...f, lotNumber: e.target.value }))}
                className="app-input font-mono"
                required
              />
            </FormField>
            <FormField
              label="Quantity on hand"
              required={!editingLotIsPosted}
              hint={
                editingLotIsPosted
                  ? 'Posted FIFO lot balances are immutable; use Stock Adjustment or Reversal.'
                  : undefined
              }
            >
              <input
                type="number"
                min="0"
                step="0.0001"
                value={editForm.quantityOnHand}
                onChange={e => setEditForm(f => ({ ...f, quantityOnHand: e.target.value }))}
                disabled={editingLotIsPosted}
                className={`app-input font-mono ${editingLotIsPosted ? 'cursor-not-allowed opacity-60' : ''}`}
                required={!editingLotIsPosted}
              />
            </FormField>
            <FormField label="Expiry date">
              <input
                type="date"
                value={editForm.expiryDate}
                onChange={e => setEditForm(f => ({ ...f, expiryDate: e.target.value }))}
                className="app-input"
              />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => !editSaving && setEditingLot(null)}
            submitLabel={editSaving ? 'Saving…' : 'Save Changes'}
            busy={editSaving}
            disabled={editSaving}
          />
        </form>
      </ModalShell>
    </PageShell>
  );
};

export default LotsView;