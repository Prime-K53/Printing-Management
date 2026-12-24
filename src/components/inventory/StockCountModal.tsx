import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ClipboardList, EyeOff, MapPin, Plus, Send, Trash2 } from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency } from '../../utils/currency';
import {
  FormField,
  FormSection,
  InlineAlert,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  SummaryRow,
} from '../common/ui';

/**
 * Location-scoped physical stock count modal.
 *
 * Blind-count mode is enabled by default so counters NEVER see or submit
 * system quantities, unit costs, or variance estimates. Items in blind mode
 * are fetched strictly from `/api/stock-counts/catalog`, which omits all
 * on-hand balances and costs on the server.
 */

export interface StockCountModalProps {
  open: boolean;
  /** Optional fallback list (only used for non-blind preview by reviewers). */
  items?: Array<{
    id: string | number;
    sku: string;
    name: string;
    onHand: number;
    usageUnit?: string;
    avgCost?: number;
  }>;
  /** Optional item id to pre-fill the first line. */
  initialItemId?: string | number | null;
  /** Optional default location. */
  initialLocation?: string | null;
  /** Optional callback invoked with the newly created draft countId. */
  onCreated?: (countId: number, countNumber: string) => void;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

interface CatalogItem {
  id: number;
  sku: string;
  name: string;
  itemType: string;
  usageUnit: string;
  location: string;
}

interface LineState {
  key: string;
  itemId: string;
  countedQty: string;
}

let seq = 0;
const newLine = (itemId = ''): LineState => ({ key: `c${++seq}`, itemId, countedQty: '' });

export const StockCountModal: React.FC<StockCountModalProps> = ({
  open,
  items = [],
  initialItemId,
  initialLocation,
  onCreated,
  onClose,
  onSuccess,
}) => {
  const { hasPermission } = useAuth();
  const canRevealSystem =
    hasPermission('approvals:decide') || hasPermission('inventory:approve_valuation');

  const [countDate, setCountDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [locations, setLocations] = useState<string[]>(['Main']);
  const [location, setLocation] = useState<string>(initialLocation || '');
  const [blindCount, setBlindCount] = useState<boolean>(true);
  const [notes, setNotes] = useState('');
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [lines, setLines] = useState<LineState[]>([newLine()]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setCountDate(new Date().toISOString().slice(0, 10));
    setNotes('');
    setBlindCount(true);
    setLines([newLine(initialItemId != null ? String(initialItemId) : '')]);
    setError(null);
    setSubmitting(false);

    let cancelled = false;
    commercialApi
      .listStockCountLocations()
      .then(locs => {
        if (cancelled) return;
        const next = locs.length > 0 ? locs : ['Main'];
        setLocations(next);
        setLocation(prev => {
          if (initialLocation && next.includes(initialLocation)) return initialLocation;
          if (prev && next.includes(prev)) return prev;
          return next[0];
        });
      })
      .catch(() => {
        if (cancelled) return;
        setLocations(['Main']);
        setLocation(initialLocation || 'Main');
      });
    return () => {
      cancelled = true;
    };
  }, [open, initialItemId, initialLocation]);

  // Always load catalog from the blind-safe endpoint so hidden quantities/costs are never fetched in blind mode.
  useEffect(() => {
    if (!open || !location) return;
    let cancelled = false;
    setCatalogLoading(true);
    commercialApi
      .getBlindCountCatalog(location)
      .then(rows => {
        if (cancelled) return;
        setCatalog(rows);
      })
      .catch((err: any) => {
        if (cancelled) return;
        setCatalog([]);
        setError(err?.message || 'Failed to load count catalog for this location.');
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, location]);

  const effectiveBlind = blindCount || !canRevealSystem;

  const fallbackById = useMemo(() => {
    const map = new Map<string, { onHand: number; avgCost: number; usageUnit?: string }>();
    if (!effectiveBlind) {
      for (const i of items) {
        map.set(String(i.id), {
          onHand: Number(i.onHand) || 0,
          avgCost: Number(i.avgCost) || 0,
          usageUnit: i.usageUnit,
        });
      }
    }
    return map;
  }, [items, effectiveBlind]);

  if (!open) return null;

  const activeLines = lines.filter(l => l.itemId && l.countedQty.trim() !== '');
  const hasIncompleteLine = lines.some(l => l.itemId && l.countedQty.trim() === '');

  const update = (key: string, patch: Partial<LineState>) => {
    setLines(prev => prev.map(l => (l.key === key ? { ...l, ...patch } : l)));
  };

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!location) {
      setError('Select a stock location before starting a count.');
      return;
    }
    if (activeLines.length === 0) {
      setError('Add at least one item and enter its physical counted quantity.');
      return;
    }
    if (hasIncompleteLine) {
      setError('Enter a physical quantity for every selected item (use 0 if none found).');
      return;
    }
    for (const l of activeLines) {
      const q = Number(l.countedQty);
      if (!Number.isFinite(q) || q < 0) {
        setError('Counted quantities must be zero or greater.');
        return;
      }
    }

    setSubmitting(true);
    setError(null);
    try {
      const result = await commercialApi.createStockCount({
        countDate,
        location,
        blindCount: effectiveBlind,
        notes: notes.trim() || null,
        // Never send unitCost/systemQty from the client in blind mode.
        lines: activeLines.map(l => ({
          itemId: Number(l.itemId),
          countedQty: String(Number(l.countedQty)),
        })),
      });
      if (onCreated) {
        onCreated(Number(result.countId), String(result.countNumber));
      }
      onSuccess(
        effectiveBlind
          ? `Blind draft count ${result.countNumber} saved for ${location} (${activeLines.length} item${activeLines.length === 1 ? '' : 's'}). Submit for review when ready.`
          : `Draft count ${result.countNumber} saved for ${location} (${activeLines.length} item${activeLines.length === 1 ? '' : 's'}).`
      );
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to save stock count draft.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell open={open} onClose={onClose} titleId="stock-count-modal-title" size="3xl">
      <ModalHeader
        titleId="stock-count-modal-title"
        title="Start Physical Stock Count"
        subtitle="Record physical counts scoped to a stock location. Variances are verified separately before posting."
        tone="amber"
        icon={<ClipboardList className="h-4 w-4" />}
        onClose={onClose}
      />
      <form
        id="stock-count-form"
        onSubmit={handleCreateDraft}
        className="flex min-h-0 flex-1 flex-col"
      >
        <ModalBody columns={2}>
          <FormSection title="Count scope & controls">
            <FormField label="Stock location" required>
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-slate-400 shrink-0" />
                <select
                  value={location}
                  onChange={e => {
                    setLocation(e.target.value);
                    setLines([newLine()]);
                  }}
                  required
                  className="app-input flex-1"
                >
                  {locations.map(loc => (
                    <option key={loc} value={loc}>
                      {loc}
                    </option>
                  ))}
                </select>
              </div>
            </FormField>

            <FormField label="Count date" required>
              <input
                type="date"
                value={countDate}
                onChange={e => setCountDate(e.target.value)}
                required
                className="app-input font-mono"
              />
            </FormField>

            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 p-3 space-y-1.5">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer">
                <input
                  type="checkbox"
                  checked={effectiveBlind}
                  disabled={!canRevealSystem}
                  onChange={e => setBlindCount(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <EyeOff className="h-3.5 w-3.5 text-amber-600" />
                <span>Blind count mode</span>
              </label>
              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                {effectiveBlind
                  ? 'System quantities, unit costs, and variance estimates are redacted server-side during counting.'
                  : 'Non-blind count: reviewers can preview system quantities while entering counts.'}
              </p>
              {!canRevealSystem && (
                <p className="text-[10px] text-amber-700 dark:text-amber-300">
                  Your role requires blind counting. System balances are visible only to authorised reviewers after submission.
                </p>
              )}
            </div>

            <FormField label="Count notes / counter reference">
              <textarea
                value={notes}
                onChange={e => setNotes(e.target.value)}
                rows={3}
                placeholder="Shelf/aisle counted, team notes, cycle count reference…"
                className="app-input resize-y"
              />
            </FormField>

            <div className="surface p-4">
              <SummaryRow label="Location" value={location || '—'} />
              <SummaryRow label="Lines entered" value={activeLines.length} />
              <SummaryRow
                label="Visibility"
                value={effectiveBlind ? 'Blind (redacted)' : 'Reviewer preview'}
                tone={effectiveBlind ? 'amber' : 'neutral'}
              />
            </div>
          </FormSection>

          <FormSection title="Physical quantities counted">
            {catalogLoading ? (
              <div className="text-xs text-slate-500 py-4">Loading location catalog…</div>
            ) : catalog.length === 0 ? (
              <InlineAlert tone="warning">
                No active stock-managed items found at location &ldquo;{location}&rdquo;.
              </InlineAlert>
            ) : (
              <div className="space-y-2">
                {lines.map(line => {
                  const catItem = catalog.find(c => String(c.id) === line.itemId);
                  const previewItem = !effectiveBlind ? fallbackById.get(line.itemId) : undefined;
                  const enteredNum = line.countedQty.trim() !== '' ? Number(line.countedQty) : null;
                  const varQty =
                    previewItem && enteredNum != null && Number.isFinite(enteredNum)
                      ? enteredNum - previewItem.onHand
                      : null;
                  return (
                    <div key={line.key} className="surface space-y-2 p-3">
                      <div className="flex items-start gap-2">
                        <select
                          value={line.itemId}
                          onChange={e => update(line.key, { itemId: e.target.value })}
                          className="app-input min-w-0 flex-1"
                          aria-label="Item"
                        >
                          <option value="">Select item…</option>
                          {catalog.map(i => (
                            <option key={i.id} value={String(i.id)}>
                              {i.sku} — {i.name} ({i.usageUnit})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            setLines(prev => (prev.length === 1 ? prev : prev.filter(l => l.key !== line.key)))
                          }
                          disabled={lines.length === 1}
                          aria-label="Remove line"
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 dark:hover:bg-rose-500/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      {line.itemId && (
                        <>
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              min="0"
                              step="0.0001"
                              required
                              value={line.countedQty}
                              onChange={e => update(line.key, { countedQty: e.target.value })}
                              placeholder="Enter physical count"
                              aria-label={`Physical counted quantity for ${catItem?.sku || line.itemId}`}
                              className="app-input w-full font-mono"
                            />
                            <span className="shrink-0 text-[11px] font-medium text-slate-500">
                              {catItem?.usageUnit || 'Unit'}
                            </span>
                          </div>
                          {!effectiveBlind && previewItem && varQty !== null && (
                            <div className="flex items-center justify-between gap-2 text-2xs">
                              <span className="text-slate-500">System {previewItem.onHand}</span>
                              <span
                                className={`font-mono font-bold ${
                                  varQty === 0
                                    ? 'text-slate-400'
                                    : varQty > 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {varQty > 0 ? '+' : ''}
                                {varQty} ({formatCurrency(varQty * previewItem.avgCost)})
                              </span>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={() => setLines(prev => [...prev, newLine()])}
              disabled={catalog.length === 0}
              className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-2xs disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              Add item line
            </button>
          </FormSection>

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-body text-rose-700 min-[900px]:col-span-2 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </ModalBody>
        <ModalFooter
          onCancel={onClose}
          tone="brand"
          submitLabel="Save Draft Count"
          submitIcon={<Send className="h-3.5 w-3.5" />}
          busy={submitting}
          disabled={activeLines.length === 0 || hasIncompleteLine || catalogLoading}
        />
      </form>
    </ModalShell>
  );
};

export default StockCountModal;