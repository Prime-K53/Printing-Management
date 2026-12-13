import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { quoteApi, ApiQuoteDetail, QuoteLinePayload } from '../../services/quoteApi';
import { formatCurrency } from '../../utils/currency';
import { commercialApi, ApiCustomer } from '../../services/commercialApi';
import { ModalHeader, ModalShell, InlineAlert } from '../common/ui';
import { appDialog } from '../../design-system';
import { Sparkles, FileText, X, SlidersHorizontal, Copy } from 'lucide-react';
import { aiApi, AiProposedAction } from '../../services/v2Api';
import { QuickPrintJobModal, type QuickPrintJobDraft } from './QuickPrintJobModal';
import { CustomerBranchSelect, useCustomerBranches, withBranchNote } from '../common/CustomerBranchSelect';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { isStockManagedItem } from '../../shared/itemCapabilities';

type PrintSpec = {
  paper?: string;
  substrate?: string;
  dimensions?: string;
  sidesOrColors?: string;
  finishing?: string;
  artworkProofStatus?: string;
  notes?: string;
};

type Line = {
  id: string;
  itemId: string;
  variantId?: number | null;
  variantName?: string | null;
  description: string;
  quantity: number;
  rate: number;
  /** Null means cost is unknown/unavailable; never silently treat as zero. */
  unitCost: number | null;
  /** Desk print job quoted on this line; priced from the print-desk estimate. */
  quickPrint?: QuickPrintJobDraft;
  printSpec?: PrintSpec | null;
  depositPercent?: number;
  preDeliveryInvoiceAllowed?: boolean;
};

type SearchItemVariant = {
  id: number;
  variantName: string;
  sku: string;
  cost: number;
  salesPrice: number;
  onHand: number | null;
};

type SearchItem = {
  id: string;
  name: string;
  price: number;
  isStockManaged: boolean;
  onHand: number | null;
  unitCost: number | null;
  itemType: string;
  variants?: SearchItemVariant[];
};

const VALIDITY_OPTIONS: Array<{ label: string; days: number }> = [
  { label: '7 days', days: 7 },
  { label: '14 days', days: 14 },
  { label: '30 days', days: 30 },
  { label: '60 days', days: 60 },
];

const addDays = (iso: string, days: number): string => {
  const d = new Date(iso || new Date().toISOString().slice(0, 10));
  if (!Number.isNaN(d.getTime())) d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Fixed 4-decimal scale used for deterministic discount allocation. */
const SCALE = 10000;
const to4 = (n: number): number => Math.round((Number.isFinite(n) ? n : 0) * SCALE);

/**
 * Distribute `total4` across `weights` proportionally, in 4-dp integer units,
 * using largest-remainder rounding so the parts sum exactly to `total4`.
 */
function allocateByLargestRemainder(weights: number[], total4: number): number[] {
  const sumW = weights.reduce((a, b) => a + b, 0);
  if (sumW <= 0 || total4 <= 0) return weights.map(() => 0);
  const raw = weights.map(w => (total4 * w) / sumW);
  const floors = raw.map(Math.floor);
  const remainder = total4 - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < remainder; k++) floors[order[k % order.length].i] += 1;
  return floors;
}

const hasSpec = (spec?: PrintSpec | null): boolean =>
  Boolean(spec && Object.values(spec).some(v => String(v ?? '').trim().length > 0));

const SearchDropdown: React.FC<{
  label: string;
  placeholder: string;
  items: SearchItem[];
  onPick: (item: SearchItem) => void;
  formatMoney: (n: number) => string;
}> = ({ label, placeholder, items, onPick, formatMoney }) => {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const blurRef = useRef<number | null>(null);

  const filtered = useMemo(() => {
    const s = query.trim().toLowerCase();
    const list = s ? items.filter(i => i.name.toLowerCase().includes(s)) : items;
    return list.slice(0, 12);
  }, [query, items]);

  const pick = (item: SearchItem) => {
    onPick(item);
    setQuery('');
    setOpen(false);
  };

  return (
    <div className="relative flex h-[34px] items-center gap-2 rounded-[9px] border border-slate-200 bg-white px-2.5 focus-within:border-brand-600 focus-within:ring-[3px] focus-within:ring-slate-100 dark:border-white/10 dark:bg-slate-900 dark:focus-within:ring-brand-600/30">
      <span className="whitespace-nowrap text-2xs font-semibold uppercase tracking-[0.1em] text-brand-700 dark:text-brand-600">
        {label}
      </span>
      <input
        value={query}
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        onFocus={() => {
          if (blurRef.current) window.clearTimeout(blurRef.current);
          setOpen(true);
        }}
        onBlur={() => {
          blurRef.current = window.setTimeout(() => setOpen(false), 150);
        }}
        onChange={e => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onKeyDown={e => {
          if (e.key === 'Enter' && open && filtered[0]) {
            e.preventDefault();
            pick(filtered[0]);
          }
          if (e.key === 'Escape') setOpen(false);
        }}
        className="w-full min-w-0 flex-1 border-0 bg-transparent px-0 py-1.5 text-body text-slate-900 outline-none placeholder:text-slate-600 focus:ring-0 dark:text-white"
      />
      {open && (
        <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-auto rounded-lg border border-slate-200 bg-white py-1 shadow-pop dark:border-white/10 dark:bg-slate-900">
          {filtered.length === 0 && (
            <div className="px-3 py-2 text-caption text-slate-400">No matches</div>
          )}
          {filtered.map((it, i) => (
            <button
              type="button"
              key={it.id}
              onMouseDown={e => {
                e.preventDefault();
                pick(it);
              }}
              className={`flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-body transition-colors hover:bg-brand-50 dark:hover:bg-white/[0.06] ${
                i === 0 ? 'bg-slate-50 dark:bg-white/[0.03]' : ''
              }`}
            >
              <span className="truncate text-slate-700 dark:text-slate-200">{it.name}</span>
              <span className="shrink-0 font-mono text-2xs text-slate-500 dark:text-slate-400">
                {formatMoney(it.price)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

/**
 * Create-quotation modal. Mirrors the create-invoice modal so the two document
 * flows feel identical, while keeping quotation-only concerns (validity,
 * per-line print specs and deposit/milestone terms).
 */
export const NewQuoteModal: React.FC<{
  initialCustomerId?: number | null;
  open: boolean;
  onClose: () => void;
  onCreated?: (quote: ApiQuoteDetail) => void;
}> = ({ initialCustomerId = null, open, onClose, onCreated }) => {
  const { companyProfile, examPapers, triggerShortcutNotice, showTransactionSuccess } = useAccounting();
  const { width: viewportWidth } = useResponsiveHeader();
  const isMobileLines = viewportWidth < 768;

  const [customers, setCustomers] = useState<ApiCustomer[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [customerId, setCustomerId] = useState<string>('');
  const {
    branches: customerBranches,
    branchId: selectedBranchId,
    setBranchId: setSelectedBranchId,
    selectedBranch,
    loading: branchesLoading,
  } = useCustomerBranches(open ? customerId : '');
  const [title, setTitle] = useState('');
  const [validity, setValidity] = useState('30 days');
  const [validUntil, setValidUntil] = useState('');
  const [notes, setNotes] = useState('');
  const [taxPercent, setTaxPercent] = useState(0);

  const [lines, setLines] = useState<Line[]>([]);
  // Keep the user's in-progress number separately from the persisted line
  // value so clearing or typing a multi-digit value stays reliable.
  const [lineNumberDrafts, setLineNumberDrafts] = useState<
    Record<string, Partial<Record<'quantity' | 'rate' | 'deposit', string>>>
  >({});
  const [expandedLineId, setExpandedLineId] = useState<string | null>(null);
  const [lastAdded, setLastAdded] = useState<SearchItem | null>(null);

  const [discountMode, setDiscountMode] = useState<'K' | '%'>('K');
  const [discountValue, setDiscountValue] = useState('');
  const [otherChargesEnabled, setOtherChargesEnabled] = useState(false);
  const [otherCharges, setOtherCharges] = useState('');

  const [aiRequest, setAiRequest] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiAction, setAiAction] = useState<AiProposedAction | null>(null);
  const [aiPreview, setAiPreview] = useState<Array<{ description: string; quantity: number; rate: number; taxable: boolean }>>([]);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiApplyConfirm, setAiApplyConfirm] = useState(false);
  const [mode, setMode] = useState<'manual' | 'ai'>('manual');
  const [quickPrintOpen, setQuickPrintOpen] = useState(false);

  const catalog: SearchItem[] = useMemo(
    () =>
      items.map(i => {
        const itemType = String(i.item_type || i.type || '');
        const stocked = isStockManagedItem(itemType, i.is_stock_managed ?? i.isStockManaged);
        const parentUnitCost =
          i.effective_unit_cost != null
            ? Number(i.effective_unit_cost)
            : i.bom_component_count != null && Number(i.bom_component_count) > 0 && i.bom_unit_cost != null
            ? Number(i.bom_unit_cost)
            : i.unit_cost != null
            ? Number(i.unit_cost)
            : i.unitCost != null
            ? Number(i.unitCost)
            : i.cost != null
            ? Number(i.cost)
            : null;
        return {
          id: String(i.id),
          name: i.name || i.sku || 'Item',
          price: Number(i.sales_price ?? i.salesPrice ?? 0),
          isStockManaged: stocked,
          onHand: stocked
            ? i.on_hand != null
              ? Number(i.on_hand)
              : i.onHand != null
              ? Number(i.onHand)
              : 0
            : null,
          unitCost: parentUnitCost,
          itemType,
          variants: Array.isArray(i.variants)
            ? i.variants.map((v: any) => {
                const rawVCost = v.unit_cost ?? v.cost;
                const vCostNum = rawVCost != null ? Number(rawVCost) : null;
                const hasVarBom = Number(v.bomComponentCount ?? v.bom_component_count ?? 0) > 0;
                const resolvedVarCost =
                  !hasVarBom && itemType === 'printed_product' && (vCostNum == null || vCostNum === 0)
                    ? (parentUnitCost ?? 0)
                    : (vCostNum ?? 0);
                return {
                  id: Number(v.id),
                  variantName: String(v.variant_name || v.name || ''),
                  sku: String(v.sku || ''),
                  cost: resolvedVarCost,
                  salesPrice: Number(v.sales_price ?? v.salesPrice ?? 0),
                  onHand: stocked ? Number(v.on_hand ?? v.onHand ?? 0) : null,
                };
              })
            : [],
        };
      }),
    [items]
  );

  const itemCatalog = useMemo(
    () => catalog.filter(c => !c.itemType.includes('service') && !c.itemType.includes('raw_material')),
    [catalog]
  );
  const serviceCatalog = useMemo(() => {
    const svc = catalog.filter(c => c.itemType.includes('service'));
    return svc.length ? svc : catalog.filter(c => !c.itemType.includes('raw_material'));
  }, [catalog]);

  const examCatalog = useMemo(
    () =>
      (examPapers || []).map((p: any) => ({
        id: p.id,
        name: p.name || p.title || `Exam ${p.id}`,
        price: Number(p.price ?? p.rate ?? p.unitPrice ?? 0),
        itemType: 'exam',
      })),
    [examPapers]
  );

  const validityDays = (label: string) => VALIDITY_OPTIONS.find(t => t.label === label)?.days ?? 30;
  useEffect(() => {
    setValidUntil(addDays(new Date().toISOString().slice(0, 10), validityDays(validity)));
  }, [validity]);

  // Deterministic reset whenever the modal opens.
  useEffect(() => {
    if (!open) return;
    setLines([]);
    setTitle('');
    setNotes('');
    setDiscountMode('K');
    setDiscountValue('');
    setOtherChargesEnabled(false);
    setOtherCharges('');
    setLastAdded(null);
    setExpandedLineId(null);
    setError(null);
    setValidity('30 days');
    setValidUntil(addDays(new Date().toISOString().slice(0, 10), 30));
    const rawTax = Number(companyProfile.salesTaxRate || 0);
    const taxPct = rawTax > 1 ? rawTax : rawTax * 100;
    setTaxPercent(Math.round(taxPct * 10) / 10);
    setMode('manual');
    setAiRequest('');
    setAiAction(null);
    setAiPreview([]);
    setAiError(null);
    setAiApplyConfirm(false);
    setQuickPrintOpen(false);
    setLoading(true);
    Promise.all([
      commercialApi.listCustomers().catch(() => [] as ApiCustomer[]),
      commercialApi.listInventory().catch(() => [] as any[]),
    ])
      .then(([custs, its]) => {
        setCustomers(custs);
        setItems(its);
        const pre = initialCustomerId ? custs.find(c => Number(c.id) === Number(initialCustomerId)) : null;
        const firstCustomer = pre ?? custs[0] ?? null;
        setCustomerId(firstCustomer ? String(firstCustomer.id) : '');
        setLoading(false);
      })
      .catch(err => {
        setError(err?.message || 'Failed to load data');
        setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const close = () => onClose();
  const selectedCustomer = customers.find(c => String(c.id) === customerId);
  const currency = companyProfile.currency || 'K';
  const fmt = (n: number) => formatCurrency(Number.isFinite(n) ? n : 0, currency);

  const isExempt = Boolean(
    selectedCustomer?.isTaxExempt &&
      (selectedCustomer as any).taxExemptionValid !== false &&
      (!(selectedCustomer as any).taxExemptionExpiry ||
        (selectedCustomer as any).taxExemptionExpiry >= validUntil)
  );

  const aiDraft = async () => {
    if (!customerId) { setAiError('Select a customer first.'); return; }
    if (!aiRequest.trim()) { setAiError('Describe the quoted items first.'); return; }
    setAiBusy(true); setAiError(null); setAiAction(null); setAiPreview([]);
    try {
      const res = await aiApi.proposeInvoice({ customerId: Number(customerId), request: aiRequest.trim() });
      setAiAction(res.action);
      setAiPreview(res.preview);
      setAiApplyConfirm(false);
    } catch (err: any) {
      setAiError(err?.message || 'AI quotation draft failed');
    } finally {
      setAiBusy(false);
    }
  };

  // AI never creates the quotation. It only fills the ordinary form, which the
  // user then saves through the normal (validated) path.
  const applyAiDraft = (applyMode: 'replace' | 'append') => {
    const drafted: Line[] = aiPreview.map((l, i) => ({
      id: `l-ai-${Date.now()}-${i}`,
      itemId: '',
      description: l.description,
      quantity: l.quantity,
      rate: l.rate,
      unitCost: null,
    }));
    setLines(prev => {
      const base = applyMode === 'append' ? prev.filter(l => l.description.trim().length > 0) : [];
      return [...base, ...drafted];
    });
    setAiAction(null);
    setAiPreview([]);
    setAiRequest('');
    setAiApplyConfirm(false);
    setMode('manual');
  };

  const addItem = (item: SearchItem) => {
    const firstVar = item.variants && item.variants.length > 0 ? item.variants[0] : null;
    setLines(prev => {
      const existing = prev.find(
        l =>
          l.itemId === String(item.id) &&
          (firstVar ? Number(l.variantId) === firstVar.id : !l.variantId)
      );
      if (existing) {
        return prev.map(l => (l.id === existing.id ? { ...l, quantity: l.quantity + 1 } : l));
      }
      return [
        ...prev,
        {
          id: `l-${Date.now()}-${item.id}-${firstVar ? firstVar.id : 'base'}`,
          itemId: String(item.id),
          variantId: firstVar ? firstVar.id : null,
          variantName: firstVar ? firstVar.variantName : null,
          description: firstVar ? `${item.name} — ${firstVar.variantName}` : item.name,
          quantity: 1,
          rate: firstVar && firstVar.salesPrice > 0 ? firstVar.salesPrice : item.price,
          unitCost: firstVar ? firstVar.cost : item.unitCost,
        },
      ];
    });
    setLastAdded(item);
  };

  // A desk job is quoted as a fixed-price line. Unlike an invoice, nothing is
  // posted to production here: a quotation is not a commitment, so no paper or
  // toner is issued until the order is real.
  const addQuickPrintJob = (draft: QuickPrintJobDraft) => {
    const jobLabel =
      draft.jobType === 'quick_photocopy'
        ? 'Quick Photocopy'
        : draft.jobType === 'type_and_printing'
        ? 'Type & Print'
        : 'General Print';
    const description = `${jobLabel} — ${draft.title} (${draft.pages} pp × ${draft.copies} copies, ${
      draft.printSide
    } · ${draft.estimate.sheetsUsed.toLocaleString()} sheets)`;
    setLines(prev => [
      ...prev,
      {
        id: `l-qp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        itemId: '',
        description,
        quantity: 1,
        rate: draft.estimate.sellingPriceTotal,
        unitCost: draft.estimate.totalCost,
        quickPrint: draft,
      },
    ]);
  };

  const updateLine = (id: string, patch: Partial<Line>) => {
    setLines(prev => prev.map(l => (l.id === id ? { ...l, ...patch } : l)));
  };
  const setLineNumberDraft = (id: string, field: 'quantity' | 'rate' | 'deposit', value: string) => {
    setLineNumberDrafts(prev => ({
      ...prev,
      [id]: { ...prev[id], [field]: value },
    }));
  };
  const commitLineNumber = (id: string, field: 'quantity' | 'rate' | 'deposit', fallback: number) => {
    const raw = lineNumberDrafts[id]?.[field];
    if (raw === undefined) return;
    const parsed = Number(raw);
    const value =
      field === 'quantity'
        ? Math.max(1, Number.isFinite(parsed) ? parsed : fallback)
        : field === 'deposit'
        ? Math.min(100, Math.max(0, Number.isFinite(parsed) ? parsed : fallback))
        : Math.max(0, Number.isFinite(parsed) ? parsed : fallback);
    if (field === 'deposit') updateLine(id, { depositPercent: value });
    else updateLine(id, { [field]: value } as Partial<Line>);
    setLineNumberDrafts(prev => {
      const next = { ...prev };
      const draft = { ...next[id] };
      delete draft[field];
      if (Object.keys(draft).length === 0) delete next[id];
      else next[id] = draft;
      return next;
    });
  };
  const removeLine = (id: string) => {
    setLines(prev => prev.filter(l => l.id !== id));
    setExpandedLineId(prev => (prev === id ? null : prev));
  };

  // ── Totals (deterministic, fixed precision) ────────────────────────────────
  const lineAmounts4 = lines.map(l => to4((Number(l.quantity) || 0) * (Number(l.rate) || 0)));
  const subtotal4 = lineAmounts4.reduce((a, b) => a + b, 0);
  const subtotal = subtotal4 / SCALE;
  const hasUnknownCost = lines.some(
    l => l.description.trim().length > 0 && l.unitCost == null
  );
  const costKnown = !hasUnknownCost;
  const cost = costKnown
    ? lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitCost) || 0), 0)
    : 0;

  const rawDiscount = Number(discountValue) || 0;
  const discountAmount =
    rawDiscount <= 0
      ? 0
      : Math.min(subtotal, Math.max(0, discountMode === '%' ? (subtotal * rawDiscount) / 100 : rawDiscount));
  const discount4 = to4(discountAmount);
  const discountedTotal4 = Math.max(0, subtotal4 - discount4);
  const allocated4 = allocateByLargestRemainder(lineAmounts4, discountedTotal4);

  const otherChargesValue = otherChargesEnabled ? Math.max(0, Number(otherCharges) || 0) : 0;
  const net = subtotal - discountAmount + otherChargesValue;
  const taxRate = isExempt ? 0 : Math.max(0, taxPercent) / 100;
  const taxAmount = Math.max(0, net) * taxRate;
  const total = Math.max(0, net) + taxAmount;
  const grossProfit = costKnown ? net - cost : null;
  const grossMarginPct = costKnown && grossProfit != null && net > 0 ? (grossProfit / net) * 100 : null;

  const depositTotal = lines.reduce((sum, l) => {
    const pct = Math.max(0, Math.min(100, Number(l.depositPercent) || 0));
    return sum + ((Number(l.quantity) || 0) * (Number(l.rate) || 0) * pct) / 100;
  }, 0);

  const totalQty = lines.reduce((s, l) => s + (Number(l.quantity) || 0), 0);
  const validLineCount = lines.filter(l => l.description.trim().length > 0).length;
  const unitsLeft = (() => {
    if (!lastAdded || !lastAdded.isStockManaged || lastAdded.onHand == null) return null;
    const itemLines = lines.filter(l => l.itemId === lastAdded.id);
    const activeLine = [...itemLines].reverse().find(l => l.variantId != null);
    if (activeLine && lastAdded.variants && lastAdded.variants.length > 0) {
      const matchedVar = lastAdded.variants.find(v => v.id === Number(activeLine.variantId));
      if (matchedVar && matchedVar.onHand != null) {
        const inQuote = itemLines
          .filter(l => Number(l.variantId) === matchedVar.id)
          .reduce((s, l) => s + l.quantity, 0);
        return Math.max(0, matchedVar.onHand - inQuote);
      }
    }
    const inQuote = itemLines.reduce((s, l) => s + l.quantity, 0);
    return Math.max(0, lastAdded.onHand - inQuote);
  })();

  const isDirty =
    validLineCount > 0 ||
    notes.trim().length > 0 ||
    title.trim().length > 0 ||
    discountValue.trim().length > 0 ||
    (otherChargesEnabled && otherCharges.trim().length > 0);

  const beforeClose = async () => {
    if (!isDirty || submitting) return true;
    return appDialog.confirm({
      title: 'Discard unsaved quotation?',
      message: 'You have unsaved line items or notes on this quotation. Discard your changes and close?',
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
      destructive: true,
    });
  };

  const canSave = Boolean(customerId) && validLineCount > 0 && !loading;

  const handleSave = async () => {
    if (!canSave) return;
    setSubmitting(true);
    setError(null);
    try {
      // The document-level discount is folded into each line rate before saving
      // so the persisted quotation total matches the preview exactly.
      const payloadLines: QuoteLinePayload[] = lines
        .map((l, idx) => ({ l, idx }))
        .filter(({ l }) => l.description.trim().length > 0)
        .map(({ l, idx }) => {
          const qty = Number(l.quantity) || 0;
          const effectiveRate = qty > 0 ? allocated4[idx] / qty / SCALE : 0;
          return {
            itemId: l.itemId ? Number(l.itemId) : null,
            variantId: l.variantId ?? null,
            variantName: l.variantName ?? null,
            description: l.description.trim(),
            quantity: String(l.quantity),
            rate: String(Number(Math.max(0, effectiveRate).toFixed(4))),
            printSpec: hasSpec(l.printSpec) ? l.printSpec : null,
            depositPercent: l.depositPercent ?? 0,
            preDeliveryInvoiceAllowed:
              Boolean(l.preDeliveryInvoiceAllowed) || Number(l.depositPercent ?? 0) > 0,
          };
        });
      if (otherChargesValue > 0) {
        payloadLines.push({
          itemId: null,
          description: 'Other charges',
          quantity: '1',
          rate: String(otherChargesValue),
        });
      }

      const created = await quoteApi.create({
        customerId: Number(customerId),
        ...(selectedBranch ? { branchId: selectedBranch.id, branchName: selectedBranch.branchName } : {}),
        title: title.trim() || `Quotation for ${selectedCustomer?.companyName || 'customer'}`,
        validUntil: validUntil || null,
        notes: withBranchNote(notes, selectedBranch) || null,
        taxRate: isExempt ? 0 : Math.max(0, taxPercent),
        lines: payloadLines,
      } as any);
      const quoteNum = created?.quote?.quote_number || 'Recorded';
      const quoteTitle = title.trim() || `Quotation for ${selectedCustomer?.companyName || 'customer'}`;
      triggerShortcutNotice?.(`Created Quotation ${created?.quote?.quote_number || ''}`);
      showTransactionSuccess?.({
        title: 'Quotation Created Successfully',
        subtitle: 'Saved and ready to send or convert to a sales order.',
        documentType: 'Quotation',
        documentNumber: quoteNum,
        amountLabel: fmt(total),
        statusLabel: 'Draft',
        details: [
          { label: 'Customer', value: selectedCustomer?.companyName || '—', emphasis: true },
          ...(selectedBranch ? [{ label: 'Branch', value: selectedBranch.branchName }] : []),
          { label: 'Title', value: quoteTitle },
          ...(validUntil ? [{ label: 'Valid Until', value: validUntil, mono: true }] : []),
          { label: 'Line Items', value: `${payloadLines.length} item${payloadLines.length === 1 ? '' : 's'}` },
        ],
        sendPayload: {
          documentType: 'Quotation',
          documentNumber: quoteNum,
          title: quoteTitle,
          recipientName: selectedCustomer?.companyName,
          recipientEmail: selectedCustomer?.email || undefined,
          recipientPhone: selectedCustomer?.phone || undefined,
          amountLabel: fmt(total),
          statusLabel: 'Draft',
          dateLabel: validUntil || undefined,
        },
      });
      onCreated?.(created);
      close();
    } catch (e: any) {
      setError(e?.message || 'Failed to create quotation');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
    <ModalShell
      open={open}
      onClose={close}
      beforeClose={beforeClose}
      size="4xl"
      titleId="quote-modal-title"
      className="min-[600px]:max-w-[1040px]"
    >
      <ModalHeader
        title="New Quotation"
        subtitle="Quote a customer for printing products or services"
        icon={<FileText className="h-4 w-4" />}
        onClose={() => {
          void (async () => {
            if (await beforeClose()) close();
          })();
        }}
        titleId="quote-modal-title"
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto min-[900px]:flex-row min-[900px]:overflow-hidden">
        {/* Sidebar */}
        <aside className="space-y-4 border-b border-slate-200 bg-slate-50/70 p-4 text-body dark:border-white/[0.08] dark:bg-slate-900/50 min-[900px]:min-h-0 min-[900px]:w-[290px] min-[900px]:shrink-0 min-[900px]:overflow-y-auto min-[900px]:border-b-0 min-[900px]:border-r">
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 text-2xs font-medium uppercase tracking-[0.1em] text-brand-600 dark:text-brand-400">
              <span>Customer</span>
              <span className="h-px flex-1 bg-slate-200 dark:bg-white/[0.08]" />
            </div>
            <div>
              <label className="mb-1.5 block text-2xs font-medium text-slate-600 dark:text-slate-300" htmlFor="quote-customer">
                Quote to <span className="text-rose-600 dark:text-rose-400">*</span>
              </label>
              <select
                id="quote-customer"
                value={customerId}
                onChange={e => setCustomerId(e.target.value)}
                className="app-input"
                required
                disabled={loading}
              >
                {customers.length === 0 && <option value="">No customers</option>}
                {customers.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.companyName}
                  </option>
                ))}
              </select>
            </div>
            <CustomerBranchSelect
              id="quote-customer-branch"
              label="Branch / Sub-branch"
              branches={customerBranches}
              value={selectedBranchId}
              onChange={setSelectedBranchId}
              loading={branchesLoading}
              disabled={loading}
            />
            {selectedCustomer && (
              <div className="surface border-l-[3px] border-l-brand-600 p-3.5 text-caption">
                <div className="font-semibold text-slate-900 dark:text-white">{selectedCustomer.companyName}</div>
                {selectedBranch && (
                  <div className="mt-0.5 text-2xs font-medium text-brand-700 dark:text-brand-300">
                    Branch: {selectedBranch.branchName}
                  </div>
                )}
                {(selectedBranch?.phone || selectedCustomer.phone) && (
                  <div className="text-slate-500 dark:text-slate-400">{selectedBranch?.phone || selectedCustomer.phone}</div>
                )}
                <div className="mt-2.5 flex items-center justify-between border-t border-dashed border-slate-200 pt-2 text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
                  <span>Current balance</span>
                  <span className="font-mono font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                    {fmt(selectedCustomer.balance || 0)}
                  </span>
                </div>
              </div>
            )}
            {customers.length === 0 && !loading && (
              <p className="text-caption text-slate-500 dark:text-slate-400">Add a customer in Customers before quoting.</p>
            )}
          </div>

          <div className="space-y-3">
            <div className="flex items-center gap-2 text-2xs font-medium uppercase tracking-[0.1em] text-brand-600 dark:text-brand-400">
              <span>Quotation details</span>
              <span className="h-px flex-1 bg-slate-200 dark:bg-white/[0.08]" />
            </div>
            <div>
              <label className="mb-1.5 block text-2xs font-medium text-slate-600 dark:text-slate-300" htmlFor="quote-number">
                Quotation number
              </label>
              <input
                id="quote-number"
                value="Assigned on save"
                placeholder="Auto-generated"
                disabled
                className="app-input font-mono"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-2xs font-medium text-slate-600 dark:text-slate-300" htmlFor="quote-title">
                Title
              </label>
              <input
                id="quote-title"
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder="e.g. Annual report printing"
                className="app-input"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1.5 block text-2xs font-medium text-slate-600 dark:text-slate-300" htmlFor="quote-validity">
                  Valid for
                </label>
                <select id="quote-validity" value={validity} onChange={e => setValidity(e.target.value)} className="app-input">
                  {VALIDITY_OPTIONS.map(t => (
                    <option key={t.label} value={t.label}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-2xs font-medium text-slate-600 dark:text-slate-300" htmlFor="quote-valid">
                  Valid until <span className="text-rose-600 dark:text-rose-400">*</span>
                </label>
                <input
                  id="quote-valid"
                  type="date"
                  value={validUntil}
                  onChange={e => setValidUntil(e.target.value)}
                  className="app-input font-mono"
                  required
                />
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2 text-2xs font-medium uppercase tracking-[0.1em] text-brand-600 dark:text-brand-400">
              <span>Notes</span>
              <span className="h-px flex-1 bg-slate-200 dark:bg-white/[0.08]" />
            </div>
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={3}
              placeholder="Scope, terms or a note for the customer…"
              className="app-input !h-auto resize-none py-2"
            />
          </div>
        </aside>

        {/* Line items */}
        <section className="min-w-0 space-y-3.5 p-4 min-[600px]:p-5 min-[900px]:min-h-0 min-[900px]:flex-1 min-[900px]:overflow-y-auto">
          <div className="flex items-center gap-2 text-2xs font-medium uppercase tracking-[0.1em] text-brand-600 dark:text-brand-400">
            <span>Line items</span>
            <span className="h-px flex-1 bg-slate-200 dark:bg-white/[0.08]" />
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setQuickPrintOpen(true)}
              className="inline-flex h-[34px] items-center gap-[7px] rounded-full border border-slate-200 bg-white px-[13px] text-body font-medium text-slate-900 transition-colors hover:border-brand-600 hover:bg-brand-50 dark:border-white/10 dark:bg-slate-900 dark:text-white dark:hover:bg-brand-800"
            >
              <Copy className="h-3.5 w-3.5" /> Quick Photocopy / Print
            </button>
            <button
              type="button"
              onClick={() => { setMode(m => (m === 'ai' ? 'manual' : 'ai')); }}
              className={`inline-flex h-[34px] items-center gap-[7px] rounded-full border px-[13px] text-body font-medium transition-colors ${
                mode === 'ai'
                  ? 'border-amber-500 bg-[linear-gradient(120deg,#fbf1d9_0%,#e3f1ef_100%)] text-slate-900 dark:bg-[linear-gradient(120deg,rgba(232,177,60,0.15)_0%,rgba(42,163,155,0.15)_100%)] dark:text-white'
                  : 'border-slate-200 bg-white text-slate-900 hover:border-brand-600 hover:bg-brand-50 dark:border-white/10 dark:bg-slate-900 dark:text-white'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-700" /> AI Quote
            </button>
          </div>

          {mode === 'ai' && (
            <div className="rounded-lg border border-amber-300/70 bg-amber-50/70 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
              <div className="flex gap-2">
                <input
                  value={aiRequest}
                  aria-label="Describe the quotation"
                  onChange={e => setAiRequest(e.target.value)}
                  placeholder="Describe the quotation (e.g. 500 A4 flyers + 2 reams A4 80gsm)"
                  className="app-input flex-1"
                />
                <button
                  type="button"
                  onClick={aiDraft}
                  disabled={aiBusy}
                  className="inline-flex h-9 shrink-0 items-center rounded-[9px] bg-brand-600 px-3.5 text-body font-semibold text-white transition-colors hover:bg-brand-700 disabled:opacity-45"
                >
                  {aiBusy ? 'Working…' : 'AI draft'}
                </button>
              </div>
              {aiError && <div className="mt-2 text-2xs text-rose-600 dark:text-rose-400">{aiError}</div>}
              {aiAction && (
                <div className="mt-2.5 space-y-1.5">
                  <div className="text-2xs font-semibold text-brand-700 dark:text-brand-300">
                    Review the AI draft, then apply it to the form:
                  </div>
                  {aiPreview.map((l, i) => (
                    <div key={i} className="flex justify-between text-2xs text-slate-600 dark:text-slate-300">
                      <span className="truncate">{l.description}</span>
                      <span className="font-mono tabular-nums">{l.quantity} × {fmt(l.rate)}</span>
                    </div>
                  ))}
                  {!aiApplyConfirm ? (
                    <button
                      type="button"
                      onClick={() => (validLineCount > 0 ? setAiApplyConfirm(true) : applyAiDraft('replace'))}
                      disabled={aiBusy}
                      className="inline-flex h-8 items-center rounded-[9px] bg-brand-600 px-3 text-2xs font-semibold text-white hover:bg-brand-700 disabled:opacity-45"
                    >
                      Apply draft to form
                    </button>
                  ) : (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span className="text-2xs text-slate-600 dark:text-slate-300">Existing lines present —</span>
                      <button type="button" onClick={() => applyAiDraft('replace')} className="inline-flex h-8 items-center rounded-[9px] bg-rose-600 px-3 text-2xs font-semibold text-white hover:bg-rose-700">Replace</button>
                      <button type="button" onClick={() => applyAiDraft('append')} className="inline-flex h-8 items-center rounded-[9px] bg-brand-600 px-3 text-2xs font-semibold text-white hover:bg-brand-700">Append</button>
                      <button type="button" onClick={() => setAiApplyConfirm(false)} className="inline-flex h-8 items-center rounded-[9px] border border-slate-200 px-3 text-2xs font-semibold text-slate-700 dark:border-white/10 dark:text-slate-300">Cancel</button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="relative z-20 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <SearchDropdown label="Item" placeholder="Search inventory…" items={itemCatalog} onPick={addItem} formatMoney={fmt} />
            <SearchDropdown label="Services" placeholder="Search services…" items={serviceCatalog} onPick={addItem} formatMoney={fmt} />
            <SearchDropdown label="Exams" placeholder="Search examinations…" items={examCatalog as any} onPick={addItem} formatMoney={fmt} />
          </div>

          <div className="flex items-center gap-2.5 text-caption text-slate-500 dark:text-slate-400">
            <span>
              Units left:{' '}
              <span className="font-mono font-medium text-slate-700 dark:text-slate-200">
                {lastAdded && !lastAdded.isStockManaged
                  ? lastAdded.itemType === 'printed_product'
                    ? 'Non-stock (Made to order)'
                    : 'Non-stock (Service)'
                  : unitsLeft == null
                  ? '—'
                  : unitsLeft}
              </span>
            </span>
            <span className="text-slate-300 dark:text-slate-700">|</span>
            <span className="text-brand-600 dark:text-brand-400">Pricing is indicative until the quote is accepted</span>
          </div>

          {isMobileLines ? (
            <div className="space-y-2.5">
              {lines.map((line, idx) => {
                const expanded = expandedLineId === line.id;
                const spec = line.printSpec || {};
                const specSummary = [spec.paper, spec.substrate, spec.dimensions, spec.sidesOrColors, spec.finishing, spec.artworkProofStatus]
                  .filter(v => String(v ?? '').trim().length > 0)
                  .join(' · ');
                const catItem = line.itemId ? catalog.find(c => c.id === line.itemId) : undefined;
                const variants = catItem?.variants || [];
                return (
                  <div
                    key={line.id}
                    className="surface space-y-2.5 p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="mt-1 font-mono text-2xs font-bold text-slate-400">#{idx + 1}</span>
                      <input
                        value={line.description}
                        aria-label={`Description for line ${idx + 1}`}
                        onChange={e => updateLine(line.id, { description: e.target.value })}
                        placeholder="Line description"
                        className="app-input flex-1"
                      />
                      <button
                        type="button"
                        onClick={() => removeLine(line.id)}
                        aria-label={`Remove line ${idx + 1}`}
                        className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    {variants.length > 0 && (
                      <select
                        aria-label={`Variant for line ${idx + 1}`}
                        value={line.variantId ? String(line.variantId) : ''}
                        onChange={e => {
                          const picked = variants.find(v => String(v.id) === e.target.value);
                          if (!picked || !catItem) return;
                          updateLine(line.id, {
                            variantId: picked.id,
                            variantName: picked.variantName,
                            description: `${catItem.name} — ${picked.variantName}`,
                            rate: picked.salesPrice > 0 ? picked.salesPrice : catItem.price,
                            unitCost: picked.cost,
                          });
                          setLastAdded(catItem);
                        }}
                        className="app-input text-xs"
                      >
                        {variants.map(v => (
                          <option key={v.id} value={String(v.id)}>
                            {v.variantName} ({fmt(v.salesPrice > 0 ? v.salesPrice : catItem?.price ?? 0)})
                          </option>
                        ))}
                      </select>
                    )}
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <span className="mb-1 block text-2xs font-semibold uppercase tracking-wide text-slate-500">Qty</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          aria-label={`Quantity for line ${idx + 1}`}
                          value={lineNumberDrafts[line.id]?.quantity ?? String(line.quantity)}
                          onChange={e => {
                            if (/^\d*$/.test(e.target.value)) {
                              setLineNumberDraft(line.id, 'quantity', e.target.value);
                            }
                          }}
                          onBlur={() => commitLineNumber(line.id, 'quantity', line.quantity)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') e.currentTarget.blur();
                          }}
                          className="app-input app-input-mono text-right"
                        />
                      </div>
                      <div>
                        <span className="mb-1 block text-2xs font-semibold uppercase tracking-wide text-slate-500">Price</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          pattern="[0-9]*[.]?[0-9]*"
                          aria-label={`Price for line ${idx + 1}`}
                          value={lineNumberDrafts[line.id]?.rate ?? String(line.rate)}
                          onChange={e => {
                            if (/^\d*(?:\.\d*)?$/.test(e.target.value)) {
                              setLineNumberDraft(line.id, 'rate', e.target.value);
                            }
                          }}
                          onBlur={() => commitLineNumber(line.id, 'rate', line.rate)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') e.currentTarget.blur();
                          }}
                          className="app-input app-input-mono text-right"
                        />
                      </div>
                      <div>
                        <span className="mb-1 block text-2xs font-semibold uppercase tracking-wide text-slate-500">Amount</span>
                        <div className="flex h-10 items-center justify-end rounded-lg bg-slate-50 px-2.5 font-mono text-xs font-semibold tabular-nums text-slate-900 dark:bg-white/[0.04] dark:text-white">
                          {fmt(line.quantity * line.rate)}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-2xs text-slate-500 dark:text-slate-400">
                        {specSummary && <span className="truncate">{specSummary}</span>}
                        {Number(line.depositPercent || 0) > 0 && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                            Deposit {line.depositPercent}%
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setExpandedLineId(expanded ? null : line.id)}
                        aria-label={`Print specs for line ${idx + 1}`}
                        aria-expanded={expanded}
                        className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2.5 text-2xs font-semibold transition-colors ${
                          expanded
                            ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300'
                            : 'border-slate-200 text-slate-600 dark:border-white/10 dark:text-slate-300'
                        }`}
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                        Print specs
                      </button>
                    </div>
                    {expanded && (
                      <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/80 p-2.5 dark:border-white/10 dark:bg-white/[0.03]">
                        <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2">
                          <label className="block">
                            <span className="mb-1 block text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500">Paper</span>
                            <input value={spec.paper || ''} onChange={e => updateLine(line.id, { printSpec: { ...spec, paper: e.target.value } })} placeholder="e.g. 170gsm gloss" className="app-input w-full" />
                          </label>
                          <label className="block">
                            <span className="mb-1 block text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500">Dimensions</span>
                            <input value={spec.dimensions || ''} onChange={e => updateLine(line.id, { printSpec: { ...spec, dimensions: e.target.value } })} placeholder="e.g. A4" className="app-input w-full" />
                          </label>
                          <label className="block">
                            <span className="mb-1 block text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500">Sides / colours</span>
                            <input value={spec.sidesOrColors || ''} onChange={e => updateLine(line.id, { printSpec: { ...spec, sidesOrColors: e.target.value } })} placeholder="e.g. 2 sides, full colour" className="app-input w-full" />
                          </label>
                          <label className="block">
                            <span className="mb-1 block text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500">Finishing</span>
                            <input value={spec.finishing || ''} onChange={e => updateLine(line.id, { printSpec: { ...spec, finishing: e.target.value } })} placeholder="e.g. Matt laminate" className="app-input w-full" />
                          </label>
                          <label className="block">
                            <span className="mb-1 block text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500">Artwork / proof</span>
                            <input value={spec.artworkProofStatus || ''} onChange={e => updateLine(line.id, { printSpec: { ...spec, artworkProofStatus: e.target.value } })} placeholder="e.g. Artwork received" className="app-input w-full" />
                          </label>
                          <label className="block">
                            <span className="mb-1 block text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500">Deposit %</span>
                            <input
                              type="text"
                              inputMode="decimal"
                              aria-label={`Deposit percent for line ${idx + 1}`}
                              value={lineNumberDrafts[line.id]?.deposit ?? String(line.depositPercent ?? 0)}
                              onChange={e => {
                                if (/^\d*(?:\.\d*)?$/.test(e.target.value)) {
                                  setLineNumberDraft(line.id, 'deposit', e.target.value);
                                }
                              }}
                              onBlur={() => commitLineNumber(line.id, 'deposit', Number(line.depositPercent ?? 0))}
                              onKeyDown={e => {
                                if (e.key === 'Enter') e.currentTarget.blur();
                              }}
                              className="app-input w-full text-right font-mono tabular-nums"
                            />
                          </label>
                        </div>
                        <label className="flex cursor-pointer items-center gap-2 text-2xs text-slate-700 dark:text-slate-300">
                          <input
                            type="checkbox"
                            checked={Boolean(line.preDeliveryInvoiceAllowed) || Number(line.depositPercent || 0) > 0}
                            onChange={e => updateLine(line.id, { preDeliveryInvoiceAllowed: e.target.checked })}
                            className="h-4 w-4 rounded border-slate-300 accent-brand-600"
                          />
                          Allow milestone / pre-delivery billing
                        </label>
                      </div>
                    )}
                  </div>
                );
              })}
              {validLineCount === 0 && (
                <div className="surface px-3 py-4 text-center text-caption text-slate-500 dark:text-slate-400">
                  Search for an item above, or type a description to add the first line
                </div>
              )}
            </div>
          ) : (
            <div className="surface relative z-0 overflow-x-auto">
              <table className="data-table min-w-[680px]">
                <thead>
                  <tr>
                    <th className="w-11 text-center">SN</th>
                    <th>Description</th>
                    <th className="w-24 text-right numeric-cell">Qty</th>
                    <th className="w-28 text-right numeric-cell">Price</th>
                    <th className="w-32 text-right numeric-cell">Amount</th>
                    <th className="w-20" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, idx) => {
                    const expanded = expandedLineId === line.id;
                    const spec = line.printSpec || {};
                    const specSummary = [spec.paper, spec.substrate, spec.dimensions, spec.sidesOrColors, spec.finishing, spec.artworkProofStatus]
                      .filter(v => String(v ?? '').trim().length > 0)
                      .join(' · ');
                    return (
                      <React.Fragment key={line.id}>
                        <tr>
                          <td className="w-11 text-center font-mono tabular-nums text-slate-500">{idx + 1}</td>
                          <td>
                            <input
                              value={line.description}
                              aria-label={`Description for line ${idx + 1}`}
                              onChange={e => updateLine(line.id, { description: e.target.value })}
                              placeholder="Description"
                              className="w-full rounded border-0 bg-transparent px-1.5 py-1 text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-brand-500 dark:text-slate-100"
                            />
                            {(() => {
                              const catItem = line.itemId ? catalog.find(c => c.id === line.itemId) : undefined;
                              const variants = catItem?.variants || [];
                              if (variants.length === 0) return null;
                              return (
                                <div className="px-1.5 pb-1">
                                  <select
                                    aria-label={`Variant for line ${idx + 1}`}
                                    value={line.variantId ? String(line.variantId) : ''}
                                    onChange={e => {
                                      const picked = variants.find(v => String(v.id) === e.target.value);
                                      if (!picked || !catItem) return;
                                      updateLine(line.id, {
                                        variantId: picked.id,
                                        variantName: picked.variantName,
                                        description: `${catItem.name} — ${picked.variantName}`,
                                        rate: picked.salesPrice > 0 ? picked.salesPrice : catItem.price,
                                        unitCost: picked.cost,
                                      });
                                      setLastAdded(catItem);
                                    }}
                                    className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-2xs font-medium text-slate-700 outline-none focus:border-brand-500 dark:border-white/10 dark:bg-slate-800 dark:text-slate-200"
                                  >
                                    {variants.map(v => (
                                      <option key={v.id} value={String(v.id)}>
                                        {v.variantName} ({fmt(v.salesPrice > 0 ? v.salesPrice : catItem?.price ?? 0)})
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              );
                            })()}
                            {(specSummary || Number(line.depositPercent || 0) > 0) && (
                              <div className="flex flex-wrap items-center gap-1.5 px-1.5 pb-1 text-2xs text-slate-500 dark:text-slate-400">
                                {specSummary && <span className="truncate">{specSummary}</span>}
                                {Number(line.depositPercent || 0) > 0 && (
                                  <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                                    Deposit {line.depositPercent}%
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="w-24 text-right numeric-cell">
                            <input
                              type="text"
                              inputMode="numeric"
                              pattern="[0-9]*"
                              aria-label={`Quantity for line ${idx + 1}`}
                              value={lineNumberDrafts[line.id]?.quantity ?? String(line.quantity)}
                              onChange={e => {
                                if (/^\d*$/.test(e.target.value)) {
                                  setLineNumberDraft(line.id, 'quantity', e.target.value);
                                }
                              }}
                              onBlur={() => commitLineNumber(line.id, 'quantity', line.quantity)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') e.currentTarget.blur();
                              }}
                              className="w-full rounded border-0 bg-transparent px-0 py-1 text-right font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-1 focus:ring-brand-500 dark:text-slate-100"
                            />
                          </td>
                          <td className="w-28 text-right numeric-cell">
                            <input
                              type="text"
                              inputMode="decimal"
                              pattern="[0-9]*[.]?[0-9]*"
                              aria-label={`Price for line ${idx + 1}`}
                              value={lineNumberDrafts[line.id]?.rate ?? String(line.rate)}
                              onChange={e => {
                                if (/^\d*(?:\.\d*)?$/.test(e.target.value)) {
                                  setLineNumberDraft(line.id, 'rate', e.target.value);
                                }
                              }}
                              onBlur={() => commitLineNumber(line.id, 'rate', line.rate)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') e.currentTarget.blur();
                              }}
                              className="w-full rounded border-0 bg-transparent px-0 py-1 text-right font-mono tabular-nums text-slate-900 focus:outline-none focus:ring-1 focus:ring-brand-500 dark:text-slate-100"
                            />
                          </td>
                          <td className="w-32 text-right numeric-cell font-mono font-medium tabular-nums whitespace-nowrap text-slate-900 dark:text-white">
                            {fmt(line.quantity * line.rate)}
                          </td>
                          <td className="text-center">
                            <div className="inline-flex items-center gap-0.5">
                              <button
                                type="button"
                                onClick={() => setExpandedLineId(expanded ? null : line.id)}
                                aria-label={`Print specs for line ${idx + 1}`}
                                aria-expanded={expanded}
                                className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                                  expanded
                                    ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300'
                                    : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/[0.06] dark:hover:text-slate-200'
                                }`}
                              >
                                <SlidersHorizontal className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeLine(line.id)}
                                aria-label={`Remove line ${idx + 1}`}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                        {expanded && (
                          <tr>
                            <td colSpan={6} className="!bg-slate-50/70 dark:!bg-white/[0.02]">
                              <div className="space-y-2.5 px-2 py-2">
                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                                  <label className="block">
                                    <span className="mb-1 block text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500">Paper</span>
                                    <input value={spec.paper || ''} onChange={e => updateLine(line.id, { printSpec: { ...spec, paper: e.target.value } })} placeholder="e.g. 170gsm gloss" className="app-input w-full" />
                                  </label>
                                  <label className="block">
                                    <span className="mb-1 block text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500">Dimensions</span>
                                    <input value={spec.dimensions || ''} onChange={e => updateLine(line.id, { printSpec: { ...spec, dimensions: e.target.value } })} placeholder="e.g. A4" className="app-input w-full" />
                                  </label>
                                  <label className="block">
                                    <span className="mb-1 block text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500">Sides / colours</span>
                                    <input value={spec.sidesOrColors || ''} onChange={e => updateLine(line.id, { printSpec: { ...spec, sidesOrColors: e.target.value } })} placeholder="e.g. 2 sides, full colour" className="app-input w-full" />
                                  </label>
                                  <label className="block">
                                    <span className="mb-1 block text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500">Finishing</span>
                                    <input value={spec.finishing || ''} onChange={e => updateLine(line.id, { printSpec: { ...spec, finishing: e.target.value } })} placeholder="e.g. Matt laminate" className="app-input w-full" />
                                  </label>
                                  <label className="block">
                                    <span className="mb-1 block text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500">Artwork / proof</span>
                                    <input value={spec.artworkProofStatus || ''} onChange={e => updateLine(line.id, { printSpec: { ...spec, artworkProofStatus: e.target.value } })} placeholder="e.g. Artwork received" className="app-input w-full" />
                                  </label>
                                  <label className="block">
                                    <span className="mb-1 block text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500">Deposit %</span>
                                    <input
                                      type="text"
                                      inputMode="decimal"
                                      aria-label={`Deposit percent for line ${idx + 1}`}
                                      value={lineNumberDrafts[line.id]?.deposit ?? String(line.depositPercent ?? 0)}
                                      onChange={e => {
                                        if (/^\d*(?:\.\d*)?$/.test(e.target.value)) {
                                          setLineNumberDraft(line.id, 'deposit', e.target.value);
                                        }
                                      }}
                                      onBlur={() => commitLineNumber(line.id, 'deposit', Number(line.depositPercent ?? 0))}
                                      onKeyDown={e => {
                                        if (e.key === 'Enter') e.currentTarget.blur();
                                      }}
                                      className="app-input w-full text-right font-mono tabular-nums"
                                    />
                                  </label>
                                </div>
                                <div className="flex flex-wrap items-center justify-between gap-3">
                                  <span className="text-2xs text-slate-500 dark:text-slate-400">{specSummary || 'No print specs yet'}</span>
                                  <label className="flex cursor-pointer items-center gap-2 text-2xs text-slate-700 dark:text-slate-300">
                                    <input
                                      type="checkbox"
                                      checked={Boolean(line.preDeliveryInvoiceAllowed) || Number(line.depositPercent || 0) > 0}
                                      onChange={e => updateLine(line.id, { preDeliveryInvoiceAllowed: e.target.checked })}
                                      className="h-3.5 w-3.5 rounded border-slate-300 accent-brand-600"
                                    />
                                    Allow milestone / pre-delivery billing
                                  </label>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
              {validLineCount === 0 && (
                <div className="border-t border-slate-200/80 px-3 py-3 text-center text-caption text-slate-500 dark:border-white/[0.06] dark:text-slate-400">
                  Search for an item above, or type a description to add the first line
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="rounded-md bg-brand-50 px-2.5 py-1 font-mono text-2xs font-medium text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">
                {validLineCount} item{validLineCount === 1 ? '' : 's'}
              </span>
              <span className="rounded-md bg-brand-50 px-2.5 py-1 font-mono text-2xs font-medium text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">
                {totalQty} qty
              </span>
            </div>
            <div className="text-2xs font-semibold uppercase tracking-[0.08em] text-slate-500 dark:text-slate-400">
              SUBTOTAL <span className="ml-2 font-mono text-[16px] font-semibold tabular-nums text-slate-900 dark:text-white">{fmt(subtotal)}</span>
            </div>
          </div>

          <div className="grid grid-cols-1 items-start gap-5 md:grid-cols-[1fr_320px]">
            <div className="flex flex-col gap-3">
              <label className="flex cursor-pointer items-center gap-2 text-body text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={otherChargesEnabled}
                  onChange={e => setOtherChargesEnabled(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 accent-brand-600"
                />
                Other charges
              </label>
              {otherChargesEnabled && (
                <div className="flex items-center gap-2.5">
                  <label htmlFor="quote-other" className="w-16 text-caption text-slate-500 dark:text-slate-400">Amount</label>
                  <input
                    id="quote-other"
                    type="number"
                    min={0}
                    value={otherCharges}
                    onChange={e => setOtherCharges(e.target.value)}
                    placeholder="0.00"
                    className="app-input !w-28 text-right font-mono tabular-nums"
                  />
                </div>
              )}
              <div className="flex items-center gap-2.5">
                <span className="w-16 text-caption text-slate-500 dark:text-slate-400">Discount</span>
                <div className="inline-flex rounded-[10px] bg-brand-50 p-[3px] dark:bg-brand-500/10" role="group" aria-label="Discount type">
                  {(['K', '%'] as const).map(m => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={discountMode === m}
                      onClick={() => setDiscountMode(m)}
                      className={`min-w-[38px] rounded-lg px-3 py-1.5 font-mono text-2xs font-semibold transition-colors ${
                        discountMode === m
                          ? 'bg-brand-600 text-white shadow-sm'
                          : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
                <input
                  id="quote-discount"
                  type="number"
                  min={0}
                  aria-label="Discount value"
                  value={discountValue}
                  onChange={e => setDiscountValue(e.target.value)}
                  placeholder="0.00"
                  className="app-input !w-28 text-right font-mono tabular-nums"
                />
              </div>
              <div className="flex items-center gap-2.5">
                <label htmlFor="quote-tax-display" className="w-16 text-caption text-slate-500 dark:text-slate-400">Tax %</label>
                <input
                  id="quote-tax-display"
                  type="number"
                  value={isExempt ? 0 : taxPercent}
                  disabled
                  readOnly
                  className="app-input !w-28 text-right font-mono tabular-nums"
                />
                <span className="text-2xs text-slate-500 dark:text-slate-400">
                  {isExempt ? 'Tax exempt' : 'Company tax policy'}
                </span>
              </div>
              {depositTotal > 0 && (
                <InlineAlert tone="info">
                  Deposit on acceptance <strong className="font-semibold">{fmt(depositTotal)}</strong> across
                  deposit-bearing lines.
                </InlineAlert>
              )}
            </div>

            <div className="modal-paper space-y-2 p-3.5 text-caption">
              <div className="modal-section-title">
                <span>Quote &amp; margin preview</span>
              </div>
              {discountAmount > 0 && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Discount{discountMode === '%' ? ` (${discountValue}%)` : ''}</span>
                  <span className="font-mono tabular-nums text-rose-600 dark:text-rose-400">−{fmt(discountAmount)}</span>
                </div>
              )}
              {otherChargesValue > 0 && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Other charges</span>
                  <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">{fmt(otherChargesValue)}</span>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Cost of Sales</span>
                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                  {costKnown ? fmt(cost) : 'Unavailable'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">
                  Gross Profit{costKnown && grossMarginPct != null ? ` (${grossMarginPct.toFixed(2)}%)` : ''}
                </span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    costKnown
                      ? (grossProfit ?? 0) >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                      : 'text-slate-500'
                  }`}
                >
                  {costKnown && grossProfit != null ? fmt(grossProfit) : 'Unavailable'}
                </span>
              </div>
              {!costKnown && (
                <p className="text-2xs text-slate-500 dark:text-slate-400">
                  Cost unavailable for one or more lines; profit is shown once authoritative costing is known.
                </p>
              )}
              {costKnown && grossProfit != null && grossProfit < 0 && (
                <p className="text-2xs font-medium text-rose-600 dark:text-rose-400">
                  Cost of sales exceeds net revenue — review BOM material quantities/costs or selling price.
                </p>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Sales Tax ({isExempt ? 0 : taxPercent}%)</span>
                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">{fmt(taxAmount)}</span>
              </div>
              <div className="flex justify-between gap-2 border-t border-slate-200 pt-2 font-semibold dark:border-white/[0.08]">
                <span className="text-slate-600 dark:text-slate-300">Quoted Total</span>
                <span className="font-mono text-[15px] tabular-nums text-brand-600 dark:text-brand-400">{fmt(total)}</span>
              </div>
              <p className="flex items-start gap-1.5 pt-1 text-2xs text-slate-500 dark:text-slate-400">
                <FileText className="mt-0.5 h-3 w-3 shrink-0" />
                Saved as version 1 draft — no stock or ledger impact until accepted and converted.
              </p>
            </div>
          </div>
        </section>
      </div>

      {error && (
        <div role="alert" aria-live="assertive" className="border-t border-rose-200 bg-rose-50 px-5 py-2 text-caption text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300">
          {error}
        </div>
      )}

      <footer className="modal-foot flex flex-col gap-3 border-t border-slate-200 px-4 py-3.5 min-[600px]:flex-row min-[600px]:flex-wrap min-[600px]:items-center min-[600px]:justify-between min-[600px]:px-[22px] dark:border-white/10">
        <span className="modal-status">
          {loading
            ? 'Loading customers & items…'
            : `${fmt(total)} · ${selectedCustomer?.companyName || companyProfile?.name || 'No customer selected'}`}
        </span>
        <div className="flex w-full items-center gap-2.5 min-[600px]:w-auto">
          <button
            type="button"
            onClick={() => {
              void (async () => {
                if (await beforeClose()) close();
              })();
            }}
            className="btn btn-secondary modal-btn-secondary flex-1 min-[600px]:flex-initial"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={submitting || !canSave}
            className="btn modal-btn-primary flex-1 min-[600px]:flex-initial"
          >
            {submitting ? 'Saving…' : 'Create Quotation'}
          </button>
        </div>
      </footer>
    </ModalShell>
    <QuickPrintJobModal
      open={open && quickPrintOpen}
      onClose={() => setQuickPrintOpen(false)}
      onAdd={addQuickPrintJob}
      targetLabel="this quotation"
    />
    </>
  );
};
